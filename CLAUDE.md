# Trading Mate

A workspace for analysing Nasdaq-100 trading sessions with the Box Range Kit indicator's levels and strategy rules. It has two parts:

1. **`pine/indicator/box_range_kit/box_range_kit.pine`**: the TradingView indicator. **The source of truth for every level and rule.**
2. **The viewer** (project root): a local TypeScript web app that redraws the indicator over our own 1-minute data, exports screenshots and writes CSVs for analysis. The roadmap is in `docs/PLAN.md`.

## Files

| Path | What it is |
|---|---|
| `pine/indicator/`, `pine/strategy/` | **Everything Pine.** Each has a `README.md` (the loadable-indicator / strategy contract) and one folder per script: the `.pine` file, its TS/JS translation, its settings JSON and its docs. The `.pine` files here are the copies we edit. |
| `pine/indicator/box_range_kit/box_range_kit.pine` | The Pine v6 indicator. |
| `pine/indicator/box_range_kit/box_range_kit.ts` + `config.json` | Its port and the port's settings (levels, sessions, colours). |
| `pine/indicator/box_range_kit/README.md` | The indicator docs. Partly out of date: its features list names only the 38.3/50/61.8 levels, but the script draws five, plus mirrors. |
| `pine/indicator/box_range_kit/readme_section.md` | An excerpt of that README covering session hours and untaken POIs. |
| `pine/indicator/box_range_kit/readme_sweep.md` | The old "Session Sweep Strategy" docs for Reclaim and Retest. Its settings-group name is out of date. |
| `pine/strategy/asia_sweep/` | The example backtest strategy: `asia_sweep.pine` (TradingView) and its translation `asia_sweep.js` + `.json`. |
| `pine/strategy/opening_drive/` | NY opening drive: direction from the first 2 minutes, entry on the 3rd minute (the 9:31 close), at most one trade per day. A JS module and its JSON, with no `.pine` version. Research and results are in its README (`pnpm drive`). |
| `pine/strategy/drive_filter/` | The opening-drive filter from the research: line sweeps and failed breaks taken only in the direction of the first 2 minutes. A JS module and its JSON, with no `.pine` version. It rebuilds the indicator's key lines itself (checked equal on all days). Results are in its README. |
| `app.config.json` | App settings: symbol, time zones, view window, CFD day start, `events`, `export`. Merged with the indicator's `config.json` into one `cfg` at load. |
| `docs/PLAN.md` | The roadmap for the viewer (data, line parity, signals, runtime indicators, screenshots). |
| `README.md` | The viewer's docs (setup, usage, intentional differences from the Pine script). |
| `src/`, `lib/`, `scripts/` | The viewer app: UI, shared logic (incl. `types.ts`, `time.ts`, the backtest engine `strategy.ts`), Node scripts. See below. |

## Viewer (project root)

- **Stack:** Vite 8, TypeScript, TradingView Lightweight Charts v5 and tsx, managed with **pnpm** (`packageManager` in package.json; build approvals in `pnpm-workspace.yaml`). Node 24.18.0 is pinned in `devEngines.runtime` and downloaded by pnpm into `node_modules/.bin/node`, so run tools via `pnpm <script>` / `pnpm exec`. Don't call `node` or `npx` directly: Dushan's shell has no Node on the PATH. There's no server and no database; the only back end is the Sync endpoint in `vite.config.ts`, which exists under `pnpm dev` only.
- **Commands:** run these from the project root. `pnpm download` is slow and fetches data, so ask Dushan to run it in their own Terminal.
  - `pnpm sync`: what the left nav's **Sync** button runs (`scripts/sync.ts`, via a dev-server endpoint in `vite.config.ts`). Downloads UTC days into `data/raw/sync/` with `dukascopy-node`, moving a per-PC cursor in `data/sync.json` (git-ignored), then rebuilds the days (one click on the button does both). `--older D`, `--start D`, `--status`. It fetches data, so ask Dushan before running it.
  - `pnpm download`: a one-off bulk download (about 2 years) into `data/raw`.
  - `pnpm days`: splits the raw data into `public/data/days/*.json` plus `index.json` (`scripts/prepare-days.ts`).
  - `pnpm dev`: opens the viewer.
  - `pnpm events`: writes `output/levels.csv` and `output/events.csv`. Add `--indicator x.js [--config x.json]` to include loaded indicators.
  - `pnpm research`: hypothesis tests in R with controls (placebo lines, opposite-direction trades, 3-period stability), written to `output/research/report.md` + CSVs (`scripts/research.ts`, ~2 s). Findings so far: `docs/RESEARCH.md`.
  - `pnpm discover`: builds rules from setups × conditions (all known at entry) on TRAIN (first 60% of days), checks how many pass by luck with random-direction runs, then scores the passes once on TEST (`scripts/discover.ts`, ~8 s). Shares `scripts/research-common.ts` with `pnpm research`. New conditions must use only what's known at the entry candle (an earlier version leaked the full London range into London-session trades).
  - `pnpm backtest <strategy.js> [--config x.json] [--split D] [from] [to]`: runs a strategy module with the viewer's fill engine and prints R stats; trades go to `output/backtest_trades.csv` (`scripts/backtest.ts`).
  - `pnpm drive`: research for the opening-drive strategy. It runs a grid of stop × target × exit × filter through the module and the fill engine, splits research/test at 2026-03-02 and adds a luck check (`scripts/drive-research.ts`, about 40 s). Output goes to `output/research/drive.md`.
  - `pnpm sample`: makes made-up data for testing.
  - `pnpm icons`: rebuilds the favicon and app icons (`public/icons/`, used by `index.html` and `public/manifest.webmanifest`) from `public/logo.png`.
- **Pages / URLs:** `/chart/#YYYY-MM-DD`, `/backtests` (saved runs), `/journal` (placeholder); `showPage` in `src/main.ts`. Fetch app files with absolute URLs (`/data/…`, `/api/…`): relative ones break under `/chart/`.
- **Left nav:** the top items pick a page (Chart, Backtests; Journal to come). The bottom group (`.rail-foot`, now Overlay, Sync, Settings) holds actions for the *selected page*, not app-wide ones: another page gets its own set there.
- **Indicator contract** (`lib/types.ts`): `(DayContext, config) => IndicatorOutput`, where the output is `lines`, `bands`, `areas`, `curves` and `stats`. The app draws only what an indicator returns. All drawing is done in `src/overlay.ts`, a series primitive that paints on the chart canvas, so anything drawn there also appears in exported PNGs. Keep it that way.
- **Loaded indicators:** plain-JS ES modules picked in the Settings popup's Indicators tab (`src/plugins.ts`, stored in IndexedDB), checked by `lib/plugin.ts`, also usable via `pnpm events --indicator file.js [--config file.json]`. Contract: `pine/indicator/README.md`.
- **Strategies:** plain-JS modules that return signals per day, loaded under Settings → Strategy (same IndexedDB store, `kind: "strategy"`). `lib/strategy.ts` fills them: at the signal candle's close, stop first, one position at a time, size = risk ÷ (stop pts × $/pt). The account tops up by another `capital` whenever the balance is below the next trade's risk; winnings stay in (`summarise`). The UI is `src/strategy.ts`: the popup, the balance line, the bottom panel's Backtests tab (runs saved in IndexedDB via `src/db.ts`), and trade boxes drawn through the overlay, where the hit side is green (target) or red (stop) and the other side grey. Contract: `pine/strategy/README.md`.
- **Port:** `pine/indicator/box_range_kit/box_range_kit.ts` with `pine/indicator/box_range_kit/config.json`. A translation always lives in the same folder as its `.pine`. When porting logic, follow the Pine script line by line and note any intentional differences in `README.md`.
- **Data:** the **Dukascopy USATECH.IDX/USD CFD** (bid, tick volume), *not* CME NQ futures. Prices are a few points off TradingView, and the POC can sit a row or two off.
- **Trading day:** 18:00 NY the evening before → 17:00 NY.
- **Display time zone:** IST (Asia/Kolkata). The chart and every PNG show 20:00 NY the evening before (the Asian session start) → 17:00 NY (the daily 1-hour break), set in `config.json` → `view`. `pnpm events` has its own end time, `events.untilDisplayTZ` (02:00 IST). Keep the two separate.
- **Running it here:** `.claude/launch.json` has a `viewer` entry for the browser preview (port 5173).
- **Generated folders:** `data/raw/`, `public/data/` and `output/` are generated and git-ignored; never hand-edit them. Until real data has been downloaded, `public/data/` holds **made-up sample data**: never draw conclusions from it.

## Ground rules

- **The script wins.** If the readmes, the TS port, memory notes or my own assumptions disagree with `pine/indicator/box_range_kit/box_range_kit.pine`, follow the script and point out the difference.
- **Time zone:** the rules use America/New_York. In the Pine script, PDH/PDL and PWH/PWL come from the symbol's daily and weekly candles; in the viewer they come from CFD days and weeks (weeks start Sunday evening).
- **Results in R:** report results as R-multiples, as the script does. When one candle hits both stop and target, count it as a stop (-1R), and don't resolve a trade on its entry candle.
- **Analysis only:** no placing trades and no personal investment advice. Review what happened and test rules; don't tell Dushan what to trade.
- **Keep memory current:** when a rule is clarified or a new fact about the data or workflow comes up, update the memory notes in the same turn.

## Rule details that are easy to get wrong

Check these against the script before relying on them:

- **Mirrored levels** are measured down from the box high, so they sit inside the box; they aren't extensions. The 38.3% mirror (61.7%) almost coincides with 61.8%, and the 61.8% mirror (38.2%) with 38.3%, so expect near-duplicate POI Sweep signals.
- **POI Sweep:**
  - It runs from 9:45 until midnight NY, with no daily trade limit, and isn't counted in TradingView's results table.
  - The reversal price is the contact candle's high or low ± 15% of the box height. Confirmation is a later candle's close within 6 minutes of the contact candle's open.
  - The stop is 1.5 × the distance from the entry close to the sweep extreme (the furthest price through the confirming candle). The target is 2 × the stop distance.
- **Box Sweep & Reclaim / Box Break & Retest:**
  - Each trades once per side per day. Entries are allowed from 9:45 until before 12:00, and open trades are closed at the 16:00 candle close.
  - TradingView's results table covers only these two strategies.
- **Line Reversal** prints labels only, with no stop or target.
