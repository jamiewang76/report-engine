import { describe, expect, it } from "vitest";
import { classifyStatus, StatusTally } from "./statuses";

describe("shared status rules (A7)", () => {
  it("maps the statuses found unrecognized in the test org's activity log", () => {
    // Invoices "Billed" and "Partial Paid" → counted (approved and later).
    expect(["Billed", "Partial Paid", "Partially Paid"].map((s) => classifyStatus("invoice", s))).toEqual(["counted", "counted", "counted"]);
    // POs "Paid" and "Viewed" (and "Partially Paid") → committed.
    expect(["Paid", "Viewed", "Partially Paid"].map((s) => classifyStatus("po", s))).toEqual(["counted", "counted", "counted"]);
    // WOs "Sent" and "Viewed" → committed.
    expect(["Sent", "Viewed"].map((s) => classifyStatus("wo", s))).toEqual(["counted", "counted"]);
  });

  it("every status cached for the test org is now classified (invoice \"Deposit\" counted, per Jamie)", () => {
    const seen = {
      invoice: ["Draft", "Paid", "Approved", "Partial Paid", "Sent", "Viewed", "Billed", "Deposit"],
      po: ["Draft", "Approved", "Sent", "Viewed", "Paid", "Partially Paid"],
      wo: ["Draft", "Approved", "Sent", "Completed", "Viewed", "Declined"],
    } as const;
    for (const [kind, list] of Object.entries(seen)) for (const s of list) expect(classifyStatus(kind as "invoice", s), `${kind} ${s}`).not.toBe("unknown");
    expect(classifyStatus("invoice", "Deposit")).toBe("counted");
  });

  it("drafts, declined and cancelled stay excluded; empty counts as excluded, not unknown", () => {
    expect(["Draft", "Declined", "Cancelled", ""].map((s) => classifyStatus("wo", s))).toEqual(["excluded", "excluded", "excluded", "excluded"]);
    expect(classifyStatus("po", null)).toBe("excluded");
  });

  it("StatusTally counts unknown statuses per kind and describes them; nothing unknown → null", () => {
    const t = new StatusTally();
    expect([t.counts("invoice", "Paid"), t.counts("invoice", "Mystery"), t.counts("invoice", "Mystery"), t.counts("wo", "Mystery"), t.counts("po", "Draft")])
      .toEqual([true, false, false, false, false]);
    expect(t.any).toBe(true);
    expect(t.toJSON()).toEqual({ invoice: { Mystery: 2 }, wo: { Mystery: 1 } });
    expect(t.describe()).toBe('Invoices: "Mystery" (2); Work orders: "Mystery" (1)');
    const none = new StatusTally();
    none.counts("po", "Approved");
    expect([none.any, none.toJSON(), none.describe()]).toEqual([false, null, ""]);
  });
});
