import type { TemplateRow } from "@/lib/store/types";
import { SCHEMA_VERSION } from "./template";

/**
 * Starter reports: read-only Report Builder templates every org sees on its homepage under "Reports" (spec "Starter
 * templates"). They live in code, not in report_templates, so every org gets the current version and none can edit
 * them; users open, export, or save their own copy. Ids start with "starter-" (stored templates use UUIDs).
 */

export const STARTER_PREFIX = "starter-";
export const isStarterId = (id: string) => id.startsWith(STARTER_PREFIX);

type Starter = { id: string; name: string; description: string; definition: Record<string, unknown> };

// Emptied 2026-12-15 (Jamie: the three starters weren't good enough). The mechanism stays for future ones; copies
// customers already made from them are their own reports and are unaffected.
export const STARTERS: Starter[] = [];

/** A starter in the shape of a stored template row for one org (never written to the database). */
export function starterRow(id: string, orgId: string): TemplateRow | null {
  const s = STARTERS.find((x) => x.id === id);
  if (!s) return null;
  return {
    id: s.id, org_id: orgId, created_by: "system", created_by_name: "MeasureSquare", name: s.name, description: s.description,
    visibility: "org", definition: s.definition, schema_version: SCHEMA_VERSION,
    created_at: "2026-12-14T00:00:00Z", updated_at: "2026-12-14T00:00:00Z", deleted_at: null, deleted_by: null, last_run_at: null, run_count: 0,
  };
}
