import type { TemplateRow } from "@/lib/store/types";

/**
 * Report Builder template visibility (spec "Who and access"). Pure rules; the Postgres store's queries apply the same
 * rules in SQL (src/lib/store/postgres.ts, templates) and the B3 routes use these for their 403/404 decisions.
 *
 * - Templates belong to one org and are never visible outside it.
 * - "Shared with my company" ('org', the default): everyone in the org can see, run and duplicate it.
 * - "Only me" ('private'): only the creator sees it.
 * - Only the creator edits or deletes. Deleted templates are invisible (a Super Admin can restore them).
 */
export type Viewer = { orgId: string; userId: string };
type T = Pick<TemplateRow, "org_id" | "created_by" | "visibility" | "deleted_at">;

export const canView = (t: T, v: Viewer) =>
  !!v.orgId && t.org_id === v.orgId && t.deleted_at == null && (t.visibility === "org" || t.created_by === v.userId);
export const canEdit = (t: T, v: Viewer) => canView(t, v) && t.created_by === v.userId;
export const canDelete = canEdit;
export const canDuplicate = canView;
