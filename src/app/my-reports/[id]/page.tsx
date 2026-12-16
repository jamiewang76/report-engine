import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getCatalog, getTemplate } from "@/lib/builder/service";
import { DATASETS, type DatasetId } from "@/lib/builder/catalog";
import { store } from "@/lib/store";
import { isMsId } from "@/lib/builder/msReports";
import AppHeader from "../../components/AppHeader";
import { isSuperAdminNow, preloadHeader } from "@/app/components/headerData";
import Unavailable from "../../builder/Unavailable";
import { selectedOf, viewOf, type Catalog } from "../../builder/ui";
import RunReport, { type RunTemplate } from "../RunReport";

export const dynamic = "force-dynamic";

/** Run a saved or starter Report Builder report on the latest data. Access is checked by the service (404 if not visible). */
export default async function MyReportPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await getSession();
  if (!s) redirect("/api/auth/login");
  const { id } = await params;
  preloadHeader(s);
  const deps = { store: store() };
  // At once: each is a database round trip (2026-12-16 speed-up).
  const [cat, r, admin] = await Promise.all([getCatalog(deps, s), getTemplate(deps, s, id), isMsId(id) ? isSuperAdminNow(s) : false]);
  if (cat.status !== 200) return (<><AppHeader session={s} active="reports" /><main style={{ maxWidth: 880, margin: "32px auto", padding: "0 24px" }}><Unavailable /></main></>);
  if (r.status !== 200) notFound();
  const t = (r.body as { template: RunTemplate }).template;
  const ds = viewOf(cat.body as Catalog, t.definition as { dataset: string; datasets?: string[] }); // one document, or several
  const several = selectedOf(t.definition as { dataset: string; datasets?: string[] }).length > 1;
  const meta = several ? null : DATASETS[t.definition.dataset as DatasetId];
  const noun = several ? "record" : meta?.rowNoun ?? "record";
  return (
    <>
      <AppHeader session={s} active="reports" />
      <main style={{ maxWidth: 1400, margin: "24px auto", padding: "0 24px" }}>
        <RunReport
          template={{ id: t.id, name: t.name, description: t.description, definition: t.definition, canEdit: t.canEdit, system: t.system, mine: t.mine, createdBy: t.createdBy, adminEdit: admin }}
          fields={ds?.fields ?? []}
          rowNoun={{ one: noun, many: several ? "records" : meta?.label.toLowerCase() ?? "records" }}
        />
      </main>
    </>
  );
}
