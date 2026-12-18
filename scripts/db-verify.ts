/**
 * A3 acceptance checks for the Appwrite Postgres database. Read-only for real data: every test row is written inside
 * a transaction that is rolled back.
 *
 *   npm run db:verify
 *
 * As the app role (DATABASE_URL, re_app):
 *   - not superuser, cannot bypass RLS, cannot create tables or drop the report_events triggers
 *   - customer tables: with app.org_id = A it sees and writes only org A; with app.org_id unset it sees nothing
 *   - report_events: insert works; update/delete/truncate refused; super_admins is read-only
 * As the owner (DATABASE_URL_DIRECT):
 *   - every migration applied, none changed (db:migrate would apply nothing)
 *   - supabase/tests/report_events_immutable.sql passes unchanged (the triggers block even the owner)
 *   - schema diff: every Supabase table/view and column exists here (via Supabase's REST schema, metadata only)
 */
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { appwriteClientConfig, migrationFiles } from "./db-migrate";

const results: { check: string; ok: boolean; detail?: string }[] = [];
const record = (check: string, ok: boolean, detail?: string) => results.push({ check, ok, detail });

/** Run fn inside a transaction that is always rolled back. */
async function rolledBack(c: pg.Client, fn: () => Promise<void>) {
  await c.query("begin");
  try { await fn(); } finally { await c.query("rollback"); }
}

/** Expect the statement to fail (inside a savepoint so the transaction survives). */
async function refused(c: pg.Client, sql: string, params: unknown[] = []) {
  await c.query("savepoint s");
  try {
    await c.query(sql, params);
    await c.query("release savepoint s");
    return null;
  } catch (e) {
    await c.query("rollback to savepoint s");
    return (e as Error).message;
  }
}

async function asApp() {
  const c = new pg.Client(appwriteClientConfig(process.env.DATABASE_URL));
  await c.connect();
  try {
    const { rows: [r] } = await c.query(`select current_user u, rolsuper, rolbypassrls, rolcreaterole from pg_roles where rolname = current_user`);
    record("app connects as re_app (not superuser, no RLS bypass, no create role)", r.u === "re_app" && !r.rolsuper && !r.rolbypassrls && !r.rolcreaterole, r.u);

    await rolledBack(c, async () => {
      const e1 = await refused(c, "create table __t (x int)");
      record("re_app cannot create tables", !!e1, e1 ?? "ALLOWED");
      const e2 = await refused(c, "drop trigger report_events_no_update_delete on report_events");
      record("re_app cannot drop the report_events trigger", !!e2, e2 ?? "ALLOWED");
      const e3 = await refused(c, "alter table invoices disable row level security");
      record("re_app cannot disable RLS", !!e3, e3 ?? "ALLOWED");

      const setOrg = (o: string) => c.query("select set_config('app.org_id', $1, true)", [o]);
      // [table, extra columns, their values, a column update]: every customer table, B0's included
      const ORG_TABLES: [string, string, string, string][] = [
        ...["deals", "invoices", "purchase_orders", "work_orders", "bids", "quotes", "change_orders"].map((t): [string, string, string, string] => [t, "raw", "'{}'", `raw = '{"x":1}'`]),
        ["job_custom_fields", "label, type", "'L', 'text'", "label = 'M'"],
      ];
      for (const [t, cols, vals, upd] of ORG_TABLES) {
        await setOrg("__t_a__");
        await c.query(`insert into ${t} (org_id, id, ${cols}) values ('__t_a__', 'x1', ${vals})`);
        const wrongOrg = await refused(c, `insert into ${t} (org_id, id, ${cols}) values ('__t_b__', 'x2', ${vals})`);
        await setOrg("__t_b__");
        await c.query(`insert into ${t} (org_id, id, ${cols}) values ('__t_b__', 'x3', ${vals})`);
        const seenB = (await c.query(`select org_id from ${t} where org_id like '__t_%'`)).rows.map((x) => x.org_id);
        const updA = (await c.query(`update ${t} set ${upd} where org_id = '__t_a__'`)).rowCount;
        await setOrg("");
        const seenNone = Number((await c.query(`select count(*) n from ${t}`)).rows[0].n);
        record(`${t}: org B session sees only B, cannot write A or touch A's rows; no org set sees nothing`,
          !!wrongOrg && seenB.length === 1 && seenB[0] === "__t_b__" && updA === 0 && seenNone === 0,
          `wrongOrgInsert=${wrongOrg ? "refused" : "ALLOWED"} seenAsB=${JSON.stringify(seenB)} updatedA=${updA} seenUnset=${seenNone}`);
      }

      {
        // user_prefs (0016): same org isolation, keyed by user
        await setOrg("__t_a__");
        await c.query(`insert into user_prefs (org_id, user_id, key, value) values ('__t_a__', 'u', 'welcome.dismissed', 'true')`);
        const wrongOrg = await refused(c, `insert into user_prefs (org_id, user_id, key, value) values ('__t_b__', 'u', 'welcome.dismissed', 'true')`);
        await setOrg("__t_b__");
        const seenB = Number((await c.query(`select count(*) n from user_prefs where org_id like '__t_%'`)).rows[0].n);
        const updA = (await c.query(`update user_prefs set value = 'false' where org_id = '__t_a__'`)).rowCount;
        await setOrg("");
        const seenNone = Number((await c.query(`select count(*) n from user_prefs`)).rows[0].n);
        record("user_prefs: org B session sees nothing of A, cannot write or touch A's rows; no org set sees nothing",
          !!wrongOrg && seenB === 0 && updA === 0 && seenNone === 0, `wrongOrgInsert=${wrongOrg ? "refused" : "ALLOWED"} seenAsB=${seenB} updatedA=${updA} seenUnset=${seenNone}`);
      }

      await c.query(`insert into report_events (org_id, user_id, action) values ('__t_a__', '__t__', 'view')`);
      for (const [op, sql] of [["update", "update report_events set action = 'export_xlsx' where user_id = '__t__'"],
                               ["delete", "delete from report_events where user_id = '__t__'"],
                               ["truncate", "truncate report_events"]]) {
        const e = await refused(c, sql);
        record(`re_app cannot ${op} report_events`, !!e, e ?? "ALLOWED");
      }
      const sa = await refused(c, "insert into super_admins (user_id, added_by) values ('__t__', '__t__')");
      record("re_app cannot add super_admins", !!sa, sa ?? "ALLOWED");
      await c.query("insert into sync_runs (org_id) values ('__t_a__')");
      record("re_app can write sync_runs (bigserial grant)", true);
    });
  } finally {
    await c.end();
  }
}

async function supabaseSchema(): Promise<Map<string, Set<string>> | null> {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const res = await fetch(`${url}/rest/v1/`, { headers: { apikey: key, authorization: `Bearer ${key}`, accept: "application/openapi+json" } });
  if (!res.ok) throw new Error(`Supabase schema: HTTP ${res.status}`);
  const spec = (await res.json()) as { definitions?: Record<string, { properties?: Record<string, unknown> }> };
  return new Map(Object.entries(spec.definitions ?? {}).map(([t, d]) => [t, new Set(Object.keys(d.properties ?? {}))]));
}

async function asOwner() {
  const c = new pg.Client(appwriteClientConfig(process.env.DATABASE_URL_DIRECT));
  await c.connect();
  try {
    const applied = new Set((await c.query("select name from schema_migrations")).rows.map((r) => r.name));
    const pending = migrationFiles().filter((m) => !applied.has(m.name)).map((m) => m.name);
    record("all migrations applied (db:migrate has nothing to do)", pending.length === 0, pending.join(", ") || `${applied.size} applied`);

    const testSql = fs.readFileSync(path.resolve(__dirname, "../supabase/tests/report_events_immutable.sql"), "utf8");
    const out = await c.query(testSql);
    const rows = (Array.isArray(out) ? out[out.length - 1] : out).rows as { check_name: string; result: string }[];
    for (const r of rows) record(`owner: report_events_immutable.sql: ${r.check_name}`, r.result.startsWith("PASS"), r.result);

    const cols = (await c.query(`select table_name t, column_name c from information_schema.columns where table_schema = 'public'`)).rows;
    const here = new Map<string, Set<string>>();
    for (const { t, c: col } of cols) here.set(t, (here.get(t) ?? new Set()).add(col));
    const idx = (await c.query(`select indexname from pg_indexes where schemaname = 'public' and indexname not like '%_pkey' order by 1`)).rows.map((r) => r.indexname);
    record("indexes present", idx.length >= 12, idx.join(", "));

    const sb = await supabaseSchema();
    if (!sb) { record("schema diff vs Supabase", false, "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set"); return; }
    const missing: string[] = [];
    for (const [t, cs] of sb) {
      if (!here.has(t)) { missing.push(`table ${t}`); continue; }
      for (const col of cs) if (!here.get(t)!.has(col)) missing.push(`${t}.${col}`);
    }
    const extra = [...here.keys()].filter((t) => !sb.has(t) && t !== "schema_migrations");
    record(`schema diff: all ${sb.size} Supabase tables/views and their columns exist here`, missing.length === 0,
      missing.length ? `missing: ${missing.join(", ")}` : `${[...sb.values()].reduce((n, s) => n + s.size, 0)} columns match${extra.length ? `; extra here: ${extra.join(", ")}` : ""}`);
  } finally {
    await c.end();
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set: run npm run db:app-role first");
  await asApp();
  await asOwner();
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.check}${r.detail ? `  (${r.detail})` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `${failed} check(s) FAILED` : `all ${results.length} checks passed`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error("FAILED:", e.message); process.exitCode = 1; });
