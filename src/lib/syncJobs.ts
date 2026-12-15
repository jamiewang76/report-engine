import { orgSyncs, syncTablesForOrg } from "@/lib/access";
import { store as defaultStore, type Store } from "@/lib/store";
import { syncOrgSteps, type SyncProgress, type SyncSteps } from "@/lib/sync";

/**
 * A6: sync jobs for the Appwrite Function `re-sync` (functions/re-sync), on Appwrite PostgreSQL (sync_locks, sync_state).
 *
 * - Per-org lock: two syncs never run at once for one org (nightly tick, "Sync CRM data", a script). This also protects
 *   refresh-token rotation. A lock outlives its holder by at most LOCK_TTL_MS (the function was killed), then it is
 *   taken over. The holder extends it after every dataset.
 * - Resume: an org sync saves its progress after every dataset ('org:<orgId>'); a run stopped by the time budget, or
 *   killed by the function timeout, continues at the next dataset on its next run.
 * - Nightly: orgs one at a time; finished orgs are recorded in 'nightly' for the day (UTC), so a later tick the same
 *   day continues with the orgs not done yet and is a no-op once all are done. Runs left "running" by a killed
 *   execution are closed as "timed out".
 * - Weekly (Sunday, UTC) the nightly run is a full deal pass: every deal's detail is re-read (deal totals can change
 *   without lastUpdatedOn changing, so the incremental sync misses them) and deals deleted in the CRM are removed.
 */

/** Longer than the function timeout (900 s) plus margin: a lock older than this belongs to a killed execution. */
export const LOCK_TTL_MS = 20 * 60_000;
/** Saved progress older than this is dropped and the org starts over (its deal cursor would be too old to trust). */
export const RESUME_MAX_AGE_MS = 36 * 3_600_000;

/**
 * Before cutover (A9), Vercel still syncs the customers. A sync makes the CRM rotate the company's refresh token and the
 * new one is saved only here, which would break Vercel's sync for that company. So, when SYNC_ORG_ALLOWLIST is set
 * (comma-separated org ids; Jamie 2026-12-15: MeasureSquare's own orgs), only those orgs sync here. Unset = all.
 */
export function orgAllowed(orgId: string, list = process.env.SYNC_ORG_ALLOWLIST): boolean {
  const ids = (list ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return !ids.length || ids.includes(orgId);
}

export type Deps = { store: Store; syncOrgSteps: typeof syncOrgSteps; now: () => number };
const defaults = (): Deps => ({ store: defaultStore(), syncOrgSteps, now: Date.now });

export type OrgJobResult =
  | { orgId: string; status: "ok" | "partial"; resumed: boolean; counts: Record<string, unknown> }
  | { orgId: string; status: "locked" }
  | { orgId: string; status: "error"; error: string };

const orgKey = (orgId: string) => `org:${orgId}`;

/** Sync one org under its lock, resuming saved progress. Never throws (errors are returned and in sync_runs). */
export async function runOrgJob(
  orgId: string,
  opts: { holder: string; tables: string[]; full?: boolean; deadline?: number },
  deps: Deps = defaults(),
): Promise<OrgJobResult> {
  const { store, now } = deps;
  if (!(await store.syncJobs.tryLock(orgId, opts.holder, LOCK_TTL_MS))) return { orgId, status: "locked" };
  try {
    let resume = await store.syncJobs.getState<SyncProgress>(orgKey(orgId));
    if (resume && now() - Date.parse(resume.savedAt) > RESUME_MAX_AGE_MS) resume = null;
    const steps: SyncSteps = {
      tables: opts.tables,
      full: opts.full,
      resume,
      deadline: opts.deadline,
      onProgress: async (p) => {
        await store.syncJobs.setState(orgKey(orgId), p);
        await store.syncJobs.tryLock(orgId, opts.holder, LOCK_TTL_MS); // extend
      },
    };
    const r = await deps.syncOrgSteps(orgId, steps);
    if (r.status === "ok") await store.syncJobs.deleteState(orgKey(orgId));
    return { orgId, status: r.status, resumed: !!resume, counts: r.counts };
  } catch (e) {
    // Saved progress stays: the next run continues after the datasets that did finish.
    return { orgId, status: "error", error: String(e instanceof Error ? e.message : e) };
  } finally {
    await store.syncJobs.unlock(orgId, opts.holder).catch((e) => console.error("[sync] unlock failed", orgId, e));
  }
}

export type NightlyState = { date: string; done: Record<string, string> };
export type NightlyResult = {
  date: string;
  full: boolean;
  closedStale: number;
  orgs: number;
  results: (OrgJobResult | { orgId: string; status: "skipped" })[];
  /** Orgs still to do today (0 = tonight's run is complete). */
  remaining: number;
  stoppedAtDeadline: boolean;
};

/** One nightly tick: continue today's run (UTC date) until done or the deadline. */
export async function runNightly(opts: { holder: string; deadline: number }, deps: Deps = defaults()): Promise<NightlyResult> {
  const { store, now } = deps;
  const today = new Date(now());
  const date = today.toISOString().slice(0, 10);
  const full = today.getUTCDay() === 0;
  const closedStale = await store.syncJobs.closeStaleRuns(new Date(now() - LOCK_TTL_MS));

  const saved = await store.syncJobs.getState<NightlyState>("nightly");
  const state: NightlyState = saved?.date === date ? { date, done: { ...saved.done } } : { date, done: {} };
  const orgs = await store.connections.activeOrgIds();
  const results: NightlyResult["results"] = [];
  let stoppedAtDeadline = false;

  for (const orgId of orgs) {
    if (state.done[orgId]) continue;
    if (!orgAllowed(orgId) || !(await orgSyncs(store, orgId))) {
      state.done[orgId] = "skipped";
      results.push({ orgId, status: "skipped" });
      await store.syncJobs.setState("nightly", state);
      continue;
    }
    if (now() >= opts.deadline) { stoppedAtDeadline = true; break; }
    const r = await runOrgJob(orgId, { holder: opts.holder, tables: await syncTablesForOrg(store, orgId), full, deadline: opts.deadline }, deps);
    results.push(r);
    if (r.status === "partial") { stoppedAtDeadline = true; break; }
    // locked = another sync holds it (a manual refresh, or a killed execution whose lock hasn't expired): left for the
    // next tick. error = recorded in sync_runs; not retried tonight, to go easy on the CRM.
    if (r.status !== "locked") state.done[orgId] = r.status;
    await store.syncJobs.setState("nightly", state);
  }
  await store.syncJobs.setState("nightly", state);
  const remaining = orgs.filter((o) => !state.done[o]).length;
  return { date, full, closedStale, orgs: orgs.length, results, remaining, stoppedAtDeadline };
}
