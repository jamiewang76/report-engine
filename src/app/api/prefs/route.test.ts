import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Session } from "@/lib/auth/session";

let current: Session | null = null;
const set = vi.fn(async () => {});
vi.mock("@/lib/auth/session", () => ({ getSession: async () => current }));
vi.mock("@/lib/store", () => ({ store: () => ({ prefs: { set } }) }));

const { POST } = await import("./route");
const post = (body: unknown) => POST(new NextRequest("https://app.example/api/prefs", { method: "POST", body: JSON.stringify(body) }));
const user: Session = { userId: "u1", orgId: "o1", homeOrgId: "o1", email: null, name: "U" };

beforeEach(() => { current = null; set.mockClear(); });

describe("POST /api/prefs", () => {
  it("401 when signed out", async () => {
    expect((await post({ key: "welcome.dismissed", value: true })).status).toBe(401);
    expect(set).not.toHaveBeenCalled();
  });
  it("saves the user's own setting for their current company (never from the request)", async () => {
    current = user;
    expect((await post({ key: "welcome.dismissed", value: true, orgId: "other", userId: "someone" })).status).toBe(200);
    expect(set).toHaveBeenCalledWith("o1", "u1", "welcome.dismissed", true);
  });
  it("only known settings, with the right kind of value", async () => {
    current = user;
    expect((await post({ key: "is_admin", value: true })).status).toBe(400);
    expect((await post({ key: "welcome.dismissed", value: "yes" })).status).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });
});
