# NY opening drive (2-min)

`opening_drive.js` + `opening_drive.json`. The first 2 minutes of the New York session give the direction, and the trade starts on the 3rd minute. **At most one trade per day.** There's no `.pine` version yet.

## Rules (New York time)

- **Drive:** sign(9:31 close − 9:30 open). If it's flat, there's no trade.
- **Entry:** at the 9:31 close (= the 9:32 open), in the drive's direction.
- **Stop:** beyond the opposite extreme of the first 2 minutes plus `stopBuffer` units (`stopMode: "range"`), or a fixed `stopUnits` (`"units"`).
- **Target:** `rr` × the stop distance. `rr: 0` means no target, and the trade exits on time.
- **Time exit:** the trade closes at `exit`, **09:45 by default** (the end of the session's first 15 minutes: the 9:44 candle's close), wherever price is. With `exitAfterMinutes: 15` it closes 15 minutes after the entry instead (the 9:46 candle's close). The stop still applies until then.
- **Filters (optional):** `candlesAgree` (both candles close the drive's way), `minDriveUnits`, and `openVsOvernight` (`any`, `outside`, `inside`, `with`, `against`: where the 9:30 open sits against the Asia + London range).
- **Unit:** 0.27 × the median daily range of the previous 10 days, which is roughly a typical 9:30–9:45 box.

**Shipped settings** (`opening_drive.json`): both candles agree, stop at the 2-minute extreme + 0.05 unit, no target, **close at 9:45**. Until 2026-12-15 the exit was 16:00; the results below cover both.

**Your plain rule:** set `candlesAgree: false` and pick your own stop, target and exit.

## Research (`pnpm drive` → `output/research/drive.md`, `drive_grid.csv`)

The research runs this module through the viewer's fill engine. Research period: 2024-12-10 → 2026-02-27 (313 sessions). Test period: 2026-03-02 → 2026-12-14 (204). No costs are included.

### 1. Is there a bias at all?

Price after the 9:31 close, in the drive's direction, in units:

| At | Research | Test |
|---|---|---|
| 9:45 | +0.07 (54% with drive) | +0.04 (52%) |
| 10:00 | +0.19 (58%, t 3.6) | +0.08 (51%) |
| 13:00 | +0.20 (55%) | +0.22 (52%) |
| 16:00 | +0.25 (57%) | +0.15 (54%) |

The drift is positive at every time in both periods, but small. The test period isn't significant on its own (t ≤ 1.8).

### 2. Tuning doesn't carry over

The grid covered 1,296 settings: 6 stops × 6 targets (1R–5R or none) × 6 exits (9:45–16:00) × 6 filters.

- **76% of settings are positive on research, but only 50% on test.**
- **A setting's research result and its test result are almost unrelated** (correlation 0.12).
- **Luck check:** with a random direction each day, the best setting on research would look just as good 40% of the time.
- **The rule fixed in advance** (highest research average including grid neighbours) picked: 0.25-unit stop, no target, exit 16:00, open outside the overnight range. It made +0.78R a trade on research and **+0.01R on test**.

So no tuned setting can be trusted.

### 3. What held in both periods

These are averages over all settings that share the choice:

| Choice | Research | Test |
|---|---|---|
| **No target, exit on time** | +0.26R | +0.11R (72% of settings positive) |
| **Both candles agree** | +0.19R | +0.07R (73% positive) |
| Fixed targets of 1R–5R | +0.03 to +0.22R | -0.04 to 0R |
| Strong drive (≥ median) | +0.21R | -0.05R |
| Open outside the overnight range | +0.30R | 0.00R |

**All 18 combinations of "both candles agree" + no target** (6 stops × exits at 10:00, 13:00 and 16:00) are positive in both periods. Test results range from +0.09R to +0.78R, with t mostly around 1.

### Shipped settings (exit 9:45), through the backtester

| | Trades | Win | Avg R | t | Total R | Max drawdown |
|---|---|---|---|---|---|---|
| Research | 132 | 52% | +0.13 | 1.3 | +16 | 8.5R |
| Test | 116 | 45% | +0.01 | 0.05 | +0.6 | 10.2R |

- **15 minutes after entry** (`exitAfterMinutes: 15`, out at 9:47): +0.19R on research, +0.03R on test.
- **Without the both-candles filter** (exit 9:45, 512 trades): +0.12R on research, +0.03R on test.
- **On test, holding only to 9:45 is about break-even.** The drive's bias shows up later in the day (section 1), which is why the earlier 16:00 exit did better.

### Earlier settings (exit 16:00), through the backtester

Run with `pnpm backtest pine/strategy/opening_drive/opening_drive.js --config pine/strategy/opening_drive/opening_drive.json --split 2026-03-02`.

| | Trades | Win | Avg R | t | Total R | Max drawdown | Longest losing run |
|---|---|---|---|---|---|---|---|
| Research | 132 | 30% | +0.37 | 1.5 | +49 | 12.6R | 11 |
| Test | 116 | 25% | +0.27 | 1.1 | +31 | 13.0R | 13 |

- **Trades are rare:** both candles agree on 248 of 517 days.
- **Costs barely matter here:** the median stop is 60 points, so a 2-point round-trip cost takes off about 0.03R.

## What the numbers mean

- **The 2-minute drive carries a small directional bias that lasts into the afternoon.**
- **Capturing it means holding with no fixed target.** Taking profit at 1–5R loses it on test.
- **Requiring both candles to agree is the one filter that helped in both periods.**
- **None of it is significant yet** (t ≈ 1–1.5 per period), and the shipped settings were picked *after* looking at the test period.
- **Treat it as a candidate:** keep the settings frozen and judge it only on days after 2026-12-14.
