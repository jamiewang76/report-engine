import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { syncOrg } from "@/lib/sync";
import { env } from "@/lib/env";
import { isSuperAdmin, orgSyncs, syncTablesForOrg } from "@/lib/access";
import { store } from "@/lib/store";
import { asyncSyncEnabled, startOrgSync } from "@/lib/syncTrigger";

export const maxDuration = 300;

/**
 * GET  (Vercel cron, Bearer CRON_SECRET): sync every connected org that has at least one active report (every org where
 *      the Report Builder runs), one at a time.
 * POST (signed-in user): sync only the user's own org ("Refresh now"). On the Appwrite Site it starts the re-sync
 *      function asynchronously and returns 202 (A6); elsewhere it syncs inline.
 */
export async function GET(req: NextRequest) {
  if (req.headers.get("authorization") !== `Bearer ${env.cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const orgs = await store().connections.activeOrgIds();
  const results: Record<string, unknown> = {};
  for (const org of orgs) {
    if (!(await orgSyncs(store(), org))) { results[org] = { skipped: "no active reports" }; continue; }
    try { results[org] = await syncOrg(org, { tables: await syncTablesForOrg(store(), org) }); } catch (e) { results[org] = { error: String(e) }; }
  }
  return NextResponse.json(results);
}

export async function POST() {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const staff = await isSuperAdmin(store(), s); // staff may refresh to preview draft reports
  if (!staff && !(await orgSyncs(store(), s.orgId))) {
    return NextResponse.json({ error: "No reports are set up for your company yet." }, { status: 403 });
  }
  // Simple per-org rate limit: one manual refresh per 15 minutes.
  if (await store().syncRuns.startedSince(s.orgId, new Date(Date.now() - 15 * 60_000))) return NextResponse.json({ error: "Data was refreshed less than 15 minutes ago. Try again later." }, { status: 429 });
  if (asyncSyncEnabled()) {
    // Appwrite Site (30 s request cap): the sync runs in the re-sync function; the page polls "last synced".
    try {
      await startOrgSync(s.orgId, { includeDrafts: staff });
      return NextResponse.json({ started: true }, { status: 202 });
    } catch (e) {
      console.error("[sync] could not start the sync function", s.orgId, e);
      return NextResponse.json({ error: "Couldn't start the sync. Please try again later." }, { status: 502 });
    }
  }
  try {
    return NextResponse.json(await syncOrg(s.orgId, { tables: await syncTablesForOrg(store(), s.orgId, { includeDrafts: staff }) }));
  } catch (e) {
    console.error("[sync] manual refresh failed", s.orgId, e);
    return NextResponse.json({ error: "Refresh failed. Please try again later." }, { status: 502 });
  }
}
