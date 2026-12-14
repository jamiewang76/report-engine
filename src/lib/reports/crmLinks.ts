/**
 * Deep links back to MeasureSquare CRM (opened in a new tab). Formats confirmed by Jamie (2026-11-25, 2026-12-14):
 *   Job:            https://crm.measuresquare.com/crm/sales/deals/{dealId}
 *   Invoice:        https://crm.measuresquare.com/crm/sales/invoices/{invoiceId}
 *   Purchase order: https://crm.measuresquare.com/crm/purchases/purchaseOrders/{poId}
 *   Work order:     https://crm.measuresquare.com/crm/installations/workOrders/{woId}
 *   Bid:            https://crm.measuresquare.com/crm/sales/bids/{bidId}
 *   Quote:          https://crm.measuresquare.com/crm/sales/quotes/{quoteId}
 *   Change order:   https://crm.measuresquare.com/crm/sales/changeOrders/{coId}?dealId={dealId}
 * Record links fall back to the job only when the record id is missing.
 */
export const CRM_WEB = "https://crm.measuresquare.com";

const link = (path: string, id: string | null | undefined) => (id ? `${CRM_WEB}${path}/${encodeURIComponent(id)}` : null);

export const jobUrl = (dealId: string | null | undefined) => link("/crm/sales/deals", dealId);

export const invoiceUrl = (invoiceId: string | null | undefined, dealId?: string | null) => link("/crm/sales/invoices", invoiceId) ?? jobUrl(dealId);

export const purchaseOrderUrl = (poId: string | null | undefined, dealId?: string | null) => link("/crm/purchases/purchaseOrders", poId) ?? jobUrl(dealId);

export const workOrderUrl = (woId: string | null | undefined, dealId?: string | null) => link("/crm/installations/workOrders", woId) ?? jobUrl(dealId);

export const bidUrl = (bidId: string | null | undefined, dealId?: string | null) => link("/crm/sales/bids", bidId) ?? jobUrl(dealId);

export const quoteUrl = (quoteId: string | null | undefined, dealId?: string | null) => link("/crm/sales/quotes", quoteId) ?? jobUrl(dealId);

/** The CRM's change order page takes the job id as a query parameter. */
export const changeOrderUrl = (coId: string | null | undefined, dealId?: string | null) => {
  const u = link("/crm/sales/changeOrders", coId);
  if (!u) return jobUrl(dealId);
  return dealId ? `${u}?dealId=${encodeURIComponent(dealId)}` : u;
};
