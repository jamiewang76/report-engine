"use client";
import { Fragment, useState } from "react";
import type { EngineGroup, EngineResult, OutValue, ValueCells } from "@/lib/builder/engine";
import { card, isNumeric, muted, noteBox, recordUrl, show } from "./ui";

/**
 * Renders a Report Builder result (the JSON from run/preview): totals strip, grouped table (with expandable groups and
 * optional columns across the top), and the matching records. Used by the builder's live preview and the report page.
 */

export type SlimResult = Exclude<EngineResult, { status: "ok" }> | (Omit<Extract<EngineResult, { status: "ok" }>, "rows"> & { rows?: unknown });

const th: React.CSSProperties = { textAlign: "left", padding: "6px 10px", borderBottom: "1px solid #e4e7ec", fontSize: 12, color: "#475467", fontWeight: 600, whiteSpace: "nowrap", background: "#f9fafb", position: "sticky", top: 0 };
const td: React.CSSProperties = { padding: "5px 10px", borderBottom: "1px solid #f2f4f7", fontSize: 13, whiteSpace: "nowrap" };
const num: React.CSSProperties = { textAlign: "right", fontVariantNumeric: "tabular-nums" };

function Val({ format, v, bold }: { format: string; v: unknown; bold?: boolean }) {
  const s = show(format, v);
  return <td style={{ ...td, ...(isNumeric(format) ? num : {}), color: s.negative ? "#b42318" : undefined, fontWeight: bold ? 600 : undefined }}>{s.text}</td>;
}

export default function ResultView({ result: r, rowNoun = { one: "record", many: "records" }, maxHeight = 560 }: {
  result: SlimResult;
  rowNoun?: { one: string; many: string };
  maxHeight?: number;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showRecords, setShowRecords] = useState(false);
  if (r.status !== "ok") return <div style={noteBox}>{r.message}</div>;

  const grouped = r.groups.length > 0 || !!r.pivot;
  const noun = r.rowCount === 1 ? rowNoun.one : rowNoun.many;
  const nothing = !r.columns.length && !grouped && !r.values.length;
  const pivotCols = r.pivot?.columns ?? [];
  const vals = r.values;
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const valueCells = (cells: ValueCells | undefined, bold = false) =>
    vals.map((v) => <Val key={v.id} format={v.format} v={cells?.[v.id] ?? null} bold={bold} />);
  const rowCells = (g: { values: ValueCells; cells?: Record<string, ValueCells>; count: number }, bold = false) => (
    <>
      {!r.pivot && <Val format="number" v={g.count} bold={bold} />}
      {pivotCols.map((c) => <Fragment key={c.key}>{valueCells(g.cells?.[c.key], bold)}</Fragment>)}
      {valueCells(g.values, bold)}
    </>
  );
  const groupRows = (gs: EngineGroup[], path: string): React.ReactNode[] => gs.flatMap((g) => {
    const key = `${path}/${g.key}`;
    const kids = g.children.length > 0;
    const isOpen = open.has(key);
    return [
      <tr key={key} style={{ background: g.level === 0 && kids ? "#fcfcfd" : undefined }}>
        <td style={{ ...td, paddingLeft: 10 + g.level * 18, fontWeight: kids ? 600 : 400 }}>
          {kids ? (
            <button type="button" onClick={() => toggle(key)} aria-expanded={isOpen} style={{ border: "none", background: "none", cursor: "pointer", padding: 0, font: "inherit", color: "inherit" }}>
              <span style={{ display: "inline-block", width: 14, color: "#667085" }}>{isOpen ? "▾" : "▸"}</span>{g.label}
            </button>
          ) : g.label}
        </td>
        {rowCells(g, kids)}
      </tr>,
      ...(kids && isOpen ? groupRows(g.children, key) : []),
    ];
  });

  return (
    <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Tile label={`Matching ${rowNoun.many}`} text={show("number", r.rowCount).text} />
        {vals.map((v) => <Tile key={v.id} label={v.label} text={show(v.format, r.totals[v.id]).text} />)}
      </div>

      {nothing && <div style={{ ...card, ...muted, textAlign: "center", padding: 24 }}>Add columns to list {rowNoun.many}, or a grouping and values for a summary.</div>}

      {grouped && (
        <div style={{ ...card, padding: 0, overflow: "auto", maxHeight }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead>
              {r.pivot && (
                <tr>
                  <th style={th} />
                  {pivotCols.map((c) => <th key={c.key} colSpan={Math.max(vals.length, 1)} style={{ ...th, ...num, borderLeft: "1px solid #e4e7ec" }}>{c.label}</th>)}
                  <th colSpan={Math.max(vals.length, 1)} style={{ ...th, ...num, borderLeft: "1px solid #e4e7ec" }}>Total</th>
                </tr>
              )}
              <tr>
                <th style={{ ...th, top: r.pivot ? 29 : 0 }}>{r.groupLabels.join(" → ") || r.pivot?.label}</th>
                {!r.pivot && <th style={{ ...th, ...num }}>Count</th>}
                {[...pivotCols.map((c) => c.key), "__total"].filter((k) => r.pivot || k === "__total").flatMap((k) =>
                  vals.map((v: OutValue) => <th key={`${k}:${v.id}`} style={{ ...th, ...num, top: r.pivot ? 29 : 0 }}>{v.label}</th>))}
              </tr>
            </thead>
            <tbody>
              {r.groups.length ? groupRows(r.groups, "") : null}
            </tbody>
            <tfoot>
              <tr style={{ background: "#f2f4f7" }}>
                <td style={{ ...td, fontWeight: 700 }}>Total</td>
                {rowCells({ values: r.totals, cells: r.pivot?.totals, count: r.rowCount }, true)}
              </tr>
            </tfoot>
          </table>
          {r.groups.some((g) => g.children.length) && (
            <div style={{ ...muted, padding: "6px 10px", display: "flex", gap: 12 }}>
              <button type="button" style={linkBtn} onClick={() => setOpen(new Set(r.groups.map((g) => `/${g.key}`)))}>Expand all</button>
              <button type="button" style={linkBtn} onClick={() => setOpen(new Set())}>Collapse all</button>
            </div>
          )}
        </div>
      )}

      {r.columns.length > 0 && (
        <div>
          {grouped && (
            <button type="button" style={linkBtn} onClick={() => setShowRecords((x) => !x)}>
              {showRecords ? "Hide" : "Show"} the {show("number", r.rowCount).text} matching {noun}
            </button>
          )}
          {(!grouped || showRecords) && (
            <div style={{ ...card, padding: 0, overflow: "auto", maxHeight, marginTop: grouped ? 8 : 0 }}>
              <table style={{ borderCollapse: "collapse", width: "100%" }}>
                <thead><tr>{r.columns.map((c) => <th key={c.ref} style={{ ...th, ...(isNumeric(c.format) ? num : {}) }}>{c.label}</th>)}</tr></thead>
                <tbody>
                  {r.preview.map((row, i) => (
                    <tr key={i}>
                      {r.columns.map((c) => {
                        const url = recordUrl(c.link, row[`${c.ref}__id`]);
                        if (!url) return <Val key={c.ref} format={c.format} v={row[c.ref]} />;
                        return <td key={c.ref} style={td}><a href={url} target="_blank" rel="noopener noreferrer" style={{ color: "#1f4fd1" }}>{show(c.format, row[c.ref]).text}</a></td>;
                      })}
                    </tr>
                  ))}
                  {!r.preview.length && <tr><td colSpan={r.columns.length} style={{ ...td, ...muted, textAlign: "center", padding: 20 }}>No {rowNoun.many} match these filters.</td></tr>}
                </tbody>
              </table>
              {r.truncated && <div style={{ ...muted, padding: "6px 10px" }}>Showing the first {r.preview.length.toLocaleString("en-US")} of {r.rowCount.toLocaleString("en-US")}. Download to get them all.</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const linkBtn: React.CSSProperties = { border: "none", background: "none", padding: 0, color: "#1f4fd1", cursor: "pointer", fontSize: 13 };

function Tile({ label, text }: { label: string; text: string }) {
  return (
    <div style={{ ...card, padding: "8px 14px", minWidth: 110 }}>
      <div style={{ ...muted, fontSize: 12 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{text}</div>
    </div>
  );
}
