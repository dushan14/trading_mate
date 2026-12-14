# Hypothesis research: findings

Data: 513 weekdays, 2024-12-17 → 2026-12-14, Dukascopy USATECH 1-minute bid (CFD, not NQ).
Reproduce with `pnpm research`. It writes the full tables to `output/research/report.md` and the trade-by-trade CSVs next to it.

## How the tests work

- **Each idea becomes a mechanical rule run on every day**, with results in R. The stop is checked first, so a candle that hits both stop and target counts as -1R. Nothing resolves on the entry candle, and every trade is flat at 16:00 NY.
- **Three controls**, because a number on its own can't be judged:
  - *Opposite*: the same entry and risk, taken the other way. If both directions score about the same, the direction carries no information.
  - *Placebo lines*: 12 random prices a day, run through the same event engine as `events.csv`. A key line only matters if it beats random prices.
  - *Stability*: the sample split into three equal periods (P1 Dec 24 → Aug 25, P2 Aug 25 → Apr 26, P3 Apr 26 → Dec 26). A real edge should hold in all three.
- **t** = mean ÷ standard error. About 100 cells were tested, so a few will show |t| ≈ 2 by chance. Treat anything under t ≈ 2.5, or anything that fails a period, as unproven.
- **The distance unit is refH** = the median box height of the previous 10 days. It's causal: a trade taken before 9:45 never peeks at today's box.
- **events.csv has a built-in bias.** Random placebo prices also show a "reject" tendency: +0.037 box over 15 min, t = 6.3. That's because the event candle usually closes back on the side price came from. Reject rates from `events.csv` only mean something when compared with the placebo.

## Results by idea

| # | Idea | Verdict | Key numbers |
|---|---|---|---|
| 1 | First 2 min direction carries on to 9:45 | **Weak but real bias. As a scalp it doesn't pay.** | The move from the 9:32 close goes the same way: +0.06 refH by 9:45 (t 2.1), +0.15 by 10:30 (t 2.7), +0.24 by 16:00 (t 2.4), positive in all 3 periods. Only 2 min works: 1 min ≈ 0, and 3 and 5 min are weaker. The trade version (stop at the 2-min extreme, exit 9:45) averages +0.03R, which is noise. The "9:30–9:45 candle has the same colour" figure of 71% is mostly mechanical, because the box includes those 2 minutes. |
| 1b | Open above the overnight high, then the first 2 min go down | **Candidate (found by slicing the data, needs confirming)** | +0.33R at 1R, t 2.6, n = 48. By period: +0.15, +0.69, +0.17 (only 14–19 trades each). |
| 2 | Asia H/L sweep and reclaim (NY session) | **No edge** | Sweep and reclaim: +0.0R at any target, opposite direction the same. By period: +0.20, -0.22, -0.02. Asia sweeps during the London session: -0.04R. |
| 3 | Box H/L sweep and reclaim | **No edge** | n = 586, +0.00R at 2R, both sides ≈ 0. |
| 4 | Two lines at almost the same price act as a stronger POI | **Not supported** | Reject rates: single line 46%, two lines within 0.1 box 48%, three or more 45%, random placebo prices 46%. By distance to the nearest line, the rate is flat at 46–49%. Taken together, key lines barely beat random prices (47% vs 46%). |
| 5 | London H/L sweep and reclaim | **No edge (slightly negative)** | -0.09R at 1R (t -2.0), ≈0 at 2R. By period: +0.16, -0.13, -0.04. |
| 6 | PDH/PDL sweep and reclaim | **Best candidate, but it faded** | +0.27R at 2R, t 2.7, n = 221, opposite direction -0.13R. The PDH side (short) does most of the work: +0.37R, t 2.8. By period: +0.43, +0.38, then **-0.03 in P3**. |
| 7 | First close outside the box continues | **No edge** | The box broke on 512 of 513 days. At 16:00 price is beyond the same edge 54% of the time, back inside 26%, beyond the other edge 21%, and the other edge also breaks on 44% of days. Entering on the break with the stop at mid: -0.03R. Breaks after 10:00 do worse (-0.2R), and after 11:00 much worse. |
| 8 | Sweep entries 11:00–12:00 do better than earlier ones | **Unproven** | Pooled +0.20R at 2R, t 1.8, n = 181. Positive in all 3 periods (+0.09, +0.35, +0.16), but each is small. |

### Facts worth reusing for targets (H8)

These are the chances that the NY session (9:30–16:00) reaches a level still untaken at the open, by distance from the open.

| Distance from the open | Asia/London H/L | PDH/PDL | PWH/PWL |
|---|---|---|---|
| < 0.5 refH | 82–88% | 84% | 77–92% |
| 0.5–1 refH | 63–67% | ~60% | 67–76% |
| 1–2 refH | 41–59% | 41–46% | 36–43% |
| 2–4 refH | 20–37% | 12–13% | 9–20% |

### Line quality (from 9:45, compared with the placebo's 46% reject rate)

- **Above the placebo:** Asia L (52% reject), POC (50%, 56% on the first touch of the day) and PWL (49%).
- **Below the placebo:** Box H, Asia H, London H, PDH-2 (41–44%).
- **A close through a line reverses only 21–40% of the time**, for real lines and placebo alike. The *kind* of approach (touch or wick vs close) tells you more than *which* line it is.
- **First touches reject slightly more often than later ones** for most lines (POC 56/48, Box VWAP 53/45).

## What this means

- **The obvious reversal ideas at the session levels are coin flips here**, on this CFD data and under these rule definitions (Asia, London and box sweep-and-reclaim). Levels can still be useful as *targets* (H8). As *entries*, they don't add information on their own.
- **Only two things beat the noise and held in every period:**
  - the **2-minute opening drive** as a *directional bias* for the session, not as a 15-minute scalp;
  - possibly the **late-morning sweeps (11:00–12:00)**.
- **PDH sweep and reclaim was the strongest result**, but it stopped working in the last 8 months. Treat it as unconfirmed.

## Next steps

1. **Confirm or reject the candidates on new data only** (1b, 6, 8, and 1 as a bias). The parameters are now frozen as in `scripts/research.ts`. Rerun `pnpm research` after more Syncs and look only at days after 2026-12-14.
2. **Test the Pine strategies exactly as written:** POI Sweep (15% reversal, 6-minute confirmation, 1.5× stop, 2R target), Reclaim and Retest. Do it as a strategy module (`pine/strategy/`), so the results match the viewer's Backtests tab. The tests here are simplified versions.
3. **Combine the bias with an entry:** take only the sweep-and-reclaim trades that agree with the 2-minute opening direction. It's one extra filter, so it carries a small risk of overfitting.
4. **Cross-check on NQ futures** if a TradingView export is available. CFD bid prices and tick volume can move POC and VWAP a little.
