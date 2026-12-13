// Keeps this PC's 1-minute data up to date, one UTC day at a time, and then
// rebuilds public/data. The viewer's Sync button runs this; it also works on
// its own:
//
//   pnpm sync                       # new days: cursor → today
//   pnpm sync --older 2023-06-01    # older days: 2023-06-01 → the day before the cursor's start
//   pnpm sync --start 2024-12-13    # first sync on a PC with no data: start here
//   pnpm sync --status              # print the cursor, nothing downloaded
//
// The cursor lives in data/sync.json (git-ignored, so each PC has its own):
//   { "from": "2024-12-13", "to": "2026-12-12" }
// = every UTC day from `from` to `to` (both included) is in data/raw. It moves
// one day at a time as each day finishes, so a stopped sync loses nothing.
// Today is still running, so it is downloaded but never counted: the next sync
// fetches it again.
//
// Output is one JSON object per line on stdout (the viewer reads it).

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { addDays } from "../indicators/time";
import { prepareDays, rawFiles } from "./prepare-days";

// dukascopy-node's ESM build is broken under Node 24; its CommonJS build works.
const { getHistoricalRates } = createRequire(import.meta.url)("dukascopy-node") as typeof import("dukascopy-node");

const root = path.resolve(import.meta.dirname, "..");
const cursorFile = path.join(root, "data/sync.json");
const syncDir = path.join(root, "data/raw/sync");
const indexFile = path.join(root, "public/data/index.json");
const PARALLEL = 4; // days fetched at once

export type Cursor = { from: string; to: string };
type Msg =
  | { type: "status"; cursor: Cursor | null; inferred: boolean; today: string; chart: { days: number; first: string; last: string } | null; sample: boolean }
  | { type: "progress"; phase: "download" | "build"; done: number; total: number; date?: string; text: string }
  | { type: "log"; text: string }
  | { type: "done"; cursor: Cursor | null; days: number; stopped: boolean; text: string }
  | { type: "error"; text: string };

const send = (m: Msg) => process.stdout.write(JSON.stringify(m) + "\n");
const utcToday = () => new Date().toISOString().slice(0, 10);
const isDate = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
const isSaturday = (d: string) => new Date(d + "T12:00:00Z").getUTCDay() === 6;

let stopping = false;
process.on("SIGTERM", () => (stopping = true));
process.on("SIGINT", () => (stopping = true));

// ── Cursor ─────────────────────────────────────────────────────────────
function readCursor(): Cursor | null {
  try {
    const c = JSON.parse(fs.readFileSync(cursorFile, "utf8"));
    return isDate(c.from) && isDate(c.to) ? { from: c.from, to: c.to } : null;
  } catch {
    return null;
  }
}
function saveCursor(c: Cursor) {
  fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
  fs.writeFileSync(cursorFile, JSON.stringify(c, null, 2) + "\n");
}

/** First and last timestamp of a CSV that is in time order (as dukascopy writes it). */
function fileSpan(file: string): [number, number] | null {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const read = (pos: number, len: number) => {
      const b = Buffer.alloc(len);
      return b.subarray(0, fs.readSync(fd, b, 0, len, pos)).toString("utf8");
    };
    const stamps = (text: string) => text.split(/\r?\n/).filter((l) => /^\d/.test(l)).map((l) => Number(l.split(",")[0]));
    const head = stamps(read(0, Math.min(size, 4096)));
    const tail = stamps(read(Math.max(0, size - 4096), Math.min(size, 4096)));
    return head.length && tail.length ? [head[0], tail[tail.length - 1]] : null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * A PC that downloaded with `pnpm download` before the cursor existed: work
 * the cursor out from the raw files. The last day seen may be partial, so the
 * cursor stops the day before it and the next sync fetches it again.
 * Made-up sample data (sample.csv) doesn't count.
 */
function inferCursor(): Cursor | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const f of rawFiles()) {
    if (path.basename(f) === "sample.csv") continue;
    const s = fileSpan(f);
    if (!s) continue;
    lo = Math.min(lo, s[0]);
    hi = Math.max(hi, s[1]);
  }
  if (!Number.isFinite(lo)) return null;
  const first = new Date(lo).toISOString().slice(0, 10);
  const last = new Date(hi).toISOString().slice(0, 10);
  return { from: first, to: addDays(last, -1) };
}

function chartInfo() {
  try {
    const idx = JSON.parse(fs.readFileSync(indexFile, "utf8"));
    const days: { key: string }[] = idx.days ?? [];
    return days.length ? { days: days.length, first: days[0].key, last: days[days.length - 1].key } : null;
  } catch {
    return null;
  }
}

// ── Download ───────────────────────────────────────────────────────────
/** One UTC day of 1-minute bid candles, written to data/raw/sync/<date>.csv. */
async function fetchDay(date: string): Promise<number> {
  const rows = isSaturday(date)
    ? [] // the market is shut all Saturday (UTC)
    : await getHistoricalRates({
        instrument: "usatechidxusd",
        dates: { from: date, to: addDays(date, 1) }, // `to` is not included
        timeframe: "m1",
        priceType: "bid",
        volumes: true,
        format: "array",
        batchSize: 5,
        pauseBetweenBatchesMs: 500,
        retryCount: 5,
        pauseBetweenRetriesMs: 2000,
        useCache: false,
      });
  fs.mkdirSync(syncDir, { recursive: true });
  const file = path.join(syncDir, `${date}.csv`);
  if (rows.length) {
    const lines = ["timestamp,open,high,low,close,volume", ...rows.map((r) => r.join(","))];
    fs.writeFileSync(file, lines.join("\n") + "\n");
  } else if (fs.existsSync(file)) fs.rmSync(file);
  return rows.length;
}

/** Every date from a to b, both included, in the order given (a may be after b). */
function span(a: string, b: string): string[] {
  const out: string[] = [];
  const dir = a <= b ? 1 : -1;
  for (let d = a; dir > 0 ? d <= b : d >= b; d = addDays(d, dir)) out.push(d);
  return out;
}

/**
 * Downloads `dates` (in order), PARALLEL at a time, calling `onDay` for each
 * finished day in order so the cursor only ever moves over days that are on disk.
 */
async function download(dates: string[], onDay: (date: string) => void, label: string): Promise<number> {
  let done = 0;
  for (let i = 0; i < dates.length && !stopping; i += PARALLEL) {
    const chunk = dates.slice(i, i + PARALLEL);
    const counts = await Promise.all(chunk.map(fetchDay));
    chunk.forEach((d, k) => {
      onDay(d);
      done++;
      send({ type: "progress", phase: "download", done, total: dates.length, date: d, text: `${label} ${d}: ${counts[k] ? `${counts[k]} bars` : "no trading"}` });
    });
  }
  return done;
}

function build(): number {
  send({ type: "progress", phase: "build", done: 0, total: 1, text: "Building chart days…" });
  const r = prepareDays((text) => send({ type: "log", text }));
  return r.days;
}

// ── Main ───────────────────────────────────────────────────────────────
async function main() {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const today = utcToday();
  let cursor = readCursor();
  let inferred = false;
  if (!cursor) {
    cursor = inferCursor();
    inferred = !!cursor;
    if (cursor && !args.includes("--status")) saveCursor(cursor);
  }

  if (args.includes("--status")) {
    const sample = rawFiles().some((f) => path.basename(f) === "sample.csv");
    send({ type: "status", cursor, inferred, today, chart: chartInfo(), sample });
    return;
  }

  const older = opt("--older");
  if (older !== undefined) {
    if (!isDate(older)) throw new Error(`--older needs a date like 2024-01-31, not "${older}"`);
    if (!cursor) throw new Error("Nothing synced yet: run a normal sync first.");
    if (older >= cursor.from) throw new Error(`${older} is not older than the first synced day (${cursor.from}).`);
    // Newest first, so the synced range stays one unbroken block.
    const c = cursor;
    const n = await download(span(addDays(c.from, -1), older), (d) => saveCursor((c.from = d, c)), "Older");
    const days = build();
    send({ type: "done", cursor: c, days, stopped: stopping, text: stopping ? `Stopped after ${n} older days; now from ${c.from}.` : `Added ${n} older days; now from ${c.from}.` });
    return;
  }

  if (!cursor) {
    const start = opt("--start");
    if (!isDate(start)) throw new Error("No data on this PC yet: pick a start date (--start YYYY-MM-DD).");
    if (start > today) throw new Error("The start date is in the future.");
    cursor = { from: start, to: addDays(start, -1) };
    saveCursor(cursor);
  }

  // Finished days: the day after the cursor up to yesterday. Then today, which
  // is still running, so the cursor doesn't move past it.
  const c = cursor;
  const finished = c.to < addDays(today, -1) ? span(addDays(c.to, 1), addDays(today, -1)) : [];
  const n = await download(finished, (d) => saveCursor((c.to = d, c)), "Day");
  if (!stopping) {
    const bars = await fetchDay(today);
    send({ type: "progress", phase: "download", done: n, total: finished.length, date: today, text: `Today ${today} (so far): ${bars} bars` });
  }
  const days = build();
  const text = stopping ? `Stopped: synced to ${c.to}.` : n ? `Synced ${n} new day${n === 1 ? "" : "s"}, plus today so far.` : "Already up to date; refreshed today so far.";
  send({ type: "done", cursor: c, days, stopped: stopping, text });
}

main().catch((e) => {
  send({ type: "error", text: e instanceof Error ? e.message : String(e) });
  process.exitCode = 1;
});
