import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { STARTERS } from "./starters";
import ExcelJS from "exceljs";
import type { Session } from "@/lib/auth/session";
import type { NewEvent } from "@/lib/access/store";
import type { Store, TemplateRow } from "@/lib/store/types";
import { canEdit, canView } from "./access";
import type { CacheRow } from "./catalog";
import {
  _clearRunCache, createTemplate, csvCell, deleteTemplate, duplicateTemplate, exportCsv, exportUnsaved, exportXlsx, getCatalog, getTemplate,
  listTemplates, preview, runSaved, updateTemplate, type Deps,
} from "./service";

/**
 * B3 acceptance: every permission case of the /api/builder routes (via the service they call), plus logging.
 * Decision 2026-12-14: every signed-in org may use the builder (no assignment) — it replaces "no builder assigned → 403".
 */

const ann: Session = { userId: "ann", orgId: "A", email: "ann@a.example", name: "Ann", timeZone: "America/Los_Angeles" };
const bob: Session = { ...ann, userId: "bob", email: "bob@a.example", name: "Bob" };
const eve: Session = { userId: "eve", orgId: "B", email: "eve@b.example", name: "Eve" }; // another org
const DEF = { schemaVersion: 1, dataset: "invoices", columns: [{ ref: "number" }, { ref: "amount" }], values: [{ id: "total", agg: "sum", field: "amount" }] };
const NOW = new Date("2026-04-01T03:00:00Z"); // Mar 31 in Los Angeles

const ROWS: CacheRow[] = [
  { org_id: "A", id: "i1", number: "=HYPERLINK(\"x\")", amount: 10, status: "Sent", invoice_date: "2026-03-01T00:00:00+00:00" },
  { org_id: "A", id: "i2", number: "INV-2", amount: 5.5, status: "Paid", invoice_date: "2026-01-01T00:00:00+00:00" },
  { org_id: "B", id: "i9", number: "B-SECRET", amount: 999, status: "Sent", invoice_date: "2026-03-01T00:00:00+00:00" },
];

/** In-memory store with the same template rules as the Postgres one (src/lib/builder/access.ts). */
function memStore(kind: Store["kind"] = "postgres") {
  const templates: TemplateRow[] = [];
  const events: NewEvent[] = [];
  let seq = 0;
  const viewer = (orgId: string, userId: string) => ({ orgId, userId });
  const s = {
    kind,
    events,
    templates: {
      async listVisible(orgId: string, userId: string) { return templates.filter((t) => canView(t, viewer(orgId, userId))); },
      async getVisible(orgId: string, userId: string, id: string) { return templates.find((t) => t.id === id && canView(t, viewer(orgId, userId))) ?? null; },
      async create(orgId: string, t: Omit<TemplateRow, "id">) {
        const row = { ...t, id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, org_id: orgId, created_at: NOW.toISOString(), updated_at: `${NOW.toISOString()}#${seq}`, deleted_at: null, deleted_by: null, last_run_at: null, run_count: 0 } as TemplateRow;
        templates.push(row);
        return row;
      },
      async update(orgId: string, userId: string, id: string, patch: Partial<TemplateRow>) {
        const t = templates.find((x) => x.id === id && canEdit(x, viewer(orgId, userId)));
        if (!t) return null;
        Object.assign(t, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), { updated_at: `${NOW.toISOString()}#${++seq}` });
        return t;
      },
      async softDelete(orgId: string, userId: string, id: string) {
        const t = templates.find((x) => x.id === id && canEdit(x, viewer(orgId, userId)));
        if (!t) return false;
        t.deleted_at = NOW.toISOString(); t.deleted_by = userId;
        return true;
      },
      async recordRun(orgId: string, id: string) { const t = templates.find((x) => x.id === id && x.org_id === orgId); if (t) t.run_count++; },
    },
    syncRuns: { lastOkFinishedAt: async (orgId: string) => (orgId === "C" ? null : "2026-03-31T09:33:00+00:00") },
    orgs: { get: async (orgId: string) => ({ org_id: orgId, name: `Company ${orgId}` }), userName: async () => null },
    insertEvent: async (e: NewEvent) => { events.push(e); },
    msReports: { list: async () => [], get: async () => null }, // MeasureSquare reports: msReports.test.ts
    activeAssignments: async () => [],
    isListedSuperAdmin: async () => false,
  };
  return s as unknown as Store & { events: NewEvent[] };
}

let store: ReturnType<typeof memStore>;
let loads = 0;
const deps = (): Deps => ({
  store, now: () => NOW,
  load: async (_s, orgId) => { loads++; return { rows: ROWS.filter((r) => r.org_id === orgId), jobs: [] }; },
});
const make = async (s: Session, extra: object = {}) => (await createTemplate(deps(), s, { name: "Open invoices", definition: DEF, ...extra })).body as { template: { id: string } };

beforeEach(() => { store = memStore(); loads = 0; _clearRunCache(); });

describe("signed in, and only where the builder runs", () => {
  it("401 for every call without a session", async () => {
    const d = deps();
    for (const r of await Promise.all([
      getCatalog(d, null), listTemplates(d, null), getTemplate(d, null, "x"), createTemplate(d, null, {}), updateTemplate(d, null, "x", {}),
      deleteTemplate(d, null, "x"), duplicateTemplate(d, null, "x"), runSaved(d, null, "x", {}), preview(d, null, DEF, {}), exportCsv(d, null, "x", {}),
    ])) expect(r.status).toBe(401);
  });

  it("404 on a deployment without the Appwrite database (the builder needs STORE=postgres)", async () => {
    store = memStore("supabase");
    expect((await listTemplates(deps(), ann)).status).toBe(404);
  });

  it("any signed-in org can use it: no assignment needed", async () => {
    expect((await getCatalog(deps(), eve)).status).toBe(200);
    expect((await createTemplate(deps(), eve, { name: "Mine", definition: DEF })).status).toBe(201);
  });
});

describe("visibility, ownership and org scoping", () => {
  it("another org's template is 404 everywhere (never 403: its existence isn't revealed)", async () => {
    const { template } = await make(ann);
    const d = deps();
    for (const r of await Promise.all([
      getTemplate(d, eve, template.id), updateTemplate(d, eve, template.id, { name: "x" }), deleteTemplate(d, eve, template.id),
      duplicateTemplate(d, eve, template.id), runSaved(d, eve, template.id, {}), exportCsv(d, eve, template.id, {}),
    ])) expect(r.status).toBe(404);
    expect(((await listTemplates(d, eve)).body as { templates: unknown[] }).templates).toEqual([]);
  });

  it("a colleague can see and run a shared template but not edit or delete it (403), and can duplicate it", async () => {
    const { template } = await make(ann);
    expect((await getTemplate(deps(), bob, template.id)).body).toMatchObject({ template: { mine: false, canEdit: false, createdBy: "Ann" } });
    expect((await runSaved(deps(), bob, template.id, {})).status).toBe(200);
    const up = await updateTemplate(deps(), bob, template.id, { name: "Mine now" });
    expect(up).toMatchObject({ status: 403, body: { error: expect.stringMatching(/Only the person who created this report/) } });
    expect((await deleteTemplate(deps(), bob, template.id)).status).toBe(403);
    const dup = await duplicateTemplate(deps(), bob, template.id);
    expect(dup).toMatchObject({ status: 201, body: { template: { name: "Copy of Open invoices", mine: true, canEdit: true } } });
  });

  it("a private template is hidden from colleagues (not listed, 404)", async () => {
    const { template } = await make(ann, { visibility: "private", name: "Ann's own" });
    expect(((await listTemplates(deps(), bob)).body as { templates: unknown[] }).templates).toEqual([]);
    expect((await getTemplate(deps(), bob, template.id)).status).toBe(404);
    expect((await runSaved(deps(), bob, template.id, {})).status).toBe(404);
    expect((await duplicateTemplate(deps(), bob, template.id)).status).toBe(404);
    expect(((await listTemplates(deps(), ann)).body as { templates: { name: string }[] }).templates.map((t) => t.name)).toEqual(["Ann's own"]);
  });

  it("the creator edits and deletes; deleted templates disappear", async () => {
    const { template } = await make(ann);
    expect(await updateTemplate(deps(), ann, template.id, { name: "  Renamed  ", visibility: "private" })).toMatchObject({ status: 200, body: { template: { name: "Renamed", visibility: "private" } } });
    expect((await deleteTemplate(deps(), ann, template.id)).status).toBe(200);
    expect((await getTemplate(deps(), ann, template.id)).status).toBe(404);
  });

  it("the org always comes from the session: a request can't save into or read another org", async () => {
    const r = await createTemplate(deps(), ann, { name: "x", definition: DEF, org_id: "B", orgId: "B" } as never);
    expect(r.status).toBe(201);
    expect(((await listTemplates(deps(), eve)).body as { templates: unknown[] }).templates).toEqual([]);
    const run = await runSaved(deps(), ann, (r.body as { template: { id: string } }).template.id, {});
    expect(JSON.stringify(run.body)).not.toContain("B-SECRET");
  });
});

describe("validation", () => {
  it("400 with every problem listed", async () => {
    const r = await createTemplate(deps(), ann, { name: " ", visibility: "everyone", definition: { ...DEF, columns: [{ ref: "vendor_name" }] } });
    expect(r).toMatchObject({ status: 400, body: { errors: ["Name: required, up to 120 characters", expect.stringMatching(/^Visibility/), 'Column 1: "vendor_name" isn\'t a field of Invoices'] } });
    expect(store.events).toEqual([]);
  });

  it("bad 'Ask when running' values are 400, not a crash", async () => {
    const { template } = await make(ann, { definition: { ...DEF, filters: [{ field: "invoice_date", op: "between", ask: true }] } });
    expect(await runSaved(deps(), ann, template.id, { 0: ["2026-03-31", "2026-01-01"] })).toMatchObject({ status: 400, body: { errors: [expect.stringMatching(/earliest first/)] } });
    expect(await runSaved(deps(), ann, template.id, { 5: "x" })).toMatchObject({ status: 400 });
    expect(await runSaved(deps(), ann, template.id, { 0: ["2026-03-01", "2026-03-31"] })).toMatchObject({ status: 200, body: { result: { rowCount: 1 } } });
  });

  it("409 until the org's data has been synced once", async () => {
    const c: Session = { ...ann, orgId: "C" };
    expect(await preview(deps(), c, DEF, {})).toMatchObject({ status: 409, body: { error: expect.stringMatching(/still being prepared/) } });
  });
});

describe("running, logging and caching", () => {
  it("run: header in the org's time zone, preview rows only, run recorded and logged", async () => {
    const { template } = await make(ann);
    const r = await runSaved(deps(), ann, template.id, {});
    expect(r.status).toBe(200);
    const body = r.body as { result: { status: string; totals: Record<string, number>; rows?: unknown; preview: unknown[] }; header: Record<string, unknown> };
    expect(body.header).toMatchObject({ title: "Open invoices", company: "Company A", reporter: "Ann", reportDate: "2026-03-31", dataAsOf: "2026-03-31T09:33:00+00:00" });
    expect(body.result).toMatchObject({ status: "ok", totals: { total: 15.5 } });
    expect(body.result.rows).toBeUndefined();
    expect(body.result.preview).toHaveLength(2);
    expect(store.events.map((e) => e.action)).toEqual(["template_create", "builder_run"]);
    expect(store.events[1]).toMatchObject({
      orgId: "A", userId: "ann", reportId: "report-builder", rowCount: 2,
      params: { templateId: template.id, templateName: "Open invoices", schemaVersion: 1, params: {}, status: "ok" },
    });
    expect((await getTemplate(deps(), ann, template.id)).body).toMatchObject({ template: { runCount: 1 } });
  });

  it("logs create, update, delete with the template id and name; preview isn't logged", async () => {
    const { template } = await make(ann);
    await preview(deps(), ann, DEF, {});
    await updateTemplate(deps(), ann, template.id, { description: "For the AR meeting" });
    await deleteTemplate(deps(), ann, template.id);
    expect(store.events.map((e) => [e.action, (e.params as { templateId: string }).templateId])).toEqual([
      ["template_create", template.id], ["template_update", template.id], ["template_delete", template.id],
    ]);
    expect(store.events[1].params).toMatchObject({ changed: ["description"] });
  });

  it("caches a result for 5 minutes per template version, params and data-as-of", async () => {
    const { template } = await make(ann);
    await runSaved(deps(), ann, template.id, {});
    await runSaved(deps(), ann, template.id, {});
    await exportCsv(deps(), ann, template.id, {});
    expect(loads).toBe(1);
    await updateTemplate(deps(), ann, template.id, { name: "v2" }); // new version → recomputed
    await runSaved(deps(), ann, template.id, {});
    expect(loads).toBe(2);
    await runSaved(deps(), ann, template.id, {}); // still cached
    expect(loads).toBe(2);
    const later = { ...deps(), now: () => new Date(NOW.getTime() + 5 * 60_000 + 1) };
    await runSaved(later, ann, template.id, {});
    expect(loads).toBe(3);
  });

  it("CSV export: labels, every row, formula-looking text neutralized, logged", async () => {
    const { template } = await make(ann);
    const r = await exportCsv(deps(), ann, template.id, {});
    expect(r.status).toBe(200);
    expect(r.filename).toBe("Open-invoices_A_2026-03-31.csv");
    expect(r.body).toBe('﻿Invoice,Amount\r\n"\'=HYPERLINK(""x"")",10\r\nINV-2,5.5\r\n');
    expect(store.events.at(-1)).toMatchObject({ action: "builder_export_csv", rowCount: 2 });
    expect([csvCell("+1"), csvCell("-x"), csvCell("@a"), csvCell(-5), csvCell(["a", "b"]), csvCell(true), csvCell(null)]).toEqual(["'+1", "'-x", "'@a", "-5", "a; b", "Yes", ""]);
  });
});

describe("B5: starter reports, rename, Excel export", () => {
  const STARTER = "starter-open-invoices-aged";
  // No starters ship since 2026-12-15; the mechanism is tested with the former "aged invoices" starter as a fixture.
  const fixture = {
    id: STARTER, name: "Open invoices by company, aged", description: "Invoices with a balance, by company, split by how many days past due they are.",
    definition: {
      schemaVersion: 1, dataset: "invoices",
      columns: [{ ref: "number" }, { ref: "account_name" }, { ref: "contact_name" }, { ref: "invoice_date" }, { ref: "due_date" }, { ref: "open_balance" }, { ref: "days_past_due" }],
      filters: [{ field: "open_balance", op: "gt", value: 0 }],
      groupBy: [{ field: "account_name" }],
      pivot: { field: "aging" },
      values: [{ id: "balance", agg: "sum", field: "open_balance", label: "Balance" }],
      sort: [{ ref: "balance", dir: "desc" }],
    },
  };
  beforeAll(() => { STARTERS.push(fixture); });
  afterAll(() => { STARTERS.splice(0); });

  it("no starters ship by default", async () => {
    STARTERS.splice(0);
    expect(((await listTemplates(deps(), eve)).body as { starters: unknown[] }).starters).toEqual([]);
    expect((await getTemplate(deps(), eve, STARTER)).status).toBe(404);
    STARTERS.push(fixture);
  });

  it("every org sees the starters, read-only; they run, export, and save as the user's own copy", async () => {
    const list = (await listTemplates(deps(), eve)).body as { starters: { id: string; system: boolean; canEdit: boolean }[] };
    expect(list.starters.map((s) => s.id)).toEqual([STARTER]);
    expect(list.starters.every((s) => s.system && !s.canEdit)).toBe(true);
    expect((await getTemplate(deps(), eve, STARTER)).status).toBe(200);
    expect((await runSaved(deps(), ann, STARTER, {})).status).toBe(200);
    for (const s of list.starters) expect((await exportXlsx(deps(), ann, s.id, {})).status).toBe(200); // starters omit empty lists: Excel must fill defaults
    expect((await updateTemplate(deps(), ann, STARTER, { name: "x" })).status).toBe(403);
    expect((await deleteTemplate(deps(), ann, STARTER)).status).toBe(403);
    expect((await getTemplate(deps(), ann, "starter-nope")).status).toBe(404);
    const copy = await duplicateTemplate(deps(), ann, STARTER);
    expect(copy.status).toBe(201);
    expect((copy.body as { template: { name: string; canEdit: boolean; system: boolean } }).template).toMatchObject({ name: "Open invoices by company, aged", canEdit: true, system: false });
  });

  it("the aged starter splits balances into Current, 1–30, 31–60, 61–90, Over 90, in that order", async () => {
    const due = (d: string) => `${d}T00:00:00+00:00`;
    const rows: CacheRow[] = [ // report date Mar 31, 2026
      { org_id: "A", id: "a", number: "1", account_name: "Acme", amount: 100, paid_amount: 0, due_date: due("2026-04-15") }, // Current
      { org_id: "A", id: "b", number: "2", account_name: "Acme", amount: 50, paid_amount: 10, due_date: due("2026-03-01") }, // 30 days: 1–30
      { org_id: "A", id: "c", number: "3", account_name: "Beta", amount: 70, paid_amount: 0, due_date: due("2025-12-01") }, // 120: Over 90
      { org_id: "A", id: "d", number: "4", account_name: "Beta", amount: 20, paid_amount: 20, due_date: due("2025-12-01") }, // paid: excluded
    ];
    const d = { ...deps(), load: async () => ({ rows, jobs: [] }) };
    const r = (await runSaved(d, ann, STARTER, {})).body as { result: { pivot: { columns: { label: string }[] }; totals: { balance: number }; rowCount: number } };
    expect(r.result.pivot.columns.map((c) => c.label)).toEqual(["Current", "1–30", "Over 90"]);
    expect(r.result.rowCount).toBe(3);
    expect(r.result.totals.balance).toBe(210);
  });

  it("rename: the creator changes only the name", async () => {
    const { template } = await make(ann);
    const r = await updateTemplate(deps(), ann, template.id, { name: "Renamed" });
    expect((r.body as { template: { name: string; definition: unknown } }).template).toMatchObject({ name: "Renamed", definition: DEF });
    expect((await updateTemplate(deps(), bob, template.id, { name: "Bob's" })).status).toBe(403);
  });

  it("Excel: header block with the title, typed values, SUBTOTAL totals, Detail with CRM links, Notes; logged", async () => {
    const { template } = await make(ann, { name: "Invoices by status", description: "Totals by status", definition: {
      ...DEF, groupBy: [{ field: "status" }], values: [{ id: "total", agg: "sum", field: "amount" }, { id: "avg", agg: "avg", field: "amount" }] } });
    const r = await exportXlsx(deps(), ann, template.id, {});
    expect(r.status).toBe(200);
    expect(r.filename).toBe("Invoices-by-status_A_2026-03-31.xlsx");
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Report", "Detail", "Notes"]);
    const ws = wb.getWorksheet("Report")!;
    expect([1, 2, 3, 4, 5].map((i) => ws.getCell(`A${i}`).value)).toEqual(["Invoices by status", "Totals by status", "Company: Company A", "Reporter: Ann", "Report date: Mar 31, 2026"]);
    expect(String(ws.getCell("A6").value)).toMatch(/^Filters: None \(all records\) · Data as of Mar 31, 2026/);
    // the table: Status | the report's columns (Invoice, Amount) | Count | Sum | Average; each group lists its records, then a subtotal
    let head = 0;
    ws.eachRow((row, n) => { if (row.getCell(1).value === "Status") head = n; });
    expect(ws.getRow(head).values).toEqual([undefined, "Status", "Invoice", "Amount", "Count", "Sum of Amount", "Average of Amount"]);
    const paid = ws.getRow(head + 1);
    expect(paid.getCell(1).value).toBe("Paid");
    expect(paid.getCell(2).value).toMatchObject({ text: "INV-2", hyperlink: expect.stringContaining("/crm/sales/invoices/i2") });
    expect([3, 4, 5, 6].map((c) => paid.getCell(c).value)).toEqual([5.5, 1, 5.5, 5.5]); // typed; the record's own count and values
    const paidSub = ws.getRow(head + 2);
    expect(paidSub.getCell(1).value).toBe("Paid subtotal");
    expect(paidSub.getCell(5).value).toMatchObject({ formula: `SUBTOTAL(9,E${head + 1}:E${head + 1})`, result: 5.5 });
    expect(ws.getRow(head + 3).getCell(1).value).toBe("Sent");
    expect(ws.getRow(head + 4).getCell(1).value).toBe("Sent subtotal");
    const total = ws.getRow(head + 5);
    expect(total.getCell(1).value).toBe("Total");
    // SUBTOTAL skips the subtotal rows inside its range, so the grand total counts each record once
    expect(total.getCell(4).value).toMatchObject({ formula: `SUBTOTAL(9,D${head + 1}:D${head + 4})`, result: 2 });
    expect(total.getCell(5).value).toMatchObject({ formula: `SUBTOTAL(9,E${head + 1}:E${head + 4})`, result: 15.5 });
    expect(total.getCell(6).value).toBe(7.75); // an average isn't summed: computed for all rows
    const detail = wb.getWorksheet("Detail")!;
    expect(detail.getRow(1).values).toEqual([undefined, "Invoice", "Amount"]);
    expect(detail.getCell("A3").value).toMatchObject({ text: "INV-2", hyperlink: expect.stringContaining("/crm/sales/invoices/i2") });
    const notes = wb.getWorksheet("Notes")!;
    const text: string[] = [];
    notes.eachRow((row) => text.push(String(row.getCell(1).value ?? "")));
    expect(text).toContain("How this report is built");
    expect(store.events.at(-1)).toMatchObject({ action: "builder_export_xlsx", rowCount: 2 });
  });
});

describe("downloading from the builder before saving", () => {
  it("Excel and CSV of an unsaved definition, titled with the builder's name; org-scoped, gated and logged", async () => {
    _clearRunCache();
    const d = deps();
    expect((await exportUnsaved(d, null, { name: "x", definition: DEF }, "csv")).status).toBe(401);
    const csv = await exportUnsaved(d, ann, { name: "Invoice Report This Year", definition: DEF }, "csv");
    expect(csv.status).toBe(200);
    expect(csv.filename).toMatch(/^Invoice-Report-This-Year_.*\.csv$/);
    expect(csv.body as string).not.toContain("B-SECRET");
    expect((csv.body as string).trim().split("\r\n")).toHaveLength(3); // header + org A's two invoices
    const xlsx = await exportUnsaved(d, ann, { name: "  ", definition: DEF }, "xlsx");
    expect(xlsx.status).toBe(200);
    expect(xlsx.filename).toMatch(/^Report_.*\.xlsx$/); // no name: "Report"
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsx.body as unknown as ArrayBuffer);
    expect(wb.getWorksheet("Report")!.getCell("A1").value).toBe("Report");
    expect((d.store as unknown as { events: { action: string; params: { templateId?: string } }[] }).events.slice(-2).map((e) => [e.action, e.params.templateId]))
      .toEqual([["builder_export_csv", "unsaved"], ["builder_export_xlsx", "unsaved"]]);
    expect((await exportUnsaved(d, ann, { name: "Bad", definition: { ...DEF, dataset: "nope" } }, "xlsx")).status).toBe(400);
  });
});
