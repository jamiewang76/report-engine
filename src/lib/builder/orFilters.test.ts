import { describe, expect, it } from "vitest";
import type { CacheRow } from "./catalog";
import { describeDefinition, describeFilters } from "./describe";
import { runTemplate } from "./engine";
import { pushdown } from "./load";
import { fieldMap } from "./catalog";
import { SCHEMA_VERSION, validateTemplate } from "./template";

/** OR filter groups: every ungrouped filter, and every filter of at least one group. Synthetic data. */
const ORG = "org-test";
const JOBS: CacheRow[] = [
  { org_id: ORG, id: "j1", job_number: "1", name: "A", stage_name: "ITB", owner_name: "Bo", raw: { amount: 1000000 }, pipeline_name: "Retail" },
  { org_id: ORG, id: "j2", job_number: "2", name: "B", stage_name: "Pricing", owner_name: "Ann", raw: { amount: 9000000 }, pipeline_name: "Retail" },
  { org_id: ORG, id: "j3", job_number: "3", name: "C", stage_name: "Pricing", owner_name: "Ann", raw: { amount: 2000000 }, pipeline_name: "Retail" },
  { org_id: ORG, id: "j4", job_number: "4", name: "D", stage_name: "ITB", owner_name: "Ann", raw: { amount: 8000000 }, pipeline_name: "Commercial" },
  { org_id: ORG, id: "j5", job_number: "5", name: "E", stage_name: "Won", owner_name: "Bo", raw: { amount: 7000000 }, pipeline_name: "Retail" },
];
// Pipeline is Retail, and (Stage is ITB, or Owner is Ann and Amount > 50,000)
const FILTERS = [
  { field: "pipeline_name", op: "is", value: "Retail" },
  { field: "stage_name", op: "is", value: "ITB", group: 1 },
  { field: "owner_name", op: "is", value: "Ann", group: 2, ask: true, label: "Owner" },
  { field: "amount", op: "gt", value: 50000, group: 2 },
];
const make = (filters: unknown[]) => {
  const v = validateTemplate({ schemaVersion: SCHEMA_VERSION, dataset: "jobs", columns: [{ ref: "job" }], filters }, []);
  if (!v.ok) throw new Error(v.errors.join("; "));
  return v;
};
const run = (filters: unknown[], params: Record<string, unknown> = {}) => {
  const v = make(filters);
  const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: JOBS, asOf: "2026-12-17", params });
  if (r.status !== "ok") throw new Error(r.status);
  return { names: r.rows.map((x) => String(x.job).replace(/^\d+ - /, "")).sort(), r, v };
};

describe("OR filter groups", () => {
  it("matches every ungrouped filter and at least one group", () => {
    expect(run(FILTERS).names).toEqual(["A", "B"]); // A: ITB; B: Ann > 50k; C: Ann but 20k; D: not Retail; E: neither
  });
  it("one group alone is just more filters; no groups is AND as before", () => {
    expect(run(FILTERS.slice(0, 2)).names).toEqual(["A"]);
    expect(run(FILTERS.map(({ group, ...f }) => f).slice(0, 3)).names).toEqual([]);
  });
  it("an asked filter answered (All) leaves its group with the rest of its filters; a group with nothing left drops the OR", () => {
    const f3 = make(FILTERS).value.filters[2].id!;
    expect(run(FILTERS.map((f) => (f.ask ? { ...f, value: undefined } : f))).names).toEqual(["A", "B", "E"]); // group 2: Amount > 50k only
    expect(run(FILTERS, { [f3]: "Bo" }).names).toEqual(["A", "E"]);
    const onlyAsk = [FILTERS[0], FILTERS[1], { ...FILTERS[2], value: undefined }];
    expect(run(onlyAsk).names).toEqual(["A", "B", "C", "E"]); // group 2 is "(All)": everything in Retail
  });
  it("OR groups never narrow the database read; ungrouped filters still do", () => {
    const { r, v } = run(FILTERS);
    const conds = pushdown(r.appliedFilters, v.fields, "2026-12-17");
    expect(conds.every((c) => c.column === "pipeline_name")).toBe(true);
  });
  it("Notes and the report header say it in words", () => {
    const { r, v } = run(FILTERS);
    const fields = fieldMap(v.fields);
    expect(describeFilters(r.appliedFilters, fields)).toEqual(["Pipeline is Retail", "Any of: Stage is ITB or (Owner is Ann and Amount greater than 50,000.00)"].map((s, i) => (i === 1 ? expect.stringMatching(/^Any of: Stage is ITB or \(Owner is Ann and Amount .*50/) : s)));
    expect(describeDefinition(v.value, fields).find(([k]) => k === "Filters")![1]).toMatch(/Any of: .* or \(Owner is Ann \(asked when running\) and/);
  });
  it("validation: groups 1–5; not inside a value's conditions", () => {
    expect(() => make([{ ...FILTERS[1], group: 6 }])).toThrow();
    const v = validateTemplate({ schemaVersion: SCHEMA_VERSION, dataset: "jobs", columns: [{ ref: "job" }], values: [{ id: "n", agg: "count", where: [{ ...FILTERS[1] }] }] }, []);
    expect(v.ok).toBe(false);
  });
});
