import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A6 sync jobs: per-org lock, resume after a time limit or a killed execution, nightly cursor, weekly full deal pass.
 * Runs the real syncOrgSteps against an in-memory store and a fake CRM, with a fake clock (CRM calls take "time").
 */

type Row = Record<string, unknown> & { id: string };
type Run = { id: number; org_id: string; status: string; started_at: string; cursor_at: string | null; error: string | null; counts: unknown };

const m = vi.hoisted(() => ({ store: null as unknown, crm: null as unknown, noReports: new Set<string>() }));
vi.mock("@/lib/store", () => ({ store: () => m.store }));
vi.mock("@/lib/crm/connection", () => ({ clientForOrg: async () => m.crm }));
vi.mock("@/lib/access", () => ({
  orgSyncs: async (_s: unknown, orgId: string) => !m.noReports.has(orgId),
  syncTablesForOrg: async () => ["purchase_orders", "work_orders"],
  builderEnabled: () => false, // job custom field discovery is tested in sync.test.ts
}));

const { runOrgJob, runNightly, orgAllowed, LOCK_TTL_MS } = await import("./syncJobs");
const { syncOrgSteps } = await import("./sync");

const iso = () => new Date().toISOString();
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

function fakeStore(orgIds: string[]) {
  const cache = new Map<string, Row[]>(); // `${org}:${table}`
  const locks = new Map<string, { holder: string; expires: number }>();
  const state = new Map<string, unknown>();
  const runs: Run[] = [];
  const t = (org: string, table: string) => cache.get(`${org}:${table}`) ?? [];
  const s = {
    kind: "postgres",
    cache: (org: string) => ({
      selectAll: async (table: string) => t(org, table),
      upsert: async (table: string, rows: Row[]) => {
        const byId = new Map(t(org, table).map((r) => [r.id, r]));
        for (const r of rows) byId.set(r.id, { ...r, org_id: org });
        cache.set(`${org}:${table}`, [...byId.values()]);
      },
      deleteIds: async (table: string, ids: string[]) => cache.set(`${org}:${table}`, t(org, table).filter((r) => !ids.includes(r.id))),
    }),
    syncRuns: {
      lastOkStartedAt: async (org: string) => {
        const ok = runs.filter((r) => r.org_id === org && r.status === "ok").at(-1);
        return ok ? ok.cursor_at ?? ok.started_at : null;
      },
      start: async (org: string) => { runs.push({ id: runs.length + 1, org_id: org, status: "running", started_at: iso(), cursor_at: null, error: null, counts: null }); return runs.length; },
      finish: async (id: number, r: { status: string; counts?: unknown; cursorAt?: string | null; error?: string }) => {
        Object.assign(runs[id - 1], { status: r.status, counts: r.counts ?? null, cursor_at: r.cursorAt ?? null, error: r.error ?? null });
      },
    },
    syncJobs: {
      tryLock: async (org: string, holder: string, ttl: number) => {
        const l = locks.get(org);
        if (l && l.expires > Date.now() && l.holder !== holder) return false;
        locks.set(org, { holder, expires: Date.now() + ttl });
        return true;
      },
      unlock: async (org: string, holder: string) => { if (locks.get(org)?.holder === holder) locks.delete(org); },
      getState: async (k: string) => (state.has(k) ? structuredClone(state.get(k)) : null),
      setState: async (k: string, v: unknown) => { state.set(k, structuredClone(v)); },
      deleteState: async (k: string) => { state.delete(k); },
      closeStaleRuns: async (before: Date) => {
        const stale = runs.filter((r) => r.status === "running" && Date.parse(r.started_at) < before.getTime());
        for (const r of stale) Object.assign(r, { status: "error", error: "timed out" });
        return stale.length;
      },
    },
    connections: { activeOrgIds: async () => orgIds },
  };
  return { s, cache, locks, state, runs, t };
}

/** CRM with per-dataset latency; `fail` makes a dataset throw (a killed execution / CRM outage). */
function fakeCrm(opts: { ms?: Partial<Record<string, number>>; fail?: string; deals?: { id: string }[] } = {}) {
  const calls: { path: string; params?: Record<string, unknown> }[] = [];
  const deals = opts.deals ?? [{ id: "d1" }, { id: "d2" }];
  const key = (p: string) => (p.includes("Deals") ? "deals" : p.includes("Invoices") ? "invoices" : p.includes("Purchase") ? "purchase_orders" : "work_orders");
  return {
    calls,
    all: async (path: string, params?: Record<string, unknown>) => {
      calls.push({ path, params });
      const k = key(path);
      advance(opts.ms?.[k] ?? 1000);
      if (opts.fail === k) throw new Error(`killed during ${k}`);
      if (k === "deals") return deals.map((d) => ({ ...d, name: d.id, createdOn: "2026-01-01" }));
      if (k === "invoices") return [{ id: "i1", amount: 100, paidAmount: 100, lastUpdatedOn: "2026-01-01" }];
      return [{ id: `${k}-1`, amount: 500 }];
    },
    get: async (path: string) => {
      calls.push({ path });
      const id = path.split("/").pop()!;
      return path.includes("Deals") ? { id, name: id, createdOn: "2026-01-01", contractTotal: 1000 } : { id, amount: 100, paidAmount: 100, status: "Paid" };
    },
  };
}

const deps = () => ({ store: m.store as never, syncOrgSteps, now: Date.now });
const listCalls = (crm: ReturnType<typeof fakeCrm>) => crm.calls.filter((c) => !/\/api\/\w+\/\w/.test(c.path)).map((c) => c.path);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T09:17:00Z")); // a Tuesday
  m.noReports = new Set();
});
afterEach(() => vi.useRealTimers());

describe("runOrgJob", () => {
  it("syncs every dataset in order under the lock, then releases it and clears saved progress", async () => {
    const f = fakeStore(["A"]); m.store = f.s;
    const crm = fakeCrm(); m.crm = crm;
    const r = await runOrgJob("A", { holder: "h1", tables: ["purchase_orders", "work_orders"] }, deps());
    expect(r).toMatchObject({ status: "ok", resumed: false });
    expect(listCalls(crm)).toEqual(["/api/Deals", "/api/Invoices", "/api/PurchaseOrders", "/api/WorkOrders"]);
    expect(f.runs.map((x) => x.status)).toEqual(["ok"]);
    expect(f.locks.size).toBe(0);
    expect(f.state.size).toBe(0);
    expect(f.t("A", "deals")).toHaveLength(2);
  });

  it("never runs while another holder has the org's lock; takes over a lock past its expiry", async () => {
    const f = fakeStore(["A"]); m.store = f.s;
    const crm = fakeCrm(); m.crm = crm;
    await f.s.syncJobs.tryLock("A", "other", LOCK_TTL_MS);
    expect(await runOrgJob("A", { holder: "h1", tables: [] }, deps())).toEqual({ orgId: "A", status: "locked" });
    expect(crm.calls).toHaveLength(0);
    expect(f.runs).toHaveLength(0);
    advance(LOCK_TTL_MS + 1); // the other holder was killed
    expect((await runOrgJob("A", { holder: "h1", tables: [] }, deps())).status).toBe("ok");
  });

  it("stops at the deadline between datasets (partial) and the next run resumes at the next dataset with the first deal cursor", async () => {
    const f = fakeStore(["A"]); m.store = f.s;
    // An earlier complete run, so this one is incremental.
    f.runs.push({ id: 1, org_id: "A", status: "ok", started_at: "2026-12-14T09:17:00.000Z", cursor_at: "2026-12-14T09:12:00.000Z", error: null, counts: null });
    await f.s.cache("A").upsert("deals", [{ id: "d0" }]);
    const t0 = Date.now();
    const crm1 = fakeCrm({ ms: { deals: 400_000 } }); m.crm = crm1;
    const r1 = await runOrgJob("A", { holder: "h1", tables: ["purchase_orders", "work_orders"], deadline: t0 + 300_000 }, deps());
    expect(r1.status).toBe("partial");
    expect(listCalls(crm1)).toEqual(["/api/Deals"]);
    expect(crm1.calls[0].params?.UpdatedStart).toBe("2026-12-14T09:12:00.000Z");
    expect(f.runs.at(-1)!.status).toBe("partial");
    const saved = f.state.get("org:A") as { done: string[]; cursorAt: string };
    expect(saved.done).toEqual(["deals"]);
    expect(saved.cursorAt).toBe(new Date(t0 - 5 * 60_000).toISOString()); // taken before the deal list, minus the margin
    expect(f.locks.size).toBe(0);

    advance(3_600_000); // next tick, an hour later
    const crm2 = fakeCrm(); m.crm = crm2;
    const r2 = await runOrgJob("A", { holder: "h2", tables: ["purchase_orders", "work_orders"], deadline: Date.now() + 660_000 }, deps());
    expect(r2).toMatchObject({ status: "ok", resumed: true });
    expect(listCalls(crm2)).toEqual(["/api/Invoices", "/api/PurchaseOrders", "/api/WorkOrders"]);
    // The completed run carries the cursor from the deal fetch an hour earlier, not its own start.
    expect(f.runs.at(-1)).toMatchObject({ status: "ok", cursor_at: saved.cursorAt });
    expect(await f.s.syncRuns.lastOkStartedAt("A")).toBe(saved.cursorAt);
    expect(f.state.has("org:A")).toBe(false);
  });

  it("an error keeps the finished datasets' progress; saved progress older than 36 h is dropped", async () => {
    const f = fakeStore(["A"]); m.store = f.s;
    m.crm = fakeCrm({ fail: "invoices" });
    const r = await runOrgJob("A", { holder: "h1", tables: [] }, deps());
    expect(r).toMatchObject({ status: "error", error: "killed during invoices" });
    expect((f.state.get("org:A") as { done: string[] }).done).toEqual(["deals"]);
    expect(f.locks.size).toBe(0);

    advance(37 * 3_600_000);
    const crm = fakeCrm(); m.crm = crm;
    expect(await runOrgJob("A", { holder: "h2", tables: [] }, deps())).toMatchObject({ status: "ok", resumed: false });
    expect(listCalls(crm)).toEqual(["/api/Deals", "/api/Invoices"]);
  });
});

describe("runNightly", () => {
  it("syncs orgs one at a time, skips orgs with nothing to report on, stops at the deadline and continues on the next tick", async () => {
    const f = fakeStore(["A", "B", "C", "N"]); m.store = f.s;
    m.noReports = new Set(["N"]);
    const crm = fakeCrm({ ms: { deals: 100_000, invoices: 100_000, purchase_orders: 100_000, work_orders: 100_000 } }); m.crm = crm;
    // Tick 1: budget 500 s → A (400 s) completes, B stops after its first dataset.
    const r1 = await runNightly({ holder: "t1", deadline: Date.now() + 500_000 }, deps());
    expect(r1.results.map((x) => [x.orgId, x.status])).toEqual([["A", "ok"], ["B", "partial"]]);
    expect(r1).toMatchObject({ date: "2026-12-15", full: false, orgs: 4, remaining: 3, stoppedAtDeadline: true });

    advance(3_600_000);
    crm.calls.length = 0;
    const r2 = await runNightly({ holder: "t2", deadline: Date.now() + 660_000 }, deps());
    expect(r2.results.map((x) => [x.orgId, x.status])).toEqual([["B", "ok"], ["C", "ok"], ["N", "skipped"]]);
    expect(r2.results[0]).toMatchObject({ resumed: true });
    expect(r2).toMatchObject({ remaining: 0, stoppedAtDeadline: false });
    expect(listCalls(crm).slice(0, 3)).toEqual(["/api/Invoices", "/api/PurchaseOrders", "/api/WorkOrders"]); // B resumed after deals

    // Later ticks the same day: nothing to do, no CRM calls.
    advance(3_600_000);
    crm.calls.length = 0;
    const r3 = await runNightly({ holder: "t3", deadline: Date.now() + 660_000 }, deps());
    expect(r3).toMatchObject({ results: [], remaining: 0 });
    expect(crm.calls).toHaveLength(0);

    // Next day: a new run.
    vi.setSystemTime(new Date("2026-12-16T09:17:00Z"));
    const r4 = await runNightly({ holder: "t4", deadline: Date.now() + 10_000_000 }, deps());
    expect(r4.results.map((x) => x.status)).toEqual(["ok", "ok", "ok", "skipped"]);
  });

  it("a killed execution: its 'running' row is closed as timed out, its lock expires, and the next tick resumes the org", async () => {
    const f = fakeStore(["A"]); m.store = f.s;
    // Simulate the kill: deals done and saved, invoices in progress when the function timed out (no finish, no unlock).
    m.crm = fakeCrm();
    await f.s.syncJobs.tryLock("A", "killed", LOCK_TTL_MS);
    await syncOrgSteps("A", { tables: [], onProgress: async (p) => { await f.s.syncJobs.setState("org:A", p); if (p.done.length === 1) throw new Error("SIGKILL"); } }).catch(() => {});
    f.runs.at(-1)!.status = "running"; // a real kill never reaches the error bookkeeping
    expect(f.locks.get("A")?.holder).toBe("killed");

    // A tick 10 minutes later: the lock hasn't expired → A is left for a later tick, not marked done.
    advance(10 * 60_000);
    const crm = fakeCrm(); m.crm = crm;
    const early = await runNightly({ holder: "t1", deadline: Date.now() + 660_000 }, deps());
    expect(early.results).toEqual([{ orgId: "A", status: "locked" }]);
    expect(early).toMatchObject({ closedStale: 0, remaining: 1 });
    expect(crm.calls).toHaveLength(0);

    // The next hourly tick, after the lock expired: stale run closed, A resumed after deals.
    advance(50 * 60_000);
    const r = await runNightly({ holder: "t2", deadline: Date.now() + 660_000 }, deps());
    expect(r.closedStale).toBe(1);
    expect(f.runs[0]).toMatchObject({ status: "error", error: "timed out" });
    expect(r.results[0]).toMatchObject({ orgId: "A", status: "ok", resumed: true });
    expect(r.remaining).toBe(0);
    expect(listCalls(crm)).toEqual(["/api/Invoices", "/api/PurchaseOrders", "/api/WorkOrders"]);
  });

  it("Sunday is a full deal pass: every deal re-read and deals deleted in the CRM removed", async () => {
    vi.setSystemTime(new Date("2026-12-20T09:17:00Z")); // Sunday
    const f = fakeStore(["A"]); m.store = f.s;
    f.runs.push({ id: 1, org_id: "A", status: "ok", started_at: "2026-12-19T09:17:00.000Z", cursor_at: null, error: null, counts: null });
    await f.s.cache("A").upsert("deals", [{ id: "d1" }, { id: "gone" }]);
    const crm = fakeCrm(); m.crm = crm;
    const r = await runNightly({ holder: "t1", deadline: Date.now() + 660_000 }, deps());
    expect(r.full).toBe(true);
    expect(crm.calls[0]).toMatchObject({ path: "/api/Deals", params: { UpdatedStart: undefined } });
    expect(f.t("A", "deals").map((d) => d.id).sort()).toEqual(["d1", "d2"]);
    expect((r.results[0] as unknown as { counts: { deals: unknown } }).counts.deals).toEqual({ listed: 2, removed: 1 });
  });

  it("weekday runs are incremental and never prune deals", async () => {
    const f = fakeStore(["A"]); m.store = f.s;
    f.runs.push({ id: 1, org_id: "A", status: "ok", started_at: "2026-12-14T09:17:00.000Z", cursor_at: null, error: null, counts: null });
    await f.s.cache("A").upsert("deals", [{ id: "old" }]);
    const crm = fakeCrm(); m.crm = crm;
    await runNightly({ holder: "t1", deadline: Date.now() + 660_000 }, deps());
    expect(crm.calls[0].params?.UpdatedStart).toBe("2026-12-14T09:17:00.000Z");
    expect(f.t("A", "deals").map((d) => d.id).sort()).toEqual(["d1", "d2", "old"]);
  });

  it("SYNC_ORG_ALLOWLIST: before cutover only the listed orgs sync; the others are skipped without a CRM call", async () => {
    const f = fakeStore(["A", "B", "C"]); m.store = f.s;
    const crm = fakeCrm(); m.crm = crm;
    process.env.SYNC_ORG_ALLOWLIST = " A , C ";
    try {
      const r = await runNightly({ holder: "t1", deadline: Date.now() + 660_000 }, deps());
      expect(r.results.map((x) => [x.orgId, x.status])).toEqual([["A", "ok"], ["B", "skipped"], ["C", "ok"]]);
      expect(f.runs.map((x) => x.org_id)).toEqual(["A", "C"]);
    } finally {
      delete process.env.SYNC_ORG_ALLOWLIST;
    }
  });
});

describe("orgAllowed", () => {
  it("unset or empty = every org; otherwise only the listed ids", () => {
    expect(orgAllowed("A", undefined)).toBe(true);
    expect(orgAllowed("A", " , ")).toBe(true);
    expect(orgAllowed("A", "A,B")).toBe(true);
    expect(orgAllowed("C", "A,B")).toBe(false);
    expect(orgAllowed("A1", "A")).toBe(false);
  });
});
