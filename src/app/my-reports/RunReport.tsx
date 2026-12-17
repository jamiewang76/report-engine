"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { p } from "@/lib/basePath";
import { describeFilter } from "@/lib/builder/describe";
import { withFilterIds } from "@/lib/builder/template";
import { formatDate, formatDateTime } from "@/lib/reports/format";
import { ValueInput, type Def } from "../builder/Builder";
import Chart from "../builder/Chart";
import ResultView, { type SlimResult } from "../builder/ResultView";
import { btn, card, errorBox, muted, type CatalogField } from "../builder/ui";

/**
 * The report page for a saved (or starter) Report Builder report: header block per the standard (title, description,
 * Company, Reporter, Report date, Filters · Data as of), "Ask when running" prompts, chart, the grouped / split table
 * and records, and Excel / CSV downloads of exactly what is on screen (same answers).
 */

export type RunTemplate = {
  id: string; name: string; description: string; definition: Def; canEdit: boolean; system: boolean; mine: boolean; createdBy: string;
  /** A MeasureSquare report opened by a Super Admin: edit it for every company it's given to (B6). */
  adminEdit?: boolean;
};
type Header = { title: string; description: string; company: string; reporter: string; reportDate: string; dataAsOf: string | null; timeZone: string };
type Out = { result: SlimResult; header: Header; ms: number };

export default function RunReport({ template: t, fields, rowNoun }: { template: RunTemplate; fields: CatalogField[]; rowNoun: { one: string; many: string } }) {
  const byId = useMemo(() => new Map(fields.map((f) => [f.id, f])), [fields]);
  // Answers are keyed by each filter's stable id, and start from its saved value ("(All)" when it has none).
  const asked = withFilterIds(t.definition.filters).map((f, i) => ({ f, i, key: f.id })).filter((x) => x.f.ask);
  const [answers, setAnswers] = useState<Record<string, unknown>>(() => Object.fromEntries(asked.map(({ f, key }) => [key, f.value])));
  const [out, setOut] = useState<Out | null>(null);
  const [errors, setErrors] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [copying, setCopying] = useState(false);

  const params = useMemo(() => Object.fromEntries(Object.entries(answers).filter(([, v]) => v !== undefined && v !== null && v !== "")), [answers]);

  const run = useCallback(async (ps: Record<string, unknown>) => {
    setBusy(true); setErrors(null);
    try {
      const res = await fetch(p(`/api/builder/templates/${t.id}/run`), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ params: ps }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setErrors(body.errors ?? [body.error ?? "The report couldn't run. Please try again."]); return; }
      setOut(body as Out);
    } catch {
      setErrors(["The report couldn't run. Check your connection and try again."]);
    } finally { setBusy(false); }
  }, [t.id]);

  useEffect(() => { void run(params); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- run once on open with the saved answers

  const q = Object.keys(params).length ? `&params=${encodeURIComponent(JSON.stringify(params))}` : "";
  const saveCopy = async () => {
    setCopying(true); setErrors(null);
    try {
      const res = await fetch(p(`/api/builder/templates/${t.id}/duplicate`), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setErrors([body.error ?? "Couldn't save a copy."]); return; }
      window.location.href = p(`/builder/${body.template.id}`);
    } finally { setCopying(false); }
  };

  const h = out?.header;
  const applied = out?.result.status === "ok" ? out.result.appliedFilters : null;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div style={{ minWidth: 260, flex: 1 }}>
          <a href={p("/")} style={{ ...muted, textDecoration: "none" }}>← Home</a>
          <h1 style={{ fontSize: 24, margin: "6px 0 2px" }}>{t.name}</h1>
          {t.description && <div style={{ color: "#475467", fontSize: 14 }}>{t.description}</div>}
          <div style={{ ...muted, marginTop: 8, display: "grid", gap: 2 }}>
            <div>
              <b>Company:</b> {h?.company ?? "…"} · <b>Reporter:</b> {h?.reporter ?? "…"} · <b>Report date:</b> {h ? formatDate(h.reportDate) : "…"}
              {t.system ? " · Standard report" : t.mine ? "" : ` · Shared by ${t.createdBy}`}
            </div>
            <div>
              <b>Filters:</b> {applied ? (applied.length ? applied.map((f) => describeFilter(f, byId)).join("; ") : "None (all records)") : "…"}
              {" · "}<b>Data as of</b> {h ? (h.dataAsOf ? formatDateTime(h.dataAsOf, h.timeZone) : "not yet synced") : "…"}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {t.canEdit && <a href={p(`/builder/${t.id}`)} style={btn()}>Edit</a>}
          {t.adminEdit && <a href={p(`/builder/${t.id}`)} style={btn()} title="Changes reach every company it's given to">Edit MeasureSquare report</a>}
          {!t.canEdit && <button type="button" style={btn()} disabled={copying} onClick={saveCopy}>{copying ? "Saving…" : "Save my copy to change it"}</button>}
          <a href={p(`/api/builder/templates/${t.id}/export?format=csv${q}`)} style={btn()}>CSV</a>
          <a href={p(`/api/builder/templates/${t.id}/export?format=xlsx${q}`)} style={btn("primary")}>Download Excel</a>
        </div>
      </div>

      {asked.length > 0 && (
        <form onSubmit={(e) => { e.preventDefault(); void run(params); }} style={{ ...card, display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end", padding: 12 }}>
          {asked.map(({ f, i, key }) => {
            const field = byId.get(f.field);
            if (!field) return null;
            return (
              <label key={i} style={{ display: "grid", gap: 4, fontSize: 13 }}>
                <span style={{ fontWeight: 600 }}>{f.label ?? field.label} <span style={{ ...muted, fontWeight: 400 }}>{f.op === "preset" ? "" : describeFilter({ field: f.field, op: f.op }, byId).replace(field.label, "").trim()}</span></span>
                <ValueInput field={field} op={f.op} value={answers[key]} optional onChange={(v) => setAnswers((a) => ({ ...a, [key]: v }))} />
              </label>
            );
          })}
          <button type="submit" style={btn("primary", busy)} disabled={busy}>{busy ? "Running…" : "Run"}</button>
        </form>
      )}

      {errors && <div style={errorBox}>{errors.map((e, i) => <div key={i}>{e}</div>)}</div>}
      {!out && !errors && <div style={{ ...card, ...muted, textAlign: "center", padding: 32 }}>Running on your latest data…</div>}
      {out && (
        <div style={{ display: "grid", gap: 12, opacity: busy ? 0.5 : 1 }}>
          <ResultView result={out.result} rowNoun={rowNoun} maxHeight={720} chart={<Chart result={out.result} chart={t.definition.chart} />} />
          <div style={{ ...muted, fontSize: 12 }}>Ran in {out.ms.toLocaleString("en-US")} ms. The page lists up to 500 records; downloads include every record.</div>
        </div>
      )}
    </div>
  );
}
