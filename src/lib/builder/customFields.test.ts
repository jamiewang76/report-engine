import { describe, expect, it } from "vitest";
import { customValue, discoverCustomFields, kindOf, labelFromKey } from "./customFields";
import { catalogFor } from "./catalog";
import { runTemplate } from "./engine";
import { validateTemplate } from "./template";

/** B0: Job custom fields found in synthetic jobs' raw.properties (no real customer data). */
const JOBS = [
  { properties: { bid_date: "2026-03-01", jamie_s_field: "Blue", contract__: "4471", designer: { id: "u1", name: "Kim Park" }, sq_ft: 1200 } },
  { properties: { bid_date: "2026-03-09T00:00:00Z", jamie_s_field: "", contract__: "A-12", designer: { id: "u2", name: "Lee Ho" }, sq_ft: "950.5" } },
  { properties: { bid_date: null, rush: true, "bad key!": "x", empty_list: [] } },
  { properties: null },
  null,
];

describe("Job custom field discovery", () => {
  const found = discoverCustomFields(JOBS, [{ fieldName: "sq_ft", labelName: "Square Feet" }]);
  const by = Object.fromEntries(found.map((f) => [f.key, f]));

  it("types come from the values; mixed values are text", () => {
    expect(by.bid_date.type).toBe("date");
    expect(by.sq_ft.type).toBe("number");
    expect(by.rush.type).toBe("boolean");
    expect(by.designer.type).toBe("text"); // choice: { id, name }
    expect(by.contract__.type).toBe("text"); // "4471" and "A-12"
  });

  it("labels: the CRM's own when it has one, else made from the key", () => {
    expect(by.sq_ft.label).toBe("Square Feet");
    expect(by.bid_date.label).toBe("Bid Date");
    expect(by.jamie_s_field.label).toBe("Jamie's Field");
    expect(by.contract__.label).toBe("Contract");
  });

  it("counts jobs with a value; empty values, unsafe keys and missing properties are skipped", () => {
    expect([by.bid_date.count, by.jamie_s_field.count, by.rush.count]).toEqual([2, 1, 1]);
    expect(Object.keys(by)).not.toContain("bad key!");
    expect(Object.keys(by)).not.toContain("empty_list");
    expect(found.map((f) => f.label)).toEqual([...found.map((f) => f.label)].sort((a, b) => a.localeCompare(b)));
  });

  it("no jobs: no fields", () => expect(discoverCustomFields([])).toEqual([]));

  it("value and label helpers", () => {
    expect([kindOf("2026-01-31"), kindOf("12"), kindOf("12a"), kindOf({ name: "" }), kindOf("  ")]).toEqual(["date", "number", "text", null, null]);
    expect([customValue({ id: 1, name: "Kim" }), customValue([{ name: "A" }, { name: "B" }]), customValue(""), customValue(5)]).toEqual(["Kim", "A, B", null, 5]);
    expect(labelFromKey("hours_s")).toBe("Hours's");
    expect([labelFromKey("po"), labelFromKey("sku_code"), labelFromKey("vendor")]).toEqual(["PO", "Sku Code", "Vendor"]);
  });

  it("a custom field works in a report: grouped by a choice field, filtered by a date field", () => {
    const fields = catalogFor("jobs", found);
    expect(fields.find((f) => f.id === "custom.designer")?.label).toBe("Designer");
    const def = validateTemplate({ schemaVersion: 1, dataset: "jobs", columns: [{ ref: "custom.sq_ft" }], groupBy: [{ field: "custom.designer" }],
      filters: [{ field: "custom.bid_date", op: "after", value: "2026-03-05" }], values: [{ id: "n", agg: "count" }] }, found);
    if (!def.ok) throw new Error(def.errors.join());
    const rows = JOBS.slice(0, 3).map((j, i) => ({ org_id: "A", id: `d${i}`, raw: j! }));
    const r = runTemplate({ def: def.value, fields: def.fields, orgId: "A", rows, asOf: "2026-03-31" });
    if (r.status !== "ok") throw new Error(r.status);
    expect(r.groups.map((g) => [g.label, g.count])).toEqual([["Lee Ho", 1]]);
  });
});
