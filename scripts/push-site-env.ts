/**
 * Copy the app's env vars from .env.local to the Appwrite Site as variables, without printing any secret value.
 * STORE is fixed to "postgres" (the Site runs on Appwrite Postgres); DATABASE_URL is the re_app connection string.
 *   npm run appwrite:push-env            (dry run: shows what would be set, and what's missing)
 *   npm run appwrite:push-env -- --apply
 * Output per key: set / updated / missing, plus an 8-hex SHA-256 fingerprint so two copies can be compared.
 * SESSION_SECRET and CRON_SECRET are generated fresh (random 32 bytes) when missing locally: neither needs to match
 * Vercel (session cookies are per host; CRON_SECRET only guards the Site's own /api/sync GET).
 * Run it yourself (`! npm run appwrite:push-env -- --apply`) so secrets never pass through chat.
 */
import crypto from "node:crypto";
import { AppwriteException, Client, Sites } from "node-appwrite";

const SITE_ID = "report-engine";
const VARS: { key: string; secret: boolean; generate?: boolean; fixed?: string; source: string }[] = [
  { key: "STORE", secret: false, fixed: "postgres", source: "the Site runs on Appwrite Postgres (Report Builder needs it)" },
  { key: "DATABASE_URL", secret: true, source: "Appwrite Postgres connection string for re_app (pooler), same as local" },
  { key: "SESSION_SECRET", secret: true, generate: true, source: "any random 32+ bytes" },
  { key: "TOKEN_ENCRYPTION_KEY", secret: true, source: "MUST equal the key Vercel uses (decrypts stored refresh tokens)" },
  { key: "CRON_SECRET", secret: true, generate: true, source: "any random value" },
  { key: "ID4_ISSUER", secret: false, source: "id4 base URL" },
  { key: "ID4_CLIENT_ID", secret: false, source: "id4 client id" },
  { key: "ID4_CLIENT_SECRET", secret: true, source: "id4 admin: the report-engine client's secret (or issue a new one there)" },
  { key: "ID4_SCOPES", secret: false, source: "optional" },
  { key: "CRM_API_BASE", secret: false, source: "crm11api base URL" },
  { key: "APPWRITE_FN_SYNC_ORG", secret: false, fixed: "re-sync", source: "A6: Sync CRM data runs in this Appwrite Function" },
  { key: "APPWRITE_EXEC_KEY", secret: true, source: "A6: Appwrite console > Overview > API keys > a key with ONLY the execution.write scope (e.g. report-engine-site-exec)" },
  { key: "SUPABASE_URL", secret: false, source: "Supabase dashboard > Project settings > API" },
  { key: "SUPABASE_SERVICE_ROLE_KEY", secret: true, source: "Supabase dashboard > Project settings > API keys" },
];

const fp = (v: string) => crypto.createHash("sha256").update(v).digest("hex").slice(0, 8);
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env var ${k} (needed to reach Appwrite)`);
  return v;
};

async function main() {
  const apply = process.argv.includes("--apply");
  const sites = new Sites(new Client().setEndpoint(need("APPWRITE_ENDPOINT")).setProject(need("APPWRITE_PROJECT_ID")).setKey(need("APPWRITE_API_KEY")));
  const existing = new Map((await sites.listVariables({ siteId: SITE_ID })).variables.map((v) => [v.key, v]));
  const missing: string[] = [];

  for (const v of VARS) {
    let value = v.fixed ?? process.env[v.key];
    let note = v.fixed ? "fixed" : "from .env.local";
    if (!value && v.generate) {
      value = crypto.randomBytes(32).toString("base64");
      note = "generated";
    }
    if (!value) {
      if (v.source !== "optional") missing.push(`${v.key}: ${v.source}`);
      continue;
    }
    const old = existing.get(v.key);
    // Appwrite can't turn a secret variable back into a plain one: delete and re-create it (e.g. STORE, made secret by hand).
    const action = !old ? "create" : old.secret && !v.secret ? "recreate" : "update";
    if (apply) {
      if (action === "update") await sites.updateVariable({ siteId: SITE_ID, variableId: old!.$id, key: v.key, value, secret: v.secret });
      else {
        if (action === "recreate") await sites.deleteVariable({ siteId: SITE_ID, variableId: old!.$id });
        await sites.createVariable({ siteId: SITE_ID, variableId: action === "recreate" ? "unique()" : v.key, key: v.key, value, secret: v.secret });
      }
    }
    console.log(`${apply ? "done " : "would"} ${action.padEnd(8)} ${v.key.padEnd(26)} ${v.secret ? "secret" : "plain "} fp=${fp(value)} (${note})`);
  }
  if (missing.length) console.log(`\nMissing from .env.local (not set on the Site):\n  ${missing.join("\n  ")}`);
  console.log(apply ? "\nRedeploy the Site so the new variables take effect." : "\nDry run. Re-run with -- --apply to write.");
}

main().catch((e) => {
  console.error(`FAILED: ${e instanceof AppwriteException ? `${e.code} ${e.type} ` : ""}${e?.message ?? e}`);
  process.exitCode = 1;
});
