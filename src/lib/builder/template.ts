import { z } from "zod";
import { aggregatesFor, canGroup, canPivot, catalogForDef, combinable, CAPABILITIES, DATASETS, datasetsLabel, datasetsOf, DOCUMENT_NAME, fieldMap, type CombinedField, type CustomField, type DatasetId, type Field, type FieldType } from "./catalog";
import { formulaType, parseFormula, usesFunctions } from "./formula";

/**
 * Report Builder template definition, schemaVersion 1 (B1). Stored as JSON in report_templates.definition.
 * `validateTemplate` checks the shape (zod) and then the meaning against the dataset's field catalog for the org,
 * returning every problem as a plain-English message that names the field by its label.
 */

export const SCHEMA_VERSION = 1;
export const LIMITS = { columns: 30, filters: 20, groupBy: 2, values: 20, formulas: 10, sort: 3, topN: 1000, whereFilters: 5, orGroups: 5 } as const;

export const TEXT_OPS = ["is", "is_not", "any_of", "none_of", "contains", "is_empty", "is_not_empty"] as const;
export const NUMBER_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "between", "is_empty", "is_not_empty"] as const;
export const DATE_OPS = ["on", "before", "after", "between", "preset", "open_as_of", "is_empty", "is_not_empty"] as const;

/**
 * "Open as of": jobs won on or before the date and not closed by then (Closed Date empty or after it). Only on Won Date
 * (Jobs) and Job: Won Date (other datasets); it also reads the job's Closed Date. Value: a date, or "today".
 */
export const OPEN_AS_OF_FIELDS = ["won_date", "job.won_date"];
export const closedFieldFor = (wonField: string) => wonField.replace(/won_date$/, "closed_date");
/** The conditions a field offers (its type's, minus "Open as of" except on Won Date). */
export const opsFor = (f: { id: string; type: FieldType }): readonly string[] =>
  f.type === "date" && !OPEN_AS_OF_FIELDS.includes(f.id) ? OPS_BY_TYPE.date.filter((o) => o !== "open_as_of") : OPS_BY_TYPE[f.type];
export const BOOLEAN_OPS = ["is_true", "is_false"] as const;
export const TAG_OPS = ["has_any", "has_all"] as const;
export const DATE_PRESETS = [
  "today", "this_week", "this_month", "last_month", "this_quarter", "last_quarter",
  "this_year", "year_to_date", "last_year", "last_n_days", "next_n_days",
] as const;
export const GROUP_BUCKETS = ["day", "week", "month", "quarter", "year"] as const;
export const PIVOT_BUCKETS = ["month", "quarter", "year"] as const;

export const OPS_BY_TYPE: Record<FieldType, readonly string[]> = {
  text: TEXT_OPS, number: NUMBER_OPS, money: NUMBER_OPS, percent: NUMBER_OPS, date: DATE_OPS, boolean: BOOLEAN_OPS, tags: TAG_OPS,
};
const ALL_OPS = [...new Set([...TEXT_OPS, ...NUMBER_OPS, ...DATE_OPS, ...BOOLEAN_OPS, ...TAG_OPS])] as [string, ...string[]];
export const OP_LABEL: Record<string, string> = {
  is: "is", is_not: "is not", any_of: "is any of", none_of: "is not any of", contains: "contains", is_empty: "is empty", is_not_empty: "is not empty",
  eq: "=", ne: "≠", gt: ">", gte: "≥", lt: "<", lte: "≤", between: "between", open_as_of: "open as of", on: "on", before: "before", after: "after",
  preset: "relative date", is_true: "is yes", is_false: "is no", has_any: "has any of", has_all: "has all of",
};
const TYPE_LABEL: Record<FieldType, string> = {
  text: "text fields", number: "numbers", money: "money fields", percent: "percents", date: "dates", boolean: "yes/no fields", tags: "tags",
};

// ---------- shape ----------

const fieldRef = z.string().min(1).max(100);
const valueId = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "use lowercase letters, digits and _ (start with a letter)");
const label = z.string().trim().min(1).max(80);
const format = z.enum(["money", "number", "percent", "date", "text"]);

const filterShape = z.object({
  /** Stable id: "Ask when running" answers (and links) are keyed by it, so reordering filters can't mix them up. */
  id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(),
  field: fieldRef,
  /** OR group (1, 2…): a record matches when it matches every filter without a group, and every filter of at least one group. */
  group: z.number().int().min(1).max(LIMITS.orGroups).optional(),
  op: z.enum(ALL_OPS),
  value: z.unknown().optional(),
  ask: z.boolean().optional(), // "Ask when running": the value is a runtime prompt (value = default, optional)
  label: label.optional(),
}).strict();

export const templateSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  dataset: z.enum(Object.keys(DATASETS) as [DatasetId, ...DatasetId[]]),
  /** Several documents in one report (Bids/Quotes/Change Orders, or POs/WOs); `dataset` is the first of them. */
  datasets: z.array(z.enum(Object.keys(DATASETS) as [DatasetId, ...DatasetId[]])).min(2).max(3).optional(),
  columns: z.array(z.object({ ref: fieldRef, label: label.optional(), format: format.optional() }).strict()).max(LIMITS.columns).default([]),
  filters: z.array(filterShape).max(LIMITS.filters).default([]),
  groupBy: z.array(z.object({ field: fieldRef, bucket: z.enum(GROUP_BUCKETS).optional() }).strict()).max(LIMITS.groupBy).default([]),
  pivot: z.object({ field: fieldRef, bucket: z.enum(PIVOT_BUCKETS).optional() }).strict().optional(),
  values: z.array(z.object({
    id: valueId,
    agg: z.enum(["sum", "count", "count_distinct", "avg", "min", "max", "sum_per_job"]),
    field: fieldRef.optional(), // omitted for count = number of records
    where: z.array(filterShape.omit({ ask: true, label: true, id: true, group: true })).max(LIMITS.whereFilters).optional(), // conditional (SUM IF / COUNT IF)
    label: label.optional(),
    format: format.optional(),
  }).strict()).max(LIMITS.values).default([]),
  rowFormulas: z.array(z.object({ id: valueId, label, expr: z.string(), format: format.default("number") }).strict()).max(LIMITS.formulas).default([]),
  summaryFormulas: z.array(z.object({ id: valueId, label, expr: z.string(), format: format.default("number") }).strict()).max(LIMITS.formulas).default([]),
  sort: z.array(z.object({ ref: fieldRef, dir: z.enum(["asc", "desc"]) }).strict()).max(LIMITS.sort).default([]),
  topN: z.number().int().min(1).max(LIMITS.topN).optional(),
  chart: z.object({ type: z.enum(["bar", "line"]), values: z.array(valueId).min(1).max(2) }).strict().optional(),
}).strict();

export type TemplateDefinition = z.infer<typeof templateSchema>;
export type TemplateFilter = TemplateDefinition["filters"][number];
export type ValidationResult = { ok: true; value: TemplateDefinition; fields: Field[] } | { ok: false; errors: string[] };

// ---------- meaning ----------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 200;
const isTextList = (v: unknown, max: number) => Array.isArray(v) && v.length >= 1 && v.length <= max && v.every(isText);

/** Why this filter value is invalid, or null if fine. */
function badValue(type: FieldType, op: string, v: unknown): string | null {
  if (op === "is_empty" || op === "is_not_empty" || op === "is_true" || op === "is_false") return v === undefined || v === null ? null : "takes no value";
  switch (type) {
    case "text":
      if (op === "any_of" || op === "none_of") return isTextList(v, 100) ? null : "needs a list of 1–100 values";
      return isText(v) ? null : "needs a value (up to 200 characters)";
    case "number": case "money": case "percent":
      if (op === "between") return Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]) && v[0] <= v[1] ? null : "needs two numbers, low to high";
      return isNum(v) ? null : "needs a number";
    case "date":
      if (op === "between") return Array.isArray(v) && v.length === 2 && isDate(v[0]) && isDate(v[1]) && v[0] <= v[1] ? null : "needs two dates (YYYY-MM-DD), earliest first";
      if (op === "preset") {
        const p = v as { preset?: string; n?: unknown } | undefined;
        if (!p || typeof p !== "object" || !DATE_PRESETS.includes(p.preset as never)) return `needs one of: ${DATE_PRESETS.join(", ")}`;
        const needsN = p.preset === "last_n_days" || p.preset === "next_n_days";
        if (needsN) return Number.isInteger(p.n) && (p.n as number) >= 1 && (p.n as number) <= 3650 ? null : "needs a number of days (1–3650)";
        return p.n === undefined ? null : "takes no number of days";
      }
      if (op === "open_as_of") return v === "today" || isDate(v) ? null : "needs a date (YYYY-MM-DD) or today";
      return isDate(v) ? null : "needs a date (YYYY-MM-DD)";
    case "tags":
      return isTextList(v, 50) ? null : "needs a list of 1–50 tags";
    default:
      return "has an unsupported value";
  }
}

export type ActiveFilter = { index: number; id?: string; group?: number; field: string; op: string; value: unknown };

/**
 * The filters to apply, split: every record must match `all`, and (when there are groups) every filter of at least one
 * group. A group left with no condition (its asked filters answered "(All)") matches every record, so the OR is dropped.
 */
export function splitFilterGroups<F extends { group?: number }>(defFilters: readonly { group?: number }[], active: F[]): { all: F[]; groups: F[][] } {
  const all = active.filter((f) => !f.group);
  const ids = [...new Set(defFilters.map((f) => f.group).filter((g): g is number => !!g))].sort((a, b) => a - b);
  const groups = ids.map((g) => active.filter((f) => f.group === g));
  return { all, groups: groups.some((g) => !g.length) ? [] : groups };
}

/**
 * Filters with a stable id each (definitions saved before ids get f1, f2… in their order, skipping ids already taken).
 * Ids that are already there never change.
 */
export function withFilterIds<F extends { id?: string }>(filters: F[]): (F & { id: string })[] {
  const taken = new Set(filters.map((f) => f.id).filter(Boolean) as string[]);
  let n = 1;
  return filters.map((f) => {
    if (f.id) return f as F & { id: string };
    while (taken.has(`f${n}`)) n++;
    taken.add(`f${n}`);
    return { ...f, id: `f${n}` };
  });
}

/**
 * The filters a run applies: saved filters, with "Ask when running" answers from `params`, keyed by the filter's id
 * (older links keyed by position, "0", "1"…, still work).
 * Runtime answers come from the request, so they are validated like saved values. An asked filter with no answer and
 * no saved default is skipped ("All").
 */
export function resolveFilters(
  def: TemplateDefinition, fields: Field[], params: Record<string, unknown> = {},
): { ok: true; filters: ActiveFilter[] } | { ok: false; errors: string[] } {
  const byId = fieldMap(fields);
  const out: ActiveFilter[] = [];
  const errors: string[] = [];
  const filters = withFilterIds(def.filters);
  const keyOf = new Map<number, string>(); // filter index → the params key that answers it
  for (const k of Object.keys(params)) {
    const byKey = filters.findIndex((f) => f.id === k);
    const i = byKey >= 0 ? byKey : /^\d+$/.test(k) ? Number(k) : -1; // id, else a position (older links)
    if (i < 0 || !filters[i]?.ask) { errors.push(`Runtime value "${k}": there is no "Ask when running" filter ${k}`); continue; }
    if (byKey >= 0 || !keyOf.has(i)) keyOf.set(i, k); // an id wins over a position
  }
  filters.forEach((f, i) => {
    const k = keyOf.get(i);
    const asked = f.ask && k !== undefined && params[k] !== null && params[k] !== "";
    const value = asked ? params[k!] : f.value;
    const noValueOp = ["is_empty", "is_not_empty", "is_true", "is_false"].includes(f.op);
    if (!noValueOp && value === undefined) return;
    const field = byId.get(f.field);
    if (!field) { errors.push(`Filter ${i + 1}: unknown field`); return; }
    const bad = asked ? badValue(field.type, f.op, value) : null;
    if (bad) { errors.push(`"${f.label ?? field.label}" ${OP_LABEL[f.op] ?? f.op}: ${bad}`); return; }
    out.push({ index: i, id: f.id, ...(f.group ? { group: f.group } : {}), field: f.field, op: f.op, value: noValueOp ? undefined : value });
  });
  return errors.length ? { ok: false, errors } : { ok: true, filters: out };
}

/**
 * Validate a template definition for one org (its Job custom fields extend the catalog).
 * Returns the parsed definition (with defaults filled in) or a list of messages.
 */
export function validateTemplate(input: unknown, customFields: readonly CustomField[] = []): ValidationResult {
  const parsed = templateSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`) };
  }
  const t = parsed.data;
  const dupFilterIds = t.filters.map((f) => f.id).filter((x, i, a) => x && a.indexOf(x) !== i);
  if (dupFilterIds.length) return { ok: false, errors: [`Filters: the id "${dupFilterIds[0]}" is used twice`] };
  t.filters = withFilterIds(t.filters); // older definitions get ids on read; saving keeps them
  if (t.datasets) {
    const docs = combinable(t.datasets);
    if (!docs) return { ok: false, errors: [`${t.datasets.map((d) => DATASETS[d].label).join(" and ")} can't be in one report (Bids, Quotes and Change Orders can; so can Purchase Orders and Work Orders)`] };
    t.datasets = docs; // the group's order
    t.dataset = docs[0];
  }
  const fields = catalogForDef(t, customFields);
  const byId = fieldMap(fields);
  const errors: string[] = [];
  const name = (f: Field) => `"${f.label}"`;
  const reportsOn = datasetsLabel(datasetsOf(t));

  /** shared: the field must be on every chosen document (everything but columns, when several are combined). */
  const field = (ref: string, where: string, shared = true): Field | null => {
    const f = byId.get(ref);
    if (!f) errors.push(`${where}: "${ref}" isn't a field of ${reportsOn}`);
    else if (shared && (f as CombinedField).partial) {
      const on = Object.keys((f as CombinedField).perDataset).map((d) => DOCUMENT_NAME[d as DatasetId] + "s").join(" and ");
      errors.push(`${where}: ${name(f)} is only on ${on}; with several documents, only fields they all have can be used here (any field can be a column)`);
      return null;
    }
    return f ?? null;
  };

  const checkFilter = (flt: { field: string; op: string; value?: unknown; ask?: boolean }, where: string) => {
    const f = field(flt.field, where);
    if (!f) return;
    if (!CAPABILITIES[f.type].filterable) { errors.push(`${where} (${name(f)}): this field can't be filtered`); return; }
    if (!OPS_BY_TYPE[f.type].includes(flt.op)) {
      errors.push(`${where} (${name(f)}): "${OP_LABEL[flt.op] ?? flt.op}" isn't available for ${TYPE_LABEL[f.type]}`);
      return;
    }
    if (flt.op === "open_as_of" && !opsFor(f).includes("open_as_of")) {
      errors.push(`${where} (${name(f)}): "Open as of" works on Won Date (it also uses Closed Date)`);
      return;
    }
    if (flt.ask && flt.value === undefined) return; // asked when running; no default
    const bad = badValue(f.type, flt.op, flt.value);
    if (bad) errors.push(`${where} (${name(f)} ${OP_LABEL[flt.op]}): ${bad}`);
  };

  // ids of values and formulas: unique, and never shadowing a field id
  const ids = new Set<string>();
  for (const [kind, list] of [["Value", t.values], ["Calculated column", t.rowFormulas], ["Summary formula", t.summaryFormulas]] as const) {
    for (const x of list) {
      if (byId.has(x.id)) errors.push(`${kind} "${x.id}": this id is already a field name; pick another`);
      else if (ids.has(x.id)) errors.push(`${kind} "${x.id}": the id is used twice`);
      ids.add(x.id);
    }
  }

  // filters
  t.filters.forEach((flt, i) => checkFilter(flt, `Filter ${i + 1}`));

  // row formulas: numeric and date fields, earlier row formulas; dates only as date - date (days) or DAYS()
  const rowIds = new Set<string>();
  const numeric = (f: Field | undefined) => !!f && (f.type === "number" || f.type === "money" || f.type === "percent");
  for (const rf of t.rowFormulas) {
    const p = parseFormula(rf.expr);
    if (!p.ok) { errors.push(`Calculated column "${rf.label}": ${p.error}`); continue; }
    let refsOk = true;
    for (const r of p.refs) {
      if (rowIds.has(r)) continue;
      const f = byId.get(r);
      if (f && (f as CombinedField).partial) { field(r, `Calculated column "${rf.label}"`); refsOk = false; continue; }
      if (!f) { errors.push(`Calculated column "${rf.label}": "${r}" isn't a field or an earlier calculated column`); refsOk = false; }
      else if (!numeric(f) && f.type !== "date") { errors.push(`Calculated column "${rf.label}": ${name(f)} isn't a number or a date, so it can't be used in a formula`); refsOk = false; }
    }
    if (refsOk) {
      const ty = formulaType(p.expr, (id) => (byId.get(id)?.type === "date" && !rowIds.has(id) ? "date" : "number"));
      if (!ty.ok) errors.push(`Calculated column "${rf.label}": ${ty.error}`);
      else if (rf.format !== "number" && (usesFunctions(p.expr) || p.refs.some((r) => !rowIds.has(r) && byId.get(r)?.type === "date"))) {
        errors.push(`Calculated column "${rf.label}": date math gives a number of days, so choose the Number format`);
      }
    }
    rowIds.add(rf.id);
  }

  // columns: fields or row formulas
  t.columns.forEach((c, i) => { if (!rowIds.has(c.ref)) field(c.ref, `Column ${i + 1}`, false); });
  const dupCols = t.columns.map((c) => c.ref).filter((r, i, a) => a.indexOf(r) !== i);
  if (dupCols.length) errors.push(`Columns: ${[...new Set(dupCols)].map((r) => `"${byId.get(r)?.label ?? r}"`).join(", ")} added more than once`);

  // values (aggregates), optionally conditional
  const valueIds = new Set<string>();
  t.values.forEach((v, i) => {
    const where = `Value ${i + 1}${v.label ? ` ("${v.label}")` : ""}`;
    if (!v.field) {
      if (v.agg !== "count") errors.push(`${where}: choose a field to ${v.agg.replace("_", " ")}`);
    } else {
      const f = rowIds.has(v.field) ? null : field(v.field, where);
      if (v.agg === "sum_per_job" && (rowIds.has(v.field) || (f && !f.id.startsWith("job.")))) {
        errors.push(`${where}: "Sum, once per job" is for Job fields (e.g. Job: Contract Total); use Sum for this one`);
      } else if (f && !aggregatesFor(f).includes(v.agg)) {
        errors.push(`${where}: ${name(f)} can't be ${({ sum: "summed", avg: "averaged", min: "used for a minimum", max: "used for a maximum", count: "counted", count_distinct: "counted", sum_per_job: "summed once per job" } as const)[v.agg]}`
          + (f.type === "percent" && (v.agg === "sum" || v.agg === "avg") ? "; use a summary formula (e.g. SUM(Profit) / SUM(Pre-tax)) so the total is weighted" : ""));
      }
      if (rowIds.has(v.field) && v.agg === "count_distinct") errors.push(`${where}: count distinct isn't available for calculated columns`);
    }
    (v.where ?? []).forEach((w, j) => checkFilter(w, `${where}, condition ${j + 1}`));
    valueIds.add(v.id);
  });

  // summary formulas: over values and earlier summary formulas
  const summaryIds = new Set<string>();
  for (const sf of t.summaryFormulas) {
    const p = parseFormula(sf.expr);
    if (!p.ok) { errors.push(`Summary formula "${sf.label}": ${p.error}`); continue; }
    if (usesFunctions(p.expr)) errors.push(`Summary formula "${sf.label}": DAYS and TODAY work in calculated columns (per record), not in summary formulas`);
    for (const r of p.refs) {
      if (!valueIds.has(r) && !summaryIds.has(r)) errors.push(`Summary formula "${sf.label}": "${r}" isn't a value or an earlier summary formula`);
    }
    summaryIds.add(sf.id);
  }

  // grouping and pivot
  const groupFields = new Set<string>();
  t.groupBy.forEach((g, i) => {
    const where = `Row grouping ${i + 1}`;
    const f = field(g.field, where);
    if (!f) return;
    if (!canGroup(f)) errors.push(`${where}: ${name(f)} can't be grouped (only text, date and yes/no fields)`);
    if (f.type === "date" && !g.bucket) errors.push(`${where}: choose how to group ${name(f)} (day, week, month, quarter or year)`);
    if (f.type !== "date" && g.bucket) errors.push(`${where}: ${name(f)} isn't a date, so it can't be grouped by ${g.bucket}`);
    if (groupFields.has(g.field)) errors.push(`${where}: ${name(f)} is already a grouping level`);
    groupFields.add(g.field);
  });
  if (t.pivot) {
    const f = field(t.pivot.field, "Split into columns by");
    if (f) {
      if (!canPivot(f)) errors.push(`Split into columns by: ${name(f)} can't be used (only text, date and yes/no fields)`);
      if (f.type === "date" && !t.pivot.bucket) errors.push(`Split into columns by: choose month, quarter or year for ${name(f)}`);
      if (f.type !== "date" && t.pivot.bucket) errors.push(`Split into columns by: ${name(f)} isn't a date, so it can't be split by ${t.pivot.bucket}`);
      if (groupFields.has(t.pivot.field)) errors.push(`Split into columns by: ${name(f)} is already a row grouping`);
    }
    if (!t.values.length) errors.push("Split into columns by: add at least one value (e.g. a sum or count) to show in the columns");
  }

  if (!t.columns.length && !t.values.length) errors.push("Add at least one column or value");
  if (t.summaryFormulas.length && !t.values.length) errors.push("Summary formulas need at least one value");

  // sort, top N, chart
  const sortable = new Set([...t.columns.map((c) => c.ref), ...valueIds, ...summaryIds, ...groupFields]);
  t.sort.forEach((s, i) => {
    if ((byId.get(s.ref) as CombinedField | undefined)?.partial) { field(s.ref, `Sort ${i + 1}`); return; }
    if (!sortable.has(s.ref)) errors.push(`Sort ${i + 1}: "${byId.get(s.ref)?.label ?? s.ref}" isn't a column, value, summary formula or grouping in this report`);
  });
  if (t.topN && !t.sort.length) errors.push("Top N needs a sort (which rows are the top ones?)");
  if (t.chart) {
    if (!t.groupBy.length && !t.pivot) errors.push("Chart: add a row grouping or split into columns to chart");
    for (const id of t.chart.values) if (!valueIds.has(id) && !summaryIds.has(id)) errors.push(`Chart: "${id}" isn't a value or summary formula`);
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: t, fields };
}
