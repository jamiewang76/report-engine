import { p } from "@/lib/basePath";
import { notFound } from "next/navigation";
import { requireSuperAdminPage } from "@/lib/admin/guard";
import { BUILDER_REPORT_ID } from "@/lib/builder/service";
import { builderEnabled } from "@/lib/access";
import { store } from "@/lib/store";
import { AdminNav, Badge, card, fmt, muted } from "../../ui";
import { Definition, datasetOf } from "../../Definition";

export const dynamic = "force-dynamic";

/** One company's custom reports, read-only (B6): name, who made it, who sees it, runs, and the definition in words. */
export default async function AdminBuilderOrg({ params }: { params: Promise<{ orgId: string }> }) {
  await requireSuperAdminPage();
  const { orgId } = await params;
  if (!builderEnabled()) notFound();
  const org = await store().orgs.get(orgId);
  if (!org) notFound();
  const templates = await store().templates.allForOrg(orgId);

  return (
    <>
      <AdminNav active="builder" />
      <a href={p("/admin/builder")} style={{ ...muted, textDecoration: "none" }}>← Report Builder</a>
      <h1 style={{ fontSize: 22, margin: "6px 0 2px" }}>{org.name}</h1>
      <div style={{ ...muted, marginBottom: 20 }}>
        Custom reports, read-only. <a href={p(`/admin/activity?org=${encodeURIComponent(orgId)}&report=${BUILDER_REPORT_ID}`)} style={{ color: "#1f4fd1" }}>Builder activity for this company →</a>
      </div>
      {!templates.length && <div style={{ ...card, ...muted }}>No custom reports.</div>}
      <div style={{ display: "grid", gap: 12 }}>
        {templates.map((t) => (
          <div key={t.id} style={{ ...card, ...(t.deleted_at ? { opacity: 0.7, borderStyle: "dashed" } : {}) }}>
            <strong>{t.name}</strong>{" "}
            {t.deleted_at ? <Badge tone="red">Deleted {fmt(t.deleted_at)}</Badge> : <Badge tone={t.visibility === "org" ? "blue" : "gray"}>{t.visibility === "org" ? "Shared with company" : "Only me"}</Badge>}
            <div style={{ ...muted, marginTop: 4 }}>
              {datasetOf(t.definition)} · created by {t.created_by_name ?? t.created_by} {fmt(t.created_at)} · changed {fmt(t.updated_at)} · run {t.run_count} time{t.run_count === 1 ? "" : "s"}{t.last_run_at ? `, last ${fmt(t.last_run_at)}` : ""}
            </div>
            {t.description && <div style={{ marginTop: 6, fontSize: 14 }}>{t.description}</div>}
            <details style={{ marginTop: 10 }}>
              <summary style={{ cursor: "pointer", fontSize: 13, color: "#1f4fd1" }}>Definition</summary>
              <div style={{ marginTop: 8 }}><Definition definition={t.definition} /></div>
            </details>
          </div>
        ))}
      </div>
    </>
  );
}
