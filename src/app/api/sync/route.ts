import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";

/**
 * Cutover to Appwrite (2026-12-15): this deployment no longer syncs. Every sync rotates the company's CRM refresh
 * token and stores the new one only where it ran, so from now on only Appwrite (the re-sync function) syncs.
 * GET was the Vercel cron (removed from vercel.json); POST was "Refresh data now".
 */
const moved = () =>
  NextResponse.json({ error: "Report Engine is moving to its new home. Data syncing is paused here for a few minutes." }, { status: 503 });

export async function GET() {
  return moved();
}

export async function POST() {
  if (!(await getSession())) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  return moved();
}
