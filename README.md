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
pnpm download      # ~2 years of 1-minute data into data/raw (takes a while)
pnpm days       # splits it into one file per trading day
pnpm dev           # opens the viewer in your browser
```

No real data yet? `pnpm sample && pnpm days` makes **made-up** data to
try the app. Delete `data/raw/sample.csv` before preparing the real data.

## Using the viewer

- **← / →** step through trading days; or pick a date. Each new day opens
  fitted to the screen with the price axis in auto-scale, even if you had
  dragged or zoomed the axis on the previous day.
- **F** fits the whole day back on screen and turns price auto-scale back on.
- Each day (on screen and in every PNG) runs from the **Asian session start,
  20:00 New York the evening before**, to the **daily 1-hour market break,
  17:00 New York** (02:30 IST in US summer time, 03:30 IST in winter). Change it in `indicators/config.json` → `view.startNY` /
  `view.endNY`. A start later than the end begins the previous evening.
- **Overnight context**: before 09:00 New York, candles are merged into 5-minute
  candles so Asia, London and the New York morning fit on one wide picture.
  Untick to see 1-minute.
- **Layout**: feature nav on the left (Chart now; Diary and Analysis are
  placeholders), the chart in the middle, and a **Settings** panel on the right
  (indicators, display toggles, lines). The sliders icon at the top right
  collapses or opens the panel; the choice is remembered.
- **Lines** (in Settings): every line with its price; untick a group to hide it.
- **Screenshots**: the camera icon (top right) saves this day; the calendar icon
  next to it exports a date range. In Chrome you pick a folder once
  and every day is saved into it as `YYYY-MM-DD.png`. Size is set in
  `indicators/config.json` → `export` (default 3440×1440). PNGs come out at
  exactly that size on any screen, Retina included.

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

- `indicators/config.json` — session times, colours, widths, styles, on/off.
- `indicators/box_range_kit.ts` — the calculations. It gets one day's bars and
  returns `lines`, `bands`, `areas` and `curves` (see `indicators/types.ts`).

Save either file and the viewer reloads on the same day.

### Loading another indicator while the app runs

Settings → Indicators → **+ Load indicator script…** picks a `.js` indicator
(plus its `.json` settings, if it has one). It draws alongside Box Range Kit,
on screen and in PNGs. Each indicator has an on/off switch, plus reload,
settings and remove icons. Loaded indicators are kept between visits. How to
write one: [indicators/README.md](indicators/README.md). For an example, see
`indicators/examples/ny_open.js`.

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
