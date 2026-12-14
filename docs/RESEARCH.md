# Hypothesis research: findings

Data: Dukascopy USATECH 1-minute bid (CFD, not NQ), 493 full weekdays, 2024-12-17 → 2026-12-11.
Every result is in R. The stop is checked first, so a candle that hits both stop and target counts as -1R. Nothing resolves on the entry candle, and trades are flat at 16:00 NY.

| Command | What it does | Output |
|---|---|---|
| `pnpm discover` | Part 1: builds rules from combined conditions and checks them with a train/test split | `output/research/discover.md`, plus `discover_passes.csv` (every rule that passed train, with its test score) and `discover_trades.csv` (every trade with all its conditions, for your own slicing) |
| `pnpm research` | Part 2: fixed tests of the first five ideas, with random-line and opposite-direction controls | `output/research/report.md` |

The two scripts share `scripts/research-common.ts`.

## Part 1: building rules from combined conditions (train/test)

### Method

1. **Split the data by date.**
   - **TRAIN** = the first 60% of days (2024-12-17 → 2026-02-27, 295 days). All research happens here.
   - **TEST** = the last 40% (2026-03-02 → 2026-12-11, 198 days). It's scored once, only for rules that passed TRAIN.
   - Every cut point (overnight range size, box size and gap) is taken from TRAIN.
2. **12 entry setups**, each with a defined entry and stop:
   - Opening 2-minute drive (stop beyond the extreme of the first 2 minutes).
   - Box candle direction at 9:45 (stop at the box mid).
   - Box breakout (stop at the box mid).
   - Failed box break: closes outside, then closes back inside within 30 minutes.
   - At every key line:
     - sweep and reclaim within 30 minutes;
     - break and retest (close through, move away, come back and hold);
     - first-touch rejection.
   - VWAP pullback in a trend (30+ closes on one side, then a tag of VWAP that closes back).
   - Lunch-range (12:00–13:30) break.
   - Asia-range break during London (flat at 9:30).
   - Fading an open outside the overnight range.
   - Going with the day's direction at 15:00.
3. **Each setup is tested as defined and reversed**, with three exits: 1R, 2R, and 5R-or-16:00.
4. **16 conditions, all known at the entry candle:**
   - direction, time bucket, weekday;
   - open location against the overnight range, gap, overnight range size;
   - whether London took Asia H, Asia L, both or neither;
   - box size, box position against the overnight range;
   - with or against the 2-minute opening drive, with or against the previous day;
   - which side of VWAP and of EMA21 the entry is on;
   - where the entry sits in the day's range;
   - which line, and whether another line is close to it.

   Conditions that wouldn't be known yet are hidden. For example, box conditions only apply from 9:45, and overnight-range conditions only from 07:00. An earlier run leaked London's full range into London-session trades, and that leak was fixed.
5. **The search:** every setup × direction × exit × each single condition and each pair of conditions. That is 36,036 rules with at least 30 trades.
   - **Pass bar on TRAIN:** at least 30 trades on at least 25 days, average ≥ 0.15R, day-clustered t ≥ 3, and average ≥ 0.05R in both halves of TRAIN.
6. **Luck check:** the same search was run 20 times on TRAIN with each trade's direction flipped at random.

### Results

- **85 rules passed TRAIN. The random-direction searches passed 38 on average** (between 18 and 77), so roughly half of the passes are expected from luck alone.
- **On TEST, only 52% of the 85 passes stayed positive.** That's about what a coin flip gives, so as a group the filtered rules didn't carry over.
- **Of 36 distinct rules, 4 were confirmed on TEST** (positive with t ≥ 2), 14 were weakly positive and 17 failed. About 1 confirmation would be expected by chance.
- **Two of the confirmed rules share a theme.**

#### The one theme that held: trade line reactions in the direction of the opening 2-minute drive

| Rule (duplicate trades from lines at the same price removed) | TRAIN avg R | TEST avg R |
|---|---|---|
| Line sweep & reclaim **with** the 2-minute drive, 2R | +0.12 (t 2.4, n 881) | +0.07 (t 1.2, n 556) |
| Line sweep & reclaim **with** the 2-minute drive, 5R/16:00 | +0.22 (t 2.9) | +0.16 (t 1.7) |
| Line sweep & reclaim **against** the drive, 5R/16:00 | -0.16 | -0.03 |
| Failed line break that resumes the drive (break & retest reversed, against the drive), 5R/16:00 | +0.10 (t 1.2) | +0.24 (t 2.2) |
| Both of the above together, 5R/16:00 | +0.17 (t 3.0, n 1497) | +0.20 (t 2.7, n 954) |

**Why it makes sense:** the direction of the first 2 minutes is the only day bias that held up in every test (see Part 2, idea 1). A line reaction that turns price back toward that direction gets a tailwind until 16:00. A reaction against it gets no help.

**Limits:**
- **It needs every signal to count.** Taking only the **first trade per day** leaves TRAIN at +0.22R and TEST at +0.02R for both rules together (5R/16:00), which is not significant. Most of the edge comes from days with several signals, so it's a small edge spread over many trades, not a clean one-trade-a-day setup.
- **It depends on holding to the 5R/16:00 exit.** At a fixed 1R target it's close to zero.

#### Other confirmed or weak rules (small samples, treat as leads only)

| Rule | TRAIN | TEST |
|---|---|---|
| Line break & retest at Asia L, entry on the far side of EMA21 from the trade (a stretched retest), 2R | +0.84R (n 31) | +0.80R (n 20, t 2.4) |
| Failed break & retest at Asia H against the 2-minute drive (fade it), 1R | +0.43R (n 46) | +0.43R (n 28, t 2.5) |
| Line sweep & reclaim at the POC on days with a normal-sized overnight range, 2R | +0.60R (n 73) | +0.38R (n 43, t 1.7) |
| Line sweep & reclaim 11:00–12:00 after a flat open, 2R | +0.64R (n 66) | +0.43R (n 39, t 1.8) |
| Opening drive when the open is above the overnight range and the entry is at the day's extreme, 1R | +0.49R (n 43) | +0.31R (n 26, t 1.6) |
| Fade a lunch-range break on gap-up days when the 2-minute drive was down, 1R | +0.53R (n 31) | +0.28R (n 26, t 1.6) |

#### Facts from the unfiltered setups

- **Box breakout changed character.** In TRAIN it was slightly positive (+0.07 to +0.12R). In TEST it lost (-0.16 to -0.23R), and fading it gained +0.16 to +0.21R. The direction of the edge isn't stable, so don't rely on either side.
- **Fading a lunch-range break was mildly positive in both sets** (+0.09R at 1R, t 1.6 and 1.2).
- **VWAP trend pullback at 1R was positive in both sets** (+0.05 and +0.17R), but not significant.

## Part 2: the first five ideas (fixed tests, with controls)

| Idea | Verdict |
|---|---|
| First 2 minutes' direction continues | **A small, real bias across all 3 periods.** The move from the 9:32 close averages +0.06 box heights to 9:45 (t 2.1), +0.15 to 10:30 and +0.24 to 16:00. Only 2 minutes works: 1 minute shows nothing, and 3 or 5 minutes are weaker. As a scalp to 9:45 it's about 0R. |
| Asia H/L sweep and reversal | No edge. About 0R, and the opposite direction scores the same. |
| Box H/L sweep and reversal | No edge (n 586, 0.00R). |
| Two lines at nearly the same price | Not supported. Reject rates are 46–48% with or without nearby lines, the same as random prices (46%). |
| London sweep and reversal | No edge, slightly negative. |
| PDH/PDL sweep and reclaim | +0.27R at 2R (t 2.7), but -0.03R in the last third of the data. |

**A note on `events.csv`:** random prices also look like they "reject" (+0.04 box over 15 min), because of how events are measured. Compare its reject rates with the placebo, never with 50%.

**How often the NY session reaches a level still untaken at the 9:30 open**, by distance from the open in box heights:
- within 0.5: 82–92%;
- 0.5–1: about 60–75%;
- 1–2: about 40–60%;
- 2–4: 10–35%.

That's useful for choosing targets, not entries.

## What this means

- **On this data, almost every level-reaction rule is a coin flip on its own.** Slicing by conditions finds plenty of rules that look good on TRAIN but don't carry over.
- **The one consistent piece of information is the opening 2-minute drive.** It's best used as a direction filter on other setups, not as a setup itself.
- **Every edge found here is small** (+0.1 to +0.2R a trade at best) and needs many trades to show.

## The theme as a strategy

`pine/strategy/drive_filter/` runs the theme through the viewer's fill engine, one position at a time.

- **Results:** +0.19R a trade before 2026-03-02 and **+0.08R after it (t 0.9, not significant)**, before costs. A 1-point round-trip cost brings the test period to +0.05R.
- **The failed-break half is the most stable part:** +0.19R before and +0.17R after.

The full results and settings are in that folder's README.

## The opening drive as one trade a day

`pine/strategy/opening_drive/` enters at the 9:31 close in the direction of the first 2 minutes, at most once a day. Its README has the full research.

- **The bias is real but small:** +0.25 units by 16:00 on research and +0.15 on test.
- **Tuning stop, target, exit and filters didn't carry over** (research/test correlation 0.12).
- **Two things held in both periods:** holding with no target, and requiring both candles to agree. With those settings it made +0.37R a trade on research and +0.27R on test (t about 1.1–1.5). Those settings were picked after seeing the test period, so only days after 2026-12-14 count.

## Next steps

1. **Forward-test the strategy with its settings frozen** (`drive_filter.json`). Score only days after 2026-12-14 as they come in through Sync.
2. **Add trading costs** (spread or commission) to the backtester. At a median stop of 27 points they decide whether an edge of about 0.1R survives.
3. **Try the drive filter on the Pine script's own POI Sweep:** keep only the signals in the direction of the 2-minute drive. The indicator already defines the entry, so this is one condition added to an existing rule.
4. **Cross-check on NQ futures data** if a TradingView export is available.
