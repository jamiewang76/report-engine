/**
 * Runs one saved builder report on real cached data and checks that, when grouped and split into columns, every
 * record carries its column and the records add up to each group's cells. Prints counts only (no customer data).
 *   STORE=postgres npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/builder-pivot-check.ts <orgId> <userId> <templateId>
 */
import { postgresStore } from "@/lib/store/postgres";
import { exportUnsaved, getTemplate, runSaved } from "@/lib/builder/service";

const [orgId, userId, id] = process.argv.slice(2);
const store = postgresStore();
const session = { userId, orgId, email: null, name: "Pivot Check Script", timeZone: "America/Los_Angeles" };
type G = { key: string; count: number; cells?: Record<string, Record<string, number>>; children: G[] };

async function main() {
  const r = await runSaved({ store }, session, id, {});
  const res = (r.body as { result: { status: string; rowCount: number; groups: G[]; preview: Record<string, unknown>[]; pivot?: { columns: { key: string }[] }; values: { id: string }[] } }).result;
  console.log(`HTTP ${r.status}, ${res.status}, ${res.rowCount} records, ${res.groups.length} groups, ${res.pivot?.columns.length ?? 0} columns, ${res.preview.length} records in preview`);
  const withCol = res.preview.filter((x) => typeof x.__p === "string" && x.__v).length;
  console.log(`preview records with their column + values: ${withCol}/${res.preview.length}`);
  let ok = 0, bad = 0;
  const v0 = res.values[0].id;
  for (const g of res.groups) {
    const recs = res.preview.filter((x) => (x.__g as string[])[0] === g.key);
    if (recs.length < g.count) continue; // not all in the preview
    for (const c of res.pivot!.columns) {
      const sum = recs.filter((x) => x.__p === c.key).reduce((a, x) => a + Number((x.__v as Record<string, number>)[v0] ?? 0), 0);
      if (Math.abs(sum - Number(g.cells?.[c.key]?.[v0] ?? 0)) < 1e-9) ok++; else bad++;
    }
  }
  console.log(`group × column cells reconciled to their records: ${ok} match, ${bad} differ`);
  const t = (await getTemplate({ store }, session, id)).body as { template: { name: string; definition: unknown } };
  const x = await exportUnsaved({ store }, session, { name: t.template.name, definition: t.template.definition }, "xlsx");
  console.log(`unsaved Excel export: HTTP ${x.status}, ${(x.body as Buffer).length} bytes`);
}
main().then(() => process.exit(0), (e) => { console.error(String(e?.stack ?? e)); process.exit(1); });
