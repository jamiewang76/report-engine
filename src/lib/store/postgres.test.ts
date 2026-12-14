import { describe, expect, it } from "vitest";
import { createPostgresStore, isoTimestamp, pgConfig, type Executor } from "./postgres";

/** Unit tests for the Postgres store that need no database (the live contract suite is postgres.live.test.ts). */

const calls: { orgId: string | null; sql: string; params?: unknown[] }[] = [];
const fake: Executor = async (orgId, fn) => fn(async (sql, params) => { calls.push({ orgId, sql, params }); return []; });
const s = createPostgresStore(fake);

describe("postgres store without a database", () => {
  it("customer-data methods throw without an org", async () => {
    expect(() => s.cache("")).toThrow(/orgId required/);
    await expect(s.syncRuns.latest("")).rejects.toThrow(/orgId required/);
    await expect(s.syncRuns.start("")).rejects.toThrow(/orgId required/);
    await expect(s.syncRuns.startedSince("", new Date())).rejects.toThrow(/orgId required/);
    await expect(s.activeAssignments("")).rejects.toThrow(/orgId required/);
    await expect(s.events.hasSince("", "u", "view", new Date())).rejects.toThrow(/orgId required/);
  });

  it("cache queries run with app.org_id set to the org and filter by it", async () => {
    calls.length = 0;
    await s.cache("org-1").selectAll("invoices", "id, amount");
    await s.cache("org-1").deleteIds("invoices", ["a"]);
    expect(calls.map((c) => c.orgId)).toEqual(["org-1", "org-1"]);
    for (const c of calls) {
      expect(c.sql).toMatch(/where org_id = \$1/);
      expect(c.params?.[0]).toBe("org-1");
    }
  });

  it("upsert forces this org's org_id", async () => {
    calls.length = 0;
    await s.cache("org-1").upsert("deals", [{ id: "d1", org_id: "someone-else", raw: { a: 1 } }]);
    expect(calls[0].sql).toMatch(/^insert into deals \(id, org_id, raw\) values \(\$1, \$2, \$3\) on conflict \(org_id, id\) do update set raw = excluded.raw$/);
    expect(calls[0].params).toEqual(["d1", "org-1", '{"a":1}']);
  });

  it("template updates bind every changed column as a parameter, creator + org + not deleted", async () => {
    calls.length = 0;
    await s.templates.update("org-1", "ann", "00000000-0000-4000-8000-000000000001", { name: "N", definition: { a: 1 } });
    expect(calls[0].sql).toMatch(/set name = \$4, definition = \$5, updated_at = now\(\)\s+where org_id = \$1 and created_by = \$2 and id = \$3 and deleted_at is null/);
    expect(calls[0].params).toEqual(["org-1", "ann", "00000000-0000-4000-8000-000000000001", "N", '{"a":1}']);
    expect(await s.templates.update("org-1", "ann", "not-a-uuid", { name: "N" })).toBeNull();
  });

  it("rejects anything that isn't a plain column or a cache table", async () => {
    await expect(s.cache("org-1").selectAll("invoices", "id; drop table deals")).rejects.toThrow(/Bad column name/);
    await expect(s.cache("org-1").selectAll("invoices", "id", "id desc")).rejects.toThrow(/Bad column name/);
    await expect(s.cache("org-1").selectAll("connections" as never, "id")).rejects.toThrow(/Unknown cache table/);
    await expect(s.cache("org-1").upsert("deals", [{ id: "x", "bad col": 1 }])).rejects.toThrow(/Bad column name/);
  });

  it("formats timestamps like PostgREST", () => {
    expect(isoTimestamp("2026-01-02 03:04:05.123456+00")).toBe("2026-01-02T03:04:05.123456+00:00");
    expect(isoTimestamp("2026-01-02 03:04:05+05:30")).toBe("2026-01-02T03:04:05+05:30");
  });

  it("always verifies TLS and drops sslmode from the URL", () => {
    const c = pgConfig("postgres://u:p@db.example.appwrite.center:6432/x?sslmode=disable");
    expect(c.connectionString).not.toMatch(/sslmode/);
    expect(c.ssl).toEqual({ rejectUnauthorized: true });
    expect(() => pgConfig(undefined)).toThrow(/DATABASE_URL/);
  });
});
