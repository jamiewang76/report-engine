/**
 * Companies that don't use every CRM document type must still sync: an unused type lists empty, answers with an empty
 * body (Provincial Tiles' /api/ChangeOrders, 2026-12-21) or a 403/404 (module not available). Fake store + fake CRM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.CRM_API_BASE = "https://crm.example";

type Row = Record<string, unknown> & { id: string };
const tables = new Map<string, Map<string, Row>>();
const runs: { status: string; error?: string }[] = [];
const fakeStore = {
  cache: () => ({
    upsert: async (t: string, rows: Row[]) => { const m = tables.get(t) ?? new Map(); for (const r of rows) m.set(String(r.id), r); tables.set(t, m); },
    selectAll: async (t: string) => [...(tables.get(t)?.values() ?? [])],
    deleteIds: async (t: string, ids: string[]) => { for (const id of ids) tables.get(t)?.delete(id); },
  }),
  syncRuns: {
    lastOkStartedAt: async () => null,
    start: async () => runs.push({ status: "running" }) - 1,
    finish: async (id: number, r: { status: string; error?: string }) => { runs[id] = r; },
  },
};
vi.mock("@/lib/store", () => ({ store: () => fakeStore }));
vi.mock("@/lib/access", () => ({ builderEnabled: () => false }));
vi.mock("@/lib/crm/connection", async () => {
  const { CrmClient } = await import("@/lib/crm/client");
  return { clientForOrg: async () => new CrmClient("t") };
});
const { syncOrgSteps } = await import("./sync");

const ALL = ["purchase_orders", "work_orders", "bids", "quotes", "change_orders"];
const page = (data: unknown[]) => new Response(JSON.stringify({ data, pageCount: 1 }));

/** CRM fake: path -> response factory; anything not listed answers an empty page. */
function crm(routes: Record<string, () => Response>) {
  vi.stubGlobal("fetch", vi.fn(async (url: URL) => (routes[url.pathname] ?? (() => page([])))()));
}

beforeEach(() => { tables.clear(); runs.length = 0; });
afterEach(() => vi.unstubAllGlobals());

describe("sync with document types the company doesn't use", () => {
  it("a company with no documents at all syncs ok (empty pages and empty bodies)", async () => {
    crm({ "/api/ChangeOrders": () => new Response(""), "/api/Quotes": () => new Response(null, { status: 204 }) });
    const r = await syncOrgSteps("o1", { tables: ALL });
    expect(r.status).toBe("ok");
    expect(r.progress.done).toEqual(["deals", "invoices", ...ALL]);
    expect(runs).toEqual([expect.objectContaining({ status: "ok" })]);
  });

  it("jobs and bids sync while change orders come back empty", async () => {
    crm({
      "/api/Deals": () => page([{ id: "d1" }]),
      "/api/Deals/d1": () => new Response(JSON.stringify({ id: "d1", name: "Job 1" })),
      "/api/Bids": () => page([{ id: "b1", amount: 1000 }]),
      "/api/ChangeOrders": () => new Response(""),
    });
    const r = await syncOrgSteps("o1", { tables: ALL });
    expect(r.status).toBe("ok");
    expect(tables.get("deals")?.size).toBe(1);
    expect(tables.get("bids")?.size).toBe(1);
    expect(r.counts.change_orders).toEqual({ listed: 0, removed: 0 });
  });

  it("an empty list never wipes records already cached", async () => {
    tables.set("work_orders", new Map([["w1", { id: "w1" }]]));
    crm({ "/api/WorkOrders": () => new Response("") });
    await syncOrgSteps("o1", { tables: ALL });
    expect(tables.get("work_orders")?.size).toBe(1);
  });

  it("a 404/403 on a document list skips that type, keeps its cache, and finishes the rest", async () => {
    tables.set("quotes", new Map([["q1", { id: "q1" }]]));
    crm({
      "/api/Quotes": () => new Response("not found", { status: 404 }),
      "/api/Invoices": () => new Response("forbidden", { status: 403 }),
      "/api/Bids": () => page([{ id: "b1" }]),
    });
    const r = await syncOrgSteps("o1", { tables: ALL });
    expect(r.status).toBe("ok");
    expect(r.counts.quotes).toMatchObject({ listed: 0, skipped: expect.any(String) });
    expect(r.counts.invoices).toMatchObject({ skipped: expect.any(String) });
    expect(tables.get("quotes")?.size).toBe(1);
    expect(tables.get("bids")?.size).toBe(1);
  });

  it("a 401 (bad token) or a Jobs error still fails the sync", async () => {
    crm({ "/api/Bids": () => new Response("unauthorized", { status: 401 }) });
    await expect(syncOrgSteps("o1", { tables: ALL })).rejects.toThrow("CRM 401");
    crm({ "/api/Deals": () => new Response("forbidden", { status: 403 }) });
    await expect(syncOrgSteps("o1", { tables: ALL })).rejects.toThrow("CRM 403");
    expect(runs.map((r) => r.status)).toEqual(["error", "error"]);
  });
});

describe("detail errors name the record", () => {
  it("an invoice whose detail keeps failing is named by its number", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    crm({
      "/api/Invoices": () => page([{ id: "x1", number: "INV-1042", amount: 100, preTaxTotal: 100, paidAmount: 0, status: "Sent", createdOn: "2026-01-01" }]),
      "/api/Invoices/x1": () => new Response("boom", { status: 500 }),
    });
    const run = expect(syncOrgSteps("o1", {})).rejects.toThrow("CRM retries exhausted for /api/Invoices/x1 (Invoice INV-1042)");
    await vi.runAllTimersAsync();
    await run;
    vi.useRealTimers();
  });
});
