/**
 * Apply the schema to the Appwrite Postgres database: db/appwrite/*.sql and supabase/migrations/*.sql, merged and
 * run in filename order (0000 compat shim, 0001–0007 unchanged, 0008 Appwrite access model).
 *
 *   npm run db:migrate              apply what's pending
 *   npm run db:migrate -- --dry-run list what's pending, change nothing
 *
 * Uses DATABASE_URL_DIRECT (the database owner, `admin`). Never the app's DATABASE_URL, never Supabase:
 * it refuses any host that isn't *.appwrite.center.
 * Each file runs in one transaction and is recorded in schema_migrations with its SHA-256. A file that changed after
 * it was applied stops the run (write a new migration instead). Running it again applies nothing.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const ROOT = path.resolve(__dirname, "..");
const DIRS = ["supabase/migrations", "db/appwrite"];
const dryRun = process.argv.includes("--dry-run");

export function migrationFiles(root = ROOT) {
  const files = DIRS.flatMap((d) =>
    fs.readdirSync(path.join(root, d)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).map((f) => ({ name: f, file: path.join(root, d, f), dir: d })));
  files.sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set<string>();
  for (const f of files) {
    const n = f.name.slice(0, 4);
    if (seen.has(n)) throw new Error(`Two migrations numbered ${n}`);
    seen.add(n);
  }
  return files;
}

export function appwriteClientConfig(url: string | undefined) {
  if (!url) throw new Error("DATABASE_URL_DIRECT is not set (copy it from the database's Credentials dialog into .env.local)");
  const host = new URL(url).hostname;
  if (!host.endsWith(".appwrite.center")) throw new Error(`Refusing to migrate ${host}: only the Appwrite database (*.appwrite.center)`);
  // sslmode in the URL would override `ssl`; strip it so certificate checks are always on.
  const u = new URL(url);
  u.searchParams.delete("sslmode");
  return { connectionString: u.toString(), ssl: { rejectUnauthorized: true } };
}

async function main() {
  const c = new pg.Client(appwriteClientConfig(process.env.DATABASE_URL_DIRECT));
  await c.connect();
  try {
    const { rows: [who] } = await c.query("select current_user, current_database() db");
    console.log(`connected as ${who.current_user} to ${who.db}${dryRun ? " (dry run)" : ""}`);
    if (!dryRun) {
      await c.query(`create table if not exists schema_migrations (
        name text primary key, sha256 text not null, applied_at timestamptz not null default now())`);
    }
    const exists = (await c.query("select to_regclass('public.schema_migrations') is not null as ok")).rows[0].ok;
    const applied = new Map<string, string>(exists
      ? (await c.query("select name, sha256 from schema_migrations")).rows.map((r) => [r.name as string, r.sha256 as string])
      : []);

    let ran = 0;
    for (const m of migrationFiles()) {
      const sql = fs.readFileSync(m.file, "utf8");
      // Line endings normalized: Git on Windows may check files out with CRLF, which must not count as a change.
      const sha = crypto.createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
      const prev = applied.get(m.name);
      if (prev) {
        if (prev !== sha) throw new Error(`${m.dir}/${m.name} changed after it was applied (${prev.slice(0, 8)} → ${sha.slice(0, 8)}). Add a new migration instead.`);
        continue;
      }
      if (dryRun) { console.log(`pending  ${m.dir}/${m.name}`); ran++; continue; }
      await c.query("begin");
      try {
        await c.query("select pg_advisory_xact_lock(hashtext('report-engine:db-migrate'))");
        await c.query(sql);
        await c.query("insert into schema_migrations (name, sha256) values ($1, $2)", [m.name, sha]);
        await c.query("commit");
      } catch (e) {
        await c.query("rollback").catch(() => {});
        throw new Error(`${m.dir}/${m.name} failed, rolled back: ${(e as Error).message}`);
      }
      console.log(`applied  ${m.dir}/${m.name}`);
      ran++;
    }
    console.log(ran ? `${ran} migration(s) ${dryRun ? "pending" : "applied"}` : "up to date: nothing to apply");
  } finally {
    await c.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main().catch((e) => { console.error("FAILED:", e.message); process.exitCode = 1; });
}
