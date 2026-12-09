/**
 * A1 connectivity check: `npm run appwrite:check`.
 * Uses the server API key to read the database and list its tables (empty is fine). Prints no secrets.
 * Env (from .env.local or the shell): APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_API_KEY, APPWRITE_DATABASE_ID.
 */
import { Client, TablesDB } from "node-appwrite";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) {
    console.error(`Missing env var ${k}`);
    process.exit(1);
  }
  return v;
};

async function main() {
  const endpoint = need("APPWRITE_ENDPOINT");
  const projectId = need("APPWRITE_PROJECT_ID");
  const databaseId = need("APPWRITE_DATABASE_ID");
  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(need("APPWRITE_API_KEY"));
  const tables = new TablesDB(client);

  console.log(`Endpoint: ${endpoint}`);
  console.log(`Project:  ${projectId}`);
  const db = await tables.get({ databaseId });
  console.log(`Database: ${db.$id} ("${db.name}", enabled: ${db.enabled})`);
  const list = await tables.listTables({ databaseId });
  console.log(`Tables:   ${list.total}`);
  for (const t of list.tables) console.log(`  - ${t.$id} (${t.name}) rowSecurity=${t.rowSecurity} columns=${t.columns.length} indexes=${t.indexes.length}`);
  console.log("OK: connected with the server API key.");
}

main().catch((e) => {
  console.error(`FAILED: ${e?.code ?? ""} ${e?.type ?? ""} ${e?.message ?? e}`);
  process.exit(1);
});
