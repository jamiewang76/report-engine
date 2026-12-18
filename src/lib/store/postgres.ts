import pg from "pg";
import type { CrmOrg } from "@/lib/crm/orgs";
import {
  AlreadyAssignedError,
  type ActivityFilters, type ActivityRow, type Assignment, type CacheRepo, type CacheTable, type ConnectionsRepo,
  type EventsRepo, type OrgOverview, type OrgsRepo, type OrgUser, type Store, type SyncJobsRepo, type SyncRun, type SyncRunsRepo,
  type TemplateRow, type TemplatesRepo, type MsReportRow, type MsReportsRepo, type TemplateOverview, type CacheCondition,
} from "./types";

/**
 * Appwrite managed PostgreSQL implementation of the Store (A4, docs/appwrite-migration.md §2.0b). Server only.
 *
 * - Connects as `re_app` (DATABASE_URL, through the pooler in transaction mode): not the table owner, no RLS bypass,
 *   no DDL. Every operation runs in its own transaction that first sets `app.org_id` (transaction-local), so the
 *   RLS policies on the CRM cache tables only expose the current org's rows: the database is the second wall behind
 *   the `where org_id = $1` every query here still has.
 * - Results are shaped like the Supabase (PostgREST) store's: numeric/bigint → number, timestamptz → ISO string
 *   ("2026-01-02T03:04:05.123456+00:00"), date → "YYYY-MM-DD", jsonb → parsed JSON.
 * - Only this file talks to Postgres at runtime (store.test.ts).
 */

export type Query = <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<R[]>;
/** Runs fn in one transaction with app.org_id set to orgId ('' = no org: the cache tables show nothing). */
export type Executor = <T>(orgId: string | null, fn: (q: Query) => Promise<T>) => Promise<T>;

// ---------- result types (match the Supabase store) ----------

/** "2026-01-02 03:04:05.123+00" → "2026-01-02T03:04:05.123+00:00" (the session time zone is UTC). */
export const isoTimestamp = (v: string) => v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00");

const PARSERS: Record<number, (v: string) => unknown> = {
  20: Number,         // int8: ids and counts (all far below 2^53)
  1700: Number,       // numeric: money and rates, as PostgREST returns them
  1082: (v) => v,     // date: keep "YYYY-MM-DD" (pg's default makes a local-time Date)
  1114: (v) => v.replace(" ", "T"), // timestamp without time zone (unused today)
  1184: isoTimestamp, // timestamptz
};
const types = {
  getTypeParser: ((oid: number, format?: string) =>
    PARSERS[oid] ?? pg.types.getTypeParser(oid, format as "text")) as typeof pg.types.getTypeParser,
};

/** pg client config from a postgres:// URL: TLS verified (sslmode in the URL is dropped so it can't weaken that). */
export function pgConfig(url: string | undefined): pg.PoolConfig {
  if (!url) throw new Error("DATABASE_URL is not set");
  const u = new URL(url);
  u.searchParams.delete("sslmode");
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  return { connectionString: u.toString(), ssl: local ? undefined : { rejectUnauthorized: true }, types };
}

/** Transaction-per-call executor over a pool (production). */
export function poolExecutor(pool: pg.Pool): Executor {
  return async (orgId, fn) => {
    const client = await pool.connect();
    let broken: unknown;
    try {
      // One round trip: begin + transaction-local org and time zone (escapeLiteral: org ids come from the session).
      await client.query(`begin; select set_config('app.org_id', ${client.escapeLiteral(orgId ?? "")}, true), set_config('TimeZone', 'UTC', true)`);
      const q: Query = async (sql, params) => (await client.query(sql, params)).rows;
      const out = await fn(q);
      await client.query("commit");
      return out;
    } catch (e) {
      try { await client.query("rollback"); } catch (re) { broken = re; }
      throw e;
    } finally {
      client.release(broken instanceof Error ? broken : undefined);
    }
  };
}

// ---------- helpers ----------

const requireOrg = (orgId: string) => {
  if (!orgId) throw new Error("orgId required");
  return orgId;
};
const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (s: string) => {
  if (!IDENT.test(s)) throw new Error(`Bad column name ${JSON.stringify(s)}`);
  return s;
};
/** "id, name ,status" → ["id","name","status"], each a plain column name. */
const columnList = (cols: string) => cols.split(",").map((c) => ident(c.trim()));
const CACHE_TABLES: readonly CacheTable[] = ["deals", "invoices", "purchase_orders", "work_orders", "bids", "quotes", "change_orders", "job_custom_fields"];
const cacheTable = (t: CacheTable) => {
  if (!CACHE_TABLES.includes(t)) throw new Error(`Unknown cache table ${JSON.stringify(t)}`);
  return t;
};
/** Objects and arrays go to jsonb columns as JSON text (pg would turn arrays into Postgres arrays). */
const param = (v: unknown) => (v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v);

/**
 * insert … on conflict (keys) do update set <the other given columns> (or do nothing).
 * Columns are the union of the rows' keys; a key missing from a row is inserted as null (like supabase-js upsert).
 */
async function upsertRows(q: Query, table: string, rows: Record<string, unknown>[], keys: string[], opts: { ignoreDuplicates?: boolean } = {}) {
  if (!rows.length) return;
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].map(ident);
  const params: unknown[] = [];
  const values = rows.map((r) => `(${cols.map((c) => { params.push(param(r[c] ?? null)); return `$${params.length}`; }).join(", ")})`);
  const updates = cols.filter((c) => !keys.includes(c)).map((c) => `${c} = excluded.${c}`);
  const conflict = opts.ignoreDuplicates || !updates.length ? "do nothing" : `do update set ${updates.join(", ")}`;
  await q(`insert into ${ident(table)} (${cols.join(", ")}) values ${values.join(", ")} on conflict (${keys.map(ident).join(", ")}) ${conflict}`, params);
}

// ---------- the store ----------

export type PostgresStoreOptions = { pageSize?: number; upsertChunk?: number };

export function createPostgresStore(tx: Executor, opts: PostgresStoreOptions = {}): Store {
  const pageSize = opts.pageSize ?? 5000;
  const upsertChunk = opts.upsertChunk ?? 500;

  function cache(orgId: string): CacheRepo {
    requireOrg(orgId);
    /** Keyset-paged by `orderBy` (a unique text column), each page its own short transaction; conditions from $4 on. */
    async function selectWhere<T>(table: CacheTable, columns: string, where: CacheCondition[], orderBy = "id"): Promise<T[]> {
        const t = cacheTable(table);
        const extra: unknown[] = [];
        const conds = where.map((c) => {
          const col = ident(c.column);
          const n = () => `$${extra.length + 3}`; // $1 org, $2 limit, $3 cursor, then these (called after push)
          if (c.kind === "dateFrom" || c.kind === "dateTo") {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(c.value)) throw new Error("Bad date condition");
            extra.push(c.value);
            return `left(${col}::text, 10) ${c.kind === "dateFrom" ? ">=" : "<="} ${n()}`; // session time zone is UTC
          }
          if (c.kind === "textIn") {
            extra.push(c.values.map((v) => String(v).trim().toLocaleLowerCase("en")));
            return `lower(btrim(${col})) = any(${n()}::text[])`;
          }
          extra.push(c.value);
          return `${col} = ${n()}`;
        });
        const whereSql = conds.length ? ` and ${conds.join(" and ")}` : "";
        const cols = columnList(columns);
        const key = ident(orderBy);
        const select = cols.includes(key) ? cols : [...cols, key];
        const out: T[] = [];
        let after: unknown = null;
        for (;;) {
          const rows: Record<string, unknown>[] = await tx(orgId, (q) => q(
            `select ${select.join(", ")} from ${t} where org_id = $1${whereSql} and ($3::text is null or ${key}::text > $3::text) order by ${key} limit $2`,
            [orgId, pageSize, after === null ? null : String(after), ...extra]));
          if (!rows.length) return out;
          after = rows[rows.length - 1][key];
          for (const r of rows) {
            if (select !== cols) delete r[key];
            out.push(r as T);
          }
          if (rows.length < pageSize) return out;
        }
    }
    return {
      orgId,
      selectAll: <T,>(table: CacheTable, columns: string, orderBy = "id") => selectWhere<T>(table, columns, [], orderBy),
      selectWhere,
      async upsert(table, rows) {
        const t = cacheTable(table);
        for (let i = 0; i < rows.length; i += upsertChunk) {
          const chunk = rows.slice(i, i + upsertChunk).map((r) => ({ ...r, org_id: orgId }));
          await tx(orgId, (q) => upsertRows(q, t, chunk, ["org_id", "id"]));
        }
      },
      async deleteIds(table, ids) {
        const t = cacheTable(table);
        for (let i = 0; i < ids.length; i += 1000) {
          await tx(orgId, (q) => q(`delete from ${t} where org_id = $1 and id = any($2::text[])`, [orgId, ids.slice(i, i + 1000)]));
        }
      },
    };
  }

  const one = async <R>(orgId: string | null, sql: string, params: unknown[]) => (await tx(orgId, (q) => q<R>(sql, params)))[0] ?? null;
  const all = <R>(orgId: string | null, sql: string, params: unknown[] = []) => tx(orgId, (q) => q<R>(sql, params));

  const syncRuns: SyncRunsRepo = {
    async lastOkStartedAt(orgId) {
      requireOrg(orgId);
      // cursor_at (A6): a resumed run reuses a deal fetch from before its own start.
      const r = await one<{ since: string }>(orgId, "select coalesce(cursor_at, started_at) as since from sync_runs where org_id = $1 and status = 'ok' order by started_at desc limit 1", [orgId]);
      return r?.since ?? null;
    },
    async lastOkFinishedAt(orgId) {
      requireOrg(orgId);
      // Same ordering as the Supabase store (Postgres puts nulls first on desc).
      const r = await one<{ finished_at: string | null }>(orgId, "select finished_at from sync_runs where org_id = $1 and status = 'ok' order by finished_at desc limit 1", [orgId]);
      return r?.finished_at ?? null;
    },
    async latest(orgId) {
      requireOrg(orgId);
      return one<SyncRun>(orgId, "select id, status, started_at, finished_at, error from sync_runs where org_id = $1 order by started_at desc limit 1", [orgId]);
    },
    async startedSince(orgId, since) {
      requireOrg(orgId);
      return !!(await one(orgId, "select 1 from sync_runs where org_id = $1 and started_at >= $2 limit 1", [orgId, since.toISOString()]));
    },
    async start(orgId) {
      requireOrg(orgId);
      const r = await one<{ id: number }>(orgId, "insert into sync_runs (org_id) values ($1) returning id", [orgId]);
      return r!.id;
    },
    async finish(id, r) {
      if (r.status === "error") await all(null, "update sync_runs set status = 'error', finished_at = now(), error = $2 where id = $1", [id, r.error]);
      else await all(null, "update sync_runs set status = $2, finished_at = now(), counts = $3, cursor_at = $4 where id = $1", [id, r.status, param(r.counts), r.cursorAt ?? null]);
    },
  };

  const syncJobs: SyncJobsRepo = {
    async tryLock(orgId, holder, ttlMs) {
      requireOrg(orgId);
      // One statement: insert, take over an expired lock, or extend our own. No row back = someone else holds it.
      const r = await all(null,
        `insert into sync_locks (org_id, holder, locked_at, expires_at) values ($1, $2, now(), now() + $3 * interval '1 millisecond')
         on conflict (org_id) do update set holder = excluded.holder, locked_at = excluded.locked_at, expires_at = excluded.expires_at
         where sync_locks.expires_at < now() or sync_locks.holder = excluded.holder
         returning org_id`, [orgId, holder, Math.round(ttlMs)]);
      return r.length === 1;
    },
    async unlock(orgId, holder) {
      await all(null, "delete from sync_locks where org_id = $1 and holder = $2", [requireOrg(orgId), holder]);
    },
    async getState<T>(key: string) {
      const r = await one<{ value: T }>(null, "select value from sync_state where key = $1", [key]);
      return r?.value ?? null;
    },
    async setState(key, value) {
      await all(null, "insert into sync_state (key, value, updated_at) values ($1, $2, now()) on conflict (key) do update set value = excluded.value, updated_at = now()", [key, param(value)]);
    },
    async deleteState(key) {
      await all(null, "delete from sync_state where key = $1", [key]);
    },
    async closeStaleRuns(before) {
      const r = await all(null, "update sync_runs set status = 'error', finished_at = now(), error = 'timed out' where status = 'running' and started_at < $1 returning id", [before.toISOString()]);
      return r.length;
    },
  };

  const connections: ConnectionsRepo = {
    async upsertSignIn(row) {
      await tx(row.org_id, (q) => upsertRows(q, "connections", [row as Record<string, unknown>], ["org_id", "user_id"]));
    },
    async find(orgId, userId) {
      requireOrg(orgId);
      return one(orgId, "select refresh_token_enc from connections where org_id = $1 and user_id = $2", [orgId, userId]);
    },
    async insert(row) {
      const cols = Object.keys(row).map(ident);
      await all(row.org_id, `insert into connections (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
        cols.map((c) => param((row as Record<string, unknown>)[c])));
    },
    async update(orgId, userId, patch) {
      requireOrg(orgId);
      const cols = Object.keys(patch).map(ident);
      if (!cols.length) return;
      await all(orgId, `update connections set ${cols.map((c, i) => `${c} = $${i + 3}`).join(", ")} where org_id = $1 and user_id = $2`,
        [orgId, userId, ...cols.map((c) => param((patch as Record<string, unknown>)[c]))]);
    },
    async findActive(orgId, userId) {
      requireOrg(orgId);
      return one(orgId, "select refresh_token_enc, source_org_id from connections where org_id = $1 and user_id = $2 and not revoked", [orgId, userId]);
    },
    async latestActiveUserId(orgId) {
      requireOrg(orgId);
      const r = await one<{ user_id: string }>(orgId, "select user_id from connections where org_id = $1 and not revoked order by updated_at desc limit 1", [orgId]);
      return r?.user_id ?? null;
    },
    async userOrgs(userId, homeOrgId) {
      const r = await one<{ user_orgs: unknown }>(homeOrgId, "select user_orgs from connections where org_id = $1 and user_id = $2 and not revoked", [homeOrgId, userId]);
      return Array.isArray(r?.user_orgs) ? (r.user_orgs as CrmOrg[]) : null;
    },
    activeForUser(userId) {
      return all<{ org_id: string; org_name: string | null }>(null, "select org_id, org_name from connections where user_id = $1 and not revoked", [userId]);
    },
    async activeOrgIds() {
      const rows = await all<{ org_id: string }>(null, "select distinct org_id from connections where not revoked");
      return rows.map((r) => r.org_id);
    },
  };

  const dateOk = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
  /** where-clause for the activity filters; same semantics as the Supabase store. */
  function eventsWhere(f: ActivityFilters) {
    const conds: string[] = [];
    const params: unknown[] = [];
    const add = (sql: (n: string) => string, v: unknown) => { params.push(v); conds.push(sql(`$${params.length}`)); };
    if (f.orgId) add((n) => `org_id = ${n}`, f.orgId);
    if (f.reportId) add((n) => `report_id = ${n}`, f.reportId);
    if (f.action) add((n) => `action = ${n}`, f.action);
    if (f.user) {
      const u = f.user.replace(/[%,()"\\*:]/g, "").trim();
      add((n) => `(user_email ilike '%' || ${n} || '%' or user_id = ${n})`, u);
    }
    if (dateOk(f.from)) add((n) => `created_at >= ${n}`, `${f.from}T00:00:00Z`);
    if (dateOk(f.to)) add((n) => `created_at < ${n}`, new Date(Date.parse(`${f.to}T00:00:00Z`) + 86_400_000).toISOString());
    return { where: conds.length ? `where ${conds.join(" and ")}` : "", params };
  }

  const events: EventsRepo = {
    async insert(e) {
      await all(e.orgId, "insert into report_events (org_id, user_id, user_email, report_id, action, params, row_count) values ($1, $2, $3, $4, $5, $6, $7)",
        [e.orgId, e.userId, e.userEmail, e.reportId, e.action, param(e.params ?? {}), e.rowCount ?? null]);
    },
    async hasSince(orgId, userId, action, since) {
      requireOrg(orgId);
      return !!(await one(orgId, "select 1 from report_events where org_id = $1 and user_id = $2 and action = $3 and created_at >= $4 limit 1",
        [orgId, userId, action, since.toISOString()]));
    },
    async page(f, page, pageSize) {
      const { where, params } = eventsWhere(f);
      const n = params.length;
      return tx(null, async (q) => {
        const rows = await q<ActivityRow>(`select * from report_events ${where} order by created_at desc, id desc limit $${n + 1} offset $${n + 2}`,
          [...params, pageSize, (page - 1) * pageSize]);
        const [{ total }] = await q<{ total: number }>(`select count(*) as total from report_events ${where}`, params);
        return { rows, total };
      });
    },
    forExport(f, limit) {
      const { where, params } = eventsWhere(f);
      return all<ActivityRow>(null, `select * from report_events ${where} order by created_at desc, id desc limit $${params.length + 1}`, [...params, limit]);
    },
  };

  const orgs: OrgsRepo = {
    async get(orgId) {
      requireOrg(orgId);
      return one(orgId, "select org_id, name from organizations where org_id = $1", [orgId]);
    },
    names(orgIds) {
      if (!orgIds.length) return Promise.resolve([]);
      return all(null, "select org_id, name from organizations where org_id = any($1::text[])", [orgIds]);
    },
    async ensureAddedByAdmin(org, addedBy, at) {
      await all(org.id, "insert into organizations (org_id, name, first_seen_at, last_seen_at, added_by, added_at) values ($1, $2, null, null, $3, $4) on conflict (org_id) do nothing",
        [org.id, org.name, addedBy, at.toISOString()]);
    },
    overview() {
      return all<OrgOverview>(null, "select * from admin_org_overview order by name");
    },
    async overviewOne(orgId) {
      requireOrg(orgId);
      return one<OrgOverview>(orgId, "select * from admin_org_overview where org_id = $1", [orgId]);
    },
    searchOverview(term, limit) {
      return all<OrgOverview>(null, "select * from admin_org_overview where name ilike '%' || $1 || '%' or org_id = $1 order by name limit $2", [term, limit]);
    },
    async userName(orgId, userId) {
      requireOrg(orgId);
      const r = await one<{ name: string | null }>(orgId, "select name from org_users where org_id = $1 and user_id = $2", [orgId, userId]);
      return r?.name ?? null;
    },
    usersOf(orgIds) {
      if (!orgIds.length) return Promise.resolve([]);
      return all<OrgUser>(null, "select * from org_users where org_id = any($1::text[]) order by last_seen_at desc", [orgIds]);
    },
    usersById(userIds) {
      if (!userIds.length) return Promise.resolve([]);
      return all(null, "select user_id, name, email from org_users where user_id = any($1::text[])", [userIds]);
    },
    assignmentsOf(orgId) {
      requireOrg(orgId);
      return all<Assignment>(orgId, "select * from report_assignments where org_id = $1 order by assigned_at desc", [orgId]);
    },
    allActiveAssignments() {
      return all<Assignment>(null, "select * from report_assignments where revoked_at is null order by assigned_at desc");
    },
    async activeAssignment(orgId, reportId) {
      requireOrg(orgId);
      return one(orgId, "select id, config from report_assignments where org_id = $1 and report_id = $2 and revoked_at is null", [orgId, reportId]);
    },
    async insertAssignment(a) {
      try {
        await all(a.org_id, "insert into report_assignments (org_id, report_id, config, assigned_by) values ($1, $2, $3, $4)",
          [a.org_id, a.report_id, param(a.config), a.assigned_by]);
      } catch (e) {
        if ((e as { code?: string }).code === "23505") throw new AlreadyAssignedError("Already assigned");
        throw e;
      }
    },
    async revokeAssignment(orgId, reportId, by, at) {
      requireOrg(orgId);
      const r = await one<{ config: Record<string, unknown> }>(orgId,
        "update report_assignments set revoked_at = $3, revoked_by = $4 where org_id = $1 and report_id = $2 and revoked_at is null returning config",
        [orgId, reportId, at.toISOString(), by]);
      return r?.config ?? null;
    },
    async updateAssignmentConfig(id, config) {
      await all(null, "update report_assignments set config = $2 where id = $1 and revoked_at is null", [id, param(config)]);
    },
    async setEveryCompany(reportId, on, by) {
      const rows = on
        ? await all(null, "insert into every_company_reports (report_id, set_by) values ($1, $2) on conflict (report_id) do nothing returning report_id", [reportId, by])
        : await all(null, "delete from every_company_reports where report_id = $1 returning report_id", [reportId]);
      return rows.length > 0;
    },
  };

  // ---------- report_templates (Report Builder) ----------
  // Same visibility rules as src/lib/builder/access.ts: shared ('org') or own; creator-only edit/delete; soft delete.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const VISIBLE = "deleted_at is null and (visibility = 'org' or created_by = $2)";
  const templates: TemplatesRepo = {
    listVisible(orgId, userId) {
      requireOrg(orgId);
      return all<TemplateRow>(orgId, `select * from report_templates where org_id = $1 and ${VISIBLE} order by updated_at desc`, [orgId, userId]);
    },
    async getVisible(orgId, userId, id) {
      requireOrg(orgId);
      if (!UUID.test(id)) return null;
      return one<TemplateRow>(orgId, `select * from report_templates where org_id = $1 and ${VISIBLE} and id = $3`, [orgId, userId, id]);
    },
    async create(orgId, t) {
      requireOrg(orgId);
      const r = await one<TemplateRow>(orgId,
        "insert into report_templates (org_id, created_by, created_by_name, name, description, visibility, definition, schema_version) values ($1, $2, $3, $4, $5, $6, $7, $8) returning *",
        [orgId, t.created_by, t.created_by_name, t.name, t.description, t.visibility, param(t.definition), t.schema_version]);
      return r!;
    },
    async update(orgId, userId, id, patch) {
      requireOrg(orgId);
      if (!UUID.test(id)) return null;
      const cols = (["name", "description", "visibility", "definition", "schema_version"] as const).filter((c) => patch[c] !== undefined);
      return one<TemplateRow>(orgId,
        `update report_templates set ${[...cols.map((c, i) => `${c} = $${i + 4}`), "updated_at = now()"].join(", ")}
         where org_id = $1 and created_by = $2 and id = $3 and deleted_at is null returning *`,
        [orgId, userId, id, ...cols.map((c) => param(patch[c]))]);
    },
    async softDelete(orgId, userId, id) {
      requireOrg(orgId);
      if (!UUID.test(id)) return false;
      return !!(await one(orgId, "update report_templates set deleted_at = now(), deleted_by = $2 where org_id = $1 and created_by = $2 and id = $3 and deleted_at is null returning id",
        [orgId, userId, id]));
    },
    async recordRun(orgId, id) {
      requireOrg(orgId);
      if (!UUID.test(id)) return;
      await all(orgId, "update report_templates set last_run_at = now(), run_count = run_count + 1 where org_id = $1 and id = $2", [orgId, id]);
    },
    allForOrg(orgId) {
      requireOrg(orgId);
      return all<TemplateRow>(orgId, "select * from report_templates where org_id = $1 order by updated_at desc", [orgId]);
    },
    async restore(orgId, id) {
      requireOrg(orgId);
      if (!UUID.test(id)) return false;
      return !!(await one(orgId, "update report_templates set deleted_at = null, deleted_by = null where org_id = $1 and id = $2 and deleted_at is not null returning id", [orgId, id]));
    },
  };

  // ---------- ms_reports (B6: MeasureSquare reports) ----------
  const msReports: MsReportsRepo = {
    list() {
      return all<MsReportRow>(null, "select * from ms_reports where deleted_at is null order by updated_at desc");
    },
    async get(id) {
      if (!UUID.test(id)) return null;
      return one<MsReportRow>(null, "select * from ms_reports where id = $1 and deleted_at is null", [id]);
    },
    async create(r) {
      return (await one<MsReportRow>(null,
        `insert into ms_reports (name, description, definition, schema_version, audience, status, created_by, created_by_name, updated_by, updated_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $7, $8) returning *`,
        [r.name, r.description, param(r.definition), r.schema_version, r.audience, r.status, r.created_by, r.created_by_name]))!;
    },
    async update(id, patch, by) {
      if (!UUID.test(id)) return null;
      const cols = (["name", "description", "definition", "schema_version", "audience", "status"] as const).filter((c) => patch[c] !== undefined);
      return one<MsReportRow>(null,
        `update ms_reports set ${[...cols.map((c, i) => `${c} = $${i + 4}`), "updated_by = $2", "updated_by_name = $3", "updated_at = now()"].join(", ")}
         where id = $1 and deleted_at is null returning *`,
        [id, by.userId, by.name, ...cols.map((c) => param(patch[c]))]);
    },
    async softDelete(id, by) {
      if (!UUID.test(id)) return false;
      return !!(await one(null, "update ms_reports set deleted_at = now(), deleted_by = $2 where id = $1 and deleted_at is null returning id", [id, by]));
    },
  };

  return {
    kind: "postgres",
    cache,
    syncRuns,
    syncJobs,
    connections,
    events,
    orgs,
    templates,
    msReports,
    prefs: {
      async get(orgId, userId, keys) {
        requireOrg(orgId);
        if (!keys.length) return {};
        const rows = await all<{ key: string; value: unknown }>(orgId, "select key, value from user_prefs where org_id = $1 and user_id = $2 and key = any($3)", [orgId, userId, keys]);
        return Object.fromEntries(rows.map((r) => [r.key, r.value]));
      },
      async set(orgId, userId, key, value) {
        requireOrg(orgId);
        if (!/^[a-z][a-z0-9_.]{0,39}$/.test(key)) throw new Error("Bad preference key");
        await all(orgId, `insert into user_prefs (org_id, user_id, key, value) values ($1, $2, $3, $4)
          on conflict (org_id, user_id, key) do update set value = excluded.value, updated_at = now()`, [orgId, userId, key, JSON.stringify(value)]);
      },
    },
    templateOverview: () => all<TemplateOverview>(null, "select org_id, live::int, private::int, deleted::int, runs::int, last_changed_at, last_run_at from admin_template_overview"),

    async activeAssignments(orgId) {
      requireOrg(orgId);
      const rows = await all<{ id: number; org_id: string; report_id: string; config: Record<string, unknown> | null }>(orgId,
        "select id, org_id, report_id, config from report_assignments where org_id = $1 and revoked_at is null", [orgId]);
      return rows.map((r) => ({ id: r.id, orgId: r.org_id, reportId: r.report_id, config: r.config ?? {} }));
    },
    async everyCompanyReports() {
      return (await all<{ report_id: string }>(null, "select report_id from every_company_reports")).map((r) => r.report_id);
    },
    async isListedSuperAdmin(userId) {
      return !!(await one(null, "select 1 from super_admins where user_id = $1", [userId]));
    },
    async upsertOrganization(orgId, name, now) {
      requireOrg(orgId);
      const ts = now.toISOString();
      await tx(orgId, async (q) => {
        if (name) {
          await q("insert into organizations (org_id, name, last_seen_at) values ($1, $2, $3) on conflict (org_id) do update set name = excluded.name, last_seen_at = excluded.last_seen_at", [orgId, name, ts]);
        } else {
          await q("insert into organizations (org_id, name, first_seen_at, last_seen_at) values ($1, $1, $2, $2) on conflict (org_id) do update set last_seen_at = excluded.last_seen_at", [orgId, ts]);
        }
        // Orgs added from the admin console before anyone signed in have no first sign-in yet: this is it.
        await q("update organizations set first_seen_at = $2 where org_id = $1 and first_seen_at is null", [orgId, ts]);
      });
    },
    async upsertOrgUser(u, now) {
      await tx(u.orgId, (q) => upsertRows(q, "org_users",
        [{ org_id: u.orgId, user_id: u.userId, email: u.email, name: u.name, last_seen_at: now.toISOString() }], ["org_id", "user_id"]));
    },
    insertEvent: (e) => events.insert(e),
    hasEventSince: (orgId, userId, action, since) => events.hasSince(orgId, userId, action, since),
  };
}

// ---------- production instance (lazy: nothing connects until first use) ----------

let exec: Executor | undefined;
let pool: pg.Pool | undefined;
const getExec = () => {
  if (!exec) {
    // Connections are kept 5 minutes when idle (was 10 s: a click after a short pause paid for a new TLS connection).
    pool = new pg.Pool({ ...pgConfig(process.env.DATABASE_URL), max: 10, idleTimeoutMillis: 300_000 });
    // An idle connection closed by the server/pooler must not crash the process; the pool drops it and reconnects.
    pool.on("error", (e) => console.warn("[db] idle connection error:", e.message));
    exec = poolExecutor(pool);
  }
  return exec;
};
const instance = createPostgresStore((orgId, fn) => getExec()(orgId, fn));

/**
 * Super Admin diagnostics (GET /api/admin/perf): what a database call costs from this server, in ms. Reads nothing
 * but `select 1`. newConnection = TCP + TLS + login; roundTrip = one query on an open connection; transaction = one
 * store call (begin + query + commit) on the warm pool.
 */
export async function dbProbe() {
  const ms = (t: number) => Math.round(performance.now() - t);
  let t = performance.now();
  const c = new pg.Client(pgConfig(process.env.DATABASE_URL));
  await c.connect();
  const newConnection = ms(t);
  const roundTrip: number[] = [];
  for (let i = 0; i < 3; i++) { t = performance.now(); await c.query("select 1"); roundTrip.push(ms(t)); }
  await c.end();
  const transaction: number[] = [];
  for (let i = 0; i < 3; i++) { t = performance.now(); await getExec()(null, (q) => q("select 1")); transaction.push(ms(t)); }
  t = performance.now();
  await Promise.all(Array.from({ length: 5 }, () => getExec()(null, (q) => q("select 1"))));
  return { newConnection, roundTrip, transaction, fiveInParallel: ms(t), poolSize: pool?.totalCount ?? 0, poolIdle: pool?.idleCount ?? 0 };
}

export function postgresStore(): Store {
  return instance;
}
