// Runs a strategy module from the terminal with the viewer's fill engine
// (lib/strategy.ts: fill at the signal close, stop first, one position at a
// time) and prints the results in R.
//
//   pnpm backtest <strategy.js> [--config x.json] [--split YYYY-MM-DD] [from] [to]
//
// --split also reports the days before and from that date separately, e.g. a
// research/test boundary. Writes every trade to output/backtest_trades.csv.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import appConfig from "../app.config.json" with { type: "json" };
import boxRangeKitConfig from "../pine/indicator/box_range_kit/config.json" with { type: "json" };
import { buildContext, type DayFile, type IndexFile } from "../lib/context";
import { toCsv } from "../lib/events";
import { fromModule } from "../lib/plugin";
import { runStrategyDay, type SimTrade } from "../lib/strategy";
import { fmtTime } from "../lib/time";

const cfg: any = { ...appConfig, ...boxRangeKitConfig };
const root = path.resolve(import.meta.dirname, "..");

const argv = process.argv.slice(2);
const pos: string[] = [];
let file = "",
  confFile = "",
  split = "";
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--config") confFile = argv[++i];
  else if (argv[i] === "--split") split = argv[++i];
  else if (argv[i].startsWith("--")) fail(`Unknown option ${argv[i]}.`);
  else if (!file) file = argv[i];
  else pos.push(argv[i]);
}
if (!file) fail("Usage: pnpm backtest <strategy.js> [--config x.json] [--split YYYY-MM-DD] [from] [to]");
const [from = "0000", to = "9999"] = pos;
function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const mod = fromModule(await import(pathToFileURL(path.resolve(file)).href), path.basename(file));
const config = confFile ? JSON.parse(fs.readFileSync(path.resolve(confFile), "utf8")) : {};
const dataDir = path.join(root, "public/data");
const index: IndexFile = JSON.parse(fs.readFileSync(path.join(dataDir, "index.json"), "utf8"));
const dates = index.days.map((d) => d.key).filter((d) => d >= from && d <= to);

// R doesn't depend on the account settings: every full stop is -1R.
const opt = { risk: 100, pointValue: 1, leverage: 1 };
const trades: SimTrade[] = [];
let skipped = 0;
for (const date of dates) {
  const day: DayFile = JSON.parse(fs.readFileSync(path.join(dataDir, "days", `${date}.json`), "utf8"));
  const out = runStrategyDay(mod, buildContext(day, index, cfg), config, opt);
  trades.push(...out.trades);
  skipped += out.skipped;
}

function report(title: string, ts: SimTrade[]) {
  const r = ts.map((t) => t.r);
  const n = r.length;
  if (!n) return console.log(`\n${title}: no trades`);
  const sum = r.reduce((a, b) => a + b, 0);
  const avg = sum / n;
  const sd = Math.sqrt(r.reduce((s, x) => s + (x - avg) ** 2, 0) / Math.max(1, n - 1));
  const wins = r.filter((x) => x > 0);
  const loss = r.filter((x) => x < 0);
  let peak = 0,
    eq = 0,
    dd = 0,
    streak = 0,
    worst = 0;
  for (const x of r) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
    streak = x < 0 ? streak + 1 : 0;
    worst = Math.max(worst, streak);
  }
  const reasons = ["target", "stop", "time"].map((k) => `${k} ${ts.filter((t) => t.reason === k).length}`).join(", ");
  const days = new Set(ts.map((t) => t.date)).size;
  console.log(`\n${title}`);
  console.log(`  trades ${n} on ${days} days · win ${((wins.length / n) * 100).toFixed(0)}% · total ${sum.toFixed(1)}R · avg ${avg.toFixed(3)}R (t ${(avg / (sd / Math.sqrt(n))).toFixed(2)})`);
  console.log(`  profit factor ${(wins.reduce((a, b) => a + b, 0) / -loss.reduce((a, b) => a + b, 0)).toFixed(2)} · max drawdown ${dd.toFixed(1)}R · longest losing run ${worst} · exits: ${reasons}`);
}

console.log(`${mod.name}: ${dates.length} days (${dates[0]} → ${dates[dates.length - 1]}), ${trades.length} trades, ${skipped} signals skipped (a trade was open)`);
report("All", trades);
if (split) {
  report(`Before ${split}`, trades.filter((t) => t.date < split));
  report(`From ${split}`, trades.filter((t) => t.date >= split));
}
const kinds = [...new Set(trades.map((t) => t.label.split(" · ")[0].replace(/^.* (sweep & reclaim|failed break)$/, "$1")))];
for (const k of kinds) report(`Label: ${k}`, trades.filter((t) => t.label.includes(k)));

const tz = cfg.timeZone;
fs.mkdirSync(path.join(root, "output"), { recursive: true });
fs.writeFileSync(
  path.join(root, "output/backtest_trades.csv"),
  toCsv(trades.map((t) => ({ date: t.date, side: t.side, label: t.label, entry_ny: fmtTime(t.entryTime, tz), exit_ny: fmtTime(t.exitTime, tz), entry: t.entry, stop: t.stop, target: t.target, exit: t.exit, reason: t.reason, r: +t.r.toFixed(3) }))),
);
console.log("\n→ output/backtest_trades.csv");
