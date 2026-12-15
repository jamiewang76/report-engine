import crypto from "node:crypto";
import { env } from "@/lib/env";

/**
 * AES-256-GCM for refresh tokens stored in the database (TOKEN_ENCRYPTION_KEY). Kept apart from the session-cookie code
 * (next/headers) so the sync function bundle (functions/re-sync) runs outside Next.js.
 */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(env.tokenKey, "base64"), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}

export function decrypt(blob: string): string {
  const [iv, tag, enc] = blob.split(".").map((s) => Buffer.from(s, "base64url"));
  const d = crypto.createDecipheriv("aes-256-gcm", Buffer.from(env.tokenKey, "base64"), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}
