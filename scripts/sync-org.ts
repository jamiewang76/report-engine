/**
 * Sync ONE org from the CRM into the store selected by STORE (A5: first full sync into Appwrite).
 *
 *   STORE=postgres npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/sync-org.ts <orgId> [--full]
 *
 * NO LONGER RUNS LOCALLY: customers' stored CRM tokens are used only by the deployed site and the sync function
 * (connection.ts storedTokensAllowed). Use "Sync CRM data" in the app, or the sync function, instead.
 *
 * Used the org's stored connection like the nightly sync (the CRM may rotate its refresh token; the new one is saved
 * in this store only). Tables: the same rule as the nightly sync (assigned reports' optional tables).
 * Prints per-dataset counts only.
 */
import { syncTablesForOrg } from "@/lib/access";
import { store } from "@/lib/store";
import { syncOrg } from "@/lib/sync";

const [orgId, ...rest] = process.argv.slice(2);
if (!orgId) {
  console.error("usage: sync-org.ts <orgId> [--full]");
  process.exit(2);
}

async function main() {
  const tables = await syncTablesForOrg(store(), orgId);
  const t0 = Date.now();
  console.log(`STORE=${process.env.STORE || "supabase"} org ${orgId} tables=[${tables.join(", ")}] full=${rest.includes("--full")}`);
  const counts = await syncOrg(orgId, { tables, full: rest.includes("--full") });
  console.log(`done in ${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify(counts));
}

main().then(() => process.exit(0), (e) => {
  console.error("FAILED:", e?.message ?? e);
  process.exit(1);
});
