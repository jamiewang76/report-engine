import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * A2 guarantees (docs/claude-code-prompt-appwrite-and-report-builder.md):
 * - every data operation goes through the store; only the Supabase store touches Supabase
 * - report_events is insert + read only
 * - customer-data methods require an orgId
 */

vi.mock("@/lib/db", () => ({ db: () => { throw new Error("no database in unit tests"); } }));
const { supabaseStore } = await import("./supabase");
const { store } = await import("./index");

const SRC = path.resolve(__dirname, "../..");
const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []);
const rel = (f: string) => path.relative(SRC, f).split(path.sep).join("/");
const code = files(SRC).filter((f) => !/\.test\.tsx?$/.test(f));

describe("store boundary", () => {
  it("only src/lib/store/supabase.ts imports the Supabase client", () => {
    const importers = code.filter((f) => /from ["']@\/lib\/db["']|from ["']@supabase\/supabase-js["']/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(importers.sort()).toEqual(["lib/db.ts", "lib/store/supabase.ts"]);
  });

  it("no code outside the store builds queries with .from(...)", () => {
    const offenders = code.filter((f) => !rel(f).startsWith("lib/store/") && /\bdb\(\)\s*\.from\(|\.from\(["'](report_events|connections|deals|invoices|purchase_orders|work_orders|sync_runs|organizations|org_users|report_assignments|super_admins)["']\)/.test(fs.readFileSync(f, "utf8")));
    expect(offenders.map(rel)).toEqual([]);
  });

  it("only src/lib/store/postgres.ts imports pg", () => {
    const importers = code.filter((f) => /from ["']pg["']/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(importers).toEqual(["lib/store/postgres.ts"]);
  });

  it("STORE defaults to supabase and rejects unknown values", () => {
    const prev = process.env.STORE;
    try {
      delete process.env.STORE;
      expect(store().kind).toBe("supabase");
      process.env.STORE = "postgres";
      expect(store().kind).toBe("postgres"); // lazy: nothing connects until a query runs
      process.env.STORE = "nope";
      expect(() => store()).toThrow(/Unknown STORE/);
    } finally {
      if (prev === undefined) delete process.env.STORE; else process.env.STORE = prev;
    }
  });
});

describe("report_events is insert + read only", () => {
  it("the events repository exposes no update/delete/upsert methods", () => {
    const methods = Object.keys(supabaseStore.events);
    expect(methods.sort()).toEqual(["forExport", "hasSince", "insert", "page"]);
    expect(methods.filter((m) => /update|delete|upsert|remove|truncate|clear/i.test(m))).toEqual([]);
  });

  it("no code updates, deletes or upserts report_events", () => {
    const offenders = code.filter((f) => /from\(["']report_events["']\)\s*\.(update|delete|upsert)\(/.test(fs.readFileSync(f, "utf8").replace(/\s+/g, " ")));
    expect(offenders.map(rel)).toEqual([]);
  });
});

describe("report_templates: soft delete only", () => {
  it("the templates repository has no hard-delete method", () => {
    expect(Object.keys(supabaseStore.templates).filter((m) => /^(delete|remove|destroy|purge|truncate)/i.test(m))).toEqual([]);
  });

  it("templates are not available on Supabase", async () => {
    await expect(supabaseStore.templates.listVisible("org", "u")).rejects.toThrow(/STORE=postgres/);
  });
});

describe("customer data requires an orgId", () => {
  it("cache() throws without an org", () => {
    expect(() => supabaseStore.cache("")).toThrow(/orgId required/);
  });

  it("sync_runs methods throw without an org", async () => {
    await expect(supabaseStore.syncRuns.latest("")).rejects.toThrow(/orgId required/);
    await expect(supabaseStore.syncRuns.start("")).rejects.toThrow(/orgId required/);
    await expect(supabaseStore.syncRuns.startedSince("", new Date())).rejects.toThrow(/orgId required/);
  });

  it("access-control assignment lookups throw without an org", async () => {
    await expect(supabaseStore.activeAssignments("")).rejects.toThrow(/orgId required/);
  });
});
