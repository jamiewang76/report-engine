/**
 * B5 check on real cached data (read-only): runs each starter report and builds its Excel workbook through the same
 * service the pages use. Prints counts, sheet names, sizes and timings only (no customer data).
 *
 *   STORE=postgres npx tsx --env-file-if-exists=.env.local --tsconfig scripts/tsconfig.json scripts/builder-b5-check.ts <orgId>
 */
import ExcelJS from "exceljs";
import { postgresStore } from "@/lib/store/postgres";
import { exportCsv, exportXlsx, runSaved } from "@/lib/builder/service";
import { STARTERS } from "@/lib/builder/starters";

const orgId = process.argv[2];
if (!orgId) { console.error("usage: builder-b5-check.ts <orgId>"); process.exit(2); }
const store = postgresStore();
const session = { userId: "b5-check-script", orgId, email: null, name: "B5 Check Script", timeZone: "America/Los_Angeles" };

async function main() {
  for (const s of STARTERS) {
    const r = await runSaved({ store }, session, s.id, {});
    const b = r.body as { result?: { status: string; rowCount: number; groups: unknown[]; pivot?: { columns: { label: string }[] } }; ms?: number; error?: string; errors?: string[] };
    if (r.status !== 200 || !b.result) { console.log(`${s.id}: HTTP ${r.status} ${b.error ?? ""} ${(b.errors ?? []).join("; ")}`); continue; }
    const cols = b.result.pivot?.columns.map((c) => c.label) ?? [];
    console.log(`${s.id}: ${b.result.status}, ${b.result.rowCount} records, ${b.result.groups.length} groups, columns [${s.id.includes("aged") ? cols.join(", ") : `${cols.length} months`}], ${b.ms} ms`);
    const x = await exportXlsx({ store }, session, s.id, {});
    if (x.status !== 200) { console.log(`   Excel: HTTP ${x.status}`); continue; }
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body as unknown as ArrayBuffer);
    const rep = wb.getWorksheet("Report")!;
    let formulas = 0, links = 0;
    wb.worksheets.forEach((w) => w.eachRow((row) => row.eachCell((c) => { const v = c.value as { formula?: string; hyperlink?: string } | null; if (v?.formula) formulas++; if (v?.hyperlink) links++; })));
    console.log(`   Excel ${x.filename?.replace(/_[^_]+_/, "_<company>_")}: ${(x.body as Buffer).length} bytes, sheets ${wb.worksheets.map((w) => w.name).join("/")}, title "${rep.getCell("A1").value}", ${formulas} SUBTOTAL formulas, ${links} CRM links`);
    const c = await exportCsv({ store }, session, s.id, {});
    console.log(`   CSV: HTTP ${c.status}, ${typeof c.body === "string" ? c.body.split("\r\n").length - 2 : 0} rows`);
  }
}
main().then(() => process.exit(0), (e) => { console.error(String(e?.stack ?? e)); process.exit(1); });
