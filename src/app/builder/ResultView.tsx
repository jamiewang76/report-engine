"use client";
import { Fragment, useMemo, useState } from "react";
import type { EngineGroup, EngineResult, OutColumn, OutValue, ValueCells } from "@/lib/builder/engine";
import { card, isNumeric, muted, noteBox, recordUrl, show } from "./ui";

/**
 * Renders a Report Builder result (the JSON from run/preview): totals strip, grouped table and the matching records.
 * Grouped with columns: one table; the lowest groups open to list their records under the report's columns.
 * With split into columns (pivot) and rows grouped: same, and each record shows its value in its own column
 * (e.g. Job → its work orders, each counted under its month). Pivot without grouping: records listed below.
 * Used by the builder's preview and the report page.
 */

export type SlimResult = Exclude<EngineResult, { status: "ok" }> | (Omit<Extract<EngineResult, { status: "ok" }>, "rows"> & { rows?: unknown });
type Row = Record<string, unknown>;

const th: React.CSSProperties = { textAlign: "left", padding: "6px 10px", borderBottom: "1px solid #e4e7ec", fontSize: 12, color: "#475467", fontWeight: 600, whiteSpace: "nowrap", background: "#f9fafb", position: "sticky", top: 0 };
const td: React.CSSProperties = { padding: "5px 10px", borderBottom: "1px solid #f2f4f7", fontSize: 13, whiteSpace: "nowrap" };
const num: React.CSSProperties = { textAlign: "right", fontVariantNumeric: "tabular-nums" };
/** First column stays put when the table scrolls sideways (group names, "Total"). */
const stick = (bg = "#fff"): React.CSSProperties => ({ position: "sticky", left: 0, background: bg, zIndex: 1, boxShadow: "inset -1px 0 0 #eaecf0" });
const SEP = "\u0001";

/** Long text wraps at this width instead of stretching its column; everything else fits its data. */
const wrap: React.CSSProperties = { display: "inline-block", maxWidth: 320, whiteSpace: "normal", verticalAlign: "top" };

function Val({ format, v, bold }: { format: string; v: unknown; bold?: boolean }) {
  const s = show(format, v);
  const numeric = isNumeric(format);
  return <td style={{ ...td, ...(numeric ? num : {}), color: s.negative ? "#b42318" : undefined, fontWeight: bold ? 600 : undefined }}>{numeric ? s.text : <span style={wrap}>{s.text}</span>}</td>;
}

function RecordCell({ c, row }: { c: OutColumn; row: Row }) {
  const url = recordUrl((row[`${c.ref}__link`] as string | undefined) ?? c.link, row[`${c.ref}__id`], c.ref.startsWith("job.") ? null : row.__job); // __link: combined reports link each row to its own record
  if (!url) return <Val format={c.format} v={row[c.ref]} />;
  return <td style={td}><a href={url} target="_blank" rel="noopener noreferrer" style={{ ...wrap, color: "#1f4fd1" }}>{show(c.format, row[c.ref]).text}</a></td>;
}

export default function ResultView({ result: r, rowNoun = { one: "record", many: "records" }, maxHeight = 620, part = "all", chart, onMoveColumn, fill = false }: {
  result: SlimResult;
  rowNoun?: { one: string; many: string };
  /** Table height before it scrolls: px, or a CSS length (the Builder's full screen fits the window). */
  maxHeight?: number | string;
  /** "summary": tiles + grouped table (records only inside groups); "records": just the matching records; "all": both. */
  part?: "all" | "summary" | "records";
  /** Shown between the total tiles and the table (the report's chart). */
  chart?: React.ReactNode;
  /** Builder only: column headings can be dragged to reorder the report's columns (by column ref). */
  onMoveColumn?: (fromRef: string, toRef: string) => void;
  /**
   * Builder full screen: fill the parent's height (a flex column) instead of a fixed height, so each table takes the
   * space left under the tiles and its scroll bars (both directions) stay on screen.
   */
  fill?: boolean;
}) {
  const scrollBox: React.CSSProperties = fill
    ? { ...card, padding: 0, overflow: "auto", flex: "1 1 0", minHeight: 240 }
    : { ...card, padding: 0, overflow: "auto", maxHeight };
  const [dragRef, setDragRef] = useState<string | null>(null);
  const [overRef, setOverRef] = useState<string | null>(null);
  /** Props for a record column's heading: draggable when the builder allows reordering. */
  const dragHead = (ref: string): React.ThHTMLAttributes<HTMLTableCellElement> & { style?: React.CSSProperties } => !onMoveColumn ? {} : {
    draggable: true,
    title: "Drag to move this column",
    onDragStart: (e) => { setDragRef(ref); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", ref); },
    onDragOver: (e) => { if (dragRef) { e.preventDefault(); setOverRef(ref); } },
    onDragLeave: () => setOverRef((x) => (x === ref ? null : x)),
    onDrop: (e) => { e.preventDefault(); if (dragRef && dragRef !== ref) onMoveColumn(dragRef, ref); setDragRef(null); setOverRef(null); },
    onDragEnd: () => { setDragRef(null); setOverRef(null); },
    style: { cursor: "grab", opacity: dragRef === ref ? 0.5 : 1, boxShadow: overRef === ref && dragRef !== ref ? "inset 2px 0 0 #1f4fd1" : undefined },
  };
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showRecords, setShowRecords] = useState(false);
  // Records by the groups they're in (lowest level), for listing them inside the grouped table.
  const byLeaf = useMemo(() => {
    const m = new Map<string, Row[]>();
    if (r.status !== "ok") return m;
    for (const row of r.preview) {
      const k = Array.isArray(row.__g) ? (row.__g as string[]).join(SEP) : "";
      (m.get(k) ?? m.set(k, []).get(k)!).push(row);
    }
    return m;
  }, [r]);
  if (r.status !== "ok") return <div style={noteBox}>{r.message}</div>;

  const grouped = r.groups.length > 0 || !!r.pivot;
  const inline = r.groups.length > 0 && r.columns.length > 0; // records listed inside the grouped table
  const noun = r.rowCount === 1 ? rowNoun.one : rowNoun.many;
  const nothing = !r.columns.length && !grouped && !r.values.length;
  const pivotCols = r.pivot?.columns ?? [];
  const vals = r.values;
  const cols = inline ? r.columns : [];
  const hasRecordCount = vals.some((v) => v.recordCount); // the user added a plain Count: don't show a second one
  const countCol = !r.pivot && !hasRecordCount;
  const oneHeader = !!r.pivot && vals.length === 1; // one value: its name is on the tile, so months need just one header row
  const canExpand = inline || r.groups.some((g) => g.children.length > 0);
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const allKeys = () => {
    const keys: string[] = [];
    const walk = (gs: EngineGroup[], path: string[]) => gs.forEach((g) => { const p = [...path, g.key]; keys.push(p.join(SEP)); walk(g.children, p); });
    walk(r.groups, []);
    return keys;
  };

  const valueCells = (cells: ValueCells | undefined, bold = false) =>
    vals.map((v) => <Val key={v.id} format={v.format} v={cells?.[v.id] ?? null} bold={bold} />);
  const summaryCells = (g: { values: ValueCells; cells?: Record<string, ValueCells>; count: number }, bold = false) => (
    <>
      {cols.length > 0 && <td style={td} colSpan={cols.length} />}
      {countCol && <Val format="number" v={g.count} bold={bold} />}
      {pivotCols.map((c) => <Fragment key={c.key}>{valueCells(g.cells?.[c.key], bold)}</Fragment>)}
      {valueCells(g.values, bold)}
    </>
  );
  const groupRows = (gs: EngineGroup[], path: string[]): React.ReactNode[] => gs.flatMap((g) => {
    const keys = [...path, g.key];
    const id = keys.join(SEP);
    const leaf = !g.children.length;
    const records = leaf && inline ? byLeaf.get(id) ?? [] : [];
    const expandable = !leaf || (inline && g.count > 0);
    const isOpen = open.has(id);
    const out: React.ReactNode[] = [
      <tr key={id} style={{ background: !leaf ? "#fcfcfd" : undefined }}>
        <td style={{ ...td, ...stick(!leaf ? "#fcfcfd" : "#fff"), paddingLeft: 10 + g.level * 18, fontWeight: expandable ? 600 : 400 }}>
          {expandable ? (
            <button type="button" onClick={() => toggle(id)} aria-expanded={isOpen} style={{ border: "none", background: "none", cursor: "pointer", padding: 0, font: "inherit", color: "inherit" }}>
              <span style={{ display: "inline-block", width: 14, color: "#667085" }}>{isOpen ? "▾" : "▸"}</span>{g.label}
            </button>
          ) : g.label}
        </td>
        {summaryCells(g, expandable)}
      </tr>,
    ];
    if (isOpen && !leaf) out.push(...groupRows(g.children, keys));
    if (isOpen && leaf && inline) {
      records.forEach((row, i) => out.push(
        <tr key={`${id}#${i}`}>
          <td style={{ ...td, ...stick() }} />
          {cols.map((c) => <RecordCell key={c.ref} c={c} row={row} />)}
          {r.pivot ? (
            <>
              {pivotCols.map((c) => <Fragment key={c.key}>{row.__p === c.key ? valueCells(row.__v as ValueCells) : vals.map((v) => <td key={v.id} style={td} />)}</Fragment>)}
              {valueCells(row.__v as ValueCells)}
            </>
          ) : row.__v ? (
            <>{countCol && <Val format="number" v={1} />}{valueCells(row.__v as ValueCells)}</>
          ) : <td style={td} colSpan={(countCol ? 1 : 0) + vals.length} />}
        </tr>,
      ));
      if (records.length < g.count) out.push(
        <tr key={`${id}#more`}><td style={{ ...td, ...stick() }} /><td colSpan={cols.length + (countCol ? 1 : 0) + vals.length * (pivotCols.length + 1)} style={{ ...td, ...muted }}>
          {records.length ? `${g.count - records.length} more` : `${g.count} ${g.count === 1 ? rowNoun.one : rowNoun.many}`} not shown in the preview (it lists the first {r.preview.length.toLocaleString("en-US")}). Download to get them all.
        </td></tr>,
      );
    }
    return out;
  });

  const headTop = r.pivot && !oneHeader ? 29 : 0;
  const recordsTable = (
    <div style={scrollBox}>
      <table style={{ borderCollapse: "collapse", width: "max-content" }}>
        <thead><tr>{r.columns.map((c) => { const d = dragHead(c.ref); return <th key={c.ref} {...d} style={{ ...th, ...(isNumeric(c.format) ? num : {}), ...d.style }}>{c.label}</th>; })}</tr></thead>
        <tbody>
          {r.preview.map((row, i) => <tr key={i}>{r.columns.map((c) => <RecordCell key={c.ref} c={c} row={row} />)}</tr>)}
          {!r.preview.length && <tr><td colSpan={r.columns.length} style={{ ...td, ...muted, textAlign: "center", padding: 20 }}>No {rowNoun.many} match these filters.</td></tr>}
        </tbody>
      </table>
      {r.truncated && <div style={{ ...muted, padding: "6px 10px" }}>Showing the first {r.preview.length.toLocaleString("en-US")} of {r.rowCount.toLocaleString("en-US")}. Download to get them all.</div>}
    </div>
  );
  if (part === "records") {
    if (r.columns.length && fill) return <div style={{ display: "flex", flexDirection: "column", flex: "1 1 0", minHeight: 0 }}>{recordsTable}</div>;
    return r.columns.length ? recordsTable : <div style={{ ...card, ...muted, textAlign: "center", padding: 24 }}>Add columns in step 2 to list the matching {rowNoun.many}.</div>;
  }
  const firstHead = r.groupLabels.join(" → ") || r.pivot?.label;
  return (
    <div style={fill
      ? { display: "flex", flexDirection: "column", gap: 12, minWidth: 0, flex: "1 1 0", minHeight: 0 }
      : { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", flex: "none" }}>
        {!hasRecordCount && <Tile label={`Matching ${rowNoun.many}`} text={show("number", r.rowCount).text} />}
        {vals.map((v) => <Tile key={v.id} label={v.label} text={show(v.format, r.totals[v.id]).text} />)}
      </div>

      {chart}
      {nothing && <div style={{ ...card, ...muted, textAlign: "center", padding: 24 }}>Add columns to list {rowNoun.many}, or a grouping and values for a summary.</div>}

      {grouped && (
        <div style={scrollBox}>
          {canExpand && (
            <div style={{ ...muted, padding: "6px 10px", display: "flex", gap: 12, borderBottom: "1px solid #f2f4f7", position: "sticky", left: 0 }}>
              <button type="button" style={linkBtn} onClick={() => setOpen(new Set(allKeys()))}>Expand all</button>
              <button type="button" style={linkBtn} onClick={() => setOpen(new Set())}>Collapse all</button>
              {inline && <span>Open a group to see its {rowNoun.many}.</span>}
            </div>
          )}
          <table style={{ borderCollapse: "collapse", width: "max-content" }}>
            <thead>
              {r.pivot && (
                <tr>
                  <th style={{ ...th, ...stick("#f9fafb"), zIndex: 2 }}>{oneHeader ? firstHead : null}</th>
                  {oneHeader ? cols.map((c) => { const d = dragHead(c.ref); return <th key={c.ref} {...d} style={{ ...th, ...(isNumeric(c.format) ? num : {}), ...d.style }}>{c.label}</th>; }) : cols.length > 0 && <th colSpan={cols.length} style={th} />}
                  {pivotCols.map((c) => <th key={c.key} colSpan={Math.max(vals.length, 1)} style={{ ...th, ...num, borderLeft: "1px solid #e4e7ec" }}>{c.label}</th>)}
                  <th colSpan={Math.max(vals.length, 1)} style={{ ...th, ...num, borderLeft: "1px solid #e4e7ec" }}>Total</th>
                </tr>
              )}
              {!oneHeader && (
                <tr>
                  <th style={{ ...th, ...stick("#f9fafb"), zIndex: 2, top: headTop }}>{firstHead}</th>
                  {cols.map((c) => { const d = dragHead(c.ref); return <th key={c.ref} {...d} style={{ ...th, ...(isNumeric(c.format) ? num : {}), top: headTop, ...d.style }}>{c.label}</th>; })}
                  {countCol && <th style={{ ...th, ...num, top: headTop }}>Count</th>}
                  {[...pivotCols.map((c) => c.key), "__total"].filter((k) => r.pivot || k === "__total").flatMap((k) =>
                    vals.map((v: OutValue) => <th key={`${k}:${v.id}`} style={{ ...th, ...num, top: headTop }}>{v.label}</th>))}
                </tr>
              )}
            </thead>
            <tbody>{r.groups.length ? groupRows(r.groups, []) : null}</tbody>
            <tfoot>
              <tr style={{ background: "#f2f4f7" }}>
                <td style={{ ...td, ...stick("#f2f4f7"), fontWeight: 700 }}>Total</td>
                {summaryCells({ values: r.totals, cells: r.pivot?.totals, count: r.rowCount }, true)}
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {r.columns.length > 0 && !inline && (!grouped || part === "all") && (
        <div style={fill ? { minWidth: 0, display: "flex", flexDirection: "column", flex: !grouped || showRecords ? "1 1 0" : "none", minHeight: 0 } : { minWidth: 0 }}>
          {grouped && (
            <button type="button" style={linkBtn} onClick={() => setShowRecords((x) => !x)}>
              {showRecords ? "Hide" : "Show"} the {show("number", r.rowCount).text} matching {noun}
            </button>
          )}
          {(!grouped || showRecords) && <div style={{ marginTop: grouped ? 8 : 0, ...(fill ? { display: "flex", flexDirection: "column", flex: "1 1 0", minHeight: 0 } : {}) }}>{recordsTable}</div>}
        </div>
      )}
    </div>
  );
}

const linkBtn: React.CSSProperties = { border: "none", background: "none", padding: 0, color: "#1f4fd1", cursor: "pointer", fontSize: 13 };

function Tile({ label, text }: { label: string; text: string }) {
  return (
    <div style={{ ...card, padding: "12px 18px", minWidth: 150, flex: "0 1 auto", borderRadius: 12 }}>
      <div style={{ color: "#475467", fontSize: 13, fontWeight: 500 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700, color: "#101828", fontVariantNumeric: "tabular-nums", marginTop: 2, letterSpacing: "-.01em" }}>{text}</div>
    </div>
  );
}
