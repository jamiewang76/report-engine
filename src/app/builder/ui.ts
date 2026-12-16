import { formatValue } from "@/lib/reports/format";
import type { ColumnType } from "@/lib/reports/types";
import type { RecordLink } from "@/lib/builder/catalog";

/** Client-side shapes of the /api/builder responses and shared look for the builder and run pages. */

export type CatalogField = {
  id: string; label: string; type: "text" | "number" | "money" | "percent" | "date" | "boolean" | "tags";
  description: string | null; link: RecordLink | null;
  filterable: boolean; groupable: boolean; pivotable: boolean; aggregates: string[];
  /** Replaced by a combined field: shown only where a saved report already uses it. */
  hidden?: boolean;
  /** Several documents: not on every one of them (columns only), and which ones have it ("Bids"). */
  partial?: boolean;
  onlyOn?: string[];
  /** Several documents: each document's own field id behind this one (to carry choices over when documents change). */
  from?: Record<string, string>;
};
export type CatalogDataset = { id: string; label: string; available: boolean; fields: CatalogField[] };
/** Several documents in one report: every allowed combination, with its fields. */
export type CatalogCombo = { datasets: string[]; label: string; available: boolean; fields: CatalogField[] };
export type Catalog = { datasets: CatalogDataset[]; combos?: CatalogCombo[]; groups?: string[][]; comingSoon: { label: string; reason: string }[] };

/** The documents a definition reports on. */
export const selectedOf = (def: { dataset: string; datasets?: string[] }) => (def.datasets && def.datasets.length > 1 ? def.datasets : [def.dataset]);

/** The fields and name for what a definition reports on: one document, or a combination (as one CatalogDataset). */
export function viewOf(catalog: Catalog, def: { dataset: string; datasets?: string[] }): CatalogDataset | null {
  const ids = selectedOf(def);
  if (ids.length === 1) return catalog.datasets.find((d) => d.id === ids[0]) ?? null;
  const key = [...ids].sort().join("+");
  const c = catalog.combos?.find((x) => [...x.datasets].sort().join("+") === key);
  return c ? { id: c.datasets.join("+"), label: c.label, available: c.available, fields: c.fields } : null;
}

/**
 * A field choice carried to other documents (Bids → Bids + Quotes, and back): the same field id, else the field that
 * reads the same document field (Estimate Date ↔ Date). Null when the new choice doesn't have it.
 */
export function carryRef(ref: string, from: CatalogDataset, fromIds: string[], to: CatalogDataset, toIds: string[]): CatalogField | null {
  const toById = new Map(to.fields.map((f) => [f.id, f]));
  const pairs = (f: CatalogField, ids: string[]) => Object.entries(f.from ?? (ids.length === 1 ? { [ids[0]]: f.id } : {}));
  const old = from.fields.find((f) => f.id === ref);
  if (!old) return toById.get(ref) ?? null;
  if (ref.startsWith("job.") || ref === "document") return toById.get(ref) ?? null;
  const mine = pairs(old, fromIds);
  const hit = to.fields.find((n) => pairs(n, toIds).some(([d, id]) => mine.some(([d2, id2]) => d === d2 && id === id2)));
  return hit ?? (mine.length ? null : toById.get(ref) ?? null);
}

export const card: React.CSSProperties = { background: "#fff", border: "1px solid #e4e7ec", borderRadius: 12, padding: 16 };
export const muted: React.CSSProperties = { color: "#667085", fontSize: 13 };
export const input: React.CSSProperties = { padding: "5px 8px", borderRadius: 6, border: "1px solid #d0d5dd", fontSize: 13, background: "#fff", minWidth: 0 };
export const btn = (kind: "primary" | "plain" | "link" | "danger" = "plain", disabled = false): React.CSSProperties => ({
  padding: kind === "link" ? 0 : "5px 12px", borderRadius: 8, fontSize: 13, cursor: disabled ? "default" : "pointer", textDecoration: "none", display: "inline-block",
  border: kind === "link" ? "none" : `1px solid ${kind === "primary" ? "#1f4fd1" : kind === "danger" ? "#fda29b" : "#d0d5dd"}`,
  background: kind === "primary" ? (disabled ? "#98a2b3" : "#1f4fd1") : kind === "link" ? "none" : "#fff",
  color: kind === "primary" ? "#fff" : kind === "danger" ? "#b42318" : kind === "link" ? "#1f4fd1" : disabled ? "#98a2b3" : "#1a1a1a",
});
export const errorBox: React.CSSProperties = { background: "#fef3f2", border: "1px solid #fecdca", color: "#b42318", borderRadius: 10, padding: "10px 14px", fontSize: 13 };
export const noteBox: React.CSSProperties = { background: "#fffaeb", border: "1px solid #fedf89", color: "#93370d", borderRadius: 10, padding: "10px 14px", fontSize: 13 };

export { AGG_LABEL, BUCKET_LABEL, PRESET_LABEL, recordUrl } from "@/lib/builder/describe";
export const FORMAT_LABEL: Record<string, string> = { number: "Number", money: "Money", percent: "Percent", date: "Date", text: "Text" };

/** Display a value from a result. Percents are fractions (0.25 = 25%). */
export function show(format: string, v: unknown): { text: string; negative: boolean } {
  if (v == null || v === "" || (Array.isArray(v) && !v.length)) return { text: "–", negative: false };
  if (format === "boolean") return { text: v ? "Yes" : "No", negative: false };
  if (format === "tags" || Array.isArray(v)) return { text: (v as unknown[]).join(", "), negative: false };
  const decimals = format === "number" && typeof v === "number" && !Number.isInteger(v) ? 2 : undefined;
  const f = formatValue((["money", "number", "percent", "date"].includes(format) ? format : "text") as ColumnType, v, { decimals, emptyText: "–" });
  return { text: f.text, negative: f.negative };
}
export const isNumeric = (format: string) => format === "money" || format === "number" || format === "percent";


/** Move the item at `from` to position `to` (drag and drop of columns). Out-of-range or same index: unchanged copy. */
export function moveItem<T>(xs: readonly T[], from: number, to: number): T[] {
  const a = [...xs];
  if (from === to || from < 0 || to < 0 || from >= a.length || to >= a.length) return a;
  const [x] = a.splice(from, 1);
  a.splice(to, 0, x);
  return a;
}
