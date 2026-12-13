// Builds the DayContext an indicator receives, from the prepared data files.
// Used by both the browser viewer and the Node scripts.

import type { Bar, DayContext, PeriodBar } from "../indicators/types";
import { addDays, sessionRange, weekKey, zoned } from "../indicators/time";

export interface DayFile {
  date: string;
  /** [t, o, h, l, c, v] rows; includes warm-up bars from the previous day. */
  bars: number[][];
}

export interface IndexFile {
  symbol: string;
  days: (PeriodBar & { n: number })[];
  weeks: PeriodBar[];
}

export function toBars(rows: number[][]): Bar[] {
  return rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
}

/**
 * Chart and screenshot window, in New York time. A start later than the end
 * (default 20:00 → 17:00: Asian session start to the daily 1-hour market
 * break, 17:00–18:00 NY) begins on the previous evening.
 */
export function viewWindow(date: string, cfg: any): [number, number] {
  return sessionRange(date, cfg.view.startNY, cfg.view.endNY, cfg.timeZone);
}

/** Where the reaction table (pnpm events) stops: 02:00 IST after the date by default. */
export function eventsEnd(date: string, cfg: any): number {
  return zoned(addDays(date, 1), cfg.events.untilDisplayTZ, cfg.displayTimeZone);
}

/** `end` overrides the window end, e.g. eventsEnd() for the reaction table. */
export function buildContext(day: DayFile, index: IndexFile, cfg: any, end?: number): DayContext {
  const [viewStart, windowEnd] = viewWindow(day.date, cfg);
  const viewEnd = end ?? windowEnd;
  const wk = weekKey(day.date);
  return {
    date: day.date,
    bars: toBars(day.bars),
    daily: index.days.filter((d) => d.key < day.date).slice(-10),
    weekly: index.weeks.filter((w) => w.key < wk).slice(-4),
    viewStart,
    viewEnd,
  };
}
