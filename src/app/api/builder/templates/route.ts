import { createTemplate, listTemplates } from "@/lib/builder/service";
import { body, deps, guarded, json, session } from "@/lib/builder/http";

/** GET: the templates this user can see in their current org. POST { name, description, visibility, definition }: save. */
export const GET = () => guarded("list", async () => json(await listTemplates(deps(), await session())));
export const POST = (req: Request) => guarded("create", async () => json(await createTemplate(deps(), await session(), await body(req))));
