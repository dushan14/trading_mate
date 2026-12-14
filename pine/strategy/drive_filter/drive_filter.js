// Opening-drive filter: line reactions in the direction of the first 2 minutes.
// From the train/test research in docs/RESEARCH.md ("the one theme that held").
//
// Rules (New York time):
//   1. Drive = direction of the first 2 minutes: sign(9:31 close − 9:30 open).
//      A flat drive means no trades that day.
//   2. Key lines, the same as the Box Range Kit draws:
//        Box H, Box L, Box VWAP, POC (9:30–9:45 box; usable from 9:45),
//        Asia H / L / M (20:00–02:00), London H / L (03:00–07:00),
//        PDH/PDL and the 3 days before, PWH/PWL (usable from 9:30).
//   3. Setup A · sweep & reclaim. A candle trades through the line from the side
//      price started on, and a candle closes back on that side within 30 min,
//      having pierced at least 0.05 unit. Entry at that close, toward the starting
//      side. Stop 0.05 unit beyond the sweep extreme. Only the first reclaim per
//      line per day counts; it is traded only if it goes the drive's way.
//      (Price that stays through for over 30 min has changed sides.)
//   4. Setup B · failed break. A candle closes through the line by ≥ 0.1 unit,
//      moves ≥ 0.2 unit away, then within 60 min comes back within 0.05 unit of
//      the line and closes on the broken side (a retest). If that retest is
//      *against* the drive, trade the drive's way at its close. Stop distance =
//      the retest trade's stop distance (to 0.15 unit back across the line),
//      placed on the other side. First retest per line per day.
//   5. Every stop is at least 0.1 unit away. Target = rr × stop distance (5R by default).
//      Entries 9:31 → 15:00; anything open closes at 16:00 (the 15:59 close).
//      The backtester takes one position at a time and skips signals while a
//      trade is open.
//
// unit = unitFactor × the median daily range of the previous 10 days. With the
// default 0.27 it tracks the research unit (median box height of the previous
// 10 days), which a strategy can't see.
//
// Load it in the viewer: Settings → Strategy → "+ Load strategy script…", with
// drive_filter.json (optional; defaults below). From the terminal:
//   pnpm backtest pine/strategy/drive_filter/drive_filter.js --config pine/strategy/drive_filter/drive_filter.json

export const name = "Opening-drive filter (2-min)";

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
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Volume-profile POC, same method as the Box Range Kit (calculatePOC in the Pine script). */
function poc(bars, lo, hi, rows, tick) {
  if (!bars.length || hi < lo) return NaN;
  const totalTicks = Math.max(1, Math.round((hi - lo) / tick));
  const downTicks = Math.max(1, Math.floor(totalTicks / rows));
  const upTicks = Math.max(1, Math.ceil(totalTicks / rows));
  const downRows = Math.ceil(totalTicks / downTicks);
  const upRows = Math.ceil(totalTicks / upTicks);
  const ticksPerRow = Math.abs(downRows - rows) <= Math.abs(upRows - rows) ? downTicks : upTicks;
  const rowHeight = tick * ticksPerRow;
  const bottom = Math.floor(lo / tick) * tick;
  const n = Math.min(500, Math.max(1, Math.floor((hi - bottom) / rowHeight) + 1));
  const hist = new Array(n).fill(0);
  for (const b of bars) {
    if (!(b.v > 0)) continue;
    const span = b.h - b.l;
    if (span > 0) {
      const first = Math.max(0, Math.floor((b.l - bottom) / rowHeight));
      const last = Math.min(n - 1, Math.floor((b.h - bottom) / rowHeight));
      for (let r = first; r <= last; r++) {
        const rb = bottom + r * rowHeight;
        const overlap = Math.max(0, Math.min(b.h, rb + rowHeight) - Math.max(b.l, rb));
        if (overlap > 0) hist[r] += (b.v * overlap) / span;
      }
    } else hist[Math.max(0, Math.min(n - 1, Math.floor((b.l - bottom) / rowHeight)))] += b.v;
  }
  let best = 0;
  for (let r = 1; r < n; r++) if (hist[r] > hist[best]) best = r;
  return hist[best] > 0 ? bottom + (best + 0.5) * rowHeight : NaN;
}

/**
 * The day's key lines, each with the minute (NY) from which it may be traded.
 * Exported so the lines can be checked against the Box Range Kit.
 */
export function keyLines(ctx, tagged, config = {}) {
  const range = (pick) => {
    const xs = tagged.filter(pick).map((x) => x.b);
    if (!xs.length) return null;
    let pv = 0,
      vol = 0;
    for (const b of xs) {
      const v = b.v > 0 ? b.v : 0;
      pv += ((b.h + b.l + b.c) / 3) * v;
      vol += v;
    }
    return { h: Math.max(...xs.map((b) => b.h)), l: Math.min(...xs.map((b) => b.l)), vwap: vol > 0 ? pv / vol : NaN, bars: xs };
  };
  const today = (a, z) => (x) => x.date === ctx.date && x.minutes >= a && x.minutes < z;
  const overnight = (a, z) => (x) => (x.date < ctx.date && x.minutes >= a) || (x.date === ctx.date && x.minutes < z);
  const open = mins("09:30"),
    boxEnd = mins("09:45");
  const out = [];
  const add = (name, price, from) => Number.isFinite(price) && out.push({ name, price, from });
  const box = range(today(open, boxEnd));
  if (box) {
    add("Box H", box.h, boxEnd);
    add("Box L", box.l, boxEnd);
    add("Box VWAP", box.vwap, boxEnd);
    add("POC", poc(box.bars, box.l, box.h, config.pocRows ?? 24, config.tick ?? 0.01), boxEnd);
  }
  const asia = range(overnight(mins("20:00"), mins("02:00")));
  if (asia) {
    add("Asia H", asia.h, open);
    add("Asia L", asia.l, open);
    add("Asia M", (asia.h + asia.l) / 2, open);
  }
  const london = range(today(mins("03:00"), mins("07:00")));
  if (london) {
    add("London H", london.h, open);
    add("London L", london.l, open);
  }
  for (let i = 0; i <= 3; i++) {
    const d = ctx.daily[ctx.daily.length - 1 - i];
    if (!d) break;
    add(`PDH${i ? `-${i}` : ""}`, d.h, open);
    add(`PDL${i ? `-${i}` : ""}`, d.l, open);
  }
  const w = ctx.weekly[ctx.weekly.length - 1];
  if (w) {
    add("PWH", w.h, open);
    add("PWL", w.l, open);
  }
  return out;
}

/**
 * @param {import("../../../lib/types").DayContext} ctx
 * @param {any} config  contents of drive_filter.json, or {}
 */
export default function driveFilter(ctx, config) {
  const c = {
    rr: 5,
    sweep: true,
    failedBreak: true,
    unitFactor: 0.27,
    minPierce: 0.05,
    stopBuffer: 0.05,
    minRisk: 0.1,
    reclaimWithinMin: 30,
    breakBy: 0.1,
    awayBy: 0.2,
    retestWithin: 0.05,
    retestStop: 0.15,
    retestWindowMin: 60,
    lastEntry: "15:00",
    exit: "16:00",
    ...config,
  };
  if (ctx.daily.length < 5) return [];
  const unit = c.unitFactor * median(ctx.daily.slice(-10).map((d) => d.h - d.l));
  if (!(unit > 0)) return [];

  const tagged = ctx.bars.map((b) => ({ b, ...ny(b.t) }));
  const at = (m) => tagged.findIndex((x) => x.date === ctx.date && x.minutes === m);
  const i930 = at(mins("09:30"));
  const i931 = at(mins("09:31"));
  if (i930 < 0 || i931 !== i930 + 1) return [];
  const drive = Math.sign(tagged[i931].b.c - tagged[i930].b.o);
  if (!drive) return [];

  const lastEntry = mins(c.lastEntry);
  const exitIdx = tagged.findIndex((x) => x.date === ctx.date && x.minutes >= mins(c.exit));
  const exitTime = exitIdx >= 0 ? tagged[exitIdx].b.t : ctx.viewEnd;
  const driveTxt = drive > 0 ? "drive ↑" : "drive ↓";
  const signals = [];
  const signal = (k, dir, risk, label) => {
    risk = Math.max(risk, c.minRisk * unit);
    const entry = tagged[k].b.c;
    signals.push({ side: dir > 0 ? "long" : "short", time: tagged[k].b.t, stop: entry - dir * risk, target: entry + dir * c.rr * risk, exitTime, label: `${label} · ${driveTxt}` });
  };
  const inWindow = (x) => x.date === ctx.date && x.minutes < lastEntry;

  for (const L of keyLines(ctx, tagged, c)) {
    const i0 = tagged.findIndex((x) => x.date === ctx.date && x.minutes >= L.from);
    if (i0 < 0) continue;

    // A · Sweep & reclaim.
    if (c.sweep) {
      let side = tagged[i0].b.o >= L.price ? 1 : -1;
      let sweeping = false,
        t0 = 0,
        ext = 0;
      for (let k = i0; k < tagged.length && inWindow(tagged[k]); k++) {
        const b = tagged[k].b;
        if (!sweeping && (side > 0 ? b.l < L.price : b.h > L.price)) {
          sweeping = true;
          t0 = b.t;
          ext = side > 0 ? b.l : b.h;
        }
        if (!sweeping) continue;
        ext = side > 0 ? Math.min(ext, b.l) : Math.max(ext, b.h);
        if ((b.c - L.price) * side > 0) {
          if ((L.price - ext) * side >= c.minPierce * unit) {
            // First reclaim of this line. Traded only once the drive is known and agrees.
            if (k >= i931 && side === drive) signal(k, side, (b.c - (ext - side * c.stopBuffer * unit)) * side, `${L.name} sweep & reclaim`);
            break;
          }
          sweeping = false;
        } else if (b.t - t0 > c.reclaimWithinMin * 60000) {
          sweeping = false;
          side = -side; // held through: the other side is home now
        }
      }
    }

    // B · Failed break: a retest against the drive, traded the drive's way.
    if (c.failedBreak) {
      let side = tagged[i0].b.o >= L.price ? 1 : -1;
      let broke = 0,
        tb = 0,
        away = false;
      for (let k = i0; k < tagged.length && inWindow(tagged[k]); k++) {
        const b = tagged[k].b;
        if (!broke) {
          if ((L.price - b.c) * side >= c.breakBy * unit) {
            broke = -side;
            tb = b.t;
            away = false;
          }
          continue;
        }
        if (b.t - tb > c.retestWindowMin * 60000 || (b.c - L.price) * broke < 0) {
          if ((b.c - L.price) * broke < 0) broke = 0;
          else {
            side = broke;
            broke = 0;
          }
          continue;
        }
        if ((broke > 0 ? b.h - L.price : L.price - b.l) >= c.awayBy * unit) away = true;
        const near = broke > 0 ? b.l - L.price : L.price - b.h;
        if (away && near <= c.retestWithin * unit && (b.c - L.price) * broke > 0) {
          // The retest trade would go `broke`; it is taken only against it, with the drive.
          if (broke === -drive && k >= i931) {
            const retestStop = L.price - broke * c.retestStop * unit;
            signal(k, drive, (b.c - retestStop) * broke, `${L.name} failed break`);
          }
          break;
        }
      }
    }
  }
  return signals;
}
