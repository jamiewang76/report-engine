/**
 * Data access needed by the access-control logic. Implemented by the app's Store (src/lib/store: Supabase today,
 * Appwrite PostgreSQL from A4) and by an in-memory fake in tests (memoryStore.ts).
 */
export type EventAction =
  | "view" | "export_xlsx" | "view_empty"
  | "admin_assign" | "admin_revoke" | "admin_config_change" | "admin_export_activity"
  | "admin_audience_change" // built-in report given to every company / back to assigned only (0013)
  // Report Builder (Appwrite PostgreSQL only; db/appwrite/0009_report_templates.sql)
  | "template_create" | "template_update" | "template_delete" | "template_restore"
  | "builder_run" | "builder_export_xlsx" | "builder_export_csv"
  // MeasureSquare reports (B6; db/appwrite/0011_ms_reports.sql)
  | "ms_report_create" | "ms_report_update" | "ms_report_delete";

export type NewEvent = {
  orgId: string | null;
  userId: string;
  userEmail: string | null;
  reportId: string | null;
  action: EventAction;
  params?: Record<string, unknown>;
  rowCount?: number | null;
};

export type ActiveAssignment = { id: number; orgId: string; reportId: string; config: Record<string, unknown> };

export interface AccessStore {
  activeAssignments(orgId: string): Promise<ActiveAssignment[]>;
  /** Built-in report ids given to every company (db/appwrite/0013_every_company_reports.sql; none on Supabase). */
  everyCompanyReports(): Promise<string[]>;
  isListedSuperAdmin(userId: string): Promise<boolean>;
  /** name null = keep the existing name (insert uses the org id as a placeholder). */
  upsertOrganization(orgId: string, name: string | null, now: Date): Promise<void>;
  upsertOrgUser(u: { orgId: string; userId: string; email: string | null; name: string | null }, now: Date): Promise<void>;
  insertEvent(e: NewEvent): Promise<void>;
  hasEventSince(orgId: string, userId: string, action: EventAction, since: Date): Promise<boolean>;
}
