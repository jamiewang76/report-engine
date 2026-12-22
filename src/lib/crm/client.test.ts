import { afterEach, describe, expect, it, vi } from "vitest";

process.env.CRM_API_BASE = "https://crm.example";
const { CrmClient } = await import("./client");

afterEach(() => vi.unstubAllGlobals());

describe("CrmClient", () => {
  it("treats an empty list response as no records (e.g. /api/ChangeOrders for a company without any)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 200 })));
    expect(await new CrmClient("t").all("/api/ChangeOrders")).toEqual([]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    expect(await new CrmClient("t").all("/api/ChangeOrders")).toEqual([]);
  });

  it("still pages through normal list responses", async () => {
    const page = (data: unknown[], pageCount: number) => new Response(JSON.stringify({ data, pageCount }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page([{ id: 1 }], 2)).mockResolvedValueOnce(page([{ id: 2 }], 2)));
    expect(await new CrmClient("t").all("/api/Bids")).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("get() fails clearly on an empty body where a record is expected", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 200 })));
    await expect(new CrmClient("t").get("/api/Invoices/x")).rejects.toThrow("CRM empty response for /api/Invoices/x");
  });
});
