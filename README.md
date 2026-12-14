# Box Range Kit Viewer

Day-by-day NASDAQ 100 charts with the Box Range Kit lines, built from our own
1-minute data, so there's no TradingView history limit. Plus a table of every
reaction at a key line, for pattern analysis.

## First run (Mac Terminal)

Needs only [pnpm](https://pnpm.io/installation). You don't need Node on your PATH:
pnpm downloads the Node version pinned in `package.json` (`devEngines.runtime`)
into `node_modules` and uses it for every script.

```bash
cd ~/Projects/DuduProjects/trading_mate
pnpm install
pnpm dev           # opens the viewer in your browser
```

Then click **Sync** (bottom of the left nav), pick a start date and press
**Start sync**. See [Syncing data](#syncing-data).

No real data yet? `pnpm sample && pnpm days` makes **made-up** data to
try the app. Delete `data/raw/sample.csv` before preparing the real data.

## Syncing data

The **Sync** button (bottom of the left nav) keeps this PC's 1-minute data current.
It only works under `pnpm dev`, which runs the download for the page. One click
starts a sync right away (download new days, then rebuild the chart days) and
opens the popup to show progress; clicking again just hides or shows the popup.
On a PC with nothing synced yet it only opens the popup, to pick a start date.

- Each PC keeps its own **cursor** in `data/sync.json` (git-ignored):
  `{ "from": "2024-12-13", "to": "2026-12-12" }`, the first and last UTC day
  on disk. The popup shows that range, the chart's trading days, and what the
  next sync will fetch.
- **Sync new days** (what the click runs; the button in the popup runs it again) fetches from the day after `to` up to yesterday, one UTC
  day at a time into `data/raw/sync/<date>.csv`, moving `to` forward as each
  day finishes. Today is fetched as well but never counted, because it isn't
  finished; the next sync fetches it again. Then it rebuilds the chart days
  (what `pnpm days` does) and reloads the chart.
- **Older days** (collapsed): pick a date before `from`. It fetches from the
  day before `from` back to that date, newest first, moving `from` back as it
  goes, so the range never has gaps.
- **Stop** finishes the days in flight, keeps them, and rebuilds.
- A PC that downloaded with `pnpm download` before the cursor existed gets
  its cursor worked out from the files in `data/raw` the first time.
- The same thing from the Terminal: `pnpm sync`, `pnpm sync --older 2023-06-01`,
  `pnpm sync --start 2024-12-13` (first run with no data), `pnpm sync --status`.

`pnpm download` + `pnpm days` still work for a one-off bulk download.

## Using the viewer

- **← / →** step through trading days; or pick a date. Each new day opens
  fitted to the screen with the price axis in auto-scale, even if you had
  dragged or zoomed the axis on the previous day.
- **F** (or the fit button in the top bar) fits the whole day back on screen and turns price auto-scale back on.
- The **chevron** at the top-left of the chart's title box collapses it to the
  title line (date) and expands it again; PNGs follow the same state.
- **H** (or **Overlay** at the bottom of the left nav) hides / shows the whole indicator overlay: lines,
  bands, areas, curves and colour key. Order boxes and the title stay.
- Each day (on screen and in every PNG) runs from the **Asian session start,
  20:00 New York the evening before**, to the **daily 1-hour market break,
  17:00 New York** (02:30 IST in US summer time, 03:30 IST in winter). Change it in `app.config.json` → `view.startNY` /
  `view.endNY`. A start later than the end begins the previous evening.
- **Overnight context**: before 09:00 New York, candles are merged into 5-minute
  candles so Asia, London and the New York morning fit on one wide picture.
  Untick to see 1-minute.
- **Layout**: pages in the left nav, each with its own URL: **Chart**
  (`/chart/#YYYY-MM-DD`), **Backtests** (`/backtests`, saved backtest runs) and
  **Journal** (`/journal`, not built yet). The nav's bottom group holds the open
  page's actions (on the chart: Overlay, Sync, Settings). The top bar reads
  Long · Short · Run strategy | screenshot · date-range screenshots | fit. **Settings** opens a popup with one tab each for
  Indicators, Lines, Strategy, Trading and Display (the last tab is remembered).
- **Lines** (in Settings): every line with its price; untick a group to hide it.
- **Screenshots**: the camera icon (top right) saves this day; the calendar icon
  next to it exports a date range. In Chrome you pick a folder once
  and every day is saved into it as `YYYY-MM-DD.png`. Size is set in
  `app.config.json` → `export` (default 3440×1440). PNGs come out at
  exactly that size on any screen, Retina included. A date range also saves
  one PDF, `FROM_to_TO.pdf` (or `DATE.pdf` for one day), with every day as a
  page. Each page is exactly the image's size (1 px = 1 pt, not fitted to A4),
  and the pixels are stored losslessly (`src/pdf.ts`, no library).

### Order previews (visual only)

Like TradingView's long / short position tool. **Nothing is sent to a broker.**

- **Long / Short** (top bar) drops a box just below the buttons; drag it
  into place. Or **right-click** the chart → *Long preview* / *Short preview* at
  that price. Target is light blue, stop is light red; it starts at 1 : 2.
- **Drag** the target or stop edge, the entry line, the left/right edge, or the
  body to move the whole box. The pills show the profit at the target, the loss
  at the stop, and size with risk : reward on the entry line.
- **Click** a box to open its card: edit entry, or **Loss $**, **Loss %** or
  **Capital** and the contract size is worked out for you
  (size = loss ÷ (stop points × $ per point); changing capital keeps the same
  loss %). Margin = entry × size × $ per point ÷ leverage, with a warning when
  it is more than the capital. **Del** removes the selected box, **Esc** closes.
- **Orders panel** (bottom, collapsible): every box on the day with its loss at
  stop, profit at target, result, P&L in USD and R, and the day total. Result
  from the 1-minute candles inside the box: it fills when a candle trades
  through the entry, never resolves on that candle, a candle that reaches both
  stop and target counts as the stop (-1R), and one still open at the box's
  right edge is valued at the last close. *Not filled* = price never reached
  the entry inside the box (counts 0).
- **Settings → Trading**: capital (default 100 USD), leverage (500), contract
  size for new boxes (1.5) and $ per point per contract (1). Kept in the browser.
- Boxes are saved per day in the browser and are drawn into PNG screenshots.

Colour rule: each line family has its own colour; **solid = high, dashed = low,
dotted = middle**. The colour key is drawn on every picture.

| Line | Colour |
|---|---|
| Box H / L (09:30–09:45 NY) | purple; % strips light lavender |
| Box VWAP | orange |
| POC (box volume profile, 24 rows) | cyan |
| Asia H / L / M | pink |
| London H / L | teal |
| PDH / PDL | black; PDH-1..3 / PDL-1..3 grey |
| PWH / PWL | brown |
| EMA 9 / EMA 21 | dark / light grey |
| VWAP (dynamic, from the box) | thin dashed orange |

## Changing the indicator

The app only draws what the indicator returns:

- `pine/indicator/box_range_kit/config.json` — session times, colours, widths, styles, on/off.
- `pine/indicator/box_range_kit/box_range_kit.ts` — the calculations, next to the Pine script
  they port. It gets one day's bars and returns `lines`, `bands`, `areas` and
  `curves` (see `lib/types.ts`).
- `app.config.json` — symbol, time zones, chart window, export size, events.

Save either file and the viewer reloads on the same day.

### Loading another indicator while the app runs

Settings → Indicators → **+ Load indicator script…** picks a `.js` indicator
(plus its `.json` settings, if it has one). It draws alongside Box Range Kit,
on screen and in PNGs. Each indicator has an on/off switch, plus reload,
settings and remove icons. Loaded indicators are kept between visits. How to
write one: [pine/indicator/README.md](pine/indicator/README.md).

## Strategy backtests

**Settings → Strategy → + Load strategy script…** loads a strategy (plain JS, plus an optional `.json`). **Run backtest…** (or the toolbar's chart-line button) asks for the strategy, From and To dates, trading capital and risk per trade (default $20). It then shows:
- the final balance, the total deposited and the net P&L (when the balance can't cover the next trade's risk, another deposit of the capital is added)
- a line chart of the balance and deposits
- the headline stats
- the trade list (click a trade to open its day)

Every run is listed in the bottom panel's **Backtests** tab: right-click a run to show or hide it on the chart, open its details or delete it. The newest run is shown on the chart by default. The active run's trades are drawn on the chart: the target zone is light green if the target was hit, the stop zone light red if the stop was hit, and the other side is light grey. The contract and fill rules are in `pine/strategy/README.md`, and the example is `pine/strategy/asia_sweep/asia_sweep.js`, next to its TradingView twin `asia_sweep.pine`.

## Reaction table (for analysis)

```bash
pnpm events                          # all days
pnpm events 2025-01-01 2026-06-30 # a date range
```

Writes to `output/`:

- `levels.csv` — one row per day: every line's price and the box height.
- `events.csv` — one row each time price reached a key line, from 09:30 NY to
  2am IST (`events.untilDisplayTZ`; this is independent of the chart window,
  so the table still covers the afternoon). 2am IST is 16:30 New York during
  US daylight time and 15:30 otherwise; this switches by itself:
  - `from_side`: came down to the line (`above`) or up to it (`below`)
  - `kind`: `touch` (within 5% of box height), `wick` (through and closed back), `close` (closed through)
  - `move_5m` … `move_60m`: points moved after the event; positive = back to the side it came from
  - `mfe_pts` / `mae_pts`: best / worst move in the next 15 minutes
  - `outcome`: `reject` (bounced 30% of box height first), `break` (went through by that first) or `chop`
  - `vs_vwap`, `confluence` (other lines within 10% of box height), `minutes_after_box`, weekday

The thresholds are in `config.json` → `events`. A line gets a new event only
after price has moved away from it by 25% of the box height.

## Data notes

- Source: Dukascopy USATECH.IDX/USD, bid, 1-minute, tick volume.
  Prices differ by a few points from Fusion Markets NAS100, and volume is tick
  count, so the POC can sit a row or two off TradingView's.
- A trading day is the CFD day: 18:00 New York the evening before → 17:00.
  PDH/PDL and PWH/PWL use these days (weeks start Sunday evening).
- Unlike the Pine script, the viewer draws no weekday/date label above the
  09:30 New York box: the date is already in the title box and the top bar.
