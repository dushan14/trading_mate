// Writes the tables used for pattern analysis:
//   output/levels.csv  one row per day: every line's price, box height, etc.
//   output/events.csv  one row each time price reached a key line, with what happened next
//
//   pnpm events                     (all days)
//   pnpm events 2026-01-01 2026-06-30   (a date range)
//
// Loaded indicators (the same .js files the viewer loads) add their key lines
// to the reaction table and their stats to levels.csv (prefixed with the
// indicator's name). --config applies to the --indicator before it:
//   pnpm events --indicator my.js [--config my.json] [--indicator other.js …]

import fs from "node:fs";
import path from "node:path";
import appConfig from "../app.config.json" with { type: "json" };
import boxRangeKitConfig from "../pine/indicator/box_range_kit/config.json" with { type: "json" };
import indicator from "../pine/indicator/box_range_kit/box_range_kit";
import { buildContext, eventsEnd, type DayFile, type IndexFile } from "../lib/context";
import { findEvents, toCsv } from "../lib/events";
import { fromModule, runPlugin, type PluginModule } from "../lib/plugin";
import { pathToFileURL } from "node:url";

/** App settings plus the Box Range Kit settings, as one object. */
const config = { ...appConfig, ...boxRangeKitConfig };

const root = path.resolve(import.meta.dirname, "..");
const dataDir = path.join(root, "public/data");
const outDir = path.join(root, "output");
// ── Arguments ──
const positional: string[] = [];
const pluginArgs: { file: string; config?: string }[] = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--indicator") pluginArgs.push({ file: need(argv[++i], a) });
  else if (a === "--config") {
    if (!pluginArgs.length) fail("--config must follow an --indicator.");
    pluginArgs[pluginArgs.length - 1].config = need(argv[++i], a);
  } else if (a.startsWith("--")) fail(`Unknown option ${a}.`);
  else positional.push(a);
}
const [from = "0000", to = "9999"] = positional;
function need(v: string | undefined, flag: string) {
  if (!v) fail(`${flag} needs a file path.`);
  return v!;
}
function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const plugins: { mod: PluginModule; config: any }[] = [];
for (const p of pluginArgs) {
  const file = path.resolve(p.file);
  const mod = fromModule(await import(pathToFileURL(file).href), path.basename(file));
  const config = p.config ? JSON.parse(fs.readFileSync(path.resolve(p.config), "utf8")) : {};
  plugins.push({ mod, config });
  console.log(`Indicator: ${mod.name}${p.config ? ` (settings ${path.basename(p.config)})` : ""}`);
}

const index: IndexFile = JSON.parse(fs.readFileSync(path.join(dataDir, "index.json"), "utf8"));
const dates = index.days
  .map((d) => d.key)
  .filter((d) => d >= from && d <= to)
  .filter((d) => {
    const dow = new Date(d + "T12:00:00Z").getUTCDay();
    return dow >= 1 && dow <= 5;
  });

const levels: Record<string, unknown>[] = [];
const events: Record<string, unknown>[] = [];
for (const date of dates) {
  const day: DayFile = JSON.parse(fs.readFileSync(path.join(dataDir, "days", `${date}.json`), "utf8"));
  // Lines and the VWAP run to the events end, not just the chart window.
  const ctx = buildContext(day, index, config, eventsEnd(date, config));
  const out = indicator(ctx, config);
  // Loaded indicators: key lines join the reaction table; stats get a name prefix.
  for (const p of plugins) {
    let po;
    try {
      po = runPlugin(p.mod, ctx, p.config);
    } catch (e) {
      fail(`${p.mod.name} failed on ${date}: ${e instanceof Error ? e.message : e}`);
    }
    out.lines.push(...po.lines);
    for (const [k, v] of Object.entries(po.stats)) out.stats[`${p.mod.name}.${k}`] = v;
  }
  levels.push(out.stats);
  events.push(...(findEvents(date, ctx.bars, out, config, ctx.viewEnd) as any[]));
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "levels.csv"), toCsv(levels));
fs.writeFileSync(path.join(outDir, "events.csv"), toCsv(events));
console.log(`${dates.length} days → output/levels.csv, ${events.length} events → output/events.csv`);
