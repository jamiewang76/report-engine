/**
 * Help page recipes: example reports that open in the builder pre-filled (unsaved), on the user's own data.
 * Built without company custom fields, so they work for every company (recipes.test.ts validates each one).
 */
import { SCHEMA_VERSION, validateTemplate } from "./template";

export type Recipe = { id: string; name: string; description: string; teaches: string; definition: Record<string, unknown> };

export const RECIPES: Recipe[] = [
  {
    id: "open-jobs-by-stage",
    name: "Open jobs by stage",
    description: "Every open job, grouped by stage, with counts and amounts.",
    teaches: "Columns, a filter, a grouping and a total: the basic report.",
    definition: {
      schemaVersion: SCHEMA_VERSION, dataset: "jobs",
      columns: [{ ref: "job" }, { ref: "account_name" }, { ref: "owner_name" }, { ref: "expected_win_date" }, { ref: "amount" }],
      filters: [{ id: "f1", field: "is_closed", op: "is_false" }],
      groupBy: [{ field: "stage_name" }],
      values: [{ id: "n", agg: "count", label: "Jobs" }, { id: "amt", agg: "sum", field: "amount", label: "Amount" }],
    },
  },
  {
    id: "bids-by-owner",
    name: "Bids by owner this year",
    description: "Bids estimated this year, by owner: how many, their value, and how many were won.",
    teaches: "Ask when running (the date range) and a conditional total (bids won).",
    definition: {
      schemaVersion: SCHEMA_VERSION, dataset: "bids",
      columns: [{ ref: "number" }, { ref: "job.job", label: "Job" }, { ref: "status" }, { ref: "estimate_date" }, { ref: "pre_tax_total" }],
      filters: [
        { id: "f1", field: "status", op: "none_of", value: ["Draft"] },
        { id: "f2", field: "estimate_date", op: "preset", value: { preset: "this_year" }, ask: true, label: "Estimate date" },
      ],
      groupBy: [{ field: "owner_name" }],
      values: [
        { id: "n", agg: "count", label: "Bids" },
        { id: "value", agg: "sum", field: "pre_tax_total", label: "Bid value" },
        { id: "won", agg: "count", label: "Won", where: [{ field: "status", op: "any_of", value: ["Approved", "Invoiced"] }] },
      ],
    },
  },
  {
    id: "sales-by-month",
    name: "Invoiced sales by month",
    description: "Invoices dated this year, by month, with pre-tax sales and tax.",
    teaches: "Grouping a date by month.",
    definition: {
      schemaVersion: SCHEMA_VERSION, dataset: "invoices",
      columns: [{ ref: "number" }, { ref: "job.job", label: "Job" }, { ref: "invoice_date" }, { ref: "pre_tax_total" }, { ref: "tax_amount" }],
      filters: [{ id: "f1", field: "invoice_date", op: "preset", value: { preset: "this_year" } }],
      groupBy: [{ field: "invoice_date", bucket: "month" }],
      values: [{ id: "sales", agg: "sum", field: "pre_tax_total", label: "Sales" }, { id: "tax", agg: "sum", field: "tax_amount", label: "Tax" }],
    },
  },
  {
    id: "hot-jobs",
    name: "Jobs to watch",
    description: "Jobs still being pursued (not won, lost or closed) that are expected to be won in the next 30 days, or are worth more than 50,000.",
    teaches: "OR groups: “this or that”.",
    definition: {
      schemaVersion: SCHEMA_VERSION, dataset: "jobs",
      columns: [{ ref: "job" }, { ref: "stage_name" }, { ref: "owner_name" }, { ref: "expected_win_date" }, { ref: "amount" }],
      filters: [
        { id: "f1", field: "is_closed", op: "is_false" },
        { id: "f4", field: "won_date", op: "is_empty" },
        { id: "f5", field: "lost_date", op: "is_empty" },
        { id: "f2", field: "expected_win_date", op: "preset", value: { preset: "next_n_days", n: 30 }, group: 1 },
        { id: "f3", field: "amount", op: "gt", value: 50000, group: 2 },
      ],
      sort: [{ ref: "amount", dir: "desc" }],
      values: [{ id: "n", agg: "count", label: "Jobs" }, { id: "amt", agg: "sum", field: "amount", label: "Amount" }],
    },
  },
];

export const recipeById = (id: string | undefined) => RECIPES.find((r) => r.id === id) ?? null;

/** The recipe as the builder opens it: validated, with every default filled in (as a saved report is). */
export function recipeDefinition(r: Recipe): Record<string, unknown> {
  const v = validateTemplate(r.definition, []);
  if (!v.ok) throw new Error(`Recipe ${r.id}: ${v.errors.join("; ")}`);
  return v.value as unknown as Record<string, unknown>;
}
