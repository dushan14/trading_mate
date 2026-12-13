// Order preview: TradingView-style long / short position boxes drawn on the
// chart. Nothing is ever sent anywhere; this only visualises a trade idea.
//
// Right-click the chart to place one, drag its target, stop, entry, edges or
// body to change it, and edit the numbers in the card that opens when it is
// selected. Boxes are painted by the overlay, so they also show in PNGs.

import type { IChartApi } from "lightweight-charts";
import { Overlay, fmtPrice } from "./overlay";
import type { Bar } from "../lib/types";

export type Side = "long" | "short";

export interface Order {
  id: string;
  side: Side;
  entry: number;
  tp: number;
  sl: number;
  /** Box start and end, ms. */
  from: number;
  to: number;
  /** Position size in contracts. */
  size: number;
  /** Capital this order is sized against, USD. */
  capital: number;
}

export interface TradingSettings {
  capital: number;
  leverage: number;
  contractSize: number;
  /** USD per 1 point of price for 1 contract. */
  pointValue: number;
}

const DEFAULTS: TradingSettings = { capital: 100, leverage: 500, contractSize: 1.5, pointValue: 1 };
const TICK = 0.1;
const MIN_MS = 60_000;

const TP_FILL = "rgba(66, 165, 245, 0.16)";
const TP_EDGE = "rgba(30, 136, 229, 0.55)";
const TP_PILL = "#1e88e5";
const SL_FILL = "rgba(239, 83, 80, 0.14)";
const SL_EDGE = "rgba(229, 57, 53, 0.5)";
const SL_PILL = "#e53935";
const FONT = "600 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

const round = (p: number, step = TICK) => Number((Math.round(p / step) * step).toFixed(Math.max(0, -Math.floor(Math.log10(step)))));
const money = (v: number) => `$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: number, d = 2) => (Number.isFinite(v) ? v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "–");

/** Every figure the box and the card show. */
export function figures(o: Order, s: TradingSettings) {
  const stopPts = Math.abs(o.entry - o.sl);
  const targetPts = Math.abs(o.tp - o.entry);
  const loss = stopPts * o.size * s.pointValue;
  const profit = targetPts * o.size * s.pointValue;
  const margin = (o.entry * o.size * s.pointValue) / s.leverage;
  const maxSize = (o.capital * s.leverage) / (o.entry * s.pointValue);
  return { stopPts, targetPts, loss, profit, rr: targetPts / stopPts, margin, maxSize, riskPct: (loss / o.capital) * 100 };
}

export type Status = "win" | "loss" | "open" | "unfilled";
export interface Outcome {
  status: Status;
  /** USD; for an open trade, marked at the last close inside the box. */
  pnl: number;
  r: number;
}

/**
 * What happened to an order on the day's 1-minute candles, inside its box.
 * It fills on the first candle that trades through the entry. It never
 * resolves on that candle; after it, the stop is checked first, so a candle
 * that reaches both counts as the stop (-1R). Still open at the box end (or
 * at the end of the data) → marked at the last close.
 */
export function outcome(o: Order, bars: Bar[], s: TradingSettings): Outcome {
  const f = figures(o, s);
  const dir = o.side === "long" ? 1 : -1;
  let filled = false;
  let last = NaN;
  for (const b of bars) {
    if (b.t + MIN_MS <= o.from) continue;
    if (b.t >= o.to) break;
    if (!filled) {
      if (b.l <= o.entry && b.h >= o.entry) {
        filled = true;
        last = b.c;
      }
      continue;
    }
    if (dir > 0 ? b.l <= o.sl : b.h >= o.sl) return { status: "loss", pnl: -f.loss, r: -1 };
    if (dir > 0 ? b.h >= o.tp : b.l <= o.tp) return { status: "win", pnl: f.profit, r: f.rr };
    last = b.c;
  }
  if (!filled) return { status: "unfilled", pnl: 0, r: 0 };
  const pnl = (last - o.entry) * dir * o.size * s.pointValue;
  return { status: "open", pnl, r: pnl / f.loss };
}

type Part = "tp" | "sl" | "entry" | "left" | "right" | "move";
type Hit = { order: Order; part: Part };
type Geo = { x0: number; x1: number; yE: number; yT: number; yS: number };

const CURSOR: Record<Part, string> = { tp: "ns-resize", sl: "ns-resize", entry: "ns-resize", left: "ew-resize", right: "ew-resize", move: "move" };

export class OrderTool {
  settings: TradingSettings = loadSettings();
  private orders: Order[] = [];
  private date = "";
  private bars: Bar[] = [];
  private dockOpen = localStorage.getItem("brk-dock") !== "0";
  private selected: Order | null = null;
  private hover: Order | null = null;
  private drag: { hit: Hit; start: Order; t0: number; p0: number } | null = null;
  private readonly menu: HTMLDivElement;
  private readonly card: HTMLDivElement;

  constructor(
    private readonly chart: IChartApi,
    private readonly chartEl: HTMLElement,
    private readonly overlay: Overlay,
    private readonly stage: HTMLElement,
    private readonly dock: HTMLElement,
    private readonly fmtT: (t: number) => string
  ) {
    overlay.addPainter((ctx, W, H) => this.paint(ctx, W, H));

    this.menu = document.createElement("div");
    this.menu.className = "ctx-menu";
    this.menu.hidden = true;
    stage.appendChild(this.menu);

    this.card = document.createElement("div");
    this.card.className = "order-card";
    this.card.hidden = true;
    stage.appendChild(this.card);

    // Capture phase: a press on a box must not also pan the chart.
    chartEl.addEventListener("mousedown", (e) => this.onDown(e), true);
    chartEl.addEventListener("mousemove", (e) => this.onHover(e));
    chartEl.addEventListener("mouseleave", () => this.setHover(null));
    chartEl.addEventListener("contextmenu", (e) => this.onContext(e));
    window.addEventListener("mousemove", (e) => this.onDrag(e));
    window.addEventListener("mouseup", () => this.endDrag());
    document.addEventListener("mousedown", (e) => {
      if (!this.menu.contains(e.target as Node)) this.menu.hidden = true;
    });
    document.addEventListener("keydown", (e) => this.onKey(e));
    this.initDock();
  }

  // ── State ─────────────────────────────────────────────────────────────
  /** Shows the orders saved for a trading day. */
  load(date: string, bars: Bar[]) {
    this.date = date;
    this.bars = bars;
    this.orders = loadOrders()[date] ?? [];
    this.select(null);
    this.menu.hidden = true;
    this.overlay.update();
    this.renderDock();
  }

  /**
   * Places a box just below a toolbar button (the Long / Short buttons),
   * ready to drag into place: its left edge under the button, its top a
   * little below the top of the chart.
   */
  placeBelow(side: Side, anchor: HTMLElement) {
    const W = this.chart.timeScale().width();
    const H = this.chartEl.clientHeight;
    const r = this.chartEl.getBoundingClientRect();
    const x = Math.min(Math.max(40, anchor.getBoundingClientRect().left - r.left), W * 0.78);
    // place() puts the target 12% of the height from the entry and the stop 6%.
    const top = 28;
    const entryY = top + H * (side === "long" ? 0.12 : 0.06);
    const t = this.overlay.timeAt(x);
    const p = this.overlay.priceAt(entryY);
    if (t === null || p === null) return;
    this.place(side, round(p), t, x);
  }

  saveSettings(s: Partial<TradingSettings>) {
    this.settings = { ...this.settings, ...s };
    try {
      localStorage.setItem("brk-trading", JSON.stringify(this.settings));
    } catch {}
    this.changed();
  }

  clearDay() {
    this.orders = [];
    this.select(null);
    this.changed();
  }

  private changed() {
    const all = loadOrders();
    if (this.orders.length) all[this.date] = this.orders;
    else delete all[this.date];
    try {
      localStorage.setItem("brk-orders", JSON.stringify(all));
    } catch {}
    this.overlay.update();
    this.renderCard();
    this.renderDock();
  }

  private select(o: Order | null) {
    this.selected = o;
    this.renderCard();
    this.overlay.update();
    this.dock.querySelectorAll<HTMLElement>("tr[data-id]").forEach((tr) => tr.classList.toggle("sel", tr.dataset.id === o?.id));
  }

  private place(side: Side, price: number, t: number, px: number) {
    const W = this.chart.timeScale().width();
    const H = this.chartEl.clientHeight;
    const y = this.overlay.y(price) ?? H / 2;
    const a = this.overlay.priceAt(y);
    const b = this.overlay.priceAt(y + H * 0.06);
    const stop = Math.max(TICK * 10, round(a !== null && b !== null ? Math.abs(a - b) : 20));
    const dir = side === "long" ? 1 : -1;
    const entry = round(price);
    const to = this.overlay.timeAt(Math.min(px + W * 0.18, W - 4)) ?? t + 90 * MIN_MS;
    const o: Order = {
      id: Math.random().toString(36).slice(2, 10),
      side,
      entry,
      sl: round(entry - dir * stop),
      tp: round(entry + dir * stop * 2),
      from: t,
      to: Math.max(t + 5 * MIN_MS, to),
      size: this.settings.contractSize,
      capital: this.settings.capital,
    };
    this.orders.push(o);
    this.selected = o;
    this.changed();
  }

  private remove(o: Order) {
    this.orders = this.orders.filter((x) => x !== o);
    if (this.selected === o) this.selected = null;
    this.changed();
  }

  // ── Geometry & hit testing ────────────────────────────────────────────
  private geo(o: Order): Geo | null {
    const x0 = this.overlay.x(o.from);
    const x1 = this.overlay.x(o.to);
    const yE = this.overlay.y(o.entry);
    const yT = this.overlay.y(o.tp);
    const yS = this.overlay.y(o.sl);
    if (x0 === null || x1 === null || yE === null || yT === null || yS === null) return null;
    return { x0, x1, yE, yT, yS };
  }

  private local(e: MouseEvent) {
    const r = this.chartEl.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private hitTest(x: number, y: number): Hit | null {
    if (x > this.chart.timeScale().width()) return null;
    const near = (a: number, b: number) => Math.abs(a - b) <= 5;
    // Selected box first, then the most recently placed.
    const list = [...this.orders].reverse().sort((a, b) => Number(b === this.selected) - Number(a === this.selected));
    for (const order of list) {
      const g = this.geo(order);
      if (!g) continue;
      const top = Math.min(g.yT, g.yS);
      const bottom = Math.max(g.yT, g.yS);
      const inX = x >= g.x0 - 5 && x <= g.x1 + 5;
      const inY = y >= top - 5 && y <= bottom + 5;
      if (!inX || !inY) continue;
      if (near(y, g.yT)) return { order, part: "tp" };
      if (near(y, g.yS)) return { order, part: "sl" };
      if (near(y, g.yE)) return { order, part: "entry" };
      if (near(x, g.x1)) return { order, part: "right" };
      if (near(x, g.x0)) return { order, part: "left" };
      return { order, part: "move" };
    }
    return null;
  }

  // ── Mouse ─────────────────────────────────────────────────────────────
  private setHover(o: Order | null, cursor = "") {
    this.chartEl.style.cursor = cursor;
    if (o !== this.hover) {
      this.hover = o;
      this.overlay.update();
    }
  }

  private onHover(e: MouseEvent) {
    if (this.drag) return;
    const { x, y } = this.local(e);
    const hit = this.hitTest(x, y);
    this.setHover(hit?.order ?? null, hit ? CURSOR[hit.part] : "");
  }

  private onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    const { x, y } = this.local(e);
    const hit = this.hitTest(x, y);
    if (!hit) {
      if (this.selected && x <= this.chart.timeScale().width()) this.select(null);
      return;
    }
    e.stopPropagation();
    e.preventDefault();
    const t0 = this.overlay.timeAt(x);
    const p0 = this.overlay.priceAt(y);
    if (t0 === null || p0 === null) return;
    this.select(hit.order);
    this.drag = { hit, start: { ...hit.order }, t0, p0 };
  }

  private onDrag(e: MouseEvent) {
    const d = this.drag;
    if (!d) return;
    const { x, y } = this.local(e);
    const t = this.overlay.timeAt(x);
    const p = this.overlay.priceAt(y);
    if (t === null || p === null) return;
    const o = d.hit.order;
    const s = d.start;
    const up = o.side === "long" ? 1 : -1;
    const price = round(p);
    switch (d.hit.part) {
      case "tp":
        o.tp = up > 0 ? Math.max(price, o.entry + TICK) : Math.min(price, o.entry - TICK);
        break;
      case "sl":
        o.sl = up > 0 ? Math.min(price, o.entry - TICK) : Math.max(price, o.entry + TICK);
        break;
      case "entry": {
        const lo = Math.min(o.tp, o.sl) + TICK;
        const hi = Math.max(o.tp, o.sl) - TICK;
        o.entry = Math.min(hi, Math.max(lo, price));
        break;
      }
      case "right":
        o.to = Math.max(o.from + MIN_MS, t);
        break;
      case "left":
        o.from = Math.min(o.to - MIN_MS, t);
        break;
      case "move": {
        const dp = round(p - d.p0);
        const dt = t - d.t0;
        Object.assign(o, { entry: round(s.entry + dp), tp: round(s.tp + dp), sl: round(s.sl + dp), from: s.from + dt, to: s.to + dt });
        break;
      }
    }
    this.overlay.update();
    this.renderCard();
    this.renderDock();
  }

  private endDrag() {
    if (!this.drag) return;
    this.drag = null;
    this.changed();
  }

  private onContext(e: MouseEvent) {
    const { x, y } = this.local(e);
    if (x > this.chart.timeScale().width()) return;
    e.preventDefault();
    const price = this.overlay.priceAt(y);
    const t = this.overlay.timeAt(x);
    if (price === null || t === null) return;
    const hit = this.hitTest(x, y);
    const p = round(price);
    const items: [string, () => void][] = [
      [`<span class="dot long"></span>Long preview at ${fmtPrice(p)}`, () => this.place("long", p, t, x)],
      [`<span class="dot short"></span>Short preview at ${fmtPrice(p)}`, () => this.place("short", p, t, x)],
    ];
    if (hit) items.push(["Delete this preview", () => this.remove(hit.order)]);
    this.menu.innerHTML = "";
    for (const [html, fn] of items) {
      const b = document.createElement("button");
      b.innerHTML = html;
      b.addEventListener("click", () => {
        this.menu.hidden = true;
        fn();
      });
      this.menu.appendChild(b);
    }
    this.menu.style.left = `${x}px`;
    this.menu.style.top = `${y}px`;
    this.menu.hidden = false;
  }

  private onKey(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.key === "Escape") {
      this.menu.hidden = true;
      if (this.selected) this.select(null);
    } else if ((e.key === "Delete" || e.key === "Backspace") && this.selected) {
      e.preventDefault();
      this.remove(this.selected);
    }
  }

  // ── Editor card ───────────────────────────────────────────────────────
  private renderCard(skip?: string) {
    const o = this.selected;
    if (!o) {
      this.card.hidden = true;
      return;
    }
    const f = figures(o, this.settings);
    const field = (key: string, label: string, step: number) =>
      `<label>${label}<input type="number" data-k="${key}" step="${step}" value="${fieldText(o, f, key)}"></label>`;
    const over = o.size > f.maxSize + 1e-9;
    if (skip && this.card.querySelector(`[data-k="${skip}"]`)) {
      // Typing in a field: refresh the others and the read-outs, leave that one alone.
      this.card.querySelectorAll<HTMLInputElement>("input[data-k]").forEach((inp) => {
        if (inp.dataset.k !== skip) inp.value = fieldText(o, f, inp.dataset.k!);
      });
      this.card.querySelector(".oc-out")!.innerHTML = this.readout(o, f, over);
      return;
    }
    this.card.hidden = false;
    this.card.innerHTML = `
      <div class="oc-head">
        <span class="oc-side ${o.side}">${o.side === "long" ? "Long" : "Short"} preview</span>
        <button class="icon sm" data-act="flip" title="Switch long / short">⇅</button>
        <button class="icon sm" data-act="delete" title="Delete (Del)"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" /></svg></button>
        <button class="icon sm" data-act="close" title="Close (Esc)"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
      </div>
      <div class="oc-grid">
        ${field("entry", "Entry", 0.1)}
        ${field("size", "Contracts", 0.01)}
      </div>
      <div class="oc-grid">
        ${field("capital", "Capital $", 1)}
        ${field("risk", "Loss $", 0.5)}
        ${field("riskPct", "Loss %", 0.5)}
      </div>
      <div class="oc-out">${this.readout(o, f, over)}</div>`;
    this.placeCard();
    this.card.querySelectorAll<HTMLInputElement>("input[data-k]").forEach((inp) =>
      inp.addEventListener("input", () => {
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v) || v <= 0) return;
        if (this.applyField(o, inp.dataset.k!, v)) {
          this.overlay.update();
          this.renderCard(inp.dataset.k);
          this.renderDock();
          this.save();
        }
      })
    );
    // Leaving a field tidies its own text (e.g. a rejected value goes back).
    this.card.querySelectorAll<HTMLInputElement>("input[data-k]").forEach((inp) =>
      inp.addEventListener("change", () => (inp.value = fieldText(o, figures(o, this.settings), inp.dataset.k!)))
    );
    this.card.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((b) =>
      b.addEventListener("click", () => {
        const act = b.dataset.act;
        if (act === "close") this.select(null);
        else if (act === "delete") this.remove(o);
        else if (act === "flip") {
          o.side = o.side === "long" ? "short" : "long";
          [o.tp, o.sl] = [round(2 * o.entry - o.tp), round(2 * o.entry - o.sl)];
          this.changed();
        }
      })
    );
  }

  private readout(o: Order, f: ReturnType<typeof figures>, over: boolean) {
    return `
      <div class="oc-row"><span>Target</span><span class="tp">+${money(f.profit)}</span></div>
      <div class="oc-row"><span>Stop</span><span class="sl">−${money(f.loss)}</span></div>
      <div class="oc-row"><span>Risk : reward</span><span>1 : ${num(f.rr)}</span></div>
      <div class="oc-row${over ? " warn" : ""}"><span>Margin (1:${num(this.settings.leverage, 0)})</span><span>${money(f.margin)} of ${money(o.capital)}</span></div>
      <div class="oc-row"><span>Max size for this capital</span><span>${num(f.maxSize)} contracts</span></div>
      ${over ? `<div class="oc-warn">This size needs more margin than the capital allows.</div>` : ""}`;
  }

  /** Applies one edited field. Loss and capital work out the contract size. */
  private applyField(o: Order, k: string, v: number): boolean {
    const s = this.settings;
    const up = o.side === "long" ? 1 : -1;
    const stopPts = Math.abs(o.entry - o.sl);
    const lossPct = figures(o, s).riskPct;
    switch (k) {
      case "entry":
        if ((o.tp - v) * up <= 0 || (v - o.sl) * up <= 0) return false;
        o.entry = v;
        return true;
      case "tp":
        if ((v - o.entry) * up <= 0) return false;
        o.tp = v;
        return true;
      case "sl":
        if ((o.entry - v) * up <= 0) return false;
        o.sl = v;
        return true;
      case "size":
        o.size = v;
        return true;
      case "risk":
        o.size = round(v / (stopPts * s.pointValue), 0.01);
        return o.size > 0;
      case "riskPct":
        o.size = round((o.capital * v) / 100 / (stopPts * s.pointValue), 0.01);
        return o.size > 0;
      case "capital":
        // Same % of capital at risk, so the size follows the capital.
        o.capital = v;
        o.size = Math.max(0.01, round((v * lossPct) / 100 / (stopPts * s.pointValue), 0.01));
        return true;
    }
    return false;
  }

  private save() {
    const all = loadOrders();
    all[this.date] = this.orders;
    try {
      localStorage.setItem("brk-orders", JSON.stringify(all));
    } catch {}
  }

  // ── Bottom panel: every order on the day and the day's P&L ──────────
  private initDock() {
    this.dock.classList.toggle("collapsed", !this.dockOpen);
    this.dock.querySelector(".dock-toggle")!.addEventListener("click", () => {
      this.dockOpen = !this.dockOpen;
      try {
        localStorage.setItem("brk-dock", this.dockOpen ? "1" : "0");
      } catch {}
      this.dock.classList.toggle("collapsed", !this.dockOpen);
    });
    this.dock.querySelector(".dock-clear")!.addEventListener("click", () => {
      if (this.orders.length && confirm(`Remove all order previews on ${this.date}?`)) this.clearDay();
    });
  }

  private renderDock() {
    const s = this.settings;
    const rows = this.orders.map((o, i) => ({ o, i, f: figures(o, s), r: outcome(o, this.bars, s) }));
    const total = rows.reduce((a, x) => a + x.r.pnl, 0);
    const totalR = rows.reduce((a, x) => a + x.r.r, 0);
    const wins = rows.filter((x) => x.r.status === "win").length;
    const losses = rows.filter((x) => x.r.status === "loss").length;
    const open = rows.filter((x) => x.r.status === "open").length;
    const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${money(v)}`;
    const cls = (v: number) => (v > 0.0049 ? "pos" : v < -0.0049 ? "neg" : "");
    const label: Record<Status, string> = { win: "Target", loss: "Stop", open: "Open", unfilled: "Not filled" };

    this.dock.querySelector(".dock-count")!.textContent = String(rows.length);
    const tot = this.dock.querySelector(".dock-total")!;
    tot.className = `dock-total ${cls(total)}`;
    tot.textContent = rows.length ? `Day P&L ${signed(total)}  ·  ${totalR >= 0 ? "+" : ""}${num(totalR)}R` : "";
    (this.dock.querySelector(".dock-clear") as HTMLButtonElement).disabled = !rows.length;

    const body = this.dock.querySelector(".dock-body")!;
    if (!rows.length) {
      body.innerHTML = `<p class="dock-empty">No orders on this day. Use <b>Long</b> / <b>Short</b> at the top or right-click the chart.</p>`;
      return;
    }
    body.innerHTML = `<table>
      <thead><tr><th>#</th><th>Side</th><th>Time</th><th class="n">Entry</th><th class="n">Contracts</th><th class="n">R:R</th><th class="n">Loss at stop</th><th class="n">Profit at target</th><th>Result</th><th class="n">P&amp;L</th><th class="n">R</th><th></th></tr></thead>
      <tbody>${rows
        .map(
          ({ o, i, f, r }) => `<tr data-id="${o.id}"${o === this.selected ? ' class="sel"' : ""}>
        <td>${i + 1}</td>
        <td><span class="side ${o.side}">${o.side === "long" ? "Long" : "Short"}</span></td>
        <td>${this.fmtT(o.from)}</td>
        <td class="n">${fmtPrice(o.entry)}</td>
        <td class="n">${num(o.size)}</td>
        <td class="n">1 : ${num(f.rr)}</td>
        <td class="n neg">−${money(f.loss)}</td>
        <td class="n pos">+${money(f.profit)}</td>
        <td><span class="st ${r.status}">${label[r.status]}</span></td>
        <td class="n ${cls(r.pnl)}">${r.status === "unfilled" ? "–" : signed(r.pnl)}</td>
        <td class="n ${cls(r.r)}">${r.status === "unfilled" ? "–" : `${r.r >= 0 ? "+" : ""}${num(r.r)}`}</td>
        <td><button class="icon sm" data-del="${o.id}" title="Delete"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg></button></td>
      </tr>`
        )
        .join("")}</tbody>
      <tfoot><tr><td colspan="8">${wins} target · ${losses} stop · ${open} open · ${rows.length - wins - losses - open} not filled</td><td>Day</td><td class="n ${cls(total)}">${signed(total)}</td><td class="n ${cls(totalR)}">${totalR >= 0 ? "+" : ""}${num(totalR)}</td><td></td></tr></tfoot>
    </table>`;
    body.querySelectorAll<HTMLElement>("tr[data-id]").forEach((tr) =>
      tr.addEventListener("click", (e) => {
        const del = (e.target as HTMLElement).closest<HTMLElement>("[data-del]");
        const o = this.orders.find((x) => x.id === tr.dataset.id);
        if (!o) return;
        if (del) this.remove(o);
        else this.select(o);
      })
    );
  }

  // ── Painting ──────────────────────────────────────────────────────────
  private paint(ctx: CanvasRenderingContext2D, W: number, H: number) {
    ctx.save();
    ctx.setLineDash([]);
    for (const o of this.orders) {
      const g = this.geo(o);
      if (!g) continue;
      const x0 = Math.max(-10, g.x0);
      const x1 = Math.min(W + 10, g.x1);
      if (x1 <= 0 || x0 >= W) continue;
      const w = x1 - x0;
      const active = o === this.selected || o === this.hover;
      const f = figures(o, this.settings);

      ctx.fillStyle = TP_FILL;
      ctx.fillRect(x0, Math.min(g.yE, g.yT), w, Math.abs(g.yT - g.yE));
      ctx.fillStyle = SL_FILL;
      ctx.fillRect(x0, Math.min(g.yE, g.yS), w, Math.abs(g.yS - g.yE));
      if (active) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = TP_EDGE;
        ctx.strokeRect(x0 + 0.5, Math.min(g.yE, g.yT) + 0.5, w - 1, Math.abs(g.yT - g.yE));
        ctx.strokeStyle = SL_EDGE;
        ctx.strokeRect(x0 + 0.5, Math.min(g.yE, g.yS) + 0.5, w - 1, Math.abs(g.yS - g.yE));
      }
      ctx.strokeStyle = "rgba(60, 60, 70, 0.75)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, Math.round(g.yE) + 0.5);
      ctx.lineTo(x1, Math.round(g.yE) + 0.5);
      ctx.stroke();

      // Pills: target and stop on the outer edges, side and R:R on the entry.
      const cx = (Math.max(0, x0) + Math.min(W, x1)) / 2;
      const outward = (y: number, other: number) => (y < other ? y - 11 : y + 11);
      pill(ctx, cx, outward(g.yT, g.yE), `+${money(f.profit)}`, TP_PILL);
      pill(ctx, cx, outward(g.yS, g.yE), `−${money(f.loss)}`, SL_PILL);
      if (active || Math.abs(g.yT - g.yS) > 40) pill(ctx, cx, g.yE - 9, `R:R ${num(f.rr)}`, "#37474f");

      if (o === this.selected) {
        for (const [hx, hy] of [[g.x0, g.yT], [g.x0, g.yS], [g.x0, g.yE], [g.x1, g.yE]]) {
          ctx.fillStyle = "#fff";
          ctx.strokeStyle = "#2962ff";
          ctx.lineWidth = 1.5;
          ctx.fillRect(hx - 4, hy - 4, 8, 8);
          ctx.strokeRect(hx - 4, hy - 4, 8, 8);
        }
      }
    }
    ctx.restore();
    void H;
    this.placeCard();
  }

  /** Keeps the card beside the selected box: right of it, or left if there is no room. */
  private placeCard() {
    const o = this.selected;
    if (!o || this.card.hidden) return;
    const g = this.geo(o);
    if (!g) return;
    const gap = 12;
    const W = this.chart.timeScale().width();
    const H = this.stage.clientHeight;
    const cw = this.card.offsetWidth;
    const ch = this.card.offsetHeight;
    let left = g.x1 + gap;
    if (left + cw > W) left = g.x0 - gap - cw;
    left = Math.max(8, Math.min(W - cw - 8, left));
    const top = Math.max(8, Math.min(H - ch - 8, Math.min(g.yT, g.yS)));
    this.card.style.left = `${Math.round(left)}px`;
    this.card.style.top = `${Math.round(top)}px`;
  }
}

/** A card field's value as text, at the precision it is edited in. */
function fieldText(o: Order, f: ReturnType<typeof figures>, k: string): string {
  const v: Record<string, [number, number]> = { entry: [o.entry, 1], tp: [o.tp, 1], sl: [o.sl, 1], capital: [o.capital, 2], risk: [f.loss, 2], riskPct: [f.riskPct, 2], size: [o.size, 2] };
  const [value, d] = v[k] ?? [NaN, 0];
  return Number.isFinite(value) ? value.toFixed(d) : "";
}

/** A value label with no background: coloured text with a thin white halo so it reads over candles. */
function pill(ctx: CanvasRenderingContext2D, cx: number, cy: number, text: string, color: string) {
  ctx.font = FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.strokeText(text, cx, cy + 0.5);
  ctx.fillStyle = color;
  ctx.fillText(text, cx, cy + 0.5);
}

function loadSettings(): TradingSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("brk-trading") || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}

function loadOrders(): Record<string, Order[]> {
  try {
    return JSON.parse(localStorage.getItem("brk-orders") || "{}");
  } catch {
    return {};
  }
}
