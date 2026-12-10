import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

/**
 * Server-only Supabase client (service role). Used ONLY by the Supabase store (src/lib/store/supabase.ts);
 * everything else goes through store() so it works on either database (store.test.ts enforces this).
 * RLS is enabled on all tables as a second wall (see supabase/migrations).
 */
let client: SupabaseClient | null = null;
export function db(): SupabaseClient {
  if (!client) client = createClient(env.supabaseUrl, env.supabaseServiceKey, { auth: { persistSession: false } });
  return client;
}
