// NY opening drive: the first 2 minutes give the direction, the trade starts
// on the 3rd minute. One trade per day.
//
// Rules (New York time):
//   - Drive = sign(close of the 9:31 candle − open of the 9:30 candle).
//     A flat drive means no trade.
//   - Entry at the close of the 9:31 candle (= the 9:32 open), in the drive's
//     direction. At most one trade per day.
//   - Stop (stopMode):
//       "range": beyond the opposite extreme of the first 2 minutes
//                (+ stopBuffer units),
//       "units": stopUnits × unit from the entry.
//     Never closer than minStopUnits × unit.
//   - Target = rr × stop distance (rr 0 = no target, exit on time only).
//   - Time exit: the trade closes at `exit` (default 09:45, the end of the first
//     15 minutes: the 9:44 candle's close), wherever price is. With
//     exitAfterMinutes > 0 it closes that many minutes after the entry instead
//     (15 → the 9:46 candle's close).
//   - Optional filters, all known at 9:32:
//       minDriveUnits    the 2-minute move must be at least this many units,
//       candlesAgree     both candles must close in the drive's direction,
//       openVsOvernight  "any" | "outside" | "inside" (9:30 open vs the
//                        Asia + London range) | "with" (opened above it and drive
//                        up, or below it and drive down) | "against".
//
// unit = unitFactor × the median daily range of the previous 10 days
// (0.27 ≈ the median 9:30–9:45 box height).
//
// Research and results: README.md in this folder (`pnpm drive` reruns them).

export const name = "NY opening drive (2-min)";

const TZ = "America/New_York";
const fmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const MIN = 60000;

function offsetMs(ms) {
  const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
/** Epoch ms of a New York wall-clock time on a date (daylight saving handled). */
function zoned(date, hhmm) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = guess - offsetMs(guess);
  const second = offsetMs(t);
  if (guess - second !== t) t = guess - second;
  return t;
}
function addDays(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function idxAt(bars, t) {
  let lo = 0,
    hi = bars.length;
  while (lo < hi) {
    const k = (lo + hi) >> 1;
    if (bars[k].t < t) lo = k + 1;
    else hi = k;
  }
  return lo;
}
function median(a) {
  const s = [...a].sort((x, y) => x - y);
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

export const defaults = {
  open: "09:30",
  driveMinutes: 2,
  stopMode: "range",
  stopBuffer: 0,
  stopUnits: 0.25,
  minStopUnits: 0.05,
  rr: 0,
  exit: "09:45",
  exitAfterMinutes: 0,
  minDriveUnits: 0,
  candlesAgree: false,
  openVsOvernight: "any",
  unitFactor: 0.27,
  reverse: false, // research only: trade against the drive
};

/**
 * @param {import("../../../lib/types").DayContext} ctx
 * @param {any} config  contents of opening_drive.json, or {}
 */
export default function openingDrive(ctx, config) {
  const c = { ...defaults, ...config };
  const bars = ctx.bars;
  const N = c.driveMinutes;
  const t0 = zoned(ctx.date, c.open);
  const i0 = idxAt(bars, t0);
  const iN = i0 + N - 1;
  if (bars[i0]?.t !== t0 || bars[iN]?.t !== t0 + (N - 1) * MIN) return [];
  const first = bars.slice(i0, iN + 1);
  const move = first[N - 1].c - first[0].o;
  const drive = Math.sign(move);
  if (!drive || ctx.daily.length < 5) return [];
  const unit = c.unitFactor * median(ctx.daily.slice(-10).map((d) => d.h - d.l));
  if (!(unit > 0)) return [];

  // Filters (decided on the drive itself, before any reversal).
  if (Math.abs(move) < c.minDriveUnits * unit) return [];
  if (c.candlesAgree && first.some((b) => Math.sign(b.c - b.o) !== drive)) return [];
  if (c.openVsOvernight !== "any") {
    const from = zoned(addDays(ctx.date, -1), "20:00");
    const asiaEnd = zoned(ctx.date, "02:00");
    const lonFrom = zoned(ctx.date, "03:00");
    const lonEnd = zoned(ctx.date, "07:00");
    let h = -Infinity,
      l = Infinity;
    for (const b of bars)
      if ((b.t >= from && b.t < asiaEnd) || (b.t >= lonFrom && b.t < lonEnd)) {
        h = Math.max(h, b.h);
        l = Math.min(l, b.l);
      }
    const o = first[0].o;
    const loc = o > h ? 1 : o < l ? -1 : 0; // above / below / inside the overnight range
    const keep = { outside: loc !== 0, inside: loc === 0, with: loc === drive, against: loc === -drive }[c.openVsOvernight];
    if (!keep) return [];
  }

  const dir = c.reverse ? -drive : drive;
  const signalBar = first[N - 1];
  const entry = signalBar.c;
  let risk;
  if (c.stopMode === "units") risk = c.stopUnits * unit;
  else {
    const far = dir > 0 ? Math.min(...first.map((b) => b.l)) : Math.max(...first.map((b) => b.h));
    risk = (entry - far) * dir + c.stopBuffer * unit;
  }
  risk = Math.max(risk, c.minStopUnits * unit);
  const rr = c.rr > 0 ? c.rr : 1000; // no target: one too far to reach
  const exitTime = c.exitAfterMinutes > 0 ? signalBar.t + MIN + c.exitAfterMinutes * MIN : zoned(ctx.date, c.exit);
  const exitLabel = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(exitTime);
  return [
    {
      side: dir > 0 ? "long" : "short",
      time: signalBar.t,
      stop: entry - dir * risk,
      target: entry + dir * rr * risk,
      exitTime, // entry is at the signal candle's close (signalBar.t + 1 min)
      label: `Opening drive ${drive > 0 ? "↑" : "↓"}${c.reverse ? " (reversed)" : ""} · out ${exitLabel}`,
    },
  ];
}
