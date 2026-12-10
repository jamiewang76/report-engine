import { store } from "@/lib/store";
import type { CrmOrg } from "@/lib/crm/orgs";

/**
 * Orgs this user belongs to, as the CRM reported at sign-in (stored on their sign-in connection row).
 * Falls back to the orgs they have connected in this app. Never selects refresh_token_enc.
 */
export async function listUserOrgs(userId: string, homeOrgId: string): Promise<CrmOrg[]> {
  const home = await store().connections.userOrgs(userId, homeOrgId).catch(() => null); // as before: fall back on error
  if (home?.length) return home;
  return (await store().connections.activeForUser(userId)).map((r) => ({ id: r.org_id, name: r.org_name ?? r.org_id }));
}

export type DataStatus = {
  lastRefreshedAt: string | null; // finished_at of the latest successful sync
  running: boolean; // a sync started in the last 15 minutes is still running
  lastError: string | null; // set if the most recent sync failed
};

export async function dataStatus(orgId: string): Promise<DataStatus> {
  if (!orgId) throw new Error("orgId required");
  // As before A2, a lookup error reads as "no data yet" rather than failing the page.
  const [lastOk, last] = await Promise.all([
    store().syncRuns.lastOkFinishedAt(orgId).catch(() => null),
    store().syncRuns.latest(orgId).catch(() => null),
  ]);
  const recent = last && Date.now() - new Date(last.started_at).getTime() < 15 * 60_000;
  return {
    lastRefreshedAt: lastOk,
    running: Boolean(recent && last.status === "running"),
    lastError: last?.status === "error" ? "The last refresh failed." : null,
  };
}
