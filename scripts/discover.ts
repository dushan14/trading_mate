// Hypothesis discovery with a held-out test set.
//
//   pnpm discover  → output/research/discover.md + discover_*.csv
//
// 1. Twelve mechanical entry setups produce trades on every day. Each trade
//    carries ~16 conditions known at entry (context features).
// 2. Days are split by date: TRAIN = first 60% (research), TEST = last 40%
//    (held out). Bucket cut points come from TRAIN only.
// 3. On TRAIN, every setup × direction (as defined / reversed) × exit
//    (1R, 2R, 5R-or-16:00) × up to two conditions is scored. A rule passes if it
//    clears strict, pre-set bars (see PASS below), including being positive in
//    both halves of TRAIN.
// 4. The same search is repeated on TRAIN with each trade's direction flipped
//    at random (NULL_RUNS times) to estimate how many passes luck alone makes.
// 5. Passing rules are de-duplicated and scored once on TEST.
//
// R rules: stop before target on the same candle, nothing resolved on the
// entry candle, flat at the setup's flat time.

import fs from "node:fs";
import path from "node:path";
import { toCsv } from "../lib/events";
import { cfg, f, hhmm, idxAt, loadDays, mean, MIN, pct, quantile, rAt, Report, root, walk, type Day } from "./research-common";

const TRAIN_FRAC = 0.6;
const NULL_RUNS = 20;
const PASS = { minN: 30, minDays: 25, minAvg: 0.15, minT: 3, minHalfAvg: 0.05, minHalfN: 10 };
const EXITS = ["1R", "2R", "5R/time"] as const;
const EXIT_RR = [1, 2, 5];
const MIN_RISK = 0.1; // refH: stops closer than this are widened to it
const cfgLondonEnd: string = cfg.sessions.london.end;

const outDir = path.join(root, "output/research");
fs.mkdirSync(outDir, { recursive: true });
const days = loadDays();
const nTrain = Math.floor(days.length * TRAIN_FRAC);
const trainDays = days.slice(0, nTrain);
const testDays = days.slice(nTrain);
const trainMid = trainDays[Math.floor(nTrain / 2)].date;
console.log(`TRAIN ${trainDays[0].date} → ${trainDays[nTrain - 1].date} (${nTrain} days), TEST ${testDays[0].date} → ${testDays[testDays.length - 1].date} (${testDays.length} days)`);

// ───────── Day-level context and TRAIN-only cut points ─────────

function onRange(d: Day) {
  return { h: Math.max(d.lv.asia_h, d.lv.london_h), l: Math.min(d.lv.asia_l, d.lv.london_l) };
}
function open930(d: Day) {
  const i = idxAt(d.bars, d.T("09:30"));
  return d.bars[i]?.o;
}
const raw = {
  on: (d: Day) => (onRange(d).h - onRange(d).l) / d.refH,
  box: (d: Day) => d.H / d.refH,
  gap: (d: Day) => (d.prev ? (open930(d) - d.prev.c) / d.refH : NaN),
};
const cuts = Object.fromEntries(
  Object.entries(raw).map(([k, fn]) => {
    const xs = trainDays.map(fn).filter(Number.isFinite);
    return [k, [quantile(xs, 1 / 3), quantile(xs, 2 / 3)]];
  }),
) as Record<keyof typeof raw, [number, number]>;
const terc = (x: number, c: [number, number], names: [string, string, string]) => (!Number.isFinite(x) ? "n/a" : x < c[0] ? names[0] : x < c[1] ? names[1] : names[2]);

interface DayCtx {
  open_loc: string;
  gap: string;
  on_range: string;
  lon_vs_asia: string;
  box_size: string;
  box_vs_on: string;
  orbDir: number;
  prevDir: number;
  o930: number;
  i930: number;
}
function dayCtx(d: Day): DayCtx {
  const on = onRange(d);
  const o = open930(d);
  const i930 = idxAt(d.bars, d.T("09:30"));
  const b1 = d.bars[i930 + 1];
  const { asia_h: ah, asia_l: al, london_h: lh, london_l: ll, box_h: bh, box_l: bl } = d.lv;
  return {
    open_loc: o > on.h ? "above ON range" : o < on.l ? "below ON range" : "inside ON range",
    gap: terc(raw.gap(d), cuts.gap, ["gap down", "flat open", "gap up"]),
    on_range: terc(raw.on(d), cuts.on, ["tight", "normal", "wide"]),
    lon_vs_asia: lh > ah && ll < al ? "took both" : lh > ah ? "took Asia H" : ll < al ? "took Asia L" : "inside Asia",
    box_size: terc(raw.box(d), cuts.box, ["small", "normal", "big"]),
    box_vs_on: bh > on.h && bl < on.l ? "engulfs" : bl > on.h ? "above" : bh < on.l ? "below" : bh > on.h ? "pokes above" : bl < on.l ? "pokes below" : "inside",
    orbDir: b1 && b1.t === d.T("09:31") ? Math.sign(b1.c - o) : 0,
    prevDir: d.prev ? Math.sign(d.prev.c - d.prev.o) : 0,
    o930: o,
    i930,
  };
}

// ───────── Trades ─────────

const FEATS = ["dir", "time", "weekday", "open_loc", "gap", "on_range", "lon_vs_asia", "box_size", "box_vs_on", "orb2", "prev_day", "vwap", "ema21", "range_pos", "level", "near_line"] as const;
type Feat = (typeof FEATS)[number];

interface Trade {
  id: number;
  setup: string;
  date: string;
  train: boolean;
  half: 0 | 1;
  entry_ny: string;
  dir: number;
  risk_refH: number;
  feats: Record<Feat, string>;
  r: number[]; // [own 1R, 2R, 5R, reversed 1R, 2R, 5R]
  keys: string[];
}
const trades: Trade[] = [];
const WD = ["", "Mon", "Tue", "Wed", "Thu", "Fri"];

function timeBucket(s: string) {
  return s < "09:30" ? "pre-NY" : s < "10:00" ? "9:30–10:00" : s < "11:00" ? "10:00–11:00" : s < "12:00" ? "11:00–12:00" : s < "14:00" ? "12:00–14:00" : "14:00–16:00";
}

function mk(setup: string, d: Day, c: DayCtx, k: number, dir: number, stop: number, flatT: number, extra: Partial<Record<Feat, string>> = {}) {
  const b = d.bars[k];
  if (!b || !dir) return;
  const entry = b.c;
  if ((entry - stop) * dir < MIN_RISK * d.refH) stop = entry - dir * MIN_RISK * d.refH;
  const risk = (entry - stop) * dir;
  const own = walk(d.bars, k, dir, entry, stop, flatT);
  const rev = walk(d.bars, k, -dir, entry, entry + dir * risk, flatT);
  const s = hhmm(b.t);
  const afterOpen = b.t >= d.T("09:30");
  const afterBox = b.t >= d.T("09:45");
  const afterLondon = b.t >= d.T(cfgLondonEnd); // the overnight range is only complete then
  const vw = d.vwap.get(b.t);
  let rangePos = "n/a";
  if (b.t >= d.T("09:31")) {
    let hi = -Infinity,
      lo = Infinity;
    for (let i = c.i930; i <= k; i++) {
      hi = Math.max(hi, d.bars[i].h);
      lo = Math.min(lo, d.bars[i].l);
    }
    const p = hi > lo ? (entry - lo) / (hi - lo) : 0.5;
    const q = dir > 0 ? p : 1 - p; // 0 = entering at the day's adverse extreme
    rangePos = q < 1 / 3 ? "at day's far side" : q < 2 / 3 ? "mid of day range" : "with day's extreme";
  }
  const feats: Record<Feat, string> = {
    dir: dir > 0 ? "long" : "short",
    time: timeBucket(s),
    weekday: WD[d.weekday],
    open_loc: afterOpen ? c.open_loc : "n/a",
    gap: afterOpen ? c.gap : "n/a",
    on_range: afterLondon ? c.on_range : "n/a",
    lon_vs_asia: afterLondon ? c.lon_vs_asia : "n/a",
    box_size: afterBox ? c.box_size : "n/a",
    box_vs_on: afterBox ? c.box_vs_on : "n/a",
    orb2: b.t >= d.T("09:31") && c.orbDir ? (c.orbDir === dir ? "with 2-min drive" : "against 2-min drive") : "n/a",
    prev_day: c.prevDir ? (c.prevDir === dir ? "with prev day" : "against prev day") : "n/a",
    vwap: vw === undefined ? "n/a" : (entry - vw) * dir > 0 ? "VWAP behind" : "VWAP ahead",
    ema21: (entry - d.ema21[k]) * dir > 0 ? "EMA21 behind" : "EMA21 ahead",
    range_pos: rangePos,
    level: "n/a",
    near_line: "n/a",
    ...extra,
  };
  trades.push({
    id: trades.length,
    setup,
    date: d.date,
    train: d.date <= trainDays[nTrain - 1].date,
    half: d.date < trainMid ? 0 : 1,
    entry_ny: s,
    dir,
    risk_refH: risk / d.refH,
    feats,
    r: [...EXIT_RR.map((x) => rAt(own, x)), ...EXIT_RR.map((x) => rAt(rev, x))],
    keys: [],
  });
}

/** Key lines with their start time (box-derived lines exist from 9:45). */
function lines(d: Day) {
  return Object.entries(d.lv).map(([id, price]) => ({
    id,
    name: d.names[id],
    price,
    from: d.T(["box_h", "box_l", "box_vwap", "poc"].includes(id) ? "09:45" : "09:30"),
    near: Object.entries(d.lv).some(([o, p]) => o !== id && Math.abs(p - price) <= 0.1 * d.refH) ? "near another line" : "isolated line",
  }));
}

for (const d of days) {
  const c = dayCtx(d);
  const B = d.bars;
  const T16 = d.T("16:00");
  const R = d.refH;
  const { box_h: bh, box_l: bl } = d.lv;
  const mid = (bh + bl) / 2;
  if (B[c.i930]?.t !== d.T("09:30")) continue;

  // A · Opening 2-minute drive: direction of 9:30–9:31, stop beyond their extreme.
  {
    const i = c.i930 + 1;
    if (c.orbDir && B[i].t === d.T("09:31")) {
      const stop = c.orbDir > 0 ? Math.min(B[i - 1].l, B[i].l) : Math.max(B[i - 1].h, B[i].h);
      mk("Opening 2-min drive", d, c, i, c.orbDir, stop, T16);
    }
  }
  // B · Box candle colour at 9:45, stop at the box middle.
  {
    const i = idxAt(B, d.T("09:45")) - 1;
    mk("Box candle direction at 9:45", d, c, i, Math.sign(B[i].c - c.o930), mid, T16);
  }
  // C · First close outside the box (9:45–12:00), stop at the box middle.
  for (let k = idxAt(B, d.T("09:45")); k < B.length && B[k].t < d.T("12:00"); k++) {
    const s = B[k].c > bh ? 1 : B[k].c < bl ? -1 : 0;
    if (s) {
      mk("Box breakout", d, c, k, s, mid, T16);
      break;
    }
  }
  // D · Failed box break: closes outside, closes back inside within 30 min (9:45–14:00).
  {
    let s = 0,
      t0 = 0,
      ext = 0;
    for (let k = idxAt(B, d.T("09:45")); k < B.length && B[k].t < d.T("14:00"); k++) {
      const b = B[k];
      if (!s) {
        s = b.c > bh ? 1 : b.c < bl ? -1 : 0;
        if (s) {
          t0 = b.t;
          ext = s > 0 ? b.h : b.l;
        }
        continue;
      }
      ext = s > 0 ? Math.max(ext, b.h) : Math.min(ext, b.l);
      if (b.c < bh && b.c > bl) {
        if (b.t - t0 <= 30 * MIN) {
          mk("Failed box break", d, c, k, -s, ext + s * 0.05 * R, T16);
          break;
        }
        s = 0;
      }
    }
  }
  // E/F/G · Per key line: sweep & reclaim, break & retest, first-touch rejection (entries until 15:00).
  const T15 = d.T("15:00");
  for (const L of lines(d)) {
    const lx = { level: L.name, near_line: L.near };
    const i0 = idxAt(B, L.from);
    if (i0 >= B.length) continue;
    // E · Sweep & reclaim: trade through by ≥ 0.05 refH, close back within 30 min.
    {
      let side = B[i0].o >= L.price ? 1 : -1;
      let sweeping = false,
        t0 = 0,
        ext = 0;
      for (let k = i0; k < B.length && B[k].t < T15; k++) {
        const b = B[k];
        const through = side > 0 ? b.l < L.price : b.h > L.price;
        if (!sweeping && through) {
          sweeping = true;
          t0 = b.t;
          ext = side > 0 ? b.l : b.h;
        }
        if (!sweeping) continue;
        ext = side > 0 ? Math.min(ext, b.l) : Math.max(ext, b.h);
        if ((b.c - L.price) * side > 0) {
          if ((L.price - ext) * side >= 0.05 * R) {
            mk("Line sweep & reclaim", d, c, k, side, ext - side * 0.05 * R, T16, lx);
            break;
          }
          sweeping = false;
        } else if (b.t - t0 > 30 * MIN) {
          sweeping = false;
          side = -side; // accepted on the other side
        }
      }
    }
    // F · Break & retest: close through by ≥ 0.1 refH, move ≥ 0.2 refH away, come back within
    // 0.05 refH of the line within 60 min and close on the new side.
    {
      let side = B[i0].o >= L.price ? 1 : -1;
      let broke = 0,
        tb = 0,
        away = false;
      for (let k = i0; k < B.length && B[k].t < T15; k++) {
        const b = B[k];
        if (!broke) {
          if ((L.price - b.c) * side >= 0.1 * R) {
            broke = -side;
            tb = b.t;
            away = false;
          }
          continue;
        }
        if (b.t - tb > 60 * MIN || (b.c - L.price) * broke < 0) {
          if ((b.c - L.price) * broke < 0) broke = 0; // closed back: no longer broken
          else {
            side = broke; // held without a retest: new home side
            broke = 0;
          }
          continue;
        }
        const far = broke > 0 ? b.h - L.price : L.price - b.l;
        if (far >= 0.2 * R) away = true;
        const near = broke > 0 ? b.l - L.price : L.price - b.h;
        if (away && near <= 0.05 * R && (b.c - L.price) * broke > 0) {
          mk("Line break & retest", d, c, k, broke, L.price - broke * 0.15 * R, T16, lx);
          break;
        }
      }
    }
    // G · First touch after being ≥ 0.2 refH away; candle closes back on the approach side.
    {
      let side = 0;
      for (let k = i0; k < B.length && B[k].t < T15; k++) {
        const b = B[k];
        if (!side) {
          if (b.l - L.price >= 0.2 * R) side = 1;
          else if (L.price - b.h >= 0.2 * R) side = -1;
          continue;
        }
        const touched = side > 0 ? b.l <= L.price + 0.03 * R : b.h >= L.price - 0.03 * R;
        if (!touched) continue;
        if ((b.c - L.price) * side > 0) mk("Line first-touch rejection", d, c, k, side, (side > 0 ? Math.min(b.l, L.price) : Math.max(b.h, L.price)) - side * 0.1 * R, T16, lx);
        break;
      }
    }
  }
  // H · VWAP pullback in a trend: 30+ closes on one side, a candle tags VWAP and closes back (10:15–15:00).
  {
    let run = 0; // +n closes above, -n below
    for (let k = c.i930; k < B.length && B[k].t < T15; k++) {
      const b = B[k];
      const v = d.vwap.get(b.t);
      if (v === undefined) continue;
      if (b.t >= d.T("10:15") && Math.abs(run) >= 30) {
        const s = Math.sign(run);
        if ((s > 0 ? b.l <= v : b.h >= v) && (b.c - v) * s > 0) {
          mk("VWAP trend pullback", d, c, k, s, (s > 0 ? Math.min(b.l, v) : Math.max(b.h, v)) - s * 0.1 * R, T16);
          break;
        }
      }
      const s = b.c > v ? 1 : b.c < v ? -1 : 0;
      run = s && Math.sign(run) === s ? run + s : s;
    }
  }
  // I · Lunch range (12:00–13:30) break, 13:30–15:00, stop at the range middle.
  {
    const a = idxAt(B, d.T("12:00")),
      z = idxAt(B, d.T("13:30"));
    if (z > a) {
      const hi = Math.max(...B.slice(a, z).map((b) => b.h)),
        lo = Math.min(...B.slice(a, z).map((b) => b.l));
      for (let k = z; k < B.length && B[k].t < T15; k++) {
        const s = B[k].c > hi ? 1 : B[k].c < lo ? -1 : 0;
        if (s) {
          mk("Lunch range break", d, c, k, s, (hi + lo) / 2, T16);
          break;
        }
      }
    }
  }
  // J · Asia range break during London (03:00–07:00), stop at Asia mid, flat 09:30.
  for (let k = idxAt(B, d.T("03:00")); k < B.length && B[k].t < d.T("07:00"); k++) {
    const s = B[k].c > d.lv.asia_h ? 1 : B[k].c < d.lv.asia_l ? -1 : 0;
    if (s) {
      mk("Asia range break in London", d, c, k, s, d.lv.asia_m, d.T("09:30"));
      break;
    }
  }
  // K · Open outside the overnight range: fade back toward it at the 9:30 close, 0.3 refH stop.
  {
    const on = onRange(d);
    const s = c.o930 > on.h ? -1 : c.o930 < on.l ? 1 : 0;
    if (s) mk("Open outside ON range, fade", d, c, c.i930, s, B[c.i930].c - s * 0.3 * R, T16);
  }
  // L · Last hour: at 15:00 go with the day's direction (vs the 9:30 open), 0.3 refH stop.
  {
    const k = idxAt(B, d.T("15:00"));
    if (B[k]?.t === d.T("15:00")) {
      const s = Math.sign(B[k].c - c.o930);
      mk("Last hour with the day", d, c, k, s, B[k].c - s * 0.3 * R, T16);
    }
  }
}
console.log(`${trades.length} trades from 12 setups`);

// ───────── Rule keys: all, one condition, two conditions ─────────

for (const t of trades) {
  const fs_ = FEATS.filter((k) => t.feats[k] !== "n/a").map((k) => `${k}=${t.feats[k]}`);
  t.keys.push("");
  for (let i = 0; i < fs_.length; i++) {
    t.keys.push(fs_[i]);
    for (let j = i + 1; j < fs_.length; j++) t.keys.push(`${fs_[i]} & ${fs_[j]}`);
  }
}

// ───────── Scoring with day-clustered t ─────────

interface Acc {
  n: number;
  nDays: number;
  last: string;
  cur: number[];
  curN: number;
  sum: number[];
  dSum: number[];
  dSq: number[];
  hS: number[][];
  hN: number[];
}
const V = 6;
function newAcc(): Acc {
  return { n: 0, nDays: 0, last: "", cur: Array(V).fill(0), curN: 0, sum: Array(V).fill(0), dSum: Array(V).fill(0), dSq: Array(V).fill(0), hS: [Array(V).fill(0), Array(V).fill(0)], hN: [0, 0] };
}
function flush(a: Acc) {
  if (!a.curN) return;
  for (let v = 0; v < V; v++) {
    const m = a.cur[v] / a.curN;
    a.dSum[v] += m;
    a.dSq[v] += m * m;
    a.cur[v] = 0;
  }
  a.nDays++;
  a.curN = 0;
}
function add(a: Acc, t: Trade, r: number[]) {
  if (t.date !== a.last) {
    flush(a);
    a.last = t.date;
  }
  a.n++;
  a.curN++;
  a.hN[t.half]++;
  for (let v = 0; v < V; v++) {
    a.cur[v] += r[v];
    a.sum[v] += r[v];
    a.hS[t.half][v] += r[v];
  }
}
function scoreOf(a: Acc, v: number) {
  const m = a.dSum[v] / a.nDays;
  const varr = (a.dSq[v] - a.nDays * m * m) / Math.max(1, a.nDays - 1);
  return {
    n: a.n,
    nDays: a.nDays,
    avg: a.sum[v] / a.n,
    t: m / Math.sqrt(Math.max(varr, 1e-12) / a.nDays),
    hA: a.hN[0] ? a.hS[0][v] / a.hN[0] : NaN,
    hB: a.hN[1] ? a.hS[1][v] / a.hN[1] : NaN,
    nA: a.hN[0],
    nB: a.hN[1],
  };
}
type Score = ReturnType<typeof scoreOf>;
const passes = (s: Score) => s.n >= PASS.minN && s.nDays >= PASS.minDays && s.avg >= PASS.minAvg && s.t >= PASS.minT && s.nA >= PASS.minHalfN && s.nB >= PASS.minHalfN && s.hA >= PASS.minHalfAvg && s.hB >= PASS.minHalfAvg;

const setups = [...new Set(trades.map((t) => t.setup))];
const trainTrades = trades.filter((t) => t.train).sort((a, b) => a.date.localeCompare(b.date));
const testTrades = trades.filter((t) => !t.train).sort((a, b) => a.date.localeCompare(b.date));

function search(rOf: (t: Trade) => number[]) {
  const found: { setup: string; key: string; v: number; s: Score }[] = [];
  let tested = 0;
  for (const S of setups) {
    const accs = new Map<string, Acc>();
    for (const t of trainTrades) {
      if (t.setup !== S) continue;
      const r = rOf(t);
      for (const k of t.keys) {
        let a = accs.get(k);
        if (!a) accs.set(k, (a = newAcc()));
        add(a, t, r);
      }
    }
    for (const [key, a] of accs) {
      flush(a);
      if (a.n < PASS.minN) continue;
      for (let v = 0; v < V; v++) {
        tested++;
        const s = scoreOf(a, v);
        if (passes(s)) found.push({ setup: S, key, v, s });
      }
    }
  }
  return { found, tested };
}

const real = search((t) => t.r);
let seed = 7;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const nullCounts: number[] = [];
for (let i = 0; i < NULL_RUNS; i++) {
  const flip = new Map(trainTrades.map((t) => [t.id, rnd() < 0.5]));
  nullCounts.push(search((t) => (flip.get(t.id) ? [...t.r.slice(3), ...t.r.slice(0, 3)] : t.r)).found.length);
}
console.log(`${real.tested} rules tested on TRAIN, ${real.found.length} pass (null: ${mean(nullCounts).toFixed(1)} on average)`);

// ───────── De-duplicate, then score on TEST ─────────

const label = (S: string, v: number, key: string) => `${S}${v >= 3 ? " — REVERSED" : ""} · ${EXITS[v % 3]}${key ? ` · ${key}` : ""}`;
function testScore(S: string, key: string, v: number) {
  const a = newAcc();
  for (const t of testTrades) if (t.setup === S && t.keys.includes(key)) add(a, t, t.r);
  flush(a);
  return a.n ? scoreOf(a, v) : undefined;
}
const sorted = [...real.found].sort((a, b) => b.s.t - a.s.t);
const picked: (typeof sorted[number] & { ids: Set<number> })[] = [];
for (const c of sorted) {
  const ids = new Set(trainTrades.filter((t) => t.setup === c.setup && t.keys.includes(c.key)).map((t) => t.id));
  const dup = picked.some((p) => p.setup === c.setup && (p.v >= 3) === (c.v >= 3) && [...ids].filter((i) => p.ids.has(i)).length / Math.min(ids.size, p.ids.size) > 0.5);
  if (!dup) picked.push({ ...c, ids });
}
const allWithTest = real.found.map((c) => ({ ...c, test: testScore(c.setup, c.key, c.v) }));
const survivors = picked.map((c) => ({ ...c, test: testScore(c.setup, c.key, c.v) }));
const verdict = (s?: Score) => (!s || s.n < 10 ? "too few" : s.avg > 0 && s.t >= 2 ? "CONFIRMED" : s.avg > 0 ? "holds (weak)" : "failed");

// ───────── Report ─────────

const rep = new Report();
rep.md.push(`# Hypothesis discovery — train/test`);
rep.p(
  `TRAIN ${trainDays[0].date} → ${trainDays[nTrain - 1].date} (${nTrain} days) · TEST ${testDays[0].date} → ${testDays[testDays.length - 1].date} (${testDays.length} days). ` +
    `Generated by \`pnpm discover\` (scripts/discover.ts). R, stop first, flat 16:00 (Asia-break setup: 9:30). refH = median box height of the previous 10 days. ` +
    `t is day-clustered (each day's trades averaged first), so many trades on one day don't inflate it.`,
);
rep.h(2, "Pass bar (fixed before looking at TEST)");
rep.p(
  `On TRAIN: n ≥ ${PASS.minN} trades on ≥ ${PASS.minDays} days, avg ≥ ${PASS.minAvg}R, t ≥ ${PASS.minT}, and avg ≥ ${PASS.minHalfAvg}R in *both* halves of TRAIN (split at ${trainMid}). ` +
    `On TEST: **CONFIRMED** = avg > 0 and t ≥ 2; **holds (weak)** = avg > 0; **failed** = avg ≤ 0.`,
);
rep.h(2, "How much is luck?");
rep.p(
  `${real.tested.toLocaleString()} rules scored on TRAIN (12 setups × as-defined/reversed × 3 exits × all one- and two-condition filters with ≥ ${PASS.minN} trades). ` +
    `**${real.found.length} pass.** With trade directions flipped at random, the same search passes ${mean(nullCounts).toFixed(1)} on average (min ${Math.min(...nullCounts)}, max ${Math.max(...nullCounts)}). ` +
    `After removing near-duplicates (same setup and direction, > 50% shared trades): **${survivors.length} distinct rules.** ` +
    `Of all ${allWithTest.length} passes, ${pct(allWithTest.filter((x) => x.test && x.test.avg > 0).length / allWithTest.length)} are positive on TEST; ` +
    `of the distinct rules, ${survivors.filter((x) => verdict(x.test) === "CONFIRMED").length} confirmed, ${survivors.filter((x) => verdict(x.test) === "holds (weak)").length} weak, ${survivors.filter((x) => verdict(x.test) === "failed").length} failed.`,
);
rep.h(2, "Distinct rules that passed TRAIN, scored on TEST");
rep.table(
  ["#", "rule", "TRAIN n", "TRAIN avg R", "TRAIN t", "halves", "TEST n", "TEST avg R", "TEST t", "TEST win", "verdict"],
  survivors.map((c, i) => [
    i + 1,
    label(c.setup, c.v, c.key),
    c.s.n,
    f(c.s.avg),
    f(c.s.t, 1),
    `${f(c.s.hA)} / ${f(c.s.hB)}`,
    c.test?.n ?? 0,
    f(c.test?.avg ?? NaN),
    f(c.test?.t ?? NaN, 1),
    c.test ? pct(testTrades.filter((t) => t.setup === c.setup && t.keys.includes(c.key)).filter((t) => t.r[c.v] > 0).length / c.test.n) : "–",
    verdict(c.test),
  ]),
);

rep.h(2, "Baseline: every setup with no filter");
rep.p("For reference: the raw setups, as defined and reversed, on TRAIN and TEST (avg R; day-clustered t in brackets).");
{
  const rows: (string | number)[][] = [];
  for (const S of setups) {
    const at = (ts: Trade[]) => {
      const a = newAcc();
      for (const t of ts) if (t.setup === S) add(a, t, t.r);
      flush(a);
      return a;
    };
    const A = at(trainTrades),
      B = at(testTrades);
    rows.push([S, A.n, B.n, ...[0, 1, 2, 3, 4, 5].map((v) => `${f(scoreOf(A, v).avg)} (${f(scoreOf(A, v).t, 1)}) → ${f(scoreOf(B, v).avg)} (${f(scoreOf(B, v).t, 1)})`)]);
  }
  rep.table(["setup", "TRAIN n", "TEST n", ...EXITS.map((e) => `as defined ${e}`), ...EXITS.map((e) => `reversed ${e}`)], rows);
}

rep.h(2, "Conditions (all known at the entry candle)");
rep.table(
  ["condition", "values"],
  FEATS.map((k) => [k, [...new Set(trades.map((t) => t.feats[k]))].filter((v) => v !== "n/a").sort().join(" · ")]),
);
rep.p(
  `Tercile cut points from TRAIN: overnight range ${cuts.on.map((x) => f(x)).join(" / ")} refH, box ${cuts.box.map((x) => f(x)).join(" / ")} refH, gap ${cuts.gap.map((x) => f(x)).join(" / ")} refH. ` +
    `“VWAP behind” = entry is on the trade's side of the session VWAP (long above it); “EMA21 behind” likewise. ` +
    `range_pos: where the entry sits in the 9:30-to-now range, seen from the trade (“at day's far side” = buying near the low / selling near the high).`,
);

fs.writeFileSync(path.join(outDir, "discover.md"), rep.toString());
fs.writeFileSync(
  path.join(outDir, "discover_passes.csv"),
  toCsv(
    allWithTest.map((c) => ({
      setup: c.setup,
      reversed: c.v >= 3 ? 1 : 0,
      exit: EXITS[c.v % 3],
      filter: c.key,
      train_n: c.s.n,
      train_avg: +c.s.avg.toFixed(3),
      train_t: +c.s.t.toFixed(2),
      train_half_a: +c.s.hA.toFixed(3),
      train_half_b: +c.s.hB.toFixed(3),
      test_n: c.test?.n ?? 0,
      test_avg: c.test ? +c.test.avg.toFixed(3) : "",
      test_t: c.test ? +c.test.t.toFixed(2) : "",
    })),
  ),
);
fs.writeFileSync(
  path.join(outDir, "discover_trades.csv"),
  toCsv(trades.map((t) => ({ setup: t.setup, date: t.date, set: t.train ? "train" : "test", entry_ny: t.entry_ny, dir_sign: t.dir, risk_refH: +t.risk_refH.toFixed(3), ...t.feats, R1: +t.r[0].toFixed(3), R2: +t.r[1].toFixed(3), R5: +t.r[2].toFixed(3), rev_R1: +t.r[3].toFixed(3), rev_R2: +t.r[4].toFixed(3), rev_R5: +t.r[5].toFixed(3) }))),
);
console.log("→ output/research/discover.md, discover_passes.csv, discover_trades.csv");
