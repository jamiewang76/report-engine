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
};
export type CatalogDataset = { id: string; label: string; available: boolean; fields: CatalogField[] };
export type Catalog = { datasets: CatalogDataset[]; comingSoon: { label: string; reason: string }[] };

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
