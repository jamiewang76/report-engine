import { describe, expect, it } from "vitest";
import type { CacheRow } from "./catalog";
import { runTemplate, type EngineGroup } from "./engine";
import { SCHEMA_VERSION, validateTemplate } from "./template";

/**
 * "Sum, once per job": a Job's figure on a dataset with several rows per job counts once per job at every level.
 * Synthetic fixtures; every expected number is worked out by hand in the comments.
 */
const ORG = "org-test";
const ASOF = "2026-03-31";

// Owners: Ann has J1 (budget 1,000) and J2 (budget 2,000.50); Bob has J3 (budget 500). Sum of distinct jobs = 3,500.50.
const JOBS: CacheRow[] = [
  { org_id: ORG, id: "j1", job_number: "1", name: "Alpha", owner_name: "Ann", labor_cost: 1000 },
  { org_id: ORG, id: "j2", job_number: "2", name: "Beta", owner_name: "Ann", labor_cost: 2000.5 },
  { org_id: ORG, id: "j3", job_number: "3", name: "Gamma", owner_name: "Bob", labor_cost: 500 },
  { org_id: "org-other", id: "j9", job_number: "9", name: "Leak", owner_name: "Ann", labor_cost: 99999 },
];
// Work orders (committed labor), several per job, in Jan and Feb:
//   J1: 100 (Jan) + 200 (Jan) + 300 (Feb) = 600      J2: 50 (Jan) + 450 (Feb) = 500      J3: 125 (Feb) ×2 + 250 (Feb) = 500
//   No job: 40 (Jan): counts in committed (1,640 total) but has no budget.
const WO: CacheRow[] = [
  { org_id: ORG, id: "w1", deal_id: "j1", amount: 100, order_date: "2026-01-05" },
  { org_id: ORG, id: "w2", deal_id: "j1", amount: 200, order_date: "2026-01-20" },
  { org_id: ORG, id: "w3", deal_id: "j1", amount: 300, order_date: "2026-02-02" },
  { org_id: ORG, id: "w4", deal_id: "j2", amount: 50, order_date: "2026-01-11" },
  { org_id: ORG, id: "w5", deal_id: "j2", amount: 450, order_date: "2026-02-15" },
  { org_id: ORG, id: "w6", deal_id: "j3", amount: 125, order_date: "2026-02-01" },
  { org_id: ORG, id: "w7", deal_id: "j3", amount: 125, order_date: "2026-02-03" },
  { org_id: ORG, id: "w8", deal_id: "j3", amount: 250, order_date: "2026-02-04" },
  { org_id: ORG, id: "w9", deal_id: null, amount: 40, order_date: "2026-01-30" },
  { org_id: "org-other", id: "wx", deal_id: "j9", amount: 1, order_date: "2026-01-01" },
];

const base = {
  schemaVersion: SCHEMA_VERSION, dataset: "work_orders", columns: [{ ref: "number" }],
  values: [
    { id: "budget", agg: "sum_per_job", field: "job.labor_cost", label: "Budget" },
    { id: "committed", agg: "sum", field: "amount", label: "Committed" },
  ],
  summaryFormulas: [{ id: "pct", label: "% committed", expr: "committed / budget", format: "percent" }],
};
const run = (extra: Record<string, unknown>) => {
  const v = validateTemplate({ ...base, ...extra }, []);
  if (!v.ok) throw new Error(v.errors.join("; "));
  const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: WO, jobs: JOBS, asOf: ASOF });
  if (r.status !== "ok") throw new Error(r.status);
  return r;
};
const byLabel = (gs: EngineGroup[]) => new Map(gs.map((g) => [g.label, g]));

describe("Sum, once per job", () => {
  it("owner → job: job rows, owner subtotals and grand total add each job once", () => {
    const r = run({ groupBy: [{ field: "job.owner_name" }, { field: "job.job" }] });
    const owners = byLabel(r.groups);
    const ann = owners.get("Ann")!, bob = owners.get("Bob")!;
    const annJobs = byLabel(ann.children);
    expect(annJobs.get("1 - Alpha")!.values).toMatchObject({ budget: 1000, committed: 600, pct: 0.6 });
    expect(annJobs.get("2 - Beta")!.values).toMatchObject({ budget: 2000.5, committed: 500 });
    expect(ann.values.budget).toBe(3000.5); // 1,000 + 2,000.50 (max would give 2,000.50)
    expect(ann.values.committed).toBe(1100);
    expect(ann.values.pct).toBeCloseTo(1100 / 3000.5, 10);
    expect(bob.values).toMatchObject({ budget: 500, committed: 500, pct: 1 }); // 3 WOs, budget once
    expect(r.totals.budget).toBe(3500.5); // 1,000 + 2,000.50 + 500
    expect(r.totals.committed).toBe(1640); // 600 + 500 + 500 + 40 (no job)
    expect(r.totals.pct).toBeCloseTo(1640 / 3500.5, 10); // 46.85%, not 1640/2000.50 = 82%
    // the (Blank) owner group: the WO without a job has committed but no budget
    expect(owners.get("(blank)")!.values).toMatchObject({ budget: null, committed: 40 });
  });

  it("with a pivot by month: each cell adds the jobs in it once; the row total adds each job once", () => {
    const r = run({ groupBy: [{ field: "job.owner_name" }], pivot: { field: "order_date", bucket: "month" } });
    const ann = byLabel(r.groups).get("Ann")!;
    const [jan, feb] = r.pivot!.columns.map((c) => c.key);
    expect(ann.cells![jan]).toMatchObject({ budget: 3000.5, committed: 350 }); // J1 (100+200) and J2 (50) in Jan
    expect(ann.cells![feb]).toMatchObject({ budget: 3000.5, committed: 750 }); // J1 (300) and J2 (450) in Feb
    expect(ann.values.budget).toBe(3000.5); // not 6,001 (Jan + Feb)
    const bob = byLabel(r.groups).get("Bob")!;
    expect(bob.cells![jan]).toMatchObject({ budget: null, committed: null }); // J3 has nothing in Jan
    expect(bob.cells![feb]).toMatchObject({ budget: 500, committed: 500 });
    expect(r.totals.budget).toBe(3500.5);
    expect(r.pivot!.totals[feb]).toMatchObject({ budget: 3500.5 }); // all three jobs have Feb WOs
    expect(r.pivot!.totals[jan]).toMatchObject({ budget: 3000.5 }); // J1, J2
  });

  it("with no grouping and with 'only where' conditions", () => {
    expect(run({}).totals).toMatchObject({ budget: 3500.5, committed: 1640 });
    const r = run({ values: [...base.values, { id: "big", agg: "sum_per_job", field: "job.labor_cost", where: [{ field: "amount", op: "gte", value: 250 }] }] });
    expect(r.totals.big).toBe(3500.5); // J1 (300), J2 (450), J3 (250) all have a WO ≥ 250
    const r2 = run({ values: [...base.values, { id: "big", agg: "sum_per_job", field: "job.labor_cost", where: [{ field: "amount", op: "gte", value: 400 }] }] });
    expect(r2.totals.big).toBe(2000.5); // only J2 (450)
  });

  it("is offered only for Job money/number fields", () => {
    const bad = validateTemplate({ ...base, values: [{ id: "x", agg: "sum_per_job", field: "amount" }] }, []);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.errors.join()).toMatch(/once per job" is for Job fields/);
    expect(validateTemplate({ ...base, values: [{ id: "x", agg: "sum_per_job", field: "job.owner_name" }] }, []).ok).toBe(false);
    expect(validateTemplate({ ...base }, []).ok).toBe(true);
  });
});

describe("Sum, once per job in Excel", () => {
  it("group and grand totals are the engine's (each job once), never a SUBTOTAL of the rows above", async () => {
    const { builderWorkbook } = await import("./excel");
    const { fieldMap } = await import("./catalog");
    const ExcelJS = (await import("exceljs")).default;
    const v = validateTemplate({ ...base, groupBy: [{ field: "job.owner_name" }, { field: "job.job" }] }, []);
    if (!v.ok) throw new Error(v.errors.join("; "));
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: WO, jobs: JOBS, asOf: ASOF });
    if (r.status !== "ok") throw new Error(r.status);
    const buf = await builderWorkbook({ header: { title: "T", description: "", company: "C", reporter: "R", reportDate: ASOF, dataAsOf: null, timeZone: "UTC" },
      result: r, def: v.value, fields: fieldMap(v.fields), rowNoun: "work order" });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Report")!;
    const budgetCells: unknown[] = [];
    ws.eachRow((row) => {
      const label = String(row.getCell(1).value ?? "");
      if (/^(Total$|Ann subtotal)/.test(label)) row.eachCell((c) => { if (typeof c.value === "number" || (c.value && typeof c.value === "object" && "formula" in c.value)) budgetCells.push([label, c.value]); });
    });
    // plain numbers (not SUBTOTAL formulas over the rows): the grand total and Ann's subtotal add each job once
    expect(budgetCells).toContainEqual(["Total", 3500.5]);
    expect(budgetCells).toContainEqual(["Ann subtotal", 3000.5]);
    expect(budgetCells).not.toContainEqual(["Total", 7501.5]); // what a SUBTOTAL over every record's budget would give
  }, 30_000);
});
