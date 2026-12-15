import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Server files (no "use client") may import only components (default or Capitalized named exports) or types from a "use client" module.
 * A function or constant imported across that boundary becomes a client reference, and calling it on the server fails at
 * request time ("Attempted to call kindOf() from the server…"), which neither the type check nor the build notices.
 */
const root = path.resolve(__dirname, "..");
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
const isClient = (f: string) => /^\s*["']use client["']/.test(fs.readFileSync(f, "utf8"));
const resolve = (from: string, spec: string): string | null => {
  const base = spec.startsWith("@/") ? path.join(root, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  return [".tsx", ".ts", "/index.tsx", "/index.ts"].map((x) => base + x).find((f) => fs.existsSync(f)) ?? null;
};

describe("server/client boundary", () => {
  it("server files import only components or types from client modules", () => {
    const bad: string[] = [];
    for (const f of files(path.join(root, "app")).filter((x) => !isClient(x))) {
      for (const m of fs.readFileSync(f, "utf8").matchAll(/^import\s+(?!type\b)([^;]+?)\s+from\s+["']([^"']+)["']/gm)) {
        const target = resolve(f, m[2]);
        if (!target || !isClient(target)) continue;
        const named = /\{([^}]*)\}/.exec(m[1])?.[1].split(",").map((x) => x.trim()).filter((x) => x && !x.startsWith("type ") && !/^[A-Z]/.test(x)) ?? []; // components (Capitalized) may cross
        if (named.length) bad.push(`${path.relative(root, f)} imports { ${named.join(", ")} } from client module ${m[2]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
