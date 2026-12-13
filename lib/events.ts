// Finds every time price comes to a key line and measures what happened next.
// Same indicator output as the viewer, so the table and the pictures agree.

import type { Bar, IndicatorOutput, Line } from "../indicators/types";
import { fmtTime, wallClock, zoned } from "../indicators/time";

export interface ReactionEvent {
  date: string;
  weekday: string;
  time_ny: string;
  time_ist: string;
  minutes_after_box: number;
  line: string;
  line_price: number;
  /** Side price came from: "above" = came down to the line, "below" = came up to it. */
  from_side: "above" | "below";
  /** touch = reached within tolerance; wick = traded through, closed back; close = closed through. */
  kind: "touch" | "wick" | "close";
  /** Points beyond the line at the extreme of the event candle (0 for a touch). */
  pierce_pts: number;
  box_height: number;
  /** Close vs dynamic VWAP at the event candle. */
  vs_vwap: "above" | "below" | "";
  /** Other key lines within the confluence distance. */
  confluence: string;
  /** Result after N minutes, in points; positive = moved back to the side it came from. */
  [k: `move_${number}m`]: number;
  /** Best and worst move within the reaction window (points, same sign rule). */
  mfe_pts: number;
  mae_pts: number;
  /** reject = bounced back by the reaction distance first; break = went through by it first. */
  outcome: "reject" | "break" | "chop";
  outcome_minutes: number;
}

export function findEvents(date: string, bars: Bar[], out: IndicatorOutput, cfg: any, viewEnd: number): ReactionEvent[] {
  const E = cfg.events;
  const tz = cfg.timeZone;
  const box = Number(out.stats.box_height);
  if (!(box > 0)) return [];
  const tol = box * E.touchToleranceBox;
  const reset = box * E.resetDistanceBox;
  const react = box * E.reactionBox;
  const conf = box * E.confluenceBox;
  const start = zoned(date, E.fromNY, tz);
  const boxEnd = zoned(date, cfg.box.end, tz);

  const keyLines = out.lines.filter((l) => l.key);
  const vwap = new Map<number, number>();
  for (const c of out.curves) if (c.id === "dyn_vwap") for (const p of c.points) vwap.set(p.t, p.v);

  const window = bars.filter((b) => b.t >= start && b.t < viewEnd);
  const events: ReactionEvent[] = [];
  const w = wallClock(zoned(date, "12:00", tz), tz);

  for (const line of keyLines) {
    // A box-derived line only exists once the box has closed.
    const activeFrom = Math.max(line.from, line.group === "Box" || line.group === "VWAP" || line.group === "POC" ? boxEnd : start);
    let armed = true; // ready for a new event (price has moved away since the last one)
    let side: "above" | "below" | null = null;
    for (let i = 0; i < window.length; i++) {
      const b = window[i];
      if (b.t < activeFrom) continue;
      const p = line.price;
      if (side === null) {
        // Establish which side we start on from the first candle's open.
        side = b.o >= p ? "above" : "below";
      }
      const dist = side === "above" ? b.l - p : p - b.h; // >0 = still away from line
      if (!armed) {
        // Re-arm once price is clearly away again, on whichever side.
        const away = Math.min(Math.abs(b.l - p), Math.abs(b.h - p));
        const fully = b.l > p || b.h < p;
        if (fully && away >= reset) {
          armed = true;
          side = b.l > p ? "above" : "below";
        }
        continue;
      }
      if (dist > tol) continue;

      // Event on this candle.
      const dir = side === "above" ? 1 : -1; // +1: "back" means up
      const pierced = side === "above" ? b.l < p : b.h > p;
      const closedThrough = side === "above" ? b.c < p : b.c > p;
      const kind = closedThrough ? "close" : pierced ? "wick" : "touch";
      const pierce = pierced ? (side === "above" ? p - b.l : b.h - p) : 0;

      const ev: any = {
        date,
        weekday: w.weekday,
        time_ny: fmtTime(b.t, tz),
        time_ist: fmtTime(b.t, cfg.displayTimeZone),
        minutes_after_box: Math.round((b.t - boxEnd) / 60000),
        line: line.name,
        line_price: r2(p),
        from_side: side,
        kind,
        pierce_pts: r2(pierce),
        box_height: r2(box),
        vs_vwap: vwap.has(b.t) ? (b.c >= vwap.get(b.t)! ? "above" : "below") : "",
        confluence: keyLines
          .filter((o) => o !== line && Math.abs(o.price - p) <= conf)
          .map((o) => o.name)
          .join("|"),
      };
      for (const h of E.horizonsMin as number[]) {
        const j = i + h;
        ev[`move_${h}m`] = j < window.length ? r2((window[j].c - p) * dir) : "";
      }
      // Measure from the candle after the event; the event candle's own
      // range is the approach, not the reaction.
      let mfe = 0;
      let mae = -pierce;
      let outcome: "reject" | "break" | "chop" = "chop";
      let outcomeMin = 0;
      for (let k = i + 1; k < Math.min(window.length, i + 1 + E.reactionWindowMin); k++) {
        const fav = ((dir > 0 ? window[k].h : window[k].l) - p) * dir;
        const adv = ((dir > 0 ? window[k].l : window[k].h) - p) * dir;
        mfe = Math.max(mfe, fav);
        mae = Math.min(mae, adv);
        if (outcome === "chop") {
          // Conservative: if both happen in one candle, count the break.
          if (adv <= -react) {
            outcome = "break";
            outcomeMin = k - i;
          } else if (fav >= react) {
            outcome = "reject";
            outcomeMin = k - i;
          }
        }
      }
      ev.mfe_pts = r2(mfe);
      ev.mae_pts = r2(mae);
      ev.outcome = outcome;
      ev.outcome_minutes = outcomeMin;
      events.push(ev);
      armed = false;
    }
  }
  events.sort((a, b) => a.minutes_after_box - b.minutes_after_box || a.line.localeCompare(b.line));
  return events;
}

function r2(x: number) {
  return Math.round(x * 100) / 100;
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "";
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const esc = (v: unknown) => {
    const s = v === undefined || v === null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}

export type { Line };
