import type { ColumnDef } from "@/lib/reports/types";

/** Table styles shared by the report pages. A plain module (no "use client") so server components can use them too. */

/**
 * Scroll box shared by report tables: as tall as the screen allows, so the header row stays pinned (sticky)
 * and the horizontal scrollbar is always visible at the bottom of the screen, not at the end of the table.
 */
export const scrollBox: React.CSSProperties = {
  overflow: "auto", maxHeight: "calc(100vh - 96px)", border: "1px solid #e4e7ec", borderRadius: 10, background: "#fff",
};

export const thBase: React.CSSProperties = {
  padding: "8px 10px", fontSize: 12, fontWeight: 600, color: "#475467", textTransform: "uppercase", letterSpacing: 0.3,
  borderBottom: "1px solid #e4e7ec", background: "#f9fafb", whiteSpace: "nowrap", position: "sticky", top: 0, zIndex: 2,
};

/** Fit mode: fixed layout at 100% width, smaller type, headers may wrap; long text truncates with a tooltip. */
export const fitTable = (fit: boolean): React.CSSProperties =>
  fit ? { width: "100%", borderCollapse: "separate", borderSpacing: 0, fontSize: 12, tableLayout: "fixed" } : { width: "100%", borderCollapse: "separate", borderSpacing: 0, fontSize: 14 };

export const fitTh = (fit: boolean): React.CSSProperties => (fit ? { whiteSpace: "normal", padding: "6px 5px", fontSize: 11, letterSpacing: 0, verticalAlign: "bottom" } : {});
export const fitTd = (fit: boolean): React.CSSProperties => (fit ? { padding: "6px 5px", maxWidth: "none" } : {});

/** Relative widths for Fit mode (text columns get more room than numbers). */
export const fitWidth = (c: ColumnDef) => (c.type === "text" || c.type === "link" ? 2 : c.type === "flag" ? 1 : c.type === "money" ? 1.3 : 1);

/** Sticky footer cells (totals stay visible at the bottom of the scroll box). */
export const stickyFoot: React.CSSProperties = { position: "sticky", bottom: 0, background: "#f2f4f7", zIndex: 1, borderTop: "2px solid #d0d5dd" };
