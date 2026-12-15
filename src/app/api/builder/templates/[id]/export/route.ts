import { NextResponse } from "next/server";
import { exportCsv, exportXlsx } from "@/lib/builder/service";
import { deps, guarded, json, queryParams, session } from "@/lib/builder/http";

export const maxDuration = 60;

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** GET ?format=xlsx|csv[&params=<JSON>]: download the report (Excel per the standard) or its matching records (CSV). Logged. */
export const GET = (req: Request, { params }: { params: Promise<{ id: string }> }) => guarded("export", async () => {
  const format = new URL(req.url).searchParams.get("format") ?? "xlsx";
  const id = (await params).id;
  if (format === "csv") {
    const r = await exportCsv(deps(), await session(), id, queryParams(req.url));
    if (r.status !== 200 || typeof r.body !== "string") return json(r);
    return new NextResponse(r.body, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${r.filename}"`, "Cache-Control": "no-store" },
    });
  }
  if (format !== "xlsx") return NextResponse.json({ error: "Use format=xlsx or format=csv." }, { status: 400 });
  const r = await exportXlsx(deps(), await session(), id, queryParams(req.url));
  if (r.status !== 200 || !Buffer.isBuffer(r.body)) return json(r);
  return new NextResponse(new Uint8Array(r.body), {
    headers: { "Content-Type": XLSX, "Content-Disposition": `attachment; filename="${r.filename}"`, "Cache-Control": "no-store" },
  });
});
