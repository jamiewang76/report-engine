import type { CacheCondition, CacheTable, Store } from "@/lib/store/types";
import { columnsFor, DATASETS, datasetsOf, fieldMap, type CacheRow, type CombinedField, type DatasetId, type Field } from "./catalog";
import { presetRange } from "./engine";
import { parseFormula } from "./formula";
import { closedFieldFor, type ActiveFilter, type TemplateDefinition } from "./template";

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
    ...def.filters.flatMap((f) => (f.op === "open_as_of" ? [f.field, closedFieldFor(f.field)] : [f.field])),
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
    if (f.group) continue; // an OR group can't narrow what's read: the engine applies it
    const field = byId.get(f.field);
    if (!field || f.field.startsWith("job.") || !("column" in field.source)) continue;
    const column = field.source.column;
    if (field.type === "date") {
      let range: { from?: string; to?: string } | null = null;
      if (f.op === "on") range = { from: f.value as string, to: f.value as string };
      else if (f.op === "before") range = { to: addDays(f.value as string, -1) };
      else if (f.op === "after") range = { from: addDays(f.value as string, 1) };
      else if (f.op === "between") range = { from: (f.value as string[])[0], to: (f.value as string[])[1] };
      else if (f.op === "open_as_of") range = { to: f.value === "today" ? asOf : (f.value as string) }; // won on or before; Closed Date checked by the engine
      else if (f.op === "preset") { const p = f.value as { preset: string; n?: number }; range = presetRange(p.preset, asOf, p.n ?? 0); }
      // The database compares the stored value's UTC date; a company's local date is at most a day either side, so
      // widen by a day and let the engine apply the exact (local-date) filter.
      if (range?.from) out.push({ column, kind: "dateFrom", value: addDays(range.from, -1) });
      if (range?.to) out.push({ column, kind: "dateTo", value: addDays(range.to, 1) });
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
  const docs = datasetsOf(def);
  for (const d of docs) if (!DATASETS[d].synced) throw new Error(`${DATASETS[d].label} aren't available yet`);
  const used = fieldsUsed(def, fields);
  const jobFields = used.filter((f) => f.id.startsWith("job."));
  const cache = store.cache(orgId);
  const combined = docs.length > 1;

  /**
   * One document's own fields, under the ids the report uses: itself, or (combined) each field's version on this
   * document (renamed to the combined id, so filters push down the same way). Fields it doesn't have read as blank.
   */
  const ownFor = (d: DatasetId, list: Field[]): Field[] => !combined ? list
    : list.flatMap((f) => { const x = (f as CombinedField).perDataset?.[d]; return x ? [{ ...x, id: f.id }] : []; });
  const own = used.filter((f) => !f.id.startsWith("job."));
  const reads = docs.map((d) => {
    const ds = DATASETS[d];
    const mine = ownFor(d, own);
    const cols = new Set(["org_id", ...columnsFor(mine)]);
    if (ds.jobLink) {
      cols.add(ds.jobLink.dealIdColumn);
      if (ds.jobLink.jobNumberColumn) cols.add(ds.jobLink.jobNumberColumn);
    }
    const p = cache.selectWhere<CacheRow>(ds.table as CacheTable, [...cols].join(", "), pushdown(filters, ownFor(d, fields), asOf));
    return { d, mine, rows: combined ? p.then((rows) => rows.map((r) => ({ ...r, __ds: d }))) : p };
  });
  // Job columns: those of `job.` fields, plus any the record's own computed fields read from its job
  const ownJobCols = reads.flatMap((x) => x.mine.flatMap((f) => ("compute" in f.source && f.source.jobColumns) || []));
  const jobsP = (jobFields.length || ownJobCols.length) && DATASETS[docs[0]].jobLink
    ? cache.selectAll<CacheRow>("deals", [...new Set(["org_id", "id", "job_number", ...columnsFor(jobFields), ...ownJobCols])].join(", "))
    : Promise.resolve([] as CacheRow[]);
  const [parts, jobs] = await Promise.all([Promise.all(reads.map((x) => x.rows)), jobsP]);
  return { rows: parts.flat(), jobs };
}
