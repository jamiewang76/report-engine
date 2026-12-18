import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { store } from "@/lib/store";

/** Settings a user may change for themselves, and the values each takes. */
const ALLOWED: Record<string, (v: unknown) => boolean> = {
  "welcome.dismissed": (v) => typeof v === "boolean",
};

/** POST { key, value }: save one of the signed-in user's own settings, for their current company only. */
export async function POST(req: NextRequest) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  const b = (await req.json().catch(() => null)) as { key?: unknown; value?: unknown } | null;
  const key = typeof b?.key === "string" ? b.key : "";
  if (!ALLOWED[key]?.(b?.value)) return NextResponse.json({ error: "Unknown setting" }, { status: 400 });
  await store().prefs.set(s.orgId, s.userId, key, b!.value);
  return NextResponse.json({ ok: true });
}
