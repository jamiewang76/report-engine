import { Client, TablesDB, Teams, Functions } from "node-appwrite";

/**
 * Server-only Appwrite client (project Jamie-projects, see docs/appwrite-migration.md §2.0).
 * Uses the report-engine API key; it must never reach the browser. Like `db()` for Supabase, report code must not use
 * this directly: go through the org-scoped repository (src/lib/store/, step A2).
 */
const DEFAULT_ENDPOINT = "https://sfo.cloud.appwrite.io/v1";
const DEFAULT_PROJECT_ID = "6b18955700274785ebeb";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

let client: Client | null = null;
export function appwrite(): Client {
  if (!client) {
    client = new Client()
      .setEndpoint(process.env.APPWRITE_ENDPOINT || DEFAULT_ENDPOINT)
      .setProject(process.env.APPWRITE_PROJECT_ID || DEFAULT_PROJECT_ID)
      .setKey(need("APPWRITE_API_KEY"));
  }
  return client;
}

export const appwriteDatabaseId = () => process.env.APPWRITE_DATABASE_ID || "report_engine";
export const tablesDB = () => new TablesDB(appwrite());
export const teams = () => new Teams(appwrite());
export const functions = () => new Functions(appwrite());
