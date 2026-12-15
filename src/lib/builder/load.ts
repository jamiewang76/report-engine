import type { CacheCondition, CacheTable, Store } from "@/lib/store/types";
import { columnsFor, DATASETS, fieldMap, type CacheRow, type Field } from "./catalog";
import { presetRange } from "./engine";
import { parseFormula } from "./formula";
import type { ActiveFilter, TemplateDefinition } from "./template";

/**
 * Report Builder data loader: reads only what a template needs from the org's cache (store().cache(orgId), always
 * org-scoped), with simple filters pushed down to the database. Pushdown is a SUPERSET of the engine's filter (the
 * engine re-applies every filter), so it only reduces how much is read.
 */

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const ascii = (v: unknown) => typeof v === "string" && /^[\x20-\x7e]*$/.test(v); // case-folding identical in JS and SQL

/** Fields (own and `job.`) a template reads. */
export function fieldsUsed(def: TemplateDefinition, fields: Field[]): Field[] {
  const byId = fieldMap(fields);
  const refs = new Set<string>([
    ...def.columns.map((c) => c.ref),
    ...def.filters.map((f) => f.field),
    ...def.groupBy.map((g) => g.field),
    ...(def.pivot ? [def.pivot.field] : []),
    ...def.values.flatMap((v) => [...(v.field ? [v.field] : []), ...(v.where ?? []).map((w) => w.field)]),
    ...def.rowFormulas.flatMap((rf) => { const p = parseFormula(rf.expr); return p.ok ? p.refs : []; }),
    ...def.sort.map((s) => s.ref),
  ]);
  return [...refs].map((r) => byId.get(r)).filter((f): f is Field => !!f);
}

/** Database conditions for the active filters on the dataset's own cache columns (dates, ASCII text, yes/no). */
export function pushdown(filters: ActiveFilter[], fields: Field[], asOf: string): CacheCondition[] {
  const byId = fieldMap(fields);
  const out: CacheCondition[] = [];
  for (const f of filters) {
    const field = byId.get(f.field);
    if (!field || f.field.startsWith("job.") || !("column" in field.source)) continue;
    const column = field.source.column;
    if (field.type === "date") {
      let range: { from?: string; to?: string } | null = null;
      if (f.op === "on") range = { from: f.value as string, to: f.value as string };
      else if (f.op === "before") range = { to: addDays(f.value as string, -1) };
      else if (f.op === "after") range = { from: addDays(f.value as string, 1) };
      else if (f.op === "between") range = { from: (f.value as string[])[0], to: (f.value as string[])[1] };
      else if (f.op === "preset") { const p = f.value as { preset: string; n?: number }; range = presetRange(p.preset, asOf, p.n ?? 0); }
      if (range?.from) out.push({ column, kind: "dateFrom", value: range.from });
      if (range?.to) out.push({ column, kind: "dateTo", value: range.to });
    } else if (field.type === "text" && (f.op === "is" || f.op === "any_of")) {
      const values = f.op === "is" ? [f.value] : (f.value as unknown[]);
      if (values.every(ascii)) out.push({ column, kind: "textIn", values: values as string[] });
    } else if (field.type === "boolean" && (f.op === "is_true" || f.op === "is_false")) {
      out.push({ column, kind: "bool", value: f.op === "is_true" });
    }
  }
  return out;
}

export type LoadedData = { rows: CacheRow[]; jobs: CacheRow[] };

export async function loadTemplateData(
  store: Store, orgId: string, def: TemplateDefinition, fields: Field[], filters: ActiveFilter[], asOf: string,
): Promise<LoadedData> {
  const ds = DATASETS[def.dataset];
  if (!ds.synced) throw new Error(`${ds.label} aren't available yet`);
  const used = fieldsUsed(def, fields);
  const own = used.filter((f) => !f.id.startsWith("job."));
  const jobFields = used.filter((f) => f.id.startsWith("job."));
  const cache = store.cache(orgId);

  const ownCols = new Set(["org_id", ...columnsFor(own)]);
  if (ds.jobLink) {
    ownCols.add(ds.jobLink.dealIdColumn);
    if (ds.jobLink.jobNumberColumn) ownCols.add(ds.jobLink.jobNumberColumn);
  }
  const rowsP = cache.selectWhere<CacheRow>(ds.table as CacheTable, [...ownCols].join(", "), pushdown(filters, fields, asOf));
  // Job columns: those of `job.` fields, plus any the record's own computed fields read from its job
  const ownJobCols = own.flatMap((f) => ("compute" in f.source && f.source.jobColumns) || []);
  const jobsP = (jobFields.length || ownJobCols.length) && ds.jobLink
    ? cache.selectAll<CacheRow>("deals", [...new Set(["org_id", "id", "job_number", ...columnsFor(jobFields), ...ownJobCols])].join(", "))
    : Promise.resolve([] as CacheRow[]);
  const [rows, jobs] = await Promise.all([rowsP, jobsP]);
  return { rows, jobs };
}
