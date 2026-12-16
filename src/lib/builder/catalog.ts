import { daysBetween, isoDate, subMoney } from "@/lib/reports/format";
import { customValue } from "./customFields";
import { BUCKETS as AR_BUCKETS, PRIORITIES, arFigures, priorityFor, termsFor, type ArFigures, type ArInvoiceAmounts } from "@/lib/reports/ar-aging/rules";

/**
 * Report Builder field catalogs (B1). Only fields listed here can be used in a template (whitelist).
 *
 * - A field reads from the org's CRM cache: a cache column, a path in the record's raw CRM JSON, or a computed value.
 * - Non-Job datasets also offer every Job field as `job.<id>` through the record's job link (blank when no job).
 * - Per-org Job custom fields (discovered in B0 from deals.raw.properties) appear as `custom.<key>` / `job.custom.<key>`.
 * - Labels use the CRM's own terms (Job, Invoice, PO…), never internal ones (deal, org_id).
 */

export type FieldType = "text" | "number" | "money" | "percent" | "date" | "boolean" | "tags";
export type DatasetId = "jobs" | "invoices" | "purchase_orders" | "work_orders" | "bids" | "quotes" | "change_orders";
export type RecordLink = "job" | "invoice" | "purchase_order" | "work_order" | "bid" | "quote" | "change_order";
export type Aggregate = "sum" | "count" | "count_distinct" | "avg" | "min" | "max" | "sum_per_job";

/**
 * Sums that take each linked record's value once (a Job's Contract Total on its invoices counts once per job, at every
 * level). Each entry: the field-id prefix it applies to. Add "once per <record>" aggregates here; the engine keys them in
 * ONCE_PER_KEY.
 */
export const ONCE_PER: Partial<Record<Aggregate, { prefix: string }>> = { sum_per_job: { prefix: "job." } };

/** Run-time context for computed values. */
export type FieldContext = { asOf: string /* YYYY-MM-DD in the org's time zone */; tagNames?: ReadonlyMap<string, string> };
export type CacheRow = Record<string, unknown> & { raw?: Record<string, unknown> };

export type FieldSource =
  | { column: string }
  | { raw: string; cents?: boolean } // dotted path in the raw CRM record; cents → dollars
  /** `job`: the record's Job row (non-Job datasets), with at least `jobColumns`; null when it has no job. */
  | { compute: (row: CacheRow, ctx: FieldContext, job?: CacheRow | null) => unknown; columns: string[]; jobColumns?: string[] };

export type Field = {
  id: string;
  label: string;
  type: FieldType;
  source: FieldSource;
  /** Record number columns that link to the record in the CRM. */
  link?: RecordLink;
  /** Overrides of the type's default capabilities (see CAPABILITIES). */
  groupable?: boolean;
  pivotable?: boolean;
  description?: string;
  /** Percent stored as 0–100 in the CRM. Inside the builder every percent is a fraction (0.25 = 25%). */
  percentOf100?: boolean;
  /** Replaced by a combined field (Job # + Job Name → Job): still valid in saved reports, not offered for new choices. */
  hidden?: boolean;
  /** Fixed display order for a text field's values (groups and split-into-columns), e.g. aging buckets. */
  order?: string[];
};

export type Dataset = {
  id: DatasetId;
  label: string;
  rowNoun: string;
  /** The cache table this dataset reads. */
  table: string;
  /** Synced today? Bids, Quotes and Change Orders arrive with B0. */
  synced: boolean;
  /** How a record finds its Job: deal id column, else (POs carry no job id) the job number. Absent for Jobs. */
  jobLink?: { dealIdColumn: string; jobNumberColumn?: string };
  fields: Field[];
};

export type CustomField = { key: string; label: string; type: Extract<FieldType, "text" | "number" | "money" | "date" | "boolean"> };

/** What each type can do by default. Percents never sum or average (CLAUDE.md: percent totals are weighted). */
export const CAPABILITIES: Record<FieldType, { filterable: boolean; groupable: boolean; pivotable: boolean; aggregates: Aggregate[] }> = {
  text:    { filterable: true, groupable: true,  pivotable: true,  aggregates: ["count", "count_distinct"] },
  number:  { filterable: true, groupable: false, pivotable: false, aggregates: ["sum", "count", "count_distinct", "avg", "min", "max"] },
  money:   { filterable: true, groupable: false, pivotable: false, aggregates: ["sum", "count", "count_distinct", "avg", "min", "max"] },
  percent: { filterable: true, groupable: false, pivotable: false, aggregates: ["count", "min", "max"] },
  date:    { filterable: true, groupable: true,  pivotable: true,  aggregates: ["count", "count_distinct", "min", "max"] },
  boolean: { filterable: true, groupable: true,  pivotable: true,  aggregates: ["count"] },
  tags:    { filterable: true, groupable: false, pivotable: false, aggregates: ["count"] },
};

export const canGroup = (f: Field) => f.groupable ?? CAPABILITIES[f.type].groupable;
export const canPivot = (f: Field) => f.pivotable ?? CAPABILITIES[f.type].pivotable;
/** What a field can be aggregated with: its type's defaults, plus "once per job" for Job money/number fields on other datasets. */
export const aggregatesFor = (f: Pick<Field, "id" | "type">): Aggregate[] => {
  const base = CAPABILITIES[f.type].aggregates;
  const once = (Object.entries(ONCE_PER) as [Aggregate, { prefix: string }][])
    .filter(([, o]) => f.id.startsWith(o.prefix) && (f.type === "money" || f.type === "number")).map(([a]) => a);
  return once.length ? [...base, ...once] : base;
};

// ---------- helpers ----------

const col = (id: string, label: string, type: FieldType, extra: Partial<Field> = {}): Field => ({ id, label, type, source: { column: id }, ...extra });
const raw = (id: string, label: string, type: FieldType, path: string, extra: Partial<Field> = {}): Field =>
  ({ id, label, type, source: { raw: path, cents: type === "money" }, ...extra });
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Invoice open balance = total − paid − credits applied (cents-safe). */
export const openBalance = (r: CacheRow) =>
  r.amount == null ? null : subMoney(r.amount, r.paid_amount ?? 0, r.credit_applied ?? 0);

// ---------- datasets ----------

/** "Job #  - Job Name", or whichever one the job has (many companies don't use job numbers). */
export function jobLabel(number: unknown, name: unknown): string | null {
  const n = number == null ? "" : String(number).trim();
  const m = name == null ? "" : String(name).trim();
  return n && m ? `${n} - ${m}` : n || m || null;
}

const JOB_FIELDS: Field[] = [
  { id: "job", label: "Job", type: "text", link: "job", source: { columns: ["job_number", "name"], compute: (r) => jobLabel(r.job_number, r.name) },
    description: "Job # and Job Name together, e.g. “1042 - Smith Kitchen”; just the name when the job has no number." },
  col("job_number", "Job #", "text", { link: "job", hidden: true }),
  col("name", "Job Name", "text", { hidden: true }),
  col("account_name", "Company", "text"),
  raw("contact_name", "Contact", "text", "primaryContact.name"),
  col("pipeline_name", "Pipeline", "text"),
  col("stage_name", "Stage", "text"),
  col("owner_name", "Owner", "text"),
  col("estimator_name", "Estimator", "text"),
  col("created_on", "Create Date", "date"),
  col("bid_due_at", "Bid Due Date", "date"),
  col("closing_date", "Closing Date", "date"),
  col("expected_win_date", "Expected Win Date", "date"),
  col("won_date", "Won Date", "date"),
  col("lost_date", "Lost Date", "date"),
  col("is_closed", "Closed", "boolean"),
  col("closed_date", "Closed Date", "date"),
  raw("amount", "Amount", "money", "amount"),
  col("contract_total", "Contract Total", "money"),
  col("contract_total_with_co", "Contract Total With Change Order", "money"),
  col("material_cost", "Est. Material Cost", "money"),
  col("labor_cost", "Est. Labor Cost", "money"),
  col("other_cost", "Est. Other Cost", "money"),
  col("win_probability", "Win Probability", "percent", { percentOf100: true }),
  raw("lost_reason", "Lost Reason", "text", "lostReason"),
  {
    id: "tags", label: "Tags", type: "tags",
    source: {
      columns: ["raw"],
      compute: (r, ctx) => {
        const ids = Array.isArray(r.raw?.labels) ? (r.raw!.labels as unknown[]).map(String) : [];
        return ids.map((id) => ctx.tagNames?.get(id) ?? id);
      },
    },
  },
];

/** Aging buckets, in display order (same day boundaries as A/R Aging). */
export const AGING = ["Current", "1–30", "31–60", "61–90", "Over 90"] as const;

/**
 * A/R fields: the built-in A/R Aging report's own rules (ar-aging/rules.ts), so a builder report on them matches it
 * to the cent. Blank for invoices with nothing receivable (paid, credited, or a credit invoice).
 */
const AR_COLUMNS = ["amount", "paid_amount", "credit_applied", "retainage_amount", "invoice_date", "due_date"];
const ar = (id: string, label: string, type: FieldType, pick: (f: ArFigures) => unknown, description: string, extra: Partial<Field> = {}): Field => ({
  id, label, type, description, ...extra,
  source: { columns: AR_COLUMNS, compute: (r, ctx) => { const f = arFigures(r as ArInvoiceAmounts, ctx.asOf); return f ? pick(f) : null; } },
});
const NO_CUSTOMER = "(No customer)";
const AR_FIELDS: Field[] = [
  {
    id: "ar_customer", label: "A/R Customer/GC", type: "text",
    source: { columns: ["account_name"], jobColumns: ["account_name"], compute: (r, _ctx, job) => (r.account_name as string) || (job?.account_name as string) || NO_CUSTOMER },
    description: "The invoice's billed account, else its job's company; \"(No customer)\" when neither has one. Same as A/R Aging.",
  },
  ar("ar_total_open", "A/R Total Open", "money", (f) => f.totalOpen, "Amount − Paid − Credits Applied: everything still owed, retainage included. Same as A/R Aging's Total."),
  ar("ar_open_balance", "A/R Open Balance", "money", (f) => f.openBalance, "A/R Total Open − A/R Retainage Held: collectible now. Same as A/R Aging's Open Balance."),
  ar("ar_retainage_held", "A/R Retainage Held", "money", (f) => f.retainageHeld, "Unpaid retainage, up to the amount still owed (payments apply to the non-retainage part first). Same as A/R Aging."),
  ar("ar_days_past_due", "A/R Days Past Due", "number", (f) => f.daysPastDue, "Report date − Due Date (the Invoice Date when there is no due date). Zero or negative = not yet due. Same as A/R Aging."),
  ar("ar_bucket", "A/R Bucket", "text", (f) => f.bucket, "Current (not yet due), 1–30, 31–60, 61–90 or 90+ days past due, by A/R Days Past Due. Same as A/R Aging.", { order: [...AR_BUCKETS] }),
  ar("ar_priority", "A/R Priority", "text", (f) => priorityFor(f.daysPastDue, f.openBalance, null), "High: 60+ days past due. Medium: 1–59 days. Low: current. Same as A/R Aging (no dollar threshold).", { order: [...PRIORITIES] }),
  {
    id: "ar_terms", label: "A/R Terms", type: "text",
    source: { columns: ["payment_term", "invoice_date", "due_date"], compute: (r) => termsFor(r.payment_term as string | null, isoDate(r.invoice_date), isoDate(r.due_date)) },
    description: "The invoice's payment terms, else worked out from its dates (\"Net 30\"; \"Due on receipt\"). Same as A/R Aging.",
  },
];

const INVOICE_FIELDS: Field[] = [
  col("number", "Invoice", "text", { link: "invoice" }),
  col("invoice_date", "Invoice Date", "date"),
  col("due_date", "Due Date", "date"),
  col("status", "Status", "text"),
  col("account_name", "Company", "text"),
  raw("contact_name", "Contact", "text", "contactName"),
  raw("owner_name", "Owner", "text", "ownerName"),
  col("is_deposit", "Deposit", "boolean"),
  col("pre_tax_total", "Pre-Tax", "money"),
  col("tax_amount", "Tax", "money"),
  col("amount", "Amount", "money"),
  col("paid_amount", "Paid", "money"),
  col("credit_applied", "Credits Applied", "money"),
  { id: "open_balance", label: "Balance", type: "money", source: { columns: ["amount", "paid_amount", "credit_applied"], compute: openBalance },
    description: "Amount − Paid − Credits Applied." },
  col("retainage_amount", "Retainage", "money"),
  col("retainage_due_date", "Retainage Due Date", "date"),
  {
    id: "days_past_due", label: "Days Past Due", type: "number",
    source: {
      columns: ["amount", "paid_amount", "credit_applied", "due_date"],
      compute: (r, ctx) => {
        const due = isoDate(r.due_date); // same calendar-date rule as A/R Aging
        if (!due || (openBalance(r) ?? 0) <= 0) return null;
        return Math.max(0, daysBetween(due, ctx.asOf));
      },
    },
    description: "Days from the due date to the report date, for invoices with an open balance; blank when nothing is owed.",
  },
  {
    id: "aging", label: "Aging", type: "text", order: [...AGING],
    source: {
      columns: ["amount", "paid_amount", "credit_applied", "due_date"],
      compute: (r, ctx) => {
        if ((openBalance(r) ?? 0) <= 0) return null; // nothing owed: not aged
        const due = isoDate(r.due_date);
        const d = due ? daysBetween(due, ctx.asOf) : 0; // no due date: treated as current
        return d <= 0 ? AGING[0] : d <= 30 ? AGING[1] : d <= 60 ? AGING[2] : d <= 90 ? AGING[3] : AGING[4];
      },
    },
    description: "Days past due for invoices with a Balance: Current (not yet due or no due date), 1–30, 31–60, 61–90, Over 90. Blank when nothing is owed.",
  },
  col("payment_term", "Terms", "text"),
  ...AR_FIELDS
];

const PO_FIELDS: Field[] = [
  col("number", "Order", "text", { link: "purchase_order" }),
  col("vendor_name", "Vendor", "text"),
  col("account_name", "Company", "text"),
  raw("contact_name", "Contact", "text", "contactName"),
  col("owner_name", "Owner", "text"),
  col("vendor_ref_number", "Vendor Ref", "text"),
  col("category", "Category", "text"),
  col("status", "Status", "text"),
  col("order_date", "Date", "date"),
  col("ship_date", "Delivery Date", "date"),
  col("pre_tax_total", "Pre-Tax", "money"),
  col("amount", "Amount", "money"),
];

const WO_FIELDS: Field[] = [
  col("number", "Work Order", "text", { link: "work_order" }),
  col("contractor_name", "Installer / Subcontractor", "text"),
  col("account_name", "Company", "text"),
  raw("contact_name", "Contact", "text", "contactName"),
  col("owner_name", "Owner", "text"),
  col("type", "Type", "text"),
  col("status", "Status", "text"),
  col("order_date", "Order Date", "date"),
  col("start_date_time", "Time", "date"),
  col("end_date_time", "End Time", "date"),
  col("pre_tax_total", "Pre-Tax", "money"),
  col("amount", "Amount", "money"),
];

// Bids, Quotes, Change Orders (B0): list summaries from the CRM, synced in full each night.
const BID_FIELDS: Field[] = [
  col("number", "Bid", "text", { link: "bid" }),
  col("title", "Title", "text", { hidden: true }), // not shown to users in the CRM; kept only for reports that already use it
  col("status", "Status", "text"),
  col("account_name", "Company", "text"),
  col("contact_name", "Contact", "text"),
  col("owner_name", "Owner", "text"),
  col("estimate_date", "Estimate Date", "date"),
  col("expired_date", "Expired Date", "date"),
  col("pre_tax_total", "Pre-Tax", "money"),
  col("amount", "Amount", "money", { description: "Bid total, including tax." }),
  col("materials", "Materials", "money", { description: "Materials amount on the bid." }),
  col("labor", "Labor", "money", { description: "Labor amount on the bid." }),
  col("profit", "Profit", "money"),
  {
    id: "margin_pct", label: "Margin %", type: "percent",
    source: { columns: ["profit", "pre_tax_total"], compute: (r) => {
      const p = Number(r.pre_tax_total), pr = r.profit;
      return pr == null || !p ? null : Number(pr) / p;
    } },
    description: "Profit ÷ Pre-Tax, per bid. For a total, use a summary formula: SUM(Profit) / SUM(Pre-Tax).",
  },
  col("is_inactive", "Inactive", "boolean"),
];

const QUOTE_FIELDS: Field[] = [
  col("number", "Quote", "text", { link: "quote" }),
  col("status", "Status", "text"),
  col("account_name", "Company", "text"),
  col("contact_name", "Contact", "text"),
  col("owner_name", "Owner", "text"),
  col("estimate_date", "Estimate Date", "date"),
  col("expired_date", "Expired Date", "date"),
  col("pre_tax_total", "Pre-Tax", "money"),
  col("amount", "Amount", "money", { description: "Quote total, including tax." }),
  col("is_inactive", "Inactive", "boolean"),
];

const CO_FIELDS: Field[] = [
  col("number", "Change Order", "text", { link: "change_order", description: "As in the CRM: numbered per job (CO #1, CO #2…), with the title after it when there is one." }),
  col("title", "Title", "text", { hidden: true }), // part of Number; kept only for reports that already use it
  col("status", "Status", "text"),
  col("co_date", "Date", "date"),
  col("account_name", "Company", "text"),
  col("owner_name", "Owner", "text", { description: "Named from the company's jobs, bids and quotes (the CRM's change order list gives only the owner's id)." }),
  col("pre_tax_total", "Pre-Tax", "money"),
  col("amount", "Amount", "money", { description: "Change order total, including tax." }),
];

const DEAL_LINK = { dealIdColumn: "deal_id" };
/** Quotes and change orders carry only the job number (no job id); bids carry both. */
const DEAL_OR_NUMBER = { dealIdColumn: "deal_id", jobNumberColumn: "job_number" };

export const DATASETS: Record<DatasetId, Dataset> = {
  jobs: { id: "jobs", label: "Jobs", rowNoun: "job", table: "deals", synced: true, fields: JOB_FIELDS },
  invoices: { id: "invoices", label: "Invoices", rowNoun: "invoice", table: "invoices", synced: true, jobLink: DEAL_LINK, fields: INVOICE_FIELDS },
  purchase_orders: { id: "purchase_orders", label: "Purchase Orders", rowNoun: "PO", table: "purchase_orders", synced: true,
    jobLink: { dealIdColumn: "deal_id", jobNumberColumn: "job_number" }, fields: PO_FIELDS },
  work_orders: { id: "work_orders", label: "Work Orders", rowNoun: "WO", table: "work_orders", synced: true,
    jobLink: { dealIdColumn: "deal_id", jobNumberColumn: "job_number" }, fields: WO_FIELDS },
  bids: { id: "bids", label: "Bids", rowNoun: "bid", table: "bids", synced: true, jobLink: DEAL_OR_NUMBER, fields: BID_FIELDS },
  quotes: { id: "quotes", label: "Quotes", rowNoun: "quote", table: "quotes", synced: true, jobLink: DEAL_OR_NUMBER, fields: QUOTE_FIELDS },
  change_orders: { id: "change_orders", label: "Change Orders", rowNoun: "change order", table: "change_orders", synced: true, jobLink: DEAL_OR_NUMBER, fields: CO_FIELDS },
};

/** Shown in the dataset picker as "Coming soon" (not available from the CRM API yet). */
export const COMING_SOON: { label: string; reason: string }[] = [
  { label: "Bills", reason: "Not available from the MeasureSquare CRM API yet." },
  { label: "Expenses", reason: "Not available from the MeasureSquare CRM API yet." },
  { label: "Payments by date", reason: "The CRM API returns invoice totals paid, not individual payment records." },
  { label: "Inventory", reason: "Stock levels aren't available from the CRM API yet." },
];

// ---------- catalog for one org ----------

const customField = (c: CustomField): Field => ({
  id: `custom.${c.key}`, label: c.label, type: c.type,
  source: { columns: ["raw"], compute: (r) => {
    const p = r.raw?.properties;
    return p && typeof p === "object" && Object.hasOwn(p, c.key) ? customValue((p as Record<string, unknown>)[c.key]) : null; // own keys only
  } },
  description: "Custom field on the job.",
});

const CUSTOM_KEY = /^[A-Za-z0-9_]{1,64}$/;

/**
 * The fields a template on this dataset can use, for one org: the dataset's own fields, the org's Job custom fields,
 * and (non-Job datasets) every Job field as `job.<id>`.
 */
export function catalogFor(dataset: DatasetId, customFields: readonly CustomField[] = []): Field[] {
  const ds = DATASETS[dataset];
  if (!ds) throw new Error(`Unknown dataset ${JSON.stringify(dataset)}`);
  const jobFields = [...JOB_FIELDS, ...customFields.filter((c) => CUSTOM_KEY.test(c.key)).map(customField)];
  if (dataset === "jobs") return jobFields;
  return [
    ...ds.fields,
    ...jobFields.map((f) => ({ ...f, id: `job.${f.id}`, label: f.id === "job" ? "Job" : `Job: ${f.label}`, link: f.link })),
  ];
}

/** Field lookup by id for one catalog. */
export const fieldMap = (fields: Field[]) => new Map(fields.map((f) => [f.id, f]));

/** Read one field's value from a cache row (the job's row for `job.` fields is resolved by the engine). */
export function readField(f: Field, row: CacheRow, ctx: FieldContext, job: CacheRow | null = null): unknown {
  const s = f.source;
  if ("column" in s) return row[s.column] ?? null;
  if ("raw" in s) {
    let v: unknown = row.raw;
    for (const k of s.raw.split(".")) v = v && typeof v === "object" && Object.hasOwn(v, k) ? (v as Record<string, unknown>)[k] : undefined; // own keys only (no __proto__/constructor)
    if (v === undefined || v === "") return null;
    if (s.cents) return num(v) == null ? null : Math.round(Number(v)) / 100;
    return v;
  }
  return s.compute(row, ctx, job) ?? null;
}

/** Cache columns needed to read these fields. */
export function columnsFor(fields: Field[]): string[] {
  const out = new Set<string>(["id"]);
  for (const f of fields) {
    const s = f.source;
    if ("column" in s) out.add(s.column);
    else if ("raw" in s) out.add("raw");
    else s.columns.forEach((c) => out.add(c));
  }
  return [...out];
}

// ---------- several documents in one report (2026-12-16) ----------
//
// Bids + Quotes + Change Orders, or Purchase Orders + Work Orders, can be reported on together. The combined catalog
// offers every field of every chosen document (a cell is blank, shown "–", when that document doesn't have it);
// fields only some of them have are `partial` and may be used only as columns (template.ts enforces it). Fields that
// mean the same thing are matched: Bid/Quote/Change Order → Number, Estimate Date / CO date → Date, Vendor /
// Installer. A Document field tells the rows apart. Rows carry `__ds` (their dataset), set by the loader.

export const COMBINABLE: readonly (readonly DatasetId[])[] = [["bids", "quotes", "change_orders"], ["purchase_orders", "work_orders"]];

/** One document's name, as the Document column shows it. */
export const DOCUMENT_NAME: Record<DatasetId, string> = {
  jobs: "Job", invoices: "Invoice", purchase_orders: "Purchase Order", work_orders: "Work Order", bids: "Bid", quotes: "Quote", change_orders: "Change Order",
};

/** Fields that mean the same thing under different ids: combined id → each document's own field id. */
const ALIASES: { id: string; label: string; from: Partial<Record<DatasetId, string>>; description?: string }[] = [
  { id: "date", label: "Date", from: { bids: "estimate_date", quotes: "estimate_date", change_orders: "co_date" },
    description: "Estimate Date on bids and quotes; the change order's date on change orders." },
  { id: "vendor", label: "Vendor / Installer", from: { purchase_orders: "vendor_name", work_orders: "contractor_name" },
    description: "The PO's vendor, or the work order's installer / subcontractor." },
];
/** Labels when the documents name the same field differently. */
const COMMON_LABEL: Record<string, string> = { number: "Number", order_date: "Date", type: "WO Type", amount: "Amount" };

export type CombinedField = Field & {
  /** Each chosen document's own field behind this one (absent: that document doesn't have it). */
  perDataset: Partial<Record<DatasetId, Field>>;
  /** Not on every chosen document: usable as a column only. */
  partial: boolean;
  /** Link to each row's own record (Bid, Quote…), not one fixed kind. */
  rowLink?: boolean;
};

/** The chosen documents, if they can be combined (2 or more of one group, no repeats); else null. */
export function combinable(ids: readonly string[]): DatasetId[] | null {
  if (ids.length < 2 || new Set(ids).size !== ids.length) return null;
  const group = COMBINABLE.find((g) => ids.every((id) => (g as readonly string[]).includes(id)));
  return group ? group.filter((id) => ids.includes(id)) : null; // the group's order
}

/** "Bids, Quotes & Change Orders". */
export const datasetsLabel = (ids: readonly DatasetId[]) => {
  const l = ids.map((id) => DATASETS[id].label);
  return l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} & ${l[l.length - 1]}`;
};

/** The catalog for several documents (see above), then every Job field (all of them have a job link). */
export function combinedCatalogFor(ids: readonly DatasetId[], customFields: readonly CustomField[] = []): CombinedField[] {
  const docs = combinable(ids);
  if (!docs) throw new Error(`These can't be combined: ${ids.join(", ")}`);
  const own = new Map(docs.map((d) => [d, fieldMap(DATASETS[d].fields)]));
  const out: CombinedField[] = [];
  const make = (id: string, label: string, per: Partial<Record<DatasetId, Field>>, extra: Partial<CombinedField> = {}): CombinedField => {
    const first = Object.values(per)[0]!;
    const links = new Set(Object.values(per).map((f) => f!.link).filter(Boolean));
    return {
      ...first, id, label, perDataset: per, partial: docs.some((d) => !per[d]),
      source: { columns: [], compute: (r, ctx, job) => { const f = per[r.__ds as DatasetId]; return f ? readField(f, r, ctx, job) : null; } },
      ...(links.size > 1 ? { rowLink: true } : {}),
      ...extra,
    };
  };
  out.push({
    id: "document", label: "Document", type: "text", perDataset: {}, partial: false, order: docs.map((d) => DOCUMENT_NAME[d]),
    source: { columns: [], compute: (r) => DOCUMENT_NAME[r.__ds as DatasetId] ?? null },
    description: `Which kind of document each row is: ${docs.map((d) => DOCUMENT_NAME[d]).join(", ")}.`,
  });
  const absorbed = new Set<string>();
  const aliases = ALIASES.filter((a) => docs.filter((d) => a.from[d]).length >= 2);
  for (const a of aliases) for (const d of docs) if (a.from[d]) absorbed.add(`${d}:${a.from[d]}`);
  const seen = new Set<string>();
  for (const d of docs) {
    for (const f of DATASETS[d].fields) {
      if (absorbed.has(`${d}:${f.id}`)) {
        const a = aliases.find((x) => x.from[d] === f.id)!;
        if (seen.has(a.id)) continue;
        seen.add(a.id);
        const per = Object.fromEntries(docs.filter((x) => a.from[x]).map((x) => [x, own.get(x)!.get(a.from[x]!)!]));
        out.push(make(a.id, a.label, per, a.description ? { description: a.description } : {}));
        continue;
      }
      if (seen.has(f.id) || f.hidden) continue;
      seen.add(f.id);
      const per = Object.fromEntries(docs.filter((x) => own.get(x)!.has(f.id)).map((x) => [x, own.get(x)!.get(f.id)!]));
      const labels = new Set(Object.values(per).map((x) => x!.label));
      const desc = new Set(Object.values(per).map((x) => x!.description ?? ""));
      out.push(make(f.id, labels.size > 1 ? COMMON_LABEL[f.id] ?? f.label : f.id === "type" ? COMMON_LABEL.type : f.label, per,
        desc.size > 1 ? { description: f.id === "amount" ? "Document total, including tax." : undefined } : {}));
    }
  }
  const jobs = catalogFor(docs[0], customFields).filter((f) => f.id.startsWith("job."));
  return [...out, ...jobs.map((f) => ({ ...f, perDataset: {}, partial: false }))];
}

/** The fields a definition can use: one document's catalog, or the combined one. */
export function catalogForDef(def: { dataset: DatasetId; datasets?: readonly DatasetId[] }, customFields: readonly CustomField[] = []): Field[] {
  return def.datasets && def.datasets.length > 1 ? combinedCatalogFor(def.datasets, customFields) : catalogFor(def.dataset, customFields);
}

/** The documents a definition reports on. */
export const datasetsOf = (def: { dataset: DatasetId; datasets?: readonly DatasetId[] }): DatasetId[] =>
  def.datasets && def.datasets.length > 1 ? [...def.datasets] : [def.dataset];
