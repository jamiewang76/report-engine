import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getCatalog, getTemplate } from "@/lib/builder/service";
import { store } from "@/lib/store";
import { isSuperAdmin } from "@/lib/access";
import { isMsId } from "@/lib/builder/msReports";
import AppHeader from "../../components/AppHeader";
import Builder, { type Def, type Initial } from "../Builder";
import Unavailable from "../Unavailable";
import type { Catalog } from "../ui";

export const dynamic = "force-dynamic";

/**
 * Edit a saved report (or, for a colleague's shared report, change it and save a copy). A MeasureSquare report (B6):
 * Super Admins edit it for every company it's given to; customers change it and save their own copy.
 */
export default async function EditReportPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await getSession();
  if (!s) redirect("/api/auth/login");
  const { id } = await params;
  const deps = { store: store() };
  const cat = await getCatalog(deps, s);
  if (cat.status !== 200) return (<><AppHeader session={s} active="builder" /><main style={{ maxWidth: 880, margin: "32px auto", padding: "0 24px" }}><Unavailable /></main></>);
  const t = await getTemplate(deps, s, id);
  if (t.status !== 200) notFound();
  const tpl = (t.body as { template: { id: string; name: string; description: string; visibility: "org" | "private"; definition: Def; canEdit: boolean; system: boolean } }).template;
  const ms = isMsId(id) && (await isSuperAdmin(deps.store, s));
  const initial: Initial = { id: tpl.id, name: tpl.name, description: tpl.description, visibility: tpl.visibility, definition: tpl.definition, canEdit: ms || tpl.canEdit, system: tpl.system };
  return (
    <>
      <AppHeader session={s} active="builder" />
      <main style={{ maxWidth: 1400, margin: "24px auto", padding: "0 24px" }}>
        <Builder catalog={cat.body as Catalog} initial={initial} ms={ms} />
      </main>
    </>
  );
}
