import { describe, expect, it } from "vitest";
import { combinable, combinedCatalogFor, type CacheRow, type CombinedField } from "./catalog";
import { runTemplate } from "./engine";
import { fieldsUsed, loadTemplateData, pushdown } from "./load";
import { SCHEMA_VERSION, validateTemplate } from "./template";
import type { Store } from "@/lib/store/types";

/** Several documents in one report (Bids/Quotes/Change Orders; POs/WOs). Synthetic fixtures only. */

const ORG = "org-test";
const ASOF = "2026-03-31";
const base = { schemaVersion: SCHEMA_VERSION, dataset: "bids" };

// Tagged as the loader tags them. Amount total 100 + 50 + 25 = 175.
const ROWS: CacheRow[] = [
  { org_id: ORG, id: "b1", __ds: "bids", number: "Bid-1", status: "Approved", estimate_date: "2026-01-10T00:00:00+00:00", amount: 100, materials: 60, deal_id: "d1", job_number: "J-100" },
  { org_id: ORG, id: "q1", __ds: "quotes", number: "Q-1", status: "Sent", estimate_date: "2026-02-10T00:00:00+00:00", amount: 50, deal_id: null, job_number: "J-100" },
  { org_id: ORG, id: "c1", __ds: "change_orders", number: "CO-1", status: "Approved", co_date: "2026-03-10T00:00:00+00:00", amount: 25, deal_id: null, job_number: "J-200" },
  { org_id: "org-other", id: "x", __ds: "bids", number: "LEAK", amount: 9999 },
];
const JOBS: CacheRow[] = [
  { org_id: ORG, id: "d1", job_number: "J-100", owner_name: "Ann" },
  { org_id: ORG, id: "d2", job_number: "J-200", owner_name: "Bob" },
];

describe("several documents in one report", () => {
  it("only documents of one group combine", () => {
    expect(combinable(["quotes", "bids"])).toEqual(["bids", "quotes"]);
    expect(combinable(["purchase_orders", "work_orders"])).toEqual(["purchase_orders", "work_orders"]);
    expect(combinable(["bids", "purchase_orders"])).toBeNull();
    expect(combinable(["bids", "invoices"])).toBeNull();
    expect(combinable(["bids"])).toBeNull();
    expect(combinable(["bids", "bids"])).toBeNull();
  });

  it("catalog: every field of every document, shared ones marked, same-meaning fields matched", () => {
    const f = new Map(combinedCatalogFor(["bids", "quotes", "change_orders"]).map((x) => [x.id, x as CombinedField]));
    expect(f.get("document")).toMatchObject({ partial: false, type: "text" });
    expect(f.get("number")).toMatchObject({ label: "Number", partial: false, rowLink: true });
    expect(f.get("date")).toMatchObject({ label: "Date", type: "date", partial: false });
    expect(f.has("estimate_date") || f.has("co_date")).toBe(false); // absorbed into Date
    expect(f.get("materials")).toMatchObject({ partial: true });
    expect(Object.keys(f.get("materials")!.perDataset)).toEqual(["bids"]);
    expect(f.get("contact_name")).toMatchObject({ partial: true }); // change orders have no contact
    expect(f.get("job.job")).toMatchObject({ partial: false });
    const o = new Map(combinedCatalogFor(["purchase_orders", "work_orders"]).map((x) => [x.id, x as CombinedField]));
    expect(o.get("vendor")).toMatchObject({ label: "Vendor / Installer", partial: false });
    expect(o.get("order_date")).toMatchObject({ label: "Date", partial: false });
    expect(o.get("type")).toMatchObject({ label: "WO Type", partial: true });
    // two documents only: Bids + Quotes share Estimate Date under the combined Date
    expect(new Map(combinedCatalogFor(["bids", "quotes"]).map((x) => [x.id, x as CombinedField])).get("contact_name")).toMatchObject({ partial: false });
  });

  it("any field can be a column; everything else only shared fields", () => {
    const ok = validateTemplate({ ...base, datasets: ["bids", "quotes", "change_orders"], columns: [{ ref: "document" }, { ref: "number" }, { ref: "materials" }],
      filters: [{ field: "status", op: "is", value: "Approved" }], groupBy: [{ field: "document" }], values: [{ id: "total", agg: "sum", field: "amount" }] });
    expect(ok.ok).toBe(true);
    for (const bad of [
      { filters: [{ field: "materials", op: "gt", value: 1 }] },
      { groupBy: [{ field: "contact_name" }], values: [{ id: "n", agg: "count" }] },
      { values: [{ id: "m", agg: "sum", field: "materials" }] },
      { values: [{ id: "n", agg: "count", where: [{ field: "materials", op: "gt", value: 1 }] }] },
      { rowFormulas: [{ id: "x", label: "X", expr: "materials * 2" }] },
      { sort: [{ ref: "materials", dir: "desc" }] },
    ]) {
      const v = validateTemplate({ ...base, datasets: ["bids", "quotes", "change_orders"], columns: [{ ref: "number" }, { ref: "materials" }], ...bad });
      expect(v.ok, JSON.stringify(bad)).toBe(false);
      if (!v.ok) expect(v.errors.join()).toMatch(/only on Bids/);
    }
    const mixed = validateTemplate({ ...base, datasets: ["bids", "purchase_orders"], columns: [{ ref: "number" }] });
    expect(mixed.ok).toBe(false);
  });

  it("runs across documents: blanks where a document lacks a field, per-row links and jobs, totals add up", () => {
    const v = validateTemplate({ ...base, datasets: ["change_orders", "bids", "quotes"],
      columns: [{ ref: "document" }, { ref: "number" }, { ref: "date" }, { ref: "materials" }, { ref: "job.owner_name" }],
      groupBy: [{ field: "document" }], values: [{ id: "total", agg: "sum", field: "amount" }, { id: "n", agg: "count" }] });
    if (!v.ok) throw new Error(v.errors.join());
    expect(v.value.datasets).toEqual(["bids", "quotes", "change_orders"]);
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: ROWS, jobs: JOBS, asOf: ASOF });
    if (r.status !== "ok") throw new Error(r.status);
    expect(r.rowCount).toBe(3);
    expect(r.totals.total).toBe(175);
    expect(r.groups.map((g) => [g.label, g.values.total])).toEqual([["Bid", 100], ["Quote", 50], ["Change Order", 25]]);
    const byNo = new Map(r.rows.map((x) => [x.number, x]));
    expect(byNo.get("Bid-1")).toMatchObject({ document: "Bid", materials: 60, number__link: "bid", "job.owner_name": "Ann" });
    expect(byNo.get("Q-1")).toMatchObject({ document: "Quote", materials: null, number__link: "quote", "job.owner_name": "Ann" }); // job by number
    expect(byNo.get("CO-1")).toMatchObject({ document: "Change Order", number__link: "change_order", "job.owner_name": "Bob" });
    expect(String(byNo.get("CO-1")!.date)).toContain("2026-03-10"); // CO date under Date
    expect(r.rows.some((x) => x.number === "LEAK")).toBe(false);
  });

  it("loader: one org-scoped read per document, each with its own columns and pushed-down filters, rows tagged", async () => {
    const v = validateTemplate({ ...base, datasets: ["bids", "change_orders"], columns: [{ ref: "number" }, { ref: "materials" }],
      filters: [{ field: "date", op: "between", value: ["2026-01-01", "2026-01-31"] }] });
    if (!v.ok) throw new Error(v.errors.join());
    const calls: { table: string; cols: string; where: unknown }[] = [];
    const store = { cache: (orgId: string) => {
      expect(orgId).toBe(ORG);
      return {
        selectWhere: async (table: string, cols: string, where: unknown) => { calls.push({ table, cols, where }); return [{ org_id: ORG, id: table }]; },
        selectAll: async () => [],
      };
    } } as unknown as Store;
    const data = await loadTemplateData(store, ORG, v.value, v.fields, [{ index: 0, field: "date", op: "between", value: ["2026-01-01", "2026-01-31"] }], ASOF);
    expect(data.rows.map((x) => x.__ds)).toEqual(["bids", "change_orders"]);
    const bids = calls.find((c) => c.table === "bids")!, cos = calls.find((c) => c.table === "change_orders")!;
    expect(bids.cols).toContain("materials");
    expect(bids.cols).toContain("estimate_date");
    expect(cos.cols).not.toContain("materials");
    expect(cos.cols).toContain("co_date");
    expect(JSON.stringify(bids.where)).toContain("estimate_date");
    expect(JSON.stringify(cos.where)).toContain("co_date");
    expect(fieldsUsed(v.value, v.fields).map((f) => f.id).sort()).toEqual(["date", "materials", "number"]);
    expect(pushdown).toBeTypeOf("function");
  });
});

describe("filters and fields (2026-12-16)", () => {
  it("is not any of: leaves out the listed values (any case) and keeps blanks", () => {
    const v = validateTemplate({ ...base, datasets: ["bids", "quotes", "change_orders"], columns: [{ ref: "number" }],
      filters: [{ field: "status", op: "none_of", value: ["approved"] }] }, []);
    if (!v.ok) throw new Error(v.errors.join("; "));
    const rows = [...ROWS, { org_id: ORG, id: "q2", __ds: "quotes", number: "Q-2", status: null, amount: 5 }];
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows, jobs: JOBS, asOf: ASOF });
    if (r.status !== "ok") throw new Error(r.status);
    expect(r.preview.map((x) => x.number).sort()).toEqual(["Q-1", "Q-2"]);
    expect(validateTemplate({ ...base, columns: [{ ref: "number" }], filters: [{ field: "status", op: "none_of", value: [] }] }, []).ok).toBe(false);
  });
  it("Title is no longer offered (not in the CRM's screens); Change Orders have an Owner shared with Bids and Quotes", () => {
    const f = combinedCatalogFor(["bids", "quotes", "change_orders"]) as CombinedField[];
    expect(f.find((x) => x.id === "title")).toBeUndefined();
    expect(f.find((x) => x.id === "owner_name")).toMatchObject({ partial: false });
    // a saved report that already shows Bid Title keeps working
    expect(validateTemplate({ ...base, columns: [{ ref: "number" }, { ref: "title" }] }, []).ok).toBe(true);
  });
});
