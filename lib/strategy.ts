// Strategy backtests: a strategy is a plain-JS module, loaded like an
// indicator, whose default export returns trade *signals* for one day:
//
//   export default function (ctx, config) { return [{ side, time, stop, target, ... }] }
//
// This file turns those signals into trades, the way a Pine strategy with
// `process_orders_on_close = true` and `pyramiding = 0` does:
//   - a trade fills at the close of its signal candle (or at `entry`, if given),
//   - it never resolves on that candle,
//   - from the next candle on, the stop is checked first, so a candle that
//     reaches both stop and target counts as the stop (-1R),
//   - one position at a time: signals while a trade is open are skipped,
//   - a trade still open at its exit time closes at the close of the last
//     candle before it.
// Position size = risk in USD / (stop distance × USD per point), so every
// full stop is exactly -risk and a 2R target is +2 × risk.
//
// Shared by the browser viewer and Node scripts.

import type { Bar, DayContext } from "./types";
import type { PluginModule } from "./plugin";

export type Side = "long" | "short";

/** What a strategy returns for each trade idea. */
export interface Signal {
  side: Side;
  /** Open time (epoch ms) of the signal candle. The trade fills at its close. */
  time: number;
  /** Fill price. Defaults to the signal candle's close. */
  entry?: number;
  stop: number;
  target: number;
  /** Close the trade if still open at this time (epoch ms). Defaults to the end of the day's view. */
  exitTime?: number;
  /** Short note shown with the trade, e.g. "Asia H sweep". */
  label?: string;
}

export type ExitReason = "target" | "stop" | "time" | "data";

export interface SimTrade {
  date: string;
  side: Side;
  label: string;
  /** Close time of the signal candle (when the trade was entered). */
  entryTime: number;
  entry: number;
  stop: number;
  target: number;
  /** Close time of the candle the trade exited on. */
  exitTime: number;
  exit: number;
  reason: ExitReason;
  size: number;
  riskUsd: number;
  pnl: number;
  r: number;
  /** Margin the position needed, USD (entry × size × $/pt ÷ leverage). */
  margin: number;
}

export interface SimOptions {
  /** USD risked per trade (distance to the stop). */
  risk: number;
  /** USD per point of price per 1 contract. */
  pointValue: number;
  leverage: number;
}

const MIN = 60_000;

/** Checks and normalises what a strategy returned for a day. */
export function readSignals(raw: any): Signal[] {
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.signals) ? raw.signals : null;
  if (!list) throw new Error("A strategy must return an array of signals (or { signals: [...] }).");
  return list.map((s: any, i: number) => {
    const w = `signals[${i}]`;
    const num = (v: any, k: string, optional = false) => {
      if (optional && (v === undefined || v === null)) return undefined;
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${w}.${k} must be a finite number (got ${JSON.stringify(v)}).`);
      return v;
    };
    if (s?.side !== "long" && s?.side !== "short") throw new Error(`${w}.side must be "long" or "short".`);
    const sig: Signal = {
      side: s.side,
      time: num(s.time, "time")!,
      entry: num(s.entry, "entry", true),
      stop: num(s.stop, "stop")!,
      target: num(s.target, "target")!,
      exitTime: num(s.exitTime, "exitTime", true),
      label: s.label === undefined ? undefined : String(s.label),
    };
    return sig;
  });
}

/**
 * Turns one day's signals into trades on that day's 1-minute bars.
 * Signals with the stop on the wrong side of the entry are skipped (counted in `skipped`).
 */
export function simulateDay(date: string, signals: Signal[], bars: Bar[], viewEnd: number, opt: SimOptions): { trades: SimTrade[]; skipped: number } {
  const trades: SimTrade[] = [];
  let skipped = 0;
  const idx = new Map(bars.map((b, i) => [b.t, i]));
  /** Open time of the bar a trade may next enter on (one position at a time). */
  let freeFrom = -Infinity;
  for (const s of [...signals].sort((a, b) => a.time - b.time)) {
    const i = idx.get(s.time);
    if (i === undefined || s.time < freeFrom) {
      skipped++;
      continue;
    }
    const dir = s.side === "long" ? 1 : -1;
    const entry = s.entry ?? bars[i].c;
    const stopPts = (entry - s.stop) * dir;
    const targetPts = (s.target - entry) * dir;
    if (!(stopPts > 0) || !(targetPts > 0)) {
      skipped++;
      continue;
    }
    const size = opt.risk / (stopPts * opt.pointValue);
    const exitBy = s.exitTime ?? viewEnd;
    let exit = NaN;
    let exitT = bars[i].t;
    let reason: ExitReason = "data";
    for (let j = i + 1; j < bars.length; j++) {
      const b = bars[j];
      if (b.t + MIN > exitBy) {
        reason = "time";
        break;
      }
      exitT = b.t;
      // Stop first. A gap through the stop fills at the (worse) open.
      if (dir > 0 ? b.l <= s.stop : b.h >= s.stop) {
        exit = dir > 0 ? Math.min(s.stop, b.o) : Math.max(s.stop, b.o);
        reason = "stop";
        break;
      }
      if (dir > 0 ? b.h >= s.target : b.l <= s.target) {
        exit = s.target;
        reason = "target";
        break;
      }
    }
    if (reason === "time" || reason === "data") exit = bars[idx.get(exitT)!].c;
    const pnl = (exit - entry) * dir * size * opt.pointValue;
    trades.push({
      date,
      side: s.side,
      label: s.label ?? "",
      entryTime: s.time + MIN,
      entry,
      stop: s.stop,
      target: s.target,
      exitTime: exitT + MIN,
      exit,
      reason,
      size,
      riskUsd: opt.risk,
      pnl,
      r: pnl / opt.risk,
      margin: (entry * size * opt.pointValue) / opt.leverage,
    });
    // A stop or target hit on bar exitT: the next trade may enter on that bar's close at the earliest.
    freeFrom = exitT;
  }
  return { trades, skipped };
}

/** Runs a strategy module on one day. */
export function runStrategyDay(mod: PluginModule, ctx: DayContext, config: any, opt: SimOptions) {
  const signals = readSignals((mod.fn as any)(ctx, config ?? {}));
  return simulateDay(ctx.date, signals, ctx.bars, ctx.viewEnd, opt);
}

export interface DayPoint {
  date: string;
  /** P&L of the day's trades (deposits not included). */
  pnl: number;
  balance: number;
  /** Capital put in so far: the first deposit plus every top-up. */
  deposited: number;
  trades: number;
}

/** One trade with the account around it. */
export interface LedgerRow {
  trade: SimTrade;
  /** Top-up made just before this trade (0 if none). */
  deposit: number;
  /** Balance after the trade. */
  balance: number;
}

export interface Summary {
  /** Size of each deposit, USD (the capital entered). */
  capital: number;
  /** Capital put in: the first deposit plus every top-up. */
  deposited: number;
  topUps: number;
  final: number;
  /** Final balance minus everything deposited. */
  net: number;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalR: number;
  avgR: number;
  profitFactor: number;
  /** Largest peak-to-trough fall of the net result (balance − deposits) at day ends, USD. */
  maxDd: number;
  /** Trades whose margin was more than the balance at the time. */
  overMargin: number;
}

/**
 * Plays the trades through an account. It starts with one deposit of
 * `capital`. When the balance can't cover the next trade's risk, another
 * `capital` is deposited (on top of what is left); winnings stay in the
 * account and are traded on.
 */
export function summarise(days: { date: string; trades: SimTrade[] }[], capital: number, risk: number): { curve: DayPoint[]; ledger: LedgerRow[]; summary: Summary } {
  let bal = capital;
  let deposited = capital;
  let topUps = 0;
  let peak = 0;
  let maxDd = 0;
  let gross = 0;
  let lossSum = 0;
  let wins = 0;
  let losses = 0;
  let totalR = 0;
  let n = 0;
  let overMargin = 0;
  const curve: DayPoint[] = [];
  const ledger: LedgerRow[] = [];
  for (const d of days) {
    let dayPnl = 0;
    for (const t of d.trades) {
      let deposit = 0;
      // Capital is always > 0, so this ends.
      while (bal < risk && capital > 0) {
        bal += capital;
        deposit += capital;
        topUps++;
      }
      deposited += deposit;
      if (t.margin > bal) overMargin++;
      bal += t.pnl;
      dayPnl += t.pnl;
      totalR += t.r;
      n++;
      if (t.pnl > 0) {
        wins++;
        gross += t.pnl;
      } else if (t.pnl < 0) {
        losses++;
        lossSum -= t.pnl;
      }
      ledger.push({ trade: t, deposit, balance: bal });
    }
    const net = bal - deposited;
    peak = Math.max(peak, net);
    maxDd = Math.max(maxDd, peak - net);
    curve.push({ date: d.date, pnl: dayPnl, balance: bal, deposited, trades: d.trades.length });
  }
  return {
    curve,
    ledger,
    summary: {
      capital,
      deposited,
      topUps,
      final: bal,
      net: bal - deposited,
      trades: n,
      wins,
      losses,
      winRate: n ? (wins / n) * 100 : 0,
      totalR,
      avgR: n ? totalR / n : 0,
      profitFactor: lossSum > 0 ? gross / lossSum : gross > 0 ? Infinity : 0,
      maxDd,
      overMargin,
    },
  };
}
