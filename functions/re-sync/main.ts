/**
 * Appwrite Function `re-sync` (A6). Bundled by `npm run appwrite:deploy-sync` into one file (no node_modules needed).
 *
 * - Scheduled (x-appwrite-trigger: schedule, cron `17 9-14 * * *` UTC): the nightly sync. The 09:17 tick starts the
 *   day's run; later ticks continue it if it was cut off and are no-ops once it's complete.
 * - Execution (async, server API key only; execute permission is empty, so no browser can call it):
 *     { "orgId": "...", "includeDrafts": false }   "Sync CRM data" for one org (sent by the Site's POST /api/sync)
 *     { "mode": "nightly", "budgetSeconds": 30 }    a nightly tick by hand (budget: forced-timeout acceptance test)
 * SYNC_ORG_ALLOWLIST (comma-separated org ids) limits both to those orgs until cutover (see orgAllowed).
 *
 * Logs ids, statuses and counts only (no customer data, no tokens).
 */
import { syncTablesForOrg } from "@/lib/access";
import { store } from "@/lib/store";
import { orgAllowed, runNightly, runOrgJob } from "@/lib/syncJobs";

/** Function timeout is 900 s. No new dataset starts after this budget, leaving time for the one in progress. */
const BUDGET_MS = 660_000;

type Ctx = {
  req: { headers: Record<string, string | undefined>; bodyText?: string; body?: unknown };
  res: { json: (body: unknown, status?: number) => unknown };
  log: (m: unknown) => void;
  error: (m: unknown) => void;
};

function body(req: Ctx["req"]): Record<string, unknown> {
  if (req.body && typeof req.body === "object") return req.body as Record<string, unknown>;
  const text = req.bodyText ?? (typeof req.body === "string" ? req.body : "");
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export default async function main({ req, res, log, error }: Ctx) {
  const started = Date.now();
  const holder = `fn:${req.headers["x-appwrite-execution-id"] ?? started}`;
  const trigger = req.headers["x-appwrite-trigger"] ?? "http";
  try {
    if (process.env.STORE !== "postgres") throw new Error("re-sync needs STORE=postgres");
    const b = body(req);
    if (trigger === "schedule" || b.mode === "nightly") {
      const budget = typeof b.budgetSeconds === "number" && b.budgetSeconds > 0 ? Math.min(b.budgetSeconds * 1000, BUDGET_MS) : BUDGET_MS;
      const r = await runNightly({ holder, deadline: started + budget });
      log(JSON.stringify({ trigger, ms: Date.now() - started, ...r }));
      return res.json(r);
    }
    if (typeof b.orgId === "string" && b.orgId) {
      if (!orgAllowed(b.orgId)) {
        log(JSON.stringify({ trigger, orgId: b.orgId, status: "not_allowed" }));
        return res.json({ orgId: b.orgId, status: "not_allowed" }, 403);
      }
      const tables = await syncTablesForOrg(store(), b.orgId, { includeDrafts: b.includeDrafts === true });
      const r = await runOrgJob(b.orgId, { holder, tables, deadline: started + BUDGET_MS });
      log(JSON.stringify({ trigger, ms: Date.now() - started, ...r }));
      if (r.status === "error") error(`org ${b.orgId}: ${r.error}`);
      return res.json(r);
    }
    return res.json({ error: "Nothing to do: send { orgId } or { mode: 'nightly' }" }, 400);
  } catch (e) {
    error(String(e instanceof Error ? e.stack ?? e.message : e));
    return res.json({ error: "sync failed" }, 500);
  }
}
