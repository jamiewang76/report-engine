"use client";
import { useEffect, useRef, useState } from "react";
import { p } from "@/lib/basePath";
import { Icon, type IconName } from "./icons";

/**
 * The customer's reports library (homepage): Ready-made reports (built-in reports assigned to the company + the starter
 * reports every company gets) and Custom reports (Report Builder reports the user made or colleagues shared), as cards
 * or a list, with search, a type filter and a "who made it" filter. Each report has Open report → and a ⋯ menu with
 * the rest (downloads, rename, edit, duplicate, delete); what's in the menu is `menuItems()`.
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
const exportHref = (r: LibraryItem, format: "xlsx" | "csv") =>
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

async function call(path: string, method: string, body?: unknown) {
  const res = await fetch(p(path), { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.errors?.join("; ") || json.error || "Something went wrong. Please try again.");
  return json;
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
export const fromTemplate = (t: HomeTemplate, source: "starter" | "custom" = "custom"): LibraryItem => ({
  id: t.id, source, name: t.name, description: t.description, kind: kindOf(t.dataset),
  createdBy: t.createdBy, createdAt: t.createdAt, lastRunAt: t.lastRunAt, mine: t.mine, canEdit: t.canEdit, visibility: t.visibility,
});

// ---------- styles ----------

const ink = "#101828", sub = "#475467", faint = "#667085", line = "#eaecf0", blue = "#1f4fd1";
const cardBox: React.CSSProperties = { background: "#fff", border: `1px solid ${line}`, borderRadius: 14, boxShadow: "0 1px 2px rgba(16,24,40,.04)" };
const control: React.CSSProperties = { height: 40, borderRadius: 10, border: "1px solid #d0d5dd", background: "#fff", fontSize: 14, color: ink, padding: "0 12px" };
const linkBtn: React.CSSProperties = { border: "none", background: "none", padding: 0, color: blue, cursor: "pointer", fontSize: 14, fontWeight: 600, textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 6 };
const smallBtn: React.CSSProperties = { padding: "5px 10px", borderRadius: 8, border: "1px solid #d0d5dd", background: "#fff", color: ink, fontSize: 13, cursor: "pointer" };

export default function ReportLibrary({ readyMade, custom: initialCustom, builder }: { readyMade: LibraryItem[]; custom: LibraryItem[]; builder: boolean }) {
  const [custom, setCustom] = useState(initialCustom);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | Kind>("all");
  const [who, setWho] = useState<"all" | "mine" | "shared">("all");
  const [view, setView] = useState<"grid" | "list">(readyMade.length + initialCustom.length > 15 ? "list" : "grid");
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    const saved = window.localStorage.getItem("reports.view");
    if (saved === "grid" || saved === "list") setView(saved);
  }, []);
  const chooseView = (v: "grid" | "list") => { setView(v); window.localStorage.setItem("reports.view", v); };

  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const run = async (id: string, f: () => Promise<void>) => {
    setBusy(id); setError(null);
    try { await f(); } catch (e) { setError({ id, text: (e as Error).message }); } finally { setBusy(null); }
  };
  const act = (r: LibraryItem, a: MenuItem["action"]) => {
    if (a === "rename") setRenaming({ id: r.id, name: r.name });
    if (a === "delete") setConfirmDelete(r.id);
    if (a === "duplicate") void run(r.id, async () => {
      const res = await call(`/api/builder/templates/${r.id}/duplicate`, "POST", {});
      if (r.source === "starter") { window.location.href = p(`/builder/${res.template.id}`); return; } // copy a standard report to change it
      setCustom((l) => [fromTemplate({ ...res.template, dataset: res.template.definition?.dataset ?? r.kind }), ...l]);
    });
  };
  const rename = (id: string, name: string) => run(id, async () => {
    const res = await call(`/api/builder/templates/${id}`, "PUT", { name: name.trim() });
    setCustom((l) => l.map((t) => (t.id === id ? { ...t, name: res.template.name } : t)));
    setRenaming(null);
  });
  const remove = (id: string) => run(id, async () => {
    await call(`/api/builder/templates/${id}`, "DELETE");
    setCustom((l) => l.filter((t) => t.id !== id));
    setConfirmDelete(null);
  });

  const needle = q.trim().toLowerCase();
  const match = (r: LibraryItem) =>
    (kind === "all" || r.kind === kind) &&
    (!needle || `${r.name} ${r.description} ${r.createdBy ?? ""} ${KIND[r.kind].label}`.toLowerCase().includes(needle));
  const ready = who === "all" ? readyMade.filter(match) : [];
  const mine = custom.filter((r) => match(r) && (who === "all" || (who === "mine") === !!r.mine));
  const filtering = !!needle || kind !== "all" || who !== "all";
  const kinds = [...new Set([...readyMade, ...custom].map((r) => r.kind))];

  const ctx: CardCtx = { busy, error, renaming, setRenaming, rename, confirmDelete, setConfirmDelete, remove, act, mounted };

  return (
    <div style={{ display: "grid", gap: 28 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ position: "relative", flex: "1 1 280px", maxWidth: 520 }}>
          <span style={{ position: "absolute", left: 12, top: 11, color: faint }}><Icon name="search" /></span>
          <input aria-label="Search reports" placeholder="Search reports…" value={q} onChange={(e) => setQ(e.target.value)}
            style={{ ...control, width: "100%", boxSizing: "border-box", paddingLeft: 38, background: "#f9fafb" }} />
        </label>
        <select aria-label="Report type" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} style={control}>
          <option value="all">All types</option>
          {(Object.keys(KIND) as Kind[]).filter((k) => kinds.includes(k)).map((k) => <option key={k} value={k}>{KIND[k].label}</option>)}
        </select>
        {builder && (
          <select aria-label="Created by" value={who} onChange={(e) => setWho(e.target.value as typeof who)} style={control}>
            <option value="all">All reports</option>
            <option value="mine">Created by me</option>
            <option value="shared">Shared with me</option>
          </select>
        )}
        <div role="group" aria-label="View" style={{ display: "flex", border: "1px solid #d0d5dd", borderRadius: 10, overflow: "hidden", marginLeft: "auto" }}>
          {(["grid", "list"] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} title={v === "grid" ? "Cards" : "List"} onClick={() => chooseView(v)}
              style={{ height: 38, width: 40, border: "none", background: view === v ? "#eef2ff" : "#fff", color: view === v ? blue : faint, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Icon name={v} title={v === "grid" ? "Cards" : "List"} />
            </button>
          ))}
        </div>
      </div>

      {(who === "all") && (
        <Section icon="layers" title="Ready-made reports" badge="Default library" badgeColor={["#eef2ff", blue]}
          subtitle="Standard reports for every company. Open one to run it on your latest data, or duplicate it to make it your own.">
          {ready.length ? <Items items={ready} view={view} ctx={ctx} /> : filtering ? <None /> : null}
        </Section>
      )}

      {builder && (
        <Section icon="user" title="Custom reports" badge="Your workspace" badgeColor={["#ecfdf3", "#067647"]}
          subtitle="Reports you built, and ones your colleagues shared. They always run on your latest data.">
          {mine.length ? <Items items={mine} view={view} ctx={ctx} /> : filtering && custom.length ? <None /> : (
            <div style={{ ...cardBox, borderStyle: "dashed", padding: 28, textAlign: "center", color: sub, display: "grid", gap: 12, justifyItems: "center" }}>
              <div>You haven&apos;t built any reports yet. Pick what to report on, group and total it, and save it here.</div>
              <a href={p("/builder")} style={{ ...linkBtn }}><Icon name="plus" /> Build a report</a>
            </div>
          )}
        </Section>
      )}
    </div>
  );
}

function None() {
  return <div style={{ color: faint, fontSize: 14 }}>No reports match your search or filters.</div>;
}

function Section({ icon, title, badge, badgeColor, subtitle, children }: { icon: IconName; title: string; badge: string; badgeColor: [string, string]; subtitle: string; children: React.ReactNode }) {
  return (
    <section style={{ display: "grid", gap: 14 }}>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ color: blue }}><Icon name={icon} size={22} /></span>
          <h2 style={{ fontSize: 20, margin: 0, color: ink }}>{title}</h2>
          <span style={{ fontSize: 12, fontWeight: 600, background: badgeColor[0], color: badgeColor[1], borderRadius: 999, padding: "3px 10px" }}>{badge}</span>
        </div>
        <div style={{ color: sub, fontSize: 14, marginTop: 4 }}>{subtitle}</div>
      </div>
      {children}
    </section>
  );
}

type CardCtx = {
  busy: string | null; error: { id: string; text: string } | null;
  renaming: { id: string; name: string } | null; setRenaming: (r: { id: string; name: string } | null) => void; rename: (id: string, name: string) => void;
  confirmDelete: string | null; setConfirmDelete: (id: string | null) => void; remove: (id: string) => void;
  act: (r: LibraryItem, a: MenuItem["action"]) => void; mounted: boolean;
};

function Items({ items, view, ctx }: { items: LibraryItem[]; view: "grid" | "list"; ctx: CardCtx }) {
  if (view === "grid") {
    return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 16 }}>{items.map((r) => <Card key={r.id} r={r} ctx={ctx} />)}</div>;
  }
  return (
    <div style={{ ...cardBox, overflow: "hidden" }}>
      {items.map((r, i) => <ListRow key={r.id} r={r} ctx={ctx} first={i === 0} />)}
    </div>
  );
}

function KindIcon({ kind, size = 52 }: { kind: Kind; size?: number }) {
  const k = KIND[kind];
  return (
    <span style={{ width: size, height: size, borderRadius: size * 0.27, background: k.bg, color: k.fg, display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
      <Icon name={k.icon} size={Math.round(size * 0.48)} title={k.label} />
    </span>
  );
}

const when = (iso: string | undefined | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");

function Byline({ r, mounted }: { r: LibraryItem; mounted: boolean }) {
  if (r.source !== "custom") {
    return <span style={{ display: "inline-flex", alignItems: "center", gap: 8, color: faint, fontSize: 13 }}><Icon name="shield" size={16} /> Created by MeasureSquare</span>;
  }
  const who = r.mine ? "you" : r.createdBy ?? "a colleague";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, color: faint, fontSize: 13, minWidth: 0 }}>
      <span aria-hidden style={{ width: 24, height: 24, borderRadius: 999, background: "#f2f4f7", color: sub, fontSize: 11, fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
        {r.mine ? "You" : initials(r.createdBy ?? "?")}
      </span>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Created by {who}{mounted && r.createdAt ? ` · ${when(r.createdAt)}` : ""}</span>
    </span>
  );
}

function Title({ r, ctx, size }: { r: LibraryItem; ctx: CardCtx; size: number }) {
  if (ctx.renaming?.id === r.id) {
    const name = ctx.renaming.name;
    return (
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) ctx.rename(r.id, name); }} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <input aria-label="Report name" autoFocus maxLength={120} value={name} onChange={(e) => ctx.setRenaming({ id: r.id, name: e.target.value })}
          onKeyDown={(e) => { if (e.key === "Escape") ctx.setRenaming(null); }}
          style={{ padding: "6px 8px", borderRadius: 8, border: "1px solid #d0d5dd", fontSize: 15, flex: 1, minWidth: 140 }} />
        <button type="submit" style={{ ...smallBtn, background: blue, borderColor: blue, color: "#fff" }} disabled={!name.trim() || ctx.busy === r.id}>Save</button>
        <button type="button" style={smallBtn} onClick={() => ctx.setRenaming(null)}>Cancel</button>
      </form>
    );
  }
  return (
    <a href={openHref(r)} style={{ fontWeight: 700, fontSize: size, color: ink, textDecoration: "none", lineHeight: 1.3 }}>
      {r.name}
      {r.visibility === "private" && <span title="Only you can see this report" style={{ marginLeft: 8, color: faint, verticalAlign: "-2px", display: "inline-flex" }}><Icon name="lock" size={14} title="Only you" /></span>}
    </a>
  );
}

function Notices({ r, ctx }: { r: LibraryItem; ctx: CardCtx }) {
  return (
    <>
      {ctx.error?.id === r.id && <div role="alert" style={{ color: "#b42318", fontSize: 13 }}>{ctx.error.text}</div>}
      {ctx.confirmDelete === r.id && (
        <div style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", background: "#fef3f2", borderRadius: 8, padding: "8px 10px" }}>
          <span style={{ flex: 1 }}>Delete “{r.name}”{r.visibility === "org" ? " for everyone in your company" : ""}?</span>
          <button type="button" style={{ ...smallBtn, borderColor: "#fda29b", color: "#b42318" }} onClick={() => ctx.remove(r.id)}>Yes, delete</button>
          <button type="button" style={smallBtn} onClick={() => ctx.setConfirmDelete(null)}>Cancel</button>
        </div>
      )}
    </>
  );
}

function Card({ r, ctx }: { r: LibraryItem; ctx: CardCtx }) {
  return (
    <article style={{ ...cardBox, padding: 20, display: "grid", gridTemplateRows: "1fr auto", gap: 16, opacity: ctx.busy === r.id ? 0.6 : 1 }}>
      <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
        <KindIcon kind={r.kind} />
        <div style={{ flex: 1, minWidth: 0, display: "grid", gap: 4 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: KIND[r.kind].fg, textTransform: "uppercase", letterSpacing: ".04em" }}>{KIND[r.kind].label}</div>
          <Title r={r} ctx={ctx} size={17} />
          {r.description && (
            <div style={{ color: sub, fontSize: 14, lineHeight: 1.45, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{r.description}</div>
          )}
        </div>
        <Menu r={r} ctx={ctx} />
      </div>
      <div style={{ display: "grid", gap: 10 }}>
        <Notices r={r} ctx={ctx} />
        <div style={{ borderTop: `1px solid ${line}`, paddingTop: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <Byline r={r} mounted={ctx.mounted} />
          <a href={openHref(r)} style={{ ...linkBtn, whiteSpace: "nowrap" }}>Open report <Icon name="arrow" size={16} /></a>
        </div>
      </div>
    </article>
  );
}

function ListRow({ r, ctx, first }: { r: LibraryItem; ctx: CardCtx; first: boolean }) {
  return (
    <div style={{ padding: "12px 16px", borderTop: first ? "none" : `1px solid ${line}`, display: "grid", gap: 8, opacity: ctx.busy === r.id ? 0.6 : 1 }}>
      <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
        <KindIcon kind={r.kind} size={36} />
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <Title r={r} ctx={ctx} size={15} />
          {r.description && <div style={{ color: sub, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.description}</div>}
        </div>
        <div style={{ width: 130, fontSize: 13, color: KIND[r.kind].fg, fontWeight: 600 }}>{KIND[r.kind].label}</div>
        <div style={{ width: 240, minWidth: 0 }}><Byline r={r} mounted={ctx.mounted} /></div>
        <a href={openHref(r)} style={{ ...linkBtn, whiteSpace: "nowrap" }}>Open report <Icon name="arrow" size={16} /></a>
        <Menu r={r} ctx={ctx} />
      </div>
      <Notices r={r} ctx={ctx} />
    </div>
  );
}

function Menu({ r, ctx }: { r: LibraryItem; ctx: CardCtx }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const item: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", padding: "8px 14px", fontSize: 14, border: "none", background: "none", cursor: "pointer", color: ink, textDecoration: "none" };
  return (
    <div ref={box} style={{ position: "relative", flex: "none" }}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`More actions for ${r.name}`} onClick={() => setOpen((o) => !o)}
        style={{ border: "none", background: open ? "#f2f4f7" : "none", borderRadius: 8, width: 32, height: 32, cursor: "pointer", color: faint, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Icon name="dots" size={20} />
      </button>
      {open && (
        <div role="menu" style={{ position: "absolute", right: 0, top: 36, zIndex: 20, minWidth: 200, ...cardBox, borderRadius: 10, padding: "6px 0", boxShadow: "0 12px 24px rgba(16,24,40,.12)" }}>
          {menuItems(r).map((m) => m.href ? (
            <a key={m.label} role="menuitem" href={m.href} style={item} onClick={() => setOpen(false)}>{m.label}</a>
          ) : (
            <button key={m.label} role="menuitem" type="button" style={{ ...item, color: m.danger ? "#b42318" : ink, borderTop: m.danger ? `1px solid ${line}` : "none" }}
              onClick={() => { setOpen(false); ctx.act(r, m.action); }}>{m.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
