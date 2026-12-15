import { p } from "@/lib/basePath";
import { requireSuperAdminPage } from "@/lib/admin/guard";
import { activeAssignmentsWithOrgs, userLabels } from "@/lib/admin/data";
import { adminListMs, isMsId, msPublic } from "@/lib/builder/msReports";
import { store } from "@/lib/store";
import { AdminNav, Badge, Flash, button, card, fmt, muted, statusTone, table, td, th } from "../ui";
import { Definition, datasetOf } from "../Definition";

export const dynamic = "force-dynamic";

type Ms = ReturnType<typeof msPublic>;

/**
 * Admin → MeasureSquare reports (B6): Report Builder reports MeasureSquare builds once and gives to customers.
 * Build/edit in the builder; here: publish (draft → live), who gets it (every company, or the companies it's assigned
 * to on each company's page), and delete. Customers see live ones under Ready-made reports and can't change them.
 */
export default async function AdminMsReports({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const s = await requireSuperAdminPage();
  const { ok, error } = await searchParams;
  const r = await adminListMs(store(), s);
  const reports = r.status === 200 ? (r.body as { reports: Ms[] }).reports : [];
  const assignments = (await activeAssignmentsWithOrgs()).filter((a) => isMsId(a.report_id));
  const labels = await userLabels(assignments.map((a) => a.assigned_by));
  const action = (id: string) => p(`/api/admin/ms-reports/${encodeURIComponent(id)}`);
  const op = (id: string, value: string, label: string, danger = false) => (
    <form action={action(id)} method="post" style={{ margin: 0 }}>
      <input type="hidden" name="op" value={value} />
      <button type="submit" style={{ ...button(value === "publish"), ...(danger ? { color: "#b42318", borderColor: "#fecdca" } : {}) }}>{label}</button>
    </form>
  );

  return (
    <>
      <AdminNav active="ms" />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, marginBottom: 16, flexWrap: "wrap" }}>
        <div style={{ ...muted, maxWidth: 720 }}>
          Reports MeasureSquare builds in the Report Builder and gives to customers. Customers see live ones under Ready-made
          reports, marked Created by MeasureSquare; they can run, export and duplicate them, never change them. Your edits reach
          every company it&apos;s given to. Drafts are seen only by Super Admins.
        </div>
        <a href={p("/builder?ms=1")} style={{ ...button(true), textDecoration: "none" }}>+ New MeasureSquare report</a>
      </div>
      <Flash ok={ok} error={r.status === 200 ? error : (r.body as { error?: string }).error} />
      {!reports.length && <div style={{ ...card, ...muted }}>No MeasureSquare reports yet.</div>}
      <div style={{ display: "grid", gap: 16 }}>
        {reports.map((m) => {
          const rows = assignments.filter((a) => a.report_id === m.id);
          return (
            <div key={m.id} id={m.id} style={card}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
                <div>
                  <strong>{m.name}</strong> <Badge tone={statusTone(m.status)}>{m.status}</Badge>{" "}
                  <Badge tone="blue">{m.audience === "all" ? "Every company" : `${m.assignedCount} compan${m.assignedCount === 1 ? "y" : "ies"}`}</Badge>
                  <div style={{ ...muted, marginTop: 4 }}>{datasetOf(m.definition)} · created by {m.createdBy} · last changed {fmt(m.updatedAt)} by {m.updatedBy}</div>
                  {m.description && <div style={{ marginTop: 6, fontSize: 14 }}>{m.description}</div>}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <a href={p(`/my-reports/${m.id}`)} style={{ ...button(), textDecoration: "none" }} title="Runs on your current company">Preview</a>
                  <a href={p(`/builder/${m.id}`)} style={{ ...button(), textDecoration: "none" }}>Edit</a>
                  {m.status === "draft" ? op(m.id, "publish", "Publish") : op(m.id, "unpublish", "Back to draft")}
                  {m.audience === "all" ? op(m.id, "selected", "Only assigned companies") : op(m.id, "everyone", "Give to every company")}
                  {op(m.id, "delete", "Delete", true)}
                </div>
              </div>
              <details style={{ marginTop: 12 }}>
                <summary style={{ cursor: "pointer", fontSize: 13, color: "#1f4fd1" }}>Definition</summary>
                <div style={{ marginTop: 8 }}><Definition definition={m.definition} /></div>
              </details>
              <div style={{ marginTop: 12 }}>
                {m.audience === "all" ? (
                  <div style={muted}>{m.status === "live" ? "Every company sees it." : "Every company will see it once it's published."}{rows.length > 0 && ` (${rows.length} earlier assignment${rows.length === 1 ? "" : "s"} kept in case you switch back.)`}</div>
                ) : !rows.length ? (
                  <div style={muted}>Not assigned to any company yet. Assign it on a company&apos;s page in Organizations.</div>
                ) : (
                  <table style={table}>
                    <thead><tr><th style={th}>Company</th><th style={th}>Assigned</th><th style={th}>By</th></tr></thead>
                    <tbody>
                      {rows.map((a) => (
                        <tr key={a.id}>
                          <td style={td}><a href={p(`/admin/orgs/${encodeURIComponent(a.org_id)}#${m.id}`)} style={{ color: "#1f4fd1" }}>{a.org_name}</a></td>
                          <td style={td}>{fmt(a.assigned_at)}</td>
                          <td style={td}>{labels.get(a.assigned_by) ?? a.assigned_by}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
