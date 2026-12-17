/**
 * A6: create/update and deploy the Appwrite Function `re-sync` (nightly sync + background "Sync CRM data").
 *
 *   npm run appwrite:deploy-sync              (dry run: shows the plan, variables (fingerprints only) and bundle size)
 *   npm run appwrite:deploy-sync -- --apply   (create/update the function, set its variables, upload, activate)
 *   npm run appwrite:deploy-sync -- --run-nightly [--budget <s>]   (start one nightly tick now, async; prints the id)
 *   npm run appwrite:deploy-sync -- --run-org <orgId>               (start one org's sync now, async)
 *   npm run appwrite:deploy-sync -- --executions                    (last 10 executions: status, trigger, duration)
 *   npm run appwrite:deploy-sync -- --apply --allow-orgs <id,id>   (also set SYNC_ORG_ALLOWLIST; "--allow-orgs all" clears it)
 * Without --allow-orgs the function's SYNC_ORG_ALLOWLIST is left as it is (until cutover: MeasureSquare's own orgs).
 *
 * Settings: runtime node-22, timeout 900 s, schedule `17 9-14 * * *` UTC (09:17 starts the night's run; the later hourly
 * ticks resume it if it was cut off, otherwise they are no-ops), execute permission EMPTY (no user, no browser: only
 * server API keys can start it), logging on, 1 vCPU / 1 GB.
 * Code: functions/re-sync/main.ts + src/lib bundled by esbuild into one main.js (no node_modules on the function).
 * Guards: refuses with uncommitted or untracked changes (the bundle is what's committed); never prints secret values
 * (8-hex SHA-256 fingerprints only, as push-site-env does).
 * Run it yourself (`! npm run appwrite:deploy-sync -- --apply`) so the secrets go from .env.local straight to Appwrite.
 */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppwriteException, Client, ExecutionMethod, Functions, Runtime } from "node-appwrite";
import { InputFile } from "node-appwrite/file";
import { build } from "esbuild";

const FUNCTION_ID = "re-sync";
const SETTINGS = {
  name: "re-sync (report-engine)",
  runtime: Runtime.Node22,
  execute: [] as string[],
  events: [] as string[],
  schedule: "17 9-14 * * *",
  timeout: 900,
  enabled: true,
  logging: true,
  entrypoint: "main.js",
  commands: "",
  runtimeSpecification: "s-1vcpu-1gb",
  buildSpecification: "s-2vcpu-2gb", // smallest build size Appwrite offers; the build has no steps (pre-bundled)
};
const VARS: { key: string; secret: boolean; fixed?: string; optional?: boolean }[] = [
  { key: "STORE", secret: false, fixed: "postgres" },
  { key: "DATABASE_URL", secret: true },
  { key: "TOKEN_ENCRYPTION_KEY", secret: true },
  { key: "ID4_ISSUER", secret: false },
  { key: "ID4_CLIENT_ID", secret: false },
  { key: "ID4_CLIENT_SECRET", secret: true },
  { key: "ID4_SCOPES", secret: false, optional: true },
  { key: "CRM_API_BASE", secret: false },
];

const fp = (v: string) => crypto.createHash("sha256").update(v).digest("hex").slice(0, 8);
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env var ${k} (needed to reach Appwrite)`);
  return v;
};
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);

async function bundle(dir: string) {
  await build({
    entryPoints: ["functions/re-sync/main.ts"], bundle: true, platform: "node", target: "node22", format: "esm",
    outfile: path.join(dir, "main.js"), external: ["pg-native"], logLevel: "warning",
    define: { "process.env.REPORT_ENGINE_RUNTIME": '"sync-function"' }, // may use customers' stored CRM tokens (connection.ts)
    // pg and others still call require(): give the ESM bundle one.
    banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
  });
  // The function uses customers' stored CRM tokens only if the runtime marker made it into the code (connection.ts).
  const code = fs.readFileSync(path.join(dir, "main.js"), "utf8");
  if (code.includes("process.env.REPORT_ENGINE_RUNTIME") || !code.includes('"sync-function"')) {
    throw new Error("Bundle check failed: REPORT_ENGINE_RUNTIME was not replaced, so the function could not use stored CRM tokens. Not deploying.");
  }
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "re-sync", private: true, type: "module", main: "main.js" }));
}

async function main() {
  const apply = process.argv.includes("--apply");
  const fns = new Functions(new Client().setEndpoint(need("APPWRITE_ENDPOINT")).setProject(need("APPWRITE_PROJECT_ID")).setKey(need("APPWRITE_API_KEY")));
  const existing = await fns.get({ functionId: FUNCTION_ID }).catch((e) => (e instanceof AppwriteException && e.code === 404 ? null : Promise.reject(e)));

  if (process.argv.includes("--executions")) {
    const list = await fns.listExecutions({ functionId: FUNCTION_ID });
    for (const x of list.executions.slice(0, 10)) console.log(`${x.$createdAt} ${x.$id} ${x.trigger.padEnd(8)} ${x.status.padEnd(10)} ${x.responseStatusCode} ${x.duration.toFixed(1)}s`);
    return;
  }
  const runOrg = arg("--run-org");
  if (process.argv.includes("--run-nightly") || runOrg) {
    if (!existing) throw new Error("Function re-sync doesn't exist yet: run with --apply first");
    const budget = Number(arg("--budget"));
    const body = runOrg ? { orgId: runOrg } : { mode: "nightly", ...(budget > 0 ? { budgetSeconds: budget } : {}) };
    const ex = await fns.createExecution({ functionId: FUNCTION_ID, body: JSON.stringify(body), async: true, method: ExecutionMethod.POST, headers: { "content-type": "application/json" } });
    console.log(`Started execution ${ex.$id} (${runOrg ? "org sync" : `nightly tick${budget > 0 ? `, budget ${budget}s` : ""}`}). See: npm run appwrite:deploy-sync -- --executions`);
    return;
  }

  // Guard: deploy exactly what's committed.
  const dirty = git("status", "--porcelain");
  if (dirty && apply) throw new Error(`Uncommitted or untracked changes; commit or stash first:\n${dirty}`);
  const sha = git("rev-parse", "--short", "HEAD");

  console.log(`Function ${FUNCTION_ID}: ${existing ? `exists (runtime ${existing.runtime}, schedule "${existing.schedule}", timeout ${existing.timeout}s, execute [${existing.execute.join(", ")}], active deployment ${existing.deploymentId || "none"})` : "does not exist yet"}`);
  console.log(`Plan: ${existing ? "update" : "create"} with runtime ${SETTINGS.runtime}, schedule "${SETTINGS.schedule}" UTC, timeout ${SETTINGS.timeout}s, execute [] (server keys only), ${SETTINGS.runtimeSpecification}`);
  if (apply) {
    if (existing) await fns.update({ functionId: FUNCTION_ID, ...SETTINGS });
    else await fns.create({ functionId: FUNCTION_ID, ...SETTINGS });
  }

  // Variables
  const vars = existing || apply ? new Map((await fns.listVariables({ functionId: FUNCTION_ID })).variables.map((v) => [v.key, v])) : new Map();
  const missing: string[] = [];
  for (const v of VARS) {
    const value = v.fixed ?? process.env[v.key];
    if (!value) { if (!v.optional) missing.push(v.key); continue; }
    const old = vars.get(v.key);
    const action = !old ? "create" : old.secret && !v.secret ? "recreate" : "update";
    if (apply) {
      if (action === "update") await fns.updateVariable({ functionId: FUNCTION_ID, variableId: old!.$id, key: v.key, value, secret: v.secret });
      else {
        if (action === "recreate") await fns.deleteVariable({ functionId: FUNCTION_ID, variableId: old!.$id });
        // Variable ids are unique across the whole project (the Site already uses e.g. DATABASE_URL): always a random id.
        await fns.createVariable({ functionId: FUNCTION_ID, variableId: "unique()", key: v.key, value, secret: v.secret });
      }
    }
    console.log(`${apply ? "done " : "would"} ${action.padEnd(8)} ${v.key.padEnd(22)} ${v.secret ? "secret" : "plain "} fp=${fp(value)}`);
  }
  if (missing.length) throw new Error(`Missing from .env.local: ${missing.join(", ")}`);
  const allow = arg("--allow-orgs");
  const oldAllow = vars.get("SYNC_ORG_ALLOWLIST");
  if (allow) {
    const value = allow === "all" ? "" : allow.split(",").map((x) => x.trim()).filter(Boolean).join(",");
    if (apply) {
      if (oldAllow) await fns.deleteVariable({ functionId: FUNCTION_ID, variableId: oldAllow.$id });
      if (value) await fns.createVariable({ functionId: FUNCTION_ID, variableId: "unique()", key: "SYNC_ORG_ALLOWLIST", value, secret: false });
    }
    console.log(`${apply ? "done " : "would"} set      SYNC_ORG_ALLOWLIST     ${value ? `${value.split(",").length} org(s)` : "cleared (all orgs)"}`);
  } else console.log(`kept          SYNC_ORG_ALLOWLIST     ${oldAllow ? `${oldAllow.value.split(",").length} org(s)` : "unset (all orgs)"}`);

  // Bundle
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "re-sync-"));
  try {
    await bundle(dir);
    console.log(`Bundle: main.js ${(fs.statSync(path.join(dir, "main.js")).size / 1024).toFixed(0)} KB (commit ${sha}${dirty ? ", UNCOMMITTED changes: dry run only" : ""})`);
    if (!apply) { console.log("Dry run. Re-run with -- --apply to create/update, set variables and deploy."); return; }
    // Relative paths only, run inside the folder: GNU tar (Git Bash) reads "C:\\…" as a remote host.
    const tar = path.join(dir, "code.tar.gz");
    execFileSync("tar", ["-czf", "code.tar.gz", "main.js", "package.json"], { cwd: dir });
    const t0 = Date.now();
    const dep = await fns.createDeployment({ functionId: FUNCTION_ID, code: InputFile.fromPath(tar, "code.tar.gz"), activate: true, entrypoint: "main.js" });
    fs.rmSync(tar, { force: true });
    console.log(`Deployment ${dep.$id} created; building…`);
    let status = dep.status;
    while (!["ready", "failed", "canceled"].includes(status)) {
      await new Promise((r) => setTimeout(r, 4000));
      status = (await fns.getDeployment({ functionId: FUNCTION_ID, deploymentId: dep.$id })).status;
    }
    console.log(`Deployment ${dep.$id}: ${status} after ${Math.round((Date.now() - t0) / 1000)} s. Previous (for rollback): ${existing?.deploymentId || "none"}`);
    if (status !== "ready") process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(`FAILED: ${e instanceof AppwriteException ? `${e.code} ${e.type} ` : ""}${e?.message ?? e}`);
  process.exitCode = 1;
});
