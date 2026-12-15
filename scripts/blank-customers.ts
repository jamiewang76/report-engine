/**
 * Read-only data check: how many cached records carry a Company (account) and a Contact name, per table and raw path.
 * Prints counts only, never values.
 *
 *   STORE=postgres npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/blank-customers.ts <orgId>
 */
import { postgresStore } from "@/lib/store/postgres";

const orgId = process.argv[2];
if (!orgId) { console.error("usage: blank-customers.ts <orgId>"); process.exit(2); }
const filled = (v: unknown) => !(v == null || String(v).trim() === "");
const at = (o: unknown, path: string) => path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), o);
const PATHS = ["accountName", "account.name", "companyName", "contactName", "contact.name", "primaryContact.name", "ownerName", "installer.name", "contractor.name", "contractorName", "installerType"];

async function main() {
  const c = postgresStore().cache(orgId);
  for (const table of ["deals", "invoices", "purchase_orders", "work_orders"] as const) {
    const rows = await c.selectAll<{ account_name: string | null; raw: unknown }>(table, "id, account_name, raw");
    const counts = PATHS.map((p) => [p, rows.filter((r) => filled(at(r.raw, p))).length] as const).filter(([, n]) => n > 0);
    const neither = rows.filter((r) => !filled(r.account_name) && !PATHS.slice(3, 6).some((p) => filled(at(r.raw, p)))).length;
    console.log(`${table}: ${rows.length} rows; account_name ${rows.filter((r) => filled(r.account_name)).length}; ${counts.map(([p, n]) => `${p} ${n}`).join("; ")}; no company and no contact: ${neither}`);
  }
}
main().then(() => process.exit(0), (e) => { console.error(String(e?.message ?? e)); process.exit(1); });
