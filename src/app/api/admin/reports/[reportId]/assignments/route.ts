import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdminApi } from "@/lib/admin/guard";
import { AdminError, assignReports, reportName, revokeReport } from "@/lib/admin/data";
import { resolveOrgForAdmin } from "@/lib/admin/orgLookup";
import { env } from "@/lib/env";

/**
 * POST (form) from Admin → MeasureSquare reports: `op` assign | revoke, `orgId`. Works for built-in and MeasureSquare
 * reports. Super Admin only (re-checked here). The company is resolved server-side (app, else CRM), never trusted from
 * the form beyond its id. Built-in reports are assigned with default settings (change them on the company's page).
 * Redirects back to the report's card with ?ok= or ?error=.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ reportId: string }> }) {
  const guard = await requireSuperAdminApi();
  if (guard instanceof NextResponse) return guard;
  const { reportId } = await params;
  const back = (key: "ok" | "error", msg: string) =>
    NextResponse.redirect(`${env.appUrl}/admin/ms-reports?${key}=${encodeURIComponent(msg)}#${encodeURIComponent(reportId)}`, 303);

  const form = await req.formData();
  const op = String(form.get("op") ?? "");
  const orgId = String(form.get("orgId") ?? "").trim();
  if (!/^\d{1,30}$/.test(orgId)) return back("error", "Choose a company");
  try {
    const found = await resolveOrgForAdmin(guard, orgId);
    if (!found) return back("error", "Company not found");
    const name = await reportName(reportId);
    if (op === "assign") {
      const { done, failed } = await assignReports(guard, found.org, [reportId]);
      return done.length ? back("ok", `${name}: assigned to ${found.org.name}`) : back("error", failed.join("; ") || "Not assigned");
    }
    if (op === "revoke") {
      await revokeReport(guard, orgId, reportId);
      return back("ok", `${name}: revoked from ${found.org.name}`);
    }
    return back("error", "Unknown action");
  } catch (e) {
    if (e instanceof AdminError) return back("error", e.message);
    console.error("[admin] report assignments", op, orgId, reportId, e);
    return back("error", "Something went wrong");
  }
}
