import { p } from "@/lib/basePath";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { dataStatus } from "@/lib/orgs";
import { builderEnabled, logViewEmpty, visibleReports } from "@/lib/access";
import { REPORTS } from "@/lib/reports/registry";
import { store } from "@/lib/store";
import { listMsReports, listStarters, listTemplates } from "@/lib/builder/service";
import AppHeader from "./components/AppHeader";
import { isSuperAdminNow, preloadHeader } from "./components/headerData";
import RefreshPanel from "./components/RefreshPanel";
import ReportLibrary from "./components/ReportLibrary";
import { msId } from "@/lib/builder/msReports";
import { fromTemplate, kindOf, type HomeTemplate, type LibraryItem } from "./components/library";
import { Icon } from "./components/icons";
import Welcome from "./components/Welcome";
import { openHref } from "./components/library";

export const dynamic = "force-dynamic";

const card: React.CSSProperties = { background: "#fff", border: "1px solid #e5e5e5", borderRadius: 10, padding: 16 };

/**
 * Customer homepage (spec "Customer homepage"): Reports title + Build a report, when the data was last synced (+ Sync CRM
 * data), then the library (ReportLibrary): Ready-made reports (for every company: starters + MeasureSquare reports for
 * everyone) and Custom reports (made for this company by MeasureSquare, then Report Builder reports), as cards or a list.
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

  preloadHeader(s);
  const builder = builderEnabled();
  type Listed = Omit<HomeTemplate, "dataset"> & { definition: { dataset?: string } };
  const withDataset = (t: Listed): HomeTemplate => ({ ...t, dataset: t.definition?.dataset ?? "" });
  // Every read at once (2026-12-16: one after another took ~3 s; each is a database round trip or three).
  const [reports, msListed, mineListed, msAll, everyBuiltin, admin, status, prefs] = await Promise.all([
    visibleReports(store(), s.orgId), // built-in reports: live ones assigned to this org or given to every company
    builder ? listMsReports({ store: store() }, s) : [], // MeasureSquare reports given to this company (B6)
    builder ? listTemplates({ store: store() }, s) : null,
    builder ? store().msReports.list() : [],
    store().everyCompanyReports(),
    isSuperAdminNow(s),
    dataStatus(s.orgId),
    builder ? store().prefs.get(s.orgId, s.userId, ["welcome.dismissed"]).catch(() => ({ "welcome.dismissed": true })) : {}, // on error: don't show it
  ]);
  const showWelcome = builder && (prefs as Record<string, unknown>)["welcome.dismissed"] !== true;
  const starters = builder ? (listStarters(s) as unknown as Listed[]).map(withDataset) : [];
  const msReports = (msListed as unknown as Listed[]).map(withDataset);
  const mine: HomeTemplate[] = (((mineListed?.body as { templates?: Listed[] } | undefined)?.templates) ?? []).map(withDataset);
  // Built-in reports: the one data set they report on (besides jobs), else a summary.
  const builtinKind = (tables: string[]) => { const t = tables.filter((x) => x !== "deals"); return kindOf(t.length === 1 ? t[0] : tables.length === 1 ? "jobs" : "summary"); };
  // Ready-made = reports every company gets (starters, MeasureSquare reports for every company). Reports MeasureSquare
  // made for this company (assigned built-in reports, MeasureSquare reports for selected companies) are listed under
  // Custom reports, marked Created by MeasureSquare (Jamie, 2026-12-15). Without the Builder there's one list.
  const forEveryone = new Set([
    ...msAll.filter((m) => m.audience === "all").map((m) => msId(m.id)),
    ...everyBuiltin, // built-in reports given to every company (0013)
  ]);
  const builtins: LibraryItem[] = reports.map((r) => ({ id: r.id, source: "builtin" as const, name: r.name, description: r.description, kind: builtinKind(r.dataSources?.tables ?? []) }));
  const msItems = msReports.map((t) => fromTemplate(t, "starter"));
  // A company with its own assignment of an every-company built-in (own settings) still sees it as Ready-made.
  const forCompany: LibraryItem[] = builder ? [...builtins.filter((r) => !forEveryone.has(r.id)), ...msItems.filter((t) => !forEveryone.has(t.id))] : [];
  const readyMade: LibraryItem[] = [
    ...(builder ? builtins.filter((r) => forEveryone.has(r.id)) : builtins),
    ...msItems.filter((t) => forEveryone.has(t.id)),
    ...starters.map((t) => fromTemplate(t, "starter")),
  ];
  if (!reports.length && !builder) await logViewEmpty(store(), s);
  // Super Admins also see built drafts, to preview on the current org without assigning them.
  const drafts = admin ? REPORTS.filter((r) => r.status === "draft" && r.build) : [];

  return (
    <>
      <AppHeader session={s} active="reports" />
      <main style={{ maxWidth: 1100, margin: "36px auto", padding: "0 24px", display: "grid", gap: 24 }}>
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
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
              <div>
                <h1 style={{ fontSize: 34, lineHeight: 1.15, margin: 0, color: "#101828", letterSpacing: "-.01em" }}>Reports</h1>
                <div style={{ color: "#475467", fontSize: 16, marginTop: 6 }}>Run ready-made reports or build your own, always on your latest CRM data.</div>
              </div>
              {builder && (
                <a href={p("/builder")} style={{ display: "inline-flex", alignItems: "center", gap: 8, background: "#1f4fd1", color: "#fff", borderRadius: 12, padding: "12px 20px", fontSize: 15, fontWeight: 600, textDecoration: "none", boxShadow: "0 1px 2px rgba(16,24,40,.08)" }}>
                  <Icon name="plus" /> Build a report
                </a>
              )}
            </div>
            {showWelcome && (
              <Welcome company={s.orgName ?? "your company"} lastSynced={status.lastRefreshedAt}
                forYou={forCompany.slice(0, 2).map((r) => ({ name: r.name, href: openHref(r) }))}
                hasReports={readyMade.length + forCompany.length + mine.length > 0} />
            )}
            {(reports.length > 0 || builder) && <RefreshPanel status={status} />}
            <ReportLibrary readyMade={readyMade} forCompany={forCompany} custom={mine.map((t) => fromTemplate(t))} builder={builder} />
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
