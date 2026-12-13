// Example loadable indicator for Trading Mate.
//
// Draws:
//   - "NY Open": the open price of the 09:30 New York candle
//   - "OR H / OR L": the high and low of the opening range (09:30 to 09:30 + orMinutes)
//   - a shaded area over the opening range
//   - a simple moving average of the close
//
// Load it in the viewer: Settings → Indicators → "+ Load indicator script…",
// and pick this file (and ny_open.json for its settings, optional).
// For the reaction table: pnpm events --indicator indicators/examples/ny_open.js --config indicators/examples/ny_open.json
//
// The file must be plain JavaScript (no TypeScript, no imports from the app).

export const name = "NY Open + SMA";

const TZ = "America/New_York";
const nyParts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** New York date ("YYYY-MM-DD") and minutes after midnight for an epoch-ms time. */
function ny(t) {
  const p = Object.fromEntries(nyParts.formatToParts(t).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/**
 * @param {import("../types").DayContext} ctx  one trading day of 1-minute bars
 * @param {any} config                         contents of the settings JSON, or {}
 * @returns {Partial<import("../types").IndicatorOutput>}
 */
export default function nyOpen(ctx, config) {
  const smaLength = config.smaLength ?? 50;
  const orMinutes = config.orMinutes ?? 30;
  const color = config.color ?? "#0ea5e9";

  const open = 9 * 60 + 30;
  const today = ctx.bars.filter((b) => ny(b.t).date === ctx.date);
  const orBars = today.filter((b) => {
    const m = ny(b.t).minutes;
    return m >= open && m < open + orMinutes;
  });

  const lines = [];
  const areas = [];
  const stats = {};
  if (orBars.length) {
    const first = orBars[0];
    const orEnd = orBars[orBars.length - 1].t + 60_000;
    const hi = Math.max(...orBars.map((b) => b.h));
    const lo = Math.min(...orBars.map((b) => b.l));
    lines.push(
      { id: "ny_open", name: "NY Open", group: "NY Open", price: first.o, from: first.t, color, style: "dotted", width: 2 },
      { id: "or_h", name: "OR H", group: "Opening range", price: hi, from: orEnd, color, style: "solid", width: 1 },
      { id: "or_l", name: "OR L", group: "Opening range", price: lo, from: orEnd, color, style: "dashed", width: 1 },
    );
    areas.push({ id: "or", group: "Opening range", top: hi, bottom: lo, from: first.t, to: orEnd, color: "rgba(14,165,233,0.08)", border: color, caption: `OR ${orMinutes}m` });
    stats.ny_open = first.o;
    stats.or_height = +(hi - lo).toFixed(2);
  }

  // SMA over all bars given (they include warm-up from the previous day).
  const points = [];
  let sum = 0;
  ctx.bars.forEach((b, i) => {
    sum += b.c;
    if (i >= smaLength) sum -= ctx.bars[i - smaLength].c;
    if (i >= smaLength - 1) points.push({ t: b.t, v: sum / smaLength });
  });

  return {
    lines,
    areas,
    curves: [{ id: "sma", name: `SMA ${smaLength}`, group: "SMA", points, color: "#a855f7", style: "solid", width: 1 }],
    stats,
  };
}
