/**
 * A2/A8 equivalence check: run the built reports for ONE org at a fixed date and print a fingerprint of each result.
 * Read-only (cache + access tables only; no CRM calls, no writes, nothing logged to report_events).
 *
 *   npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/compare-reports.ts <orgId> <YYYY-MM-DD>
 *
 * Run it on two versions of the code (e.g. main and this branch, or STORE=supabase vs STORE=postgres) and compare:
 * identical fingerprints = identical report output. Prints totals and row counts, never individual records.
 */
import crypto from "node:crypto";
import { REPORTS } from "@/lib/reports/registry";
import { runReport } from "@/lib/reports/runner";
import { validateConfig } from "@/lib/reports/schema";
import type { Session } from "@/lib/auth/session";

const [orgId, date] = process.argv.slice(2);
if (!orgId || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
  console.error("usage: compare-reports.ts <orgId> <YYYY-MM-DD>");
  process.exit(2);
}

// Fixed clock and identity, so only the data and the code can change the output.
const now = new Date(`${date}T20:00:00Z`);
const session: Session = { userId: "compare-script", orgId, homeOrgId: orgId, email: null, name: "Compare Script", timeZone: "America/Los_Angeles" };

const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])]))
  : v;

async function main() {
  console.log(`org ${orgId}, as of ${date}, STORE=${process.env.STORE || "supabase"}`);
  for (const report of REPORTS.filter((r) => r.build && r.load)) {
    const cfg = validateConfig(report.configSchema, {});
    if (!cfg.ok) throw new Error(`${report.id}: default config invalid`);
    const run = await runReport({ report, session, config: cfg.value, params: {}, now });
    if (run.state !== "ready") {
      console.log(`${report.id.padEnd(20)} ${run.state}`);
      continue;
    }
    const { header, ...body } = run.result; // header carries "data as of"; compared separately
    const fp = crypto.createHash("sha256").update(JSON.stringify(stable(body))).digest("hex").slice(0, 16);
    const totals = JSON.stringify(stable(body.totals ?? {})).slice(0, 300);
    console.log(`${report.id.padEnd(20)} rows=${String(run.result.rowCount).padEnd(6)} fp=${fp} dataAsOf=${header.dataAsOf}`);
    console.log(`${"".padEnd(20)} totals=${totals}`);
  }
}

main().catch((e) => {
  console.error("FAILED:", e?.message ?? e);
  process.exitCode = 1;
});
