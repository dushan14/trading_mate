// Draws the indicator's lines, labels, bands, shaded areas, colour key and
// title straight onto the chart canvas, so they appear in exported PNGs.

import type { IChartApi, ISeriesApi, ISeriesPrimitive, IPrimitivePaneView, IPrimitivePaneRenderer, SeriesAttachedParameter, Time, Logical } from "lightweight-charts";
import type { Area, Band, Line, LineStyle } from "../lib/types";

export interface OverlayData {
  lines: Line[];
  bands: Band[];
  areas: Area[];
  /** Display bar open times (ms) and each bar's length (ms), in chart order. */
  times: number[];
  lengths: number[];
  title: string;
  subtitle: string;
  divider?: { t: number; left: string; right: string };
  legend: { name: string; color: string; style: LineStyle; width: number }[];
  showLegend: boolean;
  /** Title box collapsed to the title line only. */
  collapsed?: boolean;
  /** Room left of the title for the on-screen collapse button (0 in PNGs). */
  indent?: number;
}

const FONT = "12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
const FONT_BOLD = "600 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

function dash(ctx: CanvasRenderingContext2D, style: LineStyle, width: number) {
  const w = Math.max(1, width);
  if (style === "dashed") ctx.setLineDash([6 * w, 4 * w]);
  else if (style === "dotted") ctx.setLineDash([1.5 * w, 3 * w]);
  else ctx.setLineDash([]);
}

export function fmtPrice(p: number) {
  return p.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export class Overlay implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private request: (() => void) | null = null;
  data: OverlayData | null = null;
  /** Where the title / colour-key box was last drawn (pane pixels), for painters that sit next to it. */
  titleBox: { x: number; y: number; w: number; h: number } | null = null;
  /** Extra painters run last on the front layer (e.g. order previews). */
  private readonly extras: ((ctx: CanvasRenderingContext2D, W: number, H: number) => void)[] = [];
  private readonly back: IPrimitivePaneView;
  private readonly front: IPrimitivePaneView;

  constructor() {
    this.back = { zOrder: () => "bottom", renderer: () => this.renderer(true) };
    this.front = { zOrder: () => "top", renderer: () => this.renderer(false) };
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.request = p.requestUpdate;
  }
  detached() {
    this.chart = this.series = this.request = null;
  }
  set(data: OverlayData) {
    this.data = data;
    this.request?.();
  }
  /** Adds a painter that runs after everything else, on screen and in PNGs. */
  addPainter(fn: (ctx: CanvasRenderingContext2D, W: number, H: number) => void) {
    this.extras.push(fn);
  }
  /** Asks the chart to repaint (after a painter's data changed). */
  update() {
    this.request?.();
  }
  paneViews() {
    return [this.back, this.front];
  }

  /** x pixel for any time, including times between or beyond bars. */
  x(t: number): number | null {
    const d = this.data!;
    const ts = this.chart!.timeScale();
    const n = d.times.length;
    if (!n) return null;
    let logical: number;
    if (t <= d.times[0]) logical = (t - d.times[0]) / d.lengths[0];
    else if (t >= d.times[n - 1]) logical = n - 1 + (t - d.times[n - 1]) / d.lengths[n - 1];
    else {
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (d.times[mid] <= t) lo = mid;
        else hi = mid;
      }
      logical = lo + Math.min(1, (t - d.times[lo]) / d.lengths[lo]);
    }
    // Bars are centred on their logical index; shift half a bar so a time
    // lands on the left edge of the bar that starts at it.
    // logicalToCoordinate only accepts whole bar indices, so interpolate.
    const at = logical - 0.5;
    const i0 = Math.floor(at);
    const c0 = ts.logicalToCoordinate(i0 as Logical);
    const c1 = ts.logicalToCoordinate((i0 + 1) as Logical);
    if (c0 === null || c1 === null) return null;
    return c0 + (c1 - c0) * (at - i0);
  }

  y(p: number): number | null {
    return this.series?.priceToCoordinate(p) ?? null;
  }

  /** Price at a pane y pixel. */
  priceAt(y: number): number | null {
    return this.series?.coordinateToPrice(y) ?? null;
  }

  /** Time (ms) at a pane x pixel: the inverse of x(), also between and beyond bars. */
  timeAt(px: number): number | null {
    const d = this.data;
    if (!d || !this.chart || !d.times.length) return null;
    const ts = this.chart.timeScale();
    const c0 = ts.logicalToCoordinate(0 as Logical);
    const c1 = ts.logicalToCoordinate(1 as Logical);
    if (c0 === null || c1 === null || c1 === c0) return null;
    const logical = (px - c0) / (c1 - c0) + 0.5;
    const n = d.times.length;
    if (logical <= 0) return d.times[0] + logical * d.lengths[0];
    if (logical >= n - 1) return d.times[n - 1] + (logical - (n - 1)) * d.lengths[n - 1];
    const i = Math.floor(logical);
    return d.times[i] + (logical - i) * d.lengths[i];
  }

  private renderer(background: boolean): IPrimitivePaneRenderer | null {
    if (!this.data || !this.chart || !this.series) return null;
    return {
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          if (background) this.drawBack(ctx, mediaSize.width, mediaSize.height);
          else {
            this.drawFront(ctx, mediaSize.width, mediaSize.height);
            for (const fn of this.extras) fn(ctx, mediaSize.width, mediaSize.height);
          }
        }),
    };
  }

  private drawBack(ctx: CanvasRenderingContext2D, W: number, H: number) {
    const d = this.data!;
    const span = (from: number, to: number) => {
      const a = this.x(from);
      const b = this.x(to);
      if (a === null || b === null) return null;
      return [Math.max(0, a), Math.min(W, b)] as const;
    };
    for (const a of d.areas) {
      const s = span(a.from, a.to);
      const top = this.y(a.top);
      const bottom = this.y(a.bottom);
      if (!s || top === null || bottom === null || s[1] <= s[0]) continue;
      ctx.fillStyle = a.color;
      ctx.fillRect(s[0], top, s[1] - s[0], bottom - top);
      if (a.border) {
        ctx.strokeStyle = a.border;
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.strokeRect(s[0], top, s[1] - s[0], bottom - top);
      }
    }
    for (const b of d.bands) {
      const s = span(b.from, b.to);
      const top = this.y(b.top);
      const bottom = this.y(b.bottom);
      if (!s || top === null || bottom === null) continue;
      ctx.fillStyle = b.color;
      ctx.fillRect(s[0], top, s[1] - s[0], Math.max(1, bottom - top));
    }
    if (d.divider) {
      const x = this.x(d.divider.t);
      if (x !== null && x > 0 && x < W) {
        ctx.strokeStyle = "rgba(0,0,0,0.35)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = FONT;
        ctx.fillStyle = "rgba(0,0,0,0.55)";
        ctx.textBaseline = "bottom";
        ctx.textAlign = "right";
        ctx.fillText(d.divider.left, x - 6, H - 6);
        ctx.textAlign = "left";
        ctx.fillText(d.divider.right, x + 6, H - 6);
      }
    }
  }

  private drawFront(ctx: CanvasRenderingContext2D, W: number, H: number) {
    const d = this.data!;
    ctx.lineCap = "butt";

    // Lines
    const labels: { y: number; text: string; color: string }[] = [];
    const above: { text: string; color: string; price: number }[] = [];
    const below: { text: string; color: string; price: number }[] = [];
    // Solid lines first, then dashed, then dotted: a broken line that sits on
    // a solid one (e.g. Asia L 0.3 pts from PDH) still shows through its gaps.
    const rank = { solid: 0, dashed: 1, dotted: 2 } as const;
    const ordered = [...d.lines].sort((p, q) => rank[p.style] - rank[q.style]);
    for (const l of ordered) {
      const y = this.y(l.price);
      if (y === null) continue;
      const a = this.x(l.from);
      const b = this.x(l.to);
      if (a === null || b === null) continue;
      const x0 = Math.max(0, a);
      const x1 = Math.min(W, b);
      if (l.width > 0 && y >= 0 && y <= H && x1 > x0) {
        ctx.strokeStyle = l.color;
        ctx.lineWidth = l.width;
        dash(ctx, l.style, l.width);
        ctx.beginPath();
        ctx.moveTo(x0, Math.round(y) + 0.5);
        ctx.lineTo(x1, Math.round(y) + 0.5);
        ctx.stroke();
      }
      if (!l.label) continue;
      const text = l.name;
      if (y < 0) above.push({ text, color: l.color, price: l.price });
      else if (y > H) below.push({ text, color: l.color, price: l.price });
      else labels.push({ y, text, color: l.color });
    }
    ctx.setLineDash([]);

    // On-screen labels: right-aligned column, nudged apart so none overlap.
    ctx.font = FONT_BOLD;
    const top = 30;
    const bottom = H - 26;
    labels.sort((p, q) => p.y - q.y);
    const gap = 15;
    for (const lb of labels) lb.y = Math.min(bottom, Math.max(top, lb.y));
    for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + gap);
    const overflow = labels.length ? labels[labels.length - 1].y - bottom : 0;
    if (overflow > 0) {
      labels[labels.length - 1].y -= overflow;
      for (let i = labels.length - 2; i >= 0; i--) labels[i].y = Math.min(labels[i].y, labels[i + 1].y - gap);
    }
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    const right = W - 8;
    for (const lb of labels) {
      const w = ctx.measureText(lb.text).width;
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.fillRect(right - w - 6, lb.y - 7, w + 10, 14);
      ctx.fillStyle = lb.color;
      ctx.fillText(lb.text, right, lb.y);
    }

    // Off-screen lines: one row along the top or bottom edge, nearest first.
    const edgeRow = (items: typeof above, y: number, arrow: string) => {
      if (!items.length) return;
      let x = right;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      const parts = items.map((it) => ({ ...it, w: ctx.measureText(it.text).width }));
      const total = parts.reduce((s, p) => s + p.w + 16, 0) + ctx.measureText(arrow).width + 8;
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.fillRect(right - total - 4, y - 8, total + 10, 16);
      for (const p of parts) {
        ctx.fillStyle = p.color;
        ctx.fillText(p.text, x, y);
        x -= p.w + 16;
      }
      ctx.fillStyle = "#666";
      ctx.fillText(arrow, x, y);
    };
    above.sort((p, q) => p.price - q.price);
    below.sort((p, q) => q.price - p.price);
    edgeRow(above, 12, "▲ above:");
    edgeRow(below, H - 10, "▼ below:");

    // Title + colour key, top-left
    let ty = 10;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.font = "600 15px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    const indent = d.indent ?? 0;
    const tw = Math.max(ctx.measureText(d.title).width, 0) + indent;
    ctx.font = FONT;
    const sw = d.collapsed ? 0 : ctx.measureText(d.subtitle).width;
    const showLegend = d.showLegend && !d.collapsed;
    const legendCols = showLegend ? Math.ceil(d.legend.length / 4) : 0;
    const colW = 118;
    const boxW = Math.max(tw, sw, legendCols * colW) + 20;
    const rows = showLegend ? Math.min(4, d.legend.length) : 0;
    const boxH = d.collapsed ? 30 : 44 + rows * 16 + (rows ? 6 : 0);
    this.titleBox = { x: 8, y: 8, w: boxW, h: boxH };
    ctx.fillStyle = "rgba(255,255,255,0.88)";
    ctx.fillRect(8, 8, boxW, boxH);
    ctx.strokeStyle = "rgba(0,0,0,0.12)";
    ctx.lineWidth = 1;
    ctx.strokeRect(8.5, 8.5, boxW, boxH);
    ctx.fillStyle = "#111";
    ctx.font = "600 15px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillText(d.title, 18 + indent, ty + 6);
    if (d.collapsed) return;
    ctx.font = FONT;
    ctx.fillStyle = "#555";
    ctx.fillText(d.subtitle, 18, ty + 26);
    if (showLegend) {
      d.legend.forEach((item, i) => {
        const col = Math.floor(i / 4);
        const row = i % 4;
        const lx = 18 + col * colW;
        const ly = ty + 50 + row * 16;
        ctx.strokeStyle = item.color;
        ctx.lineWidth = Math.max(1.5, item.width);
        dash(ctx, item.style, Math.max(1, item.width));
        ctx.beginPath();
        ctx.moveTo(lx, ly + 6);
        ctx.lineTo(lx + 24, ly + 6);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = item.color;
        ctx.fillText(item.name, lx + 30, ly);
      });
    }
  }
}
