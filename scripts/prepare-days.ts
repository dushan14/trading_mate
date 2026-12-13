// Turns the downloaded 1-minute CSV files into one file per trading day.
// Used by `pnpm days` (scripts/prepare.ts) and by the Sync button (scripts/sync.ts).
//
// Reads every .csv under data/raw, subfolders included (columns:
// timestamp,open,high,low,close,volume; timestamp in epoch ms UTC), and writes:
//   public/data/index.json        list of days and weeks (for PDH/PDL, PWH/PWL)
//   public/data/days/<date>.json  that day's 1-minute bars (+ warm-up bars)
//
// A "trading day" is the CFD day: 18:00 New York the evening before, to 17:00.

import fs from "node:fs";
import path from "node:path";
import { addDays, wallClock, weekKey, minutesOf } from "../indicators/time";
import config from "../indicators/config.json" with { type: "json" };

const root = path.resolve(import.meta.dirname, "..");
const rawDir = path.join(root, "data/raw");
const outDir = path.join(root, "public/data");
const WARMUP = 300; // bars from the previous day, for EMAs
const MIN_BARS = 60; // skip near-empty days (holidays)

type Row = [number, number, number, number, number, number];

export function readCsv(file: string): Row[] {
  const text = fs.readFileSync(file, "utf8");
  const rows: Row[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || !/^\d/.test(line)) continue; // skip header / blanks
    const p = line.split(",");
    const t = Number(p[0]);
    const r: Row = [t, +p[1], +p[2], +p[3], +p[4], p[5] === undefined ? 0 : +p[5]];
    if (r.slice(0, 5).every(Number.isFinite)) rows.push(r);
  }
  return rows;
}

/** Every .csv under data/raw, subfolders included. */
export function rawFiles(): string[] {
  if (!fs.existsSync(rawDir)) return [];
  return (fs.readdirSync(rawDir, { recursive: true }) as string[]).filter((f) => f.endsWith(".csv")).map((f) => path.join(rawDir, f));
}

export type PrepareResult = { days: number; first: string; last: string; bars: number };

/** Rebuilds public/data from data/raw. Throws if there is no raw data. */
export function prepareDays(log: (msg: string) => void = console.log): PrepareResult {
  const files = rawFiles();
  if (!files.length) throw new Error(`No .csv files in ${rawDir}. Sync or download first (see README).`);

  const byTime = new Map<number, Row>();
  for (const f of files) for (const r of readCsv(f)) byTime.set(r[0], r);
  const all = [...byTime.values()].sort((a, b) => a[0] - b[0]);
  log(`${all.length.toLocaleString()} one-minute bars from ${files.length} file(s)`);

  // CFD trading date for a bar: bars from 18:00 NY onward belong to the next date.
  const dayStart = minutesOf(config.cfdDayStartNY);
  function tradingDate(t: number): string {
    const w = wallClock(t, config.timeZone);
    return w.hour * 60 + w.minute >= dayStart ? addDays(w.date, 1) : w.date;
  }

  const groups = new Map<string, Row[]>();
  for (const r of all) {
    const d = tradingDate(r[0]);
    let g = groups.get(d);
    if (!g) groups.set(d, (g = []));
    g.push(r);
  }

  const dates = [...groups.keys()].filter((d) => groups.get(d)!.length >= MIN_BARS).sort();
  fs.mkdirSync(path.join(outDir, "days"), { recursive: true });

  const days: any[] = [];
  const weeks = new Map<string, { key: string; o: number; h: number; l: number; c: number }>();
  let prev: Row[] = [];
  for (const d of dates) {
    const bars = groups.get(d)!;
    const o = bars[0][1];
    const c = bars[bars.length - 1][4];
    let h = -Infinity;
    let l = Infinity;
    for (const b of bars) {
      if (b[2] > h) h = b[2];
      if (b[3] < l) l = b[3];
    }
    days.push({ key: d, o, h, l, c, n: bars.length });

    const wk = weekKey(d);
    const w = weeks.get(wk);
    if (!w) weeks.set(wk, { key: wk, o, h, l, c });
    else {
      w.h = Math.max(w.h, h);
      w.l = Math.min(w.l, l);
      w.c = c;
    }

    const rows = [...prev.slice(-WARMUP), ...bars];
    fs.writeFileSync(path.join(outDir, "days", `${d}.json`), JSON.stringify({ date: d, bars: rows }));
    prev = bars;
  }

  const index = { symbol: config.symbol, days, weeks: [...weeks.values()] };
  fs.writeFileSync(path.join(outDir, "index.json"), JSON.stringify(index));
  log(`Wrote ${days.length} trading days (${dates[0]} → ${dates[dates.length - 1]}) to public/data`);
  return { days: days.length, first: dates[0], last: dates[dates.length - 1], bars: all.length };
}
