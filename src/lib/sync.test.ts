import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/store", () => ({ store: () => ({}) }));
vi.mock("@/lib/crm/connection", () => ({ clientForOrg: async () => ({}) }));

const { INVOICE_REFRESH_CAP, invoiceRow, invoicesNeedingDetail, money, pick, purchaseOrderRow, workOrderRow } = await import("./sync");

describe("CRM money is integer cents", () => {
  it("converts cents to dollars exactly; null stays null", () => {
    expect(money(17781990)).toBe(177819.9);
    expect(money(1)).toBe(0.01);
    expect(money(-2550)).toBe(-25.5);
    expect([money(null), money(""), money("abc")]).toEqual([null, null, null]);
  });
});

describe("sync invoiceRow", () => {
  const summary = { id: "inv1", number: "INV-1", amount: 10000, preTaxTotal: 9000, paidAmount: 1000, status: "Approved", accountName: "Acme Builders", dealName: "Riverside Lofts", dealJobNumber: "101", createdOn: "2026-01-01" };

  it("fills customer and job names from the list item; money in dollars; new tax/deposit fields", () => {
    const r = invoiceRow(summary, {
      ...summary, accountName: null, dealName: null, dealJobNumber: null, dealId: "d1", retainageAmount: 500, taxAmount: 1000,
      taxName: "CA Sales Tax", taxRate: 8.25, isDeposit: false, depositInvoicedAmount: 2500, sovId: "s1", lastUpdatedOn: "2026-03-01T10:00:00Z",
    } as never);
    expect(r).toMatchObject({
      id: "inv1", deal_id: "d1", account_name: "Acme Builders", deal_name: "Riverside Lofts", job_number: "101",
      amount: 100, pre_tax_total: 90, tax_amount: 10, paid_amount: 10, retainage_amount: 5, deposit_invoiced_amount: 25,
      tax_name: "CA Sales Tax", tax_rate: 8.25, sov_id: "s1", last_updated_on: "2026-03-01T10:00:00Z",
    });
  });

  it("accepts nested shapes (account.name, deal.id)", () => {
    const detail = { id: "inv2", number: "INV-2", amount: 5000, preTaxTotal: 5000, paidAmount: 0, status: "Sent", createdOn: "x", account: { id: "a", name: "Beacon" }, deal: { id: "d2", name: "Harbor", jobNumber: "102" } } as never;
    expect(invoiceRow(undefined, detail)).toMatchObject({ account_name: "Beacon", deal_id: "d2", deal_name: "Harbor", job_number: "102", amount: 50 });
  });

  it("pick returns the first non-empty path", () => {
    expect(pick({ a: "", b: { c: "x" } }, "a", "b.c")).toBe("x");
    expect(pick({}, "a.b")).toBeNull();
  });
});

describe("invoicesNeedingDetail", () => {
  const li = (o: Record<string, unknown>) => ({ id: "i", number: "1", amount: 1000, preTaxTotal: 1000, paidAmount: 1000, status: "Paid", createdOn: "x", lastUpdatedOn: "2026-01-01T00:00:00Z", ...o }) as never;
  const cached = (o: Record<string, unknown> = {}) => ({ id: "i", paid_amount: 10, retainage_amount: 0, last_updated_on: "2026-01-01T00:00:00+00:00", ...o });

  it("skips a paid, unchanged invoice; refetches new, open, paid-changed, edited or retainage ones", () => {
    expect(invoicesNeedingDetail([li({})], [cached()])).toHaveLength(0);
    expect(invoicesNeedingDetail([li({})], [])).toHaveLength(1); // new
    expect(invoicesNeedingDetail([li({ paidAmount: 500 })], [cached({ paid_amount: 5 })])).toHaveLength(1); // open
    expect(invoicesNeedingDetail([li({})], [cached({ paid_amount: 9 })])).toHaveLength(1); // payment changed
    expect(invoicesNeedingDetail([li({ lastUpdatedOn: "2026-02-01T00:00:00Z" })], [cached()])).toHaveLength(1); // edited
    expect(invoicesNeedingDetail([li({})], [cached({ last_updated_on: null })])).toHaveLength(1); // never stored
    expect(invoicesNeedingDetail([li({})], [cached({ retainage_amount: 5 })])).toHaveLength(1); // retainage
  });

  it("full pass: also re-reads paid, unedited invoices not read for 6 days, oldest first, capped", () => {
    const now = Date.parse("2026-12-20T09:00:00Z");
    const daysAgo = (d: number) => new Date(now - d * 86400_000).toISOString();
    expect(invoicesNeedingDetail([li({})], [cached({ synced_at: daysAgo(30) })], { now })).toHaveLength(1); // stale name fix
    expect(invoicesNeedingDetail([li({})], [cached({ synced_at: daysAgo(2) })], { now })).toHaveLength(0); // read recently
    expect(invoicesNeedingDetail([li({})], [cached({ synced_at: daysAgo(30) })])).toHaveLength(0); // incremental: never
    const n = INVOICE_REFRESH_CAP + 50;
    const list = Array.from({ length: n }, (_, k) => li({ id: `i${k}` }));
    const rows = Array.from({ length: n }, (_, k) => cached({ id: `i${k}`, synced_at: daysAgo(10 + k) })); // higher k = older
    const got = invoicesNeedingDetail([...list, li({ id: "new" })], rows, { now });
    expect(got).toHaveLength(INVOICE_REFRESH_CAP + 1); // the new one + the cap
    expect(got[0].id).toBe("new");
    expect(got[1].id).toBe(`i${n - 1}`); // oldest first
    expect(got.some((i) => i.id === "i0")).toBe(false); // newest of the stale ones waits for next week
  });
});

describe("purchase order / work order rows", () => {
  it("PO list item -> row (cents to dollars, order date, vendor, job)", () => {
    expect(purchaseOrderRow({ id: "p1", number: "PO-1", status: "Approved", category: "Material", vendorId: "v1", vendorName: "Shaw", vendorRefNumber: "R9", dealName: "Harbor", dealJobNumber: "102", orderDateTime: "2026-03-05T17:00:00Z", amount: 108250, preTaxTotal: 100000, lastUpdatedOn: "2026-03-06T00:00:00Z" }))
      .toMatchObject({ id: "p1", number: "PO-1", status: "Approved", vendor_name: "Shaw", job_number: "102", deal_name: "Harbor", order_date: "2026-03-05T17:00:00Z", amount: 1082.5, pre_tax_total: 1000 });
  });

  it("WO list item -> row (contractor name, order/start dates)", () => {
    expect(workOrderRow({ id: "w1", number: "WO-1", status: "Approved", type: "Install", contractorName: "Rivera Install", installerType: "Subcontractor", dealName: "Harbor", dealJobNumber: "102", orderDate: "2026-03-07", startDateTime: "2026-03-10T15:00:00Z", amount: 50000, preTaxTotal: 50000 }))
      .toMatchObject({ contractor_name: "Rivera Install", installer_type: "Subcontractor", order_date: "2026-03-07", start_date_time: "2026-03-10T15:00:00Z", pre_tax_total: 500 });
    expect(workOrderRow({ id: "w2", contractor: { businessName: "Acme Floors" } }).contractor_name).toBe("Acme Floors");
  });
});

describe("B0: bid / quote / change order rows (synthetic records)", async () => {
  const { bidRow, quoteRow, changeOrderRow } = await import("./sync");
  it("bids: cents to dollars, job from the nested deal, bulky nested records left out of raw", () => {
    const r = bidRow({
      id: "b1", number: "B-100", title: "Lobby", status: "Sent", dealId: "d1", deal: { id: "d1", name: "Harbor", jobNumber: "102" },
      account: { name: "Acme GC", addresses: [{}] }, contact: { firstName: "Pat", lastName: "Lee" }, ownerName: "Sam",
      estimateDate: "2026-03-01", expiredDate: "2026-04-01", totalAmount: 1234567, preTaxTotal: 1150000, profitAmount: 230000,
      materialsAmount: 800000, laborAmount: 350000, isInactive: false, worksheet: { big: true },
    });
    expect(r).toMatchObject({ id: "b1", number: "B-100", deal_id: "d1", deal_name: "Harbor", job_number: "102", account_name: "Acme GC",
      contact_name: "Pat Lee", amount: 12345.67, pre_tax_total: 11500, profit: 2300, materials: 8000, labor: 3500, is_inactive: false });
    expect(Object.keys(r.raw)).not.toEqual(expect.arrayContaining(["account"]));
    expect(r.raw).not.toHaveProperty("contact");
    expect(r.raw).not.toHaveProperty("worksheet");
  });
  it("quotes: no job id in the list, the job number links it; company name is the account", () => {
    const r = quoteRow({ id: "q1", number: "Q-7", status: "Accepted", dealName: "Harbor", dealJobNumber: "102", companyName: "Acme GC",
      contactName: "Pat Lee", ownerName: "Sam", amount: 50000, preTaxTotal: 46000, estimateDate: "2026-03-02" });
    expect(r).toMatchObject({ deal_id: null, job_number: "102", account_name: "Acme GC", amount: 500, pre_tax_total: 460, estimate_date: "2026-03-02" });
  });
  it("change orders: total is the amount, date kept, items left out of raw", () => {
    const r = changeOrderRow({ id: "c1", number: "CO-3", title: "Extra tile", status: "Approved", date: "2026-03-05", dealName: "Harbor",
      dealJobNumber: "102", total: 21600, preTaxTotal: 20000, items: [{ a: 1 }] });
    expect(r).toMatchObject({ co_date: "2026-03-05", job_number: "102", amount: 216, pre_tax_total: 200, deal_id: null });
    expect(r.raw).not.toHaveProperty("items");
  });
  it("change orders: Number as in the CRM, per job (CO #3), with the title after it when there is one", () => {
    expect(changeOrderRow({ id: "c1", number: "XX-00000012", jobSpecificNumber: "3", title: " Extra tile " }).number).toBe("CO #3 - Extra tile");
    expect(changeOrderRow({ id: "c2", jobSpecificNumber: 1, title: "" }).number).toBe("CO #1");
    expect(changeOrderRow({ id: "c3", number: "XX-00000013" }).number).toBe("XX-00000013"); // no per-job number: the CRM's
    expect(changeOrderRow({ id: "c4", jobSpecificNumber: "12.1", title: "Base" }).number).toBe("CO #12.1 - Base"); // sub-numbers too
    expect(changeOrderRow({ id: "c5", jobSpecificNumber: "Internal CO", title: "Base" }).number).toBe("Internal CO - Base"); // words keep their words
  });
  it("empty money stays empty (not $0)", () => {
    expect(bidRow({ id: "b2" })).toMatchObject({ amount: null, profit: null, materials: null });
  });
});
