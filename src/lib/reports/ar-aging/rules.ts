/**
 * A/R Aging's per-invoice rules, shared by the built-in report (build.ts) and the Report Builder's A/R fields
 * (src/lib/builder/catalog.ts), so both compute every figure the same way. Pure: no network, database or clock.
 */
import { daysBetween, isoDate, roundMoney, subMoney } from "../format";

export const BUCKETS = ["Current", "1–30", "31–60", "61–90", "90+"] as const;
export type Bucket = (typeof BUCKETS)[number];
export const PRIORITIES = ["High", "Medium", "Low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export function bucketFor(daysPastDue: number): Bucket {
  if (daysPastDue <= 0) return "Current";
  if (daysPastDue <= 30) return "1–30";
  if (daysPastDue <= 60) return "31–60";
  if (daysPastDue <= 90) return "61–90";
  return "90+";
}

/** High: 60+ days past due OR open balance ≥ threshold. Medium: 1–59 days. Low: current. */
export function priorityFor(daysPastDue: number, openBalance: number, threshold: number | null | undefined): Priority {
  if (daysPastDue >= 60 || (threshold != null && openBalance >= threshold)) return "High";
  if (daysPastDue >= 1) return "Medium";
  return "Low";
}

/**
 * The CRM API has no payment-term field on invoices, so Terms is derived from the dates when not cached:
 * due date − invoice date = 0 → "Due on receipt", N days → "Net N".
 */
export function termsFor(term: string | null | undefined, invoiceDate: string | null, dueDate: string | null): string | null {
  if (term) return term;
  if (!invoiceDate || !dueDate) return null;
  const days = daysBetween(invoiceDate, dueDate);
  if (days < 0) return null;
  return days === 0 ? "Due on receipt" : `Net ${days}`;
}

export type ArInvoiceAmounts = {
  amount?: unknown; paid_amount?: unknown; credit_applied?: unknown; retainage_amount?: unknown;
  invoice_date?: unknown; due_date?: unknown;
};

export type ArFigures = {
  amount: number; paid: number; credits: number;
  /** Amount − Paid − Credits: everything still owed, retainage included. */
  totalOpen: number;
  /** Unpaid retainage: payments apply to the non-retainage portion first. */
  retainageHeld: number;
  /** Collectible now: Total Open − Retainage Held. */
  openBalance: number;
  invoiceDate: string | null; dueDate: string | null;
  /** As-of date − Due Date (Invoice Date if no due date; 0 if neither). Zero or negative = not yet due. */
  daysPastDue: number;
  bucket: Bucket;
};

/** Every A/R figure for one invoice, or null when nothing is receivable (paid, credited, or a credit invoice). */
export function arFigures(i: ArInvoiceAmounts, asOf: string): ArFigures | null {
  const amount = roundMoney(i.amount);
  const paid = roundMoney(i.paid_amount);
  const credits = roundMoney(i.credit_applied);
  const totalOpen = subMoney(amount, paid, credits);
  if (totalOpen <= 0) return null;
  const retainageHeld = roundMoney(Math.min(Math.max(roundMoney(i.retainage_amount), 0), totalOpen));
  const openBalance = subMoney(totalOpen, retainageHeld);
  const dueDate = isoDate(i.due_date);
  const invoiceDate = isoDate(i.invoice_date);
  const daysPastDue = daysBetween(dueDate ?? invoiceDate ?? asOf, asOf);
  return { amount, paid, credits, totalOpen, retainageHeld, openBalance, invoiceDate, dueDate, daysPastDue, bucket: bucketFor(daysPastDue) };
}
