import { describe, expect, it } from "vitest";
import { dateInTimeZone } from "@/lib/reports/format";
import type { CacheRow } from "./catalog";
import { BLANK_KEY, dateBucket, presetRange, runTemplate, sharePreview, type EngineGroup, type EngineInput } from "./engine";
import { SCHEMA_VERSION, validateTemplate } from "./template";

/**
 * B2 acceptance: engine tests on synthetic fixtures with hand-calculated results (no real customer data).
 */

const ORG = "org-test";
const OTHER = "org-other";
const ASOF = "2026-03-31";

// Jobs: d1 (Ann, Commercial, tags VIP+Repeat), d2 (Bob, Residential, tag Repeat)
const JOBS: CacheRow[] = [
  { org_id: ORG, id: "d1", job_number: "J-100", owner_name: "Ann", pipeline_name: "Commercial", contract_total: 1000, raw: { labels: [1, 2] } },
  { org_id: ORG, id: "d2", job_number: "J-200", owner_name: "Bob", pipeline_name: "Residential", contract_total: 500, raw: { labels: [2] } },
  { org_id: OTHER, id: "d1", job_number: "J-100", owner_name: "Mallory", pipeline_name: "Stolen", raw: {} }, // other org, same id
];
const TAGS = new Map([["1", "VIP"], ["2", "Repeat"]]);

// Invoices. amount total = 700.10; open balance total = 100 + 0 + 200 + 49.95 + 0 = 349.95
const INV: CacheRow[] = [
  { org_id: ORG, id: "i1", number: "INV-1", account_name: "Acme", status: "Sent", amount: 100, paid_amount: 0, credit_applied: 0, invoice_date: "2026-01-15T00:00:00+00:00", due_date: "2026-02-14T00:00:00+00:00", deal_id: "d1", is_deposit: false },
  { org_id: ORG, id: "i2", number: "INV-2", account_name: "Acme", status: "Paid", amount: 250.1, paid_amount: 250.1, credit_applied: 0, invoice_date: "2026-01-20T00:00:00+00:00", due_date: "2026-02-19T00:00:00+00:00", deal_id: "d2", is_deposit: true },
  { org_id: ORG, id: "i3", number: "INV-3", account_name: "Beta Co", status: "Sent", amount: 300.05, paid_amount: 100, credit_applied: 0.05, invoice_date: "2026-02-03T00:00:00+00:00", due_date: "2026-03-05T00:00:00+00:00", deal_id: null, is_deposit: false },
  { org_id: ORG, id: "i4", number: "INV-4", account_name: "Beta Co", status: "Partial Paid", amount: 49.95, paid_amount: 0, credit_applied: 0, invoice_date: "2026-03-31T00:00:00+00:00", due_date: "2026-04-30T00:00:00+00:00", deal_id: "d1", is_deposit: false },
  { org_id: ORG, id: "i5", number: "INV-5", account_name: null, status: "Draft", amount: 0, paid_amount: 0, credit_applied: 0, invoice_date: null, due_date: null, deal_id: "d9", is_deposit: null },
  { org_id: OTHER, id: "x1", number: "LEAK-1", account_name: "Acme", status: "Sent", amount: 99999, paid_amount: 0, credit_applied: 0, invoice_date: "2026-01-15T00:00:00+00:00", deal_id: "d1" },
];

// Bids for Simeone's open/total. Open statuses: Draft, Sent.
const BIDS: CacheRow[] = [
  { org_id: ORG, id: "b1", number: "B-1", owner_name: "Ann", status: "Sent", amount: 100, pre_tax_total: 100, profit: 10, estimate_date: "2026-01-05", deal_id: "d1" },
  { org_id: ORG, id: "b2", number: "B-2", owner_name: "Ann", status: "Won", amount: 200, pre_tax_total: 200, profit: 40, estimate_date: "2026-01-20", deal_id: "d1" },
  { org_id: ORG, id: "b3", number: "B-3", owner_name: "Ann", status: "Draft", amount: 50, pre_tax_total: 50, profit: 5, estimate_date: "2026-02-10", deal_id: "d2" },
  { org_id: ORG, id: "b4", number: "B-4", owner_name: "Bob", status: "Lost", amount: 300, pre_tax_total: 300, profit: 60, estimate_date: "2026-02-11", deal_id: null },
  { org_id: ORG, id: "b5", number: "B-5", owner_name: "Bob", status: "Sent", amount: 0, pre_tax_total: 0, profit: 0, estimate_date: "2026-02-12", deal_id: null },
];

function run(def: object, rows: CacheRow[], extra: Partial<EngineInput> = {}) {
  const v = validateTemplate({ schemaVersion: SCHEMA_VERSION, ...def });
  if (!v.ok) throw new Error(v.errors.join(" | "));
  const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows, jobs: JOBS, asOf: ASOF, tagNames: TAGS, ...extra });
  if (r.status !== "ok") throw new Error(`${r.status}: ${r.message}`);
  return r;
}
const ids = (def: object, rows = INV, extra: Partial<EngineInput> = {}) =>
  run({ columns: [{ ref: "number" }], ...def }, rows, extra).rows.map((r) => r.number);
const inv = (filters: object[], extra: Partial<EngineInput> = {}) => ids({ dataset: "invoices", filters }, INV, extra);
const find = (gs: EngineGroup[], label: string) => gs.find((g) => g.label === label)!;
const close = (x: unknown, y: number) => expect(x as number).toBeCloseTo(y, 10);

// ---------- org isolation ----------

describe("org isolation", () => {
  it("another org's records and jobs never appear, even with the same ids", () => {
    const r = run({ dataset: "invoices", columns: [{ ref: "number" }, { ref: "job.owner_name" }], values: [{ id: "t", agg: "sum", field: "amount" }] }, INV);
    expect(r.rows.map((x) => x.number)).not.toContain("LEAK-1");
    expect(r.rowCount).toBe(5);
    expect(r.totals.t).toBe(700.1);
    expect(r.rows.map((x) => x["job.owner_name"])).not.toContain("Mallory");
  });
});

// ---------- filters ----------

describe("filters: every operator", () => {
  it("text", () => {
    expect(inv([{ field: "status", op: "is", value: "sent" }])).toEqual(["INV-1", "INV-3"]); // case-insensitive
    expect(inv([{ field: "status", op: "is_not", value: "Sent" }])).toEqual(["INV-2", "INV-4", "INV-5"]);
    expect(inv([{ field: "status", op: "any_of", value: ["Paid", "Draft"] }])).toEqual(["INV-2", "INV-5"]);
    expect(inv([{ field: "account_name", op: "contains", value: "co" }])).toEqual(["INV-3", "INV-4"]);
    expect(inv([{ field: "account_name", op: "is_empty" }])).toEqual(["INV-5"]);
    expect(inv([{ field: "account_name", op: "is_not_empty" }])).toEqual(["INV-1", "INV-2", "INV-3", "INV-4"]);
    expect(inv([{ field: "account_name", op: "is_not", value: "Acme" }])).toEqual(["INV-3", "INV-4", "INV-5"]); // blanks included
  });

  it("number / money (incl. computed open balance)", () => {
    expect(inv([{ field: "amount", op: "eq", value: 100 }])).toEqual(["INV-1"]);
    expect(inv([{ field: "amount", op: "ne", value: 100 }])).toEqual(["INV-2", "INV-3", "INV-4", "INV-5"]);
    expect(inv([{ field: "amount", op: "gt", value: 100 }])).toEqual(["INV-2", "INV-3"]);
    expect(inv([{ field: "amount", op: "gte", value: 100 }])).toEqual(["INV-1", "INV-2", "INV-3"]);
    expect(inv([{ field: "amount", op: "lt", value: 100 }])).toEqual(["INV-4", "INV-5"]);
    expect(inv([{ field: "amount", op: "lte", value: 49.95 }])).toEqual(["INV-4", "INV-5"]);
    expect(inv([{ field: "amount", op: "between", value: [49.95, 250.1] }])).toEqual(["INV-1", "INV-2", "INV-4"]);
    expect(inv([{ field: "open_balance", op: "gt", value: 0 }])).toEqual(["INV-1", "INV-3", "INV-4"]);
    expect(inv([{ field: "days_past_due", op: "is_not_empty" }])).toEqual(["INV-1", "INV-3", "INV-4"]);
  });

  it("dates: on / before / after / between / empty", () => {
    expect(inv([{ field: "invoice_date", op: "on", value: "2026-01-20" }])).toEqual(["INV-2"]);
    expect(inv([{ field: "invoice_date", op: "before", value: "2026-01-20" }])).toEqual(["INV-1"]);
    expect(inv([{ field: "invoice_date", op: "after", value: "2026-02-03" }])).toEqual(["INV-4"]);
    expect(inv([{ field: "invoice_date", op: "between", value: ["2026-01-20", "2026-02-03"] }])).toEqual(["INV-2", "INV-3"]); // inclusive
    expect(inv([{ field: "invoice_date", op: "is_empty" }])).toEqual(["INV-5"]);
  });

  it("boolean and tags (through the job link; no job = no tags)", () => {
    expect(inv([{ field: "is_deposit", op: "is_true" }])).toEqual(["INV-2"]);
    expect(inv([{ field: "is_deposit", op: "is_false" }])).toEqual(["INV-1", "INV-3", "INV-4"]); // blank is neither
    expect(inv([{ field: "job.tags", op: "has_any", value: ["vip"] }])).toEqual(["INV-1", "INV-4"]);
    expect(inv([{ field: "job.tags", op: "has_any", value: ["Repeat"] }])).toEqual(["INV-1", "INV-2", "INV-4"]);
    expect(inv([{ field: "job.tags", op: "has_all", value: ["VIP", "Repeat"] }])).toEqual(["INV-1", "INV-4"]);
  });

  it("filters combine with AND", () => {
    expect(inv([{ field: "account_name", op: "is", value: "Acme" }, { field: "status", op: "is", value: "Sent" }])).toEqual(["INV-1"]);
  });

  it("'Ask when running': the runtime value wins; unanswered with no default = no filter", () => {
    const f = [{ field: "invoice_date", op: "between", ask: true }];
    expect(inv(f)).toHaveLength(5);
    expect(inv(f, { params: { 0: ["2026-01-01", "2026-01-31"] } })).toEqual(["INV-1", "INV-2"]);
    const withDefault = [{ field: "status", op: "is", value: "Paid", ask: true }];
    expect(inv(withDefault)).toEqual(["INV-2"]);
    expect(inv(withDefault, { params: { 0: "Draft" } })).toEqual(["INV-5"]);
  });
});

describe("relative date presets (org time zone)", () => {
  it("resolve against the org's today", () => {
    expect(presetRange("today", ASOF)).toEqual({ from: "2026-03-31", to: "2026-03-31" });
    expect(presetRange("this_week", ASOF)).toEqual({ from: "2026-03-30", to: "2026-04-05" }); // Mon–Sun
    expect(presetRange("this_month", ASOF)).toEqual({ from: "2026-03-01", to: "2026-03-31" });
    expect(presetRange("last_month", ASOF)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(presetRange("this_quarter", ASOF)).toEqual({ from: "2026-01-01", to: "2026-03-31" });
    expect(presetRange("last_quarter", ASOF)).toEqual({ from: "2025-10-01", to: "2025-12-31" });
    expect(presetRange("this_year", ASOF)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(presetRange("year_to_date", ASOF)).toEqual({ from: "2026-01-01", to: "2026-03-31" });
    expect(presetRange("last_year", ASOF)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(presetRange("last_n_days", ASOF, 30)).toEqual({ from: "2026-03-02", to: "2026-03-31" }); // 30 days incl. today
    expect(presetRange("next_n_days", ASOF, 7)).toEqual({ from: "2026-03-31", to: "2026-04-06" });
    expect(presetRange("last_month", "2026-01-15")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(presetRange("last_quarter", "2026-02-10")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
    expect(() => presetRange("next_year", ASOF)).toThrow();
  });

  it("filter results follow the org's local date, not UTC", () => {
    const instant = new Date("2026-04-01T03:00:00Z"); // still Mar 31 in Los Angeles, already Apr 1 in UTC
    const thisMonth = [{ field: "invoice_date", op: "preset", value: { preset: "this_month" } }];
    expect(inv(thisMonth, { asOf: dateInTimeZone(instant, "America/Los_Angeles") })).toEqual(["INV-4"]);
    expect(inv(thisMonth, { asOf: dateInTimeZone(instant, "UTC") })).toEqual([]);
    expect(inv([{ field: "invoice_date", op: "preset", value: { preset: "last_n_days", n: 60 } }])).toEqual(["INV-3", "INV-4"]);
    expect(inv([{ field: "invoice_date", op: "preset", value: { preset: "last_quarter" } }])).toEqual([]);
  });
});

// ---------- aggregates ----------

describe("aggregates", () => {
  it("sum, count (records and non-blank), count distinct, average, min, max", () => {
    const r = run({
      dataset: "invoices",
      values: [
        { id: "sum", agg: "sum", field: "amount" },
        { id: "n", agg: "count" },
        { id: "dated", agg: "count", field: "invoice_date" },
        { id: "customers", agg: "count_distinct", field: "account_name" },
        { id: "avg", agg: "avg", field: "amount" },
        { id: "min", agg: "min", field: "amount" },
        { id: "max", agg: "max", field: "amount" },
        { id: "first", agg: "min", field: "invoice_date" },
        { id: "last", agg: "max", field: "invoice_date" },
        { id: "open", agg: "sum", field: "open_balance" },
      ],
    }, INV);
    expect(r.totals).toEqual({ sum: 700.1, n: 5, dated: 4, customers: 2, avg: 140.02, min: 0, max: 300.05, first: "2026-01-15", last: "2026-03-31", open: 349.95 });
    expect(r.values.map((v) => [v.label, v.format])).toEqual([
      ["Sum of Amount", "money"], ["Count", "number"], ["Count of Invoice Date", "number"], ["Distinct of Company", "number"],
      ["Average of Amount", "money"], ["Min of Amount", "money"], ["Max of Amount", "money"], ["Min of Invoice Date", "date"],
      ["Max of Invoice Date", "date"], ["Sum of Balance", "money"],
    ]);
  });

  it("money sums are exact to the cent", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ org_id: ORG, id: `m${i}`, number: `M${i}`, amount: 0.1 }));
    expect(run({ dataset: "invoices", values: [{ id: "s", agg: "sum", field: "amount" }] }, rows).totals.s).toBe(1);
  });

  it("empty data: counts are 0, sums blank, summary formulas blank", () => {
    const r = run({
      dataset: "invoices", columns: [{ ref: "number" }], groupBy: [{ field: "account_name" }],
      values: [{ id: "n", agg: "count" }, { id: "s", agg: "sum", field: "amount" }],
      summaryFormulas: [{ id: "avg", label: "Avg", expr: "s / n" }],
    }, []);
    expect(r).toMatchObject({ rowCount: 0, rows: [], groups: [], totals: { n: 0, s: null, avg: null } });
  });
});

// ---------- Simeone: conditional aggregates + ratio at every level ----------

describe("conditional aggregates and summary formulas (Simeone: open bids / total bids)", () => {
  const OPEN = { field: "status", op: "any_of", value: ["Draft", "Sent"] };
  const def = {
    dataset: "bids",
    groupBy: [{ field: "owner_name" }, { field: "estimate_date", bucket: "month" }],
    values: [
      { id: "open_n", agg: "count", where: [OPEN] },
      { id: "total_n", agg: "count" },
      { id: "open_amt", agg: "sum", field: "amount", where: [OPEN] },
      { id: "total_amt", agg: "sum", field: "amount" },
    ],
    summaryFormulas: [
      { id: "open_pct", label: "Open %", expr: "open_n / total_n", format: "percent" },
      { id: "open_amt_pct", label: "Open % (amount)", expr: "open_amt / total_amt", format: "percent" },
    ],
  };

  it("hand-calculated at the grand total, owner and owner × month levels", () => {
    const r = run(def, BIDS);
    expect(r.totals).toMatchObject({ open_n: 3, total_n: 5, open_amt: 150, total_amt: 650 });
    close(r.totals.open_pct, 3 / 5);
    close(r.totals.open_amt_pct, 150 / 650);

    const ann = find(r.groups, "Ann"), bob = find(r.groups, "Bob");
    expect(ann.values).toMatchObject({ open_n: 2, total_n: 3, open_amt: 150, total_amt: 350 });
    close(ann.values.open_pct, 2 / 3);
    close(ann.values.open_amt_pct, 150 / 350);
    expect(bob.values).toMatchObject({ open_n: 1, total_n: 2, open_amt: 0, total_amt: 300, open_amt_pct: 0 });
    close(bob.values.open_pct, 1 / 2);

    expect(ann.children.map((c) => [c.label, c.values.open_n, c.values.total_n, c.values.open_pct])).toEqual([["Jan 2026", 1, 2, 0.5], ["Feb 2026", 1, 1, 1]]);
    expect(bob.children.map((c) => [c.label, c.values.open_pct])).toEqual([["Feb 2026", 0.5]]);
    // the total is NOT the average of the owners' percents
    expect(r.totals.open_pct).not.toBeCloseTo(((2 / 3) + (1 / 2)) / 2, 5);
  });

  it("divide by zero is blank (shown as –)", () => {
    const r = run({ ...def, groupBy: [], filters: [{ field: "number", op: "is", value: "B-5" }] }, BIDS);
    expect(r.totals).toMatchObject({ total_amt: 0, open_amt: 0, open_amt_pct: null, open_pct: 1 });
  });

  it("sorted by the ratio with Top N", () => {
    const r = run({ ...def, groupBy: [{ field: "owner_name" }], sort: [{ ref: "open_pct", dir: "desc" }], topN: 1 }, BIDS);
    expect(r.groups.map((g) => g.label)).toEqual(["Ann"]);
  });

  it("margin % as a summary formula is weighted at every level (not an average of row percents)", () => {
    const r = run({
      dataset: "bids", groupBy: [{ field: "owner_name" }],
      values: [{ id: "profit_sum", agg: "sum", field: "profit" }, { id: "pre", agg: "sum", field: "pre_tax_total" }],
      summaryFormulas: [{ id: "margin", label: "Margin %", expr: "profit_sum / pre", format: "percent" }],
    }, BIDS);
    close(find(r.groups, "Ann").values.margin, 55 / 350); // rows 10%, 20%, 10% → simple average would be 13.3%
    close(find(r.groups, "Bob").values.margin, 60 / 300);
    close(r.totals.margin, 115 / 650);
  });
});

// ---------- row formulas ----------

describe("row formulas", () => {
  it("per record, money rounded to cents, blanks and ÷0", () => {
    const r = run({
      dataset: "invoices",
      columns: [{ ref: "number" }, { ref: "unpaid" }, { ref: "paid_share" }],
      rowFormulas: [
        { id: "unpaid", label: "Total − Paid", expr: "amount - paid_amount", format: "money" },
        { id: "paid_share", label: "Paid share", expr: "paid_amount / amount", format: "percent" },
      ],
      values: [{ id: "unpaid_sum", agg: "sum", field: "unpaid" }],
    }, INV);
    const by = Object.fromEntries(r.rows.map((x) => [x.number, x]));
    expect(by["INV-3"]).toMatchObject({ unpaid: 200.05 });
    close(by["INV-3"].paid_share, 100 / 300.05);
    expect(by["INV-5"]).toMatchObject({ unpaid: 0, paid_share: null }); // 0 / 0
    expect(r.totals.unpaid_sum).toBe(100 + 0 + 200.05 + 49.95 + 0);
  });
});

// ---------- grouping ----------

describe("grouping", () => {
  it("date buckets: day, week (Monday), month, quarter, year", () => {
    expect(dateBucket("2026-03-31", "day")).toEqual({ key: "2026-03-31", label: "Mar 31, 2026" });
    expect(dateBucket("2026-03-31", "week")).toEqual({ key: "2026-03-30", label: "Week of Mar 30, 2026" });
    expect(dateBucket("2026-03-29", "week")).toEqual({ key: "2026-03-23", label: "Week of Mar 23, 2026" }); // Sunday
    expect(dateBucket("2026-03-31", "month")).toEqual({ key: "2026-03", label: "Mar 2026" });
    expect(dateBucket("2026-03-31", "quarter")).toEqual({ key: "2026-Q1", label: "Q1 2026" });
    expect(dateBucket("2026-03-31", "year")).toEqual({ key: "2026", label: "2026" });
  });

  it("grouped by month: chronological, blanks last, subtotals add up to the grand total", () => {
    const r = run({ dataset: "invoices", groupBy: [{ field: "invoice_date", bucket: "month" }], values: [{ id: "s", agg: "sum", field: "amount" }, { id: "n", agg: "count" }] }, INV);
    expect(r.groups.map((g) => [g.label, g.values.s, g.count])).toEqual([["Jan 2026", 350.1, 2], ["Feb 2026", 300.05, 1], ["Mar 2026", 49.95, 1], ["(blank)", 0, 1]]);
    expect(r.groups.reduce((a, g) => a + (g.values.n as number), 0)).toBe(r.totals.n);
  });

  it("two levels through the job link; records without a job group under (blank)", () => {
    const r = run({ dataset: "invoices", groupBy: [{ field: "job.owner_name" }, { field: "status" }], values: [{ id: "s", agg: "sum", field: "amount" }] }, INV);
    expect(r.groups.map((g) => [g.label, g.values.s])).toEqual([["Ann", 149.95], ["Bob", 250.1], ["(blank)", 300.05]]);
    expect(find(r.groups, "Ann").children.map((c) => c.label)).toEqual(["Partial Paid", "Sent"]);
    expect(r.groupLabels).toEqual(["Job: Owner", "Status"]);
  });

  it("text groups merge case variants; sorted by a value with direction", () => {
    const rows = [...INV.slice(0, 4), { ...INV[0], id: "i6", number: "INV-6", account_name: "ACME ", amount: 1 }];
    const r = run({ dataset: "invoices", groupBy: [{ field: "account_name" }], values: [{ id: "s", agg: "sum", field: "amount" }], sort: [{ ref: "s", dir: "asc" }] }, rows);
    expect(r.groups.map((g) => [g.label, g.values.s])).toEqual([["Beta Co", 350], ["Acme", 351.1]]);
  });
});

// ---------- pivot ----------

describe("pivot", () => {
  it("rows × month columns with row, column and grand totals (gaps filled, blank column last)", () => {
    const r = run({
      dataset: "invoices", groupBy: [{ field: "account_name" }],
      pivot: { field: "invoice_date", bucket: "month" },
      values: [{ id: "s", agg: "sum", field: "amount" }],
    }, INV);
    expect(r.pivot!.columns.map((c) => c.label)).toEqual(["Jan 2026", "Feb 2026", "Mar 2026", "(blank)"]);
    const cell = (g: EngineGroup, k: string) => g.cells![k].s;
    const acme = find(r.groups, "Acme"), beta = find(r.groups, "Beta Co"), blank = find(r.groups, "(blank)");
    expect([cell(acme, "2026-01"), cell(acme, "2026-02"), cell(acme, "2026-03")]).toEqual([350.1, null, null]);
    expect([cell(beta, "2026-02"), cell(beta, "2026-03")]).toEqual([300.05, 49.95]);
    expect(cell(blank, BLANK_KEY)).toBe(0);
    expect([acme.values.s, beta.values.s, blank.values.s]).toEqual([350.1, 350, 0]); // row totals
    expect(Object.fromEntries(Object.entries(r.pivot!.totals).map(([k, v]) => [k, v.s]))).toEqual({ "2026-01": 350.1, "2026-02": 300.05, "2026-03": 49.95, [BLANK_KEY]: 0 });
    expect(r.totals.s).toBe(700.1);
  });

  it("fills empty months between the first and last", () => {
    const r = run({ dataset: "invoices", pivot: { field: "invoice_date", bucket: "month" }, values: [{ id: "n", agg: "count" }] }, [INV[0], INV[3]]);
    expect(r.pivot!.columns.map((c) => c.key)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(r.pivot!.totals["2026-02"].n).toBe(0);
  });

  it("quarter and year columns; summary formulas per cell", () => {
    const r = run({
      dataset: "bids", pivot: { field: "estimate_date", bucket: "quarter" },
      values: [{ id: "o", agg: "count", where: [{ field: "status", op: "any_of", value: ["Draft", "Sent"] }] }, { id: "t", agg: "count" }],
      summaryFormulas: [{ id: "pct", label: "Open %", expr: "o / t", format: "percent" }],
    }, [...BIDS, { org_id: ORG, id: "b6", number: "B-6", owner_name: "Ann", status: "Won", amount: 1, estimate_date: "2026-07-01" }]);
    expect(r.pivot!.columns.map((c) => c.label)).toEqual(["Q1 2026", "Q2 2026", "Q3 2026"]);
    expect(r.pivot!.totals["2026-Q1"]).toMatchObject({ o: 3, t: 5, pct: 0.6 });
    expect(r.pivot!.totals["2026-Q2"]).toMatchObject({ o: 0, t: 0, pct: null });
    expect(r.pivot!.totals["2026-Q3"]).toMatchObject({ o: 0, t: 1, pct: 0 });
  });

  it("text pivot over 24 values asks to narrow; too many date columns too", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ org_id: ORG, id: `v${i}`, number: `V${i}`, account_name: `C${i}`, amount: 1, invoice_date: `20${String(10 + Math.floor(i / 2)).padStart(2, "0")}-01-01` }));
    const v = validateTemplate({ schemaVersion: 1, dataset: "invoices", pivot: { field: "account_name" }, values: [{ id: "n", agg: "count" }] });
    if (!v.ok) throw new Error();
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: many, asOf: ASOF });
    expect(r).toMatchObject({ status: "pivot_too_wide", message: expect.stringMatching(/"Company" has 25 different values.*at most 24/) });
    const d = validateTemplate({ schemaVersion: 1, dataset: "invoices", pivot: { field: "invoice_date", bucket: "month" }, values: [{ id: "n", agg: "count" }] });
    if (!d.ok) throw new Error();
    expect(runTemplate({ def: d.value, fields: d.fields, orgId: ORG, rows: many, asOf: ASOF }).status).toBe("pivot_too_wide"); // 12 years of months
  });
});

// ---------- job join, columns, links, sort, limits ----------

describe("job fields, columns and sorting", () => {
  it("joins Job fields by job id; POs (no job id) by job number; no job = blank", () => {
    const r = run({ dataset: "invoices", columns: [{ ref: "number" }, { ref: "job.owner_name" }, { ref: "job.pipeline_name" }, { ref: "job.contract_total" }, { ref: "job.job_number" }] }, INV);
    expect(r.rows.map((x) => [x.number, x["job.owner_name"], x["job.contract_total"]])).toEqual([
      ["INV-1", "Ann", 1000], ["INV-2", "Bob", 500], ["INV-3", null, null], ["INV-4", "Ann", 1000], ["INV-5", null, null],
    ]);
    expect(r.rows[0]).toMatchObject({ "job.job_number": "J-100", "job.job_number__id": "d1" }); // link target = the job
    const po = run({ dataset: "purchase_orders", columns: [{ ref: "number" }, { ref: "job.owner_name" }] },
      [{ org_id: ORG, id: "p1", number: "PO-1", deal_id: null, job_number: "J-200" }, { org_id: ORG, id: "p2", number: "PO-2", deal_id: null, job_number: "J-404" }]);
    expect(po.rows.map((x) => x["job.owner_name"])).toEqual(["Bob", null]);
    expect(po.rows[0]).toMatchObject({ number: "PO-1", "number__id": "p1" });
  });

  it("columns carry labels and formats; rows sort by columns (nulls last) and Top N", () => {
    const r = run({
      dataset: "invoices",
      columns: [{ ref: "number" }, { ref: "account_name", label: "Client" }, { ref: "amount" }],
      sort: [{ ref: "account_name", dir: "desc" }, { ref: "amount", dir: "desc" }],
      topN: 3,
    }, INV);
    expect(r.columns.map((c) => [c.label, c.format])).toEqual([["Invoice", "text"], ["Client", "text"], ["Amount", "money"]]);
    expect(r.rows.map((x) => x.number)).toEqual(["INV-3", "INV-4", "INV-2"]);
    expect(r.rowCount).toBe(5);
  });

  it("preview is capped; the full result stays for exports", () => {
    const r = run({ dataset: "invoices", columns: [{ ref: "number" }] }, INV, { limits: { previewRows: 2 } as never });
    expect([r.preview.length, r.rows.length, r.truncated]).toEqual([2, 5, true]);
  });
});

describe("limits", () => {
  it("over 50,000 matching records: 'Narrow your filters'", () => {
    const rows = Array.from({ length: 50_001 }, (_, i) => ({ org_id: ORG, id: `r${i}`, number: `N${i}`, amount: 1, status: i === 0 ? "Paid" : "Sent" }));
    const v = validateTemplate({ schemaVersion: 1, dataset: "invoices", values: [{ id: "n", agg: "count" }] });
    if (!v.ok) throw new Error();
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows, asOf: ASOF });
    expect(r).toEqual({ status: "too_many_rows", rowCount: 50_001, message: "50,001 invoices match; the limit is 50,000. Narrow your filters." });
    // the limit counts matching records: a filter that narrows it runs fine
    expect(run({ dataset: "invoices", values: [{ id: "n", agg: "count" }], filters: [{ field: "status", op: "is", value: "Paid" }] }, rows).totals.n).toBe(1);
  });
});

describe("performance", () => {
  it("20,000 invoices, job join, grouped + pivoted by month with conditional values and a summary formula: under 3 s", () => {
    let seed = 42;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const owners = ["Ann", "Bob", "Cy", "Di", "Ed"];
    const jobs: CacheRow[] = Array.from({ length: 2000 }, (_, i) => ({ org_id: ORG, id: `d${i}`, job_number: `J${i}`, owner_name: owners[i % 5], raw: { labels: [i % 3] } }));
    const rows: CacheRow[] = Array.from({ length: 20_000 }, (_, i) => {
      const amount = Math.round(rnd() * 100_000) / 100;
      return {
        org_id: ORG, id: `i${i}`, number: `INV-${i}`, account_name: `Customer ${i % 300}`, status: ["Sent", "Paid", "Partial Paid", "Draft"][i % 4],
        amount, paid_amount: i % 4 === 1 ? amount : 0, credit_applied: 0,
        invoice_date: `2025-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}T00:00:00+00:00`,
        due_date: "2025-12-31T00:00:00+00:00", deal_id: `d${i % 2000}`,
      };
    });
    const t0 = performance.now();
    const r = run({
      dataset: "invoices",
      columns: [{ ref: "number" }, { ref: "account_name" }, { ref: "amount" }, { ref: "open_balance" }],
      groupBy: [{ field: "job.owner_name" }, { field: "status" }],
      pivot: { field: "invoice_date", bucket: "month" },
      values: [
        { id: "total", agg: "sum", field: "amount" },
        { id: "open", agg: "sum", field: "open_balance", where: [{ field: "status", op: "any_of", value: ["Sent", "Partial Paid"] }] },
      ],
      summaryFormulas: [{ id: "open_pct", label: "Open %", expr: "open / total", format: "percent" }],
      sort: [{ ref: "total", dir: "desc" }],
    }, rows, { jobs });
    const ms = performance.now() - t0;
    expect(r.rowCount).toBe(20_000);
    expect(r.pivot!.columns).toHaveLength(12);
    expect(r.groups).toHaveLength(5);
    // grand total = Σ owner subtotals = Σ month column totals
    const sumOf = (xs: unknown[]) => Math.round((xs as number[]).reduce((a, b) => a + b, 0) * 100) / 100;
    expect(sumOf(r.groups.map((g) => g.values.total))).toBe(r.totals.total);
    expect(sumOf(Object.values(r.pivot!.totals).map((c) => c.total))).toBe(r.totals.total);
    expect(ms).toBeLessThan(3000);
  });
});

describe("percents", () => {
  it("CRM percents are fractions (the API sends winProbability 0.5 for 50%), used as is for filters, values and display", () => {
    const jobs: CacheRow[] = [
      { org_id: ORG, id: "p1", owner_name: "Ann", win_probability: 0.5 },
      { org_id: ORG, id: "p2", owner_name: "Ann", win_probability: 0.9 },
      { org_id: ORG, id: "p3", owner_name: "Bob", win_probability: 0.1 },
      { org_id: ORG, id: "p4", owner_name: "Bob", win_probability: null },
    ];
    const r = run({
      dataset: "jobs", columns: [{ ref: "win_probability" }], filters: [{ field: "win_probability", op: "gte", value: 0.5 }],
      values: [{ id: "lo", agg: "min", field: "win_probability" }, { id: "hi", agg: "max", field: "win_probability" }],
    }, jobs);
    expect(r.rowCount).toBe(2);
    expect(r.totals).toEqual({ lo: 0.5, hi: 0.9 });
    expect(r.preview.map((x) => x.win_probability)).toEqual([0.5, 0.9]);
  });
});

describe("grouped preview shares the row cap across groups", () => {
  const g = (key: string, count: number, children: EngineGroup[] = []): EngineGroup =>
    ({ key, label: key, level: 0, count, values: {}, children }) as EngineGroup;
  const rows = (path: string[], n: number) => Array.from({ length: n }, (_, i) => ({ _id: `${path.join("/")}#${i}`, __g: path }));

  it("every group gets records, in group order, within the cap", () => {
    // a big group first would have used the whole cap before; now the small groups after it show too
    const groups = [g("A", 0, [g("big", 20), g("one", 1)]), g("B", 0, [g("two", 2)])];
    const detail = [...rows(["A", "big"], 20), ...rows(["B", "two"], 2), ...rows(["A", "one"], 1)];
    const p = sharePreview(groups, detail, 10);
    expect(p).toHaveLength(10);
    expect(p.filter((r) => (r.__g as string[])[1] === "one")).toHaveLength(1);
    expect(p.filter((r) => (r.__g as string[])[1] === "two")).toHaveLength(2);
    expect(p.filter((r) => (r.__g as string[])[1] === "big").map((r) => r._id)).toEqual(rows(["A", "big"], 7).map((r) => r._id)); // keeps sort order
  });

  it("under the cap everything shows; groups cut by Top N are left out", () => {
    const detail = [...rows(["x"], 3), ...rows(["y"], 2)];
    expect(sharePreview([g("x", 3), g("y", 2)], detail, 500)).toHaveLength(5);
    expect(sharePreview([g("y", 2)], detail, 500).map((r) => r._id)).toEqual(["y#0", "y#1"]);
  });

  it("more groups than the cap: one record each for the first groups", () => {
    const gs = Array.from({ length: 5 }, (_, i) => g(`k${i}`, 2));
    const detail = gs.flatMap((x) => rows([x.key], 2));
    expect(sharePreview(gs, detail, 3).map((r) => r._id)).toEqual(["k0#0", "k1#0", "k2#0"]);
  });

  it("a plain record Count is flagged so the page doesn't show a second Count", () => {
    const v = validateTemplate({ schemaVersion: 1, dataset: "invoices", groupBy: [{ field: "status" }], values: [
      { id: "n", agg: "count" }, { id: "paid", agg: "count", where: [{ field: "status", op: "any_of", value: ["Paid"] }] }] });
    if (!v.ok) throw new Error(v.errors.join("; "));
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: "o1", rows: [], asOf: "2026-06-15" });
    if (r.status !== "ok") throw new Error(r.status);
    expect(r.values.map((x) => !!x.recordCount)).toEqual([true, false]);
  });
});

describe("grouped + split into columns: records open under their group (e.g. Job → its WOs by month)", () => {
  it("each record carries its column and its own values, and they add up to the group's cells", () => {
    const r = run({
      dataset: "invoices", columns: [{ ref: "number" }], groupBy: [{ field: "job.job_number" }],
      pivot: { field: "invoice_date", bucket: "month" }, values: [{ id: "n", agg: "count" }, { id: "amt", agg: "sum", field: "amount" }],
    }, INV);
    const j100 = r.rows.filter((x) => (x.__g as string[])[0] === "j-100");
    expect(j100.map((x) => [x.number, x.__p, (x.__v as Record<string, unknown>).n, (x.__v as Record<string, unknown>).amt]))
      .toEqual([["INV-1", "2026-01", 1, 100], ["INV-4", "2026-03", 1, 49.95]]);
    const g = find(r.groups, "J-100");
    for (const col of r.pivot!.columns) {
      const inCol = j100.filter((x) => x.__p === col.key);
      expect(g.cells![col.key].n).toBe(inCol.length);
    }
    // without a pivot, records carry no column
    expect(run({ dataset: "invoices", columns: [{ ref: "number" }], groupBy: [{ field: "status" }] }, INV).rows[0].__p).toBeUndefined();
  });
});

describe("weighted amount (Sales Forecast)", () => {
  it("amount × win probability: 40% of 10,000 is 4,000 (not 40)", () => {
    const jobs: CacheRow[] = [
      { org_id: ORG, id: "w1", owner_name: "Ann", raw: { amount: 1000000 }, win_probability: 0.4 }, // Jobs Amount: the raw job, in CRM cents ($10,000)
      { org_id: ORG, id: "w2", owner_name: "Ann", raw: { amount: 250000 }, win_probability: 0.1 },
      { org_id: ORG, id: "w3", owner_name: "Ann", raw: { amount: 99900 }, win_probability: null },
    ];
    const r = run({
      dataset: "jobs", columns: [{ ref: "amount" }, { ref: "weighted" }], rowFormulas: [{ id: "weighted", label: "Weighted", expr: "amount * win_probability", format: "money" }],
      values: [{ id: "wtd", agg: "sum", field: "weighted" }],
    }, jobs);
    expect(r.preview.map((x) => x.weighted)).toEqual([4000, 250, 0]); // blank probability counts as 0
    expect(r.totals.wtd).toBe(4250);
  });
});
