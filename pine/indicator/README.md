# Writing an indicator for Trading Mate

The viewer can load extra indicators from disk while it runs. In the
**Settings** panel, under Indicators, click **+ Load indicator script…** and
pick a `.js` file. If the indicator has a settings file, pick its `.json` at
the same time. A loaded indicator draws on the chart and in every PNG, the
same way Box Range Kit does. It stays loaded after a page reload.

Indicators translated from a Pine script go in their own folder here, next to
the `.pine` file (like `box_range_kit/`). The built-in Box Range Kit is
TypeScript and compiled into the app; a loaded indicator must be plain JS.

## The contract

The file is a plain-JavaScript ES module. Its **default export** is a function
that takes one trading day and returns what to draw:

```js
export const name = "My indicator"; // optional; otherwise the file name is used

export default function (ctx, config) {
  return { lines: [], bands: [], areas: [], curves: [], stats: {} };
}
```

- No TypeScript and no imports from the app. Write the indicator in TS if you
  like, but compile it to a single `.js` file first.
- `config` is the parsed settings JSON, or `{}` if there isn't one.
- The function runs again every time the day changes. Keep it fast and free of
  side effects.

### What it receives: `ctx` (DayContext)

| Field | What it is |
|---|---|
| `date` | The trading date in New York, `"YYYY-MM-DD"`. |
| `bars` | 1-minute candles `{ t, o, h, l, c, v }` for the CFD day (18:00 NY the evening before → 17:00 NY), plus some warm-up bars from the day before. `t` is the bar's open time in epoch milliseconds (UTC). |
| `daily` | Completed days before `date`, oldest first: `{ key, o, h, l, c }`. |
| `weekly` | Completed weeks before this one, oldest first. |
| `viewStart`, `viewEnd` | The chart window, in epoch ms. |

All times are epoch milliseconds. To work in New York time, use
`Intl.DateTimeFormat` with `timeZone: "America/New_York"`, as
`../strategy/asia_sweep/asia_sweep.js` does.

### What it returns

Every array is optional. Fields marked *optional* have defaults.

**`lines`**: horizontal levels, labelled at the right end.

| Field | |
|---|---|
| `price` | **required**, number |
| `name` | label text (*optional*, defaults to `id`) |
| `id` | *optional* |
| `group` | the on/off group in the Lines list (*optional*, defaults to the indicator's name) |
| `from`, `to` | epoch ms (*optional*, default `ctx.viewStart` / `ctx.viewEnd`) |
| `color` | any CSS colour (*optional*, grey) |
| `style` | `"solid"`, `"dashed"` or `"dotted"` (*optional*) |
| `width` | *optional*, 1 |
| `label` | `false` hides the label (*optional*) |
| `key` | `false` keeps the line off the price list and out of `pnpm events` (*optional*) |

**`bands`**: filled price strips: `top`, `bottom` (required), plus optional
`from`, `to`, `color`, `group`, `id`.

**`areas`**: shaded boxes: `top`, `bottom` (required), plus optional `from`,
`to`, `color`, `border`, `caption`, `group`, `id`.

**`curves`**: moving lines such as averages: `points: [{ t, v }]` (required),
plus optional `name`, `color`, `style`, `width`, `group`, `id`. Points are
drawn only at candle times shown on the chart. In the merged 5-minute
overnight section, that means one point per 5 minutes.

**`stats`**: `{ key: number | string }`, written to `levels.csv` by
`pnpm events` with the indicator's name as a prefix.

If the output can't be drawn (say, a price that isn't a number), the
indicator's card shows the error, for example
`lines[0].price must be a finite number`. The rest of the chart still draws.

## Editing a loaded indicator

Save the file, then click its **reload** icon (↻). In Chrome and Edge the app
keeps a link to the file, so it re-reads the file straight away. Other
browsers ask you to pick the file again. Reload also re-reads the settings
JSON. The `{ }` icon loads or replaces the settings file.

## In the reaction table

```bash
pnpm events --indicator pine/indicator/my_indicator/my_indicator.js --config pine/indicator/my_indicator/my_indicator.json
```

Repeat `--indicator` to add several (`--config` applies to the `--indicator`
before it). Their key lines join `events.csv`, and their stats join
`levels.csv`. Distances such as the touch tolerance are still measured in Box
Range Kit box heights.
