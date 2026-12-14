// Hypothesis research over the prepared 1-minute days.
//
//   pnpm research            → output/research/report.md + one CSV per test
//
// Every test is a mechanical rule run over every weekday, with results in R
// (stop checked before target on the same candle, nothing resolved on the
// entry candle, flat at 16:00 NY). Each test reports controls so a number can
// be judged: the same entries taken the other way, random "placebo" lines,
// and the result in three equal time periods (an edge should hold in each).
//
// Distances use a causal unit, `refH` = median box height of the previous
// 10 days, so trades taken before 9:45 never peek at today's box.

import fs from "node:fs";
import path from "node:path";
import appConfig from "../app.config.json" with { type: "json" };
import boxRangeKitConfig from "../pine/indicator/box_range_kit/config.json" with { type: "json" };
import indicator from "../pine/indicator/box_range_kit/box_range_kit";
import { buildContext, eventsEnd, type DayFile, type IndexFile } from "../lib/context";
import { findEvents, toCsv } from "../lib/events";
import { zoned } from "../lib/time";
import type { Bar, IndicatorOutput } from "../lib/types";

const cfg: any = { ...appConfig, ...boxRangeKitConfig };
const TZ = cfg.timeZone;
const root = path.resolve(import.meta.dirname, "..");
const dataDir = path.join(root, "public/data");
const outDir = path.join(root, "output/research");
fs.mkdirSync(outDir, { recursive: true });

// ───────────────────────── Load ─────────────────────────

interface Day {
  date: string;
  weekday: number;
  bars: Bar[];
  out: IndicatorOutput;
  lv: Record<string, number>; // key line id → price
  H: number; // today's box height
  refH: number; // causal unit: median box height of the previous 10 days
  vwap: Map<number, number>;
  period: number; // 0,1,2 = first/middle/last third of the sample
  T: (hhmm: string) => number;
}

const index: IndexFile = JSON.parse(fs.readFileSync(path.join(dataDir, "index.json"), "utf8"));
const dates = index.days
  .map((d) => d.key)
  .filter((d) => {
    const dow = new Date(d + "T12:00:00Z").getUTCDay();
    return dow >= 1 && dow <= 5;
  });

const days: Day[] = [];
const boxHist: number[] = [];
for (const date of dates) {
  const file: DayFile = JSON.parse(fs.readFileSync(path.join(dataDir, "days", `${date}.json`), "utf8"));
  const ctx = buildContext(file, index, cfg, eventsEnd(date, cfg));
  const out = indicator(ctx, cfg);
  const H = Number(out.stats.box_height);
  const lv: Record<string, number> = {};
  for (const l of out.lines) if (l.key) lv[l.id] = l.price;
  const vwap = new Map<number, number>();
  for (const c of out.curves) if (c.id === "dyn_vwap") for (const p of c.points) vwap.set(p.t, p.v);
  const refH = boxHist.length >= 5 ? median(boxHist.slice(-10)) : NaN;
  if (H > 0) boxHist.push(H);
  if (!(H > 0) || !(refH > 0)) continue; // need a box and a warm-up history
  days.push({
    date,
    weekday: new Date(date + "T12:00:00Z").getUTCDay(),
    bars: ctx.bars,
    out,
    lv,
    H,
    refH,
    vwap,
    period: 0,
    T: (hhmm) => zoned(date, hhmm, TZ),
  });
}
days.forEach((d, i) => (d.period = Math.min(2, Math.floor((i * 3) / days.length))));
const periodNames = [0, 1, 2].map((p) => {
  const ds = days.filter((d) => d.period === p);
  return `${ds[0].date}→${ds[ds.length - 1].date}`;
});
console.log(`${days.length} days loaded (${days[0].date} → ${days[days.length - 1].date})`);

// ───────────────────────── Helpers ─────────────────────────

function median(a: number[]) {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function mean(a: number[]) {
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
}
function sd(a: number[]) {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1));
}
function tstat(a: number[]) {
  return a.length > 2 ? mean(a) / (sd(a) / Math.sqrt(a.length)) : NaN;
}
/** First bar index with t >= time. */
function idxAt(bars: Bar[], t: number) {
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
function closeBefore(bars: Bar[], t: number) {
  const i = idxAt(bars, t) - 1;
  return i >= 0 ? bars[i].c : NaN;
}
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "–");
const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(0)}%` : "–");
const MIN = 60000;

/**
 * One pass over the bars after the entry candle, up to (not including) the bar
 * opening at endT. Stop first on every candle. Returns the best excursion in R
 * reached before any stop, whether it was stopped, and the R at the time exit.
 */
interface Path {
  mfe: number;
  stopped: boolean;
  endR: number;
}
function walk(bars: Bar[], i: number, dir: number, entry: number, stop: number, endT: number): Path {
  const risk = Math.abs(entry - stop);
  let mfe = 0;
  let last = entry;
  for (let k = i + 1; k < bars.length && bars[k].t < endT; k++) {
    const b = bars[k];
    if (dir > 0 ? b.l <= stop : b.h >= stop) return { mfe, stopped: true, endR: -1 };
    mfe = Math.max(mfe, ((dir > 0 ? b.h : b.l) - entry) * dir / risk);
    last = b.c;
  }
  return { mfe, stopped: false, endR: (last - entry) * dir / risk };
}
/** R for a fixed target of `rr`, from one walk. Infinity = time exit only. */
function rAt(p: Path, rr: number) {
  if (p.mfe >= rr) return rr;
  return p.stopped ? -1 : p.endR;
}

interface Stat {
  n: number;
  win: number;
  avg: number;
  sum: number;
  t: number;
}
function stat(rs: number[]): Stat {
  return { n: rs.length, win: rs.filter((r) => r > 0).length / rs.length, avg: mean(rs), sum: rs.reduce((a, b) => a + b, 0), t: tstat(rs) };
}
function statCells(rs: number[]) {
  if (!rs.length) return ["0", "–", "–", "–", "–"];
  const s = stat(rs);
  return [String(s.n), pct(s.win), f(s.avg), f(s.sum, 1), f(s.t, 1)];
}

// ───────────────────────── Report ─────────────────────────

const md: string[] = [];
function h(level: number, text: string) {
  md.push("", `${"#".repeat(level)} ${text}`, "");
}
function p(text: string) {
  md.push(text, "");
}
function table(head: string[], rows: (string | number)[][]) {
  md.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`);
  for (const r of rows) md.push(`| ${r.join(" | ")} |`);
  md.push("");
}
const RCOLS = ["n", "win", "avg R", "sum R", "t"];

md.push(`# Hypothesis research — ${days[0].date} → ${days[days.length - 1].date}`);
p(
  `Generated by \`pnpm research\` (scripts/research.ts) from ${days.length} weekdays of Dukascopy USATECH 1-minute bid data. ` +
    `Periods for the stability check: P1 ${periodNames[0]}, P2 ${periodNames[1]}, P3 ${periodNames[2]}. ` +
    `“t” is mean ÷ standard error: |t| < 2 is indistinguishable from noise. refH = median box height of the previous 10 days (causal).`,
);

// ═════════════ H1 · Opening drive: first N minutes → continuation ═════════════

h(2, "H1 · Opening drive: does the first N minutes' direction continue?");
p(
  "Direction = sign(close of minute N − 9:30 open). Entry at that close. Forward move measured in refH units (+ = same direction). " +
    "Trade: stop beyond the opposite extreme of the first N minutes, exit at 9:45 (or target).",
);
const h1Rows: Record<string, unknown>[] = [];
{
  const summary: (string | number)[][] = [];
  const tradeRows: (string | number)[][] = [];
  for (const N of [1, 2, 3, 5]) {
    const recs: any[] = [];
    const normHist: number[] = [];
    for (const d of days) {
      const t0 = d.T("09:30");
      const i0 = idxAt(d.bars, t0);
      const iN = idxAt(d.bars, t0 + (N - 1) * MIN);
      if (d.bars[i0]?.t !== t0 || d.bars[iN]?.t !== t0 + (N - 1) * MIN) continue;
      const o = d.bars[i0].o;
      const entry = d.bars[iN].c;
      const move = entry - o;
      const norm = normHist.length >= 10 ? median(normHist.slice(-20)) : NaN;
      normHist.push(Math.abs(move));
      if (move === 0) continue;
      const dir = Math.sign(move);
      const fwd = (min: number) => ((closeBefore(d.bars, t0 + min * MIN) - entry) * dir) / d.refH;
      const first = d.bars.slice(i0, iN + 1);
      const stop = dir > 0 ? Math.min(...first.map((b) => b.l)) : Math.max(...first.map((b) => b.h));
      const onH = Math.max(d.lv.asia_h, d.lv.london_h);
      const onL = Math.min(d.lv.asia_l, d.lv.london_l);
      const openLoc = o > onH ? "above ON high" : o < onL ? "below ON low" : "inside ON range";
      const w15 = walk(d.bars, iN, dir, entry, stop, t0 + 15 * MIN);
      const boxAgrees = Math.sign(closeBefore(d.bars, t0 + 15 * MIN) - o) === dir;
      recs.push({
        date: d.date,
        N,
        dir,
        move_pts: +move.toFixed(2),
        strength: Number.isFinite(norm) ? +(Math.abs(move) / norm).toFixed(2) : "",
        open_loc: openLoc,
        fwd_to_945: +fwd(15).toFixed(3),
        fwd_to_1030: +fwd(60).toFixed(3),
        fwd_to_1600: +fwd(390).toFixed(3),
        box_candle_agrees: boxAgrees ? 1 : 0,
        risk_pts: +Math.abs(entry - stop).toFixed(2),
        r_1R: +rAt(w15, 1).toFixed(3),
        r_2R: +rAt(w15, 2).toFixed(3),
        r_time: +rAt(w15, Infinity).toFixed(3),
        period: d.period,
      });
    }
    h1Rows.push(...recs);
    const cont = (k: string) => recs.filter((r) => r[k] > 0).length / recs.length;
    summary.push([
      `${N} min`,
      recs.length,
      pct(recs.reduce((s, r) => s + r.box_candle_agrees, 0) / recs.length),
      pct(cont("fwd_to_945")),
      f(mean(recs.map((r) => r.fwd_to_945)), 3),
      f(tstat(recs.map((r) => r.fwd_to_945)), 1),
      pct(cont("fwd_to_1030")),
      f(mean(recs.map((r) => r.fwd_to_1030)), 3),
      pct(cont("fwd_to_1600")),
      f(mean(recs.map((r) => r.fwd_to_1600)), 3),
    ]);
    for (const [label, sel] of [
      ["all", (_: any) => true],
      ["strong (move > 20-day median)", (r: any) => r.strength > 1],
      ["weak", (r: any) => r.strength !== "" && r.strength <= 1],
      ["open above ON high", (r: any) => r.open_loc === "above ON high"],
      ["open inside ON range", (r: any) => r.open_loc === "inside ON range"],
      ["open below ON low", (r: any) => r.open_loc === "below ON low"],
    ] as [string, (r: any) => boolean][]) {
      const s = recs.filter(sel);
      tradeRows.push([`${N} min`, label, ...statCells(s.map((r) => r.r_1R)), f(mean(s.map((r) => r.r_2R))), f(mean(s.map((r) => r.r_time))), pct(s.filter((r) => r.fwd_to_945 > 0).length / s.length)]);
    }
  }
  table(["first", "n", "9:30–9:45 candle same colour", "cont. to 9:45", "avg fwd 9:45 (refH)", "t", "cont. to 10:30", "avg fwd 10:30", "cont. to 16:00", "avg fwd 16:00"], summary);
  p("Trade version (stop at the first-N extreme, exit 9:45). avg R at 2R target and time-exit only also shown:");
  table(["first", "subset", ...RCOLS, "avg R @2R", "avg R time-exit", "cont. to 9:45"], tradeRows);
}
fs.writeFileSync(path.join(outDir, "h1_opening_drive.csv"), toCsv(h1Rows));

// ═════════════ H2/H3/H5 · Sweep & reclaim at a level ═════════════

interface SweepSpec {
  name: string;
  hi: string; // line id swept on the high side (short setup)
  lo: string; // line id swept on the low side (long setup)
  from: string;
  lastEntry: string;
  flat: string;
  maxOut: number; // minutes allowed beyond the level before it counts as accepted
  minPierce: number; // in refH
  buffer: number; // stop buffer beyond the sweep extreme, in refH
}
interface SweepRow {
  setup: string;
  date: string;
  period: number;
  side: "high" | "low";
  entry_ny: string;
  entry_min: number; // minutes after 9:30
  min_out: number;
  pierce_refH: number;
  risk_refH: number;
  vwap_ok: number; // entry closes on the trade's side of the session VWAP
  box_ok: number; // reclaim also lands inside the box (after 9:45 only)
  mfe_R: number;
  R1: number;
  R2: number;
  R3: number;
  Rtime: number;
  opp_R1: number; // same entry and risk, taken the other way
  opp_R2: number;
}

function hhmm(t: number) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);
}

function runSweeps(spec: SweepSpec): { rows: SweepRow[]; accepted: number; attempts: number } {
  const rows: SweepRow[] = [];
  let accepted = 0;
  let attempts = 0;
  for (const d of days) {
    const fromT = d.T(spec.from);
    const lastT = d.T(spec.lastEntry) + (spec.lastEntry < spec.from ? 86400000 : 0);
    const flatT = d.T(spec.flat);
    const t930 = d.T("09:30");
    for (const [id, side] of [
      [spec.hi, 1],
      [spec.lo, -1],
    ] as [string, number][]) {
      const lv = d.lv[id];
      if (!Number.isFinite(lv)) continue;
      const i0 = idxAt(d.bars, fromT);
      if (i0 >= d.bars.length) continue;
      let armed = side > 0 ? d.bars[i0].o < lv : d.bars[i0].o > lv;
      let sweeping = false;
      let t0 = 0;
      let ext = 0;
      for (let k = i0; k < d.bars.length && d.bars[k].t < lastT; k++) {
        const b = d.bars[k];
        const inside = side > 0 ? b.c < lv : b.c > lv;
        if (!armed) {
          if (inside && (side > 0 ? b.h < lv : b.l > lv)) armed = true; // a full candle back inside
          continue;
        }
        if (!sweeping) {
          if ((side > 0 ? b.h : b.l) * side > lv * side) {
            sweeping = true;
            t0 = b.t;
            ext = side > 0 ? b.h : b.l;
          } else continue;
        } else if ((side > 0 ? b.h : b.l) * side > ext * side) ext = side > 0 ? b.h : b.l;
        if (inside) {
          const pierce = (ext - lv) * side;
          if (pierce < spec.minPierce * d.refH) {
            sweeping = false; // too small to call a sweep; keep watching
            continue;
          }
          attempts++;
          const dir = -side;
          const entry = b.c;
          const stop = ext + side * spec.buffer * d.refH;
          const w = walk(d.bars, k, dir, entry, stop, flatT);
          const risk = Math.abs(entry - stop);
          const opp = walk(d.bars, k, -dir, entry, entry + dir * risk, flatT);
          const vw = d.vwap.get(b.t);
          rows.push({
            setup: spec.name,
            date: d.date,
            period: d.period,
            side: side > 0 ? "high" : "low",
            entry_ny: hhmm(b.t),
            entry_min: Math.round((b.t - t930) / MIN),
            min_out: Math.round((b.t - t0) / MIN),
            pierce_refH: +(pierce / d.refH).toFixed(3),
            risk_refH: +(risk / d.refH).toFixed(3),
            vwap_ok: vw === undefined ? -1 : (entry - vw) * dir > 0 ? 1 : 0,
            box_ok: b.t >= d.T("09:45") ? (entry < d.lv.box_h && entry > d.lv.box_l ? 1 : 0) : -1,
            mfe_R: +w.mfe.toFixed(3),
            R1: rAt(w, 1),
            R2: rAt(w, 2),
            R3: rAt(w, 3),
            Rtime: +rAt(w, Infinity).toFixed(3),
            opp_R1: rAt(opp, 1),
            opp_R2: rAt(opp, 2),
          });
          break;
        }
        if (b.t - t0 >= spec.maxOut * MIN) {
          attempts++;
          accepted++; // stayed beyond the level: an accepted break, not a sweep
          break;
        }
      }
    }
  }
  return { rows, accepted, attempts };
}

const nyBase = { from: "09:30", lastEntry: "12:00", flat: "16:00", maxOut: 60, minPierce: 0.05, buffer: 0.05 };
const sweepSpecs: SweepSpec[] = [
  { name: "Asia H/L · NY", hi: "asia_h", lo: "asia_l", ...nyBase },
  { name: "London H/L · NY", hi: "london_h", lo: "london_l", ...nyBase },
  { name: "Box H/L · NY", hi: "box_h", lo: "box_l", ...nyBase, from: "09:45" },
  { name: "PDH/PDL · NY", hi: "pdh0", lo: "pdl0", ...nyBase },
  { name: "PWH/PWL · NY", hi: "pwh", lo: "pwl", ...nyBase },
  { name: "Asia H/L · London session", hi: "asia_h", lo: "asia_l", from: "02:00", lastEntry: "07:00", flat: "09:30", maxOut: 60, minPierce: 0.05, buffer: 0.05 },
];

h(2, "H2 · H3 · H5 · Sweep & reclaim (reversal) at a level");
p(
  "Rule, the same for every level: price starts on the inside of the level; a candle trades through it (by ≥ 0.05 refH); " +
    "a later candle (or the same one) closes back inside within 60 min. Entry at that close, stop beyond the sweep extreme + 0.05 refH, " +
    "one attempt per side per day. NY versions: entries 9:30 (box: 9:45) → 12:00, flat 16:00. " +
    "If price stays outside 60 min it is counted as an *accepted break* instead. “opp” = the same entry and risk taken the other way (control).",
);
const allSweeps: SweepRow[] = [];
{
  const rows: (string | number)[][] = [];
  for (const s of sweepSpecs) {
    const r = runSweeps(s);
    allSweeps.push(...r.rows);
    const R1 = r.rows.map((x) => x.R1);
    rows.push([
      s.name,
      r.attempts,
      pct(r.accepted / r.attempts),
      ...statCells(R1),
      f(mean(r.rows.map((x) => x.R2))),
      f(mean(r.rows.map((x) => x.R3))),
      f(mean(r.rows.map((x) => x.Rtime))),
      f(mean(r.rows.map((x) => x.opp_R1))),
      f(median(r.rows.map((x) => x.risk_refH))),
    ]);
  }
  table(["setup", "sweeps", "accepted break", ...RCOLS.map((c) => `${c} @1R`), "avg R @2R", "avg R @3R", "avg R time-exit", "opp avg @1R", "median risk (refH)"], rows);

  p("Stability (avg R @2R per period; an edge should be positive in all three) and by side:");
  const rowsP: (string | number)[][] = [];
  for (const s of sweepSpecs) {
    const xs = allSweeps.filter((x) => x.setup === s.name);
    const per = [0, 1, 2].map((q) => xs.filter((x) => x.period === q).map((x) => x.R2));
    rowsP.push([
      s.name,
      ...per.map((a) => `${f(mean(a))} (n${a.length})`),
      f(mean(xs.filter((x) => x.side === "high").map((x) => x.R2))),
      f(mean(xs.filter((x) => x.side === "low").map((x) => x.R2))),
    ]);
  }
  table(["setup", "P1", "P2", "P3", "high side (short)", "low side (long)"], rowsP);

  p("Filters, pooled over the NY setups (Asia, London, Box, PDH/PDL, PWH/PWL), avg R @2R:");
  const ny = allSweeps.filter((x) => x.setup.endsWith("· NY"));
  const filt: [string, (x: SweepRow) => boolean][] = [
    ["all NY", () => true],
    ["wick reclaim (same candle, 0 min out)", (x) => x.min_out === 0],
    ["1–5 min out", (x) => x.min_out >= 1 && x.min_out <= 5],
    ["6–20 min out", (x) => x.min_out >= 6 && x.min_out <= 20],
    ["21–60 min out", (x) => x.min_out > 20],
    ["pierce < 0.15 refH", (x) => x.pierce_refH < 0.15],
    ["pierce 0.15–0.4 refH", (x) => x.pierce_refH >= 0.15 && x.pierce_refH < 0.4],
    ["pierce ≥ 0.4 refH", (x) => x.pierce_refH >= 0.4],
    ["entry 9:30–9:59", (x) => x.entry_min < 30],
    ["entry 10:00–10:59", (x) => x.entry_min >= 30 && x.entry_min < 90],
    ["entry 11:00–11:59", (x) => x.entry_min >= 90],
    ["entry on trade side of VWAP", (x) => x.vwap_ok === 1],
    ["entry against VWAP", (x) => x.vwap_ok === 0],
    ["reclaim lands inside box", (x) => x.box_ok === 1],
    ["reclaim outside box", (x) => x.box_ok === 0],
  ];
  table(
    ["filter", "n", "avg R @1R", "avg R @2R", "t @2R", "avg R @3R", "win @2R", "opp @2R"],
    filt.map(([label, sel]) => {
      const xs = ny.filter(sel);
      return [label, xs.length, f(mean(xs.map((x) => x.R1))), f(mean(xs.map((x) => x.R2))), f(tstat(xs.map((x) => x.R2)), 1), f(mean(xs.map((x) => x.R3))), pct(xs.filter((x) => x.R2 > 0).length / xs.length), f(mean(xs.map((x) => x.opp_R2)))];
    }),
  );
}
fs.writeFileSync(path.join(outDir, "h2_sweeps.csv"), toCsv(allSweeps as any));

// ═════════════ H6 · First box break after 9:45 ═════════════

h(2, "H6 · First close outside the box: continuation or fake-out?");
p(
  "After 9:45, the first candle that closes above Box H or below Box L. Where does price close at 16:00? " +
    "Trade: enter at the breakout close, stop at the box middle, flat 16:00.",
);
const h6Rows: any[] = [];
{
  for (const d of days) {
    const t945 = d.T("09:45"),
      t1600 = d.T("16:00");
    const bh = d.lv.box_h,
      bl = d.lv.box_l,
      mid = (bh + bl) / 2;
    let k = idxAt(d.bars, t945);
    for (; k < d.bars.length && d.bars[k].t < t1600; k++) {
      const b = d.bars[k];
      const side = b.c > bh ? 1 : b.c < bl ? -1 : 0;
      if (!side) continue;
      const close = closeBefore(d.bars, t1600);
      const later = d.bars.slice(k + 1, idxAt(d.bars, t1600));
      const otherBroken = later.some((x) => (side > 0 ? x.c < bl : x.c > bh));
      const w = walk(d.bars, k, side, b.c, mid, t1600);
      h6Rows.push({
        date: d.date,
        period: d.period,
        side: side > 0 ? "up" : "down",
        time_ny: hhmm(b.t),
        min_after_box: Math.round((b.t - t945) / MIN),
        box_vs_refH: +(d.H / d.refH).toFixed(2),
        close_1600: close * side > (side > 0 ? bh : bl) * side ? "beyond same edge" : close < bh && close > bl ? "back inside" : "beyond other edge",
        other_edge_broken: otherBroken ? 1 : 0,
        R1: rAt(w, 1),
        R2: rAt(w, 2),
        Rtime: +rAt(w, Infinity).toFixed(3),
      });
      break;
    }
  }
  const grp: [string, (x: any) => boolean][] = [
    ["all", () => true],
    ["break in first 15 min (9:45–10:00)", (x) => x.min_after_box < 15],
    ["break 10:00–10:59", (x) => x.min_after_box >= 15 && x.min_after_box < 75],
    ["break 11:00 or later", (x) => x.min_after_box >= 75],
    ["small box (< 0.75 × refH)", (x) => x.box_vs_refH < 0.75],
    ["normal box", (x) => x.box_vs_refH >= 0.75 && x.box_vs_refH <= 1.33],
    ["big box (> 1.33 × refH)", (x) => x.box_vs_refH > 1.33],
    ["up breaks", (x) => x.side === "up"],
    ["down breaks", (x) => x.side === "down"],
  ];
  table(
    ["subset", "n", "16:00 beyond same edge", "back inside", "beyond other edge", "other edge also broken", "avg R @1R", "avg R @2R", "avg R time-exit", "t time-exit"],
    grp.map(([label, sel]) => {
      const xs = h6Rows.filter(sel);
      const c = (v: string) => pct(xs.filter((x) => x.close_1600 === v).length / xs.length);
      return [label, xs.length, c("beyond same edge"), c("back inside"), c("beyond other edge"), pct(mean(xs.map((x) => x.other_edge_broken))), f(mean(xs.map((x) => x.R1))), f(mean(xs.map((x) => x.R2))), f(mean(xs.map((x) => x.Rtime))), f(tstat(xs.map((x) => x.Rtime)), 1)];
    }),
  );
  p(`No-break days (box held all session): ${days.length - h6Rows.length} of ${days.length}.`);
}
fs.writeFileSync(path.join(outDir, "h6_first_box_break.csv"), toCsv(h6Rows));

// ═════════════ H8 · Which overnight levels get taken (targets) ═════════════

h(2, "H8 · Magnets: how often NY (9:30–16:00) reaches an untaken level");
p("Only levels still untaken at the 9:30 open. Distance from the 9:30 open in refH. Useful for choosing targets, not entries.");
{
  const levels: [string, string, number][] = [
    ["Asia H", "asia_h", 1],
    ["Asia L", "asia_l", -1],
    ["London H", "london_h", 1],
    ["London L", "london_l", -1],
    ["PDH", "pdh0", 1],
    ["PDL", "pdl0", -1],
    ["PWH", "pwh", 1],
    ["PWL", "pwl", -1],
  ];
  const buckets: [string, number, number][] = [
    ["< 0.5", 0, 0.5],
    ["0.5–1", 0.5, 1],
    ["1–2", 1, 2],
    ["2–4", 2, 4],
    ["≥ 4", 4, Infinity],
  ];
  const tally = new Map<string, { n: number; hit: number }>();
  const rowsOut: any[] = [];
  for (const d of days) {
    const i0 = idxAt(d.bars, d.T("09:30"));
    const i1 = idxAt(d.bars, d.T("16:00"));
    if (i0 >= i1) continue;
    const o = d.bars[i0].o;
    const seg = d.bars.slice(i0, i1);
    const hi = Math.max(...seg.map((b) => b.h)),
      lo = Math.min(...seg.map((b) => b.l));
    for (const [name, id, side] of levels) {
      const lv = d.lv[id];
      if (!Number.isFinite(lv) || (lv - o) * side <= 0) continue;
      const dist = ((lv - o) * side) / d.refH;
      const hit = side > 0 ? hi >= lv : lo <= lv;
      const b = buckets.find(([, a, z]) => dist >= a && dist < z)![0];
      for (const key of [`${name}|${b}`, `${name}|all`]) {
        const t = tally.get(key) ?? { n: 0, hit: 0 };
        t.n++;
        t.hit += hit ? 1 : 0;
        tally.set(key, t);
      }
      rowsOut.push({ date: d.date, level: name, dist_refH: +dist.toFixed(3), taken: hit ? 1 : 0 });
    }
  }
  table(
    ["level", ...buckets.map((b) => `${b[0]} refH`), "all"],
    levels.map(([name]) => [
      name,
      ...[...buckets.map((b) => b[0]), "all"].map((b) => {
        const t = tally.get(`${name}|${b}`);
        return t ? `${pct(t.hit / t.n)} (${t.n})` : "–";
      }),
    ]),
  );
  fs.writeFileSync(path.join(outDir, "h8_magnets.csv"), toCsv(rowsOut));
}

// ═════════════ H4 · Confluence and line quality vs placebo lines ═════════════

h(2, "H4 · Do lines react more than random prices? Does confluence help?");
p(
  "Uses the same event engine as events.csv (reject = moves 0.3 box back before 0.3 box through, within 15 min). " +
    "Placebo = 12 random prices a day between Box L − 2 box and Box H + 2 box, kept ≥ 0.1 box from every real line, active from 9:45. " +
    "Only events from 9:45 on are compared, so both sets see the same hours. Events at one candle on lines within 0.1 box of each other are counted once (a cluster).",
);
{
  // Deterministic RNG so the placebo is repeatable.
  let seed = 12345;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const real: any[] = [];
  const placebo: any[] = [];
  for (const d of days) {
    const viewEnd = eventsEnd(d.date, cfg);
    const keyLines = d.out.lines.filter((l) => l.key);
    const evs = findEvents(d.date, d.bars, d.out, cfg, viewEnd) as any[];
    for (const e of evs) {
      if (e.minutes_after_box < 0) continue;
      const others = keyLines.filter((l) => l.name !== e.line).map((l) => Math.abs(l.price - e.line_price) / d.H);
      e.nearest_box = +Math.min(...others).toFixed(3);
      e.period = d.period;
      real.push(e);
    }
    const fake: any[] = [];
    const lo = d.lv.box_l - 2 * d.H,
      span = 5 * d.H;
    while (fake.length < 12) {
      const price = lo + rnd() * span;
      if (keyLines.some((l) => Math.abs(l.price - price) < 0.1 * d.H)) continue;
      fake.push({ ...keyLines[0], id: `fake${fake.length}`, name: `Placebo ${fake.length}`, group: "Box", price });
    }
    const pe = findEvents(d.date, d.bars, { ...d.out, lines: fake }, cfg, viewEnd) as any[];
    for (const e of pe) placebo.push({ ...e, period: d.period });
  }
  // Clusters: same date, candle and side, lines within confluence distance → count once.
  const clusterKey = (e: any) => `${e.date}|${e.time_ny}|${e.from_side}`;
  const clusters = new Map<string, any>();
  for (const e of real) {
    const k = clusterKey(e) + "|" + (e.confluence ? "c" : e.line);
    const prev = clusters.get(k);
    if (!prev) clusters.set(k, { ...e, size: 1 + (e.confluence ? e.confluence.split("|").length : 0) });
  }
  const cl = [...clusters.values()];
  const rate = (xs: any[], o: string) => pct(xs.filter((x) => x.outcome === o).length / xs.length);
  const row = (label: string, xs: any[]) => [label, xs.length, rate(xs, "reject"), rate(xs, "break"), rate(xs, "chop"), f(mean(xs.map((x) => Number(x.move_15m) / x.box_height)), 3), f(tstat(xs.map((x) => Number(x.move_15m) / x.box_height)), 1)];
  const head = ["set", "events", "reject", "break", "chop", "avg move 15m (box, + = back)", "t"];
  table(head, [
    row("placebo (random prices)", placebo),
    row("all real lines (clusters)", cl),
    row("single line (nothing within 0.1 box)", cl.filter((x) => !x.confluence)),
    row("2 lines within 0.1 box", cl.filter((x) => x.size === 2)),
    row("3+ lines within 0.1 box", cl.filter((x) => x.size >= 3)),
  ]);
  p("By distance to the nearest other key line (every real event, not clustered):");
  const nb: [string, number, number][] = [
    ["< 0.02 box (practically same price)", 0, 0.02],
    ["0.02–0.05", 0.02, 0.05],
    ["0.05–0.10", 0.05, 0.1],
    ["0.10–0.25", 0.1, 0.25],
    ["0.25–0.50", 0.25, 0.5],
    ["≥ 0.50 (isolated)", 0.5, Infinity],
  ];
  table(head, nb.map(([label, a, z]) => row(label, real.filter((x) => x.nearest_box >= a && x.nearest_box < z))));

  p("Per line (from 9:45), first touch of the day vs later touches, and by approach kind:");
  const firstSeen = new Set<string>();
  real.sort((a, b) => a.date.localeCompare(b.date) || a.minutes_after_box - b.minutes_after_box);
  for (const e of real) {
    const k = `${e.date}|${e.line}`;
    e.first = firstSeen.has(k) ? 0 : 1;
    firstSeen.add(k);
  }
  const names = [...new Set(real.map((e) => e.line))];
  const lineRows = names
    .map((n) => {
      const xs = real.filter((e) => e.line === n);
      const r = (ys: any[]) => (ys.length ? ys.filter((x) => x.outcome === "reject").length / ys.length : NaN);
      const b = (ys: any[]) => (ys.length ? ys.filter((x) => x.outcome === "break").length / ys.length : NaN);
      return { n, xs, edge: r(xs) - b(xs), cells: [n, xs.length, pct(r(xs)), pct(b(xs)), pct(r(xs.filter((x) => x.first))), pct(r(xs.filter((x) => !x.first))), pct(r(xs.filter((x) => x.kind === "touch"))), pct(r(xs.filter((x) => x.kind === "wick"))), pct(r(xs.filter((x) => x.kind === "close"))), f(mean(xs.map((x) => Number(x.move_15m) / x.box_height)), 3)] };
    })
    .sort((a, b) => b.edge - a.edge);
  const pr = (k: string) => pct(placebo.filter((x) => (k ? x.kind === k : true) && x.outcome === "reject").length / placebo.filter((x) => (k ? x.kind === k : true)).length);
  table(
    ["line", "events", "reject", "break", "reject 1st touch", "reject later", "reject: touch", "reject: wick", "reject: close-through", "avg 15m (box)"],
    [...lineRows.map((r) => r.cells), ["**placebo**", placebo.length, pr(""), pct(placebo.filter((x) => x.outcome === "break").length / placebo.length), "", "", pr("touch"), pr("wick"), pr("close"), f(mean(placebo.map((x) => Number(x.move_15m) / x.box_height)), 3)]],
  );
  fs.writeFileSync(path.join(outDir, "h4_events_real.csv"), toCsv(real));
  fs.writeFileSync(path.join(outDir, "h4_events_placebo.csv"), toCsv(placebo));
}

fs.writeFileSync(path.join(outDir, "report.md"), md.join("\n") + "\n");
console.log(`→ output/research/report.md and CSVs in output/research/`);
