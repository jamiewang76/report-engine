/**
 * Shared CRM status rules for every report (A7; first used by the Monthly Financial Summary). CRM statuses are free text (swagger: `status: string`, no enum; orgs can
 * customize order statuses via /api/OrderStatuses), so values are matched case- and punctuation-insensitively
 * ("Partially Paid" = "partially_paid" = "PartiallyPaid").
 *
 * Checked against the statuses cached for MeasureSquare's test org (A7, 2026-12-15: scripts/status-check.ts). Any status
 * not listed is NOT counted; reports record it (StatusTally → Notes, report_events params, and a server log line from the
 * runner) so it gets mapped instead of silently dropped.
 */

export const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z]/g, "");

/** Invoices counted as invoiced: approved and later (matches the CRM WIP report: an invoice must be approved). */
/**
 * "Deposit" is a CRM invoice status (Jamie, 2026-12-15): counted like any approved invoice. It does NOT make the invoice a
 * deposit invoice: deposit handling uses only the CRM's isDeposit flag (is_deposit).
 */
export const INVOICE_COUNTED = ["Approved", "Sent", "Viewed", "Billed", "Deposit", "Partial Paid", "Partially Paid", "Paid", "Overdue"];
export const INVOICE_EXCLUDED = ["Draft", "Pending Approval", "Awaiting Approval", "Void", "Voided", "Declined", "Rejected", "Deleted", "Cancelled", "Canceled"];

/** POs counted as committed: approved/issued and later. */
export const PO_COUNTED = ["Approved", "Issued", "Sent", "Viewed", "Ordered", "Partially Received", "Received", "Billed", "Partially Billed", "Partially Paid", "Paid", "Closed", "Completed"];
export const PO_EXCLUDED = ["Draft", "Pending Approval", "Awaiting Approval", "Cancelled", "Canceled", "Void", "Voided", "Declined", "Rejected", "Deleted"];

/** WOs counted as committed: approved and later. */
export const WO_COUNTED = ["Approved", "Sent", "Viewed", "Signed", "Scheduled", "In Progress", "Started", "Completed", "Complete", "Closed", "Invoiced", "Billed"];
export const WO_EXCLUDED = ["Draft", "Pending", "Pending Approval", "Awaiting Approval", "Declined", "Rejected", "Cancelled", "Canceled", "Void", "Voided", "Deleted"];

const set = (xs: string[]) => new Set(xs.map(norm));
const RULES = {
  invoice: { counted: set(INVOICE_COUNTED), excluded: set(INVOICE_EXCLUDED) },
  po: { counted: set(PO_COUNTED), excluded: set(PO_EXCLUDED) },
  wo: { counted: set(WO_COUNTED), excluded: set(WO_EXCLUDED) },
};
export type RecordKind = keyof typeof RULES;

/** "counted" | "excluded" (known, not counted) | "unknown" (not in either list: not counted, reported). */
export function classifyStatus(kind: RecordKind, status: string | null | undefined): "counted" | "excluded" | "unknown" {
  const s = norm(status);
  if (RULES[kind].counted.has(s)) return "counted";
  if (RULES[kind].excluded.has(s) || s === "") return "excluded";
  return "unknown";
}

/** Collects statuses a report met but couldn't classify (not counted), per record kind, with counts. */
export class StatusTally {
  readonly unknown: Record<RecordKind, Map<string, number>> = { invoice: new Map(), po: new Map(), wo: new Map() };
  /** True if the status counts; an unknown status is tallied (and not counted). */
  counts(kind: RecordKind, status: string | null | undefined): boolean {
    const c = classifyStatus(kind, status);
    if (c === "unknown") this.unknown[kind].set(status ?? "", (this.unknown[kind].get(status ?? "") ?? 0) + 1);
    return c === "counted";
  }
  get any() { return (Object.keys(this.unknown) as RecordKind[]).some((k) => this.unknown[k].size > 0); }
  /** { invoice: { "Deposit": 1 }, ... } for report meta (logged with the view event), or null when none. */
  toJSON(): Partial<Record<RecordKind, Record<string, number>>> | null {
    if (!this.any) return null;
    return Object.fromEntries((Object.keys(this.unknown) as RecordKind[]).filter((k) => this.unknown[k].size).map((k) => [k, Object.fromEntries(this.unknown[k])]));
  }
  /** "Invoices: "Deposit" (1); Work orders: …" for the report Notes. */
  describe(): string {
    const label = { invoice: "Invoices", po: "Purchase orders", wo: "Work orders" } as const;
    return (Object.keys(this.unknown) as RecordKind[]).filter((k) => this.unknown[k].size)
      .map((k) => `${label[k]}: ${[...this.unknown[k]].map(([st, n]) => `"${st}" (${n})`).join(", ")}`).join("; ");
  }
}

export const INVOICE_STATUS_NOTE = `Invoices counted: ${INVOICE_COUNTED.join(", ")}. Not counted: draft, pending approval, void/declined and deleted invoices.`;
export const COMMITTED_STATUS_NOTE = `Purchase orders counted: ${PO_COUNTED.join(", ")}. Work orders counted: ${WO_COUNTED.join(", ")}. Not counted: draft, pending, declined, cancelled and deleted orders.`;
