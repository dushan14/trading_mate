// Box Range Kit — the lines from the Pine script, rebuilt for the viewer
// (box_range_kit.pine in this folder).
//
// Input: one trading day (1-minute bars + previous days/weeks).
// Output: labelled, colour-coded lines, bands, shaded areas and curves.
// Everything visual comes from config.json in this folder; edit and save either file and
// the viewer reloads.

import type { Area, Band, Bar, Curve, DayContext, IndicatorOutput, Line, LineStyle } from "../../../lib/types";
import { sessionRange, zoned } from "../../../lib/time";

type Cfg = any;

function rangeOf(bars: Bar[], from: number, to: number) {
  let h = -Infinity;
  let l = Infinity;
  let pv = 0;
  let vol = 0;
  const inside: Bar[] = [];
  for (const b of bars) {
    if (b.t < from || b.t >= to) continue;
    inside.push(b);
    if (b.h > h) h = b.h;
    if (b.l < l) l = b.l;
    const v = b.v > 0 ? b.v : 0;
    pv += ((b.h + b.l + b.c) / 3) * v;
    vol += v;
  }
  if (!inside.length) return null;
  return { h, l, vwap: vol > 0 ? pv / vol : NaN, bars: inside };
}

/** Volume-profile POC, same method as calculatePOC() in the Pine script. */
export function poc(bars: Bar[], lo: number, hi: number, rows: number, tick: number): number {
  if (!bars.length || hi < lo) return NaN;
  const totalTicks = Math.max(1, Math.round((hi - lo) / tick));
  const downTicks = Math.max(1, Math.floor(totalTicks / rows));
  const upTicks = Math.max(1, Math.ceil(totalTicks / rows));
  const downRows = Math.ceil(totalTicks / downTicks);
  const upRows = Math.ceil(totalTicks / upTicks);
  const ticksPerRow = Math.abs(downRows - rows) <= Math.abs(upRows - rows) ? downTicks : upTicks;
  const rowHeight = tick * ticksPerRow;
  const bottom = Math.floor(lo / tick) * tick;
  const n = Math.min(500, Math.max(1, Math.floor((hi - bottom) / rowHeight) + 1));
  const hist = new Array<number>(n).fill(0);
  for (const b of bars) {
    const v = b.v;
    if (!(v > 0)) continue;
    const span = b.h - b.l;
    if (span > 0) {
      const first = Math.max(0, Math.floor((b.l - bottom) / rowHeight));
      const last = Math.min(n - 1, Math.floor((b.h - bottom) / rowHeight));
      for (let r = first; r <= last; r++) {
        const rb = bottom + r * rowHeight;
        const overlap = Math.max(0, Math.min(b.h, rb + rowHeight) - Math.max(b.l, rb));
        if (overlap > 0) hist[r] += (v * overlap) / span;
      }
    } else {
      const r = Math.max(0, Math.min(n - 1, Math.floor((b.l - bottom) / rowHeight)));
      hist[r] += v;
    }
  }
  let best = 0;
  for (let r = 1; r < n; r++) if (hist[r] > hist[best]) best = r;
  return hist[best] > 0 ? bottom + (best + 0.5) * rowHeight : NaN;
}

function ema(bars: Bar[], length: number): number[] {
  const out: number[] = [];
  const k = 2 / (length + 1);
  let prev = NaN;
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].c;
    if (i < length) {
      sum += c;
      prev = i === length - 1 ? sum / length : NaN; // Pine seeds with an SMA
    } else {
      prev = c * k + prev * (1 - k);
    }
    out.push(prev);
  }
  return out;
}

export default function boxRangeKit(ctx: DayContext, cfg: Cfg): IndicatorOutput {
  const tz: string = cfg.timeZone;
  const S = cfg.styles as { high: LineStyle; low: LineStyle; middle: LineStyle };
  const lines: Line[] = [];
  const bands: Band[] = [];
  const areas: Area[] = [];
  const curves: Curve[] = [];
  const stats: Record<string, number | string> = { date: ctx.date };
  const end = ctx.viewEnd;
  const left = ctx.viewStart;

  const add = (l: Omit<Line, "label" | "key"> & Partial<Pick<Line, "label" | "key">>) => {
    if (!Number.isFinite(l.price)) return;
    lines.push({ label: true, key: true, ...l });
    stats[l.id] = round(l.price);
  };

  // ── Opening box (New York first 15 minutes) ──────────────────────────
  const [boxStart, boxEnd] = sessionRange(ctx.date, cfg.box.start, cfg.box.end, tz);
  const box = rangeOf(ctx.bars, boxStart, boxEnd);
  if (box && cfg.box.show) {
    const span = box.h - box.l;
    stats.box_height = round(span);
    areas.push({ id: "box", group: "Box", top: box.h, bottom: box.l, from: boxStart, to: boxEnd, color: cfg.box.fill, border: "rgba(120,120,120,0.5)" });
    add({ id: "box_h", name: "Box H", group: "Box", price: box.h, from: boxStart, to: end, color: cfg.box.color, style: S.high, width: cfg.box.width });
    add({ id: "box_l", name: "Box L", group: "Box", price: box.l, from: boxStart, to: end, color: cfg.box.color, style: S.low, width: cfg.box.width });

    const lv = cfg.box.levels;
    if (lv.show && span > 0) {
      const half = (span * lv.stripPercentOfBox) / 200;
      const seen = new Set<string>();
      const strip = (pct: number, price: number) => {
        const k = price.toFixed(4);
        if (seen.has(k)) return;
        seen.add(k);
        bands.push({ id: `pct_${pct}_${k}`, group: "Box %", top: price + half, bottom: price - half, from: boxStart, to: end, color: lv.color });
        if (lv.label) lines.push({ id: `pct_${k}`, name: `${pct}%`, group: "Box %", price, from: boxStart, to: end, color: lv.color, style: "solid", width: 0, label: true, key: false });
      };
      for (const p of lv.percents as number[]) {
        strip(p, box.l + (span * p) / 100);
        if (lv.mirror && p !== 50) strip(100 - p, box.h - (span * p) / 100);
      }
    }

    if (cfg.boxVwap.show && Number.isFinite(box.vwap)) {
      add({ id: "box_vwap", name: cfg.boxVwap.name, group: "VWAP", price: box.vwap, from: boxStart, to: end, color: cfg.boxVwap.color, style: cfg.boxVwap.style, width: cfg.boxVwap.width });
    }
    if (cfg.poc.show) {
      const p = poc(box.bars, box.l, box.h, cfg.poc.rows, cfg.tick);
      add({ id: "poc", name: cfg.poc.name, group: "POC", price: p, from: boxStart, to: end, color: cfg.poc.color, style: cfg.poc.style, width: cfg.poc.width });
    }
  }

  // ── Asia / London sessions ───────────────────────────────────────────
  for (const [key, s] of Object.entries<any>(cfg.sessions)) {
    if (!s.show) continue;
    const [from, to] = sessionRange(ctx.date, s.start, s.end, tz);
    const r = rangeOf(ctx.bars, from, to);
    if (!r) continue;
    areas.push({ id: `${key}_range`, group: s.name, top: r.h, bottom: r.l, from, to, color: s.fill });
    add({ id: `${key}_h`, name: `${s.name} H`, group: s.name, price: r.h, from, to: end, color: s.color, style: S.high, width: s.width });
    add({ id: `${key}_l`, name: `${s.name} L`, group: s.name, price: r.l, from, to: end, color: s.color, style: S.low, width: s.width });
    if (s.middle) {
      add({ id: `${key}_m`, name: `${s.name} M`, group: s.name, price: (r.h + r.l) / 2, from, to: end, color: s.color, style: S.middle, width: s.width });
    }
  }

  // ── Previous days and week ───────────────────────────────────────────
  const pd = cfg.previousDays;
  if (pd.show) {
    for (let i = 0; i <= pd.older; i++) {
      const d = ctx.daily[ctx.daily.length - 1 - i];
      if (!d) break;
      const tag = i === 0 ? "" : `-${i}`;
      const color = i === 0 ? pd.color : pd.olderColor;
      const width = i === 0 ? pd.width : pd.olderWidth;
      add({ id: `pdh${i}`, name: `PDH${tag}`, group: i === 0 ? "PDH/PDL" : "Older days", price: d.h, from: left, to: end, color, style: S.high, width });
      add({ id: `pdl${i}`, name: `PDL${tag}`, group: i === 0 ? "PDH/PDL" : "Older days", price: d.l, from: left, to: end, color, style: S.low, width });
    }
  }
  const pw = cfg.previousWeek;
  const w = ctx.weekly[ctx.weekly.length - 1];
  if (pw.show && w) {
    add({ id: "pwh", name: "PWH", group: "PWH/PWL", price: w.h, from: left, to: end, color: pw.color, style: S.high, width: pw.width });
    add({ id: "pwl", name: "PWL", group: "PWH/PWL", price: w.l, from: left, to: end, color: pw.color, style: S.low, width: pw.width });
  }

  // ── Curves: EMAs and dynamic VWAP (from the box start, like Pine) ───
  for (const e of cfg.ema as any[]) {
    if (!e.show) continue;
    const values = ema(ctx.bars, e.length);
    const points: { t: number; v: number }[] = [];
    ctx.bars.forEach((b, i) => {
      if (b.t >= boxStart && b.t < end && Number.isFinite(values[i])) points.push({ t: b.t, v: values[i] });
    });
    curves.push({ id: `ema${e.length}`, name: e.name, group: "EMA", points, color: e.color, style: "solid", width: e.width });
  }
  const dv = cfg.dynamicVwap;
  if (dv.show) {
    let pv = 0;
    let vol = 0;
    const points: { t: number; v: number }[] = [];
    for (const b of ctx.bars) {
      if (b.t < boxStart || b.t >= end) continue;
      if (b.v > 0) {
        pv += ((b.h + b.l + b.c) / 3) * b.v;
        vol += b.v;
      }
      if (vol > 0) points.push({ t: b.t, v: pv / vol });
    }
    curves.push({ id: "dyn_vwap", name: dv.name, group: "VWAP", points, color: dv.color, style: dv.style, width: dv.width });
  }

  return { lines, bands, areas, curves, stats };
}

function round(x: number) {
  return Math.round(x * 100) / 100;
}

// Kept for scripts that want the box window without running everything.
export function boxWindow(date: string, cfg: Cfg): [number, number] {
  return [zoned(date, cfg.box.start, cfg.timeZone), zoned(date, cfg.box.end, cfg.timeZone)];
}
