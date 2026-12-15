import type { Session } from "@/lib/auth/session";
import { isSuperAdmin } from "@/lib/access";
import type { MsAudience, MsReportRow, MsStatus, Store, TemplateRow } from "@/lib/store/types";
import { SCHEMA_VERSION, validateTemplate } from "./template";

/**
 * MeasureSquare reports (B6): Report Builder reports that MeasureSquare Super Admins build once and give to customer
 * companies. Stored in ms_reports (db/appwrite/0011_ms_reports.sql), shown to customers like the starter reports:
 * read-only, "Created by MeasureSquare", run/export/duplicate. Ids seen by the app are "ms-" + the row's UUID.
 *
 * Who sees one (customers): live, and either audience 'all' (every company) or 'selected' with an active assignment
 * (report_assignments.report_id = its "ms-" id, assigned in Admin like a built-in report). Drafts: Super Admins only.
 * Super Admins may open any of them on their current company (preview), but the homepage lists only what that
 * company's users see. Only Super Admins create, change or delete them, through the admin API.
 */

export const MS_PREFIX = "ms-";
export const isMsId = (id: string) => id.startsWith(MS_PREFIX);
export const msId = (uuid: string) => MS_PREFIX + uuid;
const uuidOf = (id: string) => (isMsId(id) ? id.slice(MS_PREFIX.length) : id);

/** What a company's users see: live, and for every company or assigned to this one. */
export const msVisibleToCompany = (r: Pick<MsReportRow, "id" | "status" | "audience">, assignedIds: ReadonlySet<string>) =>
  r.status === "live" && (r.audience === "all" || assignedIds.has(msId(r.id)));

/** As a read-only template row of the viewer's company (never written): created by "system" (MeasureSquare). */
export function msAsTemplate(r: MsReportRow, orgId: string): TemplateRow {
  return {
    id: msId(r.id), org_id: orgId, created_by: "system", created_by_name: "MeasureSquare", name: r.name, description: r.description,
    visibility: "org", definition: r.definition, schema_version: r.schema_version,
    created_at: r.created_at, updated_at: r.updated_at, deleted_at: null, deleted_by: null, last_run_at: null, run_count: 0,
  };
}

const assignedTo = async (store: Store, orgId: string) =>
  new Set((await store.activeAssignments(orgId)).filter((a) => a.orgId === orgId && isMsId(a.reportId)).map((a) => a.reportId));

/** The MeasureSquare reports this company's users see, as template rows (homepage). */
export async function msForCompany(store: Store, orgId: string): Promise<TemplateRow[]> {
  const rows = await store.msReports.list();
  if (!rows.length) return [];
  const assigned = await assignedTo(store, orgId);
  return rows.filter((r) => msVisibleToCompany(r, assigned)).map((r) => msAsTemplate(r, orgId));
}

/** One MeasureSquare report, if this user may open it on their current company (Super Admins: any, as a preview). */
export async function msVisible(store: Store, s: Session, id: string): Promise<TemplateRow | null> {
  const r = await store.msReports.get(uuidOf(id));
  if (!r) return null;
  if (msVisibleToCompany(r, await assignedTo(store, s.orgId)) || (await isSuperAdmin(store, s))) return msAsTemplate(r, s.orgId);
  return null;
}

// ---------- Super Admin changes (admin API) ----------

export type MsInput = { name?: unknown; description?: unknown; definition?: unknown; audience?: unknown; status?: unknown };
type Reply = { status: number; body: unknown };
const err = (status: number, error: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error, ...extra } });

/** The admin's view of one: its "ms-" id, settings, and how many companies it's assigned to. */
export const msPublic = (r: MsReportRow, assignedCount: number) => ({
  id: msId(r.id), name: r.name, description: r.description, definition: r.definition, audience: r.audience, status: r.status,
  createdBy: r.created_by_name ?? r.created_by, updatedBy: r.updated_by_name ?? r.updated_by, createdAt: r.created_at, updatedAt: r.updated_at,
  assignedCount,
});

function check(input: MsInput, partial: boolean):
  { ok: true; value: { name?: string; description?: string; definition?: Record<string, unknown>; audience?: MsAudience; status?: MsStatus } } | { ok: false; reply: Reply } {
  const errors: string[] = [];
  const out: { name?: string; description?: string; definition?: Record<string, unknown>; audience?: MsAudience; status?: MsStatus } = {};
  if (input.name !== undefined || !partial) {
    const n = typeof input.name === "string" ? input.name.trim() : "";
    if (!n || n.length > 120) errors.push("Name: required, up to 120 characters"); else out.name = n;
  }
  if (input.description !== undefined) {
    if (typeof input.description !== "string" || input.description.length > 2000) errors.push("Description: up to 2,000 characters");
    else out.description = input.description.trim();
  }
  if (input.audience !== undefined) {
    if (input.audience !== "all" && input.audience !== "selected") errors.push('Audience: "all" (every company) or "selected" (companies it is assigned to)');
    else out.audience = input.audience;
  }
  if (input.status !== undefined) {
    if (input.status !== "draft" && input.status !== "live") errors.push('Status: "draft" or "live"');
    else out.status = input.status;
  }
  if (input.definition !== undefined || !partial) {
    // No company's custom fields: a MeasureSquare report must work for every company it's given to.
    const v = validateTemplate(input.definition, []);
    if (!v.ok) errors.push(...v.errors); else out.definition = v.value as unknown as Record<string, unknown>;
  }
  return errors.length ? { ok: false, reply: { status: 400, body: { error: "The report has problems", errors } } } : { ok: true, value: out };
}

async function guard(store: Store, s: Session | null): Promise<Reply | null> {
  if (!s) return err(401, "Not signed in");
  if (store.kind !== "postgres") return err(404, "The Report Builder isn't available here yet.");
  if (!(await isSuperAdmin(store, s))) return err(403, "Only MeasureSquare Super Admins can change MeasureSquare reports.");
  return null;
}

const assignedCounts = async (store: Store) => {
  const m = new Map<string, number>();
  for (const a of await store.orgs.allActiveAssignments()) if (isMsId(a.report_id)) m.set(a.report_id, (m.get(a.report_id) ?? 0) + 1);
  return m;
};

export async function adminListMs(store: Store, s: Session | null): Promise<Reply> {
  const g = await guard(store, s); if (g) return g;
  const [rows, counts] = await Promise.all([store.msReports.list(), assignedCounts(store)]);
  return { status: 200, body: { reports: rows.map((r) => msPublic(r, counts.get(msId(r.id)) ?? 0)) } };
}

export async function adminGetMs(store: Store, s: Session | null, id: string): Promise<Reply> {
  const g = await guard(store, s); if (g) return g;
  const r = await store.msReports.get(uuidOf(id));
  if (!r) return err(404, "Report not found");
  return { status: 200, body: { report: msPublic(r, (await assignedCounts(store)).get(msId(r.id)) ?? 0) } };
}

/** New ones start as drafts for selected companies unless the input says otherwise. */
export async function adminCreateMs(store: Store, s: Session | null, input: MsInput): Promise<Reply> {
  const g = await guard(store, s); if (g) return g;
  const c = check(input, false);
  if (!c.ok) return c.reply;
  const r = await store.msReports.create({
    name: c.value.name!, description: c.value.description ?? "", definition: c.value.definition!, schema_version: SCHEMA_VERSION,
    audience: c.value.audience ?? "selected", status: c.value.status ?? "draft", created_by: s!.userId, created_by_name: s!.name,
  });
  await store.insertEvent({ orgId: null, userId: s!.userId, userEmail: s!.email, reportId: msId(r.id), action: "ms_report_create",
    params: { name: r.name, audience: r.audience, status: r.status, dataset: (r.definition as { dataset?: string }).dataset } });
  return { status: 201, body: { report: msPublic(r, 0) } };
}

export async function adminUpdateMs(store: Store, s: Session | null, id: string, input: MsInput): Promise<Reply> {
  const g = await guard(store, s); if (g) return g;
  const found = await store.msReports.get(uuidOf(id));
  if (!found) return err(404, "Report not found");
  const before = { ...found }; // a copy: what it was, for the log
  const c = check(input, true);
  if (!c.ok) return c.reply;
  const r = await store.msReports.update(before.id, { ...c.value, ...(c.value.definition ? { schema_version: SCHEMA_VERSION } : {}) }, { userId: s!.userId, name: s!.name });
  if (!r) return err(404, "Report not found");
  const changed = Object.keys(c.value);
  await store.insertEvent({ orgId: null, userId: s!.userId, userEmail: s!.email, reportId: msId(r.id), action: "ms_report_update", params: {
    name: r.name, changed,
    ...(c.value.status && c.value.status !== before.status ? { status: { before: before.status, after: r.status } } : {}),
    ...(c.value.audience && c.value.audience !== before.audience ? { audience: { before: before.audience, after: r.audience } } : {}),
  } });
  return { status: 200, body: { report: msPublic(r, (await assignedCounts(store)).get(msId(r.id)) ?? 0) } };
}

/** Soft delete; its assignments are revoked too, so no company keeps a dangling one. */
export async function adminDeleteMs(store: Store, s: Session | null, id: string): Promise<Reply> {
  const g = await guard(store, s); if (g) return g;
  const r = await store.msReports.get(uuidOf(id));
  if (!r) return err(404, "Report not found");
  if (!(await store.msReports.softDelete(r.id, s!.userId))) return err(404, "Report not found");
  const revoked: string[] = [];
  for (const a of await store.orgs.allActiveAssignments()) {
    if (a.report_id !== msId(r.id)) continue;
    if (await store.orgs.revokeAssignment(a.org_id, a.report_id, s!.userId, new Date())) revoked.push(a.org_id);
  }
  await store.insertEvent({ orgId: null, userId: s!.userId, userEmail: s!.email, reportId: msId(r.id), action: "ms_report_delete", params: { name: r.name, revokedFrom: revoked } });
  return { status: 200, body: { deleted: true, revokedFrom: revoked.length } };
}
