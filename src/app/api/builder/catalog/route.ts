import { getCatalog } from "@/lib/builder/service";
import { deps, guarded, json, session } from "@/lib/builder/http";

/** GET /api/builder/catalog: datasets and their fields (labels, types, what each can do) for the builder UI. */
export const GET = () => guarded("catalog", async () => json(await getCatalog(deps(), await session())));
