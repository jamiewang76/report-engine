import { describe, expect, it } from "vitest";
import { canDelete, canDuplicate, canEdit, canView } from "./access";
import { catalogFor, columnsFor, DATASETS, fieldMap, openBalance, readField, type CustomField } from "./catalog";
import { evaluate, parseFormula } from "./formula";
import { SCHEMA_VERSION, validateTemplate } from "./template";

/** B1 acceptance: field catalogs, template schema validation (valid + invalid), visibility rules, org scoping. */

const CUSTOM: CustomField[] = [{ key: "bid_date", label: "Bid date (custom)", type: "date" }, { key: "lead_source", label: "Lead source", type: "text" }];
const ok = (def: object, custom: CustomField[] = []) => {
  const r = validateTemplate({ schemaVersion: SCHEMA_VERSION, ...def }, custom);
  if (!r.ok) throw new Error(`expected valid, got: ${r.errors.join(" | ")}`);
  return r.value;
};
const errs = (def: object, custom: CustomField[] = []) => {
  const r = validateTemplate({ schemaVersion: SCHEMA_VERSION, ...def }, custom);
  if (r.ok) throw new Error("expected errors, got a valid template");
  return r.errors;
};

// ---------- catalogs ----------

describe("field catalogs", () => {
  it("every dataset has unique field ids, exactly one record-number link, and readable columns", () => {
    for (const ds of Object.values(DATASETS)) {
      const ids = ds.fields.map((f) => f.id);
      expect(new Set(ids).size, ds.id).toBe(ids.length);
      expect(ds.fields.filter((f) => f.link && !f.hidden).length, ds.id).toBe(1); // hidden fields (kept for saved reports) don't count
      expect(columnsFor(ds.fields)).toContain("id");
    }
  });

  it("non-Job datasets add every Job field (and custom fields) under job.", () => {
    const inv = fieldMap(catalogFor("invoices", CUSTOM));
    expect(inv.get("job.owner_name")?.label).toBe("Job: Owner");
    expect(inv.get("job.tags")?.type).toBe("tags");
    expect(inv.get("job.custom.lead_source")?.label).toBe("Job: Lead source");
    expect(inv.get("job.job_number")?.link).toBe("job");
    const jobs = fieldMap(catalogFor("jobs", CUSTOM));
    expect(jobs.get("custom.bid_date")?.type).toBe("date");
    expect([...jobs.keys()].some((k) => k.startsWith("job."))).toBe(false);
  });

  it("ignores custom field keys that aren't plain identifiers", () => {
    const f = fieldMap(catalogFor("jobs", [{ key: "a.b", label: "x", type: "text" }, { key: "__proto__x", label: "y", type: "text" }]));
    expect(f.has("custom.a.b")).toBe(false);
    expect(f.has("custom.__proto__x")).toBe(true);
  });

  it("reads only the record's own keys (no prototype lookups through custom field keys)", () => {
    const jobs = fieldMap(catalogFor("jobs", [{ key: "__proto__", label: "p", type: "text" }, { key: "constructor", label: "c", type: "text" }]));
    const row = { id: "d1", raw: { properties: {} } };
    expect(readField(jobs.get("custom.__proto__")!, row, { asOf: "2026-01-01" })).toBeNull();
    expect(readField(jobs.get("custom.constructor")!, row, { asOf: "2026-01-01" })).toBeNull();
  });

  it("unknown dataset throws", () => {
    expect(() => catalogFor("bills" as never)).toThrow(/Unknown dataset/);
  });

  it("reads columns, raw paths (cents → dollars), custom fields and computed values", () => {
    const jobs = fieldMap(catalogFor("jobs", CUSTOM));
    const row = { id: "d1", owner_name: "Ann", raw: { amount: 123456, labels: [7, 9], properties: { lead_source: "Web" } } };
    const ctx = { asOf: "2026-03-31", tagNames: new Map([["7", "Commercial"]]) };
    expect(readField(jobs.get("owner_name")!, row, ctx)).toBe("Ann");
    expect(readField(jobs.get("amount")!, row, ctx)).toBe(1234.56);
    expect(readField(jobs.get("custom.lead_source")!, row, ctx)).toBe("Web");
    expect(readField(jobs.get("custom.bid_date")!, row, ctx)).toBeNull();
    expect(readField(jobs.get("tags")!, row, ctx)).toEqual(["Commercial", "9"]);

    const inv = fieldMap(catalogFor("invoices"));
    const i = { id: "i1", amount: 100.1, paid_amount: 40.05, credit_applied: 10.02, due_date: "2026-03-01T08:00:00+00:00" };
    expect(readField(inv.get("open_balance")!, i, ctx)).toBe(50.03);
    expect(readField(inv.get("days_past_due")!, i, ctx)).toBe(30);
    expect(readField(inv.get("days_past_due")!, { ...i, paid_amount: 90.08 }, ctx)).toBeNull(); // nothing owed
    expect(readField(inv.get("days_past_due")!, { ...i, due_date: "2026-04-15" }, ctx)).toBe(0); // not yet due
    expect(openBalance({ amount: null })).toBeNull();
  });
});

// ---------- formulas ----------

describe("formula parser", () => {
  const val = (src: string, vars: Record<string, number | null> = {}) => {
    const p = parseFormula(src);
    if (!p.ok) throw new Error(p.error);
    return evaluate(p.expr, (id) => vars[id] ?? null);
  };

  it("precedence, parentheses, unary minus, typographic operators", () => {
    expect(val("1 + 2 * 3")).toBe(7);
    expect(val("(1 + 2) * 3")).toBe(9);
    expect(val("-2 * -(3 - 1)")).toBe(4);
    expect(val("10 − 4 × 2 ÷ 4")).toBe(8);
    expect(val("amount - paid_amount", { amount: 10, paid_amount: 3.5 })).toBe(6.5);
    expect(val("job.contract_total / 2", { "job.contract_total": 9 })).toBe(4.5);
  });

  it("blank values count as 0 unless all are blank; divide by zero is blank", () => {
    expect(val("amount - paid_amount", { amount: 10 })).toBe(10);
    expect(val("amount - paid_amount")).toBeNull();
    expect(val("profit / pre_tax_total", { profit: 5, pre_tax_total: 0 })).toBeNull();
    expect(val("1 / 0")).toBeNull();
  });

  it("collects references", () => {
    const p = parseFormula("(a + b) / a");
    expect(p.ok && p.refs.sort()).toEqual(["a", "b"]);
  });

  it.each([
    ["", /empty/], ["1 +", /ends too early/], ["(1 + 2", /closing parenthesis/], ["1 + 2)", /closing parenthesis/],
    ["a b", /Missing operator/], ["a; drop", /Unexpected ";"/], ["x = 1", /Unexpected "="/], ["constructor.prototype['x']", /Unexpected "\["/],
    ["1".repeat(301), /longer than 300/], ["(".repeat(30) + "1" + ")".repeat(30), /nested too deeply/],
  ])("rejects %s", (src, re) => {
    const p = parseFormula(src);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.error).toMatch(re);
  });
});

// ---------- template schema ----------

describe("template validation: valid definitions", () => {
  it("fills defaults", () => {
    const t = ok({ dataset: "invoices", columns: [{ ref: "number" }] });
    expect(t).toMatchObject({ filters: [], groupBy: [], values: [], rowFormulas: [], summaryFormulas: [], sort: [] });
  });

  it("starter: open invoices by customer, aged", () => {
    ok({
      dataset: "invoices",
      columns: [{ ref: "number" }, { ref: "account_name" }, { ref: "open_balance" }, { ref: "days_past_due" }],
      filters: [{ field: "open_balance", op: "gt", value: 0 }],
      groupBy: [{ field: "account_name" }],
      values: [{ id: "open", agg: "sum", field: "open_balance", label: "Open balance" }],
      sort: [{ ref: "open", dir: "desc" }],
    });
  });

  it("starter: jobs won by month by owner (pivot on a date, relative preset)", () => {
    ok({
      dataset: "jobs",
      filters: [{ field: "won_date", op: "preset", value: { preset: "this_year" } }],
      groupBy: [{ field: "owner_name" }],
      pivot: { field: "won_date", bucket: "month" },
      values: [{ id: "contract", agg: "sum", field: "contract_total" }],
      chart: { type: "bar", values: ["contract"] },
    });
  });

  it("Simeone: open bids / total bids by owner, by count and amount, conditional aggregates + summary formulas", () => {
    ok({
      dataset: "bids",
      filters: [{ field: "estimate_date", op: "between", ask: true }, { field: "job.tags", op: "has_any", value: ["Commercial"] }],
      groupBy: [{ field: "owner_name" }, { field: "estimate_date", bucket: "month" }],
      values: [
        { id: "open_count", agg: "count", where: [{ field: "status", op: "any_of", value: ["Draft", "Sent"] }], label: "Open bids" },
        { id: "total_count", agg: "count", label: "Total bids" },
        { id: "open_amount", agg: "sum", field: "amount", where: [{ field: "status", op: "any_of", value: ["Draft", "Sent"] }] },
        { id: "total_amount", agg: "sum", field: "amount" },
      ],
      summaryFormulas: [
        { id: "open_pct", label: "Open %", expr: "open_count / total_count", format: "percent" },
        { id: "open_amount_pct", label: "Open % (amount)", expr: "open_amount / total_amount", format: "percent" },
      ],
      sort: [{ ref: "open_pct", dir: "desc" }],
      topN: 10,
    });
  });

  it("row formulas over numeric fields and earlier formulas; usable as columns and summed", () => {
    ok({
      dataset: "bids",
      columns: [{ ref: "number" }, { ref: "net" }, { ref: "net_half" }],
      rowFormulas: [
        { id: "net", label: "Total − Profit", expr: "amount − profit", format: "money" },
        { id: "net_half", label: "Half", expr: "net / 2", format: "money" },
      ],
      values: [{ id: "net_sum", agg: "sum", field: "net" }],
    });
  });

  it("custom fields and job fields through the job link", () => {
    ok({
      dataset: "purchase_orders",
      columns: [{ ref: "number" }, { ref: "job.custom.lead_source" }],
      filters: [{ field: "job.custom.bid_date", op: "preset", value: { preset: "last_n_days", n: 30 } }],
      groupBy: [{ field: "job.pipeline_name" }],
    }, CUSTOM);
  });

  it("every operator with a valid value", () => {
    ok({
      dataset: "invoices", columns: [{ ref: "number" }],
      filters: [
        { field: "status", op: "is", value: "Paid" }, { field: "status", op: "is_not", value: "Void" },
        { field: "status", op: "any_of", value: ["Sent", "Viewed"] }, { field: "account_name", op: "contains", value: "Floor" },
        { field: "payment_term", op: "is_empty" }, { field: "payment_term", op: "is_not_empty" },
        { field: "amount", op: "eq", value: 1 }, { field: "amount", op: "ne", value: 1 }, { field: "amount", op: "gt", value: 1 },
        { field: "amount", op: "gte", value: 1 }, { field: "amount", op: "lt", value: 1 }, { field: "amount", op: "lte", value: 1 },
        { field: "amount", op: "between", value: [1, 2] },
        { field: "due_date", op: "on", value: "2026-02-28" }, { field: "due_date", op: "before", value: "2026-01-01" },
        { field: "due_date", op: "after", value: "2026-01-01" }, { field: "due_date", op: "between", value: ["2026-01-01", "2026-12-31"] },
        { field: "is_deposit", op: "is_true" }, { field: "is_deposit", op: "is_false" },
        { field: "job.tags", op: "has_all", value: ["A", "B"] },
      ],
    });
  });
});

describe("template validation: invalid definitions name the problem", () => {
  it("shape errors (zod) with paths", () => {
    expect(validateTemplate({ dataset: "invoices" }).ok).toBe(false); // no schemaVersion
    expect(errs({ dataset: "bills", columns: [] })[0]).toMatch(/^dataset: /);
    expect(errs({ dataset: "invoices", columns: [{ ref: "number", extra: 1 }] })[0]).toMatch(/columns\.0: Unrecognized key/);
    expect(errs({ dataset: "invoices", columns: Array.from({ length: 31 }, () => ({ ref: "number" })) })[0]).toMatch(/columns: .*30/);
    expect(errs({ dataset: "invoices", columns: [{ ref: "number" }], values: [{ id: "Bad Id", agg: "count" }] })[0]).toMatch(/values\.0\.id/);
    expect(errs({ dataset: "invoices", columns: [{ ref: "number" }], groupBy: [{ field: "status" }, { field: "account_name" }, { field: "payment_term" }] })[0]).toMatch(/groupBy/);
  });

  it("unknown fields, by dataset (and Job fields need the job. prefix)", () => {
    expect(errs({ dataset: "invoices", columns: [{ ref: "vendor_name" }] })).toEqual(['Column 1: "vendor_name" isn\'t a field of Invoices']);
    expect(errs({ dataset: "invoices", columns: [{ ref: "pipeline_name" }] })[0]).toMatch(/isn't a field of Invoices/);
    expect(errs({ dataset: "jobs", columns: [{ ref: "custom.nope" }] }, CUSTOM)[0]).toMatch(/"custom.nope" isn't a field of Jobs/);
  });

  it("operators that don't fit the type, and bad values", () => {
    const e = errs({
      dataset: "invoices", columns: [{ ref: "number" }],
      filters: [
        { field: "due_date", op: "contains", value: "x" },
        { field: "amount", op: "between", value: [5, 1] },
        { field: "due_date", op: "on", value: "2026-02-30" },
        { field: "due_date", op: "preset", value: { preset: "last_n_days" } },
        { field: "due_date", op: "preset", value: { preset: "next_week" } },
        { field: "status", op: "any_of", value: [] },
        { field: "status", op: "is", value: "" },
        { field: "is_deposit", op: "is_true", value: true },
        { field: "job.tags", op: "is", value: "x" },
      ],
    });
    expect(e).toEqual([
      'Filter 1 ("Due Date"): "contains" isn\'t available for dates',
      'Filter 2 ("Amount" between): needs two numbers, low to high',
      'Filter 3 ("Due Date" on): needs a date (YYYY-MM-DD)',
      'Filter 4 ("Due Date" relative date): needs a number of days (1–3650)',
      expect.stringMatching(/^Filter 5 \("Due Date" relative date\): needs one of: today/),
      'Filter 6 ("Status" is any of): needs a list of 1–100 values',
      'Filter 7 ("Status" is): needs a value (up to 200 characters)',
      'Filter 8 ("Deposit" is yes): takes no value',
      'Filter 9 ("Job: Tags"): "is" isn\'t available for tags',
    ]);
  });

  it("'Ask when running' filters may omit the value, but a given default must be valid", () => {
    ok({ dataset: "invoices", columns: [{ ref: "number" }], filters: [{ field: "invoice_date", op: "between", ask: true }] });
    expect(errs({ dataset: "invoices", columns: [{ ref: "number" }], filters: [{ field: "invoice_date", op: "between", ask: true, value: ["x", "y"] }] })[0]).toMatch(/needs two dates/);
  });

  it("aggregates that don't fit the field; percents point to a summary formula", () => {
    const e = errs({
      dataset: "bids",
      values: [
        { id: "a", agg: "sum", field: "status" },
        { id: "b", agg: "avg", field: "margin_pct" },
        { id: "c", agg: "sum" },
        { id: "d", agg: "count", where: [{ field: "status", op: "gt", value: 1 }] },
      ],
    });
    expect(e[0]).toBe('Value 1: "Status" can\'t be summed');
    expect(e[1]).toMatch(/"Margin %" can't be averaged; use a summary formula/);
    expect(e[2]).toBe("Value 3: choose a field to sum");
    expect(e[3]).toBe('Value 4, condition 1 ("Status"): ">" isn\'t available for text fields');
  });

  it("formulas: syntax, unknown and non-numeric references, order, ids", () => {
    const e = errs({
      dataset: "invoices", columns: [{ ref: "number" }],
      rowFormulas: [
        { id: "a", label: "Broken", expr: "amount +" },
        { id: "b", label: "Text math", expr: "amount - status" },
        { id: "c", label: "Forward ref", expr: "d * 2" },
        { id: "d", label: "Fine", expr: "amount * 2" },
        { id: "amount", label: "Shadow", expr: "1" },
      ],
      values: [{ id: "total", agg: "sum", field: "amount" }, { id: "total", agg: "count" }],
      summaryFormulas: [{ id: "s", label: "Bad ref", expr: "total / amount" }],
    });
    expect(e).toEqual(expect.arrayContaining([
      'Value "total": the id is used twice',
      'Calculated column "amount": this id is already a field name; pick another',
      'Calculated column "Broken": Formula ends too early',
      'Calculated column "Text math": "Status" isn\'t a number or a date, so it can\'t be used in a formula',
      'Calculated column "Forward ref": "d" isn\'t a field or an earlier calculated column',
      'Summary formula "Bad ref": "amount" isn\'t a value or an earlier summary formula',
    ]));
  });

  it("grouping, pivot, sort, top N and chart rules", () => {
    const e = errs({
      dataset: "invoices",
      columns: [{ ref: "number" }, { ref: "number" }],
      groupBy: [{ field: "amount" }, { field: "invoice_date" }],
      pivot: { field: "status", bucket: "month" },
      sort: [{ ref: "tax_amount", dir: "asc" }],
      chart: { type: "line", values: ["nope"] },
    });
    expect(e).toEqual(expect.arrayContaining([
      'Columns: "Invoice" added more than once',
      'Row grouping 1: "Amount" can\'t be grouped (only text, date and yes/no fields)',
      'Row grouping 2: choose how to group "Invoice Date" (day, week, month, quarter or year)',
      'Split into columns by: "Status" isn\'t a date, so it can\'t be split by month',
      "Split into columns by: add at least one value (e.g. a sum or count) to show in the columns",
      'Sort 1: "Tax" isn\'t a column, value, summary formula or grouping in this report',
      'Chart: "nope" isn\'t a value or summary formula',
    ]));
    expect(errs({ dataset: "invoices", columns: [{ ref: "number" }], topN: 5 })).toEqual(["Top N needs a sort (which rows are the top ones?)"]);
    expect(errs({ dataset: "invoices" })).toEqual(["Add at least one column or value"]);
    expect(errs({ dataset: "invoices", values: [{ id: "n", agg: "count" }], groupBy: [{ field: "status" }], pivot: { field: "status" } }))
      .toEqual(['Split into columns by: "Status" is already a row grouping']);
    expect(errs({ dataset: "invoices", values: [{ id: "n", agg: "count" }], chart: { type: "bar", values: ["n"] } }))
      .toEqual(["Chart: add a row grouping or split into columns to chart"]);
  });
});

// ---------- visibility ----------

describe("template visibility and org scoping", () => {
  const shared = { org_id: "A", created_by: "ann", visibility: "org" as const, deleted_at: null };
  const priv = { ...shared, visibility: "private" as const };
  const ann = { orgId: "A", userId: "ann" };
  const bob = { orgId: "A", userId: "bob" };
  const annInB = { orgId: "B", userId: "ann" };

  it("shared: everyone in the org sees, runs and duplicates; only the creator edits or deletes", () => {
    expect([canView(shared, bob), canDuplicate(shared, bob), canEdit(shared, bob), canDelete(shared, bob)]).toEqual([true, true, false, false]);
    expect([canView(shared, ann), canEdit(shared, ann), canDelete(shared, ann)]).toEqual([true, true, true]);
  });

  it("private: only the creator", () => {
    expect([canView(priv, bob), canDuplicate(priv, bob), canEdit(priv, bob)]).toEqual([false, false, false]);
    expect([canView(priv, ann), canEdit(priv, ann)]).toEqual([true, true]);
  });

  it("never across orgs (even for the creator), never when deleted, never without an org", () => {
    expect([canView(shared, annInB), canEdit(shared, annInB), canView(priv, annInB)]).toEqual([false, false, false]);
    expect(canView({ ...shared, deleted_at: "2026-01-01T00:00:00Z" }, ann)).toBe(false);
    expect(canEdit({ ...shared, deleted_at: "2026-01-01T00:00:00Z" }, ann)).toBe(false);
    expect(canView({ ...shared, org_id: "" }, { orgId: "", userId: "ann" })).toBe(false);
  });
});

describe("Job: Job # and Job Name as one field", () => {
  it("shows both when the job has both, else whichever it has; links to the job; the separate fields stay valid but hidden", async () => {
    const { jobLabel } = await import("./catalog");
    expect(jobLabel("1042", "Smith Kitchen")).toBe("1042 - Smith Kitchen");
    expect(jobLabel(null, "Smith Kitchen")).toBe("Smith Kitchen");
    expect(jobLabel("  ", " Smith Kitchen ")).toBe("Smith Kitchen");
    expect(jobLabel("1042", "")).toBe("1042");
    expect(jobLabel(null, null)).toBeNull();
    const wo = fieldMap(catalogFor("work_orders"));
    expect(wo.get("job.job")).toMatchObject({ label: "Job", link: "job" });
    expect(wo.get("job.job_number")?.hidden).toBe(true);
    expect(fieldMap(catalogFor("jobs")).get("job")).toMatchObject({ label: "Job", link: "job" });
    // a saved report that uses the separate fields still validates
    expect(validateTemplate({ schemaVersion: 1, dataset: "work_orders", columns: [{ ref: "job.job_number" }, { ref: "job.name" }] }).ok).toBe(true);
  });
});
