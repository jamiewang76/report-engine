/**
 * Safe arithmetic formulas for the Report Builder (no eval, no property access; two functions).
 *
 *   expr   := term (("+" | "-") term)*
 *   term   := factor (("*" | "/") factor)*
 *   factor := number | ref | fn "(" [expr ("," expr)*] ")" | "(" expr ")" | "-" factor
 *   ref    := field / value id, e.g. pre_tax_total, job.contract_total, open_bids
 *   fn     := DAYS (date_a, date_b: days from b to a, = date_a - date_b) | TODAY () (the org's today)
 *
 * Dates (calculated columns only): date - date = whole days (formulaType checks that a date is used no other way).
 * The typographic operators − × ÷ are accepted too. Evaluation: blanks count as 0 unless every referenced value is
 * blank (then the result is blank); a blank date makes the result blank; division by zero gives blank (shown as "–").
 */

export type Expr =
  | { k: "num"; v: number }
  | { k: "ref"; id: string }
  | { k: "neg"; e: Expr }
  | { k: "bin"; op: "+" | "-" | "*" | "/"; l: Expr; r: Expr }
  | { k: "fn"; name: FnName; args: Expr[] };

export const FUNCTIONS = { DAYS: 2, TODAY: 0 } as const; // name → number of arguments
export type FnName = keyof typeof FUNCTIONS;

export type ParseResult = { ok: true; expr: Expr; refs: string[] } | { ok: false; error: string };

const MAX_LENGTH = 300;
const MAX_TOKENS = 80;
const MAX_DEPTH = 20;

type Tok = { t: "num"; v: number } | { t: "ref"; v: string } | { t: "op"; v: "+" | "-" | "*" | "/" } | { t: "(" } | { t: ")" } | { t: "," };

function tokenize(src: string): Tok[] | string {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+(\.\d+)?|\.\d+)/.exec(src.slice(i));
      if (!m) return `Bad number at position ${i + 1}`;
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i))!;
      out.push({ t: "ref", v: m[0] });
      i += m[0].length;
      continue;
    }
    const op = ({ "+": "+", "-": "-", "−": "-", "*": "*", "×": "*", "/": "/", "÷": "/" } as const)[c as "+"];
    if (op) { out.push({ t: "op", v: op }); i++; continue; }
    if (c === "(" || c === ")" || c === ",") { out.push({ t: c }); i++; continue; }
    return `Unexpected "${c}" at position ${i + 1}`;
  }
  return out;
}

export function parseFormula(src: string): ParseResult {
  if (typeof src !== "string" || !src.trim()) return { ok: false, error: "Formula is empty" };
  if (src.length > MAX_LENGTH) return { ok: false, error: `Formula is longer than ${MAX_LENGTH} characters` };
  const tokenized = tokenize(src);
  if (typeof tokenized === "string") return { ok: false, error: tokenized };
  const toks: Tok[] = tokenized;
  if (toks.length > MAX_TOKENS) return { ok: false, error: "Formula is too long" };
  let p = 0;
  const refs = new Set<string>();
  const peek = () => toks[p];

  function expr(depth: number): Expr {
    if (depth > MAX_DEPTH) throw new Error("Formula is nested too deeply");
    let l = term(depth);
    for (let t = peek(); t?.t === "op" && (t.v === "+" || t.v === "-"); t = peek()) {
      p++;
      l = { k: "bin", op: t.v, l, r: term(depth) };
    }
    return l;
  }
  function term(depth: number): Expr {
    let l = factor(depth);
    for (let t = peek(); t?.t === "op" && (t.v === "*" || t.v === "/"); t = peek()) {
      p++;
      l = { k: "bin", op: t.v, l, r: factor(depth) };
    }
    return l;
  }
  function factor(depth: number): Expr {
    const t = toks[p++];
    if (!t) throw new Error("Formula ends too early");
    if (t.t === "num") return { k: "num", v: t.v };
    if (t.t === "ref" && peek()?.t === "(") {
      const name = t.v.toUpperCase() as FnName;
      if (!(name in FUNCTIONS)) throw new Error(`Unknown function ${t.v}() (available: DAYS(date_a, date_b), TODAY())`);
      p++; // (
      const args: Expr[] = [];
      if (peek()?.t !== ")") {
        args.push(expr(depth + 1));
        while (peek()?.t === ",") { p++; args.push(expr(depth + 1)); }
      }
      if (toks[p++]?.t !== ")") throw new Error(`Missing closing parenthesis after ${name}(`);
      if (args.length !== FUNCTIONS[name]) throw new Error(name === "DAYS" ? "DAYS needs two dates: DAYS(later_date, earlier_date)" : "TODAY takes nothing: TODAY()");
      return { k: "fn", name, args };
    }
    if (t.t === "ref") { refs.add(t.v); return { k: "ref", id: t.v }; }
    if (t.t === "op" && t.v === "-") return { k: "neg", e: factor(depth + 1) };
    if (t.t === "(") {
      const e = expr(depth + 1);
      if (toks[p++]?.t !== ")") throw new Error("Missing closing parenthesis");
      return e;
    }
    throw new Error(t.t === ")" ? "Unexpected closing parenthesis" : t.t === "," ? "Unexpected comma" : `Unexpected "${t.v}"`); // only an operator is left here
  }

  try {
    const e = expr(0);
    if (p < toks.length) throw new Error(toks[p].t === ")" ? "Unexpected closing parenthesis" : toks[p].t === "," ? "Unexpected comma" : "Missing operator between values");
    return { ok: true, expr: e, refs: [...refs] };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export type ValueKind = "number" | "date";

/** Whether a formula uses functions (DAYS, TODAY). */
export const usesFunctions = (e: Expr): boolean =>
  e.k === "fn" || (e.k === "neg" && usesFunctions(e.e)) || (e.k === "bin" && (usesFunctions(e.l) || usesFunctions(e.r)));

/**
 * The kind of a formula's result, or why dates are misused. Dates may only be subtracted from each other (= days) or
 * passed to DAYS; anything else with a date (date + 7, date * 2, -date, a date on its own) is an error.
 */
export function formulaType(e: Expr, kindOf: (id: string) => ValueKind): { ok: true; kind: ValueKind } | { ok: false; error: string } {
  const MISUSE = "a date can only be subtracted from another date (giving days), e.g. bid_due_at - created_on, or used in DAYS(later, earlier)";
  const t = (x: Expr): ValueKind => {
    switch (x.k) {
      case "num": return "number";
      case "ref": return kindOf(x.id);
      case "neg": if (t(x.e) === "date") throw new Error(MISUSE); return "number";
      case "fn":
        if (x.name === "TODAY") return "date";
        if (x.args.some((a) => t(a) !== "date")) throw new Error("DAYS needs two dates, e.g. DAYS(bid_due_at, created_on)");
        return "number";
      case "bin": {
        const l = t(x.l), r = t(x.r);
        if (l === "number" && r === "number") return "number";
        if (l === "date" && r === "date" && x.op === "-") return "number";
        throw new Error(MISUSE);
      }
    }
  };
  try {
    const kind = t(e);
    return kind === "date" ? { ok: false, error: `the result is a date; ${MISUSE}` } : { ok: true, kind };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

const BLANK_DATE = Symbol("blank date");

/**
 * Evaluate with `get(id)` returning a number or null (blank). Returns null for blank or division by zero.
 * Dates come in as whole day numbers (opts.isDate says which refs are dates; any blank one blanks the result) and
 * TODAY() is opts.today (a day number).
 */
export function evaluate(e: Expr, get: (id: string) => number | null, opts: { isDate?: (id: string) => boolean; today?: number | null } = {}): number | null {
  let seen = 0, blank = 0;
  const ev = (x: Expr): number | null => {
    switch (x.k) {
      case "num": return x.v;
      case "ref": {
        seen++;
        const v = get(x.id);
        if (v == null || !Number.isFinite(v)) {
          if (opts.isDate?.(x.id)) throw BLANK_DATE; // blank date in → blank out
          blank++; return 0;
        }
        return v;
      }
      case "fn": {
        if (x.name === "TODAY") { if (opts.today == null) throw BLANK_DATE; return opts.today; }
        const a = ev(x.args[0]), b = ev(x.args[1]);
        return a == null || b == null ? null : a - b;
      }
      case "neg": { const v = ev(x.e); return v == null ? null : -v; }
      case "bin": {
        const l = ev(x.l), r = ev(x.r);
        if (l == null || r == null) return null;
        if (x.op === "+") return l + r;
        if (x.op === "-") return l - r;
        if (x.op === "*") return l * r;
        return r === 0 ? null : l / r;
      }
    }
  };
  let v: number | null;
  try { v = ev(e); } catch (err) { if (err === BLANK_DATE) return null; throw err; }
  if (seen > 0 && blank === seen) return null;
  return v == null || !Number.isFinite(v) ? null : v;
}
