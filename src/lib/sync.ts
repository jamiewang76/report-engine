import { store } from "@/lib/store";
import { clientForOrg } from "@/lib/crm/connection";
import { mapLimit, type CrmClient } from "@/lib/crm/client";
import type { CacheTable } from "@/lib/store";
import type { DealDetail, DealListItem, InvoiceDetail, InvoiceSummary } from "@/lib/crm/types";

const CONCURRENCY = 4; // per-org parallel detail calls; keep low to be kind to crm11api

const n = (v: unknown) => (v == null || v === "" ? null : Number(v));
/**
 * CRM money is integer CENTS (swagger: int64 amount/preTaxTotal/taxAmount/...). Cache dollars.
 * Rates/percents (taxRate, retainagePercent, winProbability) are doubles and are NOT money: use n().
 */
export const money = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)) / 100);
const name = (v: unknown) => (v && typeof v === "object" && "name" in v ? String((v as { name: unknown }).name) : null);
/** Payment terms may come as text ("Net 30") or as a lookup object ({ id, name }). Not in the swagger InvoiceDto. */
const termText = (v: unknown) => (v == null || v === "" ? null : typeof v === "object" ? name(v) : String(v));

/** First non-empty value among candidate paths ("a.b") of a CRM record; tolerant of DTO shape differences. */
export function pick(o: Record<string, unknown>, ...paths: string[]): unknown {
  for (const path of paths) {
    let v: unknown = o;
    for (const k of path.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
    if (v != null && v !== "") return v;
  }
  return null;
}
const str = (v: unknown) => (v == null || v === "" ? null : typeof v === "object" ? name(v) : String(v));
/** Person/company display name from a CRM contact-like object (businessName/displayName/first+last). */
const personName = (v: unknown): string | null => {
  if (!v || typeof v !== "object") return str(v);
  const o = v as Record<string, unknown>;
  return str(o.businessName) ?? str(o.displayName) ?? ([o.firstName, o.lastName].filter(Boolean).join(" ") || null);
};
const now = () => new Date().toISOString();

/** Merge a list item with its detail: detail wins, the list item fills what the detail lacks. */
const merge = (summary: object | undefined, detail: object) =>
  ({ ...(summary ?? {}), ...Object.fromEntries(Object.entries(detail).filter(([, v]) => v != null && v !== "")) }) as Record<string, unknown>;

/** Invoice list item + detail -> cache row (the list carries customer/job names; the detail carries tax, deposit, ids). */
export function invoiceRow(summary: InvoiceSummary | undefined, detail: InvoiceDetail) {
  const i = merge(summary, detail);
  return {
    id: String(i.id),
    deal_id: str(pick(i, "dealId", "deal.id")),
    number: String(i.number ?? ""),
    deal_name: str(pick(i, "dealName", "deal.name")),
    job_number: str(pick(i, "dealJobNumber", "jobNumber", "deal.jobNumber")),
    account_name: str(pick(i, "accountName", "account.name", "customerName", "customer.name")),
    status: String(i.status ?? ""),
    invoice_date: str(pick(i, "date", "invoiceDate")),
    due_date: str(pick(i, "dueDate")),
    amount: money(pick(i, "amount", "total")),
    pre_tax_total: money(pick(i, "preTaxTotal")),
    tax_amount: money(pick(i, "taxAmount")),
    paid_amount: money(pick(i, "paidAmount")),
    credit_applied: money(pick(i, "appliedCreditNoteAmount")),
    retainage_amount: money(pick(i, "retainageAmount")),
    retainage_due_date: str(pick(i, "retainageDueDate")),
    payment_term: termText(pick(i, "paymentTerm", "paymentTerms", "paymentTermName")),
    is_deposit: (i.isDeposit as boolean | undefined) ?? null,
    deposit_invoiced_amount: money(pick(i, "depositInvoicedAmount")),
    tax_name: str(pick(i, "taxName", "defaultTax.name")),
    tax_rate: n(pick(i, "taxRate")),
    sov_id: str(pick(i, "sovId")),
    bid_id: str(pick(i, "bidId")),
    change_order_id: str(pick(i, "changeOrderId")),
    last_updated_on: str(pick(i, "lastUpdatedOn")),
    raw: i,
    synced_at: now(),
  };
}

/** Purchase order list item (GET /api/PurchaseOrders) -> cache row. The list carries every field the reports need. */
export function purchaseOrderRow(p: Record<string, unknown>) {
  return {
    id: String(p.id),
    number: str(p.number),
    status: str(p.status),
    category: str(p.category),
    vendor_id: str(pick(p, "vendorId", "vendor.id")),
    vendor_name: str(p.vendorName) ?? personName(p.vendor),
    vendor_ref_number: str(p.vendorRefNumber),
    deal_id: str(pick(p, "dealId", "deal.id")),
    deal_name: str(pick(p, "dealName", "deal.name")),
    job_number: str(pick(p, "dealJobNumber", "deal.jobNumber")),
    account_name: str(pick(p, "accountName", "account.name")),
    owner_name: str(p.ownerName),
    order_date: str(pick(p, "orderDateTime", "rawOrderDateTime")),
    ship_date: str(p.shipDate),
    po_date: str(p.date),
    amount: money(p.amount),
    pre_tax_total: money(p.preTaxTotal),
    created_on: str(p.createdOn),
    last_updated_on: str(p.lastUpdatedOn),
    raw: p,
    synced_at: now(),
  };
}

/** Work order list item (GET /api/WorkOrders) -> cache row. */
export function workOrderRow(w: Record<string, unknown>) {
  return {
    id: String(w.id),
    number: str(w.number),
    status: str(w.status),
    type: str(w.type),
    contractor_id: str(pick(w, "contractorId", "contractor.id", "installerId")),
    contractor_name: str(w.contractorName) ?? personName(w.contractor) ?? personName(w.installer),
    installer_type: str(pick(w, "installerType", "installer.type")),
    deal_id: str(pick(w, "dealId", "deal.id")),
    deal_name: str(pick(w, "dealName", "deal.name")),
    job_number: str(pick(w, "dealJobNumber", "deal.jobNumber")),
    account_name: str(pick(w, "accountName", "account.name")),
    owner_name: str(w.ownerName),
    order_date: str(w.orderDate),
    start_date_time: str(w.startDateTime),
    end_date_time: str(w.endDateTime),
    amount: money(w.amount),
    pre_tax_total: money(w.preTaxTotal),
    created_on: str(w.createdOn),
    last_updated_on: str(w.lastUpdatedOn),
    raw: w,
    synced_at: now(),
  };
}

async function upsertAll(orgId: string, table: CacheTable, rows: Record<string, unknown>[]) {
  await store().cache(orgId).upsert(table, rows); // chunked by the store
}

/**
 * Remove cached rows the CRM no longer lists (deleted records). Only after a complete, non-empty list; an empty list is
 * treated as suspicious (API hiccup) and never wipes the cache.
 */
async function pruneMissing(orgId: string, table: CacheTable, listedIds: string[]) {
  if (!listedIds.length) return 0;
  const listed = new Set(listedIds);
  const cached = await store().cache(orgId).selectAll<{ id: string }>(table, "id");
  const gone = cached.map((r) => r.id).filter((id) => !listed.has(id));
  if (gone.length) await store().cache(orgId).deleteIds(table, gone);
  return gone.length;
}

/** Deals: list filtered by UpdatedStart (incremental), then fetch detail for dates/financial fields. */
async function syncDeals(crm: CrmClient, orgId: string, since: string | null) {
  const list = await crm.all<DealListItem>("/api/Deals", { IsViewAll: true, UpdatedStart: since ?? undefined });
  const details = await mapLimit(list, CONCURRENCY, (d) => crm.get<DealDetail>(`/api/Deals/${d.id}`));
  const rows = details.map((d) => ({
    id: d.id,
    name: d.name,
    job_number: d.jobNumber ?? null,
    pipeline_name: name(d.pipeline),
    stage_name: name(d.stage),
    owner_name: d.ownerName ?? null,
    estimator_name: d.estimatorName ?? null,
    account_name: name(d.account),
    created_on: d.createdOn,
    bid_due_at: d.bidDueDateTime ?? null,
    closing_date: d.closingDateTime ?? null,
    expected_win_date: d.expectedWinDate ?? null,
    won_date: d.wonDate ?? null,
    lost_date: d.lostDate ?? null,
    closed_date: d.closedDate ?? null,
    is_closed: d.isClosed ?? null,
    win_probability: n(d.winProbability),
    contract_total: money(d.contractTotal),
    contract_total_with_co: money(d.contractTotalWithChangeOrder),
    material_cost: money(d.materialCostAmount),
    labor_cost: money(d.laborCostAmount),
    other_cost: money(d.otherCostAmount),
    raw: d,
    synced_at: now(),
  }));
  await upsertAll(orgId, "deals", rows);
  // A full pass (no UpdatedStart) lists every deal, so deals deleted in the CRM are removed too.
  if (since == null) return { listed: list.length, removed: await pruneMissing(orgId, "deals", list.map((d) => d.id)) };
  return rows.length;
}

type CachedInvoice = { id: string; paid_amount: number | null; retainage_amount: number | null; last_updated_on: string | null; synced_at?: string | null };

/** Weekly full pass: also re-read up to this many invoices not re-read for 6 days, oldest first (A8). */
export const INVOICE_REFRESH_CAP = 600;
const INVOICE_REFRESH_AGE_MS = 6 * 24 * 3600_000;

/** Which listed invoices need their detail (re)fetched: new, open, payment changed, retainage, or edited since cached. */
export function invoicesNeedingDetail(list: InvoiceSummary[], cached: CachedInvoice[], refresh?: { now: number }): InvoiceSummary[] {
  const known = new Map(cached.map((r) => [r.id, r]));
  const needed = list.filter((i) => {
    const k = known.get(i.id);
    if (!k) return true;
    const open = Number(i.amount ?? 0) - Number(i.paidAmount ?? 0) > 0; // cents
    const paidChanged = money(i.paidAmount) !== (k.paid_amount == null ? null : Number(k.paid_amount));
    const edited = !!i.lastUpdatedOn && (!k.last_updated_on || Date.parse(i.lastUpdatedOn) !== Date.parse(k.last_updated_on));
    return open || paidChanged || edited || Number(k.retainage_amount ?? 0) > 0;
  });
  if (!refresh) return needed;
  // Full pass: a CRM change that doesn't move "last edited" (a job renamed, a job linked later) would otherwise stay
  // stale forever on paid invoices. Re-read the longest-unread ones, capped so big companies refresh over a few weeks.
  const taken = new Set(needed.map((i) => i.id));
  const at = (i: InvoiceSummary) => { const t = known.get(i.id)?.synced_at; return t ? Date.parse(t) : 0; };
  const stale = list.filter((i) => !taken.has(i.id) && refresh.now - at(i) > INVOICE_REFRESH_AGE_MS).sort((a, b) => at(a) - at(b));
  return [...needed, ...stale.slice(0, INVOICE_REFRESH_CAP)];
}

/**
 * Invoices: the list endpoint has no "updated since" filter, so we pull the full list and fetch detail only where needed
 * (invoicesNeedingDetail; on a full pass also the longest-unread ones). Invoices no longer listed (deleted in the CRM) are removed from the cache.
 */
async function syncInvoices(crm: CrmClient, orgId: string, full = false) {
  const list = await crm.all<InvoiceSummary>("/api/Invoices", {});
  const cached = await store().cache(orgId).selectAll<CachedInvoice>("invoices", "id, paid_amount, retainage_amount, last_updated_on, synced_at");
  const needsDetail = invoicesNeedingDetail(list, cached, full ? { now: Date.now() } : undefined);
  const details = await mapLimit(needsDetail, CONCURRENCY, (i) => crm.get<InvoiceDetail>(`/api/Invoices/${i.id}`));
  const byId = new Map(list.map((i) => [i.id, i]));
  await upsertAll(orgId, "invoices", details.map((d) => invoiceRow(byId.get(d.id), d)));
  const removed = await pruneMissing(orgId, "invoices", list.map((i) => i.id));
  return { listed: list.length, detailed: details.length, removed };
}

/**
 * Purchase orders / work orders: the list summary has everything the reports use (amounts, status, dates, vendor, job),
 * so no per-record detail calls. Full list each sync (POs/WOs are light); deleted records are pruned.
 */
async function syncOrders(crm: CrmClient, orgId: string, path: string, table: CacheTable, toRow: (r: Record<string, unknown>) => Record<string, unknown>) {
  const list = await crm.all<Record<string, unknown>>(path, {});
  await upsertAll(orgId, table, list.map(toRow));
  const removed = await pruneMissing(orgId, table, list.map((r) => String(r.id)));
  return { listed: list.length, removed };
}

/** Cache tables that are synced on demand (only when an org's reports need them). Deals and invoices always sync. */
export const OPTIONAL_TABLES = ["purchase_orders", "work_orders"] as const;

/** Datasets in sync order. A resumed sync skips the ones an earlier attempt finished. */
export const DATASETS = ["deals", "invoices", ...OPTIONAL_TABLES] as const;
export type Dataset = (typeof DATASETS)[number];

/**
 * Where an org sync stands, saved after every dataset so a run cut off by a time limit resumes at the next dataset
 * (A6, src/lib/syncJobs.ts). `since` is the deal cursor the attempt started with (null = every deal); `cursorAt` is when
 * the deal list was requested, i.e. where the next incremental sync starts once this one completes.
 */
export type SyncProgress = { since: string | null; cursorAt: string | null; done: Dataset[]; counts: Record<string, unknown>; savedAt: string };

/** The deal cursor is taken a few minutes early: re-reading a few deals is harmless, missing one is not (clock skew). */
const CURSOR_MARGIN_MS = 5 * 60_000;

export type SyncSteps = {
  tables?: Iterable<string>;
  /** Ignore the last successful run and fetch every deal (first sync, weekly full pass); also prunes deleted deals. */
  full?: boolean;
  /** Continue an earlier attempt (its saved progress). */
  resume?: SyncProgress | null;
  /** Epoch ms: no new dataset starts after this; the run ends "partial" and can be resumed. */
  deadline?: number;
  /** Called after each finished dataset (persist it to resume later). */
  onProgress?: (p: SyncProgress) => Promise<void>;
};

/**
 * Sync one org, dataset by dataset. Returns "partial" if the deadline stopped it before every dataset was done.
 * One sync_runs row per call: ok / partial / error.
 */
export async function syncOrgSteps(orgId: string, opts: SyncSteps = {}): Promise<{ status: "ok" | "partial"; counts: Record<string, unknown>; progress: SyncProgress }> {
  const tables = new Set(opts.tables ?? []);
  const wanted = DATASETS.filter((d) => d === "deals" || d === "invoices" || tables.has(d));
  let since: string | null;
  if (opts.resume) since = opts.resume.since;
  else {
    since = opts.full ? null : await store().syncRuns.lastOkStartedAt(orgId);
    // An empty deal cache with an earlier successful run (e.g. sync history copied from Supabase, cache data not) must
    // fetch every deal, not only those updated since.
    if (since && !(await store().cache(orgId).selectAll<{ id: string }>("deals", "id")).length) since = null;
  }
  const progress: SyncProgress = opts.resume
    ? { ...opts.resume, done: [...opts.resume.done], counts: { ...opts.resume.counts } }
    : { since, cursorAt: null, done: [], counts: {}, savedAt: new Date().toISOString() };
  const runId = await store().syncRuns.start(orgId);
  try {
    const crm = await clientForOrg(orgId);
    for (const d of wanted) {
      if (progress.done.includes(d)) continue;
      if (opts.deadline != null && Date.now() >= opts.deadline) {
        await store().syncRuns.finish(runId, { status: "partial", counts: progress.counts, cursorAt: progress.cursorAt });
        return { status: "partial", counts: progress.counts, progress };
      }
      if (d === "deals") {
        progress.cursorAt = new Date(Date.now() - CURSOR_MARGIN_MS).toISOString();
        progress.counts.deals = await syncDeals(crm, orgId, since);
      } else if (d === "invoices") progress.counts.invoices = await syncInvoices(crm, orgId, progress.since == null);
      else if (d === "purchase_orders") progress.counts.purchase_orders = await syncOrders(crm, orgId, "/api/PurchaseOrders", "purchase_orders", purchaseOrderRow);
      else progress.counts.work_orders = await syncOrders(crm, orgId, "/api/WorkOrders", "work_orders", workOrderRow);
      progress.done.push(d);
      progress.savedAt = new Date().toISOString();
      await opts.onProgress?.(progress);
    }
    await store().syncRuns.finish(runId, { status: "ok", counts: progress.counts, cursorAt: progress.cursorAt });
    return { status: "ok", counts: progress.counts, progress };
  } catch (e) {
    // Record the failure, but never let a failed bookkeeping write hide the sync error itself.
    await store().syncRuns.finish(runId, { status: "error", error: String(e) }).catch((w) => console.error("[sync] could not record error", orgId, w));
    throw e;
  }
}

/**
 * Sync one org in one go (Vercel route, scripts). `full`: fetch every deal (first sync into an empty cache, e.g. after
 * the Supabase → Appwrite copy, which copies sync_runs but not the cached CRM data).
 */
export async function syncOrg(orgId: string, opts: { tables?: Iterable<string>; full?: boolean } = {}) {
  return (await syncOrgSteps(orgId, opts)).counts;
}
