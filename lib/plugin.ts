// Loaded ("plugin") indicators: plain ES modules whose default export follows
// the indicator contract, (DayContext, config) => IndicatorOutput.
// Shared by the browser viewer and the Node scripts, so both check a plugin's
// output the same way before using it.

import type { Area, Band, Curve, DayContext, Indicator, IndicatorOutput, Line, LineStyle } from "../indicators/types";

export interface PluginModule {
  /** The indicator function. */
  fn: Indicator;
  /** Display name: the module's `name` export, or the file name. */
  name: string;
}

/** Reads a module's exports into a PluginModule, or throws a readable error. */
export function fromModule(mod: any, fileName: string): PluginModule {
  const fn = mod?.default;
  if (typeof fn !== "function") {
    throw new Error("The file must `export default function (ctx, config) { … }`.");
  }
  const name = typeof mod.name === "string" && mod.name.trim() ? mod.name.trim() : fileName.replace(/\.(m?js)$/i, "");
  return { fn, name };
}

const STYLES: LineStyle[] = ["solid", "dashed", "dotted"];

/**
 * Runs a plugin and checks its output. Missing arrays become empty, missing
 * optional fields get defaults (group = indicator name, the day's view window
 * for from/to, grey, solid, width 1, labelled, used for events). Anything
 * that can't be drawn throws with the path of the bad field.
 */
export function runPlugin(p: PluginModule, ctx: DayContext, config: any): IndicatorOutput {
  const raw: any = p.fn(ctx, config ?? {});
  if (!raw || typeof raw !== "object") throw new Error("The indicator must return an object with lines / bands / areas / curves.");
  return validateOutput(raw, ctx, p.name);
}

export function validateOutput(raw: any, ctx: DayContext, group: string): IndicatorOutput {
  const arr = (k: string): any[] => {
    const v = raw[k];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new Error(`\`${k}\` must be an array.`);
    return v;
  };
  const num = (v: any, where: string) => {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${where} must be a finite number (got ${JSON.stringify(v)}).`);
    return v;
  };
  const opt = <T>(v: any, def: T): T => (v === undefined || v === null ? def : v);
  const style = (v: any, where: string): LineStyle => {
    const s = opt(v, "solid");
    if (!STYLES.includes(s)) throw new Error(`${where} must be "solid", "dashed" or "dotted".`);
    return s;
  };
  const time = (v: any, def: number, where: string) => (v === undefined || v === null ? def : num(v, where));

  const lines: Line[] = arr("lines").map((l, i) => {
    const w = `lines[${i}]`;
    return {
      id: String(opt(l.id, `line_${i}`)),
      name: String(opt(l.name, opt(l.id, `Line ${i + 1}`))),
      group: String(opt(l.group, group)),
      price: num(l.price, `${w}.price`),
      from: time(l.from, ctx.viewStart, `${w}.from`),
      to: time(l.to, ctx.viewEnd, `${w}.to`),
      color: String(opt(l.color, "#888888")),
      style: style(l.style, `${w}.style`),
      width: num(opt(l.width, 1), `${w}.width`),
      label: l.label !== false,
      key: l.key !== false,
    };
  });
  const bands: Band[] = arr("bands").map((b, i) => {
    const w = `bands[${i}]`;
    return {
      id: String(opt(b.id, `band_${i}`)),
      group: String(opt(b.group, group)),
      top: num(b.top, `${w}.top`),
      bottom: num(b.bottom, `${w}.bottom`),
      from: time(b.from, ctx.viewStart, `${w}.from`),
      to: time(b.to, ctx.viewEnd, `${w}.to`),
      color: String(opt(b.color, "rgba(136,136,136,0.15)")),
    };
  });
  const areas: Area[] = arr("areas").map((a, i) => {
    const w = `areas[${i}]`;
    return {
      id: String(opt(a.id, `area_${i}`)),
      group: String(opt(a.group, group)),
      top: num(a.top, `${w}.top`),
      bottom: num(a.bottom, `${w}.bottom`),
      from: time(a.from, ctx.viewStart, `${w}.from`),
      to: time(a.to, ctx.viewEnd, `${w}.to`),
      color: String(opt(a.color, "rgba(136,136,136,0.12)")),
      border: a.border === undefined ? undefined : String(a.border),
      caption: a.caption === undefined ? undefined : String(a.caption),
    };
  });
  const curves: Curve[] = arr("curves").map((c, i) => {
    const w = `curves[${i}]`;
    if (!Array.isArray(c.points)) throw new Error(`${w}.points must be an array of { t, v }.`);
    const points = c.points.map((p: any, j: number) => ({ t: num(p?.t, `${w}.points[${j}].t`), v: num(p?.v, `${w}.points[${j}].v`) }));
    // The chart needs strictly increasing times.
    points.sort((a: { t: number }, b: { t: number }) => a.t - b.t);
    const dedup = points.filter((p: { t: number }, j: number) => j === 0 || p.t !== points[j - 1].t);
    return {
      id: String(opt(c.id, `curve_${i}`)),
      name: String(opt(c.name, opt(c.id, `Curve ${i + 1}`))),
      group: String(opt(c.group, group)),
      points: dedup,
      color: String(opt(c.color, "#888888")),
      style: style(c.style, `${w}.style`),
      width: num(opt(c.width, 1), `${w}.width`),
    };
  });
  const stats: Record<string, number | string> = {};
  if (raw.stats !== undefined) {
    if (typeof raw.stats !== "object" || raw.stats === null) throw new Error("`stats` must be an object.");
    for (const [k, v] of Object.entries(raw.stats)) if (typeof v === "number" || typeof v === "string") stats[k] = v;
  }
  return { lines, bands, areas, curves, stats };
}
