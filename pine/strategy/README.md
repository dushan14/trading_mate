# Strategies

A strategy is a plain-JS ES module, loaded in the viewer under **Settings → Strategy → + Load strategy script…** (with an optional `.json` settings file, the same way as an indicator). Run it from **Run backtest…** or the toolbar's backtest button: pick the strategy, the From and To dates, the trading capital and the risk per trade.

## Contract

```js
export const name = "My strategy";           // optional; else the file name

export default function (ctx, config) {      // ctx: DayContext (lib/types.ts), config: the JSON or {}
  return [
    { side: "short", time: bar.t, stop: 21510, target: 21470, exitTime, label: "Asia H sweep" },
  ];
}
```

One call per trading day. Return an array of **signals** (or `{ signals: [...] }`):

| Field | Required | Meaning |
|---|---|---|
| `side` | yes | `"long"` or `"short"` |
| `time` | yes | open time (epoch ms) of the signal candle; must be one of `ctx.bars` |
| `stop`, `target` | yes | prices |
| `entry` | no | fill price; defaults to the signal candle's close |
| `exitTime` | no | close the trade if it's still open at this time; defaults to the end of the chart day (17:00 NY) |
| `label` | no | shown in the trade list and CSV |

Only use candles up to the signal candle when deciding on a signal: the backtester can't tell if a strategy looks ahead.

## How the backtester fills signals (`lib/strategy.ts`)

These rules match a Pine strategy with `process_orders_on_close = true` and `pyramiding = 0`:

- A trade fills at the signal candle's close and never resolves on that candle.
- From the next candle on, the **stop is checked first**, so a candle that touches both stop and target is a stop (-1R). A gap through the stop fills at the worse open price.
- **One position at a time:** signals that arrive while a trade is open are skipped. They're counted in the results.
- A trade still open at `exitTime` closes at the close of the last candle before it.
- **Size** = risk USD ÷ (stop distance × $/point), so a full stop loses exactly the risk. $/point and leverage come from **Settings → Trading**. A trade that needed more margin than the balance is still counted, with a warning.

- **Capital and top-ups:** the account starts with one deposit of the capital you enter. When the balance can't cover the next trade's risk, another deposit of the same amount is added, on top of whatever is left. Winnings stay in the account and keep being traded. The results show the total deposited and the number of top-ups. Net P&L is the final balance minus everything deposited, and the maximum drawdown is measured on that net figure.

Results are reported in USD and R:
- the final balance, the total deposited and the net P&L
- win rate, total and average R, profit factor and maximum drawdown
- a line chart of the balance and the deposits at the end of each day
- a trade list, with any top-ups, that can be downloaded as CSV

Click a trade or a point on the line to open that day.

Every run is saved in IndexedDB and listed in the bottom panel's **Backtests** tab, with the strategy, date range, when it was tested and the headline numbers. Right-click a run to show it on or hide it from the chart, open its details, save it to the **Backtests page** (left nav, `/backtests`), or delete it (✕ also deletes). A new run is shown on the chart automatically. The Backtests page keeps its own copies: deleting a run from the bottom panel leaves its saved copy, and the page has its own delete. **Show on chart** from the page switches to the chart, on the current day if it's in the run's range, otherwise on the run's first day with a trade. On the chart, each trade is a target zone (entry → target) and a stop zone (entry → stop). The side that was hit is coloured, target light green or stop light red, and the other side is light grey. A trade closed at the time limit is grey on both sides. The trades are also drawn in screenshots.

## Example

Each strategy has its own folder here, next to its `.pine` file. `asia_sweep/asia_sweep.js` (+ `.json`): a sweep of the Asia high or low with a 1:2 risk-to-reward. `asia_sweep/asia_sweep.pine` is the same strategy for TradingView's Strategy Tester. Its header lists the known differences from the viewer (TradingView's intrabar path guess and its data feed).

`opening_drive/` is the NY opening drive: the first 2 minutes give the direction, the trade enters at the 9:31 close, and there's at most one trade per day. Its README has the research (`pnpm drive`).

`drive_filter/` holds the opening-drive filter from the research (`docs/RESEARCH.md`): line sweeps and failed breaks taken only in the direction of the first 2 minutes. It rebuilds the Box Range Kit's key lines itself, because a strategy only receives candles. Its README has the rules and results.

## From the terminal

`pnpm backtest <strategy.js> [--config x.json] [--split YYYY-MM-DD] [from] [to]` runs a strategy with the same fill engine (`lib/strategy.ts`) and prints results in R: win rate, average R with t, profit factor, maximum drawdown and the longest losing run. `--split` reports the days before and from a date separately. Every trade is written to `output/backtest_trades.csv`.
