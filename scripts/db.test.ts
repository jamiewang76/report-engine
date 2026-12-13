import { describe, expect, it } from "vitest";
import { appwriteClientConfig, migrationFiles } from "./db-migrate";
import { scramVerifier, upsertEnvLine } from "./db-app-role";

describe("db:migrate", () => {
  it("orders the compat shim first, Supabase 0001–0007 unchanged, then the Appwrite access model", () => {
    const names = migrationFiles().map((m) => `${m.dir}/${m.name}`);
    expect(names[0]).toBe("db/appwrite/0000_supabase_compat.sql");
    expect(names.slice(1, 8).every((n) => n.startsWith("supabase/migrations/000"))).toBe(true);
    expect(names[8]).toBe("db/appwrite/0008_appwrite_postgres.sql");
  });

  it("refuses any database that isn't Appwrite's, and always verifies the certificate", () => {
    expect(() => appwriteClientConfig(undefined)).toThrow(/not set/);
    expect(() => appwriteClientConfig("postgres://u:p@db.abcd.supabase.co:5432/postgres")).toThrow(/Refusing/);
    expect(() => appwriteClientConfig("postgres://u:p@localhost:5432/x")).toThrow(/Refusing/);
    const cfg = appwriteClientConfig("postgres://u:p@db-1.sfo.appwrite.center:6432/db-1?sslmode=require");
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(cfg.connectionString).not.toMatch(/sslmode/);
  });
});

describe("db:app-role", () => {
  it("builds a SCRAM-SHA-256 verifier, never containing the password", () => {
    const v = scramVerifier("s3cret-pass", Buffer.alloc(16, 1));
    expect(v).toMatch(/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(v).not.toContain("s3cret-pass");
    expect(scramVerifier("s3cret-pass", Buffer.alloc(16, 1))).toBe(v);
    expect(scramVerifier("other", Buffer.alloc(16, 1))).not.toBe(v);
  });

  it("replaces or appends one dotenv line and leaves the rest alone", () => {
    expect(upsertEnvLine("A=1\nDATABASE_URL=old\nB=2\n", "DATABASE_URL", "new")).toBe("A=1\nDATABASE_URL=new\nB=2\n");
    expect(upsertEnvLine("A=1", "DATABASE_URL", "x")).toBe("A=1\nDATABASE_URL=x\n");
    expect(upsertEnvLine("A=1\nDATABASE_URL_DIRECT=keep\n", "DATABASE_URL", "x")).toBe("A=1\nDATABASE_URL_DIRECT=keep\nDATABASE_URL=x\n");
  });
});
