import { p } from "@/lib/basePath";
import { requireSuperAdminPage } from "@/lib/admin/guard";
import { BUILDER_REPORT_ID } from "@/lib/builder/service";
import { builderEnabled } from "@/lib/access";
import { store } from "@/lib/store";
import { AdminNav, Badge, card, fmt, muted, table, td, th } from "../ui";

export const dynamic = "force-dynamic";

/**
 * Admin → Report Builder (B6): who has the builder, and each company's custom reports (counts here; names and
 * read-only definitions per company). Customers' custom reports are never changed from here.
 */
export default async function AdminBuilder() {
  await requireSuperAdminPage();
  const on = builderEnabled();
  const [counts, orgs] = on ? await Promise.all([store().templateOverview(), store().orgs.overview()]) : [[], []];
  const names = new Map(orgs.map((o) => [o.org_id, o.name]));
  const rows = [...counts].sort((a, b) => (b.last_changed_at ?? "").localeCompare(a.last_changed_at ?? ""));
  const total = rows.reduce((n, r) => n + r.live, 0);

  return (
    <>
      <AdminNav active="builder" />
      <div style={{ ...card, marginBottom: 20 }}>
        <strong>Who has it</strong>{" "}
        {on ? <Badge tone="green">Every company</Badge> : <Badge tone="gray">Not on this deployment</Badge>}
        <div style={{ ...muted, marginTop: 6 }}>
          {on
            ? "Every signed-in company can build its own reports (decision 2026-12-14: no per-company assignment)."
            : "The Report Builder runs only on the Appwrite deployment (STORE=postgres)."}{" "}
          <a href={p(`/admin/activity?report=${BUILDER_REPORT_ID}`)} style={{ color: "#1f4fd1" }}>Builder activity →</a>
        </div>
      </div>

      <h2 style={{ fontSize: 18, margin: "0 0 10px" }}>Custom reports by company <span style={muted}>({total} in {rows.filter((r) => r.live).length} companies)</span></h2>
      <div style={{ ...card, padding: 0, overflowX: "auto" }}>
        {!rows.length ? <div style={{ ...muted, padding: 16 }}>No company has saved a custom report yet.</div> : (
          <table style={table}>
            <thead><tr>
              <th style={th}>Company</th><th style={th}>Reports</th><th style={th}>Only me</th><th style={th}>Deleted</th>
              <th style={th}>Runs</th><th style={th}>Last changed</th><th style={th}>Last run</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.org_id}>
                  <td style={td}><a href={p(`/admin/builder/${encodeURIComponent(r.org_id)}`)} style={{ color: "#1f4fd1" }}>{names.get(r.org_id) ?? r.org_id}</a></td>
                  <td style={td}>{r.live}</td><td style={td}>{r.private}</td><td style={td}>{r.deleted}</td><td style={td}>{r.runs}</td>
                  <td style={td}>{fmt(r.last_changed_at)}</td><td style={td}>{fmt(r.last_run_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
