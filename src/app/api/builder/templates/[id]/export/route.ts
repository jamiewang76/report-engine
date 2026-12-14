import { NextResponse } from "next/server";
import { exportCsv } from "@/lib/builder/service";
import { deps, guarded, json, queryParams, session } from "@/lib/builder/http";

export const maxDuration = 30;

/** GET ?format=csv[&params=<JSON>]: download the matching records. (Excel: B5.) Logged. */
export const GET = (req: Request, { params }: { params: Promise<{ id: string }> }) => guarded("export", async () => {
  const format = new URL(req.url).searchParams.get("format") ?? "csv";
  if (format !== "csv") return NextResponse.json({ error: "Excel export is coming soon; use format=csv." }, { status: 400 });
  const r = await exportCsv(deps(), await session(), (await params).id, queryParams(req.url));
  if (r.status !== 200 || typeof r.body !== "string") return json(r);
  return new NextResponse(r.body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${r.filename}"`, "Cache-Control": "no-store" },
  });
});
