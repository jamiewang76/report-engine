import { runSaved } from "@/lib/builder/service";
import { body, deps, guarded, json, session } from "@/lib/builder/http";

export const maxDuration = 30;

/** POST { params }: run a saved template on the latest data ("Ask when running" answers in params). Logged. */
export const POST = (req: Request, { params }: { params: Promise<{ id: string }> }) =>
  guarded("run", async () => json(await runSaved(deps(), await session(), (await params).id, (await body(req)).params)));
