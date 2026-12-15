"use client";
import { useEffect, useState } from "react";

/**
 * "Are you sure?" before syncing again within 15 minutes of the last sync (Jamie, 2026-12-15; replaced a hard limit).
 * A small modal: the last sync time in the viewer's own time zone, Sync now / Cancel. Escape or a click outside cancels.
 */
export function ConfirmResync({ lastSyncAt, onConfirm, onCancel }: { lastSyncAt: string; onConfirm: () => void; onCancel: () => void }) {
  const [when, setWhen] = useState("");
  useEffect(() => {
    setWhen(new Date(lastSyncAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lastSyncAt, onCancel]);
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(lastSyncAt)) / 60_000));
  return (
    <div role="presentation" onClick={onCancel} style={{ position: "fixed", inset: 0, background: "rgba(16,24,40,.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
      <div role="dialog" aria-modal="true" aria-labelledby="resync-title" onClick={(e) => e.stopPropagation()}
        style={{ background: "#fff", borderRadius: 14, maxWidth: 420, width: "100%", padding: 24, boxShadow: "0 20px 24px -4px rgba(16,24,40,.12)", fontSize: 14, color: "#344054" }}>
        <div id="resync-title" style={{ fontSize: 17, fontWeight: 600, color: "#101828", marginBottom: 8 }}>Sync again now?</div>
        <div>
          Your CRM data was last synced at <b>{when || "…"}</b>{minutes < 1 ? ", less than a minute ago" : `, ${minutes} minute${minutes === 1 ? "" : "s"} ago`} (less than 15 minutes ago).
          Are you sure you want to sync again now?
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 20 }}>
          <button type="button" onClick={onCancel} style={{ height: 36, padding: "0 14px", borderRadius: 10, border: "1px solid #d0d5dd", background: "#fff", color: "#344054", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>Cancel</button>
          <button type="button" autoFocus onClick={onConfirm} style={{ height: 36, padding: "0 14px", borderRadius: 10, border: "1px solid #1f4fd1", background: "#1f4fd1", color: "#fff", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>Sync now</button>
        </div>
      </div>
    </div>
  );
}
