import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalize } from "./basePath";

describe("base path", () => {
  it("accepts empty or one /segment, rejects anything else", () => {
    expect(normalize(undefined)).toBe("");
    expect(normalize("/")).toBe("");
    expect(normalize("/report-engine")).toBe("/report-engine");
    for (const bad of ["report-engine", "/a/b", "/x/", "/a b", "//evil.com"]) expect(() => normalize(bad)).toThrow();
  });

  it("no app link, form or fetch uses a bare root path (wrap it in p() so it works under /report-engine)", () => {
    const root = path.resolve(__dirname, "../app");
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [path.join(d, e.name)] : []);
    const bad = /(href|action)=(\{`|")\/|fetch\(["'`]\//;
    const offenders = walk(root).flatMap((f) => fs.readFileSync(f, "utf8").split("\n")
      .map((l, i) => (bad.test(l) ? `${path.relative(root, f)}:${i + 1}` : null)).filter(Boolean));
    expect(offenders).toEqual([]);
  });
});
