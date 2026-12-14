import { duplicateTemplate } from "@/lib/builder/service";
import { body, deps, guarded, json, session } from "@/lib/builder/http";

/** POST { name? }: copy a template you can see as your own. */
export const POST = (req: Request, { params }: { params: Promise<{ id: string }> }) =>
  guarded("duplicate", async () => json(await duplicateTemplate(deps(), await session(), (await params).id, await body(req))));
