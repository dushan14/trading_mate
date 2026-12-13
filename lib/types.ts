// Shared types between the indicator, the viewer and the scripts.
// The viewer only draws what an indicator returns, so a new indicator
// just has to return an IndicatorOutput.

/** One candle. t = bar open time, epoch milliseconds (UTC). */
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/** One completed CFD day or week (used for PDH/PDL and PWH/PWL). */
export interface PeriodBar {
  key: string; // "2026-12-04" (day) or Monday's date for a week
  o: number;
  h: number;
  l: number;
  c: number;
}

export type LineStyle = "solid" | "dashed" | "dotted";

/** A horizontal level drawn from `from` to `to`, labelled at its right end. */
export interface Line {
  id: string; // stable id, e.g. "asia_h"
  name: string; // label text, e.g. "Asia H"
  group: string; // toggle group, e.g. "Asia"
  price: number;
  from: number; // epoch ms
  to: number; // epoch ms
  color: string;
  style: LineStyle;
  width: number;
  label: boolean;
  /** Used for reaction events (events.csv). Off for decoration such as % strips. */
  key: boolean;
}

/** A filled price band, e.g. the % strips around box levels. */
export interface Band {
  id: string;
  group: string;
  top: number;
  bottom: number;
  from: number;
  to: number;
  color: string;
}

/** A shaded time/price area, e.g. the opening box or the London range. */
export interface Area {
  id: string;
  group: string;
  top: number;
  bottom: number;
  from: number;
  to: number;
  color: string;
  border?: string;
  caption?: string;
}

/** A moving line such as an EMA or the dynamic VWAP. */
export interface Curve {
  id: string;
  name: string;
  group: string;
  points: { t: number; v: number }[];
  color: string;
  style: LineStyle;
  width: number;
}

export interface IndicatorOutput {
  lines: Line[];
  bands: Band[];
  areas: Area[];
  curves: Curve[];
  /** Numbers worth keeping per day (box height etc.), written to levels.csv. */
  stats: Record<string, number | string>;
}

export interface DayContext {
  /** Trading date in New York, "YYYY-MM-DD". */
  date: string;
  /** 1-minute bars for this CFD day plus some of the previous day (warm-up). */
  bars: Bar[];
  /** Completed CFD days before `date`, oldest first. */
  daily: PeriodBar[];
  /** Completed weeks before `date`'s week, oldest first. */
  weekly: PeriodBar[];
  /** Where the chart view ends (epoch ms). Lines are drawn up to here. */
  viewEnd: number;
  /** Where the chart view starts (epoch ms). */
  viewStart: number;
}

export type Indicator = (ctx: DayContext, config: any) => IndicatorOutput;
