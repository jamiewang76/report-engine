/**
 * B0: a company's Job custom fields, found in its cached jobs' `raw.properties` (the CRM keeps each Job's extra fields
 * there, keyed by an internal name such as `bid_date`). Pure: no network, database or clock.
 *
 * - Type: from the values (all dates → date, all numbers → number, all yes/no → boolean; anything mixed → text).
 *   Choice fields ({ id, name }) are text, shown by their name.
 * - Label: the CRM's own label from GET /api/CustomFields when it lists the key; otherwise made from the key
 *   ("bid_date" → "Bid Date", "jamie_s_field" → "Jamie's Field"). The CRM API has no labels for most of them.
 */
import type { CustomField } from "./catalog";

export type CrmFieldDef = { fieldName?: unknown; labelName?: unknown };
export type FoundCustomField = CustomField & { count: number };

const KEY = /^[A-Za-z0-9_]{1,64}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMBER = /^-?\d+(?:\.\d+)?$/;

type Kind = "text" | "number" | "date" | "boolean";

/** What a single value looks like; null when it's empty. */
export function kindOf(v: unknown): Kind | null {
  if (v == null || v === "") return null;
  if (Array.isArray(v)) return v.length ? "text" : null;
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "number") return Number.isFinite(v) ? "number" : null;
  if (typeof v === "object") return "name" in v && (v as { name: unknown }).name != null && (v as { name: unknown }).name !== "" ? "text" : null;
  const s = String(v).trim();
  if (!s) return null;
  if (ISO_DATE.test(s) && !Number.isNaN(Date.parse(s.slice(0, 10)))) return "date";
  if (NUMBER.test(s)) return "number";
  return "text";
}

/** "bid_date" → "Bid Date"; "jamie_s_field" → "Jamie's Field"; "contract__" → "Contract"; "po" → "PO". */
export function labelFromKey(key: string): string {
  const words = key.replace(/_s(?=_|$)/g, "'s").split(/_+/).filter(Boolean);
  // a short all-letter key is likely an abbreviation ("po" → "PO"); otherwise capitalize each word
  const label = words.length === 1 && /^[a-z]{1,3}$/i.test(words[0]) ? words[0].toUpperCase()
    : words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ").trim();
  return label || key;
}

/** Custom fields found in these jobs' raw records, sorted by label. */
export function discoverCustomFields(raws: readonly (Record<string, unknown> | null | undefined)[], defs: readonly CrmFieldDef[] = []): FoundCustomField[] {
  const seen = new Map<string, { kinds: Set<Kind>; count: number }>();
  for (const raw of raws) {
    const props = raw?.properties;
    if (!props || typeof props !== "object" || Array.isArray(props)) continue;
    for (const [key, v] of Object.entries(props as Record<string, unknown>)) {
      if (!KEY.test(key)) continue;
      const k = kindOf(v);
      if (!k) continue;
      const e = seen.get(key) ?? seen.set(key, { kinds: new Set(), count: 0 }).get(key)!;
      e.kinds.add(k);
      e.count++;
    }
  }
  const labels = new Map(defs.filter((d) => typeof d.fieldName === "string" && typeof d.labelName === "string" && d.labelName)
    .map((d) => [String(d.fieldName).toLowerCase(), String(d.labelName).trim()]));
  return [...seen].map(([key, e]) => ({
    key,
    label: labels.get(key.toLowerCase()) || labelFromKey(key),
    type: e.kinds.size === 1 ? [...e.kinds][0] : "text",
    count: e.count,
  })).sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }) || a.key.localeCompare(b.key));
}

/** A custom field's value for display: choice objects by name, lists joined. */
export function customValue(v: unknown): unknown {
  if (v == null || v === "") return null;
  if (Array.isArray(v)) return v.map(customValue).filter((x) => x != null).join(", ") || null;
  if (typeof v === "object") return "name" in v ? ((v as { name: unknown }).name as unknown) ?? null : null;
  return v;
}
