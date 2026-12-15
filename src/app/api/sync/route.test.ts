import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/auth/session";
import type { SyncRun } from "@/lib/store";

/** POST /api/sync: starts the re-sync function in the background on the Appwrite Site (A6); confirm-to-resync rule. */

const m = vi.hoisted(() => ({
  session: null as Session | null,
  last: null as SyncRun | null,
  enabled: true,
  startOrgSync: vi.fn(async (_orgId: string, _opts: { includeDrafts: boolean }) => "exec1"),
  syncOrg: vi.fn(async () => ({ deals: 1 })),
}));

vi.mock("@/lib/auth/session", () => ({ getSession: async () => m.session }));
vi.mock("@/lib/store", () => ({ store: () => ({ syncRuns: { latest: async () => m.last } }) }));
vi.mock("@/lib/access", () => ({
  isSuperAdmin: async () => false,
  orgSyncs: async () => true,
  syncTablesForOrg: async () => ["purchase_orders", "work_orders"],
}));
vi.mock("@/lib/sync", () => ({ syncOrg: m.syncOrg }));
vi.mock("@/lib/syncTrigger", () => ({ asyncSyncEnabled: () => m.enabled, startOrgSync: m.startOrgSync }));

const { POST } = await import("./route");
const post = (body?: unknown) => POST(new Request("http://localhost/api/sync", { method: "POST", ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }));
const s = (orgId: string): Session => ({ userId: "u1", orgId, homeOrgId: orgId, email: "pat@acme.com", name: "Pat" });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const run = (status: string, startedMinAgo: number, finishedMinAgo: number | null = null): SyncRun =>
  ({ id: 1, status, started_at: ago(startedMinAgo), finished_at: finishedMinAgo == null ? null : ago(finishedMinAgo), error: null });

beforeEach(() => {
  m.session = null;
  m.last = null;
  m.enabled = true;
  m.startOrgSync.mockClear();
  m.syncOrg.mockClear();
});

describe("POST /api/sync with the sync function", () => {
  it("401 when signed out; nothing starts", async () => {
    expect((await post()).status).toBe(401);
    expect(m.startOrgSync).not.toHaveBeenCalled();
  });

  it("202: starts the function for the session's org only, never syncs inline", async () => {
    m.session = s("orgA");
    m.last = run("ok", 60, 59);
    const res = await post();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ started: true });
    expect(m.startOrgSync).toHaveBeenCalledWith("orgA", { includeDrafts: false });
    expect(m.syncOrg).not.toHaveBeenCalled();
  });

  it("synced less than 15 minutes ago: asks to confirm (with the last sync time); starts once confirmed", async () => {
    m.session = s("orgA");
    m.last = run("ok", 5, 4);
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ needsConfirm: true, lastSyncAt: m.last.finished_at });
    expect(m.startOrgSync).not.toHaveBeenCalled();
    expect((await post({ confirm: true })).status).toBe(202);
    expect(m.startOrgSync).toHaveBeenCalledTimes(1);
  });

  it("a sync running right now: refused even when confirmed (never two at once)", async () => {
    m.session = s("orgA");
    m.last = run("running", 1);
    const res = await post({ confirm: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ running: true });
    expect(m.startOrgSync).not.toHaveBeenCalled();
  });

  it("a run stuck 'running' for over 20 minutes (killed) doesn't block a new sync", async () => {
    m.session = s("orgA");
    m.last = run("running", 25);
    expect((await post()).status).toBe(202);
  });

  it("first sync ever: no confirmation", async () => {
    m.session = s("orgA");
    expect((await post()).status).toBe(202);
  });

  it("502 with a customer-friendly message if the function can't be started", async () => {
    m.session = s("orgA");
    m.startOrgSync.mockRejectedValueOnce(new Error("401 user_unauthorized"));
    const res = await post();
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("Couldn't start the sync. Please try again later.");
  });

  it("without the function (Vercel, local dev) it still syncs inline", async () => {
    m.session = s("orgA");
    m.enabled = false;
    const res = await post();
    expect(res.status).toBe(200);
    expect(m.syncOrg).toHaveBeenCalledWith("orgA", { tables: ["purchase_orders", "work_orders"] });
  });
});
