import { describe, expect, it } from "vitest";
import { resolveFilters, SCHEMA_VERSION, validateTemplate, withFilterIds } from "./template";

/** "Ask when running" answers are keyed by a stable filter id, not by position. */
const def = (filters: unknown[]) => {
  const v = validateTemplate({ schemaVersion: SCHEMA_VERSION, dataset: "invoices", columns: [{ ref: "status" }], filters }, []);
  if (!v.ok) throw new Error(v.errors.join("; "));
  return v;
};
const status = { field: "status", op: "any_of", ask: true, label: "Status" };
const owner = { field: "owner_name", op: "any_of", ask: true, label: "Owner" };

describe("stable filter ids", () => {
  it("older definitions get f1, f2… in order on read; ids already there never change", () => {
    expect(def([status, owner]).value.filters.map((f) => f.id)).toEqual(["f1", "f2"]);
    expect(withFilterIds([{ id: "f2" }, {}, { id: "status" }, {}]).map((f) => f.id)).toEqual(["f2", "f1", "status", "f3"]);
  });
  it("an answer follows its filter when filters are reordered", () => {
    const v = def([{ ...owner, id: "f2" }, { ...status, id: "f1" }]); // the user moved Status below Owner
    const r = resolveFilters(v.value, v.fields, { f1: ["Paid"] });
    expect(r.ok && r.filters.map((f) => [f.field, f.value])).toEqual([["status", ["Paid"]]]); // not applied to Owner
  });
  it("older links keyed by position still work; an id wins over a position", () => {
    const v = def([status, owner]);
    const r = resolveFilters(v.value, v.fields, { "1": ["Ann"] });
    expect(r.ok && r.filters.map((f) => [f.field, f.value])).toEqual([["owner_name", ["Ann"]]]);
    const both = resolveFilters(v.value, v.fields, { "0": ["Open"], f1: ["Paid"] });
    expect(both.ok && both.filters.map((f) => f.value)).toEqual([["Paid"]]);
  });
  it("unknown keys and duplicate ids are errors", () => {
    const v = def([status]);
    expect(resolveFilters(v.value, v.fields, { nope: ["x"] }).ok).toBe(false);
    expect(validateTemplate({ schemaVersion: SCHEMA_VERSION, dataset: "invoices", columns: [{ ref: "status" }], filters: [{ ...status, id: "a" }, { ...owner, id: "a" }] }, []).ok).toBe(false);
  });
});
