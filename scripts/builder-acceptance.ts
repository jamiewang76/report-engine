/**
 * B4 acceptance on real cached data (read-only): runs the acceptance reports through the same preview path as the
 * builder UI, and checks them against an independent hand calculation (plain loops over the cache, not the engine).
 * Prints counts, totals and hashed group keys only (no customer names).
 *
 *   STORE=postgres npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/builder-acceptance.ts <orgId>
 */
import crypto from "node:crypto";
import { postgresStore } from "@/lib/store/postgres";
import { preview } from "@/lib/builder/service";

/** The numeric view of result groups this script checks (values here are counts, sums and ratios). */
type G = { label: string; count: number; values: Record<string, number>; cells?: Record<string, Record<string, number>>; children: G[] };
import { dateInTimeZone } from "@/lib/reports/format";

const orgId = process.argv[2];
if (!orgId) { console.error("usage: builder-acceptance.ts <orgId>"); process.exit(2); }
const store = postgresStore();
const session = { userId: "acceptance-script", orgId, email: null, name: "Acceptance Script", timeZone: "America/Los_Angeles" };
const h = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 8);
const key = (v: unknown) => (v == null || String(v).trim() === "" ? "(blank)" : String(v).trim().toLocaleLowerCase("en"));
const cents = (x: unknown) => Math.round(Number(x ?? 0) * 100);
let failures = 0;
const check = (what: string, engine: unknown, hand: unknown) => {
  const ok = JSON.stringify(engine) === JSON.stringify(hand);
  if (!ok) failures++;
  console.log(`   ${ok ? "OK  " : "DIFF"} ${what}: engine=${JSON.stringify(engine)} hand=${JSON.stringify(hand)}`);
};
async function run(def: object) {
  const r = await preview({ store }, session, { schemaVersion: 1, ...def }, {});
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  const out = (r.body as { result: { status: string; rowCount: number; groups: G[]; totals: Record<string, number>; pivot?: { columns: { key: string }[] } }; ms: number });
  if (out.result.status !== "ok") throw new Error(JSON.stringify(out.result));
  return out;
}
const byKey = (gs: G[]) => new Map(gs.map((g) => [key(g.label === "(blank)" ? null : g.label), g]));

async function main() {
  const today = dateInTimeZone(new Date(), "America/Los_Angeles");
  const year = today.slice(0, 4);

  // ---- 1. Invoices this year by month (pivot) by customer (rows), sum Total
  console.log(`1. Invoices this year (${year}) by customer × month, sum of Total`);
  const r1 = await run({
    dataset: "invoices", filters: [{ field: "invoice_date", op: "preset", value: { preset: "this_year" } }],
    groupBy: [{ field: "account_name" }], pivot: { field: "invoice_date", bucket: "month" }, values: [{ id: "total", agg: "sum", field: "amount", label: "Total" }],
  });
  const inv = await store.cache(orgId).selectAll<{ account_name: string | null; amount: number | null; invoice_date: string | null }>("invoices", "id, account_name, amount, invoice_date");
  const thisYear = inv.filter((i) => i.invoice_date?.slice(0, 4) === year); // timestamps are UTC midnight dates
  const hand1 = new Map<string, Map<string, number>>();
  for (const i of thisYear) {
    const m = hand1.get(key(i.account_name)) ?? new Map<string, number>();
    const month = i.invoice_date!.slice(0, 7);
    m.set(month, (m.get(month) ?? 0) + cents(i.amount));
    hand1.set(key(i.account_name), m);
  }
  check("matching invoices", r1.result.rowCount, thisYear.length);
  check("grand total", r1.result.totals.total, thisYear.reduce((s, i) => s + cents(i.amount), 0) / 100);
  check("customers", r1.result.groups.length, hand1.size);
  const g1 = byKey(r1.result.groups);
  let cellsOk = 0, cellsAll = 0;
  for (const [cust, months] of hand1) for (const [month, c] of months) {
    cellsAll++;
    const cell = (g1.get(cust)?.cells ?? {})[month]?.total;
    if (Math.round(Number(cell) * 100) === c) cellsOk++;
  }
  check("customer × month cells equal to hand sums", cellsOk, cellsAll);
  const top = [...r1.result.groups].sort((a, b) => b.values.total - a.values.total)[0];
  console.log(`   largest customer #${h(key(top.label))}: ${top.count} invoices, ${top.values.total}; months shown ${r1.result.pivot?.columns.length} (${r1.ms} ms)`);

  // ---- 2. Jobs by pipeline → stage, count and sum Amount, open jobs only
  console.log("2. Open jobs by pipeline → stage, count and sum of Amount");
  const r2 = await run({
    dataset: "jobs", filters: [{ field: "is_closed", op: "is_false" }],
    groupBy: [{ field: "pipeline_name" }, { field: "stage_name" }],
    values: [{ id: "jobs", agg: "count", label: "Jobs" }, { id: "amount_sum", agg: "sum", field: "amount", label: "Amount" }],
  });
  const deals = await store.cache(orgId).selectAll<{ pipeline_name: string | null; stage_name: string | null; is_closed: boolean | null; raw: { amount?: number } }>("deals", "id, pipeline_name, stage_name, is_closed, raw");
  const open = deals.filter((d) => d.is_closed === false);
  const hand2 = new Map<string, { n: number; c: number }>();
  for (const d of open) {
    const k = `${key(d.pipeline_name)}|${key(d.stage_name)}`;
    const x = hand2.get(k) ?? { n: 0, c: 0 };
    x.n++; x.c += Math.round(Number(d.raw?.amount ?? 0)); // raw amount is in cents
    hand2.set(k, x);
  }
  check("open jobs", r2.result.rowCount, open.length);
  console.log(`   (jobs with no Closed value, not counted as open: ${deals.filter((d) => d.is_closed == null).length})`);
  check("grand total amount", Math.round(r2.result.totals.amount_sum * 100), open.reduce((s, d) => s + Math.round(Number(d.raw?.amount ?? 0)), 0));
  const eng2 = new Map<string, { n: number; c: number }>();
  for (const p of r2.result.groups) for (const s of p.children) eng2.set(`${key(p.label === "(blank)" ? null : p.label)}|${key(s.label === "(blank)" ? null : s.label)}`, { n: s.values.jobs, c: Math.round(s.values.amount_sum * 100) });
  check("pipeline → stage groups", eng2.size, hand2.size);
  check("every group's count and amount equal to hand", [...hand2].every(([k, v]) => eng2.get(k)?.n === v.n && eng2.get(k)?.c === v.c), true);
  const subOk = r2.result.groups.every((p) => p.values.jobs === p.children.reduce((s, c) => s + c.values.jobs, 0));
  check("pipeline count = Σ its stages", subOk, true);
  console.log(`   ${r2.result.groups.length} pipelines (${r2.ms} ms)`);

  // ---- 4 (on Jobs until Bids sync in B0): owner → customer, open/total by count and amount, open %; then regroup + re-sort
  console.log("4*. Jobs by owner → customer: open, total, open % by count and by amount (Simeone's report, on Jobs until B0)");
  const def4 = {
    dataset: "jobs",
    groupBy: [{ field: "owner_name" }, { field: "account_name" }],
    values: [
      { id: "open_n", agg: "count", label: "Open jobs", where: [{ field: "is_closed", op: "is_false" }] },
      { id: "all_n", agg: "count", label: "Total jobs" },
      { id: "open_amt", agg: "sum", field: "amount", label: "Open amount", where: [{ field: "is_closed", op: "is_false" }] },
      { id: "all_amt", agg: "sum", field: "amount", label: "Total amount" },
    ],
    summaryFormulas: [
      { id: "open_pct", label: "Open % (count)", expr: "open_n / all_n", format: "percent" },
      { id: "open_amt_pct", label: "Open % (amount)", expr: "open_amt / all_amt", format: "percent" },
    ],
  };
  const r4 = await run(def4);
  const hand4 = new Map<string, { o: number; a: number; oc: number; ac: number }>();
  const deals4 = await store.cache(orgId).selectAll<{ owner_name: string | null; is_closed: boolean | null; raw: { amount?: number }; created_on: string | null }>("deals", "id, owner_name, is_closed, raw, created_on");
  for (const d of deals4) {
    const x = hand4.get(key(d.owner_name)) ?? { o: 0, a: 0, oc: 0, ac: 0 };
    const c = Math.round(Number(d.raw?.amount ?? 0));
    x.a++; x.ac += c;
    if (d.is_closed === false) { x.o++; x.oc += c; }
    hand4.set(key(d.owner_name), x);
  }
  const g4 = byKey(r4.result.groups);
  check("owners", g4.size, hand4.size);
  check("every owner's open/total counts and amounts equal to hand", [...hand4].every(([k, v]) => {
    const g = g4.get(k)!.values;
    return g.open_n === v.o && g.all_n === v.a && Math.round(g.open_amt * 100) === v.oc && Math.round(g.all_amt * 100) === v.ac;
  }), true);
  check("every owner's open % = open ÷ total (not an average of customers' %)", [...hand4].every(([k, v]) => {
    const g = g4.get(k)!.values;
    return Math.abs(g.open_pct - v.o / v.a) < 1e-12 && (v.ac === 0 ? g.open_amt_pct == null : Math.abs(g.open_amt_pct - v.oc / v.ac) < 1e-9);
  }), true);
  const all = [...hand4.values()].reduce((s, v) => ({ o: s.o + v.o, a: s.a + v.a }), { o: 0, a: 0 });
  check("grand open % (count)", r4.result.totals.open_pct, all.o / all.a);

  // regroup by month and re-sort by open % — same report, only grouping and sort changed
  const r4b = await run({ ...def4, groupBy: [{ field: "owner_name" }, { field: "created_on", bucket: "month" }], sort: [{ ref: "open_pct", dir: "desc" }] });
  check("regrouped: same grand totals", [r4b.result.totals.open_n, r4b.result.totals.all_n, r4b.result.totals.open_amt], [r4.result.totals.open_n, r4.result.totals.all_n, r4.result.totals.open_amt]);
  const pcts = r4b.result.groups.map((g) => g.values.open_pct ?? -1);
  check("re-sorted: owners by open % high → low", pcts.every((x, i) => i === 0 || pcts[i - 1] >= x), true);
  const kids = r4b.result.groups[0].children.map((c) => c.values.open_pct ?? -1);
  check("re-sorted: months within an owner by open % high → low", kids.every((x, i) => i === 0 || kids[i - 1] >= x), true);
  const ownerK = key(r4b.result.groups[0].label === "(blank)" ? null : r4b.result.groups[0].label);
  const monthsHand = new Set(deals4.filter((d) => key(d.owner_name) === ownerK).map((d) => d.created_on?.slice(0, 7) ?? "(blank)"));
  check("regrouped: top owner's months", r4b.result.groups[0].children.length, monthsHand.size);
  console.log(`   ${r4.ms} ms; regrouped + re-sorted ${r4b.ms} ms`);

  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll checks passed.");
  if (failures) process.exitCode = 1;
}
main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error("FAILED:", e?.message ?? e); process.exit(1); });
