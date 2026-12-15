import { beforeEach, describe, expect, it } from "vitest";
import type { Session } from "@/lib/auth/session";
import type { NewEvent } from "@/lib/access/store";
import type { Assignment, MsReportRow, Store, TemplateRow } from "@/lib/store/types";
import type { CacheRow } from "./catalog";
import { adminCreateMs, adminDeleteMs, adminListMs, adminUpdateMs, isMsId, msForCompany, msVisibleToCompany } from "./msReports";
import { _clearRunCache, createTemplate, deleteTemplate, duplicateTemplate, exportCsv, getTemplate, listTemplates, runSaved, updateTemplate, type Deps } from "./service";

/**
 * B6: MeasureSquare reports. Super Admins build a Report Builder report once and give it to every company or to the
 * companies it's assigned to; customers run, export and duplicate it but never change it; drafts only for Super Admins;
 * each company's run reads only its own data.
 */

const admin: Session = { userId: "jamie", orgId: "MS", email: "jamie@measuresquare.com", name: "Jamie", timeZone: "America/Los_Angeles" };
const ann: Session = { userId: "ann", orgId: "A", email: "ann@a.example", name: "Ann", timeZone: "America/Los_Angeles" };
const eve: Session = { userId: "eve", orgId: "B", email: "eve@b.example", name: "Eve", timeZone: "America/Los_Angeles" };
const DEF = { schemaVersion: 1, dataset: "invoices", columns: [{ ref: "number" }, { ref: "amount" }], values: [{ id: "total", agg: "sum", field: "amount" }] };
const NOW = new Date("2026-04-01T03:00:00Z");
const ROWS: CacheRow[] = [
  { org_id: "A", id: "a1", number: "A-1", amount: 10, status: "Sent", invoice_date: "2026-03-01T00:00:00+00:00" },
  { org_id: "B", id: "b1", number: "B-SECRET", amount: 999, status: "Sent", invoice_date: "2026-03-01T00:00:00+00:00" },
];

function fakeStore(kind: Store["kind"] = "postgres") {
  const ms: MsReportRow[] = [];
  const assignments: Assignment[] = [];
  const templates: TemplateRow[] = [];
  const events: NewEvent[] = [];
  let seq = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const s = {
    kind, events, ms, assignments,
    msReports: {
      list: async () => ms.filter((r) => !r.deleted_at),
      get: async (id: string) => ms.find((r) => r.id === id && !r.deleted_at) ?? null,
      create: async (r: Omit<MsReportRow, "id">) => {
        const row = { ...r, id: uuid(), updated_by: r.created_by, updated_by_name: r.created_by_name, created_at: NOW.toISOString(), updated_at: `${NOW.toISOString()}#${seq}`, deleted_at: null, deleted_by: null } as MsReportRow;
        ms.push(row); return row;
      },
      update: async (id: string, patch: Partial<MsReportRow>, by: { userId: string; name: string | null }) => {
        const r = ms.find((x) => x.id === id && !x.deleted_at);
        if (!r) return null;
        Object.assign(r, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), { updated_by: by.userId, updated_by_name: by.name, updated_at: `${NOW.toISOString()}#${++seq}` });
        return r;
      },
      softDelete: async (id: string, by: string) => { const r = ms.find((x) => x.id === id && !x.deleted_at); if (!r) return false; r.deleted_at = NOW.toISOString(); r.deleted_by = by; return true; },
    },
    activeAssignments: async (orgId: string) => assignments.filter((a) => a.org_id === orgId && !a.revoked_at).map((a) => ({ id: a.id, orgId: a.org_id, reportId: a.report_id, config: a.config })),
    isListedSuperAdmin: async (userId: string) => userId === "jamie",
    orgs: {
      get: async (orgId: string) => ({ org_id: orgId, name: `Company ${orgId}` }), userName: async () => null,
      allActiveAssignments: async () => assignments.filter((a) => !a.revoked_at),
      revokeAssignment: async (orgId: string, reportId: string, by: string) => {
        const a = assignments.find((x) => x.org_id === orgId && x.report_id === reportId && !x.revoked_at);
        if (!a) return null; a.revoked_at = NOW.toISOString(); a.revoked_by = by; return a.config;
      },
    },
    templates: {
      listVisible: async (orgId: string) => templates.filter((t) => t.org_id === orgId && !t.deleted_at),
      getVisible: async (orgId: string, _u: string, id: string) => templates.find((t) => t.org_id === orgId && t.id === id && !t.deleted_at) ?? null,
      create: async (orgId: string, t: Omit<TemplateRow, "id">) => { const row = { ...t, id: uuid(), org_id: orgId, created_at: NOW.toISOString(), updated_at: NOW.toISOString(), deleted_at: null, deleted_by: null, last_run_at: null, run_count: 0 } as TemplateRow; templates.push(row); return row; },
      recordRun: async () => { throw new Error("MeasureSquare reports aren't a company's own: no run count"); },
    },
    syncRuns: { lastOkFinishedAt: async () => "2026-03-31T09:33:00+00:00" },
    insertEvent: async (e: NewEvent) => { events.push(e); },
  };
  return s as unknown as Store & { events: NewEvent[]; ms: MsReportRow[]; assignments: Assignment[] };
}

let store: ReturnType<typeof fakeStore>;
const deps = (): Deps => ({ store, now: () => NOW, load: async (_s, orgId) => ({ rows: ROWS.filter((r) => r.org_id === orgId), jobs: [] }) });
const assign = (orgId: string, reportId: string) => store.assignments.push({ id: store.assignments.length + 1, org_id: orgId, report_id: reportId, config: {}, assigned_by: "jamie", assigned_at: NOW.toISOString(), revoked_at: null, revoked_by: null } as Assignment);
const create = async (extra: object = {}) => ((await adminCreateMs(store, admin, { name: "Open invoices (MS)", description: "By MeasureSquare", definition: DEF, ...extra })).body as { report: { id: string } }).report.id;
const homeIds = async (s: Session) => (await msForCompany(store, s.orgId)).map((t) => t.id);

beforeEach(() => { store = fakeStore(); _clearRunCache(); });

describe("who may change them", () => {
  it("only Super Admins create, change or delete; customers get 403, signed-out 401, Supabase 404", async () => {
    expect((await adminCreateMs(store, ann, { name: "x", definition: DEF })).status).toBe(403);
    expect((await adminCreateMs(store, null, { name: "x", definition: DEF })).status).toBe(401);
    const id = await create();
    expect((await adminUpdateMs(store, ann, id, { name: "hacked" })).status).toBe(403);
    expect((await adminDeleteMs(store, ann, id)).status).toBe(403);
    expect((await adminListMs(store, ann)).status).toBe(403);
    expect(store.ms[0].name).toBe("Open invoices (MS)");
    store = fakeStore("supabase");
    expect((await adminCreateMs(store, admin, { name: "x", definition: DEF })).status).toBe(404);
  });

  it("customers can't change one through the builder's template API either (403), only duplicate it", async () => {
    const id = await create({ status: "live", audience: "all" });
    expect((await updateTemplate(deps(), ann, id, { name: "x" })).status).toBe(403);
    expect((await deleteTemplate(deps(), ann, id)).status).toBe(403);
    const copy = await duplicateTemplate(deps(), ann, id);
    expect(copy.status).toBe(201);
    const t = (copy.body as { template: { id: string; name: string; canEdit: boolean; system: boolean } }).template;
    expect([isMsId(t.id), t.name, t.canEdit, t.system]).toEqual([false, "Open invoices (MS)", true, false]); // their own now
  });

  it("checks the definition and logs every change, with the status/audience move", async () => {
    const bad = await adminCreateMs(store, admin, { name: "", definition: { dataset: "nope" } });
    expect(bad.status).toBe(400);
    const id = await create();
    expect(store.ms[0]).toMatchObject({ status: "draft", audience: "selected", created_by: "jamie" }); // safe defaults
    await adminUpdateMs(store, admin, id, { status: "live", audience: "all" });
    await adminDeleteMs(store, admin, id);
    expect(store.events.map((e) => [e.action, e.reportId])).toEqual([["ms_report_create", id], ["ms_report_update", id], ["ms_report_delete", id]]);
    expect(store.events[1].params).toMatchObject({ status: { before: "draft", after: "live" }, audience: { before: "selected", after: "all" } });
  });
});

describe("who sees them", () => {
  it("a draft: no customer, even when assigned or for every company; a Super Admin can preview it", async () => {
    const id = await create({ audience: "all" });
    assign("A", id);
    expect(await homeIds(ann)).toEqual([]);
    expect((await getTemplate(deps(), ann, id)).status).toBe(404);
    expect((await getTemplate(deps(), admin, id)).status).toBe(200);
  });

  it("live for every company: every company sees it, named Created by MeasureSquare", async () => {
    const id = await create({ status: "live", audience: "all" });
    expect(await homeIds(ann)).toEqual([id]);
    expect(await homeIds(eve)).toEqual([id]);
    const t = ((await getTemplate(deps(), eve, id)).body as { template: { createdBy: string; system: boolean; canEdit: boolean } }).template;
    expect(t).toMatchObject({ createdBy: "MeasureSquare", system: true, canEdit: false });
  });

  it("live for selected companies: only those assigned; revoking hides it again", async () => {
    const id = await create({ status: "live" });
    assign("A", id);
    expect(await homeIds(ann)).toEqual([id]);
    expect(await homeIds(eve)).toEqual([]);
    expect((await runSaved(deps(), eve, id, {})).status).toBe(404); // not given to B: its existence isn't revealed
    store.assignments[0].revoked_at = NOW.toISOString();
    expect(await homeIds(ann)).toEqual([]);
  });

  it("the templates list carries them separately from the company's own reports", async () => {
    const id = await create({ status: "live", audience: "all" });
    const body = (await listTemplates(deps(), ann)).body as { templates: unknown[]; measureSquare: { id: string }[] };
    expect(body.templates).toEqual([]);
    expect(body.measureSquare.map((t) => t.id)).toEqual([id]);
  });

  it("msVisibleToCompany: live and (every company or assigned)", () => {
    const r = { id: "u1", status: "live" as const, audience: "selected" as const };
    expect(msVisibleToCompany(r, new Set(["ms-u1"]))).toBe(true);
    expect(msVisibleToCompany(r, new Set(["ms-u2"]))).toBe(false);
    expect(msVisibleToCompany({ ...r, audience: "all" }, new Set())).toBe(true);
    expect(msVisibleToCompany({ ...r, status: "draft", audience: "all" }, new Set(["ms-u1"]))).toBe(false);
  });
});

describe("running one: each company sees only its own data", () => {
  it("one report given to two companies runs on each one's own cache; runs are logged per company", async () => {
    const id = await create({ status: "live", audience: "all" });
    const a = (await runSaved(deps(), ann, id, {})).body as { result: { preview: Record<string, unknown>[] }; header: { company: string; title: string } };
    const b = (await runSaved(deps(), eve, id, {})).body as { result: { preview: Record<string, unknown>[] } };
    expect(a.result.preview.map((r) => r.number)).toEqual(["A-1"]);
    expect(b.result.preview.map((r) => r.number)).toEqual(["B-SECRET"]);
    expect(a.header).toMatchObject({ company: "Company A", title: "Open invoices (MS)" });
    const csv = await exportCsv(deps(), ann, id, {});
    expect(String(csv.body)).toContain("A-1");
    expect(String(csv.body)).not.toContain("B-SECRET");
    expect(store.events.filter((e) => e.action === "builder_run").map((e) => [e.orgId, e.params?.templateId])).toEqual([["A", id], ["B", id]]);
  });

  it("an edit reaches every company at once (no stale cached result)", async () => {
    const id = await create({ status: "live", audience: "all" });
    await runSaved(deps(), ann, id, {});
    await adminUpdateMs(store, admin, id, { name: "Renamed by MeasureSquare" });
    const again = (await runSaved(deps(), ann, id, {})).body as { header: { title: string } };
    expect(again.header.title).toBe("Renamed by MeasureSquare");
  });
});

describe("deleting one", () => {
  it("hides it everywhere and revokes its assignments", async () => {
    const id = await create({ status: "live" });
    assign("A", id); assign("B", id);
    const r = await adminDeleteMs(store, admin, id);
    expect(r.body).toEqual({ deleted: true, revokedFrom: 2 });
    expect(store.assignments.every((a) => a.revoked_at)).toBe(true);
    expect(await homeIds(ann)).toEqual([]);
    expect((await getTemplate(deps(), admin, id)).status).toBe(404);
  });
});

describe("Super Admin rule", () => {
  it("a listed user without a @measuresquare.com email is not a Super Admin here either", async () => {
    expect((await adminCreateMs(store, { ...admin, email: "jamie@ms.example" }, { name: "x", definition: DEF })).status).toBe(403);
  });
});
