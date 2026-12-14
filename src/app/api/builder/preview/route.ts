import { preview } from "@/lib/builder/service";
import { body, deps, guarded, json, session } from "@/lib/builder/http";

/** POST /api/builder/preview { definition, params }: run an unsaved definition (live preview). Not logged. */
export const POST = (req: Request) => guarded("preview", async () => {
  const b = await body(req);
  return json(await preview(deps(), await session(), b.definition, b.params));
});
