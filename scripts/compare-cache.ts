/**
 * A5/A8: compare ONE org's cached CRM data between the Supabase and Appwrite PostgreSQL stores. Read-only.
 * Prints per-table counts (only in Supabase / only in Appwrite / in both) and, for records in both, how many differ in
 * the synced columns ignoring synced_at and raw. Counts and column names only, never values.
 *
 *   npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/compare-cache.ts <orgId>
 */
import { supabaseStore } from "@/lib/store/supabase";
import { postgresStore } from "@/lib/store/postgres";
import type { CacheTable } from "@/lib/store";

// Tables in both stores (B0's bids, quotes, change orders and job custom fields exist only in Appwrite).
const COLUMNS: Partial<Record<CacheTable, string>> = {
  deals: "id, name, job_number, pipeline_name, stage_name, owner_name, account_name, won_date, closed_date, is_closed, contract_total, contract_total_with_co, material_cost, labor_cost, other_cost",
  invoices: "id, deal_id, number, status, invoice_date, due_date, amount, pre_tax_total, tax_amount, paid_amount, credit_applied, retainage_amount, is_deposit, payment_term, last_updated_on",
  purchase_orders: "id, number, status, vendor_name, deal_id, order_date, ship_date, po_date, amount, pre_tax_total, last_updated_on",
  work_orders: "id, number, status, contractor_name, deal_id, order_date, start_date_time, pre_tax_total",
};

const orgId = process.argv[2];
if (!orgId) { console.error("usage: compare-cache.ts <orgId>"); process.exit(2); }

const norm = (v: unknown) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : v);

async function main() {
  for (const t of Object.keys(COLUMNS) as CacheTable[]) {
    const [a, b] = await Promise.all([
      supabaseStore.cache(orgId).selectAll<Record<string, unknown>>(t, COLUMNS[t]!),
      postgresStore().cache(orgId).selectAll<Record<string, unknown>>(t, COLUMNS[t]!),
    ]);
    const bm = new Map(b.map((r) => [r.id, r]));
    const am = new Set(a.map((r) => r.id));
    let both = 0, differ = 0;
    const suspicious: unknown[] = []; // ids in Appwrite only or differing
    const cols = new Map<string, number>();
    for (const r of a) {
      const o = bm.get(r.id);
      if (!o) continue;
      both++;
      const bad = Object.keys(r).filter((k) => norm(r[k]) !== norm(o[k]));
      if (bad.length) { differ++; suspicious.push(r.id); bad.forEach((k) => cols.set(k, (cols.get(k) ?? 0) + 1)); }
    }
    for (const r of b) if (!am.has(r.id)) suspicious.push(r.id);
    // Each table's own Supabase snapshot time: the newest synced_at there (optional tables may be synced less often).
    const stamps = (await supabaseStore.cache(orgId).selectAll<{ synced_at: string }>(t, "id, synced_at")).map((r) => Date.parse(r.synced_at));
    const snapshot = stamps.length ? Math.max(...stamps) - 5 * 60_000 : 0;
    const raws = new Map((await postgresStore().cache(orgId).selectAll<{ id: unknown; raw: Record<string, unknown> }>(t, "id, raw")).map((r) => [r.id, r.raw]));
    const changedAfter = suspicious.filter((id) => {
      const raw = raws.get(id) ?? {};
      const times = ["lastUpdatedOn", "lastModifiedOn", "updatedOn", "modifiedOn", "createdOn"].map((k) => Date.parse(String(raw[k] ?? ""))).filter(Number.isFinite);
      return times.some((x) => x >= snapshot);
    }).length;
    const explained = ` supabaseSyncedAt=${new Date(snapshot + 5 * 60_000).toISOString().slice(0, 16)} changedInCrmSince=${changedAfter}/${suspicious.length}`;
    console.log(`${t.padEnd(16)} supabase=${String(a.length).padEnd(5)} appwrite=${String(b.length).padEnd(5)} both=${String(both).padEnd(5)} onlySupabase=${a.length - both} onlyAppwrite=${b.filter((r) => !am.has(r.id)).length} differing=${differ}`
      + explained + (cols.size ? ` (${[...cols].map(([k, n]) => `${k}:${n}`).join(", ")})` : ""));
  }
}
main().then(() => process.exit(0), (e) => { console.error("FAILED:", e?.message ?? e); process.exit(1); });
