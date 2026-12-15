import { p } from "@/lib/basePath";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { dataStatus } from "@/lib/orgs";
import { builderEnabled, isSuperAdmin, logViewEmpty, visibleReports } from "@/lib/access";
import { REPORTS } from "@/lib/reports/registry";
import { store } from "@/lib/store";
import { listStarters, listTemplates } from "@/lib/builder/service";
import AppHeader from "./components/AppHeader";
import RefreshPanel from "./components/RefreshPanel";
import MyReports, { type HomeTemplate } from "./components/MyReports";

export const dynamic = "force-dynamic";

const card: React.CSSProperties = { background: "#fff", border: "1px solid #e5e5e5", borderRadius: 10, padding: 16 };
const btn: React.CSSProperties = { padding: "6px 12px", borderRadius: 8, border: "1px solid #d0d5dd", color: "#1a1a1a", textDecoration: "none", fontSize: 13, whiteSpace: "nowrap" };
const primary: React.CSSProperties = { ...btn, border: "1px solid #1f4fd1", background: "#1f4fd1", color: "#fff", padding: "6px 14px" };
const h2: React.CSSProperties = { fontSize: 17, margin: 0 };

/**
 * Customer homepage (spec "Customer homepage"): when the data was last synced (+ Sync CRM data), the system reports
 * (built-in reports assigned to the org, plus the starter reports every org gets), "Build a report", and My reports.
 * Reads only: nothing here triggers a CRM sync.
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const s = await getSession();
  // Sessions from before org switching lack homeOrgId/names: re-run sign-in (silent if the id4 session is alive).
  if (s && !s.homeOrgId) redirect("/api/auth/login");
  const { error } = await searchParams;

  if (!s) {
    return (
      <main style={{ maxWidth: 880, margin: "48px auto", padding: "0 24px" }}>
        <h1 style={{ fontSize: 28, marginBottom: 4 }}>Report Engine</h1>
        <p style={{ color: "#666", marginTop: 0 }}>Custom reports on your MeasureSquare CRM data.</p>
        <a href={p("/api/auth/login")} style={{ display: "inline-block", padding: "10px 18px", background: "#1f4fd1", color: "#fff", borderRadius: 8, textDecoration: "none" }}>
          Sign in with MeasureSquare
        </a>
      </main>
    );
  }

  const builder = builderEnabled();
  // Built-in reports: only live ones actively assigned to this org.
  const reports = await visibleReports(store(), s.orgId);
  const starters = builder ? listStarters(s) : [];
  const mine: HomeTemplate[] = builder ? (((await listTemplates({ store: store() }, s)).body as { templates?: HomeTemplate[] }).templates ?? []) : [];
  if (!reports.length && !builder) await logViewEmpty(store(), s);
  // Super Admins also see built drafts, to preview on the current org without assigning them.
  const drafts = (await isSuperAdmin(store(), s)) ? REPORTS.filter((r) => r.status === "draft" && r.build) : [];
  const status = reports.length || builder ? await dataStatus(s.orgId) : null;

  return (
    <>
      <AppHeader session={s} active="reports" />
      <main style={{ maxWidth: 960, margin: "32px auto", padding: "0 24px", display: "grid", gap: 28 }}>
        {error === "switch_failed" && (
          <div style={{ background: "#fef3f2", border: "1px solid #fecdca", color: "#b42318", borderRadius: 10, padding: "10px 16px", fontSize: 14 }}>
            Couldn&apos;t switch organization. Please try again.
          </div>
        )}

        {!reports.length && !builder ? (
          <div style={{ ...card, padding: 32, textAlign: "center" }}>
            <div style={{ fontWeight: 600, fontSize: 17, marginBottom: 6 }}>No reports are set up for your company yet.</div>
            <div style={{ color: "#666" }}>Contact your MeasureSquare account manager.</div>
          </div>
        ) : (
          <>
            {status && <RefreshPanel status={status} />}

            <section style={{ display: "grid", gap: 12 }}>
              <div>
                <h2 style={h2}>Reports</h2>
                <div style={{ color: "#666", fontSize: 13, marginTop: 2 }}>Ready-made reports on your CRM data. Open one to run it on your latest data, or download it.</div>
              </div>
              {reports.map((r) => (
                <div key={r.id} style={{ ...card, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <a href={p(`/reports/${r.id}`)} style={{ fontWeight: 600, color: "#1a1a1a", textDecoration: "none", fontSize: 15 }}>{r.name}</a>
                    <div style={{ color: "#666", fontSize: 13, marginTop: 2 }}>{r.description}</div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <a href={p(`/api/reports/${r.id}?format=xlsx`)} style={btn}>Excel</a>
                    <a href={p(`/reports/${r.id}`)} style={primary}>Open</a>
                  </div>
                </div>
              ))}
              {starters.map((t) => (
                <div key={t.id} style={{ ...card, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <a href={p(`/my-reports/${t.id}`)} style={{ fontWeight: 600, color: "#1a1a1a", textDecoration: "none", fontSize: 15 }}>{t.name}</a>
                    <div style={{ color: "#666", fontSize: 13, marginTop: 2 }}>{t.description}</div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <a href={p(`/api/builder/templates/${t.id}/export?format=xlsx`)} style={btn}>Excel</a>
                    <a href={p(`/api/builder/templates/${t.id}/export?format=csv`)} style={btn}>CSV</a>
                    <a href={p(`/my-reports/${t.id}`)} style={primary}>Open</a>
                  </div>
                </div>
              ))}
            </section>

            {builder && (
              <section style={{ display: "grid", gap: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 12, flexWrap: "wrap" }}>
                  <div>
                    <h2 style={h2}>My reports</h2>
                    <div style={{ color: "#666", fontSize: 13, marginTop: 2 }}>Reports you built, and ones your colleagues shared. They always run on your latest data.</div>
                  </div>
                  <a href={p("/builder")} style={{ ...primary, fontSize: 14, padding: "8px 16px" }}>+ Build a report</a>
                </div>
                <MyReports initial={mine.map(({ id, name, description, visibility, createdBy, mine: own, canEdit, updatedAt, lastRunAt }) =>
                  ({ id, name, description, visibility, createdBy, mine: own, canEdit, updatedAt, lastRunAt }))} />
              </section>
            )}
          </>
        )}

        {drafts.length > 0 && (
          <div>
            <div style={{ fontWeight: 600, fontSize: 15 }}>Draft previews <span style={{ color: "#666", fontWeight: 400, fontSize: 13 }}>(MeasureSquare staff only; not assigned, customers don&apos;t see these)</span></div>
            <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
              {drafts.map((r) => (
                <div key={r.id} style={{ ...card, borderStyle: "dashed", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                  <div>
                    <a href={p(`/reports/${r.id}`)} style={{ fontWeight: 600, color: "#1a1a1a", textDecoration: "none", fontSize: 16 }}>{r.name}</a>{" "}
                    <span style={{ fontSize: 12, color: "#b54708", background: "#fffaeb", border: "1px solid #fedf89", borderRadius: 999, padding: "1px 8px" }}>draft</span>
                    <div style={{ color: "#666", fontSize: 14, marginTop: 4 }}>{r.description}</div>
                  </div>
                  <a href={p(`/reports/${r.id}`)} style={{ padding: "6px 14px", borderRadius: 8, border: "1px solid #d0d5dd", color: "#1a1a1a", textDecoration: "none", fontSize: 13 }}>Preview on {s.orgName ?? "this org"}</a>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </>
  );
}
