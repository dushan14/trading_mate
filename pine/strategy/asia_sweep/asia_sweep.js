// Example strategy for Trading Mate: Asia high / low sweep.
// TradingView equivalent: asia_sweep.pine (same rules).
//
// Rules (New York time):
//   - Asia range: high and low of the candles from 20:00 the evening before to 02:00.
//   - Short: a candle trades above the Asia high and closes back below it.
//     Long:  a candle trades below the Asia low and closes back above it.
//   - Entry at that candle's close. Stop at that candle's high (short) or low (long),
//     the sweep extreme. Target = entry ± rr × stop distance (2R by default).
//   - Signals from 02:00 until 16:00; every signal is traded, one position at a time
//     (the backtester skips signals while a trade is open).
//   - Anything still open at 16:00 closes at the close of the 15:59 candle.
//
// Load it in the viewer: Settings → Strategy → "+ Load strategy script…", and pick
// this file together with asia_sweep.json (optional; defaults below).
//
// A strategy returns *signals*; the backtester fills them, checks stops and targets,
// and sizes each trade from the risk you enter in the backtest popup.
// Use only candles up to the signal candle when deciding on a signal (no look-ahead).

export const name = "Asia sweep (2R)";

const TZ = "America/New_York";
const nyParts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** New York date and minutes after midnight for an epoch-ms time. */
function ny(t) {
  const p = Object.fromEntries(nyParts.formatToParts(t).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
const mins = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/**
 * @param {import("../../../lib/types").DayContext} ctx
 * @param {any} config  contents of asia_sweep.json, or {}
 */
export default function asiaSweep(ctx, config) {
  const asiaStart = mins(config.asiaStart ?? "20:00");
  const asiaEnd = mins(config.asiaEnd ?? "02:00");
  const tradeFrom = mins(config.tradeFrom ?? "02:00");
  const tradeUntil = mins(config.tradeUntil ?? "16:00");
  const rr = config.rr ?? 2;
  const minStop = config.minStopPts ?? 1;

  // Asia: 20:00 on the previous NY date → 02:00 on the trading date.
  const tagged = ctx.bars.map((b) => ({ b, ...ny(b.t) }));
  const asia = tagged.filter(({ date, minutes }) => (date < ctx.date && minutes >= asiaStart) || (date === ctx.date && minutes < asiaEnd));
  if (!asia.length) return [];
  const asiaH = Math.max(...asia.map((x) => x.b.h));
  const asiaL = Math.min(...asia.map((x) => x.b.l));

  // When to flatten: 16:00 NY on the trading date (the 15:59 candle's close).
  const exitBar = tagged.find(({ date, minutes }) => date === ctx.date && minutes >= tradeUntil);
  const exitTime = exitBar ? exitBar.b.t : ctx.viewEnd;

  const signals = [];
  for (const { b, date, minutes } of tagged) {
    if (date !== ctx.date || minutes < tradeFrom) continue;
    // The entry is at the candle's close, so the candle must close before 16:00.
    if (minutes + 1 >= tradeUntil) break;
    if (b.h > asiaH && b.c < asiaH && b.h - b.c >= minStop) {
      signals.push({ side: "short", time: b.t, stop: b.h, target: b.c - rr * (b.h - b.c), exitTime, label: "Asia H sweep" });
    }
    if (b.l < asiaL && b.c > asiaL && b.c - b.l >= minStop) {
      signals.push({ side: "long", time: b.t, stop: b.l, target: b.c + rr * (b.c - b.l), exitTime, label: "Asia L sweep" });
    }
  }
  return signals;
}
