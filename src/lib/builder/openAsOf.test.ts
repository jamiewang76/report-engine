import { describe, expect, it } from "vitest";
import { fieldMap, type CacheRow } from "./catalog";
import { describeFilter } from "./describe";
import { runTemplate } from "./engine";
import { fieldsUsed, pushdown } from "./load";
import { opsFor, resolveFilters, SCHEMA_VERSION, validateTemplate } from "./template";

/** "Open as of": won on or before the date and not closed by then. Synthetic jobs. */
const ORG = "org-test";
const D = "2026-06-30";
// j1 won before, never closed → open. j2 won after → no. j3 closed before → no. j4 closed after → open.
// j5 won ON the date → open. j6 closed ON the date → not open (closed by then). j7 never won → no.
const JOBS: CacheRow[] = [
  { org_id: ORG, id: "j1", job_number: "1", name: "Never closed", won_date: "2026-01-10T00:00:00+00:00", closed_date: null, contract_total: 100 },
  { org_id: ORG, id: "j2", job_number: "2", name: "Won after", won_date: "2026-07-01T00:00:00+00:00", closed_date: null, contract_total: 200 },
  { org_id: ORG, id: "j3", job_number: "3", name: "Closed before", won_date: "2026-02-01T00:00:00+00:00", closed_date: "2026-06-29T00:00:00+00:00", contract_total: 400 },
  { org_id: ORG, id: "j4", job_number: "4", name: "Closed after", won_date: "2026-03-01T00:00:00+00:00", closed_date: "2026-07-15T00:00:00+00:00", contract_total: 800 },
  { org_id: ORG, id: "j5", job_number: "5", name: "Won on the day", won_date: "2026-06-30T00:00:00+00:00", closed_date: null, contract_total: 1600 },
  { org_id: ORG, id: "j6", job_number: "6", name: "Closed on the day", won_date: "2026-01-05T00:00:00+00:00", closed_date: "2026-06-30T00:00:00+00:00", contract_total: 3200 },
  { org_id: ORG, id: "j7", job_number: "7", name: "Not won", won_date: null, closed_date: null, contract_total: 6400 },
  { org_id: "org-other", id: "jx", job_number: "9", name: "Leak", won_date: "2026-01-01T00:00:00+00:00", closed_date: null, contract_total: 1 },
];
const def = (value: unknown, ask = false) => ({
  schemaVersion: SCHEMA_VERSION, dataset: "jobs", columns: [{ ref: "job" }],
  filters: [{ field: "won_date", op: "open_as_of", value, ...(ask ? { ask: true, label: "Open as of" } : {}) }, { field: "won_date", op: "is_not_empty" }],
  values: [{ id: "contract", agg: "sum", field: "contract_total" }],
});
const run = (d: unknown, opts: { asOf?: string; params?: Record<string, unknown> } = {}) => {
  const v = validateTemplate(d, []);
  if (!v.ok) throw new Error(v.errors.join("; "));
  const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: JOBS, asOf: opts.asOf ?? "2026-12-16", params: opts.params });
  if (r.status !== "ok") throw new Error(r.status);
  return { names: r.rows.map((x) => String(x.job).replace(/^\d+ - /, "")).sort(), contract: r.totals.contract };
};

describe("Open as of", () => {
  it("won on or before the date, and not closed by then (date boundaries included)", () => {
    expect(run(def(D))).toEqual({ names: ["Closed after", "Never closed", "Won on the day"], contract: 100 + 800 + 1600 });
  });
  it("a day earlier: the job won that day isn't open yet, the one closed that day still is", () => {
    expect(run(def("2026-06-29")).names).toEqual(["Closed after", "Closed on the day", "Never closed"]);
  });
  it("today = the org's today (asOf); Ask when running answers win", () => {
    expect(run(def("today"), { asOf: D }).names).toEqual(["Closed after", "Never closed", "Won on the day"]);
    expect(run(def("today"), { asOf: "2026-12-16" }).names).toEqual(["Never closed", "Won after", "Won on the day"]); // j4 closed Jul 15
    expect(run(def("today", true), { asOf: "2026-12-16", params: { "0": D } }).names).toEqual(["Closed after", "Never closed", "Won on the day"]);
  });
  it("works on Job: Won Date from another dataset (the record's job)", () => {
    const inv: CacheRow[] = [
      { org_id: ORG, id: "i1", number: "INV-1", deal_id: "j1", amount: 10 }, { org_id: ORG, id: "i2", number: "INV-2", deal_id: "j3", amount: 20 },
      { org_id: ORG, id: "i3", number: "INV-3", deal_id: "j4", amount: 30 }, { org_id: ORG, id: "i4", number: "INV-4", deal_id: null, amount: 40 },
    ];
    const v = validateTemplate({ schemaVersion: SCHEMA_VERSION, dataset: "invoices", columns: [{ ref: "number" }], filters: [{ field: "job.won_date", op: "open_as_of", value: D }] }, []);
    if (!v.ok) throw new Error(v.errors.join("; "));
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: inv, jobs: JOBS, asOf: D });
    if (r.status !== "ok") throw new Error(r.status);
    expect(r.rows.map((x) => x.number).sort()).toEqual(["INV-1", "INV-3"]); // no job → not open
  });
  it("only Won Date offers it; values are a date or today", () => {
    const fields = validateTemplate(def(D), []);
    if (!fields.ok) throw new Error();
    const byId = fieldMap(fields.fields);
    expect(opsFor(byId.get("won_date")!)).toContain("open_as_of");
    expect(opsFor(byId.get("closed_date")!)).not.toContain("open_as_of");
    const bad = validateTemplate({ ...def(D), filters: [{ field: "created_on", op: "open_as_of", value: D }] }, []);
    expect(!bad.ok && bad.errors.join()).toMatch(/works on Won Date/);
    expect(validateTemplate(def("yesterday"), []).ok).toBe(false);
    expect(validateTemplate({ ...def(undefined, true) }, []).ok).toBe(true); // asked, no default
    const a = validateTemplate(def("today", true), []);
    if (!a.ok) throw new Error();
    expect(resolveFilters(a.value, a.fields, { "0": "June 30" }).ok).toBe(false); // an answer must be a date or today
    expect(resolveFilters(a.value, a.fields, { "0": D }).ok).toBe(true);
  });
  it("loader reads Closed Date too and narrows Won Date in the database; Notes read 'Open as of …'", () => {
    const v = validateTemplate(def(D), []);
    if (!v.ok) throw new Error();
    expect(fieldsUsed(v.value, v.fields).map((f) => f.id)).toEqual(expect.arrayContaining(["won_date", "closed_date"]));
    expect(pushdown([{ index: 0, field: "won_date", op: "open_as_of", value: D }], v.fields, "2026-12-16")).toEqual([{ column: "won_date", kind: "dateTo", value: "2026-07-01" }]); // a day of margin: the database compares UTC dates
    expect(pushdown([{ index: 0, field: "won_date", op: "open_as_of", value: "today" }], v.fields, "2026-12-16")).toEqual([{ column: "won_date", kind: "dateTo", value: "2026-12-17" }]);
    const byId = fieldMap(v.fields);
    expect(describeFilter({ field: "won_date", op: "open_as_of", value: D }, byId)).toMatch(/^Open as of (2026-06-30|6\/30\/2026|Jun 30, 2026)$/);
    expect(describeFilter({ field: "won_date", op: "open_as_of", value: "today" }, byId)).toBe("Open as of today");
  });
});
