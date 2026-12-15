import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { dataStatus } from "@/lib/orgs";

export const dynamic = "force-dynamic";

/**
 * GET: the signed-in org's sync status ({ lastRefreshedAt, running, lastError }), never cached. Polled by the
 * "Sync CRM data" / "Refresh" buttons while a background sync runs (A6), so they see it finish without a page reload.
 */
export async function GET() {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Not signed in" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(await dataStatus(s.orgId), { headers: { "Cache-Control": "private, no-store, max-age=0" } });
}
