/**
 * Give the app's database role (re_app, created by db/appwrite/0008) a login and a new random password, and write
 * its connection string to .env.local as DATABASE_URL. Running it again rotates the password.
 *
 *   npm run db:app-role
 *
 * The password is generated here and never printed. Only a SCRAM-SHA-256 verifier is sent to the server
 * (no plain password in server logs). DATABASE_URL uses the same host/port/database as DATABASE_URL_DIRECT
 * (the pooler), with user re_app.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { appwriteClientConfig } from "./db-migrate";

const ROLE = "re_app";
const ENV_FILE = path.resolve(__dirname, "../.env.local");

/** PostgreSQL's SCRAM-SHA-256 password verifier (same format `\password` sends). */
export function scramVerifier(password: string, salt = crypto.randomBytes(16), iterations = 4096) {
  const salted = crypto.pbkdf2Sync(password.normalize("NFKC"), salt, iterations, 32, "sha256");
  const hmac = (k: Buffer, s: string) => crypto.createHmac("sha256", k).update(s).digest();
  const storedKey = crypto.createHash("sha256").update(hmac(salted, "Client Key")).digest();
  const serverKey = hmac(salted, "Server Key");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

/** Replace or append KEY=value in a dotenv file, leaving every other line as it was. */
export function upsertEnvLine(text: string, key: string, value: string) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  return re.test(text) ? text.replace(re, line) : text.replace(/\n?$/, "\n") + line + "\n";
}

async function main() {
  const direct = process.env.DATABASE_URL_DIRECT;
  const c = new pg.Client(appwriteClientConfig(direct));
  await c.connect();
  const password = crypto.randomBytes(24).toString("base64url");
  try {
    const { rows } = await c.query("select 1 from pg_roles where rolname = $1", [ROLE]);
    if (!rows.length) throw new Error(`role ${ROLE} does not exist yet: run npm run db:migrate first`);
    // Verifier contains only [A-Za-z0-9+/=$:-], so literal quoting is safe.
    await c.query(`alter role ${ROLE} login password '${scramVerifier(password)}'`);
  } finally {
    await c.end();
  }

  const u = new URL(direct!);
  u.username = ROLE;
  u.password = password;
  u.searchParams.delete("sslmode");
  const before = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8") : "";
  fs.writeFileSync(ENV_FILE, upsertEnvLine(before, "DATABASE_URL", u.toString()));

  // Prove the new login works through the same URL, without printing it.
  const app = new pg.Client(appwriteClientConfig(u.toString()));
  await app.connect();
  const { rows: [r] } = await app.query("select current_user, (select rolbypassrls from pg_roles where rolname = current_user) bypass");
  await app.end();
  console.log(`${ROLE}: password set; DATABASE_URL written to .env.local (fingerprint ${crypto.createHash("sha256").update(u.toString()).digest("hex").slice(0, 8)}); login OK as ${r.current_user}, bypassrls=${r.bypass}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main().catch((e) => { console.error("FAILED:", e.message); process.exitCode = 1; });
}
