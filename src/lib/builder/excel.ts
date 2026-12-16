import ExcelJS from "exceljs";
import { EXCEL_FORMAT, excelDate, formatDate, formatDateTime } from "@/lib/reports/format";
import { workbookFileName } from "@/lib/reports/excel";
import type { ColumnType } from "@/lib/reports/types";
import type { Field } from "./catalog";
import { describeDefinition, describeFilters, recordUrl } from "./describe";
import type { EngineGroup, EngineResult, OutColumn, OutValue, ValueCells } from "./engine";
import type { TemplateDefinition } from "./template";

/**
 * Excel export of a Report Builder result, per docs/report-standard.md §6:
 *   Report sheet: header block (title, description, Company, Reporter, Report date, Filters · Data as of), Summary,
 *     then the grouped / split-into-columns table (parent labels repeated, no merges): with record columns, each group
 *     lists its records then a subtotal row (as on the web page); without, one row per group. SUBTOTAL(9, …) subtotals
 *     and grand total for summable values; a list report puts its records here instead.
 *   Detail sheet (grouped reports with columns): every matching record, CRM hyperlinks on record numbers.
 *   Notes sheet: the report's definition in words, calculated fields, limits.
 * Every number, money, percent and date is a typed value; header rows bold, frozen, autofiltered; no merged cells.
 */

type Ok = Extract<EngineResult, { status: "ok" }>;
export type BuilderHeader = { title: string; description: string; company: string; reporter: string; reportDate: string; dataAsOf: string | null; timeZone: string };

const BOLD = { bold: true };
const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEEF4FF" } };
const SUBTOTAL_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F4F7" } };
const TOTAL_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE4E7EC" } };

const fmtOf = (format: string) => EXCEL_FORMAT[(format === "percent" || format === "money" || format === "date" ? format : "number") as ColumnType];
const isNum = (format: string) => format === "money" || format === "number" || format === "percent";

function typed(format: string, v: unknown): ExcelJS.CellValue {
  if (v == null || v === "") return null;
  if (Array.isArray(v)) return v.join(", ");
  if (format === "date") return excelDate(v);
  if (isNum(format)) return Number.isFinite(Number(v)) ? Number(v) : null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

/** A value column in the grouped table: which result value, and whether a sum of its rows is its total. */
type VCol = { header: string; format: string; get: (cells: ValueCells | undefined, count: number) => unknown; summable: boolean };

function valueCols(r: Ok): VCol[] {
  const summable = (v: OutValue) => !v.summary && (v.agg === "sum" || v.agg === "count") && (v.format === "money" || v.format === "number");
  const base: VCol[] = r.values.map((v) => ({ header: v.label, format: v.format, get: (c) => c?.[v.id] ?? null, summable: summable(v) }));
  const withCount = !r.pivot && !r.values.some((v) => v.recordCount) ? [{ header: "Count", format: "number", get: (_: ValueCells | undefined, n: number) => n, summable: true }, ...base] : base;
  if (!r.pivot) return withCount;
  const out: VCol[] = [];
  for (const pc of [...r.pivot.columns, { key: "__total", label: "Total" }]) {
    for (const v of r.values) {
      out.push({
        header: r.values.length === 1 ? pc.label : `${pc.label} · ${v.label}`, format: v.format, summable: summable(v),
        get: pc.key === "__total" ? (c) => c?.[v.id] ?? null : () => null, // pivot cells are read per group below
      });
    }
  }
  return out;
}

function headerRow(ws: ExcelJS.Worksheet, rowNo: number, headers: string[]) {
  const row = ws.getRow(rowNo);
  headers.forEach((h, i) => (row.getCell(i + 1).value = h));
  row.font = BOLD;
  row.eachCell((c) => (c.fill = HEADER_FILL));
}

function headerBlock(ws: ExcelJS.Worksheet, h: BuilderHeader, filters: string[]): number {
  ws.getCell("A1").value = h.title;
  ws.getCell("A1").font = { bold: true, size: 16 };
  ws.getCell("A2").value = h.description || null;
  ws.getCell("A3").value = `Company: ${h.company}`;
  ws.getCell("A4").value = `Reporter: ${h.reporter}`;
  ws.getCell("A5").value = `Report date: ${formatDate(h.reportDate)}`;
  ws.getCell("A6").value = `Filters: ${filters.join("; ")} · Data as of ${h.dataAsOf ? formatDateTime(h.dataAsOf, h.timeZone) : "not yet synced"}`;
  for (const a of ["A3", "A4", "A5", "A6"]) ws.getCell(a).font = { color: { argb: "FF444444" } };
  return 8;
}

function summaryBlock(ws: ExcelJS.Worksheet, r: Ok, noun: string, start: number): number {
  ws.getCell(start, 1).value = "Summary";
  ws.getCell(start, 1).font = { ...BOLD, size: 12 };
  let row = start + 1;
  const line = (label: string, v: unknown, format: string) => {
    ws.getCell(row, 1).value = label;
    const c = ws.getCell(row, 2);
    c.value = typed(format, v);
    const f = fmtOf(format);
    if (f) c.numFmt = f;
    c.font = BOLD;
    row += 1;
  };
  if (!r.values.some((v) => v.recordCount)) line(`Matching ${noun}`, r.rowCount, "number");
  for (const v of r.values) line(v.label, r.totals[v.id], v.format);
  return row + 1;
}

/** Record cells (the report's columns) from column `from`, with CRM hyperlinks on record numbers. */
function recordCells(xr: ExcelJS.Row, cols: OutColumn[], rec: Record<string, unknown>, from: number) {
  cols.forEach((c, i) => {
    const v = typed(c.format, rec[c.ref]);
    const url = c.link ? recordUrl((rec[`${c.ref}__link`] as string | undefined) ?? c.link, rec[`${c.ref}__id`], c.ref.startsWith("job.") ? null : rec.__job) : null;
    const cell = xr.getCell(from + i);
    if (url && v != null) { cell.value = { text: String(v), hyperlink: url }; cell.font = { color: { argb: "FF1F4FD1" }, underline: true }; }
    else cell.value = v;
  });
}

function formatColumns(ws: ExcelJS.Worksheet, cols: OutColumn[], from: number) {
  cols.forEach((c, i) => {
    const col = ws.getColumn(from + i);
    col.width = Math.max(col.width ?? 0, Math.max(12, Math.min(40, c.label.length + 4)));
    const f = fmtOf(c.format);
    if (f && (isNum(c.format) || c.format === "date")) col.numFmt = f;
  });
}

/**
 * Grouped (and split-into-columns) table. With record columns, each lowest group lists its records (the report's
 * columns, plus each record's own values) followed by a "{group} subtotal" row, like the web page; without columns,
 * one row per group. Parent labels repeat on every row (no merges), so Excel filters and sorts work.
 */
function groupedBlock(ws: ExcelJS.Worksheet, r: Ok, start: number) {
  const levels = r.groupLabels.length || 1;
  const rc = r.groups.length ? r.columns : []; // records listed under their group
  const vcols = valueCols(r);
  const pivotKeys = r.pivot ? [...r.pivot.columns.map((c) => c.key), "__total"] : [];
  const cellsOf = (g: { values: ValueCells; cells?: Record<string, ValueCells>; count: number }): unknown[] => {
    if (!r.pivot) return vcols.map((c) => c.get(g.values, g.count));
    return pivotKeys.flatMap((k) => r.values.map((v) => (k === "__total" ? g.values[v.id] : g.cells?.[k]?.[v.id]) ?? null));
  };
  const recordValues = (rec: Record<string, unknown>): unknown[] => {
    const own = (rec.__v ?? {}) as ValueCells;
    if (!r.pivot) return vcols.map((c) => c.get(own, 1));
    return pivotKeys.flatMap((k) => r.values.map((v) => (k === "__total" || rec.__p === k ? own[v.id] ?? null : null)));
  };
  const labels = r.groupLabels.length ? r.groupLabels : [r.pivot?.label ?? ""];
  headerRow(ws, start, [...labels, ...rc.map((c) => c.label), ...vcols.map((c) => c.header)]);
  ws.views = [{ state: "frozen", ySplit: start, xSplit: levels }];
  const first = levels + rc.length + 1;
  formatColumns(ws, rc, levels + 1);
  vcols.forEach((c, i) => {
    const col = ws.getColumn(first + i);
    col.width = Math.max(12, Math.min(28, c.header.length + 2));
    const f = fmtOf(c.format);
    if (f && isNum(c.format)) col.numFmt = f;
  });
  for (let i = 1; i <= levels; i++) ws.getColumn(i).width = Math.max(ws.getColumn(i).width ?? 0, 24);
  const width = levels + rc.length + vcols.length;

  const byLeaf = new Map<string, Record<string, unknown>[]>();
  if (rc.length) for (const rec of r.rows) { const k = (rec.__g as string[] | undefined)?.join("\u0001") ?? ""; (byLeaf.get(k) ?? byLeaf.set(k, []).get(k)!).push(rec); }

  let row = start + 1;
  const dataStart = row;
  const write = (path: string[], values: unknown[], kind: "data" | "subtotal" | "total", range?: [number, number], rec?: Record<string, unknown>) => {
    const xr = ws.getRow(row);
    path.forEach((p, i) => (xr.getCell(i + 1).value = p));
    if (rec) recordCells(xr, rc, rec, levels + 1);
    values.forEach((v, i) => {
      const c = vcols[i];
      const cell = xr.getCell(first + i);
      if (kind !== "data" && range && c.summable) {
        const L = ws.getColumn(first + i).letter;
        cell.value = { formula: `SUBTOTAL(9,${L}${range[0]}:${L}${range[1]})`, result: Number(v ?? 0) };
      } else cell.value = typed(c.format, v);
    });
    if (kind !== "data") {
      xr.font = BOLD;
      for (let i = 1; i <= width; i++) xr.getCell(i).fill = kind === "total" ? TOTAL_FILL : SUBTOTAL_FILL;
    }
    row += 1;
  };
  const walk = (gs: EngineGroup[], path: string[], keys: string[]) => {
    for (const g of gs) {
      const k = [...keys, g.key];
      if (!g.children.length && !rc.length) { write([...path, g.label], cellsOf(g), "data"); continue; }
      const from = row;
      if (g.children.length) walk(g.children, [...path, g.label], k);
      else for (const rec of byLeaf.get(k.join("\u0001")) ?? []) write([...path, g.label], recordValues(rec), "data", undefined, rec);
      write([...path, `${g.label} subtotal`], cellsOf(g), "subtotal", row > from ? [from, row - 1] : undefined);
    }
  };
  if (r.groups.length) walk(r.groups, [], []);
  const dataEnd = row - 1;
  write(["Total"], cellsOf({ values: r.totals, cells: r.pivot?.totals, count: r.rowCount }), "total", dataEnd >= dataStart ? [dataStart, dataEnd] : undefined);
  ws.autoFilter = { from: { row: start, column: 1 }, to: { row: start, column: width } };
}

/** Record list (the Report sheet of a list report, or the Detail sheet). */
function recordsBlock(ws: ExcelJS.Worksheet, r: Ok, start: number, withTotal: boolean) {
  const cols: OutColumn[] = r.columns;
  headerRow(ws, start, cols.map((c) => c.label));
  ws.views = [{ state: "frozen", ySplit: start }];
  formatColumns(ws, cols, 1);
  let row = start + 1;
  for (const rec of r.rows) { recordCells(ws.getRow(row), cols, rec, 1); row += 1; }
  if (withTotal && cols.some((c) => c.format === "money")) {
    const xr = ws.getRow(row);
    xr.getCell(1).value = "Total";
    cols.forEach((c, i) => {
      if (c.format !== "money" || i === 0) return;
      const L = ws.getColumn(i + 1).letter;
      const sum = r.rows.reduce((s, x) => s + (Number(x[c.ref]) || 0), 0);
      xr.getCell(i + 1).value = { formula: `SUBTOTAL(9,${L}${start + 1}:${L}${Math.max(start + 1, row - 1)})`, result: Math.round(sum * 100) / 100 };
    });
    xr.font = BOLD;
    for (let i = 1; i <= cols.length; i++) xr.getCell(i).fill = TOTAL_FILL;
  }
  ws.autoFilter = { from: { row: start, column: 1 }, to: { row: start, column: Math.max(1, cols.length) } };
}

function notesSheet(wb: ExcelJS.Workbook, h: BuilderHeader, def: TemplateDefinition, fields: Map<string, Field>, r: Ok) {
  const ws = wb.addWorksheet("Notes");
  ws.getColumn(1).width = 30;
  ws.getColumn(2).width = 100;
  ws.getColumn(2).alignment = { wrapText: true, vertical: "top" };
  let row = 1;
  const line = (a: string, b = "", bold = false) => {
    ws.getCell(row, 1).value = a;
    ws.getCell(row, 2).value = b;
    if (bold) ws.getRow(row).font = BOLD;
    row += 1;
  };
  line(h.title, "", true);
  if (h.description) line("Description", h.description);
  line("Generated", `${formatDate(h.reportDate)} by ${h.reporter}`);
  line("Data as of", h.dataAsOf ? formatDateTime(h.dataAsOf, h.timeZone) : "not yet synced");
  line("Built with", `Report Builder (definition version ${def.schemaVersion})`);
  row += 1;
  line("How this report is built", "", true);
  for (const [a, b] of describeDefinition(def, fields)) line(a, b);
  row += 1;
  line("Notes", "", true);
  line("", "Totals use SUBTOTAL, so they still add up when you filter rows in Excel. Averages, minimums, maximums, distinct counts and calculated totals are shown as computed for the whole group.");
  line("", "Blank values are grouped as “(blank)”. Data comes from your MeasureSquare CRM as of the last sync.");
  if (def.chart) line("", "Excel export doesn't include the chart; the table on the Report sheet has the same numbers.");
}

export async function builderWorkbook(opts: {
  header: BuilderHeader; result: Ok; def: TemplateDefinition; fields: Map<string, Field>; rowNoun: string;
}): Promise<Buffer> {
  const { header: h, result: r, def, fields } = opts;
  const wb = new ExcelJS.Workbook();
  wb.creator = "MeasureSquare Report Engine";
  wb.created = new Date(`${h.reportDate}T12:00:00Z`);
  const ws = wb.addWorksheet("Report");
  ws.getColumn(1).width = 30;
  let next = headerBlock(ws, h, describeFilters(r.appliedFilters, fields));
  const grouped = r.groups.length > 0 || !!r.pivot;
  if (grouped || r.values.length) next = summaryBlock(ws, r, opts.rowNoun, next);
  if (grouped) groupedBlock(ws, r, next);
  else if (r.columns.length) recordsBlock(ws, r, next, true);
  if (grouped && r.columns.length) recordsBlock(wb.addWorksheet("Detail"), r, 1, true);
  notesSheet(wb, h, def, fields, r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** File name: the report's title instead of an id (builder reports are named by the customer). */
export function builderFileName(title: string, company: string, date: string, ext: "xlsx" | "csv") {
  const slug = title.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "report";
  return workbookFileName(slug, company, date).replace(/\.xlsx$/, `.${ext}`);
}
