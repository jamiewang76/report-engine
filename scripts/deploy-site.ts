/**
 * Deploy the committed code to the Appwrite Site `report-engine` (served at https://prototype.measuresquare.com/report-engine
 * through the Prototype Hub router, whose /report-engine mount already exists: this script never touches the router).
 *
 *   npm run appwrite:deploy            (dry run: checks only)
 *   npm run appwrite:deploy -- --apply (upload, build, activate)
 *
 * Guards: refuses with uncommitted or untracked changes (the upload is `git archive HEAD`: committed files only, so
 * never .env* or probe-output.json); refuses unless the Site's STORE is "postgres" and DATABASE_URL + NEXT_PUBLIC_BASE_PATH
 * are set (run `npm run appwrite:push-env -- --apply` first). Prints ids, status and timings only.
 * Rollback: activate the previous deployment (printed below) in the Appwrite console, or `--rollback <deploymentId>`.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppwriteException, Client, Sites } from "node-appwrite";
import { InputFile } from "node-appwrite/file";

const SITE_ID = "report-engine";
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env var ${k} (needed to reach Appwrite)`);
  return v;
};
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();

async function main() {
  const apply = process.argv.includes("--apply");
  const rollbackTo = process.argv[process.argv.indexOf("--rollback") + 1];
  const sites = new Sites(new Client().setEndpoint(need("APPWRITE_ENDPOINT")).setProject(need("APPWRITE_PROJECT_ID")).setKey(need("APPWRITE_API_KEY")));

  const site = await sites.get({ siteId: SITE_ID });
  console.log(`Site ${site.$id}: framework ${site.framework}, runtime ${site.buildRuntime}, active deployment ${site.deploymentId || "none"}`);

  if (process.argv.includes("--rollback")) {
    if (!rollbackTo) throw new Error("--rollback needs a deployment id");
    await sites.updateSiteDeployment({ siteId: SITE_ID, deploymentId: rollbackTo });
    console.log(`Activated ${rollbackTo}.`);
    return;
  }

  // Guard 1: exactly what's committed.
  const dirty = git("status", "--porcelain");
  if (dirty) throw new Error(`Uncommitted or untracked changes; commit or stash first:\n${dirty}`);
  const sha = git("rev-parse", "--short", "HEAD");
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");

  // Guard 2: the Site is configured for Postgres.
  const vars = new Map((await sites.listVariables({ siteId: SITE_ID })).variables.map((v) => [v.key, v]));
  const problems: string[] = [];
  if (vars.get("STORE")?.value !== "postgres") problems.push(`STORE is "${vars.get("STORE")?.value ?? "unset"}", needs "postgres"`);
  for (const k of ["DATABASE_URL", "NEXT_PUBLIC_BASE_PATH", "APP_URL", "SESSION_SECRET", "TOKEN_ENCRYPTION_KEY", "ID4_CLIENT_SECRET", "CRON_SECRET"]) if (!vars.has(k)) problems.push(`${k} is not set`);
  if (vars.get("NEXT_PUBLIC_BASE_PATH") && vars.get("NEXT_PUBLIC_BASE_PATH")!.value !== "/report-engine" && !vars.get("NEXT_PUBLIC_BASE_PATH")!.secret) problems.push(`NEXT_PUBLIC_BASE_PATH is not /report-engine`);
  console.log(`Commit ${sha} on ${branch}; Site variables: ${problems.length ? problems.join("; ") : "OK (STORE=postgres, DATABASE_URL set)"}`);
  if (problems.length) throw new Error("Fix the Site variables first: npm run appwrite:push-env -- --apply");

  if (!apply) { console.log("Dry run. Re-run with -- --apply to upload, build and activate."); return; }

  const tar = path.join(os.tmpdir(), `report-engine-${sha}.tar.gz`);
  git("archive", "--format=tar.gz", "-o", tar, "HEAD");
  console.log(`Uploading ${(fs.statSync(tar).size / 1024).toFixed(0)} KB (git archive of ${sha})…`);
  const t0 = Date.now();
  const dep = await sites.createDeployment({ siteId: SITE_ID, code: InputFile.fromPath(tar, "code.tar.gz"), activate: true });
  fs.rmSync(tar, { force: true });
  console.log(`Deployment ${dep.$id} created; building…`);
  let status = dep.status;
  while (!["ready", "failed", "canceled"].includes(status)) {
    await new Promise((r) => setTimeout(r, 5000));
    status = (await sites.getDeployment({ siteId: SITE_ID, deploymentId: dep.$id })).status;
  }
  console.log(`Deployment ${dep.$id}: ${status} after ${Math.round((Date.now() - t0) / 1000)} s. Previous (for rollback): ${site.deploymentId || "none"}`);
  if (status !== "ready") process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAILED: ${e instanceof AppwriteException ? `${e.code} ${e.type} ` : ""}${e?.message ?? e}`);
  process.exitCode = 1;
});
