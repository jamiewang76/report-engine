/**
 * A7: which CRM statuses an org's cached records have, how the shared status rules classify them, and the Monthly
 * Financial Summary per month for the given years. Read-only (cache + access tables; no CRM calls, nothing logged).
 *
 *   STORE=postgres npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/status-check.ts <orgId> <YYYY-MM-DD> <year,year> [--json out.json]
 *
 * Prints status names with counts and monthly totals only, never individual records. Run before and after a mapping
 * change with --json and compare the two files for the before/after table.
 */
import fs from "node:fs";
import { classifyStatus, type RecordKind } from "@/lib/reports/statuses";
import { store } from "@/lib/store";
import { getReport } from "@/lib/reports/registry";
import { runReport } from "@/lib/reports/runner";
import { validateConfig } from "@/lib/reports/schema";
import type { Session } from "@/lib/auth/session";

const [orgId, date, yearsArg] = process.argv.slice(2);
const out = process.argv.includes("--json") ? process.argv[process.argv.indexOf("--json") + 1] : null;
if (!orgId || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || !yearsArg) {
  console.error("usage: status-check.ts <orgId> <YYYY-MM-DD> <year,year> [--json out.json]");
  process.exit(2);
}

async function main() {
  const s = store();
  const result: Record<string, unknown> = { orgId: orgId.slice(0, 8), asOf: date, statuses: {}, months: {} };

  const tables: [RecordKind, "invoices" | "purchase_orders" | "work_orders"][] = [["invoice", "invoices"], ["po", "purchase_orders"], ["wo", "work_orders"]];
  for (const [kind, table] of tables) {
    const rows = await s.cache(orgId).selectAll<{ status: string | null }>(table, "status");
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.status ?? "(none)", (counts.get(r.status ?? "(none)") ?? 0) + 1);
    const list = [...counts].sort((a, b) => b[1] - a[1]).map(([st, n]) => ({ status: st, n, rule: classifyStatus(kind, st === "(none)" ? null : st) }));
    (result.statuses as Record<string, unknown>)[kind] = list;
    console.log(`\n${table} (${rows.length}):`);
    for (const x of list) console.log(`  ${x.rule.padEnd(8)} ${String(x.n).padStart(5)}  ${x.status}`);
  }

  const report = getReport("financial-summary")!;
  const assigned = (await s.activeAssignments(orgId)).find((a) => a.reportId === report.id);
  const cfg = validateConfig(report.configSchema, assigned?.config ?? {});
  if (!cfg.ok) throw new Error("config invalid");
  console.log(`\nMonthly Financial Summary (${assigned ? "assigned config" : "default config"}), as of ${date}:`);
  const session: Session = { userId: "status-check", orgId, homeOrgId: orgId, email: null, name: "Status Check", timeZone: "America/Los_Angeles" };
  for (const year of yearsArg.split(",")) {
    const run = await runReport({ report, session, config: cfg.value, params: { year, period: "month" }, now: new Date(`${date}T20:00:00Z`) });
    if (run.state !== "ready") { console.log(`  ${year}: ${run.state}`); continue; }
    const main = run.result.main as { rows: Record<string, unknown>[]; totals?: Record<string, unknown> };
    const keys = Object.keys(main.totals ?? {}).filter((k) => typeof main.totals![k] === "number");
    const months = main.rows.map((r) => ({ period: r.period, ...Object.fromEntries(keys.map((k) => [k, r[k]])) }));
    (result.months as Record<string, unknown>)[year] = { months, total: Object.fromEntries(keys.map((k) => [k, main.totals![k]])), unrecognized: (run.result.meta.params as Record<string, unknown>).unrecognizedStatuses ?? null };
    console.log(`  ${year}: ${keys.join(" | ")}`);
    for (const m of months) console.log(`    ${String(m.period).padEnd(10)} ${keys.map((k) => String((m as Record<string, unknown>)[k] ?? "")).join(" | ")}`);
    console.log(`    TOTAL      ${keys.map((k) => String(main.totals![k])).join(" | ")}`);
    console.log(`    unrecognized: ${JSON.stringify((run.result.meta.params as Record<string, unknown>).unrecognizedStatuses ?? "none")}`);
  }
  if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2));
}

main().then(() => process.exit(0), (e) => { console.error("FAILED:", e?.message ?? e); process.exit(1); });
