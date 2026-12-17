import { bidUrl, changeOrderUrl, invoiceUrl, jobUrl, purchaseOrderUrl, quoteUrl, workOrderUrl } from "@/lib/reports/crmLinks";
import { formatDate } from "@/lib/reports/format";
import { DATASETS, datasetsLabel, type DatasetId } from "./catalog";

/** What describing needs from a field (server catalog fields and the browser catalog both fit). */
export type FieldInfo = { id: string; label: string; type: string; description?: string | null };
import { OP_LABEL, type TemplateDefinition } from "./template";

type FilterLike = { field: string; op: string; value?: unknown; group?: number };

/**
 * Plain-English wording shared by the builder UI, the report page header, and the Excel header block / Notes sheet,
 * so a report reads the same everywhere. Pure (no React, no network).
 */

export const AGG_LABEL: Record<string, string> = { sum: "Sum", count: "Count", count_distinct: "Count distinct", avg: "Average", min: "Minimum", max: "Maximum", sum_per_job: "Sum, once per job" };
export const PRESET_LABEL: Record<string, string> = {
  today: "Today", this_week: "This week", this_month: "This month", last_month: "Last month", this_quarter: "This quarter",
  last_quarter: "Last quarter", this_year: "This year", year_to_date: "Year to date", last_year: "Last year",
  last_n_days: "Last N days", next_n_days: "Next N days",
};
export const BUCKET_LABEL: Record<string, string> = { day: "Day", week: "Week (Mon–Sun)", month: "Month", quarter: "Quarter", year: "Year" };

/** CRM page for a record; `jobId` is needed by change orders (the CRM page takes ?dealId=). */
export function recordUrl(link: string | undefined | null, id: unknown, jobId?: unknown): string | null {
  if (!link || id == null || id === "") return null;
  const s = String(id);
  const job = jobId == null || jobId === "" ? null : String(jobId);
  switch (link) {
    case "job": return jobUrl(s);
    case "invoice": return invoiceUrl(s);
    case "purchase_order": return purchaseOrderUrl(s);
    case "work_order": return workOrderUrl(s);
    case "bid": return bidUrl(s);
    case "quote": return quoteUrl(s);
    case "change_order": return changeOrderUrl(s, job);
    default: return null;
  }
}

const shown = (v: unknown, f: FieldInfo | undefined): string => {
  if (v == null) return "";
  if (f?.type === "date") return formatDate(v);
  if (f?.type === "percent" && typeof v === "number") return `${Math.round(v * 1000) / 10}%`;
  if (f?.type === "money" && typeof v === "number") return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return String(v);
};

/** One filter as a sentence fragment, e.g. `Invoice Date: This year`, `Status is any of Sent, Paid`. */
export function describeFilter(f: FilterLike, fields: Map<string, FieldInfo>): string {
  const field = fields.get(f.field);
  const name = field?.label ?? f.field;
  const v = f.value;
  switch (f.op) {
    case "preset": {
      const p = v as { preset: string; n?: number };
      const label = PRESET_LABEL[p.preset] ?? p.preset;
      return `${name}: ${p.n != null ? label.replace("N", String(p.n)) : label}`;
    }
    case "open_as_of":
      return `${name.startsWith("Job: ") ? "Job open" : "Open"} as of ${v === "today" ? "today" : shown(v, field)}`;
    case "between": {
      const [a, b] = Array.isArray(v) ? v : [];
      return `${name} between ${shown(a, field)} and ${shown(b, field)}`;
    }
    case "is_empty": case "is_not_empty": case "is_true": case "is_false":
      return `${name} ${OP_LABEL[f.op]}`;
    default:
      return `${name} ${OP_LABEL[f.op] ?? f.op} ${Array.isArray(v) ? v.map((x) => shown(x, field)).join(", ") : shown(v, field)}`;
  }
}

/** Filters in words: one line each, and the OR groups as one line ("Any of: (A and B) or (C)"). */
export function describeFilters<F extends FilterLike>(filters: F[], fields: Map<string, FieldInfo>, each: (f: F) => string = (f) => describeFilter(f, fields)): string[] {
  if (!filters.length) return ["None (all records)"];
  const lines = filters.filter((f) => !f.group).map(each);
  const ids = [...new Set(filters.map((f) => f.group).filter((g): g is number => !!g))].sort((a, b) => a - b);
  const groups = ids.map((g) => filters.filter((f) => f.group === g).map(each));
  if (groups.length === 1) lines.push(...groups[0]); // one group alone is just more filters
  else if (groups.length) lines.push(`Any of: ${groups.map((g) => (g.length > 1 ? `(${g.join(" and ")})` : g[0])).join(" or ")}`);
  return lines;
}

/** The report's definition as Notes lines: what it reports on and how. */
export function describeDefinition(def: TemplateDefinition, fields: Map<string, FieldInfo>): [string, string][] {
  const label = (id: string) => fields.get(id)?.label ?? def.rowFormulas.find((r) => r.id === id)?.label ?? id;
  const valueLabel = (id: string) => {
    const v = def.values.find((x) => x.id === id);
    if (v) return v.label ?? (v.agg === "count" && !v.field ? "Count" : `${AGG_LABEL[v.agg]} of ${label(v.field ?? "")}`);
    return def.summaryFormulas.find((x) => x.id === id)?.label ?? label(id);
  };
  const lines: [string, string][] = [["Reports on", def.datasets?.length ? datasetsLabel(def.datasets) : DATASETS[def.dataset as DatasetId]?.label ?? def.dataset]];
  lines.push(["Columns", def.columns.length ? def.columns.map((c) => c.label ?? label(c.ref)).join(", ") : "None"]);
  lines.push(["Filters", def.filters.length ? describeFilters(def.filters, fields, (f) => describeFilter(f, fields) + (f.ask ? " (asked when running)" : "")).join("; ") : "None"]);
  if (def.groupBy.length) lines.push(["Grouped by", def.groupBy.map((g) => label(g.field) + (g.bucket ? ` by ${g.bucket}` : "")).join(" → ")]);
  if (def.pivot) lines.push(["Split into columns by", label(def.pivot.field) + (def.pivot.bucket ? ` by ${def.pivot.bucket}` : "")]);
  for (const v of def.values) {
    const where = v.where?.length ? ` where ${v.where.map((w) => describeFilter(w, fields)).join(" and ")}` : "";
    lines.push([`Value: ${valueLabel(v.id)}`, `${AGG_LABEL[v.agg]} of ${v.field ? label(v.field) : "records"}${where}`]);
  }
  for (const r of def.rowFormulas) lines.push([`Calculated column: ${r.label}`, r.expr]);
  for (const s of def.summaryFormulas) lines.push([`Calculated total: ${s.label}`, s.expr]);
  if (def.sort.length) lines.push(["Sorted by", def.sort.map((s) => `${valueLabel(s.ref)} (${s.dir === "asc" ? "ascending" : "descending"})`).join(", ")]);
  if (def.topN) lines.push(["Limited to", `Top ${def.topN}`]);
  for (const f of fields.values()) if (f.description && (def.columns.some((c) => c.ref === f.id) || def.values.some((v) => v.field === f.id))) lines.push([f.label, f.description]);
  return lines;
}
