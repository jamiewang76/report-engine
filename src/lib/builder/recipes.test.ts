import { describe, expect, it } from "vitest";
import { RECIPES, recipeById } from "./recipes";
import { validateTemplate } from "./template";

describe("help page recipes", () => {
  it.each(RECIPES.map((r) => [r.id, r] as const))("%s is a valid report for any company (no custom fields)", (_id, r) => {
    const v = validateTemplate(r.definition, []);
    expect(v.ok ? [] : v.errors).toEqual([]);
  });
  it("ids are unique and looked up safely", () => {
    expect(new Set(RECIPES.map((r) => r.id)).size).toBe(RECIPES.length);
    expect(recipeById("hot-jobs")?.name).toBe("Open jobs to watch");
    expect(recipeById("nope")).toBeNull();
    expect(recipeById(undefined)).toBeNull();
  });
});
