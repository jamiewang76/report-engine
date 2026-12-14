import { deleteTemplate, getTemplate, updateTemplate } from "@/lib/builder/service";
import { body, deps, guarded, json, session } from "@/lib/builder/http";

type Ctx = { params: Promise<{ id: string }> };

/** GET one template; PUT changes (creator only); DELETE = soft delete (creator only). */
export const GET = (_req: Request, { params }: Ctx) => guarded("get", async () => json(await getTemplate(deps(), await session(), (await params).id)));
export const PUT = (req: Request, { params }: Ctx) => guarded("update", async () => json(await updateTemplate(deps(), await session(), (await params).id, await body(req))));
export const DELETE = (_req: Request, { params }: Ctx) => guarded("delete", async () => json(await deleteTemplate(deps(), await session(), (await params).id)));
