// Makes made-up 1-minute data so the viewer can be tried before the real
// download. NOT market data. Writes data/raw/sample.csv.
//
//   pnpm sample          (then: pnpm days)
//
// Delete data/raw/sample.csv once the real data is in data/raw.

import fs from "node:fs";
import path from "node:path";
import { addDays, zoned, wallClock } from "../indicators/time";

const root = path.resolve(import.meta.dirname, "..");
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

const rows: string[] = ["timestamp,open,high,low,close,volume"];
let price = 25000;
let date = "2026-10-26";
const last = "2026-12-04";
while (date <= last) {
  const dow = new Date(date + "T12:00:00Z").getUTCDay();
  if (dow >= 1 && dow <= 5) {
    const start = zoned(addDays(date, -1), "18:00", "America/New_York");
    const end = zoned(date, "17:00", "America/New_York");
    let drift = gauss() * 0.15;
    for (let t = start; t < end; t += 60_000) {
      const w = wallClock(t, "America/New_York");
      const m = w.hour * 60 + w.minute;
      const ny = m >= 570 && m < 960;
      const vol = ny ? (m < 630 ? 9 : 5) : m >= 180 && m < 420 ? 3.5 : 2;
      if (rand() < 0.01) drift = gauss() * 0.4;
      const o = price;
      const c = o + drift + gauss() * vol;
      const h = Math.max(o, c) + Math.abs(gauss()) * vol * 0.6;
      const l = Math.min(o, c) - Math.abs(gauss()) * vol * 0.6;
      const v = Math.round((ny ? 400 : 120) * (0.5 + rand()));
      rows.push([t, o, h, l, c].map((x, i) => (i ? x.toFixed(2) : x)).join(",") + "," + v);
      price = c;
    }
  }
  date = addDays(date, 1);
}
fs.mkdirSync(path.join(root, "data/raw"), { recursive: true });
fs.writeFileSync(path.join(root, "data/raw/sample.csv"), rows.join("\n"));
console.log(`Wrote ${rows.length - 1} made-up bars to data/raw/sample.csv`);
