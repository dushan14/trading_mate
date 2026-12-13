# Trading Mate

A workspace for analysing Nasdaq-100 trading sessions with the Box Range Kit indicator's levels and strategy rules. It has two parts:

1. **`pine/box_range_kit.pine`**: the TradingView indicator. **The source of truth for every level and rule.**
2. **The viewer** (project root): a local TypeScript web app that redraws the indicator over our own 1-minute data, exports screenshots and writes CSVs for analysis. The roadmap is in `docs/PLAN.md`.

## Files

| Path | What it is |
|---|---|
| `pine/box_range_kit.pine` | The Pine v6 indicator. Development happens in a separate project; don't edit it here unless asked. |
| `pine/README.md` | The indicator docs. Partly out of date: its features list names only the 38.3/50/61.8 levels, but the script draws five, plus mirrors. |
| `pine/readme_section.md` | An excerpt of `pine/README.md` covering session hours and untaken POIs. |
| `pine/readme_sweep.md` | The old "Session Sweep Strategy" docs for Reclaim and Retest. Its settings-group name is out of date. |
| `docs/PLAN.md` | The roadmap for the viewer (data, line parity, signals, runtime indicators, screenshots). |
| `README.md` | The viewer's docs (setup, usage, intentional differences from the Pine script). |
| `src/`, `indicators/`, `lib/`, `scripts/` | The viewer app: UI, indicator port, shared logic, Node scripts. See below. |

## Viewer (project root)

- **Stack:** Vite 8, TypeScript, TradingView Lightweight Charts v5 and tsx, managed with **pnpm** (`packageManager` in package.json; build approvals in `pnpm-workspace.yaml`). Node 24.18.0 is pinned in `devEngines.runtime` and downloaded by pnpm into `node_modules/.bin/node`, so run tools via `pnpm <script>` / `pnpm exec`. Don't call `node` or `npx` directly: Dushan's shell has no Node on the PATH. There's no server and no database; the only back end is the Sync endpoint in `vite.config.ts`, which exists under `pnpm dev` only.
- **Commands:** run these from the project root. `pnpm download` is slow and fetches data, so ask Dushan to run it in their own Terminal.
  - `pnpm sync`: what the toolbar's **Sync** button runs (`scripts/sync.ts`, via a dev-server endpoint in `vite.config.ts`). Downloads UTC days into `data/raw/sync/` with `dukascopy-node`, moving a per-PC cursor in `data/sync.json` (git-ignored), then rebuilds the days. `--older D`, `--start D`, `--status`. It fetches data, so ask Dushan before running it.
  - `pnpm download`: a one-off bulk download (about 2 years) into `data/raw`.
  - `pnpm days`: splits the raw data into `public/data/days/*.json` plus `index.json` (`scripts/prepare-days.ts`).
  - `pnpm dev`: opens the viewer.
  - `pnpm events`: writes `output/levels.csv` and `output/events.csv`. Add `--indicator x.js [--config x.json]` to include loaded indicators.
  - `pnpm sample`: makes made-up data for testing.
- **Indicator contract** (`indicators/types.ts`): `(DayContext, config) => IndicatorOutput`, where the output is `lines`, `bands`, `areas`, `curves` and `stats`. The app draws only what an indicator returns. All drawing is done in `src/overlay.ts`, a series primitive that paints on the chart canvas, so anything drawn there also appears in exported PNGs. Keep it that way.
- **Loaded indicators:** plain-JS ES modules picked in the Settings panel (`src/plugins.ts`, stored in IndexedDB), checked by `lib/plugin.ts`, also usable via `pnpm events --indicator file.js [--config file.json]`. Contract and example: `indicators/README.md`, `indicators/examples/`.
- **Port:** `indicators/box_range_kit.ts` with `indicators/config.json`. When porting logic, follow the Pine script line by line and note any intentional differences in `README.md`.
- **Data:** the **Dukascopy USATECH.IDX/USD CFD** (bid, tick volume), *not* CME NQ futures. Prices are a few points off TradingView, and the POC can sit a row or two off.
- **Trading day:** 18:00 NY the evening before → 17:00 NY.
- **Display time zone:** IST (Asia/Kolkata). The chart and every PNG show 20:00 NY the evening before (the Asian session start) → 17:00 NY (the daily 1-hour break), set in `config.json` → `view`. `pnpm events` has its own end time, `events.untilDisplayTZ` (02:00 IST). Keep the two separate.
- **Running it here:** `.claude/launch.json` has a `viewer` entry for the browser preview (port 5173).
- **Generated folders:** `data/raw/`, `public/data/` and `output/` are generated and git-ignored; never hand-edit them. Until real data has been downloaded, `public/data/` holds **made-up sample data**: never draw conclusions from it.

## Ground rules

- **The script wins.** If the readmes, the TS port, memory notes or my own assumptions disagree with `pine/box_range_kit.pine`, follow the script and point out the difference.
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
