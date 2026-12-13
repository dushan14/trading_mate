# Box Range Kit

Box Range Kit is a TradingView Pine Script indicator for marking a configurable New York session range and tracking common intraday reference levels.

## Features

- Draws a range box for a selected session time
- Displays session high and low
- Adds 38.3%, 50%, and 61.8% percentage levels
- Shows horizontal and dynamic VWAP
- Displays 9-period and 21-period EMA lines
- Calculates a fixed-range volume profile POC
- Marks confirmed long and short sweep entries and shades their stop and target zones
- Displays previous day and previous week high/low levels
- Keeps untaken prior session and daily highs/lows on the chart until price takes them
- Session Sweep Strategy: sweep-and-reclaim and break-and-retest signals with stop, target and a results table
- Supports overnight sessions and optional latest-session-only drawings

## Installation

1. Open TradingView and create a chart.
2. Open **Pine Editor**.
3. Copy the contents of `box_range_kit.pine`.
4. Paste them into the Pine Editor.
5. Click **Add to chart**.

## Basic Setup

The indicator uses the **America/New_York** time zone.

The default session range is:

- Start: `9:30`
- End: `9:45`

You can change these times in **Time Settings - EST / New York**. End times earlier than start times are handled as overnight sessions.

Enable or disable each drawing group from the script settings:

- High / Low Lines
- Day Separation
- Box Appearance
- Percentage Levels
- Box VWAP
- Box EMA Lines
- Fixed Range Volume Profile POC
- Trading Signal
- Previous Day / Week Levels

## Trading Signal

This is the **POI Sweep** strategy, ticked by default under **Strategies**. Signals run after the box closes through the end of the New York day. Each key line has its own checkbox in **Trading Signal · Key Lines**.

When a candle touches or crosses an enabled key line, its high or low sets a fixed reversal price. For a short, the reversal price is the contact candle’s high minus **15% of the finished box height**. For a long, it is the contact candle’s low plus that distance. A later candle must close below that price for a short or above it for a long within **6 minutes** of the contact candle’s open.

The triangle’s base uses the fixed reversal price and its tip marks the most extreme price through confirmation.

Each qualifying sweep gets a triangle and signal box, even when sweeps share candles. LONG and SHORT labels sit beyond the sweep and confirmation candle by **20% of the box height** by default. The label margin is adjustable under **Trading Signal**. Use an intraday chart with candles aligned to the box and short enough to resolve the return window.

The confirmation close is the entry. The stop distance defaults to **1.5× the gap from the sweep extreme to entry** and the target defaults to **2× the stop distance**. The borderless signal box extends exactly five minutes from entry, with a translucent blue reward zone, a translucent pink risk zone, and the ratio after tick rounding.

## Session Hours

Asian, London and New York hours are inputs in each session's settings group, in New York time. Defaults are Asian `20:00–02:00`, London `03:00–07:00` and New York `08:00–12:00`. An end time earlier than the start runs overnight.

## Untaken Prior Levels (POI)

Older Asian, London and New York session highs/lows, and prior daily highs/lows, stay on the chart as dotted lines until price trades through them. The label shows the session and the day it closed, for example `London H Wed 03`. Levels already drawn by the session and previous-day sections are not drawn twice.

Settings in **20 · Untaken Prior Levels (POI)**: which sources to include, a lookback in days (default 5), the maximum number of lines (default 20), and an option to also show taken levels up to the candle that took them (marked ✕).

Under **Trading Signal · Key Lines**, **Nearest Untaken POI Below / Above** add the closest live level to the sweep signals. Both are off by default, so existing signals are unchanged.

## Strategies

The **Strategies (tick any)** group sits at the top of the settings. Each box turns one strategy's signals on or off, and you can tick any combination. Only the ticked strategies draw signals.

| Strategy | Default | What it signals |
|---|---|---|
| POI Sweep · Triangles at Key Lines | On | The original sweep triangles and LONG/SHORT labels at any enabled key line (see Trading Signal above). Its settings are in the **Strategy · POI Sweep** groups. |
| Box Sweep & Reclaim · Reversal | Off | Setup A below. |
| Box Break & Retest · Continuation | Off | Setup B below. |
| Line Reversal · Signals Only | Off | Long/short reversal signals at key lines, with no stop or target (see below). |

### Box Sweep & Retest Strategies

Settings group **Strategy · Box Sweep & Retest**. It's built on a hypothesis drawn from the Nov–Dec 2026 screenshots: the 9:30–9:45 box sets the day's range, and what price does at a box edge after 9:45 shows which way to trade.

**A · Sweep & Reclaim (reversal).** Price trades beyond a box edge, often into an overnight level just outside it (Asian, London, PDH/PDL, PWH/PWL or an untaken POI), and then a candle closes back inside the box.
- Entry: the close back inside the box.
- Stop: beyond the sweep extreme, plus 5% of the box height.
- Target: the opposite box edge or 1.5R, whichever is further. Other choices are the opposite edge only, or the box middle.
- The label names the level that was swept.
- The excursion must close back inside within 60 minutes.

**B · Break & Retest (continuation).** A candle closes outside the box, price moves away, then pulls back into a zone within 15% of the box height from the edge. A candle closing away from the box, on the right side of the session VWAP, confirms the retest.
- Entry: that confirming candle's close.
- Stop: just back inside the box edge.
- Target: the next overnight level at least 1.5R away, or 1.5R if there's no such level.

**Rules for both setups:**
- Each setup trades at most once per side per day.
- Entries are allowed from 9:45 to 12:00 New York time.
- Open trades are closed at 16:00 New York time.

Each trade draws a blue reward zone and a pink risk zone. The label shows the result once the trade resolves. The stop is checked before the target on the same candle, so results are conservative.

The table in the bottom-right corner lists wins, losses, flat trades, net R and average R for each ticked box strategy across the loaded chart history. Use it to test the hypothesis before trading it.

### Line Reversal (signals only)

This strategy describes how the turns in the November 2026 screenshots formed. It prints **REV LONG** or **REV SHORT** labels naming the swept line, and it has no stop or target.

1. **Stretch.** A run of same-direction candles carries price far from the 21 EMA. The default is at least 2× ATR(14) away at the extreme.
2. **Sweep.** The run's extreme, within the last 10 candles, reaches a key line or trades through it. A wick that stops within 0.25 ATR of the line also counts. The lines checked are:
   - box high and low (after 9:45)
   - Asian high and low
   - London high and low
   - previous NY session high and low
   - PDH/PDL back to -2
   - PWH and PWL
3. **Shift candle.** A large opposite candle confirms the turn. Its body must be at least 1.5× the 20-candle average body. It must close back across the swept line and across the 9 EMA, and by default it must engulf the previous candle's body. The signal prints on this candle's close.
4. **Optional, later and safer:** tick "Also Wait for 9/21 EMA Cross" to delay the signal until the 9 EMA crosses the 21 EMA. That cross must come within the lookback, and the signal is cancelled if price exceeds the sweep extreme first.

Signals run from 9:30 to 16:00 New York time. There must be at least 15 candles between two signals on the same side.

Examples from the screenshots:
- **Tops:** Nov 2 at Asian H, Nov 10 at Asian/London H, Nov 20 at London H/PDH, Nov 24 at PDH.
- **Bottoms:** Nov 18 at the box low (twice), Nov 30 at Asian L under the box low, Nov 17 a V-bottom after a long stretch.

## Notes

- Session and box times use New York time.
- Previous daily and weekly levels use the symbol's daily and weekly candles.
- POC calculations approximate a fixed-range volume profile using lower-timeframe candle data.