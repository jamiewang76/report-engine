import { p } from "@/lib/basePath";
import type { IconName } from "./icons";

/**
 * Plain data + helpers for the reports library (no "use client"): the homepage (a server component) builds the
 * library items with these, and ReportLibrary.tsx (client) renders them.
 */

export type Kind = "jobs" | "invoices" | "purchase_orders" | "work_orders" | "summary";
export type LibraryItem = {
  id: string;
  source: "builtin" | "starter" | "custom";
  name: string;
  description: string;
  kind: Kind;
  /** Custom reports only. */
  createdBy?: string; createdAt?: string; lastRunAt?: string | null; mine?: boolean; canEdit?: boolean; visibility?: "org" | "private";
};
/** A saved Report Builder report as the homepage lists it (from the templates API). */
export type HomeTemplate = {
  id: string; name: string; description: string; visibility: "org" | "private"; dataset: string;
  createdBy: string; mine: boolean; canEdit: boolean; createdAt: string; updatedAt: string; lastRunAt: string | null;
};

export const KIND: Record<Kind, { label: string; icon: IconName; fg: string; bg: string }> = {
  jobs: { label: "Jobs", icon: "jobs", fg: "#1f4fd1", bg: "#eef2ff" },
  invoices: { label: "Invoices", icon: "invoices", fg: "#067647", bg: "#ecfdf3" },
  purchase_orders: { label: "Purchase Orders", icon: "purchase_orders", fg: "#b54708", bg: "#fff6ed" },
  work_orders: { label: "Work Orders", icon: "work_orders", fg: "#6941c6", bg: "#f4f3ff" },
  summary: { label: "Summary", icon: "summary", fg: "#475467", bg: "#f2f4f7" },
};
export const kindOf = (dataset: string): Kind => (dataset in KIND ? (dataset as Kind) : "summary");

export const openHref = (r: LibraryItem) => p(r.source === "builtin" ? `/reports/${r.id}` : `/my-reports/${r.id}`);
export const exportHref = (r: LibraryItem, format: "xlsx" | "csv") =>
  p(r.source === "builtin" ? `/api/reports/${r.id}?format=${format}` : `/api/builder/templates/${r.id}/export?format=${format}`);

export type MenuItem = { label: string; href?: string; action?: "rename" | "edit" | "duplicate" | "delete"; danger?: boolean };
/** The ⋯ menu for a report. Built-in reports: open and Excel. Starters: + CSV and Duplicate. Custom: + Rename/Edit/Delete for the creator. */
export function menuItems(r: LibraryItem): MenuItem[] {
  const items: MenuItem[] = [{ label: "Open report", href: openHref(r) }, { label: "Download Excel", href: exportHref(r, "xlsx") }];
  if (r.source === "builtin") return items;
  items.push({ label: "Download CSV", href: exportHref(r, "csv") });
  if (r.source === "custom" && r.canEdit) items.push({ label: "Rename", action: "rename" }, { label: "Edit in builder", href: p(`/builder/${r.id}`) });
  items.push({ label: r.source === "starter" ? "Duplicate to change it" : "Duplicate", action: "duplicate" });
  if (r.source === "custom" && r.canEdit) items.push({ label: "Delete", action: "delete", danger: true });
  return items;
}

export const fromTemplate = (t: HomeTemplate, source: "starter" | "custom" = "custom"): LibraryItem => ({
  id: t.id, source, name: t.name, description: t.description, kind: kindOf(t.dataset),
  createdBy: t.createdBy, createdAt: t.createdAt, lastRunAt: t.lastRunAt, mine: t.mine, canEdit: t.canEdit, visibility: t.visibility,
});
