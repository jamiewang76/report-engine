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

/** A sync started this recently needs the user's confirmation before another one (Jamie, 2026-12-15: was a hard 429). */
const RECENT_MS = 15 * 60_000;
/** A run still "running" this soon after its start is treated as in progress (longer = killed; closed by the nightly). */
const RUNNING_MS = 20 * 60_000;

export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const staff = await isSuperAdmin(store(), s); // staff may refresh to preview draft reports
  if (!staff && !(await orgSyncs(store(), s.orgId))) {
    return NextResponse.json({ error: "No reports are set up for your company yet." }, { status: 403 });
  }
  const confirmed = ((await req.json().catch(() => null)) as { confirm?: unknown } | null)?.confirm === true;
  const last = await store().syncRuns.latest(s.orgId);
  const lastStart = last ? Date.parse(last.started_at) : 0;
  // Never two at once for one company (the sync function's per-org lock would refuse it anyway).
  if (last?.status === "running" && Date.now() - lastStart < RUNNING_MS) {
    return NextResponse.json({ error: "A sync is already running for your company. It usually takes under a minute.", running: true }, { status: 409 });
  }
  // Synced less than 15 minutes ago: ask first ("are you sure?"), go ahead once confirmed.
  if (last && Date.now() - lastStart < RECENT_MS && !confirmed) {
    return NextResponse.json({ needsConfirm: true, lastSyncAt: last.finished_at ?? last.started_at }, { status: 409 });
  }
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
