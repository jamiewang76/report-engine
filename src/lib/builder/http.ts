import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { store } from "@/lib/store";
import type { Deps, Reply } from "./service";

/** Shared glue for the /api/builder routes: session + store in, JSON out, never cached, errors logged server-side. */
export const deps = (): Deps => ({ store: store() });
export const session = getSession;

export function json(r: Reply): NextResponse {
  return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}

export async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? b : {};
  } catch {
    return {};
  }
}

/** Runtime values ("Ask when running") for GET downloads: ?params=<JSON object>. */
export function queryParams(url: string): unknown {
  const raw = new URL(url).searchParams.get("params");
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return { __invalid__: true }; }
}

export async function guarded(name: string, fn: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await fn();
  } catch (e) {
    console.error(`[builder] ${name}`, e);
    return NextResponse.json({ error: "Something went wrong running the report. Please try again." }, { status: 500 });
  }
}
