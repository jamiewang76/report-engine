import { describe, expect, it } from "vitest";
import { bidUrl, changeOrderUrl, invoiceUrl, jobUrl, purchaseOrderUrl, quoteUrl, workOrderUrl } from "./crmLinks";

/** Formats from Jamie's sample links (2026-12-14). */
describe("CRM links", () => {
  const C = "https://crm.measuresquare.com/crm";
  it("each record type opens its own page", () => {
    expect(jobUrl("68d578019740d39c52664445")).toBe(`${C}/sales/deals/68d578019740d39c52664445`);
    expect(invoiceUrl("6b0efee22910ae829551768e")).toBe(`${C}/sales/invoices/6b0efee22910ae829551768e`);
    expect(purchaseOrderUrl("6b10a1612910ae829554eaf1")).toBe(`${C}/purchases/purchaseOrders/6b10a1612910ae829554eaf1`);
    expect(workOrderUrl("6b1c52af11020fc2017bf2ab")).toBe(`${C}/installations/workOrders/6b1c52af11020fc2017bf2ab`);
    expect(bidUrl("6b1c4d5111020fc2017be364")).toBe(`${C}/sales/bids/6b1c4d5111020fc2017be364`);
    expect(quoteUrl("6b0efd562910ae82955173c3")).toBe(`${C}/sales/quotes/6b0efd562910ae82955173c3`);
    expect(changeOrderUrl("6b05b2f96c04c3e0762e0813", "68d578019740d39c52664445")).toBe(`${C}/sales/changeOrders/6b05b2f96c04c3e0762e0813?dealId=68d578019740d39c52664445`);
  });
  it("no record id: the job, else nothing; ids are URL-encoded", () => {
    expect(workOrderUrl(null, "d1")).toBe(`${C}/sales/deals/d1`);
    expect(changeOrderUrl("", "d1")).toBe(`${C}/sales/deals/d1`);
    expect(changeOrderUrl("co1")).toBe(`${C}/sales/changeOrders/co1`);
    expect(bidUrl(null)).toBeNull();
    expect(quoteUrl("a/b?c")).toBe(`${C}/sales/quotes/a%2Fb%3Fc`);
  });
});
