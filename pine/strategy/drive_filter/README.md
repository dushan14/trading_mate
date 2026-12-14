# Opening-drive filter (2-min)

`drive_filter.js` + `drive_filter.json`. This strategy module turns the one research theme that held on the test data ([docs/RESEARCH.md](../../../docs/RESEARCH.md)) into a backtest. It has no `.pine` version yet.

**The idea:** the direction of the first 2 minutes (9:30 open → 9:31 close) leans the rest of the session that way. A reaction at a key line that turns price back toward that direction is traded. A reaction against it is not.

## Rules (New York time)

- **Drive:** sign(9:31 close − 9:30 open). If it's flat, there are no trades that day.
- **Key lines:** the same 19 lines the Box Range Kit draws, rebuilt inside the module. Box H/L, Box VWAP and POC are usable from 9:45. Asia H/L/M, London H/L, PDH/PDL with the 3 days before, and PWH/PWL are usable from 9:30. A check over all 519 days found every price equal to the indicator's.
- **A · Sweep & reclaim:**
  - Price trades through a line from the side it started on, then a candle closes back on that side within 30 minutes, after piercing at least 0.05 unit.
  - **Entry:** at that close, but only if it goes the drive's way.
  - **Stop:** 0.05 unit beyond the sweep extreme.
  - Only the first reclaim per line per day counts.
- **B · Failed break:**
  - A close through the line by at least 0.1 unit, a move of at least 0.2 unit away, then a retest within 60 minutes: price comes back within 0.05 unit of the line and closes on the broken side.
  - **Entry:** only if that retest points *against* the drive. Then the trade goes the drive's way at the retest close.
  - **Stop:** the same distance as the retest trade's stop (0.15 unit back across the line), placed on the other side.
- **Every trade:**
  - The stop is at least 0.1 unit away.
  - **Target:** 5R.
  - **Entries:** 9:31–15:00.
  - Anything still open closes at 16:00.
  - One position at a time: the backtester skips signals while a trade is open.
- **Unit:** `unitFactor` (0.27) × the median daily range of the previous 10 days. This stands in for the research unit (the median box height of the previous 10 days), which a strategy can't see.

## Results

Run with `pnpm backtest pine/strategy/drive_filter/drive_filter.js --config pine/strategy/drive_filter/drive_filter.json --split 2026-03-02`. 2026-03-02 is the research/test boundary. No costs are included.

| | Trades | Win | Avg R | t | Total R | Max drawdown |
|---|---|---|---|---|---|---|
| Research period (→ 2026-02-27) | 972 | 23% | +0.19 | 2.5 | +180 | 61R |
| **Test period (2026-03-02 →)** | 618 | 21% | **+0.08** | 0.9 | +51 | 38R |
| Sweep & reclaim only, all days | 965 | 21% | +0.08 | 1.1 | +76 | 48R |
| Failed break only, all days | 625 | 23% | +0.25 | 2.6 | +156 | 39R |

**Sensitivity** (research → test, avg R):

| Change | Research | Test |
|---|---|---|
| Failed break only | +0.19 | +0.17 |
| Sweep only | +0.14 | +0.06 |
| Target 3R | +0.08 | +0.07 |
| Target 2R | +0.04 | +0.03 |
| Unit 0.22 | +0.09 | +0.20 |
| Unit 0.33 | +0.13 | +0.08 |
| Entries until 12:00 only | +0.24 | +0.07 |

**Costs:** the median stop is 27 points (middle half: 19–40). A round-trip cost of 1 point takes the test period to +0.05R, and 2 points take it to +0.02R.

## What the numbers mean

- **Every variant is positive in both periods, but the test period isn't significant.** Most of the edge comes from the rare 5R winners (win rate about 22%), so the losing runs are long: up to 35 losses in a row.
- **Treat it as unproven.** The failed-break half is the most consistent part.
- **Freeze the settings and judge it only on days after 2026-12-14** as they arrive through Sync.
