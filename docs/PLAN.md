# Trading Mate: plan

**Goal:** a simple charting app where an indicator can be plugged in, run over Nasdaq-100 price history day by day, and saved as screenshots, so sessions can be reviewed and the Box Range Kit setups tested outside TradingView.

## What the project is

A **local TypeScript web app**: no server or database, and it runs on this Mac. The app lives at the project root and already covers most of it.

| Layer | Choice (already built) |
|---|---|
| Language / build | TypeScript, **Vite 8** (dev server with hot reload), **tsx** for Node scripts |
| Charting | **TradingView Lightweight Charts v5** (open source, Apache-2.0). The licence asks for TradingView attribution: since 2026-12-13 the on-chart logo is off (our global `svg` icon style mangled it) and the attribution is a “Charts by TradingView” link in the settings popup's footer. Lines, boxes and labels are drawn by a custom *series primitive* (`src/overlay.ts`) directly onto the chart canvas, so they show up in exported PNGs. |
| Indicator contract | `lib/types.ts`: an indicator is a function `(DayContext, config) => IndicatorOutput`. It gets one day's 1-minute bars plus previous days and weeks, and returns `lines`, `bands`, `areas`, `curves` and `stats`. The app only draws what it returns. |
| Indicator | `pine/indicator/box_range_kit/box_range_kit.ts` (TS port of the Pine script, in the same folder) plus `pine/indicator/box_range_kit/config.json` (times, colours, on/off); app settings in `app.config.json` |
| Data | **Dukascopy USATECH.IDX/USD** (Nasdaq-100 CFD, bid, 1-minute, tick volume), downloaded with `dukascopy-node` via `pnpm download`. `pnpm days` splits it into one JSON file per CFD day (18:00→17:00 NY) under `public/data/`. |
| Screenshots | `chart.takeScreenshot()` at 3440×1440, one PNG per day, framed 20:00 NY the evening before → 17:00 NY. "This day" or "Date range"; in Chrome a date range saves straight into a folder you pick. |
| Analysis output | `pnpm events` writes `output/levels.csv` (each line's price per day) and `output/events.csv` (every reaction at a key line, with moves after 5/15/30/60 minutes, MFE/MAE, reject/break/chop). |

No new frameworks are needed. One possible addition: **Vitest** for parity tests (the TS port against values read off TradingView).

## Where it stands (checked 2026-12-13)

- The data in `public/data/` is **made-up sample data** (from `pnpm sample`; the first open is exactly 25000.00). No real data has been downloaded yet.
- The port draws the **levels only**: box with %-levels and mirrors, box VWAP, POC, Asia and London sessions, PDH/PDL back to -3, PWH/PWL, EMA 9/21, dynamic VWAP.
- **Missing compared with the Pine script:**
  - untaken prior levels (POI)
  - the New York session range
  - the four strategies (POI Sweep, Box Sweep & Reclaim, Box Break & Retest, Line Reversal): no signals, trades or R results
- **Small differences from the Pine script:**
  - Since 2026-12-14 the Pine script's default look matches the port (`config.json`): the same colours and widths, high/low/middle lines solid/dashed/dotted, an Asia middle line, one strip per %-level and mirror, and the box VWAP and POC drawn as plain lines with no strips.
  - The dynamic VWAP and EMAs are drawn until 2am IST rather than until midnight NY.
- **Indicators are loaded at build time** (`import indicator from "../pine/indicator/box_range_kit/box_range_kit"`). Editing the file hot-reloads it, but nothing can be injected while the app runs.
- `README.md` had the old folder path (`box_range_kit/viewer`); now fixed. The app has since moved from `viewer/` to the project root.

## Phases

### 1. Real data (small)
1. Run `pnpm download` in your own Terminal. It takes a while and fetches about 2 years of data.
2. Delete `data/raw/sample.csv`, then run `pnpm days`.
3. Check 3–5 days against TradingView (box H/L, Asia/London H/L, PDH/PDL). Write down the typical CFD-vs-chart offset.

**Done when:** real days load in the viewer and the spot checks agree to within a few points.

### 2. Line parity with the Pine script (medium)
- Add **untaken POI levels**: Asia, London, NY and daily highs/lows that are live until price trades through them, with a 5-day lookback and at most 20 lines.
- Add the optional **NY session** range.
- Add a parity check: a script that prints the levels for chosen dates, so they can be compared with TradingView. Optionally, Vitest cases for them.

**Done when:** every line the Pine script draws by default has an equivalent in the viewer, and any intentional differences are listed in the README.

### 3. Signals and trades (largest piece)
- Extend `IndicatorOutput` with:
  - `markers`: triangles and LONG/SHORT/REV labels
  - `trades`: entry, stop, target, side, setup, the line involved, and the result in R
- Teach `overlay.ts` to draw both, so they appear in screenshots.
- Port the four strategies from `pine/indicator/box_range_kit/box_range_kit.pine`, using the exact rules in memory/CLAUDE.md:
  - **POI Sweep:** 15% reversal, 6-minute window, stop 1.5× the distance from entry to the sweep extreme, 2R target, 9:45 until midnight.
  - **Box Sweep & Reclaim / Box Break & Retest:** once per side per day, entries from 9:45 to before 12:00, flat at 16:00, stop checked first.
  - **Line Reversal:** labels only.
- Add `pnpm trades` → `output/trades.csv`, plus a results summary per strategy. POI Sweep matters most here, because TradingView's table never scores it.

**Done when:** signals for a sample of days match what TradingView shows (same candles, same prices), and trades.csv totals for Reclaim and Retest match the on-chart results table over the same dates.

### 4. Injecting indicators at runtime: pick a file ✅ done 2026-12-13
Decided 2026-12-13: load from a **file picker**, while the app is running.
- A **Load indicator…** button opens a file picker for a `.js` file. The file is an ES module whose default export follows the indicator contract: `(DayContext, config) => IndicatorOutput`.
- The file is loaded with `import()` from a Blob URL. Its output is checked against the types before anything is drawn. Errors show in the Settings popup's Indicators tab; they don't break the chart.
- An **Indicators** list in the panel shows built-in Box Range Kit plus any loaded files, each with on/off and remove. Several can run together.
- **Reload** re-reads the picked file after you edit it. In Chrome the File System Access API keeps the file handle, so you don't have to pick it again.
- An indicator's settings come from an optional JSON file loaded alongside it. With no JSON, it gets an empty config.
- Loaded indicators are drawn in day and range screenshots, and used by `pnpm events`, the same way as Box Range Kit. For the Node scripts, that means a path argument.
- `pine/indicator/README.md` (was `indicators/README.md`) explains the contract.
- Writing the indicator itself (for example in TS, compiled to JS) is up to the author. The viewer only loads plain JS.

**Done when:** an example `.js` indicator picked from disk draws on the chart and in exported PNGs without restarting the app.

**Built (2026-12-13):** `src/plugins.ts` (picker, IndexedDB persistence of source/settings/file handles), `lib/plugin.ts` (output validation with defaults, shared with Node), `pnpm events --indicator x.js [--config x.json]`, docs in `pine/indicator/README.md`. The example `ny_open.js` was removed on 2026-12-13. Not built: automatic reload on file save (click ↻ instead).

### 5. Screenshots: one per day over a period ✅ window done 2026-12-13
Per-day images for a chosen date range (the "Date range" button, which already existed). Per-signal captures are **not** wanted.
- **Window, now the default:** from the **Asian session start (20:00 NY the evening before)** to the **daily 1-hour market break (17:00 NY**, which is 02:30 IST in US summer time and 03:30 IST in winter). It's set in `app.config.json` → `view.startNY` / `view.endNY`. The chart on screen uses the same window.
- **Events window:** `pnpm events` keeps its own end time (`events.untilDisplayTZ`, 02:00 IST), so the reaction table is unaffected. Its output was checked to be byte-for-byte the same as before.
- **Retina size fixed (2026-12-13):** the screenshot is taken in device pixels (2× on Retina), then scaled down to exactly `export.width` × `export.height`. On a 2× screen that gives 3440×1440 PNGs at about 380 KB, down from 6880×2880 at about 800 KB.
- Optional, later: **replay mode** (step through bar by bar with future candles hidden).

## Decisions (2026-12-13)
1. **Data:** keep the Dukascopy CFD (free, about 2 years of history). The offset from TradingView is recorded in phase 1.
2. **Indicator injection:** a file picker while the app runs (phase 4).
3. **Screenshots:** one per day over a chosen period, framed from 20:00 NY the evening before to 17:00 NY (the daily 1-hour break) by default (phase 5).
