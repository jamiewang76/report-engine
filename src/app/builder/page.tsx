import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getCatalog } from "@/lib/builder/service";
import { store } from "@/lib/store";
import AppHeader from "../components/AppHeader";
import { isSuperAdminNow, preloadHeader } from "@/app/components/headerData";
import Builder, { type Def } from "./Builder";
import { recipeById, recipeDefinition } from "@/lib/builder/recipes";
import Unavailable from "./Unavailable";
import type { Catalog } from "./ui";

export const dynamic = "force-dynamic";

/**
 * New report: the Report Builder. Open to every signed-in user (decision 2026-12-14); the APIs re-check everything.
 * ?ms=1: a new MeasureSquare report (B6), Super Admins only (others get the normal builder).
 * ?recipe=<id>: a Help page example, pre-filled and unsaved, previewed on the user's own data.
 */
export default async function NewReportPage({ searchParams }: { searchParams: Promise<{ ms?: string; recipe?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/api/auth/login");
  preloadHeader(s);
  const [sp, cat] = await Promise.all([searchParams, getCatalog({ store: store() }, s)]);
  const ms = sp.ms === "1" && (await isSuperAdminNow(s));
  const recipe = recipeById(sp.recipe);
  const initial = recipe ? { id: null, name: recipe.name, description: recipe.description, visibility: "org" as const, definition: recipeDefinition(recipe) as unknown as Def, canEdit: true } : null;
  return (
    <>
      <AppHeader session={s} active="builder" />
      <main style={{ maxWidth: 1400, margin: "24px auto", padding: "0 24px" }}>
        {cat.status === 200 ? <Builder catalog={cat.body as Catalog} initial={initial} ms={ms} /> : <Unavailable />}
      </main>
    </>
  );
}
