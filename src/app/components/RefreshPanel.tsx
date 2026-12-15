"use client";
import { p } from "@/lib/basePath";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { DataStatus } from "@/lib/orgs";
import { Icon } from "./icons";

/** Shows when the org's data was last refreshed. Only syncs when the button is clicked — never on page load. */
export default function RefreshPanel({ status }: { status: DataStatus }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(
    status.lastError ? { text: status.lastError, error: true } : null,
  );
  // Format in the viewer's own timezone (after mount, so server and client HTML match).
  const [when, setWhen] = useState<string | null>(null);
  useEffect(() => {
    setWhen(status.lastRefreshedAt ? new Date(status.lastRefreshedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null);
  }, [status.lastRefreshedAt]);

  async function refresh() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(p("/api/sync"), { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) setMessage({ text: body.error ?? "Sync failed.", error: true });
      else setMessage({ text: "Synced.", error: false });
      router.refresh();
    } catch {
      setMessage({ text: "Sync failed. Check your connection and try again.", error: true });
    } finally {
      setBusy(false);
    }
  }

  const running = busy || status.running;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", background: "#f9fafb", border: "1px solid #eaecf0", borderRadius: 12, padding: "10px 14px" }}>
      <span style={{ width: 36, height: 36, borderRadius: 10, background: "#eef2ff", color: "#1f4fd1", display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none" }}><Icon name="sync" /></span>
      <div style={{ flex: 1, minWidth: 220, fontSize: 14 }}>
        <span style={{ color: "#475467" }}>CRM data last synced </span>
        <b>{status.lastRefreshedAt ? (when ?? "…") : "never. Click Sync CRM data to load it."}</b>
        <div style={{ fontSize: 12, color: "#667085" }}>Your data also syncs automatically every night.</div>
        {message && <div role="status" style={{ fontSize: 13, marginTop: 2, color: message.error ? "#b42318" : "#067647" }}>{message.text}</div>}
      </div>
      <button
        onClick={refresh}
        disabled={running}
        style={{ height: 36, padding: "0 14px", borderRadius: 10, border: "1px solid #d0d5dd", background: "#fff", color: running ? "#667085" : "#101828", cursor: running ? "default" : "pointer", fontSize: 14, fontWeight: 600 }}
      >
        {running ? "Syncing… (can take a few minutes)" : "Sync CRM data"}
      </button>
    </div>
  );
}
