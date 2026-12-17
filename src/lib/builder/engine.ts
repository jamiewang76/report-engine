import { dateInTimeZone, isoDate, roundMoney, sumMoney } from "@/lib/reports/format";
import { sortRows } from "@/lib/reports/grouping";
import { DATASETS, datasetsOf, fieldMap, readField, type CacheRow, type CombinedField, type DatasetId, type Field, type FieldContext } from "./catalog";
import { evaluate, parseFormula, type Expr } from "./formula";
import { closedFieldFor, resolveFilters, type ActiveFilter, type TemplateDefinition, splitFilterGroups } from "./template";

/**
 * Report Builder query engine (B2). Pure: no network, no database, no clock. The caller loads the org's cache rows
 * (always org-scoped by the store), passes `asOf` (today in the org's time zone) and runtime params, and gets a result
 * that the web page, the JSON API and the Excel/CSV exports all use.
 *
 * Order: org guard → job join → filters → row formulas → limit check → group / pivot → aggregates (incl. conditional)
 * → summary formulas → sort / Top N → preview.
 */

export const ENGINE_LIMITS = { maxRows: 50_000, previewRows: 500, maxTextPivotValues: 24, maxDatePivotColumns: 60 } as const;
export const BLANK_KEY = "\u0000blank";
export const BLANK_LABEL = "(blank)";

export type EngineInput = {
  def: TemplateDefinition;
  /** The catalog validateTemplate() returned for this org (incl. custom fields). */
  fields: Field[];
  orgId: string;
  /** Dataset rows from the cache (org-scoped by the store; rows of any other org are dropped here too). */
  rows: CacheRow[];
  /** The org's Jobs (deals) for `job.` fields; not needed for the Jobs dataset. */
  jobs?: CacheRow[];
  /** Today in the org's time zone (YYYY-MM-DD): relative date presets and "days past due" use it. */
  asOf: string;
  /** The org's time zone: every timestamp (columns, filters, groupings, pivots, date math) is its local calendar date. Default UTC. */
  timeZone?: string;
  tagNames?: ReadonlyMap<string, string>;
  /** "Ask when running" values by filter index ("0", "1"…). Missing = the filter's saved default, else no filter. */
  params?: Record<string, unknown>;
  limits?: Partial<typeof ENGINE_LIMITS>;
};

export type Cell = number | string | null;
export type ValueCells = Record<string, Cell>; // value ids + summary formula ids
export type EngineGroup = {
  key: string;
  label: string;
  level: number;
  count: number;
  values: ValueCells;
  /** Per pivot column (pivot only). */
  cells?: Record<string, ValueCells>;
  children: EngineGroup[];
};
export type OutColumn = { ref: string; label: string; format: "money" | "number" | "percent" | "date" | "text" | "boolean" | "tags"; link?: string };
export type OutValue = { id: string; label: string; format: "money" | "number" | "percent" | "date"; summary: boolean; /** sum | count | count_distinct | avg | min | max (not for summary formulas). */ agg?: string; /** A plain count of records (no field, no "only where"): equals the group's record count. */ recordCount?: boolean };

export type EngineResult =
  | { status: "too_many_rows" | "pivot_too_wide"; message: string; rowCount: number }
  | {
      status: "ok";
      rowCount: number; // matching records (before Top N)
      columns: OutColumn[];
      /** Matching records with the template's columns (sorted; Top N applied when not grouped). */
      rows: Record<string, unknown>[];
      preview: Record<string, unknown>[]; // first previewRows of `rows`
      truncated: boolean;
      values: OutValue[]; // value + summary formula columns, in order
      groupLabels: string[];
      groups: EngineGroup[]; // empty when not grouped
      pivot?: { label: string; columns: { key: string; label: string }[]; totals: Record<string, ValueCells> };
      totals: ValueCells; // grand total
      appliedFilters: ActiveFilter[];
    };

// ---------- values ----------

const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Normalize a raw field value to its type: dates → "YYYY-MM-DD", numbers → number, percents → fraction, tags → string[]. */
function normalize(f: Field, v: unknown, timeZone: string): unknown {
  switch (f.type) {
    case "date": return localDate(v, timeZone); // the company's calendar date (timestamps); date-only values keep theirs
    case "number": return num(v);
    case "percent": return num(v); // fractions, as the CRM sends them: 0.25 = 25%
    case "money": return num(v) == null ? null : roundMoney(v);
    case "boolean": return v === true || v === false ? v : null;
    case "tags": return Array.isArray(v) ? v.map(String) : [];
    default: return v == null || v === "" ? null : String(v);
  }
}

// ---------- dates ----------

/**
 * A stored date as a whole day number (days since 1970-01-01) in the org's calendar. Date-only values (YYYY-MM-DD, a
 * time with no zone, or exactly midnight UTC, which is how the CRM stores date-only fields) keep their date; real
 * timestamps (e.g. Create Date) take their local date in the org's time zone, so 11:30 pm local is still that day.
 */
export function localDate(v: unknown, timeZone: string): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v)) return v.slice(0, 10); // no zone: a calendar date
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return isoDate(v);
  const midnightUtc = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
  return midnightUtc ? d.toISOString().slice(0, 10) : dateInTimeZone(d, timeZone);
}

/** localDate as a whole day number (days since 1970-01-01), for date math. */
export function localDay(v: unknown, timeZone: string): number | null {
  const date = localDate(v, timeZone);
  return date == null ? null : Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

const ymd = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Monday of the week containing d. */
const weekStart = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

/** Inclusive range for a relative date preset, relative to `asOf` (the org's today). */
export function presetRange(preset: string, asOf: string, n = 0): { from: string; to: string } {
  const y = Number(asOf.slice(0, 4)), m = Number(asOf.slice(5, 7)), q = Math.floor((m - 1) / 3);
  switch (preset) {
    case "today": return { from: asOf, to: asOf };
    case "this_week": { const s = weekStart(asOf); return { from: s, to: addDays(s, 6) }; }
    case "this_month": return { from: ymd(y, m, 1), to: ymd(y, m + 1, 0) };
    case "last_month": return { from: ymd(y, m - 1, 1), to: ymd(y, m, 0) };
    case "this_quarter": return { from: ymd(y, q * 3 + 1, 1), to: ymd(y, q * 3 + 4, 0) };
    case "last_quarter": return { from: ymd(y, q * 3 - 2, 1), to: ymd(y, q * 3 + 1, 0) };
    case "this_year": return { from: ymd(y, 1, 1), to: ymd(y, 12, 31) };
    case "year_to_date": return { from: ymd(y, 1, 1), to: asOf };
    case "last_year": return { from: ymd(y - 1, 1, 1), to: ymd(y - 1, 12, 31) };
    case "last_n_days": return { from: addDays(asOf, -(n - 1)), to: asOf }; // n days including today
    case "next_n_days": return { from: asOf, to: addDays(asOf, n - 1) };    // n days including today
    default: throw new Error(`Unknown date preset ${preset}`);
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayLabel = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)}`;

/** Bucket key (sortable) + label for a date. */
export function dateBucket(d: string, bucket: string): { key: string; label: string } {
  const y = d.slice(0, 4), m = Number(d.slice(5, 7));
  switch (bucket) {
    case "day": return { key: d, label: dayLabel(d) };
    case "week": { const s = weekStart(d); return { key: s, label: `Week of ${dayLabel(s)}` }; }
    case "month": return { key: d.slice(0, 7), label: `${MONTHS[m - 1]} ${y}` };
    case "quarter": { const q = Math.floor((m - 1) / 3) + 1; return { key: `${y}-Q${q}`, label: `Q${q} ${y}` }; }
    case "year": return { key: y, label: y };
    default: throw new Error(`Unknown bucket ${bucket}`);
  }
}

/**
 * Grouped preview: share the row cap fairly across the lowest-level groups (in display order) so every group
 * shows some of its records, instead of the first N records in sort order leaving later groups empty.
 * Rows keep their sort order within a group; groups cut by Top N are left out.
 */
export function sharePreview(groups: EngineGroup[], detail: Record<string, unknown>[], cap: number): Record<string, unknown>[] {
  const order: string[] = [];
  const walk = (nodes: EngineGroup[], path: string[]) => {
    for (const n of nodes) n.children.length ? walk(n.children, [...path, n.key]) : order.push([...path, n.key].join("\u0001"));
  };
  walk(groups, []);
  const byLeaf = new Map<string, Record<string, unknown>[]>(order.map((k) => [k, []]));
  for (const r of detail) byLeaf.get((r.__g as string[]).join("\u0001"))?.push(r);
  const sizes = order.map((k) => byLeaf.get(k)!.length);
  // largest per-group share k with Σ min(size, k) ≤ cap, then hand out the remainder one each in group order
  let lo = 0, hi = Math.max(0, ...sizes);
  const used = (k: number) => sizes.reduce((s, n) => s + Math.min(n, k), 0);
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (used(mid) <= cap) lo = mid; else hi = mid - 1; }
  let spare = cap - used(lo);
  const out: Record<string, unknown>[] = [];
  order.forEach((k, i) => {
    let take = Math.min(sizes[i], lo);
    if (spare > 0 && sizes[i] > take) { take++; spare--; }
    out.push(...byLeaf.get(k)!.slice(0, take));
  });
  return out;
}

/** Every bucket from the first to the last key (pivot columns without gaps). */
function bucketRange(keys: string[], bucket: string, max: number): { key: string; label: string }[] | null {
  if (!keys.length) return [];
  const sorted = [...keys].sort();
  const out: { key: string; label: string }[] = [];
  const first = sorted[0], last = sorted[sorted.length - 1];
  let d = bucket === "quarter" ? `${first.slice(0, 4)}-${String((Number(first.slice(6)) - 1) * 3 + 1).padStart(2, "0")}-01`
    : bucket === "year" ? `${first}-01-01` : `${first}-01`;
  for (;;) {
    const b = dateBucket(d, bucket);
    if (b.key > last) return out;
    if (out.length >= max) return null;
    out.push(b);
    const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
    d = bucket === "month" ? ymd(y, m + 1, 1) : bucket === "quarter" ? ymd(y, m + 3, 1) : ymd(y + 1, 1, 1);
  }
}

// ---------- filters ----------

const lc = (v: unknown) => String(v).trim().toLocaleLowerCase("en");

function matches(type: Field["type"], op: string, v: unknown, arg: unknown, asOf: string): boolean {
  if (op === "is_empty") return v == null || (Array.isArray(v) && !v.length);
  if (op === "is_not_empty") return !(v == null || (Array.isArray(v) && !v.length));
  switch (type) {
    case "text": {
      if (op === "is_not") return v == null || lc(v) !== lc(arg);
      if (op === "none_of") return v == null || !(arg as unknown[]).some((a) => lc(a) === lc(v)); // blanks are "not any of"
      if (v == null) return false;
      if (op === "is") return lc(v) === lc(arg);
      if (op === "any_of") return (arg as unknown[]).some((a) => lc(a) === lc(v));
      if (op === "contains") return lc(v).includes(lc(arg));
      return false;
    }
    case "number": case "money": case "percent": {
      if (op === "ne") return v == null || v !== arg;
      if (v == null) return false;
      const x = v as number;
      switch (op) {
        case "eq": return x === arg;
        case "gt": return x > (arg as number);
        case "gte": return x >= (arg as number);
        case "lt": return x < (arg as number);
        case "lte": return x <= (arg as number);
        case "between": { const [a, b] = arg as number[]; return x >= a && x <= b; }
      }
      return false;
    }
    case "date": {
      if (v == null) return false;
      const d = v as string;
      switch (op) {
        case "on": return d === arg;
        case "before": return d < (arg as string);
        case "after": return d > (arg as string);
        case "between": { const [a, b] = arg as string[]; return d >= a && d <= b; }
        case "preset": { const p = arg as { preset: string; n?: number }; const r = presetRange(p.preset, asOf, p.n ?? 0); return d >= r.from && d <= r.to; }
      }
      return false;
    }
    case "boolean": return op === "is_true" ? v === true : v === false;
    case "tags": {
      const have = new Set((v as string[]).map(lc));
      const want = (arg as unknown[]).map(lc);
      return op === "has_any" ? want.some((w) => have.has(w)) : want.every((w) => have.has(w));
    }
  }
}

// ---------- aggregates ----------

type Rec = { row: CacheRow; job: CacheRow | null; v: Map<string, unknown> };

/** "Once per" sums: the key of the linked record each value belongs to (records without one are skipped). */
const ONCE_PER_KEY: Record<string, (r: Rec) => string | null> = {
  sum_per_job: (r) => (r.job ? String(r.job.id) : null),
};

function aggregateValue(agg: string, type: Field["type"] | "number" | null, recs: Rec[], read: ((r: Rec) => unknown) | null): Cell {
  if (agg === "count" && !read) return recs.length;
  const once = ONCE_PER_KEY[agg];
  if (once) {
    // Each linked record's value once (the first of its records here), summed: right on every level, since every level
    // (group, parent group, grand total, pivot cell) aggregates its own records.
    const seen = new Map<string, unknown>();
    for (const r of recs) {
      const k = once(r);
      if (k != null && !seen.has(k)) seen.set(k, read!(r));
    }
    return aggregateValue("sum", type, [...seen.values()].map((v) => ({ row: {}, job: null, v: new Map([["x", v]]) })), (r) => r.v.get("x"));
  }
  const vals = recs.map((r) => read!(r)).filter((x) => x != null && !(Array.isArray(x) && !x.length));
  switch (agg) {
    case "count": return vals.length;
    case "count_distinct": return new Set(vals.map((x) => (Array.isArray(x) ? x.join("|") : String(x)))).size;
    case "sum": return vals.length ? (type === "money" ? sumMoney(vals) : (vals as number[]).reduce((a, b) => a + b, 0)) : null;
    case "avg": {
      if (!vals.length) return null;
      const s = type === "money" ? sumMoney(vals) : (vals as number[]).reduce((a, b) => a + b, 0);
      return s / vals.length;
    }
    case "min": case "max": {
      if (!vals.length) return null;
      const sorted = [...vals].sort((a, b) => (typeof a === "number" ? (a as number) - (b as number) : String(a).localeCompare(String(b))));
      return (agg === "min" ? sorted[0] : sorted[sorted.length - 1]) as Cell;
    }
  }
  return null;
}

// ---------- the engine ----------

export function runTemplate(input: EngineInput): EngineResult {
  const { def, asOf } = input;
  const limits = { ...ENGINE_LIMITS, ...input.limits };
  const byId = fieldMap(input.fields);
  const ctx: FieldContext = { asOf, tagNames: input.tagNames };
  const tz = input.timeZone ?? "UTC"; // dates are the company's calendar dates
  const ds = DATASETS[def.dataset];
  const docs = datasetsOf(def);
  const rowNoun = docs.length > 1 ? "record" : ds.rowNoun;

  // 1. org guard (the store already scopes by org; this is a second check that never lets another org's row through)
  const own = (r: CacheRow) => r.org_id === undefined || r.org_id === input.orgId;
  const rows = input.rows.filter(own);

  // 2. job join: by job id, else (POs carry none) by job number
  const jobsById = new Map<string, CacheRow>();
  const jobsByNumber = new Map<string, CacheRow>();
  for (const j of (input.jobs ?? []).filter(own)) {
    jobsById.set(String(j.id), j);
    if (j.job_number != null && j.job_number !== "" && !jobsByNumber.has(String(j.job_number))) jobsByNumber.set(String(j.job_number), j);
  }
  const jobOf = (r: CacheRow): CacheRow | null => {
    const link = DATASETS[(r.__ds as DatasetId | undefined) ?? def.dataset]?.jobLink; // combined: each row's own document
    if (!link) return null;
    const id = r[link.dealIdColumn];
    if (id != null && id !== "" && jobsById.has(String(id))) return jobsById.get(String(id))!;
    const jn = link.jobNumberColumn ? r[link.jobNumberColumn] : null;
    return jn != null && jn !== "" ? jobsByNumber.get(String(jn)) ?? null : null;
  };

  const get = (rec: Rec, id: string): unknown => {
    if (rec.v.has(id)) return rec.v.get(id);
    const f = byId.get(id);
    let val: unknown = null;
    if (f) {
      if (id.startsWith("job.")) val = rec.job ? normalize(f, readField(f, rec.job, ctx), tz) : f.type === "tags" ? [] : null;
      else val = normalize(f, readField(f, rec.row, ctx, rec.job), tz);
    }
    rec.v.set(id, val);
    return val;
  };

  // 3. filters (saved, with "Ask when running" values from params)
  const resolved = resolveFilters(def, input.fields, input.params);
  if (!resolved.ok) throw new Error(`Invalid runtime values: ${resolved.errors.join("; ")}`); // callers validate first (400)
  const plan = splitFilterGroups(def.filters, resolved.filters);
  const applied = [...plan.all, ...plan.groups.flat()]; // what the report shows as its filters (an OR that matches everything is left out)
  const pass = (rec: Rec, list: { field: string; op: string; value?: unknown }[]) =>
    list.every((f) => {
      if (f.op === "open_as_of") {
        // won on or before the date, and not closed by then (no Closed Date, or closed after it)
        const d = f.value === "today" ? asOf : (f.value as string);
        const won = get(rec, f.field) as string | null, closed = get(rec, closedFieldFor(f.field)) as string | null;
        return won != null && won <= d && (closed == null || closed > d);
      }
      return matches(byId.get(f.field)!.type, f.op, get(rec, f.field), f.value, asOf);
    });

  const recs: Rec[] = [];
  for (const row of rows) {
    const rec: Rec = { row, job: jobOf(row), v: new Map() };
    if (pass(rec, plan.all) && (!plan.groups.length || plan.groups.some((g) => pass(rec, g)))) recs.push(rec);
  }

  // 4. limit (on matching records)
  if (recs.length > limits.maxRows) {
    return { status: "too_many_rows", rowCount: recs.length,
      message: `${recs.length.toLocaleString("en-US")} ${rowNoun}s match; the limit is ${limits.maxRows.toLocaleString("en-US")}. Narrow your filters.` };
  }

  // 5. row formulas (blank when every input is blank; ÷0 blank; money rounded to cents; a blank date blanks the result)
  const rowExprs = def.rowFormulas.map((rf) => ({ rf, expr: (parseFormula(rf.expr) as { expr: Expr }).expr }));
  const isDate = (id: string) => !def.rowFormulas.some((r) => r.id === id) && byId.get(id)?.type === "date";
  const dayOf = (rec: Rec, id: string): number | null => {
    const f = byId.get(id)!;
    const raw = id.startsWith("job.") ? (rec.job ? readField(f, rec.job, ctx) : null) : readField(f, rec.row, ctx, rec.job);
    return localDay(raw, tz);
  };
  const today = localDay(asOf, tz);
  for (const rec of recs) {
    for (const { rf, expr } of rowExprs) {
      const v = evaluate(expr, (id) => (isDate(id) ? dayOf(rec, id) : num(get(rec, id))), { isDate, today });
      rec.v.set(rf.id, v == null ? null : rf.format === "money" ? roundMoney(v) : v);
    }
  }

  // value definitions
  const typeOf = (id: string | undefined): Field["type"] | "number" | null => {
    if (!id) return null;
    const rf = def.rowFormulas.find((x) => x.id === id);
    if (rf) return rf.format === "money" ? "money" : "number";
    return byId.get(id)?.type ?? null;
  };
  const summaryExprs = def.summaryFormulas.map((sf) => ({ sf, expr: (parseFormula(sf.expr) as { expr: Expr }).expr }));
  const valuesFor = (subset: Rec[]): ValueCells => {
    const out: ValueCells = {};
    for (const v of def.values) {
      const scoped = v.where?.length ? subset.filter((r) => pass(r, v.where!)) : subset;
      out[v.id] = aggregateValue(v.agg, typeOf(v.field), scoped, v.field ? (r) => get(r, v.field!) : null);
    }
    for (const { sf, expr } of summaryExprs) {
      const val = evaluate(expr, (id) => num(out[id]));
      out[sf.id] = val == null ? null : sf.format === "money" ? roundMoney(val) : val;
    }
    return out;
  };

  // 6. grouping keys
  const keyOf = (rec: Rec, field: string, bucket?: string): { key: string; label: string } => {
    const f = byId.get(field)!;
    const v = get(rec, field);
    if (v == null) return { key: BLANK_KEY, label: BLANK_LABEL };
    if (f.type === "date") return dateBucket(v as string, bucket ?? "month");
    if (f.type === "boolean") return { key: v ? "1" : "0", label: v ? "Yes" : "No" };
    return { key: lc(v), label: String(v).trim() };
  };
  const isDateField = (field: string) => byId.get(field)?.type === "date";
  /** Fixed order for fields that define one (e.g. Aging); null to fall back to alphabetical. Values not in the list go last. */
  const byOrder = (field: string, a: string, b: string): number | null => {
    const order = byId.get(field)?.order;
    if (!order) return null;
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? order.length : ia) - (ib < 0 ? order.length : ib) || null;
  };

  // pivot columns
  let pivotCols: { key: string; label: string }[] | undefined;
  if (def.pivot) {
    const p = def.pivot;
    const seen = new Map<string, string>();
    let blank = false;
    for (const r of recs) {
      const k = keyOf(r, p.field, p.bucket);
      if (k.key === BLANK_KEY) blank = true; else if (!seen.has(k.key)) seen.set(k.key, k.label);
    }
    if (isDateField(p.field)) {
      const range = bucketRange([...seen.keys()], p.bucket ?? "month", limits.maxDatePivotColumns);
      if (!range) {
        return { status: "pivot_too_wide", rowCount: recs.length,
          message: `More than ${limits.maxDatePivotColumns} ${p.bucket ?? "month"} columns. Narrow the date range or split by a longer period.` };
      }
      pivotCols = range;
    } else {
      if (seen.size > limits.maxTextPivotValues) {
        return { status: "pivot_too_wide", rowCount: recs.length,
          message: `"${byId.get(p.field)!.label}" has ${seen.size} different values; split-into-columns allows at most ${limits.maxTextPivotValues}. Filter it or choose another field.` };
      }
      pivotCols = [...seen].map(([key, label]) => ({ key, label })).sort((a, b) => byOrder(p.field, a.label, b.label) ?? a.label.localeCompare(b.label, "en", { sensitivity: "base", numeric: true }));
    }
    if (blank) pivotCols.push({ key: BLANK_KEY, label: BLANK_LABEL });
  }
  const pivotCells = (subset: Rec[]) => {
    if (!def.pivot || !pivotCols) return undefined;
    const by = new Map<string, Rec[]>();
    for (const r of subset) {
      const k = keyOf(r, def.pivot.field, def.pivot.bucket).key;
      (by.get(k) ?? by.set(k, []).get(k)!).push(r);
    }
    const cells: Record<string, ValueCells> = {};
    for (const c of pivotCols) cells[c.key] = by.has(c.key) ? valuesFor(by.get(c.key)!) : valuesFor([]);
    return cells;
  };

  // 7. groups with values per node
  const sortGroups = (nodes: EngineGroup[], level: number): EngineGroup[] => {
    const g = def.groupBy[level];
    const byDefault = [...nodes].sort((a, b) => {
      if (a.key === BLANK_KEY || b.key === BLANK_KEY) return a.key === b.key ? 0 : a.key === BLANK_KEY ? 1 : -1;
      return isDateField(g.field) ? a.key.localeCompare(b.key) : byOrder(g.field, a.label, b.label) ?? a.label.localeCompare(b.label, "en", { sensitivity: "base", numeric: true });
    });
    const s = def.sort.find((x) => def.values.some((v) => v.id === x.ref) || def.summaryFormulas.some((f) => f.id === x.ref) || x.ref === g.field);
    if (!s) return byDefault;
    if (s.ref === g.field) return s.dir === "asc" ? byDefault : [...byDefault].reverse();
    return sortRows(byDefault.map((n) => ({ ...n.values, __n: n })), { key: s.ref, dir: s.dir }).map((x) => x.__n as EngineGroup);
  };
  const build = (subset: Rec[], level: number): EngineGroup[] => {
    const g = def.groupBy[level];
    const by = new Map<string, { label: string; recs: Rec[] }>();
    for (const r of subset) {
      const k = keyOf(r, g.field, g.bucket);
      const e = by.get(k.key) ?? by.set(k.key, { label: k.label, recs: [] }).get(k.key)!;
      e.recs.push(r);
    }
    const nodes = [...by].map(([key, e]) => ({
      key, label: e.label, level, count: e.recs.length,
      values: valuesFor(e.recs),
      cells: pivotCells(e.recs),
      children: level + 1 < def.groupBy.length ? build(e.recs, level + 1) : [],
    }));
    return sortGroups(nodes, level);
  };
  let groups = def.groupBy.length ? build(recs, 0) : [];

  // 8. detail rows (columns), sorted; Top N applies to top-level groups when grouped, else to rows
  const columns: OutColumn[] = def.columns.map((c) => {
    const f = byId.get(c.ref);
    const rf = def.rowFormulas.find((x) => x.id === c.ref);
    const format = (c.format ?? rf?.format ?? f?.type ?? "number") as OutColumn["format"];
    return { ref: c.ref, label: c.label ?? rf?.label ?? f?.label ?? c.ref, format, link: f?.link };
  });
  let detail = recs.map((rec) => {
    const out: Record<string, unknown> = { _id: rec.row.id };
    for (const c of columns) {
      out[c.ref] = get(rec, c.ref);
      if (c.link) out[`${c.ref}__id`] = c.ref.startsWith("job.") ? rec.job?.id ?? null : rec.row.id;
      const cf = byId.get(c.ref) as CombinedField | undefined;
      if (cf?.rowLink) out[`${c.ref}__link`] = cf.perDataset[rec.row.__ds as DatasetId]?.link ?? null; // this row's own kind of record
    }
    if (columns.some((c) => c.link)) out.__job = rec.job?.id ?? (rec.row.deal_id as string | null | undefined) ?? null; // some CRM links need the job
    if (def.groupBy.length) out.__g = def.groupBy.map((g) => keyOf(rec, g.field, g.bucket).key); // the groups this record is in
    if (def.groupBy.length) { // listed under its group (page and Excel): its own values, and its column when split
      if (def.pivot) out.__p = keyOf(rec, def.pivot.field, def.pivot.bucket).key;
      out.__v = valuesFor([rec]);
    }
    return out;
  });
  const rowSort = def.sort.filter((s) => def.columns.some((c) => c.ref === s.ref));
  for (const s of [...rowSort].reverse()) detail = sortRows(detail, { key: s.ref, dir: s.dir }); // stable: first sort wins
  if (def.topN) {
    if (groups.length) groups = groups.slice(0, def.topN);
    else detail = detail.slice(0, def.topN);
  }

  const values: OutValue[] = [
    ...def.values.map((v) => {
      const t = typeOf(v.field);
      const fmt = v.format ?? (v.agg === "count" || v.agg === "count_distinct" ? "number" : t === "money" ? "money" : t === "percent" ? "percent" : t === "date" ? "date" : "number");
      const fl = v.field ? (byId.get(v.field)?.label ?? def.rowFormulas.find((x) => x.id === v.field)?.label ?? v.field) : null;
      const auto = v.agg === "count" && !fl ? "Count" : `${{ sum: "Sum", count: "Count", count_distinct: "Distinct", avg: "Average", min: "Min", max: "Max", sum_per_job: "Sum (once per job)" }[v.agg]} of ${fl}`;
      return { id: v.id, label: v.label ?? auto, format: fmt as OutValue["format"], summary: false, agg: v.agg, ...(v.agg === "count" && !v.field && !v.where?.length ? { recordCount: true } : {}) };
    }),
    ...def.summaryFormulas.map((sf) => ({ id: sf.id, label: sf.label, format: (sf.format === "text" ? "number" : sf.format) as OutValue["format"], summary: true })),
  ];

  const pivotTotals = pivotCells(recs);
  const preview = def.groupBy.length ? sharePreview(groups, detail, limits.previewRows) : detail.slice(0, limits.previewRows);
  return {
    status: "ok",
    rowCount: recs.length,
    columns,
    rows: detail,
    preview,
    truncated: detail.length > preview.length,
    values,
    groupLabels: def.groupBy.map((g) => byId.get(g.field)!.label + (g.bucket ? ` (${g.bucket})` : "")),
    groups,
    pivot: def.pivot && pivotCols ? { label: byId.get(def.pivot.field)!.label, columns: pivotCols, totals: pivotTotals! } : undefined,
    totals: valuesFor(recs),
    appliedFilters: applied,
  };
}

