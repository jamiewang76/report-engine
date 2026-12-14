/**
 * B3 smoke test on real cached data (read-only: preview runs are not saved or logged).
 * For each sample definition: run with the real loader (filters pushed down to Postgres) and with a loader that reads
 * everything, and check the results are identical. Prints counts, totals and timings only.
 *
 *   STORE=postgres npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/builder-smoke.ts <orgId>
 */
import crypto from "node:crypto";
import { postgresStore } from "@/lib/store/postgres";
import { loadTemplateData } from "@/lib/builder/load";
import { preview, type Deps } from "@/lib/builder/service";

const orgId = process.argv[2];
if (!orgId) { console.error("usage: builder-smoke.ts <orgId>"); process.exit(2); }

const SAMPLES: Record<string, object> = {
  "Open invoices by customer, aged": {
    dataset: "invoices", columns: [{ ref: "number" }, { ref: "account_name" }, { ref: "open_balance" }, { ref: "days_past_due" }],
    filters: [{ field: "open_balance", op: "gt", value: 0 }],
    groupBy: [{ field: "account_name" }], values: [{ id: "open", agg: "sum", field: "open_balance" }, { id: "n", agg: "count" }],
    sort: [{ ref: "open", dir: "desc" }],
  },
  "Invoices this year by month and status (pushdown: date preset + status)": {
    dataset: "invoices", filters: [{ field: "invoice_date", op: "preset", value: { preset: "this_year" } }, { field: "status", op: "any_of", value: ["Sent", "Paid", "Partial Paid", "Viewed"] }],
    groupBy: [{ field: "status" }], pivot: { field: "invoice_date", bucket: "month" }, values: [{ id: "total", agg: "sum", field: "amount" }],
  },
  "Jobs won this year by owner by month": {
    dataset: "jobs", filters: [{ field: "won_date", op: "preset", value: { preset: "this_year" } }],
    groupBy: [{ field: "owner_name" }], pivot: { field: "won_date", bucket: "month" }, values: [{ id: "contract", agg: "sum", field: "contract_total" }],
  },
  "POs by vendor by month, with job owner (job join by job number)": {
    dataset: "purchase_orders", filters: [{ field: "order_date", op: "between", value: ["2026-01-01", "2026-12-31"] }],
    columns: [{ ref: "number" }, { ref: "vendor_name" }, { ref: "job.owner_name" }],
    groupBy: [{ field: "vendor_name" }], values: [{ id: "pre", agg: "sum", field: "pre_tax_total" }, { id: "with_job", agg: "count", field: "job.owner_name" }],
  },
};

async function main() {
  const store = postgresStore();
  const session = { userId: "smoke-script", orgId, email: null, name: "Smoke Script", timeZone: "America/Los_Angeles" };
  const fp = (x: unknown) => crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 12);
  let failed = false;
  for (const [name, def] of Object.entries(SAMPLES)) {
    const d: Deps = { store };
    const all: Deps = { store, load: (s, o, dd, f, _filters, asOf) => loadTemplateData(s, o, dd, f, [], asOf) }; // no pushdown
    const t0 = Date.now();
    const a = await preview(d, session, { schemaVersion: 1, ...def }, {});
    const t1 = Date.now();
    const b = await preview(all, session, { schemaVersion: 1, ...def }, {});
    const ra = (a.body as { result: Record<string, unknown> }).result, rb = (b.body as { result: Record<string, unknown> }).result;
    const same = a.status === 200 && fp({ ...ra, preview: ra.preview }) === fp({ ...rb, preview: rb.preview });
    failed ||= !same;
    console.log(`${same ? "OK  " : "DIFF"} ${name}\n     status=${a.status} rows=${ra?.rowCount} groups=${(ra?.groups as unknown[])?.length} totals=${JSON.stringify(ra?.totals)} ${t1 - t0}ms (pushdown) vs ${Date.now() - t1}ms (read all)`);
  }
  if (failed) process.exitCode = 1;
}
main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error("FAILED:", e?.message ?? e); process.exit(1); });
