import { p } from "@/lib/basePath";
import { requireSuperAdminPage } from "@/lib/admin/guard";
import { activeAssignmentsWithOrgs, builtinEveryCompany, orgOverview, userLabels } from "@/lib/admin/data";
import { searchOrgsForAdmin } from "@/lib/admin/orgLookup";
import { REPORTS } from "@/lib/reports/registry";
import { adminListMs, isMsId, msPublic } from "@/lib/builder/msReports";
import { store } from "@/lib/store";
import { AdminNav, Badge, Flash, button, card, fmt, input, muted, statusTone, table, td, th } from "../ui";
import { Definition, datasetOf } from "../Definition";

export const dynamic = "force-dynamic";

type Ms = ReturnType<typeof msPublic>;

/**
 * Admin → MeasureSquare reports: every report MeasureSquare gives customers, in one place (the old Reports tab merged
 * in, 2026-12-15). Report Builder reports (B6): publish, every company or selected companies, delete. Built-in reports
 * (code): selected companies only. Both: assign to a company / revoke here (or on the company's page).
 */
export default async function AdminMsReports({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; find?: string; for?: string }> }) {
  const s = await requireSuperAdminPage();
  const { ok, error, find, for: findFor } = await searchParams;
  // "Find in the CRM" on one report's card: any company, including ones nobody has signed in from yet (runs only on submit).
  const q = find?.trim().slice(0, 80) ?? "";
  const search = q && findFor ? await searchOrgsForAdmin(s, q) : null;
  // Independent reads at once (each is a database round trip from the Site); names of assigners after.
  const [r, assignments, orgs, everyone] = await Promise.all([adminListMs(store(), s), activeAssignmentsWithOrgs(), orgOverview(), builtinEveryCompany()]);
  const reports = r.status === 200 ? (r.body as { reports: Ms[] }).reports : [];
  const companies = orgs.map((o) => ({ id: o.org_id, name: o.name })).sort((a, b) => a.name.localeCompare(b.name));
  const labels = await userLabels(assignments.map((a) => a.assigned_by));
  const action = (id: string) => p(`/api/admin/ms-reports/${encodeURIComponent(id)}`);
  const op = (id: string, value: string, label: string, danger = false) => (
    <form action={action(id)} method="post" style={{ margin: 0 }}>
      <input type="hidden" name="op" value={value} />
      <button type="submit" style={{ ...button(value === "publish"), ...(danger ? { color: "#b42318", borderColor: "#fecdca" } : {}) }}>{label}</button>
    </form>
  );

  const assignAction = (id: string) => p(`/api/admin/reports/${encodeURIComponent(id)}/assignments`);
  const Assigned = ({ id }: { id: string }) => {
    const rows = assignments.filter((a) => a.report_id === id);
    const free = companies.filter((c) => !rows.some((a) => a.org_id === c.id));
    return (
      <>
        {!rows.length ? <div style={muted}>Not assigned to any company yet.</div> : (
          <table style={table}>
            <thead><tr><th style={th}>Company</th><th style={th}>Assigned</th><th style={th}>By</th><th style={th}></th></tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td style={td}><a href={p(`/admin/orgs/${encodeURIComponent(a.org_id)}#${id}`)} style={{ color: "#1f4fd1" }}>{a.org_name}</a></td>
                  <td style={td}>{fmt(a.assigned_at)}</td>
                  <td style={td}>{labels.get(a.assigned_by) ?? a.assigned_by}</td>
                  <td style={{ ...td, textAlign: "right" }}>
                    <form action={assignAction(id)} method="post" style={{ margin: 0 }}>
                      <input type="hidden" name="op" value="revoke" /><input type="hidden" name="orgId" value={a.org_id} />
                      <button type="submit" style={{ ...button(), color: "#b42318", borderColor: "#fecdca" }}>Revoke</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form action={assignAction(id)} method="post" style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, flexWrap: "wrap" }}>
          <input type="hidden" name="op" value="assign" />
          <select name="orgId" required defaultValue="" style={input} aria-label="Company">
            <option value="" disabled>Choose a company…</option>
            {free.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button type="submit" style={button()}>Assign</button>
        </form>
        <form action={p("/admin/ms-reports")} method="get" style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
          <input type="hidden" name="for" value={id} />
          <input name="find" defaultValue={findFor === id ? q : ""} placeholder="Company not listed? Search the CRM by name" aria-label="Search the CRM for a company" style={{ ...input, minWidth: 280 }} />
          <button type="submit" style={button()}>Find in the CRM</button>
          <span style={muted}>Companies that haven&apos;t signed in yet can be assigned; the report is waiting when they first sign in.</span>
        </form>
        {search && findFor === id && (
          <div style={{ marginTop: 8 }}>
            {search.crmNote && <div style={muted}>{search.crmNote}</div>}
            {!search.hits.length ? <div style={muted}>No companies match “{q}”.</div> : (
              <table style={table}>
                <thead><tr><th style={th}>Company</th><th style={th}>Signed in</th><th style={th}></th></tr></thead>
                <tbody>
                  {search.hits.slice(0, 20).map((h) => (
                    <tr key={h.id}>
                      <td style={td}>{h.name}</td>
                      <td style={td}>{h.inApp ? "Yes" : "Not yet"}</td>
                      <td style={{ ...td, textAlign: "right" }}>
                        {rows.some((a) => a.org_id === h.id) ? <span style={muted}>Assigned</span> : (
                          <form action={assignAction(id)} method="post" style={{ margin: 0 }}>
                            <input type="hidden" name="op" value="assign" /><input type="hidden" name="orgId" value={h.id} />
                            <button type="submit" style={button()}>Assign</button>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </>
    );
  };
  const builtIn = REPORTS.filter((r) => r.status !== "retired");
  const audienceOp = (id: string, value: "everyone" | "selected", label: string) => (
    <form action={assignAction(id)} method="post" style={{ margin: 0 }}>
      <input type="hidden" name="op" value={value} />
      <button type="submit" style={button()}>{label}</button>
    </form>
  );

  return (
    <>
      <AdminNav active="ms" />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, marginBottom: 16, flexWrap: "wrap" }}>
        <div style={{ ...muted, maxWidth: 720 }}>
          Every report MeasureSquare gives customers, to every company or to the companies you assign. Customers see live ones marked Created by
          MeasureSquare: under Ready-made reports when given to every company, under Custom reports when assigned to theirs; they can run, export and duplicate them, never change them. Your edits reach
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
                ) : (
                  <Assigned id={m.id} />
                )}
              </div>
            </div>
          );
        })}
      </div>

      <h2 style={{ fontSize: 18, margin: "28px 0 4px" }}>Built-in reports</h2>
      <div style={{ ...muted, marginBottom: 12 }}>Reports built in code, with default settings; change a company&apos;s settings on its page (assign it there first if it&apos;s given to every company).</div>
      <div style={{ display: "grid", gap: 16 }}>
        {builtIn.map((r) => (
          <div key={r.id} id={r.id} style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
              <div>
                <strong>{r.name}</strong> <Badge tone="gray">Built-in</Badge> <Badge tone={statusTone(r.status)}>{r.status}</Badge>{" "}
                {r.status === "live" && <Badge tone="blue">{everyone.has(r.id) ? "Every company" : `${assignments.filter((a) => a.report_id === r.id).length} compan${assignments.filter((a) => a.report_id === r.id).length === 1 ? "y" : "ies"}`}</Badge>}
                <div style={{ marginTop: 6, fontSize: 14 }}>{r.description}</div>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {r.status === "draft" && r.build && (
                  <a href={p(`/reports/${r.id}`)} style={{ ...button(), textDecoration: "none" }} title="Runs on your current company">Preview</a>
                )}
                {r.status === "live" && (everyone.has(r.id) ? audienceOp(r.id, "selected", "Only assigned companies") : audienceOp(r.id, "everyone", "Give to every company"))}
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              {r.status !== "live" ? <div style={muted}>Draft: can be assigned once it&apos;s live.</div>
                : everyone.has(r.id) ? (() => { const n = assignments.filter((a) => a.report_id === r.id).length; return <div style={muted}>Every company sees it.{n > 0 && ` (${n} earlier assignment${n === 1 ? "" : "s"} kept, with their settings, in case you switch back.)`}</div>; })()
                : <Assigned id={r.id} />}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
