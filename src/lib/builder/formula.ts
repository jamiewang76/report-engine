/**
 * Safe arithmetic formulas for the Report Builder (no eval, no functions, no property access).
 *
 *   expr   := term (("+" | "-") term)*
 *   term   := factor (("*" | "/") factor)*
 *   factor := number | ref | "(" expr ")" | "-" factor
 *   ref    := field / value id, e.g. pre_tax_total, job.contract_total, open_bids
 *
 * The typographic operators − × ÷ are accepted too. Evaluation: blanks count as 0 unless every referenced value is
 * blank (then the result is blank); division by zero gives blank (shown as "–").
 */

export type Expr =
  | { k: "num"; v: number }
  | { k: "ref"; id: string }
  | { k: "neg"; e: Expr }
  | { k: "bin"; op: "+" | "-" | "*" | "/"; l: Expr; r: Expr };

export type ParseResult = { ok: true; expr: Expr; refs: string[] } | { ok: false; error: string };

const MAX_LENGTH = 300;
const MAX_TOKENS = 80;
const MAX_DEPTH = 20;

type Tok = { t: "num"; v: number } | { t: "ref"; v: string } | { t: "op"; v: "+" | "-" | "*" | "/" } | { t: "(" } | { t: ")" };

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
    if (c === "(" || c === ")") { out.push({ t: c }); i++; continue; }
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
    if (t.t === "ref") { refs.add(t.v); return { k: "ref", id: t.v }; }
    if (t.t === "op" && t.v === "-") return { k: "neg", e: factor(depth + 1) };
    if (t.t === "(") {
      const e = expr(depth + 1);
      if (toks[p++]?.t !== ")") throw new Error("Missing closing parenthesis");
      return e;
    }
    throw new Error(t.t === ")" ? "Unexpected closing parenthesis" : `Unexpected "${t.v}"`); // only an operator is left here
  }

  try {
    const e = expr(0);
    if (p < toks.length) throw new Error(toks[p].t === ")" ? "Unexpected closing parenthesis" : "Missing operator between values");
    return { ok: true, expr: e, refs: [...refs] };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** Evaluate with `get(id)` returning a number or null (blank). Returns null for blank or division by zero. */
export function evaluate(e: Expr, get: (id: string) => number | null): number | null {
  let seen = 0, blank = 0;
  const ev = (x: Expr): number | null => {
    switch (x.k) {
      case "num": return x.v;
      case "ref": {
        seen++;
        const v = get(x.id);
        if (v == null || !Number.isFinite(v)) { blank++; return 0; }
        return v;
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
  const v = ev(e);
  if (seen > 0 && blank === seen) return null;
  return v == null || !Number.isFinite(v) ? null : v;
}
