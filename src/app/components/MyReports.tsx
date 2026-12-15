"use client";
import { useState } from "react";
import { p } from "@/lib/basePath";

/** A saved Report Builder report as the homepage lists it. */
export type HomeTemplate = {
  id: string; name: string; description: string; visibility: "org" | "private";
  createdBy: string; mine: boolean; canEdit: boolean; updatedAt: string; lastRunAt: string | null;
};

const card: React.CSSProperties = { background: "#fff", border: "1px solid #e5e5e5", borderRadius: 10, padding: "12px 16px" };
const small: React.CSSProperties = { padding: "5px 10px", borderRadius: 8, border: "1px solid #d0d5dd", background: "#fff", color: "#1a1a1a", textDecoration: "none", fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" };
const primary: React.CSSProperties = { ...small, border: "1px solid #1f4fd1", background: "#1f4fd1", color: "#fff" };
const link: React.CSSProperties = { border: "none", background: "none", padding: 0, color: "#1f4fd1", cursor: "pointer", fontSize: 13 };

async function call(path: string, method: string, body?: unknown) {
  const res = await fetch(p(path), { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.errors?.join("; ") || json.error || "Something went wrong. Please try again.");
  return json;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : null);

/** "My reports" on the homepage: the user's own and colleagues' shared Report Builder reports. */
export default function MyReports({ initial }: { initial: HomeTemplate[] }) {
  const [list, setList] = useState(initial);
  const [q, setQ] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);

  const run = async (id: string, f: () => Promise<void>) => {
    setBusy(id); setError(null);
    try { await f(); } catch (e) { setError({ id, text: (e as Error).message }); } finally { setBusy(null); }
  };
  const rename = (id: string, name: string) => run(id, async () => {
    const r = await call(`/api/builder/templates/${id}`, "PUT", { name: name.trim() });
    setList((l) => l.map((t) => (t.id === id ? { ...t, name: r.template.name, updatedAt: r.template.updatedAt } : t)));
    setRenaming(null);
  });
  const duplicate = (id: string) => run(id, async () => {
    const r = await call(`/api/builder/templates/${id}/duplicate`, "POST", {});
    setList((l) => [r.template as HomeTemplate, ...l]);
  });
  const remove = (id: string) => run(id, async () => {
    await call(`/api/builder/templates/${id}`, "DELETE");
    setList((l) => l.filter((t) => t.id !== id));
    setConfirmDelete(null);
  });

  const needle = q.trim().toLowerCase();
  const shown = needle ? list.filter((t) => `${t.name} ${t.description} ${t.createdBy}`.toLowerCase().includes(needle)) : list;

  return (
    <div style={{ display: "grid", gap: 10 }}>
      {list.length > 3 && (
        <input aria-label="Search my reports" placeholder="Search reports…" value={q} onChange={(e) => setQ(e.target.value)}
          style={{ padding: "7px 10px", borderRadius: 8, border: "1px solid #d0d5dd", fontSize: 14, maxWidth: 320 }} />
      )}
      {!list.length && (
        <div style={{ ...card, color: "#666", textAlign: "center", padding: 24 }}>
          You haven&apos;t built any reports yet. Click <b>Build a report</b> to make one; it will appear here.
        </div>
      )}
      {list.length > 0 && !shown.length && <div style={{ color: "#666", fontSize: 14 }}>No reports match “{q}”.</div>}
      {shown.map((t) => (
        <div key={t.id} style={{ ...card, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", opacity: busy === t.id ? 0.6 : 1 }}>
          <div style={{ minWidth: 220, flex: 1 }}>
            {renaming?.id === t.id ? (
              <form onSubmit={(e) => { e.preventDefault(); if (renaming.name.trim()) rename(t.id, renaming.name); }} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input aria-label="Report name" autoFocus maxLength={120} value={renaming.name} onChange={(e) => setRenaming({ id: t.id, name: e.target.value })}
                  style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #d0d5dd", fontSize: 14, flex: 1, minWidth: 160 }} />
                <button type="submit" style={primary} disabled={!renaming.name.trim() || busy === t.id}>Save</button>
                <button type="button" style={small} onClick={() => setRenaming(null)}>Cancel</button>
              </form>
            ) : (
              <a href={p(`/my-reports/${t.id}`)} style={{ fontWeight: 600, color: "#1a1a1a", textDecoration: "none", fontSize: 15 }}>{t.name}</a>
            )}
            {t.description && <div style={{ color: "#666", fontSize: 13, marginTop: 2 }}>{t.description}</div>}
            <div style={{ color: "#98a2b3", fontSize: 12, marginTop: 4 }}>
              {t.mine ? (t.visibility === "private" ? "Only you" : "Shared with your company") : `Shared by ${t.createdBy}`}
              {t.lastRunAt ? ` · last run ${when(t.lastRunAt)}` : ""}
            </div>
            {error?.id === t.id && <div style={{ color: "#b42318", fontSize: 13, marginTop: 4 }}>{error.text}</div>}
            {confirmDelete === t.id && (
              <div style={{ marginTop: 6, fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                Delete “{t.name}”{t.visibility === "org" ? " for everyone in your company" : ""}?
                <button type="button" style={{ ...small, borderColor: "#fda29b", color: "#b42318" }} onClick={() => remove(t.id)}>Yes, delete</button>
                <button type="button" style={small} onClick={() => setConfirmDelete(null)}>Cancel</button>
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            {t.canEdit && renaming?.id !== t.id && <button type="button" style={link} onClick={() => setRenaming({ id: t.id, name: t.name })}>Rename</button>}
            {t.canEdit && <a href={p(`/builder/${t.id}`)} style={{ ...link, textDecoration: "none" }}>Edit</a>}
            <button type="button" style={link} onClick={() => duplicate(t.id)}>Duplicate</button>
            {t.canEdit && <button type="button" style={{ ...link, color: "#b42318" }} onClick={() => setConfirmDelete(t.id)}>Delete</button>}
            <a href={p(`/api/builder/templates/${t.id}/export?format=xlsx`)} style={small}>Excel</a>
            <a href={p(`/api/builder/templates/${t.id}/export?format=csv`)} style={small}>CSV</a>
            <a href={p(`/my-reports/${t.id}`)} style={primary}>Open</a>
          </div>
        </div>
      ))}
    </div>
  );
}
