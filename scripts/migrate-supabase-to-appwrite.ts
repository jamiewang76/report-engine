/**
 * A5: copy the config/access tables from Supabase (read-only) into Appwrite PostgreSQL, then compare every copied row
 * field-for-field. Cached CRM data (deals, invoices, POs, WOs) is NOT copied: it is resynced from the CRM.
 *
 *   npm run migrate:supabase-to-appwrite [-- --check-org <orgId>] [-- --dry-run]
 *
 * - Source: Supabase via the service-role client (only selects). Destination: DATABASE_URL_DIRECT (the owner role,
 *   *.appwrite.center only), one transaction per table.
 * - Idempotent: upsert by primary key (report_events: insert-only, existing ids are left alone), ids preserved,
 *   identity sequences moved past the copied ids.
 * - sync_runs: last 90 days only. Connections: encrypted refresh tokens copied as-is (TOKEN_ENCRYPTION_KEY unchanged);
 *   --check-org decrypts that org's copied token in memory to prove the key works (prints ok/failed, never the token).
 * - Prints counts, column names and row ids only, never field values.
 */
import crypto from "node:crypto";
import pg from "pg";
import { db } from "@/lib/db";
import { decrypt } from "@/lib/auth/session";
import { appwriteClientConfig } from "./db-migrate";

type Row = Record<string, unknown>;
type Spec = { table: string; key: string[]; identity?: boolean; insertOnly?: boolean; since?: { column: string; days: number } };

/** Parent tables first (org_users and report_assignments reference organizations). */
const TABLES: Spec[] = [
  { table: "organizations", key: ["org_id"] },
  { table: "org_users", key: ["org_id", "user_id"] },
  { table: "super_admins", key: ["user_id"] },
  { table: "report_assignments", key: ["id"], identity: true },
  { table: "report_events", key: ["id"], identity: true, insertOnly: true },
  { table: "sync_runs", key: ["id"], identity: true, since: { column: "started_at", days: 90 } },
  { table: "connections", key: ["org_id", "user_id"] },
];

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const checkOrg = args.includes("--check-org") ? args[args.indexOf("--check-org") + 1] : undefined;
const now = new Date();

const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as Row)[k])]))
  : v;
const same = (a: unknown, b: unknown) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const keyOf = (s: Spec, r: Row) => s.key.map((k) => String(r[k])).join("|");
const param = (v: unknown) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v);

async function readSource(s: Spec): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db().from(s.table).select("*");
    if (s.since) q = q.gte(s.since.column, new Date(now.getTime() - s.since.days * 86_400_000).toISOString());
    for (const k of s.key) q = q.order(k, { ascending: true });
    const { data, error } = await q.range(from, from + 999);
    if (error) throw new Error(`${s.table}: ${error.message}`);
    out.push(...((data ?? []) as Row[]));
    if (!data || data.length < 1000) return out;
  }
}

/** Destination rows as PostgREST would render them (row_to_json in UTC), for an exact comparison. */
async function readDest(c: pg.Client, s: Spec): Promise<Map<string, Row>> {
  await c.query("begin");
  try {
    await c.query("set local TimeZone = 'UTC'");
    const { rows } = await c.query<{ j: string }>(`select row_to_json(t)::text as j from ${s.table} t`);
    return new Map(rows.map((r) => { const o = JSON.parse(r.j) as Row; return [keyOf(s, o), o]; }));
  } finally {
    await c.query("commit");
  }
}

async function write(c: pg.Client, s: Spec, cols: string[], rows: Row[]) {
  const updates = cols.filter((x) => !s.key.includes(x)).map((x) => `${x} = excluded.${x}`);
  // A re-run must not overwrite a sync run Appwrite created itself under a colliding id.
  // A connection updated in Appwrite since (e.g. a refresh token the CRM rotated during an Appwrite sync) is newer
  // than Supabase's copy: never overwrite it with the stale token.
  const guard = s.table === "sync_runs" ? ` where ${s.table}.org_id = excluded.org_id and ${s.table}.started_at = excluded.started_at`
    : s.table === "connections" ? ` where ${s.table}.updated_at <= excluded.updated_at`
    : "";
  const conflict = s.insertOnly ? "do nothing" : `do update set ${updates.join(", ")}${guard}`;
  await c.query("begin");
  try {
    await c.query("set local TimeZone = 'UTC'");
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const params: unknown[] = [];
      const values = chunk.map((r) => `(${cols.map((x) => { params.push(param(r[x] ?? null)); return `$${params.length}`; }).join(", ")})`);
      await c.query(`insert into ${s.table} (${cols.join(", ")})${s.identity ? " overriding system value" : ""} values ${values.join(", ")} on conflict (${s.key.join(", ")}) ${conflict}`, params);
    }
    if (s.identity) {
      // New rows created in Appwrite get ids after every copied one.
      await c.query(`select setval(pg_get_serial_sequence('${s.table}', 'id'), (select max(id) from ${s.table}))`);
    }
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  }
}

async function main() {
  const c = new pg.Client(appwriteClientConfig(process.env.DATABASE_URL_DIRECT));
  await c.connect();
  console.log(`${dryRun ? "DRY RUN (nothing written): " : ""}Supabase → Appwrite PostgreSQL, ${now.toISOString()}`);
  let failed = false;
  try {
    for (const s of TABLES) {
      const src = await readSource(s);
      const destCols = (await c.query<{ column_name: string }>(
        "select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position", [s.table])).rows.map((r) => r.column_name);
      const srcCols = src.length ? Object.keys(src[0]) : destCols;
      const missing = srcCols.filter((x) => !destCols.includes(x));
      if (missing.length) throw new Error(`${s.table}: columns missing in Appwrite: ${missing.join(", ")}`);
      if (!dryRun && src.length) await write(c, s, srcCols, src);

      const dest = await readDest(c, s);
      let identical = 0;
      let newerInDest = 0; // connections kept because Appwrite's row is newer (see write())
      const diffCols = new Set<string>();
      const missingKeys: string[] = [];
      for (const r of src) {
        const d = dest.get(keyOf(s, r));
        if (!d) { missingKeys.push(keyOf(s, r)); continue; }
        if (s.table === "connections" && Date.parse(String(d.updated_at)) > Date.parse(String(r.updated_at))) { newerInDest++; continue; }
        const bad = srcCols.filter((x) => !same(r[x], d[x]));
        if (bad.length) bad.forEach((x) => diffCols.add(x)); else identical++;
      }
      const ok = identical + newerInDest === src.length;
      failed ||= !ok && !dryRun;
      console.log(`${ok ? "OK  " : dryRun ? "--  " : "FAIL"} ${s.table.padEnd(19)} source=${String(src.length).padEnd(6)} destination=${String(dest.size).padEnd(6)} identical=${identical}`
        + (newerInDest ? ` newerInAppwrite=${newerInDest}` : "")
        + (missingKeys.length ? ` missing=${missingKeys.length}` : "") + (diffCols.size ? ` differing columns: ${[...diffCols].join(", ")}` : ""));

      if (!dryRun && (s.table === "report_assignments" || s.table === "report_events")) {
        // The plan's spot check (5 assignments, 10 events), on top of the full comparison above: a fixed random sample.
        const n = s.table === "report_assignments" ? 5 : 10;
        const sample = [...src].sort((a, b) => crypto.createHash("md5").update(String(a.id)).digest("hex").localeCompare(crypto.createHash("md5").update(String(b.id)).digest("hex"))).slice(0, n);
        const res = sample.map((r) => `${r.id}:${same(r, dest.get(keyOf(s, r))) ? "match" : "DIFF"}`);
        console.log(`     spot check ${s.table}: ${res.join(" ")}`);
      }
    }

    if (checkOrg && !dryRun) {
      const { rows } = await c.query<{ refresh_token_enc: string | null }>(
        "select refresh_token_enc from connections where org_id = $1 and not revoked and refresh_token_enc is not null order by updated_at desc limit 1", [checkOrg]);
      let result = "no active connection with a token";
      if (rows[0]?.refresh_token_enc) {
        try { result = decrypt(rows[0].refresh_token_enc).length > 0 ? "ok (decrypts with the local TOKEN_ENCRYPTION_KEY)" : "decrypted to an empty string"; }
        catch { result = "FAILED to decrypt"; failed = true; }
      }
      console.log(`token check for org ${checkOrg}: ${result}`);
    }
  } finally {
    await c.end();
  }
  if (failed) { console.error("migration check FAILED"); process.exitCode = 1; }
}

main().catch((e) => {
  console.error("FAILED:", e?.message ?? e);
  process.exitCode = 1;
});
