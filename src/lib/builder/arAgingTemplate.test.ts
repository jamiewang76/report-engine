import { describe, expect, it } from "vitest";
import { build, type ArInvoice } from "@/lib/reports/ar-aging/build";
import { definition } from "@/lib/reports/ar-aging/definition";
import { AS_OF, INVOICES, ORG } from "@/lib/reports/ar-aging/fixtures/invoices";
import { parseFilters } from "@/lib/reports/filters";
import type { GroupedResult } from "@/lib/reports/types";
import { AR_AGING_TEMPLATE } from "./arAgingTemplate";
import { runTemplate } from "./engine";
import { validateTemplate } from "./template";

/**
 * The A/R Aging builder template (MP Flooring's MeasureSquare report) must match the built-in A/R Aging report with
 * its default settings, to the cent, on the same invoices: every bucket, subtotal, grand total and detail figure.
 */

/** Invoices as cached (the builder reads the cache rows) and their jobs (the builder joins the Job by deal id). */
const ROWS = INVOICES.map(({ owner_name: _o, ...i }) => i);
const JOBS = [...new Map(INVOICES.filter((i) => i.deal_id).map((i) => [i.deal_id, {
  org_id: i.org_id, id: i.deal_id, job_number: i.job_number, name: i.deal_name, account_name: i.account_name, owner_name: i.owner_name,
}])).values()];

const BUCKET_IDS = ["current", "d1_30", "d31_60", "d61_90", "d90p", "retainage", "total"] as const;
const n = (x: unknown) => (x == null ? 0 : Number(x));

function runBoth(invoices: ArInvoice[] = INVOICES, params: Record<string, unknown> = {}) {
  const v = validateTemplate(AR_AGING_TEMPLATE);
  if (!v.ok) throw new Error(v.errors.join("; "));
  const rows = invoices.map(({ owner_name: _o, ...i }) => i);
  const builder = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows, jobs: JOBS, asOf: AS_OF, params });
  if (builder.status !== "ok") throw new Error(builder.status);
  const builtIn = build({
    data: { orgId: ORG, invoices }, filters: parseFilters(definition.filters, {}, AS_OF), config: {},
    asOf: AS_OF, grouping: definition.groupings[0], timeZone: "America/Los_Angeles",
  });
  return { builder, builtIn, main: builtIn.main as GroupedResult };
}

describe("A/R Aging rebuilt in the Report Builder", () => {
  it("is a valid template", () => {
    const v = validateTemplate(AR_AGING_TEMPLATE);
    expect(v.ok ? [] : v.errors).toEqual([]);
  });

  it("grand totals match the built-in report to the cent", () => {
    const { builder, main } = runBoth();
    for (const id of BUCKET_IDS) expect([id, n(builder.totals[id])]).toEqual([id, n(main.grandTotal[id])]);
    expect(n(builder.totals.total)).toBe(55251); // hand-calculated in fixtures/invoices.ts (deposit INV-1006 included)
  });

  it("same invoices, same customers in the same order, same subtotals and counts", () => {
    const { builder, builtIn, main } = runBoth();
    expect(builder.rowCount).toBe(builtIn.rowCount);
    expect(builder.groups.map((g) => [g.label, g.count, ...BUCKET_IDS.map((id) => n(g.values[id]))]))
      .toEqual(main.groups.map((g) => [g.label, g.count, ...BUCKET_IDS.map((id) => n(g.subtotal[id]))]));
  });

  it("every detail figure matches (days, bucket, terms, open balance, retainage, priority)", () => {
    const { builder, builtIn } = runBoth();
    const detail = (builtIn.detail?.rows ?? []) as Record<string, unknown>[];
    expect(detail.length).toBeGreaterThan(0);
    expect(detail.length).toBe(builder.rows.length);
    const byNumber = new Map(builder.rows.map((r) => [r.number, r]));
    for (const d of detail) {
      const b = byNumber.get(d.number)!;
      expect([d.number, b.ar_days_past_due, b.ar_bucket, b.ar_terms, n(b.ar_open_balance), n(b.ar_retainage_held), b.ar_priority, b.ar_customer])
        .toEqual([d.number, d.daysPastDue, d.bucket, d.terms, n(d.openBalance), n(d.retainageHeld), d.priority, d.customer]);
    }
  });

  it("another company's invoices are never included; paid, credited and credit invoices are left out", () => {
    const { builder } = runBoth();
    const numbers = builder.rows.map((r) => r.number);
    expect(numbers).not.toContain("INV-9001");
    for (const gone of ["INV-1004", "INV-1009", "INV-1010"]) expect(numbers).not.toContain(gone);
  });

  it("an invoice without its own customer takes its job's company, as A/R Aging does", () => {
    const one = { ...INVOICES[0], id: "t1", number: "T-1", account_name: null };
    const { builder } = runBoth([one]);
    expect(builder.groups.map((g) => g.label)).toEqual([INVOICES[0].account_name]);
  });

  it("empty data: no groups, zero totals", () => {
    const { builder, main } = runBoth([]);
    expect(builder.rowCount).toBe(0);
    expect(main.groups).toEqual([]);
    expect(n(builder.totals.total)).toBe(0);
  });

  it("asks for Customer/GC, Job and Owner when running", () => {
    expect(AR_AGING_TEMPLATE.filters.filter((f) => f.ask).map((f) => f.label)).toEqual(["Customer/GC", "Job", "Owner"]);
    const { builder } = runBoth(INVOICES, { 1: ["Cedar Homes"] });
    expect(builder.groups.map((g) => g.label)).toEqual(["Cedar Homes"]);
  });
});
