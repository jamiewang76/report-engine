import { describe, expect, it } from "vitest";
import type { CacheRow } from "./catalog";
import { runTemplate } from "./engine";
import { pushdown } from "./load";
import { SCHEMA_VERSION, validateTemplate } from "./template";

/** Every timestamp is the company's local calendar date; date-only values keep their date. Synthetic data. */
const ORG = "org-test";
const LA = "America/Los_Angeles";

// Jobs: Create Date is a real timestamp. j1: Nov 30, 6:00 pm Pacific = Dec 1 02:00 UTC → November locally.
// j2: Dec 1, 9:00 am Pacific → December. j3: Nov 15 noon → November.
// Bid Due Date is date-only (midnight UTC): j1's Dec 1 stays Dec 1 in Los Angeles.
const JOBS: CacheRow[] = [
  { org_id: ORG, id: "j1", job_number: "1", name: "Late Nov 30", created_on: "2026-12-01T02:00:00Z", bid_due_at: "2026-12-01T00:00:00+00:00", contract_total: 100 },
  { org_id: ORG, id: "j2", job_number: "2", name: "Dec 1 morning", created_on: "2026-12-01T17:00:00Z", bid_due_at: "2026-11-30T00:00:00+00:00", contract_total: 200 },
  { org_id: ORG, id: "j3", job_number: "3", name: "Mid Nov", created_on: "2026-11-15T20:00:00Z", bid_due_at: null, contract_total: 400 },
];
const run = (def: Record<string, unknown>, timeZone = LA, asOf = "2026-12-16") => {
  const v = validateTemplate({ schemaVersion: SCHEMA_VERSION, dataset: "jobs", columns: [{ ref: "job" }, { ref: "created_on" }, { ref: "bid_due_at" }], ...def }, []);
  if (!v.ok) throw new Error(v.errors.join("; "));
  const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: JOBS, asOf, timeZone });
  if (r.status !== "ok") throw new Error(r.status);
  return r;
};
const names = (r: ReturnType<typeof run>) => r.rows.map((x) => String(x.job).replace(/^\d+ - /, "")).sort();

describe("local dates everywhere (month-end boundary)", () => {
  it("columns show the local date; date-only fields keep theirs", () => {
    const by = new Map(run({}).rows.map((x) => [x.job, x]));
    expect(by.get("1 - Late Nov 30")).toMatchObject({ created_on: "2026-11-30", bid_due_at: "2026-12-01" });
    expect(by.get("2 - Dec 1 morning")).toMatchObject({ created_on: "2026-12-01", bid_due_at: "2026-11-30" });
  });
  it("filters: 'last month' (in December) and 'between Nov 1 and Nov 30' include 6 pm Nov 30 Pacific", () => {
    expect(names(run({ filters: [{ field: "created_on", op: "preset", value: { preset: "last_month" } }] }))).toEqual(["Late Nov 30", "Mid Nov"]);
    expect(names(run({ filters: [{ field: "created_on", op: "between", value: ["2026-11-01", "2026-11-30"] }] }))).toEqual(["Late Nov 30", "Mid Nov"]);
    expect(names(run({ filters: [{ field: "created_on", op: "on", value: "2026-12-01" }] }))).toEqual(["Dec 1 morning"]);
    // in UTC the same job is December 1
    expect(names(run({ filters: [{ field: "created_on", op: "on", value: "2026-12-01" }] }, "UTC"))).toEqual(["Dec 1 morning", "Late Nov 30"]);
  });
  it("groupings and pivots by month put it in November", () => {
    const g = run({ groupBy: [{ field: "created_on", bucket: "month" }], values: [{ id: "c", agg: "sum", field: "contract_total" }] });
    expect(g.groups.map((x) => [x.key, x.values.c])).toEqual([["2026-11", 500], ["2026-12", 200]]);
    const p = run({ groupBy: [{ field: "pipeline_name" }], pivot: { field: "created_on", bucket: "month" }, values: [{ id: "c", agg: "sum", field: "contract_total" }] });
    expect(p.pivot!.totals["2026-11"].c).toBe(500);
    expect(p.pivot!.totals["2026-12"].c).toBe(200);
    // date-only Bid Due Date: Dec 1 stays December, Nov 30 stays November
    const d = run({ groupBy: [{ field: "bid_due_at", bucket: "month" }], values: [{ id: "c", agg: "sum", field: "contract_total" }] });
    expect(d.groups.map((x) => [x.key, x.values.c])).toEqual([["2026-11", 200], ["2026-12", 100], ["__blank__", 400]].map(([k, v]) => [k === "__blank__" ? d.groups[2].key : k, v]));
  });
  it("min/max of a timestamp are local dates", () => {
    const r = run({ values: [{ id: "first", agg: "min", field: "created_on" }, { id: "last", agg: "max", field: "created_on" }] });
    expect(r.totals).toMatchObject({ first: "2026-11-15", last: "2026-12-01" });
  });
  it("the database condition is a day wider each side; the engine applies the exact local date", () => {
    const v = validateTemplate({ schemaVersion: SCHEMA_VERSION, dataset: "jobs", columns: [{ ref: "job" }] }, []);
    if (!v.ok) throw new Error();
    expect(pushdown([{ index: 0, field: "created_on", op: "between", value: ["2026-11-01", "2026-11-30"] }], v.fields, "2026-12-16"))
      .toEqual([{ column: "created_on", kind: "dateFrom", value: "2026-10-31" }, { column: "created_on", kind: "dateTo", value: "2026-12-01" }]);
  });
});
