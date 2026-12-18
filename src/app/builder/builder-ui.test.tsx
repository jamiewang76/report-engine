import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { getCatalog } from "@/lib/builder/service";
import type { Store } from "@/lib/store/types";
import type { ReactElement } from "react";
import { validateTemplate } from "@/lib/builder/template";
import Builder, { syncFormulaColumns, withoutFilterGroup, filterGroupIds, autoTitle, choosePivot, dateControl, forPreview, sortKind, STEPS, withDateRange, type Def } from "./Builder";
import { RECIPES, recipeDefinition } from "@/lib/builder/recipes";
import ResultView from "./ResultView";
import { carryRef, moveItem, viewOf, type Catalog } from "./ui";
import { runTemplate } from "@/lib/builder/engine";
import { catalogFor } from "@/lib/builder/catalog";

/** B4: every builder step renders against the real catalog; the preview payload is always valid while editing. */

/** Server-rendered HTML without React's text separators (<!-- -->). */
const render = (el: ReactElement) => renderToString(el).replace(/<!-- -->/g, "");

const session = { userId: "u", orgId: "A", email: null, name: "U" };
async function catalog(): Promise<Catalog> {
  const r = await getCatalog({ store: { kind: "postgres" } as Store, customFields: async () => [] }, session);
  return r.body as Catalog;
}

const DEF: Def = {
  schemaVersion: 1, dataset: "invoices",
  columns: [{ ref: "number" }, { ref: "account_name" }, { ref: "amount" }],
  filters: [
    { field: "invoice_date", op: "preset", value: { preset: "this_year" } },
    { field: "status", op: "any_of", value: ["Sent", "Paid"], ask: true },
    { field: "job.win_probability", op: "gte", value: 0.5 },
  ],
  groupBy: [{ field: "account_name" }], pivot: { field: "invoice_date", bucket: "month" },
  values: [{ id: "total", agg: "sum", field: "amount", label: "Total" }, { id: "paid", agg: "sum", field: "paid_amount", label: "Paid", where: [{ field: "status", op: "is", value: "Paid" }] }],
  rowFormulas: [{ id: "open", label: "Open", expr: "amount - paid_amount", format: "money" }],
  summaryFormulas: [{ id: "paid_pct", label: "Paid %", expr: "paid / total", format: "percent" }],
  sort: [{ ref: "paid_pct", dir: "desc" }], topN: 10, chart: { type: "bar", values: ["total"] },
};

describe("builder UI", () => {
  it("every step renders, for a new report and a saved one", async () => {
    const cat = await catalog();
    for (const step of STEPS) {
      const fresh = render(<Builder catalog={cat} initial={null} openStep={step} />);
      expect(fresh).toContain('value="Job Report"'); // named from the choices until the user types a title
      expect(fresh).not.toContain("[object Object]");
      const saved = render(<Builder catalog={cat} initial={{ id: "t1", name: "Paid by customer", description: "", visibility: "org", definition: DEF, canEdit: false }} openStep={step} />);
      expect(saved).toContain("Paid by customer");
      expect(saved).toContain("A colleague created this report");
    }
    const filters = render(<Builder catalog={cat} initial={{ id: "t1", name: "x", description: "", visibility: "org", definition: DEF, canEdit: true }} openStep="filters" />);
    expect(filters).toContain("Ask when running");
    expect(filters).toMatch(/value="50"/); // a percent shows as 50 (stored as 0.5)
  });

  it("every dataset is selectable since B0 (Bids, Quotes and Change Orders sync); a dataset not synced shows Coming soon", async () => {
    const cat = await catalog();
    const html = render(<Builder catalog={cat} initial={null} openStep="dataset" />);
    for (const l of ["Jobs", "Invoices", "Purchase Orders", "Work Orders", "Bids", "Quotes", "Change Orders"]) expect(html).toContain(`>${l}<`);
    expect(html).not.toMatch(/disabled=""[^>]*>(Bids|Quotes|Change Orders)</);
    const off = { ...cat, datasets: cat.datasets.map((d) => (d.id === "bids" ? { ...d, available: false } : d)) };
    expect(render(<Builder catalog={off} initial={null} openStep="dataset" />)).toMatch(/disabled=""[^>]*><span>Bids<span[^>]*>Coming soon/);
  });

  it("the full example definition is valid, and so is the preview payload of a half-edited one", () => {
    expect(validateTemplate(DEF, [])).toMatchObject({ ok: true });
    const editing: Def = {
      ...DEF,
      filters: [...DEF.filters, { field: "", op: "" }, { field: "due_date", op: "before" }],
      groupBy: [...DEF.groupBy, { field: "" }],
      values: [...DEF.values, { id: "avg_x", agg: "avg" }, { id: "n", agg: "count", where: [{ field: "status", op: "is" }] }],
      rowFormulas: [...DEF.rowFormulas, { id: "calc_2", label: "Calculation 2", expr: " ", format: "money" }],
    };
    expect(validateTemplate(editing, []).ok).toBe(false);
    expect(validateTemplate(forPreview(editing), [])).toMatchObject({ ok: true });
  });

  it("results render: grouped + pivot table with totals, records with CRM links", () => {
    const fields = catalogFor("invoices", []);
    const rows = [
      { org_id: "A", id: "i1", number: "INV-1", account_name: "Acme", amount: 100, paid_amount: 100, status: "Paid", invoice_date: "2026-01-05T00:00:00+00:00" },
      { org_id: "A", id: "i2", number: "INV-2", account_name: "Acme", amount: 50, paid_amount: 0, status: "Sent", invoice_date: "2026-02-05T00:00:00+00:00" },
      { org_id: "A", id: "i3", number: "INV-3", account_name: "Beta", amount: -20, paid_amount: 0, status: "Sent", invoice_date: "2026-02-10T00:00:00+00:00" },
    ];
    const def = validateTemplate({ ...DEF, filters: [], sort: [], topN: undefined }, []);
    if (!def.ok) throw new Error(def.errors.join());
    const r = runTemplate({ def: def.value, fields, orgId: "A", rows, asOf: "2026-03-31" });
    const html = render(<ResultView result={{ ...r, rows: undefined } as never} />);
    for (const s of ["Jan 2026", "Feb 2026", "Acme", "Beta", "$130.00", "-$20.00", "Paid %", "76.9%"]) expect(html).toContain(s);
    expect(html).toContain("Open a group to see its records."); // grouped + split: records open under their group
    expect(html).not.toContain("Show the 3 matching records");
    const flat = runTemplate({ def: { ...def.value, groupBy: [], pivot: undefined, summaryFormulas: [], values: [] }, fields, orgId: "A", rows, asOf: "2026-03-31" });
    const list = render(<ResultView result={flat as never} />);
    expect(list).toContain('href="https://crm.measuresquare.com/crm/sales/invoices/i1"');
    expect(list).toContain('rel="noopener noreferrer"');
    // columns fit their data (no stretched 100% table); headings drag only when the builder allows it
    expect(list).not.toContain("width:100%");
    expect(list).toContain("width:max-content");
    expect(list).not.toContain('draggable="true"');
    const drag = render(<ResultView result={flat as never} onMoveColumn={() => {}} />);
    expect((drag.match(/<th[^>]*draggable="true"/g) ?? []).length).toBe(flat.status === "ok" ? flat.columns.length : -1);
    expect(drag).toContain("Drag to move this column");
  });

  it("errors from the engine show as a message, not a table", () => {
    const html = render(<ResultView result={{ status: "too_many_rows", message: "60,000 invoices match; the limit is 50,000. Narrow your filters.", rowCount: 60000 }} />);
    expect(html).toContain("Narrow your filters");
    expect(html).not.toContain("<table");
  });

  it("new report: nothing runs until Preview is clicked; Reset is offered", async () => {
    const html = render(<Builder catalog={await catalog()} initial={null} />);
    expect(html).toContain("then click <b>Preview</b>");
    expect(html).toContain(">Preview</button>");
    expect(html).toContain(">Reset</button>");
  });

  it("grouped with columns: the columns are part of the grouped table and each group's records carry its keys", () => {
    const fields = catalogFor("invoices", []);
    const rows = [
      { org_id: "A", id: "i1", number: "INV-1", account_name: "Acme", amount: 100, invoice_date: "2026-01-05T00:00:00+00:00" },
      { org_id: "A", id: "i2", number: "INV-2", account_name: " acme ", amount: 50, invoice_date: "2026-02-05T00:00:00+00:00" },
      { org_id: "A", id: "i3", number: "INV-3", account_name: null, amount: 20, invoice_date: null },
    ];
    const v = validateTemplate({ schemaVersion: 1, dataset: "invoices", columns: [{ ref: "number" }, { ref: "amount" }], groupBy: [{ field: "account_name" }] }, []);
    if (!v.ok) throw new Error(v.errors.join());
    const r = runTemplate({ def: v.value, fields, orgId: "A", rows, asOf: "2026-03-31" });
    if (r.status !== "ok") throw new Error(r.status);
    const keys = new Map(r.groups.map((g) => [g.label, g.key]));
    expect(r.rows.map((x) => [x.number, x.__g])).toEqual([["INV-1", [keys.get("Acme")]], ["INV-2", [keys.get("Acme")]], ["INV-3", [keys.get("(blank)")]]]);
    const html = render(<ResultView result={{ ...r, rows: undefined } as never} />);
    expect(html).toContain("Open a group to see its records.");
    expect(html).toMatch(/<th[^>]*>Invoice<\/th>/);
    expect(html).not.toContain("matching records</button>");
  });

  it("sort directions are worded by type: dates oldest/newest, numbers low/high, text A–Z", async () => {
    const cat = await catalog();
    const f = cat.datasets.find((d) => d.id === "invoices")!.fields;
    expect(sortKind("invoice_date", DEF, f)).toBe("date");
    expect(sortKind("job.won_date", DEF, f)).toBe("date");
    expect(sortKind("amount", DEF, f)).toBe("number");
    expect(sortKind("account_name", DEF, f)).toBe("text");
    expect(sortKind("total", DEF, f)).toBe("number"); // a value
    expect(sortKind("latest", { ...DEF, values: [{ id: "latest", agg: "max", field: "invoice_date" }] }, f)).toBe("date");
    expect(sortKind("paid_pct", DEF, f)).toBe("number"); // a summary formula
    const html = render(<Builder catalog={cat} initial={{ id: "t", name: "x", description: "", visibility: "org", canEdit: true,
      definition: { ...DEF, sort: [{ ref: "invoice_date", dir: "asc" }], columns: [...DEF.columns, { ref: "invoice_date" }], topN: undefined } }} openStep="sort" />);
    expect(html).toContain("Oldest to newest");
    expect(html).toContain("Newest to oldest");
    expect(html).not.toContain("Z–A");
  });

  it("picking Split into columns with no values adds a Count, so the report runs straight away", async () => {
    const cat = await catalog();
    const f = cat.datasets.find((d) => d.id === "invoices")!.fields;
    const bare: Def = { ...DEF, values: [], summaryFormulas: [], sort: [], topN: undefined, chart: undefined, groupBy: [] };
    const next = { ...bare, ...choosePivot(bare, "invoice_date", f, () => new Set()) };
    expect(next.pivot).toEqual({ field: "invoice_date", bucket: "month" });
    expect(next.values).toEqual([{ id: "count", agg: "count", label: "Count" }]);
    expect(validateTemplate(forPreview(next)).ok).toBe(true);
    // existing values are kept; clearing the pivot leaves values alone
    expect(choosePivot(DEF, "status", f, () => new Set())).toEqual({ pivot: { field: "status", bucket: undefined } });
    expect(choosePivot(DEF, undefined, f, () => new Set())).toEqual({ pivot: undefined });
  });
});

describe("B5 pages", () => {
  it("reports library: ready-made and custom cards; the ⋯ menu offers each report only what the user may do", async () => {
    const { default: ReportLibrary } = await import("../components/ReportLibrary");
    const { fromTemplate, menuItems } = await import("../components/library");
    const base = { description: "", visibility: "org" as const, dataset: "work_orders", createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-14T00:00:00Z", lastRunAt: null };
    const mine = fromTemplate({ ...base, id: "t1", name: "Issued WO by month", createdBy: "Ann Lee", mine: true, canEdit: true });
    const theirs = fromTemplate({ ...base, id: "t2", name: "Theirs", dataset: "invoices", visibility: "org", createdBy: "Bob Stone", mine: false, canEdit: false });
    const starter = fromTemplate({ ...base, id: "starter-x", name: "Open invoices, aged", dataset: "invoices", createdBy: "MeasureSquare", mine: false, canEdit: false }, "starter");
    const builtin = { id: "ar-aging", source: "builtin" as const, name: "A/R Aging", description: "Open invoices by age", kind: "invoices" as const };
    const html = render(<ReportLibrary readyMade={[builtin, starter]} custom={[mine, theirs]} builder />);
    for (const t of ["Ready-made reports", "Default library", "Custom reports", "Your workspace", "A/R Aging", "Open invoices, aged", "Issued WO by month",
      "Created by MeasureSquare", "Created by you", "Created by Bob Stone", "Work Orders", "Invoices", "Open report", 'href="/reports/ar-aging"', 'href="/my-reports/t1"',
      "Search reports", "Created by me", "Shared with me"]) expect(html).toContain(t);
    const labels = (r: Parameters<typeof menuItems>[0]) => menuItems(r).map((m) => m.label);
    expect(labels(builtin)).toEqual(["Open report", "Download Excel"]);
    expect(labels(starter)).toEqual(["Open report", "Download Excel", "Download CSV", "Duplicate to change it"]);
    expect(labels(mine)).toEqual(["Open report", "Download Excel", "Download CSV", "Rename", "Edit in builder", "Duplicate", "Delete"]);
    expect(labels(theirs)).toEqual(["Open report", "Download Excel", "Download CSV", "Duplicate"]);
    expect(menuItems(mine).find((m) => m.label === "Download Excel")!.href).toBe("/api/builder/templates/t1/export?format=xlsx");
    expect(menuItems(builtin)[1].href).toBe("/api/reports/ar-aging?format=xlsx");
    const empty = render(<ReportLibrary readyMade={[builtin]} custom={[]} builder />);
    expect(empty).toContain("You haven&#x27;t built any reports yet");
    const noBuilder = render(<ReportLibrary readyMade={[builtin]} custom={[]} builder={false} />);
    expect(noBuilder).not.toContain("Custom reports");
  });

  it("reports made for one company sit under Custom reports, marked Created by MeasureSquare; Ready-made keeps only every-company reports", async () => {
    const { default: ReportLibrary } = await import("../components/ReportLibrary");
    const { fromTemplate } = await import("../components/library");
    const base = { description: "", visibility: "org" as const, dataset: "invoices", createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-14T00:00:00Z", lastRunAt: null, mine: false, canEdit: false };
    const starter = fromTemplate({ ...base, id: "starter-x", name: "Everyone report", createdBy: "MeasureSquare" }, "starter");
    const forUs = fromTemplate({ ...base, id: "ms-1", name: "Company only report", createdBy: "MeasureSquare" }, "starter");
    const html = render(<ReportLibrary readyMade={[starter]} forCompany={[forUs]} custom={[]} builder />);
    const [ready, custom] = html.split("Custom reports");
    expect(ready).toContain("Everyone report");
    expect(ready).not.toContain("Company only report");
    expect(custom).toContain("Company only report");
    expect(custom).toContain("Created by MeasureSquare");
    expect(custom).not.toContain("You haven&#x27;t built any reports yet");
  });

  it("chart: one axis, a bar per group, legend only for two series, nothing without a chart", async () => {
    const { default: Chart } = await import("./Chart");
    const cat = await catalog();
    const v = validateTemplate({ schemaVersion: 1, dataset: "invoices", groupBy: [{ field: "status" }],
      values: [{ id: "total", agg: "sum", field: "amount", label: "Total" }, { id: "n", agg: "count", label: "Invoices" }] });
    if (!v.ok) throw new Error(v.errors.join("; "));
    const rows = [{ org_id: "A", id: "1", status: "Paid", amount: 10 }, { org_id: "A", id: "2", status: "Sent", amount: 5 }];
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: "A", rows, asOf: "2026-03-31" });
    const one = render(<Chart result={r} chart={{ type: "bar", values: ["total"] }} />);
    expect(one.match(/<path /g)).toHaveLength(2);
    expect(one).not.toContain("border-radius:2px"); // no legend for one series
    const two = render(<Chart result={r} chart={{ type: "line", values: ["total", "n"] }} />);
    expect(two).toContain("Invoices");
    expect(two.match(/<polyline /g)).toHaveLength(2);
    expect(render(<Chart result={r} chart={undefined} />)).toBe("");
    expect(cat.datasets.length).toBeGreaterThan(0);
  });
});

describe("report title", () => {
  it("is named from what the report is on, plus the date filter, until the user types one", async () => {
    const cat = await catalog();
    const ds = (id: string) => cat.datasets.find((d) => d.id === id)!;
    expect(autoTitle({ dataset: "jobs", filters: [] }, ds("jobs"))).toBe("Job Report");
    expect(autoTitle({ dataset: "jobs", filters: [{ field: "won_date", op: "preset", value: { preset: "this_year" } }] }, ds("jobs"))).toBe("Job Report This Year");
    expect(autoTitle({ dataset: "work_orders", filters: [{ field: "status", op: "is", value: "Approved" }, { field: "order_date", op: "preset", value: { preset: "last_n_days", n: 30 } }] }, ds("work_orders"))).toBe("Work Order Report Last 30 Days");
    expect(autoTitle({ dataset: "invoices", filters: [{ field: "invoice_date", op: "between", value: ["2026-01-01", "2026-03-31"] }] }, ds("invoices"))).toBe("Invoice Report Jan 1, 2026 – Mar 31, 2026");
    expect(autoTitle({ dataset: "invoices", filters: [{ field: "invoice_date", op: "preset", ask: true }] }, ds("invoices"))).toBe("Invoice Report"); // asked, no default
    // a saved report keeps its own title; there is no Save step any more, Save report sits by the preview
    const saved = render(<Builder catalog={cat} initial={{ id: "t1", name: "Issued WO by month", description: "", visibility: "org", definition: DEF, canEdit: true }} />);
    expect(saved).toContain('value="Issued WO by month"');
    expect(saved).toContain(">Save report</button>");
    expect(saved).toContain(">Excel</button>");
    expect(saved).toContain(">CSV</button>");
    expect(STEPS).not.toContain("save" as never);
  });
});

describe("builder layout (restyle)", () => {
  it("top bar with back, title, Excel, CSV and Save report; steps with icons; searchable columns", async () => {
    const cat = await catalog();
    const html = render(<Builder catalog={cat} initial={null} openStep="columns" />);
    for (const t of ['aria-label="Back to reports"', 'href="/"', 'value="Job Report"', ">Excel</button>", ">CSV</button>", "Save report</button>",
      "Search fields", 'type="checkbox"', "Date field", "Date range", ">All time<"]) expect(html).toContain(t);
    expect(html.match(/aria-expanded="(true|false)"/g)).toHaveLength(STEPS.length);
  });

  it("the preview's date control reads and writes the report's first date filter", async () => {
    const cat = await catalog();
    const inv = cat.datasets.find((d) => d.id === "invoices")!;
    // no date filter: starts on the usual date for the record type, All time
    expect(dateControl({ dataset: "invoices", filters: [] }, inv)).toMatchObject({ index: -1, field: "invoice_date", range: "all" });
    const set = withDateRange({ filters: [{ field: "status", op: "is", value: "Sent" }] }, -1, "invoice_date", "this_year");
    expect(set.filters[0]).toEqual({ field: "invoice_date", op: "preset", value: { preset: "this_year" } });
    expect(set.filters).toHaveLength(2);
    expect(dateControl({ dataset: "invoices", filters: set.filters }, inv)).toMatchObject({ index: 0, field: "invoice_date", range: "this_year" });
    const n30 = withDateRange(set, 0, "due_date", "last_30");
    expect(n30.filters[0]).toEqual({ field: "due_date", op: "preset", value: { preset: "last_n_days", n: 30 } });
    expect(dateControl({ dataset: "invoices", filters: n30.filters }, inv).range).toBe("last_30");
    expect(withDateRange(n30, 0, "due_date", "all").filters).toEqual([{ field: "status", op: "is", value: "Sent" }]); // All time removes it
    // a fixed range is custom (left to step 3); an asked date filter isn't the control's
    expect(dateControl({ dataset: "invoices", filters: [{ field: "invoice_date", op: "between", value: ["2026-01-01", "2026-02-01"] }] }, inv).range).toBe("custom");
    expect(dateControl({ dataset: "invoices", filters: [{ field: "invoice_date", op: "preset", ask: true }] }, inv).index).toBe(-1);
    // every range is a valid filter
    for (const r of ["this_month", "last_month", "last_30", "last_90", "this_quarter", "last_quarter", "year_to_date", "this_year", "last_year"]) {
      expect(validateTemplate({ ...DEF, ...withDateRange(DEF, 0, "invoice_date", r) }, []).ok).toBe(true);
    }
  });

  it("Preview / Data tabs: summary without the records list, records on their own", () => {
    const fields = catalogFor("invoices", []);
    const rows = [{ org_id: "A", id: "i1", number: "INV-1", account_name: "Acme", amount: 100, paid_amount: 0, status: "Sent", invoice_date: "2026-01-05T00:00:00+00:00" }];
    const def = validateTemplate({ ...DEF, filters: [], sort: [], topN: undefined, pivot: undefined, groupBy: [{ field: "status" }] }, []);
    if (!def.ok) throw new Error(def.errors.join());
    const r = runTemplate({ def: def.value, fields, orgId: "A", rows, asOf: "2026-03-31" });
    const summary = render(<ResultView result={r as never} part="summary" />);
    expect(summary).toContain("Sent");
    expect(summary).toContain("Total");
    const records = render(<ResultView result={r as never} part="records" />);
    expect(records).toContain("INV-1");
    expect(records).not.toContain("Expand all");
    // full screen: the table fills the space left (flex) instead of a fixed height, so its scroll bars stay on screen
    const filled = render(<ResultView result={r as never} part="records" fill />);
    expect(filled).toContain("flex:1 1 0");
    expect(filled).not.toContain("max-height");
    expect(render(<ResultView result={r as never} part="records" />)).toContain("max-height:620px");
  });

  it("the preview has a Full screen button (steps stay beside it; Esc exits)", async () => {
    const html = render(<Builder catalog={await catalog()} initial={null} />);
    expect(html).toContain('aria-label="Full screen"');
    expect(html).not.toContain('role="dialog"');
  });
});

describe("moveItem (drag and drop of columns)", () => {
  it("moves an item to the dropped position, keeping the rest in order", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
    const xs = ["a", "b"];
    expect(moveItem(xs, 1, 1)).toEqual(xs);
    expect(moveItem(xs, 0, 5)).toEqual(xs);
    expect(moveItem(xs, 0, 1)).not.toBe(xs);
    expect(xs).toEqual(["a", "b"]);
  });
});

describe("several documents in one report", () => {
  const BQ: Def = {
    schemaVersion: 1, dataset: "bids", datasets: ["bids", "quotes"],
    columns: [{ ref: "document" }, { ref: "number" }, { ref: "materials" }], filters: [], groupBy: [{ field: "document" }],
    values: [{ id: "total", agg: "sum", field: "amount" }], rowFormulas: [], summaryFormulas: [], sort: [],
  };

  it("the catalog offers each combination; partial fields say which documents have them", async () => {
    const cat = await catalog();
    expect(cat.combos!.map((c) => c.label)).toEqual(expect.arrayContaining(["Bids, Quotes & Change Orders", "Bids & Quotes", "Purchase Orders & Work Orders"]));
    const v = viewOf(cat, { dataset: "bids", datasets: ["quotes", "bids"] })!;
    expect(v.label).toBe("Bids & Quotes");
    expect(v.fields.find((f) => f.id === "materials")).toMatchObject({ partial: true, onlyOn: ["Bids"] });
  });

  it("picker: the group's documents add (+), everything else is greyed out; columns note which documents have a field", async () => {
    const cat = await catalog();
    const html = render(<Builder catalog={cat} initial={{ id: "t", name: "x", description: "", visibility: "org", definition: BQ, canEdit: true }} openStep="dataset" />);
    expect(html).toMatch(/disabled=""[^>]*>(<span>)?Jobs/);
    expect(html).toMatch(/disabled=""[^>]*>(<span>)?Invoices/);
    expect(html).toMatch(/disabled=""[^>]*>(<span>)?Purchase Orders/);
    expect(html).toMatch(/aria-pressed="false"[^>]*title="Add Change Orders to this report"/);
    expect(html).toContain("Bids &amp; Quotes Report"); // automatic title
    const cols = render(<Builder catalog={cat} initial={{ id: "t", name: "x", description: "", visibility: "org", definition: BQ, canEdit: true }} openStep="columns" />);
    expect(cols).toContain("(Bids only)");
  });

  it("carrying choices between selections: Estimate Date ↔ Date, missing fields dropped", async () => {
    const cat = await catalog();
    const bids = viewOf(cat, { dataset: "bids" })!, bq = viewOf(cat, { dataset: "bids", datasets: ["bids", "quotes"] })!;
    const bqc = viewOf(cat, { dataset: "bids", datasets: ["bids", "quotes", "change_orders"] })!;
    expect(carryRef("estimate_date", bids, ["bids"], bqc, ["bids", "quotes", "change_orders"])?.id).toBe("date");
    expect(carryRef("date", bqc, ["bids", "quotes", "change_orders"], bids, ["bids"])?.id).toBe("estimate_date");
    expect(carryRef("materials", bids, ["bids"], bq, ["bids", "quotes"])).toMatchObject({ id: "materials", partial: true });
    expect(carryRef("materials", bq, ["bids", "quotes"], viewOf(cat, { dataset: "quotes" })!, ["quotes"])).toBeNull();
    expect(carryRef("job.owner_name", bids, ["bids"], bq, ["bids", "quotes"])?.id).toBe("job.owner_name");
  });
});

describe("Sum, once per job in the builder", () => {
  const def = (agg: string): Def => ({ schemaVersion: 1, dataset: "invoices", columns: [{ ref: "number" }], filters: [], groupBy: [{ field: "job.job" }],
    values: [{ id: "budget", agg, field: "job.contract_total" }], rowFormulas: [], summaryFormulas: [], sort: [] });
  it("is offered for Job money fields only, and suggested instead of Max or Sum", async () => {
    const cat = await catalog();
    const inv = cat.datasets.find((d) => d.id === "invoices")!;
    expect(inv.fields.find((f) => f.id === "job.contract_total")!.aggregates).toContain("sum_per_job");
    expect(inv.fields.find((f) => f.id === "amount")!.aggregates).not.toContain("sum_per_job");
    const html = (agg: string) => render(<Builder catalog={cat} initial={{ id: "t", name: "x", description: "", visibility: "org", definition: def(agg), canEdit: true }} openStep="values" />);
    expect(html("max")).toContain("Use Sum, once per job");
    expect(html("max")).toContain("not in totals");
    expect(html("sum")).toContain("Use Sum, once per job");
    expect(html("sum_per_job")).not.toContain("Use Sum, once per job");
    expect(html("sum_per_job")).toContain("Sum, once per job");
  });
});

describe("Open as of in the builder", () => {
  it("Won Date offers 'open as of' (Today or a date); other dates don't", async () => {
    const cat = await catalog();
    const def = (field: string, value?: unknown): Def => ({ schemaVersion: 1, dataset: "jobs", columns: [{ ref: "job" }], filters: [{ field, op: field === "won_date" ? "open_as_of" : "on", value }],
      groupBy: [], values: [], rowFormulas: [], summaryFormulas: [], sort: [] });
    const html = (d: Def) => render(<Builder catalog={cat} initial={{ id: "t", name: "x", description: "", visibility: "org", definition: d, canEdit: true }} openStep="filters" />);
    const won = html(def("won_date", "today"));
    expect(won).toContain('<option value="open_as_of" selected="">open as of</option>');
    expect(won).toMatch(/aria-label="Open as of"/);
    expect(won).toContain("won by then and not closed by then");
    expect(html(def("won_date", "2026-06-30"))).toMatch(/type="date" aria-label="Open as of date"[^>]*value="2026-06-30"/);
    expect(html(def("closed_date", "2026-06-30"))).not.toContain("open as of");
  });
});

describe("calculated columns show as columns", () => {
  const f = (id: string) => ({ id, label: id, expr: "amount * 2", format: "money" });
  const base = { ...DEF, columns: [{ ref: "job" }, { ref: "weighted" }], rowFormulas: [f("weighted")] } as Def;
  it("a new one is added to Columns; one the user unchecked stays unchecked; a removed one leaves Columns", () => {
    expect(syncFormulaColumns(base, [f("weighted"), f("calc_2")])).toEqual([{ ref: "job" }, { ref: "weighted" }, { ref: "calc_2" }]);
    const unchecked = { ...base, columns: [{ ref: "job" }] } as Def;
    expect(syncFormulaColumns(unchecked, [f("weighted")])).toEqual([{ ref: "job" }]); // editing it doesn't bring it back
    expect(syncFormulaColumns(base, [])).toEqual([{ ref: "job" }]);
  });
});

describe("an unfinished calculated column", () => {
  it("isn't sent with the preview until it has a formula", () => {
    const d = { ...DEF, columns: [{ ref: "job" }, { ref: "calc_1" }], rowFormulas: [{ id: "calc_1", label: "Calculation 1", expr: " ", format: "money" }] } as Def;
    expect(forPreview(d).columns).toEqual([{ ref: "job" }]);
  });
});

describe("OR groups in the builder", () => {
  it("removing a group removes its filters and moves later groups up", () => {
    const fs = [{ field: "a", op: "is" }, { field: "b", op: "is", group: 1 }, { field: "c", op: "is", group: 2 }, { field: "d", op: "is", group: 3 }];
    const out = withoutFilterGroup(fs, 2);
    expect(out.map((f) => [f.field, f.group])).toEqual([["a", undefined], ["b", 1], ["d", 2]]);
    expect(filterGroupIds(out)).toEqual([1, 2]);
  });
});

describe("Help page examples open in the builder", () => {
  it.each(RECIPES.map((r) => [r.id, r] as const))("%s renders on every step (defaults filled in)", async (_id, r) => {
    const cat = await catalog();
    const initial = { id: null, name: r.name, description: r.description, visibility: "org" as const, definition: recipeDefinition(r) as unknown as Def, canEdit: true };
    for (const step of STEPS) expect(() => render(<Builder catalog={cat} initial={initial} openStep={step} />)).not.toThrow();
  });
  it("the raw recipe would have crashed (why recipeDefinition exists)", async () => {
    const cat = await catalog();
    const raw = { id: null, name: "x", description: "", visibility: "org" as const, definition: RECIPES[0].definition as unknown as Def, canEdit: true };
    expect(() => render(<Builder catalog={cat} initial={raw} openStep="calculated" />)).toThrow();
  });
});

describe("preview date control", () => {
  it("skips date filters without a date (is empty) and ones inside an OR group", async () => {
    const ds = { fields: (await catalog()).datasets.find((d) => d.id === "jobs")!.fields };
    const filters = [{ field: "won_date", op: "is_empty" }, { field: "expected_win_date", op: "preset", value: { preset: "this_year" }, group: 1 }, { field: "created_on", op: "preset", value: { preset: "last_month" } }];
    expect(dateControl({ dataset: "jobs", filters }, ds)).toMatchObject({ index: 2, field: "created_on", range: "last_month" });
  });
});
