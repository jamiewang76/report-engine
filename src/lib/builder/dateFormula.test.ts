import { describe, expect, it } from "vitest";
import type { CacheRow } from "./catalog";
import { localDay, runTemplate } from "./engine";
import { evaluate, formulaType, parseFormula } from "./formula";
import { SCHEMA_VERSION, validateTemplate } from "./template";

/** Date math in calculated columns: date - date = days, DAYS(), TODAY(), blanks, the org's time zone. Synthetic data. */
const ORG = "org-test";
const LA = "America/Los_Angeles";

describe("formula parsing and typing", () => {
  const kind = (id: string) => (id.endsWith("_at") || id.endsWith("_on") || id === "d" ? "date" : "number") as "date" | "number";
  const ty = (src: string) => { const p = parseFormula(src); if (!p.ok) return p.error; const t = formulaType(p.expr, kind); return t.ok ? t.kind : t.error; };
  it("date - date and DAYS() are numbers; TODAY() is a date", () => {
    expect(ty("bid_due_at - created_on")).toBe("number");
    expect(ty("DAYS(bid_due_at, created_on)")).toBe("number");
    expect(ty("days(bid_due_at, created_on) / 7")).toBe("number"); // any case
    expect(ty("TODAY() - created_on")).toBe("number");
    expect(ty("(bid_due_at - created_on) * 24")).toBe("number");
  });
  it("any other use of a date is refused with a hint", () => {
    for (const bad of ["bid_due_at + created_on", "bid_due_at + 7", "bid_due_at * 2", "-created_on", "bid_due_at", "TODAY()", "DAYS(bid_due_at, 3)", "amount - created_on"]) {
      expect(ty(bad)).toMatch(/date/);
    }
    expect(ty("DAYS(bid_due_at)")).toMatch(/DAYS needs two dates/);
    expect(ty("TODAY(created_on)")).toMatch(/TODAY takes nothing/);
    expect(ty("NOW()")).toMatch(/Unknown function NOW/);
    expect(ty("DAYS(a,, b)")).toMatch(/comma/i);
  });
  it("evaluate: days between, negative results, blank date in → blank out (even next to numbers)", () => {
    const p = parseFormula("a - b"); if (!p.ok) throw new Error();
    const isDate = () => true;
    expect(evaluate(p.expr, (id) => ({ a: 20_000, b: 19_990 })[id]!, { isDate })).toBe(10);
    expect(evaluate(p.expr, (id) => ({ a: 19_990, b: 20_000 })[id]!, { isDate })).toBe(-10);
    expect(evaluate(p.expr, (id) => ({ a: 20_000, b: null })[id] ?? null, { isDate })).toBeNull();
    const t = parseFormula("TODAY() - b"); if (!t.ok) throw new Error();
    expect(evaluate(t.expr, () => 19_990, { isDate, today: 20_000 })).toBe(10);
    const mixed = parseFormula("(a - b) + n"); if (!mixed.ok) throw new Error();
    expect(evaluate(mixed.expr, (id) => ({ a: 20_000, b: null, n: 5 })[id] ?? null, { isDate: (id) => id !== "n" })).toBeNull();
  });
});

describe("dates as whole days in the org's calendar", () => {
  const day = (s: string) => Math.round(Date.parse(`${s}T00:00:00Z`) / 86_400_000);
  it("timestamps take their local date: 11:30 pm in Los Angeles is still that day", () => {
    expect(localDay("2026-03-10T06:30:00Z", LA)).toBe(day("2026-03-09")); // 11:30 pm Mar 9 PDT
    expect(localDay("2026-03-10T07:30:00Z", LA)).toBe(day("2026-03-10")); // 12:30 am Mar 10
    expect(localDay(new Date("2026-03-10T06:30:00Z"), LA)).toBe(day("2026-03-09"));
    expect(localDay("2026-03-10T06:30:00Z", "UTC")).toBe(day("2026-03-10"));
  });
  it("date-only values keep their date (YYYY-MM-DD, no zone, midnight UTC as the CRM stores dates)", () => {
    expect(localDay("2026-03-10", LA)).toBe(day("2026-03-10"));
    expect(localDay("2026-03-10T00:00:00", LA)).toBe(day("2026-03-10"));
    expect(localDay("2026-03-10T00:00:00+00:00", LA)).toBe(day("2026-03-10"));
    expect(localDay(null, LA)).toBeNull();
    expect(localDay("not a date", LA)).toBeNull();
  });
});

describe("date math in a report", () => {
  // Jobs dataset: created 11:30 pm Mar 1 local (06:30Z Mar 2), bid due Mar 11 (date-only), takeoff done Mar 4 (custom, no zone).
  const JOBS: CacheRow[] = [
    { org_id: ORG, id: "j1", job_number: "1", name: "A", created_on: "2026-03-02T06:30:00Z", bid_due_at: "2026-03-11T00:00:00+00:00", raw: { properties: { takeoff_completed: "2026-03-04T00:00:00" } } },
    { org_id: ORG, id: "j2", job_number: "2", name: "B", created_on: "2026-03-05T18:00:00Z", bid_due_at: "2026-03-03T00:00:00+00:00", raw: { properties: {} } }, // due before created: -2
    { org_id: ORG, id: "j3", job_number: "3", name: "C", created_on: "2026-03-05T18:00:00Z", bid_due_at: null, raw: { properties: { takeoff_completed: "2026-03-06T00:00:00" } } },
  ];
  const custom = [{ key: "takeoff_completed", label: "Takeoff Completed", type: "date" as const }];
  const def = {
    schemaVersion: SCHEMA_VERSION, dataset: "jobs", columns: [{ ref: "job" }, { ref: "lead" }, { ref: "turn" }, { ref: "early" }, { ref: "age" }],
    rowFormulas: [
      { id: "lead", label: "Lead time (days)", expr: "bid_due_at - created_on", format: "number" },
      { id: "turn", label: "Takeoff turnaround (days)", expr: "custom.takeoff_completed - created_on", format: "number" },
      { id: "early", label: "Days before due (takeoff)", expr: "DAYS(bid_due_at, custom.takeoff_completed)", format: "number" },
      { id: "age", label: "Days since created", expr: "TODAY() - created_on", format: "number" },
    ],
    values: [{ id: "avg_lead", agg: "avg", field: "lead" }, { id: "avg_turn", agg: "avg", field: "turn" }],
  };
  it("hand-calculated per row, in the org's time zone; averages ignore blanks", () => {
    const v = validateTemplate(def, custom);
    if (!v.ok) throw new Error(v.errors.join("; "));
    const r = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: JOBS, asOf: "2026-03-31", timeZone: LA });
    if (r.status !== "ok") throw new Error(r.status);
    const by = new Map(r.rows.map((x) => [x.job, x]));
    // j1: created Mar 1 local → due Mar 11 = 10; takeoff Mar 4 = 3; due − takeoff = 7; Mar 31 − Mar 1 = 30
    expect(by.get("1 - A")).toMatchObject({ lead: 10, turn: 3, early: 7, age: 30 });
    // j2: created Mar 5 local (10 am) → due Mar 3 = −2; no takeoff → blank
    expect(by.get("2 - B")).toMatchObject({ lead: -2, turn: null, early: null, age: 26 });
    // j3: no due date → blank lead; takeoff Mar 6 − Mar 5 = 1
    expect(by.get("3 - C")).toMatchObject({ lead: null, turn: 1, early: null });
    expect(r.totals.avg_lead).toBe(4); // (10 + −2) / 2, blank ignored
    expect(r.totals.avg_turn).toBe(2); // (3 + 1) / 2
    // in UTC, j1 was created Mar 2: lead 9
    const u = runTemplate({ def: v.value, fields: v.fields, orgId: ORG, rows: JOBS, asOf: "2026-03-31", timeZone: "UTC" });
    if (u.status !== "ok") throw new Error(u.status);
    expect(u.rows.find((x) => x.job === "1 - A")).toMatchObject({ lead: 9 });
  });
  it("validation: date math needs the Number format; DAYS/TODAY are not for summary formulas; text fields still refused", () => {
    const money = validateTemplate({ ...def, rowFormulas: [{ id: "lead", label: "Lead", expr: "bid_due_at - created_on", format: "money" }], values: [], columns: [{ ref: "job" }] }, custom);
    expect(!money.ok && money.errors.join()).toMatch(/choose the Number format/);
    const sum = validateTemplate({ ...def, summaryFormulas: [{ id: "x", label: "X", expr: "TODAY() - avg_lead", format: "number" }] }, custom);
    expect(!sum.ok && sum.errors.join()).toMatch(/not in summary formulas/);
    const text = validateTemplate({ ...def, rowFormulas: [{ id: "lead", label: "Lead", expr: "owner_name - created_on", format: "number" }], values: [], columns: [{ ref: "job" }] }, custom);
    expect(!text.ok && text.errors.join()).toMatch(/isn't a number or a date/);
    const plus = validateTemplate({ ...def, rowFormulas: [{ id: "lead", label: "Lead", expr: "bid_due_at + 7", format: "number" }], values: [], columns: [{ ref: "job" }] }, custom);
    expect(!plus.ok && plus.errors.join()).toMatch(/subtracted from another date/);
  });
});
