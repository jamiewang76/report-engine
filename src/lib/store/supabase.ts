import { db } from "@/lib/db";
import type { CrmOrg } from "@/lib/crm/orgs";
import {
  AlreadyAssignedError,
  type ActivityFilters, type ActivityRow, type Assignment, type CacheRepo, type CacheTable, type ConnectionsRepo,
  type EventsRepo, type OrgOverview, type TemplatesRepo, type MsReportsRepo, type OrgsRepo, type OrgUser, type Store, type SyncJobsRepo, type SyncRun, type SyncRunsRepo,
} from "./types";

/**
 * Supabase implementation of the Store (service role, server only). The queries are the ones the app used before A2,
 * moved here unchanged. This file and src/lib/db.ts are the only places that touch Supabase (store.test.ts).
 */

const must = <T extends { error: unknown }>(r: T): T => {
  if (r.error) throw r.error;
  return r;
};
const requireOrg = (orgId: string) => {
  if (!orgId) throw new Error("orgId required");
  return orgId;
};

// ---------- CRM cache (one org) ----------

function cache(orgId: string): CacheRepo {
  requireOrg(orgId);
  return {
    orgId,
    /**
     * Every row for this org, paged (PostgREST caps a single response at 1,000 rows by default, which would silently
     * truncate reports). Ordered by `orderBy` (a unique column) so pages are stable.
     */
    async selectAll<T>(table: CacheTable, columns: string, orderBy = "id", pageSize = 1000): Promise<T[]> {
      const out: T[] = [];
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await db().from(table).select(columns).eq("org_id", orgId)
          .order(orderBy, { ascending: true }).range(from, from + pageSize - 1);
        if (error) throw error;
        out.push(...((data ?? []) as T[]));
        if (!data || data.length < pageSize) return out;
      }
    },
    async selectWhere() {
      throw new Error("Filtered reads (Report Builder) need STORE=postgres");
    },
    async upsert(table, rows) {
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await db().from(table).upsert(rows.slice(i, i + 500).map((r) => ({ ...r, org_id: orgId })));
        if (error) throw error;
      }
    },
    async deleteIds(table, ids) {
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await db().from(table).delete().eq("org_id", orgId).in("id", ids.slice(i, i + 200));
        if (error) throw error;
      }
    },
  };
}

// ---------- sync_runs ----------

const syncRuns: SyncRunsRepo = {
  async lastOkStartedAt(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("sync_runs").select("started_at").eq("org_id", orgId).eq("status", "ok")
      .order("started_at", { ascending: false }).limit(1).maybeSingle());
    return (data?.started_at as string | undefined) ?? null;
  },
  async lastOkFinishedAt(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("sync_runs").select("finished_at").eq("org_id", orgId).eq("status", "ok")
      .order("finished_at", { ascending: false }).limit(1));
    return (data?.[0]?.finished_at as string | undefined) ?? null;
  },
  async latest(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("sync_runs").select("id, status, started_at, finished_at, error").eq("org_id", orgId)
      .order("started_at", { ascending: false }).limit(1));
    return (data?.[0] as SyncRun | undefined) ?? null;
  },
  async startedSince(orgId, since) {
    requireOrg(orgId);
    const { data } = must(await db().from("sync_runs").select("started_at").eq("org_id", orgId)
      .gte("started_at", since.toISOString()).limit(1));
    return !!data?.length;
  },
  async start(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("sync_runs").insert({ org_id: orgId }).select("id").single());
    return data!.id as number;
  },
  async finish(id, r) {
    // cursor_at exists only on Appwrite Postgres (A6); Supabase never resumes a run, so started_at is its cursor.
    const patch = r.status === "error"
      ? { status: "error", finished_at: new Date().toISOString(), error: r.error }
      : { status: r.status, finished_at: new Date().toISOString(), counts: r.counts };
    must(await db().from("sync_runs").update(patch).eq("id", id));
  },
};

// ---------- connections ----------

const connections: ConnectionsRepo = {
  async upsertSignIn(row) {
    must(await db().from("connections").upsert(row, { onConflict: "org_id,user_id" }));
  },
  async find(orgId, userId) {
    requireOrg(orgId);
    const { data } = must(await db().from("connections").select("refresh_token_enc").eq("org_id", orgId).eq("user_id", userId).maybeSingle());
    return data ?? null;
  },
  async insert(row) {
    must(await db().from("connections").insert(row));
  },
  async update(orgId, userId, patch) {
    requireOrg(orgId);
    must(await db().from("connections").update(patch).eq("org_id", orgId).eq("user_id", userId));
  },
  async findActive(orgId, userId) {
    requireOrg(orgId);
    const { data } = must(await db().from("connections").select("refresh_token_enc, source_org_id")
      .eq("org_id", orgId).eq("user_id", userId).eq("revoked", false).maybeSingle());
    return data ?? null;
  },
  async latestActiveUserId(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("connections").select("user_id").eq("org_id", orgId).eq("revoked", false)
      .order("updated_at", { ascending: false }).limit(1));
    return (data?.[0]?.user_id as string | undefined) ?? null;
  },
  async userOrgs(userId, homeOrgId) {
    const { data } = must(await db().from("connections").select("user_orgs")
      .eq("org_id", homeOrgId).eq("user_id", userId).eq("revoked", false).maybeSingle());
    return Array.isArray(data?.user_orgs) ? (data.user_orgs as CrmOrg[]) : null;
  },
  async activeForUser(userId) {
    const { data } = must(await db().from("connections").select("org_id, org_name").eq("user_id", userId).eq("revoked", false));
    return (data ?? []) as { org_id: string; org_name: string | null }[];
  },
  async activeOrgIds() {
    const { data } = must(await db().from("connections").select("org_id").eq("revoked", false));
    return [...new Set((data ?? []).map((r) => r.org_id as string))];
  },
};

// ---------- report_events (insert + read only) ----------

const dateOk = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);

function filteredEvents(f: ActivityFilters, opts: { count?: boolean } = {}) {
  let q = db().from("report_events").select("*", opts.count ? { count: "exact" } : undefined);
  if (f.orgId) q = q.eq("org_id", f.orgId);
  if (f.reportId) q = q.eq("report_id", f.reportId);
  if (f.action) q = q.eq("action", f.action);
  if (f.user) {
    const u = f.user.replace(/[%,()"\\*:]/g, "").trim();
    q = q.or(`user_email.ilike.%${u}%,user_id.eq.${u}`);
  }
  if (dateOk(f.from)) q = q.gte("created_at", `${f.from}T00:00:00Z`);
  if (dateOk(f.to)) q = q.lt("created_at", new Date(Date.parse(`${f.to}T00:00:00Z`) + 86_400_000).toISOString());
  return q.order("created_at", { ascending: false }).order("id", { ascending: false });
}

const events: EventsRepo = {
  async insert(e) {
    must(await db().from("report_events").insert({
      org_id: e.orgId, user_id: e.userId, user_email: e.userEmail, report_id: e.reportId,
      action: e.action, params: e.params ?? {}, row_count: e.rowCount ?? null,
    }));
  },
  async hasSince(orgId, userId, action, since) {
    requireOrg(orgId);
    const { count } = must(await db().from("report_events").select("id", { count: "exact", head: true })
      .eq("org_id", orgId).eq("user_id", userId).eq("action", action).gte("created_at", since.toISOString()));
    return (count ?? 0) > 0;
  },
  async page(f, page, pageSize) {
    const from = (page - 1) * pageSize;
    const { data, count } = must(await filteredEvents(f, { count: true }).range(from, from + pageSize - 1));
    return { rows: (data ?? []) as ActivityRow[], total: count ?? 0 };
  },
  async forExport(f, limit) {
    const { data } = must(await filteredEvents(f).range(0, limit - 1));
    return (data ?? []) as ActivityRow[];
  },
};

// ---------- organizations, users, assignments ----------

const orgs: OrgsRepo = {
  async get(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("organizations").select("org_id, name").eq("org_id", orgId).maybeSingle());
    return (data as { org_id: string; name: string } | null) ?? null;
  },
  async names(orgIds) {
    if (!orgIds.length) return [];
    const { data } = must(await db().from("organizations").select("org_id, name").in("org_id", orgIds));
    return (data ?? []) as { org_id: string; name: string }[];
  },
  async ensureAddedByAdmin(org, addedBy, at) {
    must(await db().from("organizations").upsert(
      { org_id: org.id, name: org.name, first_seen_at: null, last_seen_at: null, added_by: addedBy, added_at: at.toISOString() },
      { onConflict: "org_id", ignoreDuplicates: true },
    ));
  },
  async overview() {
    const { data } = must(await db().from("admin_org_overview").select("*").order("name"));
    return (data ?? []) as OrgOverview[];
  },
  async overviewOne(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("admin_org_overview").select("*").eq("org_id", orgId).maybeSingle());
    return (data as OrgOverview | null) ?? null;
  },
  async searchOverview(term, limit) {
    const { data } = must(await db().from("admin_org_overview").select("*")
      .or(`name.ilike.%${term}%,org_id.eq.${term}`).order("name").limit(limit));
    return (data ?? []) as OrgOverview[];
  },
  async userName(orgId, userId) {
    requireOrg(orgId);
    const { data } = must(await db().from("org_users").select("name").eq("org_id", orgId).eq("user_id", userId).maybeSingle());
    return (data?.name as string | undefined) ?? null;
  },
  async usersOf(orgIds) {
    if (!orgIds.length) return [];
    const { data } = must(await db().from("org_users").select("*").in("org_id", orgIds).order("last_seen_at", { ascending: false }));
    return (data ?? []) as OrgUser[];
  },
  async usersById(userIds) {
    if (!userIds.length) return [];
    const { data } = must(await db().from("org_users").select("user_id, name, email").in("user_id", userIds));
    return (data ?? []) as { user_id: string; name: string | null; email: string | null }[];
  },
  async assignmentsOf(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("report_assignments").select("*").eq("org_id", orgId).order("assigned_at", { ascending: false }));
    return (data ?? []) as Assignment[];
  },
  async allActiveAssignments() {
    const { data } = must(await db().from("report_assignments").select("*").is("revoked_at", null).order("assigned_at", { ascending: false }));
    return (data ?? []) as Assignment[];
  },
  async activeAssignment(orgId, reportId) {
    requireOrg(orgId);
    const { data } = must(await db().from("report_assignments").select("id, config")
      .eq("org_id", orgId).eq("report_id", reportId).is("revoked_at", null).maybeSingle());
    return (data as Pick<Assignment, "id" | "config"> | null) ?? null;
  },
  async insertAssignment(a) {
    const { error } = await db().from("report_assignments").insert(a);
    if (error) {
      if ((error as { code?: string }).code === "23505") throw new AlreadyAssignedError("Already assigned");
      throw error;
    }
  },
  async revokeAssignment(orgId, reportId, by, at) {
    requireOrg(orgId);
    const { data } = must(await db().from("report_assignments")
      .update({ revoked_at: at.toISOString(), revoked_by: by })
      .eq("org_id", orgId).eq("report_id", reportId).is("revoked_at", null)
      .select("config"));
    return data?.length ? (data[0].config as Record<string, unknown>) : null;
  },
  async updateAssignmentConfig(id, config) {
    must(await db().from("report_assignments").update({ config }).eq("id", id).is("revoked_at", null));
  },
  async setEveryCompany() {
    throw new Error("Giving a built-in report to every company needs STORE=postgres (every_company_reports is Appwrite only)");
  },
};

// ---------- sync jobs (locks, resume cursors): Appwrite Functions only ----------

const noJobs = (): never => {
  throw new Error("Sync jobs (locks, resume cursors) need STORE=postgres (sync_locks/sync_state exist only on Appwrite PostgreSQL)");
};
const syncJobs: SyncJobsRepo = {
  tryLock: async () => noJobs(),
  unlock: async () => noJobs(),
  getState: async () => noJobs(),
  setState: async () => noJobs(),
  deleteState: async () => noJobs(),
  closeStaleRuns: async () => noJobs(),
};

// ---------- report_templates: not on Supabase ----------

const notOnSupabase = async (): Promise<never> => {
  throw new Error("The Report Builder needs STORE=postgres (report_templates exists only on Appwrite PostgreSQL)");
};
const templates: TemplatesRepo = {
  listVisible: notOnSupabase, getVisible: notOnSupabase, create: notOnSupabase, update: notOnSupabase,
  softDelete: notOnSupabase, recordRun: notOnSupabase, allForOrg: notOnSupabase, restore: notOnSupabase,
};

/** MeasureSquare reports are Report Builder reports: none on Supabase (lists are empty, changes refused). */
const msReports: MsReportsRepo = { list: async () => [], get: async () => null, create: notOnSupabase, update: notOnSupabase, softDelete: notOnSupabase };

// ---------- the store ----------

export const supabaseStore: Store = {
  kind: "supabase",
  cache,
  syncRuns,
  syncJobs,
  connections,
  events,
  orgs,
  templates,
  msReports,
  prefs: { get: async () => ({}), set: async () => {} }, // Supabase is read-only since the cutover
  templateOverview: async () => [],

  // AccessStore (access-control logic in src/lib/access)
  async activeAssignments(orgId) {
    requireOrg(orgId);
    const { data } = must(await db().from("report_assignments").select("id, org_id, report_id, config")
      .eq("org_id", orgId).is("revoked_at", null));
    return (data ?? []).map((r) => ({ id: r.id as number, orgId: r.org_id as string, reportId: r.report_id as string, config: (r.config ?? {}) as Record<string, unknown> }));
  },
  // every_company_reports exists only on Appwrite PostgreSQL (0013); Supabase is read-only since the cutover.
  async everyCompanyReports() {
    return [];
  },
  async isListedSuperAdmin(userId) {
    const { data } = must(await db().from("super_admins").select("user_id").eq("user_id", userId).maybeSingle());
    return !!data;
  },
  async upsertOrganization(orgId, name, now) {
    requireOrg(orgId);
    const ts = now.toISOString();
    if (name) {
      must(await db().from("organizations").upsert({ org_id: orgId, name, last_seen_at: ts }, { onConflict: "org_id" }));
    } else {
      must(await db().from("organizations").upsert({ org_id: orgId, name: orgId, first_seen_at: ts, last_seen_at: ts }, { onConflict: "org_id", ignoreDuplicates: true }));
      must(await db().from("organizations").update({ last_seen_at: ts }).eq("org_id", orgId));
    }
    // Orgs added from the admin console before anyone signed in have no first sign-in yet: this is it.
    must(await db().from("organizations").update({ first_seen_at: ts }).eq("org_id", orgId).is("first_seen_at", null));
  },
  async upsertOrgUser(u, now) {
    must(await db().from("org_users").upsert(
      { org_id: u.orgId, user_id: u.userId, email: u.email, name: u.name, last_seen_at: now.toISOString() },
      { onConflict: "org_id,user_id" },
    ));
  },
  insertEvent: (e) => events.insert(e),
  hasEventSince: (orgId, userId, action, since) => events.hasSince(orgId, userId, action, since),
};
