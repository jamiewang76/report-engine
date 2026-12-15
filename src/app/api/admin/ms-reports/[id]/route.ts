import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { adminDeleteMs, adminGetMs, adminUpdateMs } from "@/lib/builder/msReports";
import { store } from "@/lib/store";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** One MeasureSquare report (B6). JSON: GET, PUT (from the builder), DELETE. Super Admins only (checked in msReports). */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const r = await adminGetMs(store(), await getSession(), (await params).id);
  return NextResponse.json(r.body, { status: r.status });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const input = await req.json().catch(() => ({}));
  const r = await adminUpdateMs(store(), await getSession(), (await params).id, input);
  return NextResponse.json(r.body, { status: r.status });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const r = await adminDeleteMs(store(), await getSession(), (await params).id);
  return NextResponse.json(r.body, { status: r.status });
}

/**
 * POST (form) from Admin → MeasureSquare reports. Field `op`: publish | unpublish | everyone | selected | delete.
 * Redirects back with ?ok= or ?error=.
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const back = (q: string) => NextResponse.redirect(`${env.appUrl}/admin/ms-reports?${q}#${id}`, 303);
  const op = String((await req.formData()).get("op") ?? "");
  const s = await getSession();
  const patch = { publish: { status: "live" }, unpublish: { status: "draft" }, everyone: { audience: "all" }, selected: { audience: "selected" } }[op];
  const r = op === "delete" ? await adminDeleteMs(store(), s, id) : patch ? await adminUpdateMs(store(), s, id, patch) : { status: 400, body: { error: "Unknown action" } };
  if (r.status === 401 || r.status === 403) return NextResponse.json(r.body, { status: r.status });
  if (r.status !== 200) return back(`error=${encodeURIComponent((r.body as { error?: string }).error ?? "Something went wrong")}`);
  const done = { publish: "Published: customers it's given to can see it", unpublish: "Back to draft: customers no longer see it", everyone: "Now given to every company", selected: "Now only for companies it's assigned to", delete: "Deleted" }[op];
  return back(`ok=${encodeURIComponent(done!)}`);
}
