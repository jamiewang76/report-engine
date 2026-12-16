import { cache } from "react";
import type { Session } from "@/lib/auth/session";
import { listUserOrgs } from "@/lib/orgs";
import { isSuperAdmin } from "@/lib/access";
import { store } from "@/lib/store";

/**
 * Per-request memo (React cache: one server render only, never across requests or users) for what the header needs.
 * Pages call preloadHeader(s) first, so these reads run alongside the page's own instead of after them
 * (2026-12-16: each database call costs ~0.24 s from the Appwrite Site). The Super Admin check is still made on
 * every request; it's only shared between the header and the page of the same request.
 */
const userOrgs = cache((userId: string, homeOrgId: string) => listUserOrgs(userId, homeOrgId));
const superAdmin = cache((userId: string, email: string | null, superClaim: boolean) =>
  isSuperAdmin(store(), { userId, email, superClaim } as Session));

export const headerOrgs = (s: Session) => userOrgs(s.userId, s.homeOrgId!);
export const isSuperAdminNow = (s: Session) => superAdmin(s.userId, s.email ?? null, !!s.superClaim);

/** Start the header's reads now (errors surface when the header awaits them). */
export function preloadHeader(s: Session) {
  headerOrgs(s).catch(() => {});
  isSuperAdminNow(s).catch(() => {});
}
