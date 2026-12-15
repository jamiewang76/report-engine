import { NextResponse } from "next/server";
import { exportUnsaved } from "@/lib/builder/service";
import { body, deps, guarded, json, session } from "@/lib/builder/http";

export const maxDuration = 60;

const TYPE = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv; charset=utf-8" } as const;

/** POST ?format=xlsx|csv { name, description, definition, params }: download what the builder shows, saved or not. Logged. */
export const POST = (req: Request) => guarded("export-unsaved", async () => {
  const format = new URL(req.url).searchParams.get("format") ?? "xlsx";
  if (format !== "xlsx" && format !== "csv") return NextResponse.json({ error: "Use format=xlsx or format=csv." }, { status: 400 });
  const r = await exportUnsaved(deps(), await session(), await body(req), format);
  if (r.status !== 200 || !(typeof r.body === "string" || Buffer.isBuffer(r.body))) return json(r);
  return new NextResponse(typeof r.body === "string" ? r.body : new Uint8Array(r.body), {
    headers: { "Content-Type": TYPE[format], "Content-Disposition": `attachment; filename="${r.filename}"`, "Cache-Control": "no-store" },
  });
});
