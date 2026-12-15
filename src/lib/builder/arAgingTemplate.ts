/**
 * The built-in A/R Aging report rebuilt as a Report Builder template, on the A/R fields (catalog.ts AR_FIELDS), which
 * use A/R Aging's own rules (reports/ar-aging/rules.ts). Saved as a MeasureSquare report for MP Flooring Solutions
 * (2026-12-15) and kept here so arAgingTemplate.test.ts proves it matches the built-in report.
 *
 * Same as A/R Aging (default settings: deposits included, no dollar Priority threshold): open invoices only, grouped
 * by Customer/GC, Current / 1–30 / 31–60 / 61–90 / 90+ on the Open Balance, Retainage and Total, the same 15 detail
 * columns, Customer/GC, Job and Owner chosen when running. The report date is always today (no "As of" date).
 */
import type { TemplateDefinition } from "./template";

const bucket = (id: string, label: string) => ({
  id, label, agg: "sum" as const, field: "ar_open_balance", format: "money" as const,
  where: [{ field: "ar_bucket", op: "is" as const, value: label }],
});

export const AR_AGING_TEMPLATE_NAME = "A/R Aging";
export const AR_AGING_TEMPLATE_DESCRIPTION = "Open invoices by days past due, with retainage held separately.";

export const AR_AGING_TEMPLATE: TemplateDefinition = {
  schemaVersion: 1,
  dataset: "invoices",
  columns: [
    { ref: "number", label: "Invoice #" },
    { ref: "ar_customer", label: "Customer/GC" },
    { ref: "job.job", label: "Job" },
    { ref: "invoice_date", label: "Invoice Date" },
    { ref: "due_date", label: "Due Date" },
    { ref: "ar_terms", label: "Terms" },
    { ref: "ar_days_past_due", label: "Days Past Due" },
    { ref: "ar_bucket", label: "Bucket" },
    { ref: "amount", label: "Invoice Amount" },
    { ref: "paid_amount", label: "Paid" },
    { ref: "credit_applied", label: "Credits" },
    { ref: "ar_open_balance", label: "Open Balance" },
    { ref: "ar_retainage_held", label: "Retainage Held" },
    { ref: "retainage_due_date", label: "Retainage Due" },
    { ref: "ar_priority", label: "Priority" },
  ],
  filters: [
    { field: "ar_total_open", op: "gt", value: 0, label: "Open invoices only" },
    { field: "ar_customer", op: "any_of", ask: true, label: "Customer/GC" },
    { field: "job.job", op: "any_of", ask: true, label: "Job" },
    { field: "job.owner_name", op: "any_of", ask: true, label: "Owner" },
  ],
  groupBy: [{ field: "ar_customer" }],
  values: [
    bucket("current", "Current"),
    bucket("d1_30", "1–30"),
    bucket("d31_60", "31–60"),
    bucket("d61_90", "61–90"),
    bucket("d90p", "90+"),
    { id: "retainage", label: "Retainage", agg: "sum", field: "ar_retainage_held", format: "money" },
    { id: "total", label: "Total", agg: "sum", field: "ar_total_open", format: "money" },
  ],
  rowFormulas: [],
  summaryFormulas: [],
  sort: [{ ref: "total", dir: "desc" }, { ref: "ar_days_past_due", dir: "desc" }],
};
