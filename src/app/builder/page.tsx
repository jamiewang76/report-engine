import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getCatalog } from "@/lib/builder/service";
import { store } from "@/lib/store";
import AppHeader from "../components/AppHeader";
import Builder from "./Builder";
import Unavailable from "./Unavailable";
import type { Catalog } from "./ui";

export const dynamic = "force-dynamic";

/** New report: the Report Builder. Open to every signed-in user (decision 2026-12-14); the APIs re-check everything. */
export default async function NewReportPage() {
  const s = await getSession();
  if (!s) redirect("/api/auth/login");
  const cat = await getCatalog({ store: store() }, s);
  return (
    <>
      <AppHeader session={s} active="builder" />
      <main style={{ maxWidth: 1400, margin: "24px auto", padding: "0 24px" }}>
        {cat.status === 200 ? <Builder catalog={cat.body as Catalog} initial={null} /> : <Unavailable />}
      </main>
    </>
  );
}
