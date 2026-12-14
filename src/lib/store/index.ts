import { postgresStore } from "./postgres";
import { supabaseStore } from "./supabase";
import type { Store } from "./types";

/**
 * The app's data store, chosen by STORE (default "supabase"; "postgres" = Appwrite managed PostgreSQL, A4).
 * Server only. Report code reaches the CRM cache only through store().cache(orgId).
 */
export function store(): Store {
  const kind = process.env.STORE || "supabase";
  if (kind === "supabase") return supabaseStore;
  if (kind === "postgres") return postgresStore();
  throw new Error(`Unknown STORE "${kind}" (supported: supabase, postgres)`);
}

export type * from "./types";
export { AlreadyAssignedError } from "./types";
