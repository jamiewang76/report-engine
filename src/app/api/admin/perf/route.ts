import { NextResponse } from "next/server";
import { requireSuperAdminApi } from "@/lib/admin/guard";
import { dbProbe } from "@/lib/store/postgres";

export const dynamic = "force-dynamic";

/** Super Admin only: database timings from this server (see dbProbe). No customer data. */
export async function GET() {
  const guard = await requireSuperAdminApi();
  if (guard instanceof NextResponse) return guard;
  if (process.env.STORE !== "postgres") return NextResponse.json({ error: "STORE is not postgres" }, { status: 400 });
  return NextResponse.json(await dbProbe());
}
