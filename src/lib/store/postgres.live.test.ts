import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresStore, pgConfig, poolExecutor, type Executor, type Query } from "./postgres";
import { AlreadyAssignedError, type Store } from "./types";

/**
 * A4 contract suite against the real Appwrite PostgreSQL database, as the app role (re_app, DATABASE_URL).
 * Run with `npm run test:store` (loads .env.local); skipped when DATABASE_URL isn't set (plain `npm test`).
 *
 * Everything runs inside ONE transaction that is rolled back at the end, and each store call is a savepoint inside
 * it, so nothing is ever written: report_events rows can't be deleted, so they must never be committed by a test.
 * Only synthetic org ids are used; assertions only look at those orgs' rows (no real data in test output).
 */

const URL = process.env.DATABASE_URL;
const A = "__re_test_org_a__";
const B = "__re_test_org_b__";
const T = "2026-01-15T10:00:00.000Z";

describe.skipIf(!URL)("postgres store (live, rolled back)", () => {
  let client: pg.Client;
  let s: Store;
  let raw: Executor;
  let n = 0;

  beforeAll(async () => {
    client = new pg.Client(pgConfig(URL));
    await client.connect();
    await client.query("begin");
    raw = async (orgId, fn) => {
      const sp = `sp${++n}`;
      await client.query(`savepoint ${sp}`);
      try {
        await client.query("select set_config('app.org_id', $1, true), set_config('TimeZone', 'UTC', true)", [orgId ?? ""]);
        const q: Query = async (sql, params) => (await client.query(sql, params)).rows;
        const out = await fn(q);
        await client.query(`release savepoint ${sp}`);
        return out;
      } catch (e) {
        await client.query(`rollback to savepoint ${sp}`);
        throw e;
      }
    };
    s = createPostgresStore(raw, { pageSize: 3, upsertChunk: 2 });
    const [who] = (await client.query("select current_user as u, (select rolbypassrls from pg_roles where rolname = current_user) as b")).rows;
    expect(who).toEqual({ u: "re_app", b: false });
  }, 120_000); // first connect can wake the database from scale-to-zero

  afterAll(async () => {
    if (!client) return;
    await client.query("rollback");
    await client.end();
  }, 30_000);

  // ---------- CRM cache ----------

  it("cache: upsert, paged selectAll, update, delete; org A never sees org B", async () => {
    const deals = (org: string, k: number) => Array.from({ length: k }, (_, i) => ({
      id: `d${String(i).padStart(2, "0")}`, name: `${org} deal ${i}`, contract_total: 1000.5 + i, won_date: T, is_closed: i % 2 === 0, raw: { i, tags: ["x"] },
    }));
    await s.cache(A).upsert("deals", deals(A, 7));       // 4 chunks of 2
    await s.cache(B).upsert("deals", deals(B, 2).map((d) => ({ ...d, org_id: A }))); // org_id is forced to B

    const a = await s.cache(A).selectAll<Record<string, unknown>>("deals", "id, name, contract_total, won_date, is_closed, raw"); // 3 pages of 3
    expect(a.map((r) => r.id)).toEqual(["d00", "d01", "d02", "d03", "d04", "d05", "d06"]);
    expect(a.every((r) => String(r.name).startsWith(A))).toBe(true);
    expect(a[1]).toEqual({ id: "d01", name: `${A} deal 1`, contract_total: 1001.5, won_date: "2026-01-15T10:00:00+00:00", is_closed: false, raw: { i: 1, tags: ["x"] } });

    const b = await s.cache(B).selectAll<{ id: string; name: string }>("deals", "name"); // orderBy column not selected: stripped
    expect(b).toEqual([{ name: `${B} deal 0` }, { name: `${B} deal 1` }]);

    await s.cache(A).upsert("deals", [{ id: "d01", name: "renamed", contract_total: null, raw: {} }]);
    await s.cache(B).deleteIds("deals", ["d00", "d02"]); // B can't delete A's d02
    const after = await s.cache(A).selectAll<{ id: string; name: string; contract_total: number | null }>("deals", "id, name, contract_total");
    expect(after.find((r) => r.id === "d01")).toEqual({ id: "d01", name: "renamed", contract_total: null });
    expect(after.map((r) => r.id)).toContain("d02");
    expect((await s.cache(B).selectAll<{ id: string }>("deals", "id")).map((r) => r.id)).toEqual(["d01"]);
    await s.cache(A).deleteIds("deals", ["d02"]);
    expect((await s.cache(A).selectAll<{ id: string }>("deals", "id")).map((r) => r.id)).not.toContain("d02");
  });

  it("cache: date columns stay YYYY-MM-DD; money is a number", async () => {
    await s.cache(A).upsert("purchase_orders", [{ id: "p1", ship_date: "2026-03-01", pre_tax_total: 12.34, order_date: T, raw: {} }]);
    expect(await s.cache(A).selectAll("purchase_orders", "id, ship_date, pre_tax_total, order_date")).toEqual([
      { id: "p1", ship_date: "2026-03-01", pre_tax_total: 12.34, order_date: "2026-01-15T10:00:00+00:00" },
    ]);
  });

  it("cache: selectWhere (builder pushdown) — dates by calendar day, case-insensitive text, yes/no, paging, org scoping", async () => {
    const inv = (id: string, status: string | null, date: string | null) => ({ id, status, invoice_date: date, raw: {} });
    await s.cache(A).upsert("invoices", [
      inv("i1", "Sent", "2026-03-01T00:00:00+00:00"), inv("i2", " paid ", "2026-03-31T23:59:59+00:00"), inv("i3", "Sent", "2026-04-01T00:00:00+00:00"),
      inv("i4", "Draft", "2026-03-15T08:00:00+00:00"), inv("i5", null, null), inv("i6", "SENT", "2026-02-28T23:59:59+00:00"),
    ]);
    await s.cache(B).upsert("invoices", [inv("i1", "Sent", "2026-03-10T00:00:00+00:00"), inv("i9", "Sent", "2026-03-10T00:00:00+00:00")]);
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    const march = [{ column: "invoice_date", kind: "dateFrom", value: "2026-03-01" }, { column: "invoice_date", kind: "dateTo", value: "2026-03-31" }] as const;
    expect(ids(await s.cache(A).selectWhere<{ id: string }>("invoices", "id", [...march]))).toEqual(["i1", "i2", "i4"]);
    expect(ids(await s.cache(A).selectWhere<{ id: string }>("invoices", "id", [...march, { column: "status", kind: "textIn", values: ["SENT", "Paid"] }]))).toEqual(["i1", "i2"]);
    expect(ids(await s.cache(A).selectWhere<{ id: string }>("invoices", "id", [{ column: "status", kind: "textIn", values: ["sent"] }]))).toEqual(["i1", "i3", "i6"]);
    expect(ids(await s.cache(B).selectWhere<{ id: string }>("invoices", "id", [...march]))).toEqual(["i1", "i9"]);
    await s.cache(A).upsert("deals", [{ id: "w1", is_closed: true, raw: {} }, { id: "w2", is_closed: false, raw: {} }]);
    expect(ids(await s.cache(A).selectWhere<{ id: string }>("deals", "id", [{ column: "is_closed", kind: "bool", value: false }]))).toContain("w2");
    expect(ids(await s.cache(A).selectWhere<{ id: string }>("deals", "id", [{ column: "is_closed", kind: "bool", value: false }]))).not.toContain("w1");
    await expect(s.cache(A).selectWhere("invoices", "id", [{ column: "status; drop table x", kind: "bool", value: true }])).rejects.toThrow();
    await expect(s.cache(A).selectWhere("invoices", "id", [{ column: "invoice_date", kind: "dateFrom", value: "2026-03-01' or '1'='1" }])).rejects.toThrow(/Bad date/);
  });

  it("second wall: with app.org_id = A, even an unfiltered query returns only A; with no org, nothing", async () => {
    await s.cache(A).upsert("invoices", [{ id: "i1", amount: 1, raw: {} }]);
    await s.cache(B).upsert("invoices", [{ id: "i1", amount: 2, raw: {} }]);
    const orgsSeen = (org: string | null) => raw(org, (q) => q<{ org_id: string }>("select distinct org_id from invoices"));
    expect(await orgsSeen(A)).toEqual([{ org_id: A }]);
    expect(await orgsSeen(B)).toEqual([{ org_id: B }]);
    expect(await orgsSeen(null)).toEqual([]);
    await expect(raw(A, (q) => q("insert into invoices (org_id, id, raw) values ($1, 'x', '{}')", [B]))).rejects.toThrow(/row-level security/);
  });

  // ---------- sync_runs ----------

  it("sync_runs: start/finish/latest/lastOk and the rate-limit check, per org", async () => {
    expect(await s.syncRuns.latest(A)).toBeNull();
    const id1 = await s.syncRuns.start(A);
    expect(typeof id1).toBe("number");
    expect(await s.syncRuns.latest(A)).toMatchObject({ id: id1, status: "running", finished_at: null, error: null });
    await s.syncRuns.finish(id1, { status: "ok", counts: { deals: 3 } });
    // started_at/finished_at are now() of the one test transaction, so both equal it
    const ok = await s.syncRuns.lastOkFinishedAt(A);
    expect(ok).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?\+00:00$/);
    expect(await s.syncRuns.lastOkStartedAt(A)).toBe(ok);
    expect(await s.syncRuns.startedSince(A, new Date(Date.parse(ok!) - 1000))).toBe(true);
    expect(await s.syncRuns.startedSince(A, new Date(Date.parse(ok!) + 60_000))).toBe(false);
    const id2 = await s.syncRuns.start(A);
    await s.syncRuns.finish(id2, { status: "error", error: "boom" });
    expect(await s.syncRuns.lastOkStartedAt(B)).toBeNull();
    expect(await s.syncRuns.latest(B)).toBeNull();
  });

  // ---------- A6 sync jobs (0010) ----------

  it("sync_runs: partial runs and cursor_at (the next incremental sync starts at the cursor, not the run's start)", async () => {
    const id = await s.syncRuns.start(B);
    await s.syncRuns.finish(id, { status: "partial", counts: { deals: 1 }, cursorAt: "2026-01-01T00:00:00.000Z" });
    expect(await s.syncRuns.latest(B)).toMatchObject({ status: "partial", error: null });
    expect(await s.syncRuns.lastOkStartedAt(B)).toBeNull(); // partial isn't ok
    const id2 = await s.syncRuns.start(B);
    await s.syncRuns.finish(id2, { status: "ok", counts: {}, cursorAt: "2026-01-01T00:00:00.000Z" });
    expect(await s.syncRuns.lastOkStartedAt(B)).toBe("2026-01-01T00:00:00+00:00");
  });

  it("sync locks: one holder per org; same holder extends; an expired lock is taken over; unlock only by the holder", async () => {
    // now() is fixed for the one test transaction, so "expired" is simulated with a negative ttl.
    expect(await s.syncJobs.tryLock(A, "h1", 60_000)).toBe(true);
    expect(await s.syncJobs.tryLock(A, "h2", 60_000)).toBe(false);
    expect(await s.syncJobs.tryLock(B, "h2", 60_000)).toBe(true); // other org: independent
    expect(await s.syncJobs.tryLock(A, "h1", 60_000)).toBe(true); // extend
    await s.syncJobs.unlock(A, "h2"); // not the holder: no effect
    expect(await s.syncJobs.tryLock(A, "h2", 60_000)).toBe(false);
    await s.syncJobs.unlock(A, "h1");
    expect(await s.syncJobs.tryLock(A, "h2", -1_000)).toBe(true); // held, but already expired
    expect(await s.syncJobs.tryLock(A, "h3", 60_000)).toBe(true); // taken over
    expect(await s.syncJobs.tryLock(A, "h2", 60_000)).toBe(false);
    await expect(s.syncJobs.tryLock("", "h", 1)).rejects.toThrow("orgId required");
  });

  it("sync state: get/set/delete JSON values", async () => {
    const key = `org:${A}`;
    expect(await s.syncJobs.getState(key)).toBeNull();
    await s.syncJobs.setState(key, { done: ["deals"], since: null });
    await s.syncJobs.setState(key, { done: ["deals", "invoices"], since: null });
    expect(await s.syncJobs.getState(key)).toEqual({ done: ["deals", "invoices"], since: null });
    await s.syncJobs.deleteState(key);
    expect(await s.syncJobs.getState(key)).toBeNull();
  });

  it("closeStaleRuns closes 'running' rows started before the cutoff as timed out", async () => {
    const id = await s.syncRuns.start("__re_test_org_c__");
    const started = (await s.syncRuns.latest("__re_test_org_c__"))!.started_at;
    await s.syncJobs.closeStaleRuns(new Date(Date.parse(started) - 1000));
    expect(await s.syncRuns.latest("__re_test_org_c__")).toMatchObject({ id, status: "running" });
    expect(await s.syncJobs.closeStaleRuns(new Date(Date.parse(started) + 1000))).toBeGreaterThanOrEqual(1);
    expect(await s.syncRuns.latest("__re_test_org_c__")).toMatchObject({ id, status: "error", error: "timed out" });
  });

  // ---------- connections ----------

  it("connections: sign-in upsert keeps user_orgs; find, update, active lookups", async () => {
    const base = { org_id: A, user_id: "u1", email: "u1@example.com", user_name: "U One", org_name: "Org A", refresh_token_enc: "enc1", source_org_id: null, revoked: false, updated_at: T };
    await s.connections.upsertSignIn({ ...base, user_orgs: [{ id: A, name: "Org A" }] as never });
    await s.connections.upsertSignIn({ ...base, refresh_token_enc: "enc2", updated_at: "2026-01-16T00:00:00Z" }); // no user_orgs: kept
    expect(await s.connections.find(A, "u1")).toEqual({ refresh_token_enc: "enc2" });
    expect(await s.connections.userOrgs("u1", A)).toEqual([{ id: A, name: "Org A" }]);
    expect(await s.connections.findActive(A, "u1")).toEqual({ refresh_token_enc: "enc2", source_org_id: null });

    await s.connections.insert({ org_id: B, user_id: "u1", email: null, user_name: null, org_name: "Org B", source_org_id: A, revoked: false, updated_at: T });
    expect((await s.connections.activeForUser("u1")).sort((x, y) => x.org_id.localeCompare(y.org_id))).toEqual([
      { org_id: A, org_name: "Org A" }, { org_id: B, org_name: "Org B" },
    ]);
    expect(await s.connections.latestActiveUserId(A)).toBe("u1");
    const active = await s.connections.activeOrgIds();
    expect(active.filter((o) => o.startsWith("__re_test")).sort()).toEqual([A, B]);

    await s.connections.update(B, "u1", { revoked: true });
    expect(await s.connections.findActive(B, "u1")).toBeNull();
    expect(await s.connections.find(B, "u1")).toEqual({ refresh_token_enc: null });
    expect(await s.connections.latestActiveUserId(B)).toBeNull();
    expect(await s.connections.find(A, "nobody")).toBeNull();
  });

  // ---------- report_events ----------

  it("report_events: insert, hasSince, filtered paging with total, export", async () => {
    const ev = (o: Partial<Parameters<Store["events"]["insert"]>[0]>) =>
      s.events.insert({ orgId: A, userId: "u1", userEmail: "u1@example.com", reportId: "ar-aging", action: "view", params: { asOf: "2026-01-15" }, rowCount: 5, ...o });
    await ev({});
    await ev({ action: "export_xlsx" });
    await ev({ userId: "u2", userEmail: "someone@example.com" });
    await ev({ orgId: B });
    await ev({ orgId: null, reportId: null, action: "admin_assign", rowCount: null });

    expect(await s.events.hasSince(A, "u1", "export_xlsx", new Date(Date.now() - 3600_000))).toBe(true);
    expect(await s.events.hasSince(B, "u1", "export_xlsx", new Date(Date.now() - 3600_000))).toBe(false);

    const p1 = await s.events.page({ orgId: A }, 1, 2);
    expect(p1.total).toBe(3);
    expect(p1.rows).toHaveLength(2);
    expect(p1.rows[0].id).toBeGreaterThan(p1.rows[1].id); // newest first (same created_at in one transaction → id desc)
    expect((await s.events.page({ orgId: A }, 2, 2)).rows).toHaveLength(1);
    expect(p1.rows[0]).toMatchObject({ org_id: A, report_id: "ar-aging", params: { asOf: "2026-01-15" }, row_count: 5 });
    expect(typeof p1.rows[0].created_at).toBe("string");

    expect((await s.events.page({ orgId: A, user: "SOMEONE@" }, 1, 10)).total).toBe(1);
    expect((await s.events.page({ orgId: A, user: "u1" }, 1, 10)).total).toBe(2);
    expect((await s.events.page({ orgId: A, action: "export_xlsx" }, 1, 10)).total).toBe(1);
    expect((await s.events.page({ orgId: A, from: "2099-01-01" }, 1, 10)).total).toBe(0);
    expect((await s.events.page({ orgId: A, to: "2000-01-01" }, 1, 10)).total).toBe(0);
    expect(await s.events.forExport({ orgId: B }, 10)).toHaveLength(1);
    expect(await s.events.forExport({ orgId: A }, 2)).toHaveLength(2);
  });

  it("report_events: the app role can't update or delete them", async () => {
    await s.events.insert({ orgId: A, userId: "u1", userEmail: null, reportId: null, action: "view" });
    await expect(raw(A, (q) => q("update report_events set user_id = 'x' where org_id = $1", [A]))).rejects.toThrow(/permission denied/);
    await expect(raw(A, (q) => q("delete from report_events where org_id = $1", [A]))).rejects.toThrow(/permission denied/);
  });

  // ---------- organizations, users, assignments ----------

  it("organizations: admin-added, first sign-in, rename; overview and search", async () => {
    const at = new Date(T);
    await s.orgs.ensureAddedByAdmin({ id: A, name: "Alpha Floors" }, "admin1", at);
    await s.orgs.ensureAddedByAdmin({ id: A, name: "ignored" }, "admin2", at); // no-op
    expect(await s.orgs.overviewOne(A)).toMatchObject({ org_id: A, name: "Alpha Floors", added_by: "admin1", first_seen_at: null, active_reports: 0, user_count: 0 });

    await s.upsertOrganization(A, null, new Date("2026-02-01T00:00:00Z"));      // first sign-in, name kept
    await s.upsertOrganization(B, null, new Date("2026-02-01T00:00:00Z"));      // new org, id as placeholder name
    await s.upsertOrganization(B, "Beta Tile", new Date("2026-02-02T00:00:00Z"));
    expect(await s.orgs.get(A)).toEqual({ org_id: A, name: "Alpha Floors" });
    expect(await s.orgs.overviewOne(A)).toMatchObject({ first_seen_at: "2026-02-01T00:00:00+00:00", last_seen_at: "2026-02-01T00:00:00+00:00" });
    expect(await s.orgs.overviewOne(B)).toMatchObject({ name: "Beta Tile", first_seen_at: "2026-02-01T00:00:00+00:00", last_seen_at: "2026-02-02T00:00:00+00:00" });
    expect((await s.orgs.names([A, B, "__none__"])).sort((x, y) => x.org_id.localeCompare(y.org_id))).toEqual([
      { org_id: A, name: "Alpha Floors" }, { org_id: B, name: "Beta Tile" },
    ]);

    await s.upsertOrgUser({ orgId: A, userId: "u1", email: "u1@example.com", name: "U One" }, new Date(T));
    await s.upsertOrgUser({ orgId: A, userId: "u1", email: "u1@example.com", name: "U Renamed" }, new Date("2026-03-01T00:00:00Z"));
    expect(await s.orgs.userName(A, "u1")).toBe("U Renamed");
    expect(await s.orgs.usersOf([A])).toMatchObject([{ org_id: A, user_id: "u1", last_seen_at: "2026-03-01T00:00:00+00:00" }]);
    expect(await s.orgs.usersById(["u1"])).toContainEqual({ user_id: "u1", name: "U Renamed", email: "u1@example.com" });

    const found = await s.orgs.searchOverview("alpha fl", 50);
    expect(found.filter((o) => o.org_id.startsWith("__re_test")).map((o) => o.org_id)).toEqual([A]);
    expect((await s.orgs.searchOverview(B, 50)).map((o) => o.org_id)).toEqual([B]);
    expect((await s.orgs.overview()).filter((o) => o.org_id.startsWith("__re_test")).map((o) => o.org_id).sort()).toEqual([A, B]);
  });

  it("assignments: insert, duplicate refused, config update, revoke, active lookups", async () => {
    await s.orgs.insertAssignment({ org_id: A, report_id: "ar-aging", config: { buckets: [30, 60] }, assigned_by: "admin1" });
    await expect(s.orgs.insertAssignment({ org_id: A, report_id: "ar-aging", config: {}, assigned_by: "admin1" })).rejects.toBeInstanceOf(AlreadyAssignedError);
    await s.orgs.insertAssignment({ org_id: B, report_id: "ar-aging", config: {}, assigned_by: "admin1" });

    const act = await s.orgs.activeAssignment(A, "ar-aging");
    expect(act).toMatchObject({ config: { buckets: [30, 60] } });
    expect(typeof act!.id).toBe("number");
    await s.orgs.updateAssignmentConfig(act!.id, { buckets: [15] });
    expect(await s.activeAssignments(A)).toEqual([{ id: act!.id, orgId: A, reportId: "ar-aging", config: { buckets: [15] } }]);
    expect((await s.orgs.overviewOne(A))?.active_reports).toBe(1);
    expect((await s.orgs.allActiveAssignments()).filter((x) => x.org_id.startsWith("__re_test")).length).toBe(2);

    expect(await s.orgs.revokeAssignment(A, "ar-aging", "admin1", new Date(T))).toEqual({ buckets: [15] });
    expect(await s.orgs.revokeAssignment(A, "ar-aging", "admin1", new Date(T))).toBeNull();
    expect(await s.orgs.activeAssignment(A, "ar-aging")).toBeNull();
    expect(await s.orgs.assignmentsOf(A)).toMatchObject([{ report_id: "ar-aging", revoked_by: "admin1", revoked_at: "2026-01-15T10:00:00+00:00" }]);
    expect(await s.activeAssignments(B)).toHaveLength(1);
    await s.orgs.insertAssignment({ org_id: A, report_id: "ar-aging", config: {}, assigned_by: "admin1" }); // allowed again after revoke
  });

  it("super admins: only listed users, and the app role can't add one", async () => {
    expect(await s.isListedSuperAdmin("__re_test_user__")).toBe(false);
    await expect(raw(null, (q) => q("insert into super_admins (user_id) values ('__re_test_user__')"))).rejects.toThrow(/permission denied/);
  });

  // ---------- report_templates (B1) ----------

  it("templates: visibility (shared/private), creator-only edit/delete, soft delete + restore, org scoping", async () => {
    await s.upsertOrganization(A, "Alpha", new Date(T));
    await s.upsertOrganization(B, "Beta", new Date(T));
    const def = { schemaVersion: 1, dataset: "invoices", columns: [{ ref: "number" }] };
    const base = { created_by_name: null, description: "", definition: def, schema_version: 1 };
    const shared = await s.templates.create(A, { ...base, created_by: "ann", name: "Shared one", visibility: "org" });
    const priv = await s.templates.create(A, { ...base, created_by: "ann", name: "Ann only", visibility: "private" });
    const other = await s.templates.create(B, { ...base, created_by: "ann", name: "Org B", visibility: "org" });
    expect(shared).toMatchObject({ org_id: A, created_by: "ann", visibility: "org", definition: def, run_count: 0, deleted_at: null });
    expect(shared.id).toMatch(/^[0-9a-f-]{36}$/);

    const names = async (org: string, user: string) => (await s.templates.listVisible(org, user)).map((t) => t.name).sort();
    expect(await names(A, "ann")).toEqual(["Ann only", "Shared one"]);
    expect(await names(A, "bob")).toEqual(["Shared one"]);
    expect(await names(B, "ann")).toEqual(["Org B"]);

    expect(await s.templates.getVisible(A, "bob", shared.id)).toMatchObject({ name: "Shared one" });
    expect(await s.templates.getVisible(A, "bob", priv.id)).toBeNull();      // someone else's private
    expect(await s.templates.getVisible(A, "ann", other.id)).toBeNull();     // another org's, even for its creator
    expect(await s.templates.getVisible(A, "ann", "not-a-uuid")).toBeNull();
    // second wall: with org A set, B's template doesn't exist even for an unfiltered query
    expect(await raw(A, (q) => q("select id from report_templates where id = $1", [other.id]))).toEqual([]);

    expect(await s.templates.update(A, "bob", shared.id, { name: "Hijacked" })).toBeNull();   // not the creator
    expect(await s.templates.update(B, "ann", shared.id, { name: "Cross-org" })).toBeNull();  // wrong org
    const upd = await s.templates.update(A, "ann", shared.id, { name: "Renamed", visibility: "private", definition: { ...def, topN: 5 } });
    expect(upd).toMatchObject({ name: "Renamed", visibility: "private", definition: { ...def, topN: 5 } });
    expect(await names(A, "bob")).toEqual([]);

    await s.templates.recordRun(A, priv.id);
    await s.templates.recordRun(B, priv.id); // wrong org: no effect
    expect((await s.templates.getVisible(A, "ann", priv.id))?.run_count).toBe(1);

    expect(await s.templates.softDelete(A, "bob", priv.id)).toBe(false);
    expect(await s.templates.softDelete(A, "ann", priv.id)).toBe(true);
    expect(await s.templates.softDelete(A, "ann", priv.id)).toBe(false);    // already deleted
    expect(await s.templates.getVisible(A, "ann", priv.id)).toBeNull();
    expect(await s.templates.update(A, "ann", priv.id, { name: "x" })).toBeNull();
    expect((await s.templates.allForOrg(A)).map((t) => [t.name, t.deleted_by])).toEqual(expect.arrayContaining([["Ann only", "ann"]]));
    expect(await s.templates.restore(B, priv.id)).toBe(false);
    expect(await s.templates.restore(A, priv.id)).toBe(true);
    expect(await s.templates.getVisible(A, "ann", priv.id)).toMatchObject({ deleted_at: null, deleted_by: null });

    // the app role can't hard-delete, and RLS refuses a row for another org
    await expect(raw(A, (q) => q("delete from report_templates where id = $1", [shared.id]))).rejects.toThrow(/permission denied/);
    await expect(raw(A, (q) => q("insert into report_templates (org_id, created_by, name, definition, schema_version) values ($1, 'x', 'x', '{}', 1)", [B]))).rejects.toThrow(/row-level security/);
  });

  it("report_events accepts the builder's actions", async () => {
    for (const action of ["template_create", "builder_run", "builder_export_csv"] as const) {
      await s.events.insert({ orgId: A, userId: "u1", userEmail: null, reportId: "report-builder", action, params: { templateId: "t" }, rowCount: 1 });
    }
    expect((await s.events.page({ orgId: A, action: "builder_run" }, 1, 10)).total).toBe(1);
  });

  it("ms_reports (B6): create, list, update with who changed it, soft delete; app role can't hard-delete", async () => {
    const def = { schemaVersion: 1, dataset: "invoices", columns: [{ ref: "number" }] };
    const r = await s.msReports.create({ name: "__re_test_ms__", description: "", definition: def, schema_version: 1, audience: "selected", status: "draft", created_by: "admin1", created_by_name: "Admin One" });
    expect(r).toMatchObject({ name: "__re_test_ms__", audience: "selected", status: "draft", updated_by: "admin1", deleted_at: null, definition: def });
    expect((await s.msReports.list()).some((x) => x.id === r.id)).toBe(true);
    expect(await s.msReports.get("not-a-uuid")).toBeNull();
    const u = await s.msReports.update(r.id, { status: "live", audience: "all" }, { userId: "admin2", name: "Admin Two" });
    expect(u).toMatchObject({ status: "live", audience: "all", updated_by: "admin2", updated_by_name: "Admin Two", created_by: "admin1" });
    await expect(raw(null, (q) => q("update ms_reports set audience = 'everyone' where id = $1", [r.id]))).rejects.toThrow(/check constraint/);
    await expect(raw(null, (q) => q("delete from ms_reports where id = $1", [r.id]))).rejects.toThrow(/permission denied/);
    expect(await s.msReports.softDelete(r.id, "admin2")).toBe(true);
    expect(await s.msReports.softDelete(r.id, "admin2")).toBe(false);
    expect(await s.msReports.get(r.id)).toBeNull();
    expect((await s.msReports.list()).some((x) => x.id === r.id)).toBe(false);
    // its assignments use report_assignments with the "ms-" id, like built-in reports
    await s.orgs.insertAssignment({ org_id: A, report_id: `ms-${r.id}`, config: {}, assigned_by: "admin1" });
    expect((await s.activeAssignments(A)).map((x) => x.reportId)).toContain(`ms-${r.id}`);
    for (const action of ["ms_report_create", "ms_report_update", "ms_report_delete"] as const) {
      await s.events.insert({ orgId: null, userId: "admin1", userEmail: null, reportId: `ms-${r.id}`, action, params: {}, rowCount: null });
    }
  });

  it("every_company_reports (0013): give / take back a built-in report, idempotent, ids checked, action logged", async () => {
    const id = "re-test-every";
    expect(await s.orgs.setEveryCompany(id, true, "admin1")).toBe(true);
    expect(await s.orgs.setEveryCompany(id, true, "admin1")).toBe(false);
    expect(await s.everyCompanyReports()).toContain(id);
    expect(await s.orgs.setEveryCompany(id, false, "admin1")).toBe(true);
    expect(await s.orgs.setEveryCompany(id, false, "admin1")).toBe(false);
    expect(await s.everyCompanyReports()).not.toContain(id);
    await expect(s.orgs.setEveryCompany("ms-abc", true, "admin1")).rejects.toThrow(/check constraint/);
    await s.events.insert({ orgId: null, userId: "admin1", userEmail: null, reportId: id, action: "admin_audience_change", params: { everyCompany: true }, rowCount: null });
  });

  it("user_prefs (0016): per user and company, upsert, other users and companies never see them", async () => {
    expect(await s.prefs.get(A, "u1", ["welcome.dismissed"])).toEqual({});
    await s.prefs.set(A, "u1", "welcome.dismissed", true);
    await s.prefs.set(A, "u1", "welcome.dismissed", true); // again: an update, not a second row
    expect(await s.prefs.get(A, "u1", ["welcome.dismissed", "other.key"])).toEqual({ "welcome.dismissed": true });
    expect(await s.prefs.get(A, "u2", ["welcome.dismissed"])).toEqual({});
    expect(await s.prefs.get(B, "u1", ["welcome.dismissed"])).toEqual({});
    await expect(s.prefs.set(A, "u1", "Bad Key", true)).rejects.toThrow(/key/);
  });

  it("admin_template_overview (B6): counts per company across orgs, though report_templates is org-scoped", async () => {
    const def = { schemaVersion: 1, dataset: "invoices", columns: [{ ref: "number" }] };
    const base = { created_by_name: null, description: "", definition: def, schema_version: 1 };
    const counts = async () => new Map((await s.templateOverview()).map((r) => [r.org_id, [r.live, r.private, r.deleted]]));
    const before = await counts();
    await s.templates.create(A, { ...base, created_by: "ann", name: "a1", visibility: "org" });
    const p = await s.templates.create(A, { ...base, created_by: "ann", name: "a2", visibility: "private" });
    await s.templates.softDelete(A, "ann", p.id);
    await s.templates.create(B, { ...base, created_by: "bob", name: "b1", visibility: "org" });
    const after = await counts();
    const delta = (org: string) => after.get(org)!.map((n, i) => n - (before.get(org)?.[i] ?? 0));
    expect(delta(A)).toEqual([1, 0, 1]); // one shared added; one private added then deleted
    expect(delta(B)).toEqual([1, 0, 0]);
    await expect(raw(null, (q) => q("select name from admin_template_overview"))).rejects.toThrow(/column "name" does not exist/); // counts only
  });

  it("production path: through the pooler, app.org_id is per transaction and never leaks to the next one", async () => {
    const pool = new pg.Pool({ ...pgConfig(URL), max: 1 }); // one connection, so both transactions share it
    try {
      const tx = poolExecutor(pool);
      const seen = (org: string | null) => tx(org, async (q) => (await q<{ o: string; tz: string }>("select current_setting('app.org_id', true) as o, current_setting('TimeZone') as tz"))[0]);
      expect(await seen("__re_test_org_a__'; select 1; --")).toEqual({ o: "__re_test_org_a__'; select 1; --", tz: "UTC" });
      expect((await seen(null)).o).toBe("");
      expect(await tx(null, (q) => q<{ n: number }>("select count(*) as n from deals"))).toEqual([{ n: 0 }]); // no org: RLS shows nothing
      await expect(tx(null, (q) => q("select nope"))).rejects.toThrow();
      expect((await seen(B)).o).toBe(B); // connection still usable after a failed transaction
    } finally {
      await pool.end();
    }
  }, 60_000);
});
