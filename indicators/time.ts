// Time-zone helpers. All bar times are epoch ms (UTC); session settings are
// wall-clock times in a named zone (New York, IST), so daylight saving is
// handled by the browser/Node time-zone database, not by hand.

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    formatters.set(tz, f);
  }
  return f;
}

export interface WallClock {
  date: string; // YYYY-MM-DD
  hour: number;
  minute: number;
  weekday: string; // Mon, Tue...
}

export function wallClock(ms: number, tz: string): WallClock {
  const parts: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(ms)) parts[p.type] = p.value;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: parts.weekday,
  };
}

function offsetMs(ms: number, tz: string): number {
  const parts: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(ms)) parts[p.type] = p.value;
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Epoch ms of a wall-clock time ("HH:MM") on a date in a time zone. */
export function zoned(date: string, hhmm: string, tz: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = guess - offsetMs(guess, tz);
  const second = offsetMs(t, tz);
  if (guess - second !== t) t = guess - second;
  return t;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Minutes after midnight for "HH:MM". */
export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Start/end of a session on a trading date. If the end is earlier than the
 * start (e.g. Asia 20:00–02:00) the session starts on the previous day.
 */
export function sessionRange(date: string, start: string, end: string, tz: string): [number, number] {
  const overnight = minutesOf(end) <= minutesOf(start);
  const startDate = overnight ? addDays(date, -1) : date;
  return [zoned(startDate, start, tz), zoned(date, end, tz)];
}

/** Monday's date for the week a trading date belongs to. */
export function weekKey(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sun
  const back = dow === 0 ? 6 : dow - 1;
  return addDays(date, -back);
}

export function fmtTime(ms: number, tz: string): string {
  const w = wallClock(ms, tz);
  return `${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`;
}
