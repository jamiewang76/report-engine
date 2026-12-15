import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/auth/session";

/** POST /api/sync on the Appwrite Site (A6): checks, then starts the re-sync function in the background (202). */

const m = vi.hoisted(() => ({
  session: null as Session | null,
  recent: false,
  enabled: true,
  startOrgSync: vi.fn(async (_orgId: string, _opts: { includeDrafts: boolean }) => "exec1"),
  syncOrg: vi.fn(async () => ({ deals: 1 })),
}));

vi.mock("@/lib/auth/session", () => ({ getSession: async () => m.session }));
vi.mock("@/lib/store", () => ({ store: () => ({ syncRuns: { startedSince: async () => m.recent } }) }));
vi.mock("@/lib/access", () => ({
  isSuperAdmin: async () => false,
  orgSyncs: async () => true,
  syncTablesForOrg: async () => ["purchase_orders", "work_orders"],
}));
vi.mock("@/lib/sync", () => ({ syncOrg: m.syncOrg }));
vi.mock("@/lib/syncTrigger", () => ({ asyncSyncEnabled: () => m.enabled, startOrgSync: m.startOrgSync }));

const { POST } = await import("./route");
const s = (orgId: string): Session => ({ userId: "u1", orgId, homeOrgId: orgId, email: "pat@acme.com", name: "Pat" });

beforeEach(() => {
  m.session = null;
  m.recent = false;
  m.enabled = true;
  m.startOrgSync.mockClear();
  m.syncOrg.mockClear();
});

describe("POST /api/sync with the sync function", () => {
  it("401 when signed out; nothing starts", async () => {
    expect((await POST()).status).toBe(401);
    expect(m.startOrgSync).not.toHaveBeenCalled();
  });

  it("202: starts the function for the session's org only, never syncs inline", async () => {
    m.session = s("orgA");
    const res = await POST();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ started: true });
    expect(m.startOrgSync).toHaveBeenCalledWith("orgA", { includeDrafts: false });
    expect(m.syncOrg).not.toHaveBeenCalled();
  });

  it("429 within 15 minutes of the last sync; nothing starts", async () => {
    m.session = s("orgA");
    m.recent = true;
    expect((await POST()).status).toBe(429);
    expect(m.startOrgSync).not.toHaveBeenCalled();
  });

  it("502 with a customer-friendly message if the function can't be started", async () => {
    m.session = s("orgA");
    m.startOrgSync.mockRejectedValueOnce(new Error("401 user_unauthorized"));
    const res = await POST();
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("Couldn't start the sync. Please try again later.");
  });

  it("without the function (Vercel, local dev) it still syncs inline", async () => {
    m.session = s("orgA");
    m.enabled = false;
    const res = await POST();
    expect(res.status).toBe(200);
    expect(m.syncOrg).toHaveBeenCalledWith("orgA", { tables: ["purchase_orders", "work_orders"] });
  });
});
