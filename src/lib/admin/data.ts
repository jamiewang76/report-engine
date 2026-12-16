import type { Session } from "@/lib/auth/session";
import { isMsId, MS_PREFIX } from "@/lib/builder/msReports";
import { logEvent } from "@/lib/access";
import { AlreadyAssignedError, store, type ActivityFilters, type ActivityRow, type Assignment, type OrgOverview, type OrgUser } from "@/lib/store";
import { getReport } from "@/lib/reports/registry";
import { validateConfig } from "@/lib/reports/schema";

/**
 * Admin console data. Reads ONLY organizations, org_users, report_assignments, report_events, sync_runs
 * (via admin_org_overview) and super_admins. It must never read cached CRM data (deals, invoices, ...):
 * Super Admins manage access, they do not see customers' business data. No "preview as org" in v1.
 */

export type { ActivityFilters, ActivityRow, Assignment, OrgOverview, OrgUser };

export async function orgOverview(): Promise<OrgOverview[]> {
  return store().orgs.overview();
}

export async function usersByOrg(orgIds: string[]): Promise<Map<string, OrgUser[]>> {
  const out = new Map<string, OrgUser[]>();
  if (!orgIds.length) return out;
  for (const u of await store().orgs.usersOf(orgIds)) out.set(u.org_id, [...(out.get(u.org_id) ?? []), u]);
  return out;
}

/** Orgs already in the app whose name or id matches. Cheap (no CRM call). */
export async function searchKnownOrgs(q: string, limit = 25): Promise<OrgOverview[]> {
  const term = q.trim().replace(/[%,()"\\*:]/g, "");
  if (!term) return [];
  return store().orgs.searchOverview(term, limit);
}

/** Add a CRM org found via search before anyone from it has signed in. No-op if it already exists. */
export async function ensureOrgForAdmin(s: Session, org: { id: string; name: string }) {
  await store().orgs.ensureAddedByAdmin(org, s.userId, new Date());
}

/**
 * Assign several live reports at once with default settings (edit settings afterwards per report).
 * `org` must come from a server-side CRM lookup or the organizations table, never from the form.
 */
export async function assignReports(s: Session, org: { id: string; name: string }, reportIds: string[]) {
  if (!reportIds.length) throw new AdminError("Select at least one report");
  await ensureOrgForAdmin(s, org);
  const done: string[] = [];
  const failed: string[] = [];
  for (const id of [...new Set(reportIds)]) {
    try {
      await assignReport(s, org.id, id, {});
      done.push(await reportName(id));
    } catch (e) {
      if (!(e instanceof AdminError)) throw e;
      failed.push(`${await reportName(id)}: ${e.message}`);
    }
  }
  return { done, failed };
}

export async function orgDetail(orgId: string) {
  const [org, assignments, users, events] = await Promise.all([
    store().orgs.overviewOne(orgId),
    store().orgs.assignmentsOf(orgId),
    usersByOrg([orgId]),
    activity({ orgId }, 1, 25),
  ]);
  if (!org) return null;
  return {
    org,
    active: assignments.filter((a) => !a.revoked_at),
    history: assignments,
    users: users.get(orgId) ?? [],
    events,
  };
}

/** Active assignments with org names, for the Reports page. */
export async function activeAssignmentsWithOrgs() {
  const rows = await store().orgs.allActiveAssignments();
  const orgIds = [...new Set(rows.map((r) => r.org_id))];
  const names = new Map((await store().orgs.names(orgIds)).map((o) => [o.org_id, o.name]));
  return rows.map((r) => ({ ...r, org_name: names.get(r.org_id) ?? r.org_id }));
}

/** Display names for user ids (assigned_by etc.), from org_users. */
export async function userLabels(userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return new Map();
  return new Map((await store().orgs.usersById(ids)).map((u) => [u.user_id, u.name || u.email || u.user_id]));
}

// ---------- Activity log ----------

export async function activity(f: ActivityFilters, page = 1, pageSize = 50) {
  const p = Math.max(1, page);
  const { rows, total } = await store().events.page(f, p, pageSize);
  return { rows, total, page: p, pageSize };
}

export async function activityForExport(f: ActivityFilters, limit = 10_000) {
  return store().events.forExport(f, limit);
}

// ---------- Mutations (each one is logged as admin_*) ----------

export class AdminError extends Error {}

const actor = (s: Session) => ({ userId: s.userId, userEmail: s.email });

/** A MeasureSquare report (B6) can be assigned while it's a draft (customers see it once it's live), only when it's
 * for selected companies (one for every company needs no assignment). */
async function msAssignable(reportId: string): Promise<{ name: string }> {
  const r = await store().msReports.get(reportId.slice(MS_PREFIX.length));
  if (!r) throw new AdminError("Unknown report");
  if (r.audience === "all") throw new AdminError(`${r.name} is already given to every company`);
  return r;
}

/** Display name of a built-in or MeasureSquare report id (admin messages). */
export async function reportName(reportId: string): Promise<string> {
  if (isMsId(reportId)) return (await store().msReports.get(reportId.slice(MS_PREFIX.length)))?.name ?? reportId;
  return getReport(reportId)?.name ?? reportId;
}

export async function assignReport(s: Session, orgId: string, reportId: string, configInput: unknown) {
  if (isMsId(reportId)) {
    await msAssignable(reportId);
    if (!(await store().orgs.get(orgId))) throw new AdminError("Unknown organization");
    try {
      await store().orgs.insertAssignment({ org_id: orgId, report_id: reportId, config: {}, assigned_by: s.userId });
    } catch (e) {
      if (e instanceof AlreadyAssignedError) throw new AdminError("Already assigned");
      throw e;
    }
    await logEvent(store(), { ...actor(s), orgId, reportId, action: "admin_assign", params: { after: {} } });
    return;
  }
  const report = getReport(reportId);
  if (!report) throw new AdminError("Unknown report");
  if (report.status !== "live") throw new AdminError(`${report.name} is ${report.status}; only live reports can be assigned`);
  const v = validateConfig(report.configSchema, configInput);
  if (!v.ok) throw new AdminError(`Invalid settings: ${Object.entries(v.errors).map(([k, e]) => `${k}: ${e}`).join("; ")}`);
  if (!(await store().orgs.get(orgId))) throw new AdminError("Unknown organization");

  try {
    await store().orgs.insertAssignment({ org_id: orgId, report_id: reportId, config: v.value, assigned_by: s.userId });
  } catch (e) {
    if (e instanceof AlreadyAssignedError) throw new AdminError("Already assigned");
    throw e;
  }
  await logEvent(store(), { ...actor(s), orgId, reportId, action: "admin_assign", params: { after: v.value } });
}

/**
 * Give a built-in report to every company (on), or back to only the companies assigned to it (off). Live reports only.
 * Existing assignments are kept either way (they carry a company's own settings and who had it before).
 */
export async function setBuiltinEveryCompany(s: Session, reportId: string, on: boolean) {
  const report = getReport(reportId);
  if (!report || isMsId(reportId)) throw new AdminError("Unknown report");
  if (on && report.status !== "live") throw new AdminError(`${report.name} is ${report.status}; only live reports can be given to every company`);
  const changed = await store().orgs.setEveryCompany(reportId, on, s.userId);
  if (changed) await logEvent(store(), { ...actor(s), orgId: null, reportId, action: "admin_audience_change", params: { everyCompany: on } });
}

/** Built-in report ids given to every company. */
export const builtinEveryCompany = async () => new Set(await store().everyCompanyReports());

export async function revokeReport(s: Session, orgId: string, reportId: string) {
  const before = await store().orgs.revokeAssignment(orgId, reportId, s.userId, new Date());
  if (!before) throw new AdminError("Not currently assigned");
  await logEvent(store(), { ...actor(s), orgId, reportId, action: "admin_revoke", params: { before } });
}

export async function updateReportConfig(s: Session, orgId: string, reportId: string, configInput: unknown) {
  const report = getReport(reportId);
  if (!report) throw new AdminError("Unknown report");
  const v = validateConfig(report.configSchema, configInput);
  if (!v.ok) throw new AdminError(`Invalid settings: ${Object.entries(v.errors).map(([k, e]) => `${k}: ${e}`).join("; ")}`);
  const current = await store().orgs.activeAssignment(orgId, reportId);
  if (!current) throw new AdminError("Not currently assigned");
  if (JSON.stringify(current.config) === JSON.stringify(v.value)) return;
  await store().orgs.updateAssignmentConfig(current.id, v.value);
  await logEvent(store(), { ...actor(s), orgId, reportId, action: "admin_config_change", params: { before: current.config, after: v.value } });
}

export async function logActivityExport(s: Session, filters: ActivityFilters, rowCount: number) {
  await logEvent(store(), { ...actor(s), orgId: filters.orgId ?? null, reportId: filters.reportId ?? null, action: "admin_export_activity", params: { filters }, rowCount });
}
