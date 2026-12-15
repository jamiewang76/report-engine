"use client";
import { useState } from "react";
import type { OutValue, ValueCells } from "@/lib/builder/engine";
import type { SlimResult } from "./ResultView";
import { show } from "./ui";

/**
 * The report's optional chart (builder step 9): bar or line, x = the split-into-columns field when there is one, else the
 * first row grouping; y = one or two values on ONE axis. Validated palette (dataviz reference: blue, orange; CVD ΔE 26.6);
 * orange is under 3:1 on white, so the legend + the table below always carry the numbers too.
 */

const SERIES = ["#257de0", "#f47230"];
const INK = "#191919", INK2 = "#666666", GRID = "#eaecf0";
const W = 760, H = 260, PAD = { l: 64, r: 12, t: 12, b: 44 };

type Point = { label: string; values: (number | null)[] };

function pointsOf(r: Extract<SlimResult, { status: "ok" }>, ids: string[]): Point[] {
  const pick = (cells: ValueCells | undefined) => ids.map((id) => { const v = cells?.[id]; return typeof v === "number" && Number.isFinite(v) ? v : null; });
  if (r.pivot) return r.pivot.columns.map((c) => ({ label: c.label, values: pick(r.pivot!.totals[c.key]) }));
  return r.groups.map((g) => ({ label: g.label, values: pick(g.values) }));
}

const nice = (max: number) => {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= max) ?? max;
};
const short = (format: string, v: number) => {
  if (format === "percent") return show("percent", v).text;
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M` : a >= 1e3 ? `${(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K` : String(Math.round(v * 100) / 100);
  return format === "money" ? `$${s}` : s;
};

export default function Chart({ result: r, chart }: { result: SlimResult; chart: { type: "bar" | "line"; values: string[] } | undefined }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!chart || r.status !== "ok" || (!r.groups.length && !r.pivot)) return null;
  const series = chart.values.map((id) => r.values.find((v) => v.id === id)).filter((v): v is OutValue => !!v).slice(0, 2);
  if (!series.length) return null;
  const all = pointsOf(r, series.map((s) => s.id));
  const pts = chart.type === "bar" ? all.slice(0, 30) : all;
  if (!pts.length) return null;
  const nums = pts.flatMap((p) => p.values.filter((v): v is number => v != null));
  const top = nice(Math.max(0, ...nums));
  const bottom = Math.min(0, ...nums) < 0 ? -nice(-Math.min(...nums)) : 0;
  const iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
  const y = (v: number) => PAD.t + ih - ((v - bottom) / (top - bottom)) * ih;
  const band = iw / pts.length;
  const x = (i: number) => PAD.l + band * i + band / 2;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => bottom + (top - bottom) * f);
  const fmt = series[0].format;
  const every = Math.ceil(pts.length / 12); // label at most ~12 x ticks

  // Bars: thin, 2px surface gap between a group's bars, 4px rounded data end anchored to the baseline.
  const barW = Math.max(4, Math.min(28, (band * 0.7 - (series.length - 1) * 2) / series.length));
  const bar = (i: number, s: number, v: number) => {
    const bx = x(i) - (series.length * barW + (series.length - 1) * 2) / 2 + s * (barW + 2);
    const y0 = y(0), y1 = y(v), h = Math.abs(y0 - y1), r4 = Math.min(4, h, barW / 2);
    const up = v >= 0;
    const top_ = up ? y1 : y0, bot = up ? y0 : y1;
    const d = up
      ? `M${bx},${bot} V${top_ + r4} Q${bx},${top_} ${bx + r4},${top_} H${bx + barW - r4} Q${bx + barW},${top_} ${bx + barW},${top_ + r4} V${bot} Z`
      : `M${bx},${top_} V${bot - r4} Q${bx},${bot} ${bx + r4},${bot} H${bx + barW - r4} Q${bx + barW},${bot} ${bx + barW},${bot - r4} V${top_} Z`;
    return <path key={`${i}-${s}`} d={d} fill={SERIES[s]} />;
  };

  const hp = hover != null ? pts[hover] : null;
  return (
    <figure style={{ margin: 0, background: "#fff", border: "1px solid #e4e7ec", borderRadius: 12, padding: "12px 12px 6px", position: "relative" }}>
      {series.length > 1 && (
        <div style={{ display: "flex", gap: 14, fontSize: 12, color: INK2, marginBottom: 4 }}>
          {series.map((s, i) => (
            <span key={s.id} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 10, height: 10, borderRadius: 2, background: SERIES[i] }} />{s.label}
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${chart.type === "bar" ? "Bar" : "Line"} chart of ${series.map((s) => s.label).join(" and ")}`} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#d0d5dd" : GRID} strokeWidth={1} />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill={INK2}>{short(fmt, t)}</text>
          </g>
        ))}
        {pts.map((p, i) => i % every === 0 && (
          <text key={i} x={x(i)} y={H - PAD.b + 16} textAnchor="middle" fontSize={11} fill={INK2}>{p.label.length > 14 ? p.label.slice(0, 13) + "…" : p.label}</text>
        ))}
        {hover != null && <rect x={PAD.l + band * hover} y={PAD.t} width={band} height={ih} fill="#f2f4f7" />}
        {chart.type === "bar"
          ? pts.flatMap((p, i) => p.values.map((v, s) => (v == null ? null : bar(i, s, v))))
          : series.map((_, s) => {
              const line = pts.map((p, i) => (p.values[s] == null ? null : `${x(i)},${y(p.values[s]!)}`)).filter(Boolean).join(" ");
              return (
                <g key={s}>
                  <polyline points={line} fill="none" stroke={SERIES[s]} strokeWidth={2} strokeLinejoin="round" />
                  {pts.map((p, i) => p.values[s] == null ? null : <circle key={i} cx={x(i)} cy={y(p.values[s]!)} r={hover === i ? 5 : 4} fill={SERIES[s]} stroke="#fff" strokeWidth={2} />)}
                </g>
              );
            })}
        {pts.map((_, i) => <rect key={i} x={PAD.l + band * i} y={PAD.t} width={band} height={ih + 20} fill="transparent" onMouseEnter={() => setHover(i)} />)}
      </svg>
      {hp && (
        <div style={{ position: "absolute", top: 8, right: 12, background: "#fff", border: "1px solid #e4e7ec", borderRadius: 8, padding: "6px 10px", fontSize: 12, color: INK, boxShadow: "0 2px 8px rgba(16,24,40,.08)", pointerEvents: "none" }}>
          <div style={{ fontWeight: 600, marginBottom: 2 }}>{hp.label}</div>
          {series.map((s, i) => (
            <div key={s.id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: SERIES[i] }} />{s.label}: <b>{show(s.format, hp.values[i]).text}</b>
            </div>
          ))}
        </div>
      )}
      {chart.type === "bar" && all.length > pts.length && <figcaption style={{ fontSize: 12, color: INK2 }}>Showing the first 30 of {all.length}; the table below has them all.</figcaption>}
    </figure>
  );
}
