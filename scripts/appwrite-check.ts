/**
 * A1 connectivity check: `npm run appwrite:check`. Prints no secrets.
 * 1. Appwrite API (server key): the project's PostgreSQL database `report_engine` exists and is ready.
 * 2. PostgreSQL (DATABASE_URL, pooled): connects, shows the role and the tables in `public` (empty is fine).
 * Env (from .env.local or the shell): APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_API_KEY, APPWRITE_DATABASE_ID,
 * DATABASE_URL (runtime, pooled) or, until the app role exists (A3), DATABASE_URL_DIRECT (admin, port 5432).
 */
import { Client, Postgresql } from "node-appwrite";
import pg from "pg";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env var ${k}`);
  return v;
};

async function checkAppwrite() {
  const endpoint = need("APPWRITE_ENDPOINT");
  const projectId = need("APPWRITE_PROJECT_ID");
  const databaseId = process.env.APPWRITE_DATABASE_ID || "report_engine";
  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(need("APPWRITE_API_KEY"));
  console.log(`Appwrite:  ${endpoint}  project ${projectId}`);
  const db = await new Postgresql(client).get({ databaseId });
  console.log(`Database:  ${db.$id} (${db.engine} ${db.version}, ${db.specification}) status=${db.status} host=${db.hostname}`);
  if (db.status !== "ready") throw new Error(`database is ${db.status}, not ready`);
}

async function checkPostgres() {
  const url = new URL(process.env.DATABASE_URL || need("DATABASE_URL_DIRECT"));
  console.log(`Postgres:  ${url.hostname}:${url.port || 5432}${url.pathname} as ${decodeURIComponent(url.username)}`);
  const client = new pg.Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: true } });
  await client.connect();
  try {
    const { rows: [v] } = await client.query("select current_user, current_database(), split_part(version(), ' ', 2) as version");
    console.log(`Connected: role=${v.current_user} db=${v.current_database} PostgreSQL ${v.version}`);
    const { rows } = await client.query("select table_name from information_schema.tables where table_schema = 'public' order by 1");
    console.log(`Tables:    ${rows.length}${rows.length ? ` (${rows.map((r) => r.table_name).join(", ")})` : ""}`);
  } finally {
    await client.end();
  }
}

async function main() {
  await checkAppwrite();
  await checkPostgres();
  console.log("OK");
}

main().catch((e) => {
  console.error(`FAILED: ${e?.code ?? ""} ${e?.type ?? ""} ${e?.message ?? e}`);
  process.exitCode = 1;
});
