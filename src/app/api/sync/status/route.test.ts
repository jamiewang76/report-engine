import { describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/auth/session";

const m = vi.hoisted(() => ({ session: null as Session | null, asked: [] as string[] }));
vi.mock("@/lib/auth/session", () => ({ getSession: async () => m.session }));
vi.mock("@/lib/orgs", () => ({ dataStatus: async (orgId: string) => { m.asked.push(orgId); return { lastRefreshedAt: "2026-12-15T19:24:54+00:00", running: false, lastError: null }; } }));
const { GET } = await import("./route");

describe("GET /api/sync/status", () => {
  it("401 signed out; never cached", async () => {
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(m.asked).toEqual([]);
  });

  it("the session's own org status only, never cached", async () => {
    m.session = { userId: "u1", orgId: "orgA", homeOrgId: "orgA", email: null, name: "Pat" };
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lastRefreshedAt: "2026-12-15T19:24:54+00:00", running: false, lastError: null });
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(m.asked).toEqual(["orgA"]);
  });
});
