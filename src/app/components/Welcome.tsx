"use client";
import { useEffect, useState } from "react";
import { p } from "@/lib/basePath";

export type WelcomeProps = {
  company: string;
  /** When the data was last synced (ISO); null while the first sync hasn't finished. Shown in the browser's time, as the sync panel does. */
  lastSynced: string | null;
  /** Reports MeasureSquare made for this company (up to 2), to point at first. */
  forYou: { name: string; href: string }[];
  hasReports: boolean;
};

const step: React.CSSProperties = { display: "grid", gridTemplateColumns: "28px 1fr", gap: 10, alignItems: "start" };
const num: React.CSSProperties = { width: 24, height: 24, borderRadius: 999, background: "#eef2fd", color: "#1f4fd1", fontWeight: 700, fontSize: 13, display: "grid", placeItems: "center" };
const link: React.CSSProperties = { color: "#1f4fd1", fontWeight: 600, textDecoration: "none" };

/** First-visit panel on the Reports page: what this is, and three steps. Dismissed per user (saved, not per browser). */
export default function Welcome({ company, lastSynced, forYou, hasReports }: WelcomeProps) {
  const [open, setOpen] = useState(true);
  const [when, setWhen] = useState<string | null>(null);
  useEffect(() => { setWhen(lastSynced ? new Date(lastSynced).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null); }, [lastSynced]);
  if (!open) return null;
  const dismiss = () => {
    setOpen(false);
    void fetch(p("/api/prefs"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "welcome.dismissed", value: true }) }).catch(() => {});
  };
  const steps: React.ReactNode[] = [
    <>
      <b>Run a report.</b>{" "}
      {forYou.length
        ? <>MeasureSquare made {forYou.map((r, i) => <span key={r.href}>{i ? " and " : ""}<a href={r.href} style={link}>{r.name}</a></span>)} for you. Open it, pick your dates, and download Excel.</>
        : <>Open any report below, pick your dates, and download Excel.</>}
    </>,
    <><b>Make it yours.</b> Duplicate any report (⋯ menu) to change its columns, filters or totals.</>,
    <><b>Build your own</b> from Jobs, Bids, Invoices, Purchase Orders and more. <a href={p("/builder")} style={link}>Build a report →</a></>,
  ];
  const ordered = hasReports ? steps : [steps[2], steps[1]]; // nothing to run yet: start with building
  return (
    <section aria-label="Welcome" style={{ background: "#fff", border: "1px solid #c7d4f8", borderRadius: 14, padding: 22, display: "grid", gap: 14, boxShadow: "0 1px 2px rgba(16,24,40,.05)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 16, alignItems: "flex-start" }}>
        <div>
          <div style={{ fontSize: 20, fontWeight: 700, color: "#101828" }}>Welcome to Reports, {company}</div>
          <div style={{ color: "#475467", fontSize: 14, marginTop: 4 }}>
            Your CRM data is copied here every night, so reports run fast and never slow down your CRM.{" "}
            {lastSynced ? <>Last synced {when ?? "…"}.</> : <>Your data is being prepared now; this takes a minute or two the first time.</>}
          </div>
        </div>
        <button type="button" onClick={dismiss} aria-label="Dismiss welcome" style={{ border: "none", background: "transparent", fontSize: 20, lineHeight: 1, color: "#667085", cursor: "pointer" }}>×</button>
      </div>
      <div style={{ display: "grid", gap: 10, fontSize: 14, color: "#344054" }}>
        {ordered.map((c, i) => <div key={i} style={step}><span style={num}>{i + 1}</span><div>{c}</div></div>)}
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <a href={p("/help#examples")} style={{ padding: "8px 14px", borderRadius: 8, background: "#1f4fd1", color: "#fff", fontSize: 13, fontWeight: 600, textDecoration: "none" }}>Try an example report</a>
        <a href={p("/help")} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid #d0d5dd", color: "#344054", fontSize: 13, fontWeight: 600, textDecoration: "none" }}>Help</a>
        <button type="button" onClick={dismiss} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid #d0d5dd", background: "#fff", color: "#344054", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>Got it</button>
      </div>
    </section>
  );
}
