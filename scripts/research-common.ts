// Shared by the research scripts (research.ts, discover.ts): loads every
// prepared weekday, runs the Box Range Kit port on it, and provides the trade
// walker and small statistics helpers. Results are in R: stop checked before
// target on the same candle, nothing resolved on the entry candle.

import fs from "node:fs";
import path from "node:path";
import appConfig from "../app.config.json" with { type: "json" };
import boxRangeKitConfig from "../pine/indicator/box_range_kit/config.json" with { type: "json" };
import indicator from "../pine/indicator/box_range_kit/box_range_kit";
import { buildContext, eventsEnd, type DayFile, type IndexFile } from "../lib/context";
import { zoned } from "../lib/time";
import type { Bar, IndicatorOutput } from "../lib/types";

export const cfg: any = { ...appConfig, ...boxRangeKitConfig };
export const TZ: string = cfg.timeZone;
export const root = path.resolve(import.meta.dirname, "..");
export const MIN = 60000;

export interface Day {
  date: string;
  weekday: number; // 1 Mon … 5 Fri
  bars: Bar[];
  out: IndicatorOutput;
  lv: Record<string, number>; // key line id → price
  names: Record<string, string>; // key line id → label
  H: number; // today's box height
  refH: number; // causal unit: median box height of the previous 10 days
  vwap: Map<number, number>; // session VWAP from 9:30
  ema21: number[]; // EMA 21 aligned with bars (all bars, not only from 9:30)
  prev?: { o: number; h: number; l: number; c: number }; // previous CFD day
  period: number; // 0,1,2 = first/middle/last third of the sample
  T: (hhmm: string) => number;
}

/** Loads all weekdays that have a box, a 10-day box history and a full NY session (to 15:59). */
export function loadDays(): Day[] {
  const dataDir = path.join(root, "public/data");
  const index: IndexFile = JSON.parse(fs.readFileSync(path.join(dataDir, "index.json"), "utf8"));
  const dayIdx = new Map(index.days.map((d, i) => [d.key, i]));
  const days: Day[] = [];
  const boxHist: number[] = [];
  for (const { key: date } of index.days) {
    const dow = new Date(date + "T12:00:00Z").getUTCDay();
    if (dow < 1 || dow > 5) continue;
    const file: DayFile = JSON.parse(fs.readFileSync(path.join(dataDir, "days", `${date}.json`), "utf8"));
    const ctx = buildContext(file, index, cfg, eventsEnd(date, cfg));
    const out = indicator(ctx, cfg);
    const H = Number(out.stats.box_height);
    const refH = boxHist.length >= 5 ? median(boxHist.slice(-10)) : NaN;
    if (H > 0) boxHist.push(H);
    const T = (hhmm: string) => zoned(date, hhmm, TZ);
    const bars = ctx.bars;
    const full = bars.some((b) => b.t === T("15:59"));
    if (!(H > 0) || !(refH > 0) || !full) continue;
    const lv: Record<string, number> = {};
    const names: Record<string, string> = {};
    for (const l of out.lines)
      if (l.key) {
        lv[l.id] = l.price;
        names[l.id] = l.name;
      }
    const vwap = new Map<number, number>();
    for (const c of out.curves) if (c.id === "dyn_vwap") for (const p of c.points) vwap.set(p.t, p.v);
    const ema21: number[] = [];
    const a = 2 / 22;
    bars.forEach((b, i) => ema21.push(i ? ema21[i - 1] + a * (b.c - ema21[i - 1]) : b.c));
    const pi = dayIdx.get(date)!;
    days.push({ date, weekday: dow, bars, out, lv, names, H, refH, vwap, ema21, prev: pi > 0 ? index.days[pi - 1] : undefined, period: 0, T });
  }
  days.forEach((d, i) => (d.period = Math.min(2, Math.floor((i * 3) / days.length))));
  return days;
}

// ───────── Bars and trades ─────────

/** First bar index with t >= time. */
export function idxAt(bars: Bar[], t: number) {
  let lo = 0,
    hi = bars.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (bars[m].t < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}
/** Close of the last bar that opens before t. */
export function closeBefore(bars: Bar[], t: number) {
  const i = idxAt(bars, t) - 1;
  return i >= 0 ? bars[i].c : NaN;
}

export interface Path {
  mfe: number; // best excursion in R before any stop
  stopped: boolean;
  endR: number; // R at the time exit if never stopped
}
/** Walks the bars after entry candle i, up to (not including) the bar opening at endT. Stop first. */
export function walk(bars: Bar[], i: number, dir: number, entry: number, stop: number, endT: number): Path {
  const risk = Math.abs(entry - stop);
  let mfe = 0;
  let last = entry;
  for (let k = i + 1; k < bars.length && bars[k].t < endT; k++) {
    const b = bars[k];
    if (dir > 0 ? b.l <= stop : b.h >= stop) return { mfe, stopped: true, endR: -1 };
    mfe = Math.max(mfe, (((dir > 0 ? b.h : b.l) - entry) * dir) / risk);
    last = b.c;
  }
  return { mfe, stopped: false, endR: ((last - entry) * dir) / risk };
}
/** R for a fixed target of `rr` from one walk; Infinity = time exit only. */
export function rAt(p: Path, rr: number) {
  if (p.mfe >= rr) return rr;
  return p.stopped ? -1 : p.endR;
}

export function hhmm(t: number) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);
}

// ───────── Statistics ─────────

export function median(a: number[]) {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
export function quantile(a: number[], q: number) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
}
export function mean(a: number[]) {
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
}
export function sd(a: number[]) {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1));
}
export function tstat(a: number[]) {
  return a.length > 2 ? mean(a) / (sd(a) / Math.sqrt(a.length)) : NaN;
}
export const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "–");
export const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(0)}%` : "–");

// ───────── Markdown ─────────

export class Report {
  md: string[] = [];
  h(level: number, text: string) {
    this.md.push("", `${"#".repeat(level)} ${text}`, "");
  }
  p(text: string) {
    this.md.push(text, "");
  }
  table(head: string[], rows: (string | number)[][]) {
    this.md.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`);
    for (const r of rows) this.md.push(`| ${r.join(" | ")} |`);
    this.md.push("");
  }
  toString() {
    return this.md.join("\n") + "\n";
  }
}
