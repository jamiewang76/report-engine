import type { AccessStore, EventAction, NewEvent } from "@/lib/access/store";
import type { CrmOrg } from "@/lib/crm/orgs";

/**
 * Repository interface for every data operation the app does (step A2, docs/appwrite-migration.md).
 * Implementations: Supabase (today) and Appwrite PostgreSQL (A4), chosen by STORE.
 *
 * Rules:
 * - Customer data (the CRM cache, sync runs) is only reachable through methods that take an orgId, and every
 *   implementation must throw when it is empty. There is no method that reads customer data without one.
 * - report_events is insert + read only: the EventsRepo has no update or delete methods (tested).
 * - The admin repo reads access-management tables across orgs (Super Admin console). It never reads cached CRM data.
 */

export type CacheTable = "deals" | "invoices" | "purchase_orders" | "work_orders" | "bids" | "quotes" | "change_orders" | "job_custom_fields";

/**
 * A filter the database applies before rows are returned (Report Builder pushdown). Always a SUPERSET of what the
 * engine's own filter keeps: the engine re-applies every filter, so pushdown only reduces what is read.
 */
export type CacheCondition =
  | { column: string; kind: "dateFrom" | "dateTo"; value: string } // calendar date of the stored value >= / <= YYYY-MM-DD
  | { column: string; kind: "textIn"; values: string[] }            // trimmed, case-insensitive equality
  | { column: string; kind: "bool"; value: boolean };

/** The CRM cache for ONE org. Every query is filtered by that org; upserts force its org_id. */
export interface CacheRepo {
  readonly orgId: string;
  /** Every row of this org, paged internally, ordered by `orderBy` (a unique column). `columns` is a comma list. */
  selectAll<T = Record<string, unknown>>(table: CacheTable, columns: string, orderBy?: string): Promise<T[]>;
  /** Like selectAll, with conditions applied in the database (Report Builder; Postgres store only). */
  selectWhere<T = Record<string, unknown>>(table: CacheTable, columns: string, where: CacheCondition[], orderBy?: string): Promise<T[]>;
  /** Insert-or-update by (org_id, id), chunked internally. org_id is overwritten with this repo's org. */
  upsert(table: CacheTable, rows: Record<string, unknown>[]): Promise<void>;
  /** Delete this org's rows with these ids (chunked). */
  deleteIds(table: CacheTable, ids: string[]): Promise<void>;
}

export type SyncRun = { id: number; status: string; started_at: string; finished_at: string | null; error: string | null };

/** sync_runs, always for one org. */
export interface SyncRunsRepo {
  /** started_at of the latest successful run (incremental deal sync starts there). */
  lastOkStartedAt(orgId: string): Promise<string | null>;
  /** finished_at of the latest successful run ("Data as of"). */
  lastOkFinishedAt(orgId: string): Promise<string | null>;
  /** The most recently started run, any status. */
  latest(orgId: string): Promise<SyncRun | null>;
  /** True if any run started at or after `since` (manual-refresh rate limit). */
  startedSince(orgId: string, since: Date): Promise<boolean>;
  start(orgId: string): Promise<number>;
  /**
   * ok: complete. partial: stopped at the time limit, the next run resumes it (not an error for the UI). error: failed.
   * cursorAt (Postgres only): when this run's deal list was requested; the next incremental sync starts there.
   */
  finish(id: number, result: SyncRunResult): Promise<void>;
}

export type SyncRunResult =
  | { status: "ok"; counts: Record<string, unknown>; cursorAt?: string | null }
  | { status: "partial"; counts: Record<string, unknown>; cursorAt?: string | null }
  | { status: "error"; error: string };

/** A6 sync jobs on Appwrite Functions: per-org lock, resume cursors, stale-run cleanup (Postgres store only). */
export interface SyncJobsRepo {
  /**
   * Take (or, for the same holder, extend) the org's lock for ttlMs; false if another holder has an unexpired lock.
   * An expired lock is taken over.
   */
  tryLock(orgId: string, holder: string, ttlMs: number): Promise<boolean>;
  /** Release the lock if this holder still has it. */
  unlock(orgId: string, holder: string): Promise<void>;
  getState<T>(key: string): Promise<T | null>;
  setState(key: string, value: unknown): Promise<void>;
  deleteState(key: string): Promise<void>;
  /** Close runs still "running" that started before `before` (their function was killed) as error "timed out". */
  closeStaleRuns(before: Date): Promise<number>;
}

export type ConnectionRow = {
  org_id: string;
  user_id: string;
  email: string | null;
  user_name: string | null;
  org_name: string | null;
  refresh_token_enc: string | null;
  source_org_id: string | null;
  user_orgs: CrmOrg[] | null;
  revoked: boolean;
  updated_at: string;
};

/** connections. Refresh tokens are only ever returned to the server-side CRM connection code. */
export interface ConnectionsRepo {
  /** Insert or replace the sign-in row (org, user), keeping user_orgs when not given. */
  upsertSignIn(row: Omit<ConnectionRow, "user_orgs"> & { user_orgs?: CrmOrg[] }): Promise<void>;
  /** The row for (org, user), revoked or not (switch-org decides how to update it). */
  find(orgId: string, userId: string): Promise<Pick<ConnectionRow, "refresh_token_enc"> | null>;
  insert(row: Omit<ConnectionRow, "refresh_token_enc" | "user_orgs">): Promise<void>;
  update(orgId: string, userId: string, patch: Partial<Omit<ConnectionRow, "org_id" | "user_id">>): Promise<void>;
  /** Active (non-revoked) row for (org, user). */
  findActive(orgId: string, userId: string): Promise<Pick<ConnectionRow, "refresh_token_enc" | "source_org_id"> | null>;
  /** user_id of the most recently updated active connection for the org (used by sync). */
  latestActiveUserId(orgId: string): Promise<string | null>;
  /** user_orgs stored on the user's active sign-in row for homeOrgId. */
  userOrgs(userId: string, homeOrgId: string): Promise<CrmOrg[] | null>;
  /** The user's active connections (org id + name). */
  activeForUser(userId: string): Promise<{ org_id: string; org_name: string | null }[]>;
  /** Distinct org ids with at least one active connection (nightly sync). */
  activeOrgIds(): Promise<string[]>;
}

export type ActivityFilters = { orgId?: string; reportId?: string; user?: string; action?: string; from?: string; to?: string };
export type ActivityRow = {
  id: number; org_id: string | null; user_id: string; user_email: string | null; report_id: string | null;
  action: EventAction; params: Record<string, unknown>; row_count: number | null; created_at: string;
};

/** report_events: INSERT AND READ ONLY. Never add update or delete methods (see store.test.ts). */
export interface EventsRepo {
  insert(e: NewEvent): Promise<void>;
  hasSince(orgId: string, userId: string, action: EventAction, since: Date): Promise<boolean>;
  /** Newest first, with the exact total for paging. */
  page(f: ActivityFilters, page: number, pageSize: number): Promise<{ rows: ActivityRow[]; total: number }>;
  /** Newest first, at most `limit` rows. */
  forExport(f: ActivityFilters, limit: number): Promise<ActivityRow[]>;
}

export type OrgOverview = {
  org_id: string; name: string;
  first_seen_at: string | null; last_seen_at: string | null; // first/last sign-in; null if added by an admin and nobody signed in yet
  added_by: string | null; added_at: string | null;
  active_reports: number; last_sync_at: string | null; last_export_at: string | null; user_count: number;
};
export type OrgUser = { org_id: string; user_id: string; email: string | null; name: string | null; first_seen_at: string; last_seen_at: string };
export type Assignment = {
  id: number; org_id: string; report_id: string; config: Record<string, unknown>;
  assigned_by: string; assigned_at: string; revoked_at: string | null; revoked_by: string | null;
};

export class AlreadyAssignedError extends Error {}

/** Organizations, users and report assignments: the access-management side (admin console, headers). */
export interface OrgsRepo {
  get(orgId: string): Promise<{ org_id: string; name: string } | null>;
  names(orgIds: string[]): Promise<{ org_id: string; name: string }[]>;
  /** Insert an org added from the admin console; no-op if it exists. */
  ensureAddedByAdmin(org: { id: string; name: string }, addedBy: string, at: Date): Promise<void>;
  overview(): Promise<OrgOverview[]>;
  overviewOne(orgId: string): Promise<OrgOverview | null>;
  /** Name contains `term` (case-insensitive) or org id equals it. `term` is already sanitized. */
  searchOverview(term: string, limit: number): Promise<OrgOverview[]>;
  userName(orgId: string, userId: string): Promise<string | null>;
  usersOf(orgIds: string[]): Promise<OrgUser[]>;
  usersById(userIds: string[]): Promise<{ user_id: string; name: string | null; email: string | null }[]>;
  assignmentsOf(orgId: string): Promise<Assignment[]>;
  allActiveAssignments(): Promise<Assignment[]>;
  activeAssignment(orgId: string, reportId: string): Promise<Pick<Assignment, "id" | "config"> | null>;
  /** Throws AlreadyAssignedError if an active assignment exists. */
  insertAssignment(a: { org_id: string; report_id: string; config: Record<string, unknown>; assigned_by: string }): Promise<void>;
  /** Revoke the active assignment; returns its config, or null if none was active. */
  revokeAssignment(orgId: string, reportId: string, by: string, at: Date): Promise<Record<string, unknown> | null>;
  updateAssignmentConfig(id: number, config: Record<string, unknown>): Promise<void>;
  /** Give a built-in report to every company (on) or back to assigned companies only (off). Returns whether it changed. */
  setEveryCompany(reportId: string, on: boolean, by: string): Promise<boolean>;
}

export type TemplateVisibility = "org" | "private";
export type TemplateRow = {
  id: string; org_id: string; created_by: string; created_by_name: string | null;
  name: string; description: string; visibility: TemplateVisibility;
  definition: Record<string, unknown>; schema_version: number;
  created_at: string; updated_at: string; deleted_at: string | null; deleted_by: string | null;
  last_run_at: string | null; run_count: number;
};
export type NewTemplate = Pick<TemplateRow, "created_by" | "created_by_name" | "name" | "description" | "visibility" | "definition" | "schema_version">;
export type TemplatePatch = Partial<Pick<TemplateRow, "name" | "description" | "visibility" | "definition" | "schema_version">>;

/**
 * report_templates (Report Builder), always for one org. Visibility: 'org' templates are seen by everyone in the org,
 * 'private' only by their creator; only the creator edits or deletes (src/lib/builder/access.ts has the same rules).
 * Deletes are soft (deleted_at); a Super Admin can restore.
 */
export interface TemplatesRepo {
  /** Not deleted, and shared or this user's own; newest first. */
  listVisible(orgId: string, userId: string): Promise<TemplateRow[]>;
  /** The template if this user may see it, else null (other org, deleted, someone else's private, or not an id). */
  getVisible(orgId: string, userId: string, id: string): Promise<TemplateRow | null>;
  create(orgId: string, t: NewTemplate): Promise<TemplateRow>;
  /** Creator only; null if not found, not theirs or deleted. */
  update(orgId: string, userId: string, id: string, patch: TemplatePatch): Promise<TemplateRow | null>;
  /** Creator only; false if not found, not theirs or already deleted. */
  softDelete(orgId: string, userId: string, id: string): Promise<boolean>;
  recordRun(orgId: string, id: string): Promise<void>;
  /** Super Admin support view: every template of the org, including private and deleted ones. */
  allForOrg(orgId: string): Promise<TemplateRow[]>;
  /** Super Admin: undo a soft delete. */
  restore(orgId: string, id: string): Promise<boolean>;
}

/**
 * ms_reports (B6): Report Builder reports MeasureSquare Super Admins build once and give to customer companies, every
 * company (audience 'all') or those with an assignment row report_id = 'ms-' + id ('selected'). Server table: the app
 * decides who sees what (src/lib/builder/msReports.ts). Soft delete only.
 */
export type MsAudience = "all" | "selected";
export type MsStatus = "draft" | "live";
export type MsReportRow = {
  id: string; name: string; description: string; definition: Record<string, unknown>; schema_version: number;
  audience: MsAudience; status: MsStatus;
  created_by: string; created_by_name: string | null; updated_by: string; updated_by_name: string | null;
  created_at: string; updated_at: string; deleted_at: string | null; deleted_by: string | null;
};
export type NewMsReport = Pick<MsReportRow, "name" | "description" | "definition" | "schema_version" | "audience" | "status" | "created_by" | "created_by_name">;
export type MsReportPatch = Partial<Pick<MsReportRow, "name" | "description" | "definition" | "schema_version" | "audience" | "status">>;
export interface MsReportsRepo {
  /** Not deleted, newest change first. */
  list(): Promise<MsReportRow[]>;
  /** Not deleted; null for an unknown id or one that isn't a UUID. */
  get(id: string): Promise<MsReportRow | null>;
  create(r: NewMsReport): Promise<MsReportRow>;
  update(id: string, patch: MsReportPatch, by: { userId: string; name: string | null }): Promise<MsReportRow | null>;
  softDelete(id: string, by: string): Promise<boolean>;
}
/** Admin "Report Builder" view: custom report counts per company (db/appwrite/0011 admin_template_overview). */
export type TemplateOverview = { org_id: string; live: number; private: number; deleted: number; runs: number; last_changed_at: string | null; last_run_at: string | null };

/** Per-user settings (db/appwrite/0016), always for one org and the session's user. Keys: lowercase, e.g. "welcome.dismissed". */
export interface PrefsRepo {
  get(orgId: string, userId: string, keys: string[]): Promise<Record<string, unknown>>;
  set(orgId: string, userId: string, key: string, value: unknown): Promise<void>;
}

export interface Store extends AccessStore {
  readonly kind: "supabase" | "postgres";
  cache(orgId: string): CacheRepo;
  syncRuns: SyncRunsRepo;
  syncJobs: SyncJobsRepo;
  connections: ConnectionsRepo;
  events: EventsRepo;
  orgs: OrgsRepo;
  templates: TemplatesRepo;
  msReports: MsReportsRepo;
  /** Per-user settings (Appwrite only; Supabase: nothing stored). */
  prefs: PrefsRepo;
  /** Admin: custom report counts per company (Appwrite only). */
  templateOverview(): Promise<TemplateOverview[]>;
}
