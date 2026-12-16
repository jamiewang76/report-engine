import type { ReportModule } from "./types";
import { arAging } from "./ar-aging";
import { financialSummary } from "./financial-summary";

/**
 * Report catalog: one entry per folder under src/lib/reports/<report-id>/ (docs/report-standard.md §2).
 * Only "live" reports can be assigned to customers; "draft" reports appear only in the admin console;
 * "retired" reports are hidden and their assignments stop working.
 * The unbuilt drafts Bid Timing, Sales Forecast and WIP by Stage were removed 2026-12-15 (Jamie).
 */
export const REPORTS: readonly ReportModule<any>[] = [arAging, financialSummary];

export const getReport = (id: string): ReportModule<any> | undefined => REPORTS.find((r) => r.id === id);

export type { ReportModule, ReportStatus } from "./types";
