import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { adminCreateMs, adminListMs } from "@/lib/builder/msReports";
import { store } from "@/lib/store";

export const dynamic = "force-dynamic";

/** GET: every MeasureSquare report (B6). POST (JSON {name, description?, definition, audience?, status?}): create one. Super Admins only. */
export async function GET() {
  const r = await adminListMs(store(), await getSession());
  return NextResponse.json(r.body, { status: r.status });
}

export async function POST(req: NextRequest) {
  const input = await req.json().catch(() => ({}));
  const r = await adminCreateMs(store(), await getSession(), input);
  return NextResponse.json(r.body, { status: r.status });
}
