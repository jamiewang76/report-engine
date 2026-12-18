"use client";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { p } from "@/lib/basePath";
import { DATE_PRESETS, GROUP_BUCKETS, LIMITS, OP_LABEL, opsFor, PIVOT_BUCKETS, withFilterIds } from "@/lib/builder/template";
import ResultView, { type SlimResult } from "./ResultView";
import Chart from "./Chart";
import { Icon, type IconName } from "../components/icons";
import {
  AGG_LABEL, BUCKET_LABEL, btn, card, errorBox, FORMAT_LABEL, input, muted, noteBox, PRESET_LABEL,
  type Catalog, type CatalogDataset, type CatalogField, carryRef, moveItem, selectedOf, viewOf } from "./ui";

/**
 * The Report Builder (B4): Dataset → Columns → Filters → Rows → Split into columns by → Values → Calculated → Sort →
 * Chart, with a preview of the real data when the user clicks Preview (POST /api/builder/preview), and Reset
 * (two confirmations) back to the defaults. The title names itself from the choices (e.g. "Job Report This Year") until
 * the user types their own; Save report, Excel and CSV sit next to Update preview. Every rule is enforced
 * server-side; the UI only offers valid choices and shows the server's plain-English problems.
 */

type Filter = { id?: string; group?: number; field: string; op: string; value?: unknown; ask?: boolean; label?: string };
type Value = { id: string; agg: string; field?: string; where?: Filter[]; label?: string; format?: string };
type Formula = { id: string; label: string; expr: string; format: string };
export type Def = {
  schemaVersion: 1; dataset: string;
  /** Several documents in one report (Bids/Quotes/Change Orders, or POs/WOs); `dataset` is the first. */
  datasets?: string[];
  columns: { ref: string; label?: string }[];
  filters: Filter[];
  groupBy: { field: string; bucket?: string }[];
  pivot?: { field: string; bucket?: string };
  values: Value[];
  rowFormulas: Formula[];
  summaryFormulas: Formula[];
  sort: { ref: string; dir: "asc" | "desc" }[];
  topN?: number;
  chart?: { type: "bar" | "line"; values: string[] };
};
export type Initial = { id: string | null; name: string; description: string; visibility: "org" | "private"; definition: Def; canEdit: boolean; system?: boolean } | null;
type Preview = { state: "idle" | "loading" } | { state: "ok"; result: SlimResult; ms: number; dataAsOf: string | null } | { state: "error"; message: string; errors?: string[] };

export const STEPS = ["dataset", "columns", "filters", "rows", "pivot", "values", "calculated", "sort", "chart"] as const;
export type Step = (typeof STEPS)[number];
const STEP_TITLE: Record<Step, string> = {
  dataset: "What to report on", columns: "Columns", filters: "Filters", rows: "Group rows by", pivot: "Split into columns by",
  values: "Values (totals)", calculated: "Calculated", sort: "Sort and limit", chart: "Chart",
};

const STEP_ICON: Record<Step, IconName> = {
  dataset: "layers", columns: "columns", filters: "filter", rows: "rows", pivot: "split", values: "sigma", calculated: "fx", sort: "sort", chart: "chart",
};
const bigBtn = (kind: "primary" | "plain", disabled = false): React.CSSProperties => ({
  ...btn(kind, disabled), display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 14px", borderRadius: 10, fontSize: 14, fontWeight: 600,
});

/** The date each kind of record is usually reported by: the preview's date control starts on it. */
const MAIN_DATE: Record<string, string> = {
  jobs: "created_on", invoices: "invoice_date", purchase_orders: "order_date", work_orders: "order_date", bids: "estimate_date", quotes: "estimate_date", change_orders: "co_date",
};
export const RANGES: { id: string; label: string; value: { preset: string; n?: number } }[] = [
  { id: "this_month", label: "This month", value: { preset: "this_month" } },
  { id: "last_month", label: "Last month", value: { preset: "last_month" } },
  { id: "last_30", label: "Last 30 days", value: { preset: "last_n_days", n: 30 } },
  { id: "last_90", label: "Last 90 days", value: { preset: "last_n_days", n: 90 } },
  { id: "this_quarter", label: "This quarter", value: { preset: "this_quarter" } },
  { id: "last_quarter", label: "Last quarter", value: { preset: "last_quarter" } },
  { id: "year_to_date", label: "Year to date", value: { preset: "year_to_date" } },
  { id: "this_year", label: "This year", value: { preset: "this_year" } },
  { id: "last_year", label: "Last year", value: { preset: "last_year" } },
];

/**
 * The preview's date control drives the report's first date filter that isn't asked when running ("all" = none).
 * A date filter the control can't show (a fixed range, before/after, other N) reads as "custom" and is left to step 3.
 */
export function dateControl(def: Pick<Def, "dataset" | "filters">, ds: { fields: CatalogField[] }) {
  const fields = ds.fields.filter((f) => f.type === "date" && f.filterable);
  const isDate = (id: string) => fields.some((f) => f.id === id);
  // A date range the control can show: not asked, not inside an OR group, and with a date (not "is empty", "open as of").
  const index = def.filters.findIndex((f) => isDate(f.field) && !f.ask && !f.group && ["preset", "between", "on", "before", "after"].includes(f.op));
  const main = fields.find((f) => f.id === MAIN_DATE[def.dataset]) ?? fields.find((f) => f.id === "date" || f.id === "order_date") ?? fields[0]; // combined: Date
  if (index < 0) return { fields, index, field: main?.id ?? "", range: "all" };
  const f = def.filters[index];
  const v = f.value as { preset?: string; n?: number } | undefined;
  const r = f.op === "preset" && v ? RANGES.find((x) => x.value.preset === v.preset && (x.value.n ?? null) === (v.n ?? null)) : undefined;
  return { fields, index, field: f.field, range: r?.id ?? "custom" };
}

/** The filters after choosing a date field and range in the preview's date control. */
export function withDateRange(def: Pick<Def, "filters">, index: number, field: string, range: string): Pick<Def, "filters"> {
  const r = RANGES.find((x) => x.id === range);
  if (!r) return { filters: index < 0 ? def.filters : def.filters.filter((_, i) => i !== index) }; // All time
  const f: Filter = { field, op: "preset", value: { ...r.value } };
  return { filters: index < 0 ? [f, ...def.filters] : def.filters.map((x, i) => (i === index ? f : x)) };
}

const emptyDef = (dataset: string, fields: CatalogField[], datasets?: string[]): Def => ({
  schemaVersion: 1, dataset, ...(datasets && datasets.length > 1 ? { datasets } : {}),
  columns: fields.filter((f) => !f.id.startsWith("job.") && !f.hidden).slice(0, 4).map((f) => ({ ref: f.id })),
  filters: [], groupBy: [], values: [], rowFormulas: [], summaryFormulas: [], sort: [],
});

const NO_VALUE_OPS = new Set(["is_empty", "is_not_empty", "is_true", "is_false"]);
const complete = (f: Filter, askable: boolean) => !!f.field && !!f.op && (NO_VALUE_OPS.has(f.op) || f.value !== undefined || (askable && !!f.ask));

/** For the live preview only: leave out rows still being filled in, so the preview keeps working while editing. */
export function forPreview(d: Def): Def {
  const values = d.values
    .filter((v) => v.agg === "count" || !!v.field)
    .map((v) => ({ ...v, where: v.where?.filter((w) => complete(w, false)) }))
    .map((v) => (v.where?.length ? v : { ...v, where: undefined }));
  const blankFormulas = new Set(d.rowFormulas.filter((r) => !r.expr.trim()).map((r) => r.id));
  return {
    ...d,
    columns: d.columns.filter((c) => !blankFormulas.has(c.ref)), // an unfinished calculated column isn't shown yet
    filters: d.filters.filter((f) => complete(f, true)),
    groupBy: d.groupBy.filter((g) => !!g.field),
    values,
    rowFormulas: d.rowFormulas.filter((r) => r.expr.trim()),
    summaryFormulas: values.length ? d.summaryFormulas.filter((r) => r.expr.trim()) : [],
  };
}

const ZOOM_KEY = "re.builder.textSize";
const ZOOMS = [1, 0.9, 0.8, 0.7, 0.6];

/** A stable id for a value/formula from its label: lowercase, unique, never a field id (summary formulas refer to it). */
function makeId(label: string, taken: Set<string>): string {
  const base = (label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "v_$1") || "value").slice(0, 32);
  let id = /^[a-z]/.test(base) ? base : `v_${base}`;
  for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
  return id;
}

/**
 * ms: a MeasureSquare report (B6), for Super Admins: saved through the admin API (no "who can see it"; that's set in
 * Admin → MeasureSquare reports), and built without any company's custom fields.
 */
export default function Builder({ catalog, initial, openStep, ms = false }: { catalog: Catalog; initial: Initial; openStep?: Step; ms?: boolean }) {
  const firstDs = catalog.datasets.find((d) => d.available)!;
  const [def, setDef] = useState<Def>(() => initial?.definition ?? emptyDef(firstDs.id, firstDs.fields));
  const [step, setStep] = useState<Step | null>(openStep ?? (initial ? null : "dataset"));
  const [meta, setMeta] = useState({ id: initial?.id ?? null, name: initial?.name ?? "", description: initial?.description ?? "", visibility: initial?.visibility ?? "org", canEdit: initial?.canEdit ?? true });
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string; errors?: string[] } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [named, setNamed] = useState(!!initial); // the user typed a title (saved reports keep theirs)
  const [showDetails, setShowDetails] = useState(!!initial?.description);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [tab, setTab] = useState<"preview" | "data">("preview");
  const [pickedDate, setPickedDate] = useState<string | null>(null); // the date field chosen while on All time
  const [preview, setPreview] = useState<Preview>({ state: "idle" });
  // Full screen preview (Jamie, 2026-12-16): wide reports without page scrolling; the steps stay beside it (hideable).
  const [full, setFull] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(true);
  // Full screen text size, to fit more columns on one screen; remembered in this browser (read after hydration).
  const [zoom, setZoomState] = useState(1);
  useEffect(() => { const z = Number(localStorage.getItem(ZOOM_KEY)); if (ZOOMS.includes(z)) setZoomState(z); }, []);
  const setZoom = (z: number) => { setZoomState(z); try { localStorage.setItem(ZOOM_KEY, String(z)); } catch { /* private mode: not remembered */ } };
  useEffect(() => {
    if (!full) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener("keydown", onKey); };
  }, [full]);

  const ds: CatalogDataset = viewOf(catalog, def) ?? firstDs;
  const byId = useMemo(() => new Map(ds.fields.map((f) => [f.id, f])), [ds]);
  // With several documents, only fields they all have can be filtered, grouped, totalled, calculated or sorted on.
  const shared = useMemo(() => ds.fields.filter((f) => !f.partial), [ds]);
  const sharedDs = useMemo(() => ({ ...ds, fields: shared }), [ds, shared]);
  const title = named ? meta.name : autoTitle(def, ds);
  const label = (id: string) => byId.get(id)?.label ?? def.rowFormulas.find((r) => r.id === id)?.label ?? def.values.find((v) => v.id === id)?.label ?? def.summaryFormulas.find((s) => s.id === id)?.label ?? id;
  const update = (patch: Partial<Def>) => { setDef((d) => ({ ...d, ...patch })); setDirty(true); setSaveMsg(null); };
  const takenIds = () => new Set([...ds.fields.map((f) => f.id), ...def.values.map((v) => v.id), ...def.rowFormulas.map((r) => r.id), ...def.summaryFormulas.map((s) => s.id)]);

  // Preview on demand (the Preview button); a saved report previews once when opened. The latest request wins.
  const [shown, setShown] = useState<string | null>(null); // the definition the preview shows (JSON)
  const seq = useRef(0);
  async function runPreview(d: Def = def) {
    const n = ++seq.current;
    setShown(JSON.stringify(d));
    setPreview({ state: "loading" });
    try {
      const res = await fetch(p("/api/builder/preview"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ definition: forPreview(d), params: {} }),
      });
      const body = await res.json().catch(() => ({}));
      if (n !== seq.current) return;
      if (res.ok) setPreview({ state: "ok", result: body.result, ms: body.ms, dataAsOf: body.header?.dataAsOf ?? null });
      else setPreview({ state: "error", message: body.error ?? "The preview failed.", errors: body.errors });
    } catch {
      if (n === seq.current) setPreview({ state: "error", message: "The preview failed. Check your connection." });
    }
  }
  const opened = useRef(false);
  useEffect(() => {
    if (initial && !opened.current) { opened.current = true; void runPreview(initial.definition); }
  }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps
  const stale = preview.state !== "idle" && shown !== JSON.stringify(def);

  // Reset: back to the defaults, after two confirmations. A saved report only changes when saved.
  const [confirmReset, setConfirmReset] = useState(false);
  function reset() {
    setConfirmReset(false);
    if (!window.confirm("Reset this report? Every step goes back to its default: columns, filters, groupings, values, formulas, sort and chart." + (meta.id ? " Your saved report doesn't change until you click Save." : ""))) return;
    setDef(emptyDef(firstDs.id, firstDs.fields));
    setDirty(!!meta.id);
    setSaveMsg(null);
    setStep("dataset");
    seq.current++;
    setShown(null);
    setPreview({ state: "idle" });
  }

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  /** What to report on: one document, or several of one group (choices carry over within the group). */
  function chooseDatasets(ids: string[]) {
    const group = (catalog.groups ?? []).find((g) => ids.every((x) => g.includes(x)));
    const next = group ? group.filter((x) => ids.includes(x)) : ids.slice(0, 1); // the group's order
    const cur = selectedOf(def);
    if (!next.length || next.join() === cur.join()) return;
    const nextDef = { dataset: next[0], datasets: next.length > 1 ? next : undefined };
    const to = viewOf(catalog, nextDef);
    if (!to) return;
    const sameGroup = !!group && cur.every((x) => group.includes(x));
    if (!sameGroup) {
      const hasWork = def.filters.length || def.groupBy.length || def.values.length || def.rowFormulas.length || def.summaryFormulas.length;
      if (hasWork && !window.confirm("Switching what you report on clears this report's columns, filters, groupings and values. Continue?")) return;
      setDef(emptyDef(next[0], to.fields, nextDef.datasets));
      setDirty(true);
      setStep("columns");
      return;
    }
    // Same group (adding or removing a document): keep every choice the new selection still has.
    const dropped: string[] = [];
    const carry = (ref: string, sharedOnly: boolean): string | null => {
      if (ref === "document" && next.length === 1) return null; // back to one document: nothing to tell apart
      if (def.rowFormulas.some((r) => r.id === ref) || def.values.some((v) => v.id === ref) || def.summaryFormulas.some((s) => s.id === ref)) return ref;
      const n = carryRef(ref, ds, cur, to, next);
      if (!n || (sharedOnly && n.partial)) { dropped.push(label(ref)); return null; }
      return n.id;
    };
    const keep = <T,>(xs: T[], f: (x: T) => T | null) => xs.map(f).filter((x): x is T => x !== null);
    const filt = (f: Filter): Filter | null => { const r = carry(f.field, true); return r ? { ...f, field: r } : null; };
    const pivotRef = def.pivot ? carry(def.pivot.field, true) : null;
    const moved: Def = {
      ...def, dataset: next[0], datasets: nextDef.datasets,
      columns: keep(def.columns, (c) => { const r = carry(c.ref, false); return r ? { ...c, ref: r } : null; }),
      filters: keep(def.filters, filt),
      groupBy: keep(def.groupBy, (g) => { const r = carry(g.field, true); return r ? { ...g, field: r } : null; }),
      pivot: def.pivot && pivotRef ? { ...def.pivot, field: pivotRef } : undefined,
      values: keep(def.values, (v) => {
        const f = v.field ? carry(v.field, true) : undefined;
        if (v.field && !f) return null;
        return { ...v, field: f ?? undefined, where: v.where ? keep(v.where, filt) : undefined };
      }),
      sort: keep(def.sort, (s) => { const r = carry(s.ref, true); return r ? { ...s, ref: r } : null; }),
    };
    if (!moved.datasets) delete moved.datasets;
    // From one document to several: show which document each row is, first.
    if (cur.length === 1 && next.length > 1 && !moved.columns.some((c) => c.ref === "document")) moved.columns = [{ ref: "document" }, ...moved.columns].slice(0, LIMITS.columns);
    if (dropped.length && !window.confirm(`${to.label} don't all have ${[...new Set(dropped)].join(", ")}, so ${dropped.length === 1 ? "it's" : "they're"} removed from this report's settings. Continue?`)) return;
    setDef(moved);
    setDirty(true);
    setSaveMsg(null);
  }

  async function save(asNew: boolean) {
    setSaving(true); setSaveMsg(null);
    try {
      const payload = ms ? { name: title, description: meta.description, definition: def } : { name: title, description: meta.description, visibility: meta.visibility, definition: def };
      const base = ms ? "/api/admin/ms-reports" : "/api/builder/templates";
      const res = meta.id && !asNew
        ? await fetch(p(`${base}/${meta.id}`), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
        : await fetch(p(base), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setSaveMsg({ ok: false, text: body.error ?? "Couldn't save.", errors: body.errors }); return; }
      const t = ms ? { ...body.report, visibility: "org", canEdit: true } : body.template;
      setMeta({ id: t.id, name: t.name, description: t.description, visibility: t.visibility, canEdit: t.canEdit });
      setDirty(false);
      setNamed(true);
      setSaveMsg({ ok: true, text: ms
        ? (asNew || !meta.id ? `Saved as a ${t.status === "live" ? "live" : "draft"} MeasureSquare report. Choose who gets it in Admin.` : `Saved. Every company it's given to sees this version${t.status === "live" ? " now" : " once it's published"}.`)
        : asNew || !meta.id ? "Saved. It's on your home page under My reports." : "Saved." });
      window.history.replaceState(null, "", p(`/builder/${t.id}`));
      void runPreview(); // saving builds the report
    } catch {
      setSaveMsg({ ok: false, text: "Couldn't save. Check your connection and try again." });
    } finally {
      setSaving(false);
    }
  }

  async function download(format: "xlsx" | "csv") {
    setDownloading(format); setSaveMsg(null);
    try {
      const res = await fetch(p(`/api/builder/export?format=${format}`), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: title, description: meta.description, definition: forPreview(def), params: {} }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        setSaveMsg({ ok: false, text: b.error ?? "Couldn't download the report.", errors: b.errors });
        return;
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `report.${format}`;
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setSaveMsg({ ok: false, text: "Couldn't download the report. Check your connection and try again." });
    } finally {
      setDownloading(null);
    }
  }
  const canOverwrite = !!meta.id && meta.canEdit;
  const busy = saving || preview.state === "loading";

  const summary: Record<Step, string> = {
    dataset: ds.label,
    columns: count(def.columns.length, "column"),
    filters: def.filters.length ? count(def.filters.length, "filter") + (def.filters.some((f) => f.ask) ? " (asks when running)" : "") : "All records",
    rows: def.groupBy.length ? def.groupBy.map((g) => label(g.field) + (g.bucket ? ` by ${g.bucket}` : "")).join(" → ") : "None",
    pivot: def.pivot ? label(def.pivot.field) + (def.pivot.bucket ? ` by ${def.pivot.bucket}` : "") : "None",
    values: def.values.length ? def.values.map((v) => v.label ?? v.id).join(", ") : "None",
    calculated: def.rowFormulas.length + def.summaryFormulas.length ? count(def.rowFormulas.length + def.summaryFormulas.length, "formula") : "None",
    sort: def.sort.length ? def.sort.map((s) => `${label(s.ref)}, ${DIR_LABEL[sortKind(s.ref, def, ds.fields)][s.dir].toLowerCase()}`).join("; ") + (def.topN ? `, top ${def.topN}` : "") : "Default",
    chart: def.chart ? `${def.chart.type === "bar" ? "Bar" : "Line"} chart` : "None",
  };

  const editor = (s: Step) => {
    switch (s) {
      case "dataset": return <DatasetStep catalog={catalog} value={selectedOf(def)} onChange={chooseDatasets} />;
      case "columns": return <ColumnsStep def={def} fields={ds.fields} label={label} update={update} />;
      case "filters": return <FiltersStep def={def} fields={shared} update={update} />;
      case "rows": return <RowsStep def={def} fields={shared} update={update} />;
      case "pivot": return <PivotStep def={def} fields={shared} update={update} takenIds={takenIds} />;
      case "values": return <ValuesStep def={def} fields={shared} update={update} takenIds={takenIds} />;
      case "calculated": return <CalculatedStep def={def} fields={shared} update={update} takenIds={takenIds} />;
      case "sort": return <SortStep def={def} fields={shared} label={label} update={update} />;
      case "chart": return <ChartStep def={def} update={update} />;
    }
  };

  const ok = preview.state === "ok" ? preview.result : null;
  const tabs = !!ok && ok.status === "ok" && (ok.groups.length > 0 || !!ok.pivot) && ok.columns.length > 0; // a summary and a records list
  const control = dateControl(def, sharedDs);
  const dr = control.index < 0 && pickedDate && control.fields.some((x) => x.id === pickedDate) ? { ...control, field: pickedDate } : control;
  function setDates(field: string, range: string) {
    if (range === "all" && dr.index < 0) { setPickedDate(field); return; } // nothing to filter yet: remember the field
    const patch = range === "custom"
      ? { filters: def.filters.map((x, i) => (i === dr.index ? { ...x, field } : x)) } // keep the custom range, on the other date
      : withDateRange(def, dr.index, field, range);
    update(patch);
    if (preview.state !== "idle") void runPreview({ ...def, ...patch }); // a date change re-runs at once
  }
  /** A column heading dragged onto another in the preview: reorder and refresh the preview at once. */
  function moveColumn(fromRef: string, toRef: string) {
    const from = def.columns.findIndex((c) => c.ref === fromRef);
    const to = def.columns.findIndex((c) => c.ref === toRef);
    if (from < 0 || to < 0) return;
    const patch = { columns: moveItem(def.columns, from, to) };
    update(patch);
    void runPreview({ ...def, ...patch });
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div style={{ ...card, padding: "12px 16px", display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", position: "sticky", top: 0, zIndex: 5, boxShadow: "0 1px 3px rgba(16,24,40,.06)" }}>
        <a href={p("/")} aria-label="Back to reports" title="Back to reports" style={{ color: "#475467", display: "inline-flex", padding: 6, borderRadius: 8 }}><Icon name="back" size={22} /></a>
        <div style={{ flex: "1 1 320px", minWidth: 0, display: "grid", gap: 4 }}>
          <input aria-label="Report title" value={title} maxLength={120} placeholder={autoTitle(def, ds)}
            onChange={(e) => { setMeta({ ...meta, name: e.target.value }); setNamed(e.target.value.trim() !== ""); setDirty(true); setSaveMsg(null); }}
            title="Named from your choices until you type your own title"
            style={{ fontSize: 22, fontWeight: 700, color: "#101828", border: "1px solid transparent", borderBottom: "1px dashed #d0d5dd", padding: "2px 0", width: "100%", background: "none", fontFamily: "inherit", outline: "none" }} />
          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
            {ms ? (
              <span style={{ background: "#eef4ff", color: "#1f4fd1", borderRadius: 999, padding: "3px 10px", fontWeight: 600 }} title="Choose which companies get it in Admin → MeasureSquare reports">MeasureSquare report</span>
            ) : (
              <select aria-label="Who can see it" style={input} value={meta.visibility} onChange={(e) => { setMeta({ ...meta, visibility: e.target.value as Meta["visibility"] }); setDirty(true); }}>
                <option value="org">Shared with my company</option>
                <option value="private">Only me</option>
              </select>
            )}
            {!showDetails && <button type="button" style={btn("link")} onClick={() => setShowDetails(true)}>+ Add a description</button>}
            <span style={muted}>{!named ? "Named from your choices; type to rename." : meta.id ? (dirty ? "Unsaved changes" : "Saved") : "Not saved yet"}</span>
            {canOverwrite && <button type="button" disabled={busy} style={btn("link", busy)} onClick={() => save(true)} title="Keeps the saved one as it is">Save as a new report</button>}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" style={{ ...btn("link"), color: "#b42318", marginRight: 6 }} onClick={() => setConfirmReset(true)}>Reset</button>
          <button type="button" disabled={!!downloading} style={{ ...bigBtn("plain", !!downloading) }} onClick={() => download("xlsx")}><Icon name="download" size={16} />{downloading === "xlsx" ? "Preparing…" : "Excel"}</button>
          <button type="button" disabled={!!downloading} style={{ ...bigBtn("plain", !!downloading) }} onClick={() => download("csv")}><Icon name="download" size={16} />{downloading === "csv" ? "Preparing…" : "CSV"}</button>
          <button type="button" disabled={busy} style={bigBtn("primary", busy)} onClick={() => save(!canOverwrite && !!meta.id)}>
            <Icon name="save" size={16} />{saving ? "Saving…" : meta.id && !canOverwrite ? "Save my copy" : "Save report"}
          </button>
        </div>
      </div>

      {(showDetails || confirmReset || saveMsg || !meta.canEdit) && (
        <div style={{ display: "grid", gap: 8 }}>
          {showDetails && (
            <textarea aria-label="Description" placeholder="Description (optional): shown under the title and in exports" style={{ ...input, minHeight: 44, fontFamily: "inherit" }}
              value={meta.description} maxLength={2000} onChange={(e) => { setMeta({ ...meta, description: e.target.value }); setDirty(true); }} />
          )}
          {confirmReset && (
            <div style={{ ...noteBox, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ flex: 1 }}>Clear every step back to the default?</span>
              <button type="button" style={btn("danger")} onClick={reset}>Yes, reset</button>
              <button type="button" style={btn()} onClick={() => setConfirmReset(false)}>Cancel</button>
            </div>
          )}
          {saveMsg && (saveMsg.ok ? <div style={{ color: "#067647", fontSize: 13 }}>{saveMsg.text}{meta.id && <> <a href={p(`/my-reports/${meta.id}`)} style={btn("link")}>Open report →</a></>}{ms && meta.id && <> <a href={p(`/admin/ms-reports#${meta.id}`)} style={btn("link")}>Admin →</a></>}</div> : (
            <div style={errorBox}>
              <div style={{ fontWeight: 600 }}>{saveMsg.text}</div>
              {saveMsg.errors && <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{saveMsg.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
            </div>
          ))}
          {!meta.canEdit && <div style={noteBox}>{initial?.system ? "MeasureSquare made this report." : "A colleague created this report."} You can change it here and save your own copy.</div>}
        </div>
      )}

      <div role={full ? "dialog" : undefined} aria-modal={full || undefined} aria-label={full ? "Report preview, full screen" : undefined}
        style={full
          ? { position: "fixed", inset: 0, zIndex: 50, background: "#f2f4f7", padding: 12, display: "flex", gap: 12, alignItems: "stretch" }
          : { display: "flex", gap: 18, alignItems: "flex-start", flexWrap: "wrap" }}>
        {(!full || stepsOpen) && <div style={full
          ? { flex: "0 0 440px", ...card, padding: 6, display: "grid", alignContent: "start", overflowY: "auto", overflowX: "hidden" }
          : { flex: "0 1 440px", minWidth: 320, ...card, padding: 6, display: "grid" }}>
          {STEPS.map((s, i) => {
            const on = step === s;
            return (
              <section key={s} style={{ borderTop: i ? "1px solid #f2f4f7" : "none" }}>
                <button type="button" onClick={() => setStep(on ? null : s)} aria-expanded={on}
                  style={{ width: "100%", display: "flex", gap: 12, alignItems: "center", padding: "10px 10px", border: "none", borderRadius: 10, background: on ? "#f5f8ff" : "none", cursor: "pointer", textAlign: "left", font: "inherit" }}>
                  <span style={{ width: 32, height: 32, borderRadius: 9, background: on ? "#1f4fd1" : "#f2f4f7", color: on ? "#fff" : "#475467", display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none" }}><Icon name={STEP_ICON[s]} size={17} /></span>
                  <span style={{ display: "grid", minWidth: 0, flex: 1 }}>
                    <span style={{ fontWeight: 600, fontSize: 14, color: "#101828" }}><span style={{ color: "#98a2b3", fontWeight: 500, marginRight: 6 }}>{i + 1}</span>{STEP_TITLE[s]}</span>
                    <span style={{ ...muted, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{summary[s]}</span>
                  </span>
                  <span style={{ color: "#98a2b3", transform: on ? "rotate(90deg)" : "none", transition: "transform .15s", display: "inline-flex" }}><Icon name="chevron" size={18} /></span>
                </button>
                {on && <div style={{ padding: "6px 12px 14px 54px", display: "grid", gap: 10 }}>{editor(s)}</div>}
              </section>
            );
          })}
        </div>}

        <div style={full
          ? { flex: "1 1 0", minWidth: 0, ...card, padding: 0, display: "flex", flexDirection: "column", overflow: "hidden" }
          : { flex: "1 1 560px", minWidth: 0, ...card, padding: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", alignContent: "start" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "10px 14px", borderBottom: "1px solid #eaecf0" }}>
            {full && (
              <>
                <button type="button" style={btn()} onClick={() => setStepsOpen(!stepsOpen)} aria-pressed={!stepsOpen}>{stepsOpen ? "Hide steps" : "Show steps"}</button>
                <select aria-label="Text size" title="Smaller text fits more columns on one screen" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} style={input}>
                  {ZOOMS.map((z) => <option key={z} value={z}>Text {Math.round(z * 100)}%</option>)}
                </select>
              </>
            )}
            {tabs ? (
              <div role="tablist" aria-label="Preview or data" style={{ display: "flex", background: "#f2f4f7", borderRadius: 10, padding: 3 }}>
                {(["preview", "data"] as const).map((t) => (
                  <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                    style={{ display: "inline-flex", alignItems: "center", gap: 6, border: "none", borderRadius: 8, padding: "6px 12px", fontSize: 14, fontWeight: 600, cursor: "pointer", background: tab === t ? "#fff" : "transparent", color: tab === t ? "#1f4fd1" : "#475467", boxShadow: tab === t ? "0 1px 2px rgba(16,24,40,.1)" : "none" }}>
                    <Icon name={t === "preview" ? "eye" : "table"} size={16} />{t === "preview" ? "Preview" : "Data"}
                  </button>
                ))}
              </div>
            ) : <div style={{ fontWeight: 600 }}>Preview <span style={{ ...muted, fontWeight: 400 }}>on your latest data</span></div>}
            <span style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              {dr.fields.length > 0 && (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, border: "1px solid #d0d5dd", borderRadius: 10, padding: "0 4px 0 10px", background: "#fff" }}>
                  <span style={{ color: "#667085", display: "inline-flex" }}><Icon name="calendar" size={16} /></span>
                  <select aria-label="Date field" value={dr.field} onChange={(e) => setDates(e.target.value, dr.range)} style={{ ...input, border: "none", padding: "6px 2px" }}>
                    {dr.fields.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                  </select>
                  <select aria-label="Date range" value={dr.range} onChange={(e) => setDates(dr.field, e.target.value)} style={{ ...input, border: "none", padding: "6px 2px", fontWeight: 600 }}>
                    <option value="all">All time</option>
                    {RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                    {dr.range === "custom" && <option value="custom">Custom (see Filters)</option>}
                  </select>
                </span>
              )}
              <span style={muted}>{preview.state === "loading" ? "Building…" : preview.state === "ok" && !stale ? `${preview.ms} ms` : ""}</span>
              <button type="button" disabled={preview.state === "loading"} style={bigBtn(preview.state === "idle" ? "primary" : "plain", preview.state === "loading")} onClick={() => runPreview()}>
                {preview.state === "idle" ? "Preview" : "Update preview"}
              </button>
              <button type="button" style={bigBtn("plain", false)} onClick={() => setFull(!full)}
                title={full ? "Exit full screen (Esc)" : "Show the preview full screen; keep adjusting beside it"} aria-label={full ? "Exit full screen" : "Full screen"}>
                <Icon name={full ? "shrink" : "expand"} size={16} />{full ? "Exit full screen" : "Full screen"}
              </button>
            </span>
          </div>
          <div style={full
            ? { padding: 14, display: "flex", flexDirection: "column", gap: 12, minWidth: 0, flex: "1 1 0", minHeight: 0, overflow: "auto" }
            : { padding: 14, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12, minWidth: 0, alignContent: "start" }}>
            {preview.state === "idle" && (
              <div style={{ ...muted, textAlign: "center", padding: 40 }}>Choose what to report on, columns, filters and groupings, then click <b>Preview</b> to see the report.</div>
            )}
            {stale && preview.state !== "loading" && (
              <div style={noteBox}>You&apos;ve made changes since this preview. Click <b>Update preview</b> to see them.</div>
            )}
            {preview.state === "error" && (
              <div style={errorBox}>
                <div style={{ fontWeight: 600 }}>{preview.message}</div>
                {preview.errors && <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{preview.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
              </div>
            )}
            {ok && (
              <div style={full
                ? { opacity: stale ? 0.55 : 1, display: "flex", flexDirection: "column", minWidth: 0, flex: "1 1 0", minHeight: 0, zoom }
                : { opacity: stale ? 0.55 : 1, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12, minWidth: 0 }}>
                {tabs && tab === "data"
                  ? <ResultView result={ok} part="records" onMoveColumn={moveColumn} fill={full} />
                  : <ResultView result={ok} part={tabs ? "summary" : "all"} chart={<Chart result={ok} chart={def.chart} />} onMoveColumn={moveColumn} fill={full} />}
              </div>
            )}
            {ok && def.filters.some((f) => f.ask && f.value === undefined) && (
              <div style={muted}>Filters that ask when running show all records here until a value is chosen.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

// ---------- pieces ----------

function FieldSelect({ fields, value, onChange, filter, placeholder = "Choose a field…", allowNone }: {
  fields: CatalogField[]; value: string | undefined; onChange: (id: string) => void; filter?: (f: CatalogField) => boolean; placeholder?: string; allowNone?: string;
}) {
  const list = fields.filter((f) => (!f.hidden || f.id === value) && (!filter || filter(f)));
  const own = list.filter((f) => !f.id.startsWith("job."));
  const job = list.filter((f) => f.id.startsWith("job."));
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value)} style={{ ...input, flex: 1 }}>
      <option value="">{allowNone ?? placeholder}</option>
      <optgroup label="Fields">{own.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</optgroup>
      {job.length > 0 && <optgroup label="From the job">{job.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</optgroup>}
    </select>
  );
}

type DragProps = { onDragStart: () => void; onDragOver: () => void; onDrop: () => void; onDragEnd: () => void; dragging: boolean; over: boolean };

function Row({ children, onRemove, onUp, onDown, drag }: { children: React.ReactNode; onRemove?: () => void; onUp?: () => void; onDown?: () => void; drag?: DragProps }) {
  const icon: React.CSSProperties = { border: "1px solid #e4e7ec", background: "#fff", borderRadius: 6, cursor: "pointer", fontSize: 12, padding: "2px 6px", color: "#475467" };
  return (
    <div
      {...(drag ? {
        onDragOver: (e: React.DragEvent) => { e.preventDefault(); drag.onDragOver(); },
        onDrop: (e: React.DragEvent) => { e.preventDefault(); drag.onDrop(); },
      } : {})}
      style={{ display: "flex", gap: 6, alignItems: "flex-start", border: "1px solid #f2f4f7", borderRadius: 8, padding: 8, background: "#fcfcfd",
        ...(drag?.dragging ? { opacity: 0.5 } : {}), ...(drag?.over && !drag.dragging ? { boxShadow: "inset 0 2px 0 #1f4fd1" } : {}) }}>
      {drag && (
        <span draggable title="Drag to reorder" aria-hidden
          onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", "column"); drag.onDragStart(); }}
          onDragEnd={drag.onDragEnd}
          style={{ cursor: "grab", color: "#98a2b3", fontSize: 14, lineHeight: "28px", padding: "0 2px", userSelect: "none", flex: "none" }}>⠿</span>
      )}
      <div style={{ flex: 1, display: "grid", gap: 6, minWidth: 0 }}>{children}</div>
      <div style={{ display: "flex", gap: 4, flex: "none" }}>
        {onUp && <button type="button" style={icon} onClick={onUp} title="Move up" aria-label="Move up">↑</button>}
        {onDown && <button type="button" style={icon} onClick={onDown} title="Move down" aria-label="Move down">↓</button>}
        {onRemove && <button type="button" style={{ ...icon, color: "#b42318" }} onClick={onRemove} title="Remove" aria-label="Remove">✕</button>}
      </div>
    </div>
  );
}

const move = <T,>(xs: T[], i: number, d: -1 | 1): T[] => { const a = [...xs]; [a[i], a[i + d]] = [a[i + d], a[i]]; return a; };
const without = <T,>(xs: T[], i: number): T[] => xs.filter((_, j) => j !== i);
const replace = <T,>(xs: T[], i: number, x: T): T[] => xs.map((y, j) => (j === i ? x : y));
const Add = ({ onClick, children, disabled }: { onClick: () => void; children: React.ReactNode; disabled?: boolean }) => (
  <div><button type="button" onClick={onClick} disabled={disabled} style={btn("plain", disabled)}>+ {children}</button></div>
);

/**
 * What to report on. Bids, Quotes and Change Orders can be picked together, and so can Purchase Orders and Work
 * Orders: with one of a group picked, the others of that group add to it and everything else is greyed out. Clicking
 * the only one picked clears the choice (the report keeps it until something else is picked).
 */
function DatasetStep({ catalog, value, onChange }: { catalog: Catalog; value: string[]; onChange: (ids: string[]) => void }) {
  const [cleared, setCleared] = useState(false);
  const picked = cleared ? [] : value;
  const group = (catalog.groups ?? []).find((g) => picked.length > 0 && picked.every((x) => g.includes(x)));
  const label = (id: string) => catalog.datasets.find((d) => d.id === id)?.label ?? id;
  const click = (id: string) => {
    if (picked.includes(id)) {
      if (picked.length === 1) { setCleared(true); return; }
      onChange(picked.filter((x) => x !== id));
    } else if (group?.includes(id)) onChange([...picked, id]);
    else { setCleared(false); onChange([id]); }
  };
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        {catalog.datasets.map((d) => {
          const on = picked.includes(d.id);
          const addable = !on && !!group?.includes(d.id);
          const off = !d.available || (!!group && !group.includes(d.id));
          return (
            <button key={d.id} type="button" disabled={off} aria-pressed={on} onClick={() => click(d.id)}
              title={addable ? `Add ${d.label} to this report` : on && picked.length > 1 ? `Remove ${d.label}` : undefined}
              style={{ ...btn(on ? "primary" : "plain", off), textAlign: "left", padding: "8px 12px", opacity: off ? 0.45 : 1, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <span>{d.label}{!d.available && <span style={{ fontSize: 11, display: "block" }}>Coming soon</span>}</span>
              {group && (on || addable) && <span aria-hidden style={{ fontSize: 15, lineHeight: 1 }}>{on ? "✓" : "+"}</span>}
            </button>
          );
        })}
      </div>
      {cleared && <div style={muted}>Pick what to report on.</div>}
      {group && (
        <div style={muted}>
          {group.map(label).join(", ").replace(/, ([^,]*)$/, " and $1")} can be in one report: click + to add one. Columns can come from any of
          them (blank where a document doesn&apos;t have it); filters, groupings, values and sorting use only the fields they all have.
          To report on something else, unselect {picked.length > 1 ? "them" : label(picked[0])} first.
        </div>
      )}
      <div style={muted}>Every report can also use the fields of the job each record belongs to.</div>
      {catalog.comingSoon.length > 0 && <div style={muted}>Coming soon: {catalog.comingSoon.map((c, i) => <Fragment key={c.label}>{i > 0 && ", "}<span title={c.reason} style={{ borderBottom: "1px dotted #98a2b3" }}>{c.label}</span></Fragment>)}.</div>}
    </>
  );
}

function ColumnsStep({ def, fields, label, update }: { def: Def; fields: CatalogField[]; label: (id: string) => string; update: (p: Partial<Def>) => void }) {
  const [q, setQ] = useState("");
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const used = new Set(def.columns.map((c) => c.ref));
  const formulaFields = def.rowFormulas.map((r) => ({ id: r.id, label: `${r.label} (calculated)`, type: "number" } as CatalogField));
  const all = [...fields.filter((f) => !f.hidden || used.has(f.id)), ...formulaFields];
  const needle = q.trim().toLowerCase();
  const shown = needle ? all.filter((f) => f.label.toLowerCase().includes(needle)) : all;
  const full = def.columns.length >= LIMITS.columns;
  const toggle = (id: string) => used.has(id)
    ? update({ columns: def.columns.filter((c) => c.ref !== id) })
    : !full && update({ columns: [...def.columns, { ref: id }] });
  const groups: [string, CatalogField[]][] = [
    ["Fields", shown.filter((f) => !f.id.startsWith("job."))],
    ["From the job", shown.filter((f) => f.id.startsWith("job."))],
  ];
  return (
    <>
      <div style={muted}>The fields listed for each matching record, in this order. Click a record number to open it in the CRM.</div>
      {def.columns.map((c, i) => (
        <Row key={`${c.ref}-${i}`} onRemove={() => update({ columns: without(def.columns, i) })}
          onUp={i > 0 ? () => update({ columns: move(def.columns, i, -1) }) : undefined}
          onDown={i < def.columns.length - 1 ? () => update({ columns: move(def.columns, i, 1) }) : undefined}
          drag={{
            onDragStart: () => setDragFrom(i), onDragOver: () => setDragOver(i),
            onDrop: () => { if (dragFrom != null) update({ columns: moveItem(def.columns, dragFrom, i) }); setDragFrom(null); setDragOver(null); },
            onDragEnd: () => { setDragFrom(null); setDragOver(null); },
            dragging: dragFrom === i, over: dragFrom != null && dragOver === i,
          }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span style={{ fontSize: 13, flex: 1 }}>{label(c.ref)}</span>
            <input aria-label="Column heading" placeholder="Heading (optional)" value={c.label ?? ""} maxLength={80} style={{ ...input, width: 150 }}
              onChange={(e) => update({ columns: replace(def.columns, i, { ...c, label: e.target.value || undefined }) })} />
          </div>
        </Row>
      ))}
      <div style={{ border: "1px solid #eaecf0", borderRadius: 10, overflow: "hidden" }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", borderBottom: "1px solid #eaecf0", color: "#667085" }}>
          <Icon name="search" size={16} />
          <input aria-label="Search fields" placeholder="Search fields…" value={q} onChange={(e) => setQ(e.target.value)}
            style={{ border: "none", outline: "none", fontSize: 13, flex: 1, minWidth: 0, background: "none" }} />
          <span style={{ fontSize: 12 }}>{def.columns.length}/{LIMITS.columns}</span>
        </label>
        <div style={{ maxHeight: 240, overflow: "auto", padding: "4px 0" }}>
          {groups.filter(([, xs]) => xs.length).map(([title, xs]) => (
            <div key={title}>
              <div style={{ fontSize: 11, fontWeight: 600, color: "#98a2b3", textTransform: "uppercase", letterSpacing: ".04em", padding: "6px 10px 2px" }}>{title}</div>
              {xs.map((f) => {
                const on = used.has(f.id);
                return (
                  <label key={f.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 10px", fontSize: 13, cursor: on || !full ? "pointer" : "default", color: on || !full ? "#101828" : "#98a2b3" }}>
                    <input type="checkbox" checked={on} disabled={!on && full} onChange={() => toggle(f.id)} />{f.label}
                    {f.partial && f.onlyOn && <span style={{ ...muted, fontSize: 12 }}>({f.onlyOn.join(", ")} only)</span>}
                  </label>
                );
              })}
            </div>
          ))}
          {!shown.length && <div style={{ ...muted, padding: "8px 10px" }}>No fields match “{q}”.</div>}
        </div>
      </div>
    </>
  );
}

// ----- filters -----

const NO_VALUE = new Set(["is_empty", "is_not_empty", "is_true", "is_false"]);

function defaultValue(f: CatalogField | undefined, op: string): unknown {
  if (!f || NO_VALUE.has(op)) return undefined;
  if (f.type === "date" && op === "preset") return { preset: "this_month" };
  if (f.type === "date" && op === "open_as_of") return "today";
  return undefined;
}

function FilterEditor({ f, fields, onChange, allowAsk }: { f: Filter; fields: CatalogField[]; onChange: (f: Filter) => void; allowAsk: boolean }) {
  const field = fields.find((x) => x.id === f.field);
  const ops = field ? opsFor(field) : [];
  return (
    <>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <FieldSelect fields={fields} value={f.field} filter={(x) => x.filterable}
          onChange={(id) => { const nf = fields.find((x) => x.id === id); const op = nf ? opsFor(nf)[0] : ""; onChange({ ...(f.id ? { id: f.id } : {}), field: id, op, value: defaultValue(nf, op), ask: f.ask }); }} />
        {field && (
          <select aria-label="Condition" value={f.op} style={input} onChange={(e) => onChange({ ...f, op: e.target.value, value: defaultValue(field, e.target.value) })}>
            {ops.map((o) => <option key={o} value={o}>{OP_LABEL[o] ?? o}</option>)}
          </select>
        )}
      </div>
      {field && !NO_VALUE.has(f.op) && <ValueInput field={field} op={f.op} value={f.value} onChange={(value) => onChange({ ...f, value })} optional={!!f.ask} />}
      {allowAsk && field && !NO_VALUE.has(f.op) && (
        <label style={{ ...muted, display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={!!f.ask} onChange={(e) => onChange({ ...f, ask: e.target.checked || undefined })} />
          Ask when running{f.ask ? " (the value above is the default; leave it empty for All)" : ""}
        </label>
      )}
    </>
  );
}

/** Value input for one filter; produces exactly the shapes the server validates. Percents are typed as 25 for 25%. */
export function ValueInput({ field, op, value, onChange, optional }: { field: CatalogField; op: string; value: unknown; onChange: (v: unknown) => void; optional?: boolean }) {
  const t = field.type;
  const list = (s: string) => { const xs = s.split(",").map((x) => x.trim()).filter(Boolean); return xs.length ? xs : undefined; };
  const pct = t === "percent";
  const toNum = (s: string) => (s.trim() === "" ? undefined : pct ? Number(s) / 100 : Number(s));
  const fromNum = (v: unknown) => (typeof v === "number" ? String(pct ? Math.round(v * 1e6) / 1e4 : v) : "");
  const ph = optional ? "(All)" : undefined;

  if (t === "text" && (op === "any_of" || op === "none_of")) return <input style={input} placeholder={ph ?? "Values, separated by commas"} defaultValue={Array.isArray(value) ? value.join(", ") : ""} onChange={(e) => onChange(list(e.target.value))} />;
  if (t === "tags") return <input style={input} placeholder={ph ?? "Tags, separated by commas"} defaultValue={Array.isArray(value) ? value.join(", ") : ""} onChange={(e) => onChange(list(e.target.value))} />;
  if (t === "text") return <input style={input} placeholder={ph ?? "Value"} value={typeof value === "string" ? value : ""} maxLength={200} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />;
  if (t === "number" || t === "money" || t === "percent") {
    const unit = pct ? " %" : t === "money" ? " $" : "";
    if (op === "between") {
      const [a, b] = Array.isArray(value) ? value : [undefined, undefined];
      const set = (i: 0 | 1, s: string) => { const next = [a, b]; next[i] = toNum(s); onChange(next[0] === undefined && next[1] === undefined ? undefined : next); };
      return <div style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="number" style={{ ...input, width: 110 }} placeholder="From" value={fromNum(a)} onChange={(e) => set(0, e.target.value)} /><span style={muted}>and</span><input type="number" style={{ ...input, width: 110 }} placeholder="To" value={fromNum(b)} onChange={(e) => set(1, e.target.value)} /><span style={muted}>{unit}</span></div>;
    }
    return <div style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="number" style={{ ...input, width: 140 }} placeholder={ph} value={fromNum(value)} onChange={(e) => onChange(toNum(e.target.value))} /><span style={muted}>{unit}</span></div>;
  }
  if (t === "date") {
    if (op === "preset") {
      const v = (value ?? {}) as { preset?: string; n?: number };
      const needsN = v.preset === "last_n_days" || v.preset === "next_n_days";
      return (
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <select style={input} value={v.preset ?? ""} onChange={(e) => {
            const preset = e.target.value;
            onChange(!preset ? undefined : preset === "last_n_days" || preset === "next_n_days" ? { preset, n: v.n ?? 30 } : { preset });
          }}>
            {optional && <option value="">(All)</option>}
            {DATE_PRESETS.map((x) => <option key={x} value={x}>{PRESET_LABEL[x]}</option>)}
          </select>
          {needsN && <><input type="number" min={1} max={3650} style={{ ...input, width: 80 }} value={v.n ?? ""} onChange={(e) => onChange({ preset: v.preset, n: e.target.value ? Math.round(Number(e.target.value)) : undefined })} /><span style={muted}>days, incl. today</span></>}
        </div>
      );
    }
    if (op === "open_as_of") {
      const mode = value === undefined ? "" : value === "today" ? "today" : "date";
      const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
      return (
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <select aria-label="Open as of" style={input} value={mode}
            onChange={(e) => onChange(e.target.value === "today" ? "today" : e.target.value === "date" ? localToday() : undefined)}>
            {(optional || mode === "") && <option value="">{optional ? "(All)" : "Choose…"}</option>}
            <option value="today">Today</option>
            <option value="date">A date…</option>
          </select>
          {mode === "date" && <input type="date" aria-label="Open as of date" style={{ ...input, width: 160 }} value={value as string} onChange={(e) => onChange(e.target.value || "today")} />}
          <span style={muted}>won by then and not closed by then</span>
        </div>
      );
    }
    if (op === "between") {
      const [a, b] = Array.isArray(value) ? (value as string[]) : ["", ""];
      const set = (i: 0 | 1, s: string) => { const next = [a ?? "", b ?? ""]; next[i] = s; onChange(next[0] || next[1] ? next : undefined); };
      return <div style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="date" style={input} value={a ?? ""} onChange={(e) => set(0, e.target.value)} /><span style={muted}>to</span><input type="date" style={input} value={b ?? ""} onChange={(e) => set(1, e.target.value)} /></div>;
    }
    return <input type="date" style={{ ...input, width: 160 }} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || undefined)} />;
  }
  return null;
}

/** Filters without a group, then the OR groups (numbered 1, 2… with no gaps). */
export const filterGroupIds = (filters: Filter[]) => [...new Set(filters.map((f) => f.group).filter((g): g is number => !!g))].sort((a, b) => a - b);

/** The filters after removing OR group `g` (its filters go; later groups move up one). */
export function withoutFilterGroup(filters: Filter[], g: number): Filter[] {
  return filters.filter((f) => f.group !== g).map((f) => (f.group && f.group > g ? { ...f, group: f.group - 1 } : f));
}

function FiltersStep({ def, fields, update }: { def: Def; fields: CatalogField[]; update: (p: Partial<Def>) => void }) {
  const full = def.filters.length >= LIMITS.filters;
  const groups = filterGroupIds(def.filters);
  const add = (group?: number) => update({ filters: withFilterIds([...def.filters, { field: "", op: "", ...(group ? { group } : {}) }]) });
  const rows = (group: number | undefined) => def.filters.map((f, i) => ({ f, i })).filter(({ f }) => (f.group ?? 0) === (group ?? 0)).map(({ f, i }) => (
    <Row key={f.id ?? i} onRemove={() => update({ filters: without(def.filters, i) })}>
      <FilterEditor f={f} fields={fields} allowAsk onChange={(nf) => update({ filters: replace(def.filters, i, { ...nf, ...(f.group ? { group: f.group } : {}) }) })} />
    </Row>
  ));
  return (
    <>
      <div style={muted}>Records must match every filter here. Text matches ignore upper/lower case; “is not” also keeps blanks.</div>
      {rows(undefined)}
      <Add disabled={full} onClick={() => add()}>Add a filter</Add>
      {groups.length > 0 && (
        <div style={muted}>…and at least one of these groups (a record matches a group when it matches every filter in it):</div>
      )}
      {groups.map((g, k) => (
        <Fragment key={g}>
          {k > 0 && <div style={{ fontSize: 12, fontWeight: 700, color: "#1f4fd1", textAlign: "center" }}>OR</div>}
          <div role="group" aria-label={`OR group ${g}`} style={{ border: "1px dashed #9db3f0", borderRadius: 8, padding: 8, display: "grid", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, fontWeight: 600 }}>
              <span>Group {g}</span>
              <button type="button" style={{ ...btn(), fontSize: 12, padding: "2px 8px" }} onClick={() => update({ filters: withoutFilterGroup(def.filters, g) })}>Remove group</button>
            </div>
            {rows(g)}
            <Add disabled={full} onClick={() => add(g)}>Add a filter to group {g}</Add>
          </div>
        </Fragment>
      ))}
      <Add disabled={full || groups.length >= LIMITS.orGroups} onClick={() => add((groups.at(-1) ?? 0) + 1)}>Add an OR group</Add>
      {groups.length === 1 && <div style={muted}>Add a second group for “this or that”, e.g. Stage is ITB, or Owner is Ann and Amount is over 50,000.</div>}
    </>
  );
}

// ----- grouping -----

function BucketSelect({ field, buckets, value, onChange }: { field: CatalogField | undefined; buckets: readonly string[]; value: string | undefined; onChange: (b: string | undefined) => void }) {
  if (field?.type !== "date") return null;
  return (
    <select aria-label="Date grouping" style={input} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">By…</option>
      {buckets.map((b) => <option key={b} value={b}>{BUCKET_LABEL[b]}</option>)}
    </select>
  );
}

function RowsStep({ def, fields, update }: { def: Def; fields: CatalogField[]; update: (p: Partial<Def>) => void }) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  return (
    <>
      <div style={muted}>Up to two levels, e.g. Owner → Company. Each group shows its count and values; blanks are grouped last as “(blank)”.</div>
      {def.groupBy.map((g, i) => (
        <Row key={i} onRemove={() => update({ groupBy: without(def.groupBy, i) })} onUp={i > 0 ? () => update({ groupBy: move(def.groupBy, i, -1) }) : undefined}>
          <div style={{ display: "flex", gap: 6 }}>
            <FieldSelect fields={fields} value={g.field} filter={(f) => f.groupable && (f.id === g.field || f.id !== def.pivot?.field)}
              onChange={(id) => update({ groupBy: replace(def.groupBy, i, { field: id, bucket: byId.get(id)?.type === "date" ? "month" : undefined }) })} />
            <BucketSelect field={byId.get(g.field)} buckets={GROUP_BUCKETS} value={g.bucket} onChange={(bucket) => update({ groupBy: replace(def.groupBy, i, { ...g, bucket }) })} />
          </div>
        </Row>
      ))}
      <Add disabled={def.groupBy.length >= LIMITS.groupBy} onClick={() => update({ groupBy: [...def.groupBy, { field: "" }] })}>
        {def.groupBy.length ? "Add a second level" : "Add a grouping"}
      </Add>
    </>
  );
}

/** A pivot cell must hold a number, so picking a pivot with no values adds a Count (changeable in step 6). */
export function choosePivot(def: Def, id: string | undefined, fields: CatalogField[], takenIds: () => Set<string>): Partial<Def> {
  if (!id) return { pivot: undefined };
  const pivot = { field: id, bucket: fields.find((f) => f.id === id)?.type === "date" ? "month" : undefined };
  return def.values.length ? { pivot } : { pivot, values: [{ id: makeId("count", takenIds()), agg: "count", label: "Count" }] };
}

function PivotStep({ def, fields, update, takenIds }: { def: Def; fields: CatalogField[]; update: (p: Partial<Def>) => void; takenIds: () => Set<string> }) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const groupFields = new Set(def.groupBy.map((g) => g.field));
  return (
    <>
      <div style={muted}>Splits each row's numbers into columns, like a spreadsheet pivot table. Example: group rows by Company, split into columns by Invoice Date by month, and use Sum of Amount in step 6: one row per company, one column per month (Jan, Feb, Mar…), plus a Total column. Each column shows a number from step 6, so a Count is added for you if you have none (change it to Sum of Amount, etc.). To list records under each month instead, use “Group rows by” (step 4).</div>
      <div style={{ display: "flex", gap: 6 }}>
        <FieldSelect fields={fields} value={def.pivot?.field} allowNone="None" filter={(f) => f.pivotable && !groupFields.has(f.id)}
          onChange={(id) => update(choosePivot(def, id || undefined, fields, takenIds))} />
        {def.pivot && <BucketSelect field={byId.get(def.pivot.field)} buckets={PIVOT_BUCKETS} value={def.pivot.bucket} onChange={(bucket) => update({ pivot: { ...def.pivot!, bucket } })} />}
      </div>
      {def.pivot && !def.values.length && <div style={noteBox}>Each column needs a number to show. Add a value in step 6 (e.g. Count or Sum of Amount).</div>}
    </>
  );
}

// ----- values -----

function ValuesStep({ def, fields, update, takenIds }: { def: Def; fields: CatalogField[]; update: (p: Partial<Def>) => void; takenIds: () => Set<string> }) {
  const [openWhere, setOpenWhere] = useState<number | null>(null);
  const aggFields = (agg: string) => fields.filter((f) => f.aggregates.includes(agg));
  const autoLabel = (agg: string, field?: string) => (agg === "count" && !field ? "Count" : `${AGG_LABEL[agg]} of ${fields.find((f) => f.id === field)?.label ?? "…"}`);
  return (
    <>
      <div style={muted}>Totals for each group and the whole report. Add “only where” conditions for COUNT IF / SUM IF, e.g. open bids.</div>
      {def.values.map((v, i) => {
        const set = (nv: Partial<Value>) => {
          const merged = { ...v, ...nv };
          const wasAuto = !v.label || v.label === autoLabel(v.agg, v.field);
          if (wasAuto && ("agg" in nv || "field" in nv)) merged.label = autoLabel(merged.agg, merged.field);
          update({ values: replace(def.values, i, merged) });
        };
        return (
          <Row key={v.id} onRemove={() => update({ values: without(def.values, i) })} onUp={i > 0 ? () => update({ values: move(def.values, i, -1) }) : undefined}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <select aria-label="Calculation" style={input} value={v.agg} onChange={(e) => {
                const agg = e.target.value;
                set({ agg, field: v.field && aggFields(agg).some((f) => f.id === v.field) ? v.field : undefined });
              }}>
                {Object.keys(AGG_LABEL).map((a) => <option key={a} value={a}>{AGG_LABEL[a]}</option>)}
              </select>
              <FieldSelect fields={aggFields(v.agg)} value={v.field} allowNone={v.agg === "count" ? "Records" : "Choose a field…"} onChange={(id) => set({ field: id || undefined })} />
            </div>
            {(v.agg === "sum" || v.agg === "max" || v.agg === "avg") && v.field && fields.find((f) => f.id === v.field)?.aggregates.includes("sum_per_job") && (
              <div style={{ ...noteBox, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ flex: 1, minWidth: 180 }}>
                  A job has one {fields.find((f) => f.id === v.field)?.label.replace(/^Job: /, "")} but can have many {def.datasets ? "records" : "rows"} here, so
                  {v.agg === "sum" ? " Sum counts it once per row." : v.agg === "max" ? " Maximum is right per job but not in totals (the largest job, not all of them)." : " Average weighs jobs by their number of rows."}
                </span>
                <button type="button" style={btn("plain")} onClick={() => set({ agg: "sum_per_job" })}>Use Sum, once per job</button>
              </div>
            )}
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input aria-label="Value name" style={{ ...input, flex: 1 }} value={v.label ?? ""} maxLength={80} placeholder="Name" onChange={(e) => set({ label: e.target.value || undefined })} />
              <span style={{ ...muted, fontSize: 11 }} title="Use this name in summary formulas">id: {v.id}</span>
            </div>
            {(v.where?.length || openWhere === i) ? (
              <div style={{ display: "grid", gap: 6, borderLeft: "3px solid #e0e7ff", paddingLeft: 8 }}>
                <div style={{ ...muted, fontSize: 12 }}>Only where:</div>
                {(v.where ?? []).map((w, j) => (
                  <Row key={j} onRemove={() => set({ where: without(v.where ?? [], j).length ? without(v.where ?? [], j) : undefined })}>
                    <FilterEditor f={w} fields={fields} allowAsk={false} onChange={(nw) => set({ where: replace(v.where ?? [], j, nw) })} />
                  </Row>
                ))}
                <Add disabled={(v.where?.length ?? 0) >= LIMITS.whereFilters} onClick={() => set({ where: [...(v.where ?? []), { field: "", op: "" }] })}>Add a condition</Add>
              </div>
            ) : (
              <div><button type="button" style={btn("link")} onClick={() => setOpenWhere(i)}>+ Only where…</button></div>
            )}
          </Row>
        );
      })}
      <Add disabled={def.values.length >= LIMITS.values} onClick={() => update({ values: [...def.values, { id: makeId("count", takenIds()), agg: "count", label: "Count" }] })}>Add a value</Add>
    </>
  );
}

// ----- formulas -----

function FormulaList({ title, help, list, refs, onChange, takenIds, fmt }: {
  title: string; help: string; list: Formula[]; refs: { id: string; label: string }[]; onChange: (l: Formula[]) => void; takenIds: () => Set<string>; fmt: string;
}) {
  return (
    <div style={{ display: "grid", gap: 6 }}>
      <div style={{ fontWeight: 600, fontSize: 13 }}>{title}</div>
      <div style={muted}>{help}</div>
      {list.map((f, i) => (
        <Row key={f.id} onRemove={() => onChange(without(list, i))}>
          <div style={{ display: "flex", gap: 6 }}>
            <input aria-label="Formula name" style={{ ...input, flex: 1 }} value={f.label} maxLength={80} placeholder="Name" onChange={(e) => onChange(replace(list, i, { ...f, label: e.target.value }))} />
            <select aria-label="Format" style={input} value={f.format} onChange={(e) => onChange(replace(list, i, { ...f, format: e.target.value }))}>
              {["number", "money", "percent"].map((x) => <option key={x} value={x}>{FORMAT_LABEL[x]}</option>)}
            </select>
          </div>
          <input aria-label="Formula" style={{ ...input, fontFamily: "ui-monospace, monospace" }} value={f.expr} maxLength={300} placeholder="e.g. profit / pre_tax_total"
            onChange={(e) => onChange(replace(list, i, { ...f, expr: e.target.value }))} />
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {refs.filter((r) => r.id !== f.id).map((r) => (
              <button key={r.id} type="button" title={`Insert ${r.id}`} style={{ ...btn("plain"), padding: "1px 6px", fontSize: 11 }}
                onClick={() => onChange(replace(list, i, { ...f, expr: `${f.expr}${f.expr && !/[\s(+\-*/]$/.test(f.expr) ? " " : ""}${r.id}` }))}>{r.label}</button>
            ))}
          </div>
        </Row>
      ))}
      <Add disabled={list.length >= LIMITS.formulas} onClick={() => onChange([...list, { id: makeId(`calc ${list.length + 1}`, takenIds()), label: `Calculation ${list.length + 1}`, expr: "", format: fmt }])}>Add</Add>
    </div>
  );
}

/** A new calculated column is shown as a column (uncheck it in Columns to hide it); a removed one leaves Columns. */
export function syncFormulaColumns(def: Def, next: Formula[]): Def["columns"] {
  const before = new Set(def.rowFormulas.map((r) => r.id));
  const after = new Set(next.map((r) => r.id));
  const kept = def.columns.filter((c) => !before.has(c.ref) || after.has(c.ref));
  const added = next.filter((r) => !before.has(r.id)).map((r) => ({ ref: r.id }));
  return [...kept, ...added].slice(0, LIMITS.columns);
}

function CalculatedStep({ def, fields, update, takenIds }: { def: Def; fields: CatalogField[]; update: (p: Partial<Def>) => void; takenIds: () => Set<string> }) {
  const numeric = fields.filter((f) => ["number", "money", "percent", "date"].includes(f.type)).map((f) => ({ id: f.id, label: f.label }));
  return (
    <>
      <div style={muted}>Use + − * / and parentheses. Click a name to insert it. Dividing by zero shows a blank.</div>
      <div style={muted}>
        Dates: <code>later − earlier</code> gives whole days (e.g. <code>bid_due_at - created_on</code>); <code>DAYS(later, earlier)</code> is the
        same, and <code>TODAY()</code> is today, e.g. days since created: <code>TODAY() - created_on</code>. Use the Number format; a blank date
        leaves the result blank.
      </div>
      <FormulaList title="Calculated columns (per record)" help="e.g. Open = Total − Paid. Each one is added as a column (uncheck it in Columns to hide it); sum it in Values for group totals." list={def.rowFormulas}
        refs={[...numeric, ...def.rowFormulas.map((r) => ({ id: r.id, label: r.label }))]} onChange={(rowFormulas) => update({ rowFormulas, columns: syncFormulaColumns(def, rowFormulas) })} takenIds={takenIds} fmt="money" />
      <FormulaList title="Summary formulas (per group and total)" help="Built from your values, e.g. Margin % = Profit ÷ Pre-tax, or Open % = Open bids ÷ All bids. Weighted correctly at every level." list={def.summaryFormulas}
        refs={[...def.values.map((v) => ({ id: v.id, label: v.label ?? v.id })), ...def.summaryFormulas.map((s) => ({ id: s.id, label: s.label }))]} onChange={(summaryFormulas) => update({ summaryFormulas })} takenIds={takenIds} fmt="percent" />
    </>
  );
}

// ----- sort, chart, save -----

type SortKind = "date" | "number" | "text" | "boolean";
const DIR_LABEL: Record<SortKind, { asc: string; desc: string }> = {
  date: { asc: "Oldest to newest", desc: "Newest to oldest" },
  number: { asc: "Low to high", desc: "High to low" },
  text: { asc: "A to Z", desc: "Z to A" },
  boolean: { asc: "No first", desc: "Yes first" },
};
/** Dates and text start oldest-first / A–Z; numbers start high to low (biggest first). */
const DEFAULT_DIR: Record<SortKind, "asc" | "desc"> = { date: "asc", text: "asc", number: "desc", boolean: "desc" };

/** What kind of thing a sort reference is: a field, a calculated column, a value or a summary formula. */
export function sortKind(ref: string, def: Def, fields: CatalogField[]): SortKind {
  const ofType = (t: string | undefined): SortKind =>
    t === "date" ? "date" : t === "boolean" ? "boolean" : t === "text" || t === "tags" ? "text" : "number";
  const f = fields.find((x) => x.id === ref);
  if (f) return ofType(f.type);
  const v = def.values.find((x) => x.id === ref);
  if (v) return (v.agg === "min" || v.agg === "max") && v.field ? ofType(fields.find((x) => x.id === v.field)?.type) : "number";
  return "number"; // calculated columns and summary formulas
}

function SortStep({ def, fields, label, update }: { def: Def; fields: CatalogField[]; label: (id: string) => string; update: (p: Partial<Def>) => void }) {
  const options = [...new Set([...def.groupBy.map((g) => g.field), ...def.values.map((v) => v.id), ...def.summaryFormulas.map((s) => s.id), ...def.columns.map((c) => c.ref)])];
  const kind = (ref: string) => sortKind(ref, def, fields);
  return (
    <>
      <div style={muted}>{def.groupBy.length ? "Groups sort by their name unless you choose a value, e.g. Open % high to low." : "Records sort by these columns."}</div>
      {def.sort.map((s, i) => (
        <Row key={i} onRemove={() => update({ sort: without(def.sort, i), ...(def.sort.length === 1 ? { topN: undefined } : {}) })}>
          <div style={{ display: "flex", gap: 6 }}>
            <select aria-label="Sort by" style={{ ...input, flex: 1 }} value={s.ref} onChange={(e) => update({ sort: replace(def.sort, i, { ref: e.target.value, dir: DEFAULT_DIR[kind(e.target.value)] }) })}>
              {options.map((o) => <option key={o} value={o}>{label(o)}</option>)}
            </select>
            <select aria-label="Direction" style={input} value={s.dir} onChange={(e) => update({ sort: replace(def.sort, i, { ...s, dir: e.target.value as "asc" | "desc" }) })}>
              <option value="asc">{DIR_LABEL[kind(s.ref)].asc}</option><option value="desc">{DIR_LABEL[kind(s.ref)].desc}</option>
            </select>
          </div>
        </Row>
      ))}
      <Add disabled={def.sort.length >= LIMITS.sort || !options.length} onClick={() => update({ sort: [...def.sort, { ref: options[0], dir: DEFAULT_DIR[kind(options[0])] }] })}>Add a sort</Add>
      {def.sort.length > 0 && (
        <label style={{ ...muted, display: "flex", gap: 6, alignItems: "center" }}>
          Show only the top
          <input type="number" min={1} max={LIMITS.topN} style={{ ...input, width: 80 }} value={def.topN ?? ""} placeholder="all"
            onChange={(e) => update({ topN: e.target.value ? Math.min(LIMITS.topN, Math.max(1, Math.round(Number(e.target.value)))) : undefined })} />
          {def.groupBy.length ? "groups" : "records"}
        </label>
      )}
    </>
  );
}

function ChartStep({ def, update }: { def: Def; update: (p: Partial<Def>) => void }) {
  const choices = [...def.values.map((v) => ({ id: v.id, label: v.label ?? v.id })), ...def.summaryFormulas.map((s) => ({ id: s.id, label: s.label }))];
  if (!def.groupBy.length && !def.pivot) return <div style={muted}>Add a row grouping or split into columns to chart this report.</div>;
  if (!choices.length) return <div style={muted}>Add a value to chart.</div>;
  const chart = def.chart;
  return (
    <>
      <div style={{ display: "flex", gap: 6 }}>
        {(["none", "bar", "line"] as const).map((t) => (
          <button key={t} type="button" style={btn((chart?.type ?? "none") === t ? "primary" : "plain")}
            onClick={() => update({ chart: t === "none" ? undefined : { type: t, values: chart?.values.length ? chart.values : [choices[0].id] } })}>
            {t === "none" ? "No chart" : t === "bar" ? "Bar" : "Line"}
          </button>
        ))}
      </div>
      {chart && (
        <div style={{ display: "grid", gap: 4 }}>
          <div style={muted}>Chart up to two values (shown on the report page):</div>
          {choices.map((c) => {
            const on = chart.values.includes(c.id);
            return (
              <label key={c.id} style={{ fontSize: 13, display: "flex", gap: 6 }}>
                <input type="checkbox" checked={on} disabled={!on && chart.values.length >= 2}
                  onChange={() => { const values = on ? chart.values.filter((x) => x !== c.id) : [...chart.values, c.id]; update({ chart: values.length ? { ...chart, values } : undefined }); }} />
                {c.label}
              </label>
            );
          })}
        </div>
      )}
    </>
  );
}

type Meta = { id: string | null; name: string; description: string; visibility: "org" | "private"; canEdit: boolean };

/** The title a report gets until the user types one: "{Record} Report", plus the date range when a date filter is set (e.g. "Job Report This Year"). */
export function autoTitle(def: Pick<Def, "dataset" | "filters">, ds: { label: string; fields: CatalogField[] }): string {
  const noun = ds.label.includes("&") ? ds.label : ds.label.replace(/s$/, ""); // several documents: "Bids & Quotes Report"
  const fmt = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return y && m && dd ? `${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][m - 1]} ${dd}, ${y}` : d; };
  const cap = (x: string) => x.replace(/\b\w/g, (c) => c.toUpperCase());
  let when = "";
  for (const f of def.filters) {
    if (f.group || ds.fields.find((x) => x.id === f.field)?.type !== "date" || f.value == null) continue;
    if (f.op === "preset") {
      const v = f.value as { preset?: string; n?: number };
      const l = v.preset ? PRESET_LABEL[v.preset] : undefined;
      if (l) { when = cap(v.n != null ? l.replace("N", String(v.n)) : l); break; }
    } else if (f.op === "between" && Array.isArray(f.value)) {
      const [a, b] = f.value as string[];
      if (a && b) { when = `${fmt(a)} – ${fmt(b)}`; break; }
    }
  }
  return [`${noun} Report`, when].filter(Boolean).join(" ");
}
