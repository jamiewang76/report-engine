import { Client, ExecutionMethod, Functions } from "node-appwrite";

/**
 * A6: start "Sync CRM data" for one org as an async execution of the Appwrite Function `re-sync` (the Site's requests
 * are capped at 30 s; a sync can take minutes). Server only.
 *
 * Enabled when APPWRITE_FN_SYNC_ORG (function id) and APPWRITE_EXEC_KEY are set (the Appwrite Site). The key is a
 * dedicated one with only the `execution.write` scope: the Site never holds the deploy-capable server key. Elsewhere
 * (Vercel, local dev) the route syncs inline as before.
 */
export function asyncSyncEnabled() {
  return !!(process.env.APPWRITE_FN_SYNC_ORG && process.env.APPWRITE_EXEC_KEY);
}

export async function startOrgSync(orgId: string, opts: { includeDrafts: boolean }): Promise<string> {
  const client = new Client()
    .setEndpoint(process.env.APPWRITE_ENDPOINT || "https://sfo.cloud.appwrite.io/v1")
    .setProject(process.env.APPWRITE_PROJECT_ID || "6b18955700274785ebeb")
    .setKey(process.env.APPWRITE_EXEC_KEY!);
  const ex = await new Functions(client).createExecution({
    functionId: process.env.APPWRITE_FN_SYNC_ORG!,
    body: JSON.stringify({ orgId, includeDrafts: opts.includeDrafts }),
    async: true,
    method: ExecutionMethod.POST,
    headers: { "content-type": "application/json" },
  });
  return ex.$id;
}
