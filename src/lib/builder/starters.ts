import type { TemplateRow } from "@/lib/store/types";
import { SCHEMA_VERSION } from "./template";

/**
 * Starter reports: read-only Report Builder templates every org sees on its homepage under "Reports" (spec "Starter
 * templates"). They live in code, not in report_templates, so every org gets the current version and none can edit
 * them; users open, export, or save their own copy. Ids start with "starter-" (stored templates use UUIDs).
 */

export const STARTER_PREFIX = "starter-";
export const isStarterId = (id: string) => id.startsWith(STARTER_PREFIX);

type Starter = { id: string; name: string; description: string; definition: Record<string, unknown> };

export const STARTERS: Starter[] = [
  {
    id: "starter-open-invoices-aged",
    name: "Open invoices by company, aged",
    description: "Invoices with a balance, by company, split by how many days past due they are.",
    definition: {
      schemaVersion: SCHEMA_VERSION, dataset: "invoices",
      columns: [{ ref: "number" }, { ref: "account_name" }, { ref: "contact_name" }, { ref: "invoice_date" }, { ref: "due_date" }, { ref: "open_balance" }, { ref: "days_past_due" }],
      filters: [{ field: "open_balance", op: "gt", value: 0 }],
      groupBy: [{ field: "account_name" }],
      pivot: { field: "aging" },
      values: [{ id: "balance", agg: "sum", field: "open_balance", label: "Balance" }],
      sort: [{ ref: "balance", dir: "desc" }],
    },
  },
  {
    id: "starter-jobs-won-by-month",
    name: "Jobs won by month by owner",
    description: "Contract Total of jobs won this year, by owner and month won.",
    definition: {
      schemaVersion: SCHEMA_VERSION, dataset: "jobs",
      columns: [{ ref: "job_number" }, { ref: "name" }, { ref: "account_name" }, { ref: "won_date" }, { ref: "contract_total" }],
      filters: [{ field: "won_date", op: "preset", value: { preset: "this_year" }, ask: true }],
      groupBy: [{ field: "owner_name" }],
      pivot: { field: "won_date", bucket: "month" },
      values: [{ id: "contract", agg: "sum", field: "contract_total", label: "Contract Total" }],
      chart: { type: "bar", values: ["contract"] },
    },
  },
  {
    id: "starter-po-by-vendor-by-month",
    name: "Purchase orders by vendor by month",
    description: "Pre-Tax amount of purchase orders dated this year, by vendor and month.",
    definition: {
      schemaVersion: SCHEMA_VERSION, dataset: "purchase_orders",
      columns: [{ ref: "number" }, { ref: "vendor_name" }, { ref: "order_date" }, { ref: "status" }, { ref: "pre_tax_total" }],
      filters: [{ field: "order_date", op: "preset", value: { preset: "this_year" }, ask: true }],
      groupBy: [{ field: "vendor_name" }],
      pivot: { field: "order_date", bucket: "month" },
      values: [{ id: "pre_tax", agg: "sum", field: "pre_tax_total", label: "Pre-Tax" }],
      sort: [{ ref: "pre_tax", dir: "desc" }],
    },
  },
];

/** A starter in the shape of a stored template row for one org (never written to the database). */
export function starterRow(id: string, orgId: string): TemplateRow | null {
  const s = STARTERS.find((x) => x.id === id);
  if (!s) return null;
  return {
    id: s.id, org_id: orgId, created_by: "system", created_by_name: "MeasureSquare", name: s.name, description: s.description,
    visibility: "org", definition: s.definition, schema_version: SCHEMA_VERSION,
    created_at: "2026-12-14T00:00:00Z", updated_at: "2026-12-14T00:00:00Z", deleted_at: null, deleted_by: null, last_run_at: null, run_count: 0,
  };
}
