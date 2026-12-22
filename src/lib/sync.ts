import { store } from "@/lib/store";
import { clientForOrg } from "@/lib/crm/connection";
import { CrmHttpError, mapLimit, type CrmClient } from "@/lib/crm/client";
import type { CacheTable } from "@/lib/store";
import type { DealDetail, DealListItem, InvoiceDetail, InvoiceSummary } from "@/lib/crm/types";
import { builderEnabled } from "@/lib/access";
import { discoverCustomFields, type CrmFieldDef } from "@/lib/builder/customFields";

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

/** The list record without bulky nested objects the cache never reads (full account/contact records, line items). */
const slim = (r: Record<string, unknown>, ...drop: string[]) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.includes(k)));

/** Bid list item (GET /api/Bids, BidListDto) -> cache row. */
export function bidRow(b: Record<string, unknown>) {
  return {
    id: String(b.id),
    number: str(b.number),
    title: str(b.title),
    status: str(b.status),
    deal_id: str(pick(b, "dealId", "deal.id")),
    deal_name: str(pick(b, "deal.name", "dealName")),
    job_number: str(pick(b, "deal.jobNumber", "dealJobNumber")),
    account_name: str(pick(b, "account.name", "accountName")),
    contact_name: personName(b.contact) ?? str(b.contactName),
    owner_name: str(b.ownerName),
    estimate_date: str(b.estimateDate),
    expired_date: str(b.expiredDate),
    amount: money(b.totalAmount),
    pre_tax_total: money(b.preTaxTotal),
    profit: money(b.profitAmount),
    materials: money(b.materialsAmount),
    labor: money(b.laborAmount),
    is_inactive: typeof b.isInactive === "boolean" ? b.isInactive : null,
    created_on: str(b.createdOn),
    last_updated_on: str(b.lastUpdatedOn),
    raw: slim(b, "account", "contact", "worksheet", "diagram"),
    synced_at: now(),
  };
}

/** Quote list item (GET /api/Quotes, QuoteSummaryDto) -> cache row. The list has no job id: joined by job number. */
export function quoteRow(q: Record<string, unknown>) {
  return {
    id: String(q.id),
    number: str(q.number),
    status: str(q.status),
    deal_id: str(pick(q, "dealId", "deal.id")),
    deal_name: str(pick(q, "dealName", "deal.name")),
    job_number: str(pick(q, "dealJobNumber", "deal.jobNumber")),
    account_name: str(pick(q, "companyName", "accountName", "account.name")),
    contact_name: str(q.contactName),
    owner_name: str(q.ownerName),
    estimate_date: str(q.estimateDate),
    expired_date: str(q.expiredDate),
    amount: money(q.amount),
    pre_tax_total: money(q.preTaxTotal),
    is_inactive: typeof q.isInactive === "boolean" ? q.isInactive : null,
    created_on: str(q.createdOn),
    last_updated_on: str(q.lastUpdatedOn),
    raw: q,
    synced_at: now(),
  };
}

/** Change order list item (GET /api/ChangeOrders, ChangeOrderListDto) -> cache row. No job id: joined by job number. */
export function changeOrderRow(c: Record<string, unknown>) {
  // As the CRM shows it: numbered per job ("CO #1", "CO #12.1"), with the title after it when there is one
  // ("CO #1 - Extra tile"). A number typed as words keeps its words ("Internal CO - Extra tile").
  const n = str(c.jobSpecificNumber)?.trim(), title = str(c.title)?.trim();
  const base = n ? (/^\d/.test(n) ? `CO #${n}` : n) : null;
  return {
    id: String(c.id),
    number: base ? `${base}${title ? ` - ${title}` : ""}` : str(c.number),
    title: str(c.title),
    status: str(c.status),
    co_date: str(c.date),
    deal_id: str(pick(c, "dealId", "deal.id")),
    deal_name: str(pick(c, "dealName", "deal.name")),
    job_number: str(pick(c, "dealJobNumber", "deal.jobNumber")),
    account_name: str(pick(c, "account.name", "accountName")),
    amount: money(c.total),
    pre_tax_total: money(c.preTaxTotal),
    created_on: str(c.createdOn),
    last_updated_on: str(c.lastUpdatedOn),
    raw: slim(c, "account", "contact", "items"),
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

/**
 * A document list other than Jobs (Invoices, POs, WOs, Bids, Quotes, Change Orders). Many companies don't use every
 * document type: an unused one lists empty (or answers with an empty body, see CrmClient.paginate), which is a normal
 * sync. A 403/404 on the list (module not available to the company) skips that type: null, the cache is left as it is
 * (nothing pruned) and the rest of the sync goes on. Any other error (401 token, 5xx, ...) still fails the sync.
 */
async function listOrSkip<T>(crm: CrmClient, orgId: string, path: string): Promise<T[] | null> {
  try {
    return await crm.all<T>(path, {});
  } catch (e) {
    if (e instanceof CrmHttpError && (e.status === 403 || e.status === 404)) {
      console.warn("[sync] skipped", path, "for", orgId, `(CRM ${e.status})`);
      return null;
    }
    throw e;
  }
}

/**
 * A per-record detail fetch whose error names the record as the customer knows it ("Invoice INV-1042"), so a failing
 * record can be found in the CRM (the error otherwise has only the CRM's internal id).
 */
export async function named<T>(p: Promise<T>, label: string): Promise<T> {
  try {
    return await p;
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.message : String(e)} (${label})`, { cause: e });
  }
}

/** Deals: list filtered by UpdatedStart (incremental), then fetch detail for dates/financial fields. */
async function syncDeals(crm: CrmClient, orgId: string, since: string | null) {
  const list = await crm.all<DealListItem>("/api/Deals", { IsViewAll: true, UpdatedStart: since ?? undefined });
  const details = await mapLimit(list, CONCURRENCY, (d) => named(crm.get<DealDetail>(`/api/Deals/${d.id}`), `Job ${d.jobNumber ?? d.name ?? d.id}`));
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
  const list = await listOrSkip<InvoiceSummary>(crm, orgId, "/api/Invoices");
  if (!list) return { listed: 0, skipped: "not available in this company's CRM" };
  const cached = await store().cache(orgId).selectAll<CachedInvoice>("invoices", "id, paid_amount, retainage_amount, last_updated_on, synced_at");
  const needsDetail = invoicesNeedingDetail(list, cached, full ? { now: Date.now() } : undefined);
  const details = await mapLimit(needsDetail, CONCURRENCY, (i) => named(crm.get<InvoiceDetail>(`/api/Invoices/${i.id}`), `Invoice ${i.number ?? i.id}`));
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
  const list = await listOrSkip<Record<string, unknown>>(crm, orgId, path);
  if (!list) return { listed: 0, skipped: "not available in this company's CRM" };
  let rows = list.map(toRow);
  if (table === "change_orders") {
    // The change order list gives only ownerId: name the owner from the company's cached jobs, bids and quotes.
    const names = await ownerNames(orgId);
    rows = rows.map((r, i) => ({ ...r, owner_name: names.get(String(list[i].ownerId ?? "")) ?? null }));
  }
  await upsertAll(orgId, table, rows);
  const removed = await pruneMissing(orgId, table, list.map((r) => String(r.id)));
  return { listed: list.length, removed };
}

/** ownerId → owner name, from the company's cached jobs, bids and quotes (synced before change orders). */
async function ownerNames(orgId: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const cache = store().cache(orgId);
  for (const t of ["deals", "bids", "quotes"] as CacheTable[]) {
    const rows = await cache.selectAll<{ owner_name: string | null; raw: Record<string, unknown> | null }>(t, "owner_name, raw").catch(() => []);
    for (const r of rows) {
      const id = r.raw?.ownerId;
      if (id != null && r.owner_name && !names.has(String(id))) names.set(String(id), r.owner_name);
    }
  }
  return names;
}

/** List endpoint and row mapper per optional table (full list each sync; deleted records pruned). */
const LISTS: Record<(typeof OPTIONAL_TABLES)[number], [string, (r: Record<string, unknown>) => Record<string, unknown>]> = {
  purchase_orders: ["/api/PurchaseOrders", purchaseOrderRow],
  work_orders: ["/api/WorkOrders", workOrderRow],
  bids: ["/api/Bids", bidRow],
  quotes: ["/api/Quotes", quoteRow],
  change_orders: ["/api/ChangeOrders", changeOrderRow],
};

/**
 * B0: refresh the org's Job custom field list from its cached jobs (labels from /api/CustomFields where the CRM has
 * one). Report Builder only (Appwrite store). Never fails the sync: the old list stays if anything goes wrong.
 */
async function refreshJobCustomFields(crm: CrmClient, orgId: string) {
  try {
    const cache = store().cache(orgId);
    const jobs = await cache.selectAll<{ raw: Record<string, unknown> | null }>("deals", "id, raw");
    const defs = await crm.get<CrmFieldDef[]>("/api/CustomFields", { Entity: "Deal" }).catch(() => [] as CrmFieldDef[]);
    const found = discoverCustomFields(jobs.map((j) => j.raw), defs);
    await cache.upsert("job_custom_fields", found.map((c) => ({ id: c.key, label: c.label, type: c.type, job_count: c.count, synced_at: now() })));
    const keep = new Set(found.map((c) => c.key));
    const gone = (await cache.selectAll<{ id: string }>("job_custom_fields", "id")).map((r) => r.id).filter((id) => !keep.has(id));
    if (gone.length && found.length) await cache.deleteIds("job_custom_fields", gone);
    return { found: found.length, removed: found.length ? gone.length : 0 };
  } catch (e) {
    console.error("[sync] job custom fields", orgId, e);
    return { error: String(e).slice(0, 200) };
  }
}

/** Cache tables that are synced on demand (only when an org's reports need them). Deals and invoices always sync. */
export const OPTIONAL_TABLES = ["purchase_orders", "work_orders", "bids", "quotes", "change_orders"] as const;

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
      else progress.counts[d] = await syncOrders(crm, orgId, LISTS[d][0], d, LISTS[d][1]);
      if (d === "deals" && builderEnabled()) progress.counts.job_custom_fields = await refreshJobCustomFields(crm, orgId);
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
