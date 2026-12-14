// Strategy backtester UI: the Strategy tab of the settings popup, the
// backtest popup (inputs → progress → results with a balance line and a
// trade list), the Backtests tab of the bottom panel (every saved run), and
// the active run's trades drawn on the chart for the day on screen.
// The engine is lib/strategy.ts.
//
// Trade boxes: the target zone (entry → target) and the stop zone (entry →
// stop). The side that was hit is coloured, target light green or stop light
// red; the other side is light grey. A trade closed at the time limit has
// both sides grey.

import { createChart, LineSeries, LineType, LineStyle as LwLineStyle, type IChartApi, type Time } from "lightweight-charts";
import type { Overlay } from "./overlay";
import { fmtPrice } from "./overlay";
import { buildContext, type DayFile, type IndexFile } from "../lib/context";
import { runStrategyDay, summarise, type SimTrade, type DayPoint, type Summary } from "../lib/strategy";
import { clearConfig, deleteRecord, errText, pickConfig, pickNew, reload, restorePlugins, saveRecord, canKeepHandles, type LoadedPlugin } from "./plugins";
import { tx } from "./db";
import { fmtTime } from "../lib/time";
import type { TradingSettings } from "./orders";

const GREEN = { fill: "rgba(102, 187, 106, 0.24)", line: "#43a047" };
const RED = { fill: "rgba(239, 83, 80, 0.20)", line: "#e53935" };
const GREY = { fill: "rgba(158, 158, 158, 0.16)", line: "#9e9e9e" };
const INK = "#455a64";
const FONT = "600 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
const LEGACY_KEY = "brk-backtest";
const INPUTS_KEY = "brk-backtest-inputs";
const ACTIVE_KEY = "brk-backtest-active";
/** activeId when the user hid every run from the chart. */
const NONE = "none";
const PREFS_KEY = "brk-strategy";
type ListKind = "runs" | "saved";
const CLOSE_ICON = `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>`;

const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const usd = (v: number, sign = false) => `${sign ? (v > 0 ? "+" : v < 0 ? "−" : "") : v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const rFmt = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}R`;
const cls = (v: number) => (v > 0.0049 ? "pos" : v < -0.0049 ? "neg" : "");
const stamp = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** A finished backtest, saved in IndexedDB ("backtests"). */
interface Result {
  id: string;
  strategyId: string;
  strategyName: string;
  from: string;
  to: string;
  /** Size of each deposit, USD. */
  capital: number;
  risk: number;
  pointValue: number;
  leverage: number;
  ranAt: number;
  /** When it was saved to the Backtests page (saved copies only). */
  savedAt?: number;
  /** Every day in the range, with or without trades. */
  days: { date: string; trades: SimTrade[] }[];
  skipped: number;
  /** Set when the run was stopped or failed part-way. */
  partial?: string;
}

export interface StrategyDeps {
  overlay: Overlay;
  panelList: HTMLElement;
  loadButton: HTMLElement;
  runButton: HTMLElement;
  msg: HTMLElement;
  dayInfo: HTMLElement;
  showToggle: HTMLInputElement;
  /** Bottom panel: the Backtests tab's body and its count badge. */
  dockBody: HTMLElement;
  dockCount: HTMLElement;
  /** Switches the bottom panel to the Backtests tab (and opens it). */
  showDock: () => void;
  /** The Backtests page's list. */
  savedBody: HTMLElement;
  /** Opens the chart page on a day. */
  showChart: (date: string) => void;
  dates: () => string[];
  index: () => IndexFile;
  cfg: any;
  trading: () => TradingSettings;
  goTo: (date: string) => void;
}

export class StrategyUI {
  private strategies: LoadedPlugin[] = [];
  /** The bottom panel's runs, newest first. */
  private results: Result[] = [];
  /** Runs kept on the Backtests page (independent copies), newest saved first. */
  private saved: Result[] = [];
  /** The run whose trades are drawn on the chart; "none" when hidden on purpose, "" when not chosen (→ newest). */
  private activeId = localStorage.getItem(ACTIVE_KEY) ?? "";
  private readonly menu: HTMLDivElement;
  private readonly sums = new Map<string, ReturnType<typeof summarise>>();
  private date = "";
  private show = localStorage.getItem(PREFS_KEY) !== "hidden";
  private running = false;
  private stopRequested = false;
  private readonly back: HTMLDivElement;
  private readonly modal: HTMLDivElement;
  private equity: IChartApi | null = null;
  private last = loadLastInputs();

  constructor(private readonly d: StrategyDeps) {
    d.overlay.addPainter((ctx, W, H) => this.paint(ctx, W, H));
    d.showToggle.checked = this.show;
    d.showToggle.addEventListener("change", () => {
      this.show = d.showToggle.checked;
      localStorage.setItem(PREFS_KEY, this.show ? "shown" : "hidden");
      d.overlay.update();
    });
    d.loadButton.addEventListener("click", () => this.guard(async () => void (await this.loadStrategy())));
    d.runButton.addEventListener("click", () => this.open());

    this.back = document.createElement("div");
    this.back.className = "modal-back bt-back";
    this.back.hidden = true;
    this.modal = document.createElement("div");
    this.modal.className = "modal bt";
    this.back.appendChild(this.modal);
    document.body.appendChild(this.back);
    this.back.addEventListener("mousedown", (e) => {
      if (e.target === this.back && !this.running) this.close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.back.hidden && !this.running) this.close();
    });

    // Right-click menu for the Backtests tab.
    this.menu = document.createElement("div");
    this.menu.className = "ctx-menu bt-menu";
    this.menu.hidden = true;
    document.body.appendChild(this.menu);
    document.addEventListener("mousedown", (e) => {
      if (!this.menu.contains(e.target as Node)) this.menu.hidden = true;
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.menu.hidden = true;
    });
    window.addEventListener("blur", () => (this.menu.hidden = true));

    restorePlugins("strategy").then((list) => {
      this.strategies = list;
      this.renderPanel();
    });
    this.loadResults().then(() => this.refresh());
    this.renderPanel();
    this.renderDock();
  }

  /** Called whenever the chart shows a day. */
  setDay(date: string) {
    this.date = date;
    this.renderDayInfo();
    this.d.overlay.update();
  }

  private find(id: string): Result | null {
    return this.results.find((r) => r.id === id) ?? this.saved.find((r) => r.id === id) ?? null;
  }
  private get active(): Result | null {
    return this.find(this.activeId);
  }
  private setActive(id: string) {
    this.activeId = id;
    localStorage.setItem(ACTIVE_KEY, id);
    this.refresh();
  }
  private sum(r: Result) {
    let s = this.sums.get(r.id);
    if (!s) {
      s = summarise(r.days, r.capital, r.risk);
      this.sums.set(r.id, s);
    }
    return s;
  }
  private refresh() {
    this.renderDock();
    this.renderDayInfo();
    this.d.overlay.update();
  }

  // ── Saved runs ────────────────────────────────────────────────────────
  private async loadResults() {
    try {
      // A run saved by the first version (one result in localStorage) moves into IndexedDB.
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (legacy) {
        const r = JSON.parse(legacy);
        if (r && Array.isArray(r.days)) {
          r.id ??= crypto.randomUUID();
          await tx("backtests", "readwrite", (s) => s.put(r));
          if (!this.activeId) this.activeId = r.id;
        }
        localStorage.removeItem(LEGACY_KEY);
      }
      const all = await tx<Result[]>("backtests", "readonly", (s) => s.getAll());
      this.results = all.sort((a, b) => b.ranAt - a.ranAt);
      const saved = await tx<Result[]>("saved", "readonly", (s) => s.getAll());
      this.saved = saved.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
      if (this.activeId !== NONE && !this.find(this.activeId)) {
        this.activeId = this.results[0]?.id ?? "";
        localStorage.setItem(ACTIVE_KEY, this.activeId);
      }
    } catch (e) {
      this.message(`Couldn't read saved backtests: ${errText(e)}`);
    }
  }
  private async saveResult(r: Result) {
    this.results.unshift(r);
    try {
      await tx("backtests", "readwrite", (s) => s.put(r));
    } catch (e) {
      this.message(`Backtest not saved (kept until the page reloads): ${errText(e)}`);
    }
  }
  private async deleteResult(r: Result) {
    const kept = this.saved.some((x) => x.id === r.id) ? "\n\nThe copy saved on the Backtests page stays." : "";
    if (!confirm(`Delete the ${r.strategyName} backtest (${r.from} → ${r.to}, tested ${stamp(r.ranAt)}) from this list?${kept}`)) return;
    try {
      await tx("backtests", "readwrite", (s) => s.delete(r.id));
    } catch (e) {
      this.message(errText(e));
      return;
    }
    this.results = this.results.filter((x) => x !== r);
    this.afterDelete(r.id);
  }

  /** Keeps a copy on the Backtests page. Deleting the run from the bottom panel leaves the copy alone. */
  private async saveForLater(r: Result) {
    if (this.saved.some((x) => x.id === r.id)) return;
    const copy: Result = { ...r, savedAt: Date.now() };
    try {
      await tx("saved", "readwrite", (s) => s.put(copy));
    } catch (e) {
      this.message(`Couldn't save: ${errText(e)}`);
      return;
    }
    this.saved.unshift(copy);
    this.refresh();
  }

  private async deleteSaved(r: Result) {
    const inPanel = this.results.some((x) => x.id === r.id) ? "\n\nThe run stays in the chart's bottom panel." : "";
    if (!confirm(`Delete the saved ${r.strategyName} backtest (${r.from} → ${r.to}) from the Backtests page?${inPanel}`)) return;
    try {
      await tx("saved", "readwrite", (s) => s.delete(r.id));
    } catch (e) {
      this.message(errText(e));
      return;
    }
    this.saved = this.saved.filter((x) => x !== r);
    this.afterDelete(r.id);
  }

  /** After a delete: drop cached numbers if no copy is left, and move the chart to the newest run if its run is gone. */
  private afterDelete(id: string) {
    if (!this.find(id)) this.sums.delete(id);
    if (this.activeId === id && !this.find(id)) this.setActive(this.results[0]?.id ?? "");
    else this.refresh();
  }

  /** Forgets a loaded strategy (IndexedDB record and list); the file on disk is not touched. */
  private async removeStrategy(lp: LoadedPlugin) {
    await deleteRecord(lp.rec.id);
    this.strategies = this.strategies.filter((x) => x !== lp);
    if (this.last.strategyId === lp.rec.id) this.last.strategyId = undefined;
    this.renderPanel();
  }

  /** Opens the file picker for a strategy (.js + optional .json). Returns load errors, if any. */
  private async loadStrategy(): Promise<string> {
    const added = await pickNew("strategy");
    this.strategies.push(...added.filter((p) => p.mod));
    const failed = added.filter((p) => p.error).map((p) => `${p.rec.fileName}: ${p.error}`).join("\n");
    if (failed) this.message(failed);
    this.renderPanel();
    return failed;
  }

  // ── Settings popup: Strategy tab ────────────────────────────────────────────────────
  private message(text: string) {
    this.d.msg.textContent = text;
  }
  private async guard(fn: () => Promise<void>) {
    this.message("");
    try {
      await fn();
    } catch (e) {
      this.message(errText(e));
    }
  }

  private renderPanel() {
    const list = this.d.panelList;
    list.innerHTML = "";
    if (!this.strategies.length) list.innerHTML = `<p class="hint">No strategy loaded. Try <code>pine/strategy/asia_sweep/asia_sweep.js</code> with its <code>.json</code>.</p>`;
    for (const lp of this.strategies) {
      const card = document.createElement("div");
      card.className = `card ind${lp.error ? " has-err" : ""}`;
      const name = lp.mod?.name ?? lp.rec.fileName;
      const sub = [lp.rec.fileName, lp.rec.configName ? `settings: ${lp.rec.configName}` : "no settings file"].join(" · ");
      card.innerHTML = `
        <div class="ind-main">
          <div class="ind-name">${esc(name)}</div>
          <div class="ind-sub">${esc(sub)}</div>
          ${lp.error ? `<div class="ind-err">${esc(lp.error)}</div>` : ""}
          <div class="ind-actions">
            <button class="icon sm txt" data-act="reload" title="Reload from disk${canKeepHandles() ? "" : " (asks for the file again)"}">reload</button>
            <button class="icon sm txt" data-act="config" title="${lp.rec.configName ? "Replace" : "Load"} settings JSON">settings</button>
            ${lp.rec.configName ? `<button class="icon sm txt" data-act="noconfig" title="Use empty settings (the strategy's defaults)">clear</button>` : ""}
            <button class="icon sm txt" data-act="remove" title="Remove">remove</button>
          </div>
        </div>`;
      card.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((b) =>
        b.addEventListener("click", () =>
          this.guard(async () => {
            const act = b.dataset.act;
            if (act === "reload") await reload(lp);
            else if (act === "config") await pickConfig(lp);
            else if (act === "noconfig") await clearConfig(lp);
            else if (act === "remove") {
              if (!confirm(`Remove ${name}? The file on disk is not touched.`)) return;
              await this.removeStrategy(lp);
            }
            this.renderPanel();
          })
        )
      );
      list.appendChild(card);
    }
    this.renderDayInfo();
  }

  private dayTrades(): SimTrade[] {
    return this.active?.days.find((x) => x.date === this.date)?.trades ?? [];
  }

  private renderDayInfo() {
    const el = this.d.dayInfo;
    const r = this.active;
    if (!r) {
      el.innerHTML = `<p class="hint">${this.results.length ? "No backtest is shown on the chart: right-click one in the Backtests tab below → Show on chart." : "No backtest yet."}</p>`;
      return;
    }
    const inRange = this.date >= r.from && this.date <= r.to;
    const trades = this.dayTrades();
    const pnl = trades.reduce((s, t) => s + t.pnl, 0);
    const rs = trades.reduce((s, t) => s + t.r, 0);
    el.innerHTML = `
      <div class="bt-last">
        <div>On the chart: <b>${esc(r.strategyName)}</b> · ${r.from} → ${r.to}</div>
        <div class="sync-row"><span>This day</span><b>${
          !inRange ? "outside the range" : trades.length ? `${trades.length} trade${trades.length > 1 ? "s" : ""} · ${rFmt(rs)} · ${usd(pnl, true)}` : "no trades"
        }</b></div>
        <button class="icon sm txt" data-act="results">Show results</button>
      </div>`;
    el.querySelector("[data-act=results]")!.addEventListener("click", () => this.open(true));
  }

  // ── Run lists: the bottom panel's Backtests tab and the Backtests page ──
  private renderDock() {
    this.d.dockCount.textContent = String(this.results.length);
    this.renderList("runs");
    this.renderList("saved");
  }

  private renderList(kind: ListKind) {
    const list = kind === "runs" ? this.results : this.saved;
    const body = kind === "runs" ? this.d.dockBody : this.d.savedBody;
    if (!list.length) {
      body.innerHTML =
        kind === "runs"
          ? `<p class="dock-empty">No backtests yet. Load a strategy under Settings → Strategy, then <b>Run strategy</b>.</p>`
          : `<p class="dock-empty">Nothing saved yet. On the chart, open the bottom panel's Backtests tab, right-click a run → <b>Save to Backtests page</b>.</p>`;
      return;
    }
    const savedCol = kind === "saved";
    body.innerHTML = `<table>
      <thead><tr><th></th><th>Strategy</th><th>Date range</th><th class="n">Days</th><th>Tested</th>${savedCol ? "<th>Saved</th>" : ""}<th class="n">Trades</th><th class="n">Win rate</th><th class="n">Total R</th><th class="n">Deposited</th><th class="n">Final balance</th><th class="n">Net</th><th></th></tr></thead>
      <tbody>${list
        .map((r) => {
          const s = this.sum(r).summary;
          const on = r.id === this.activeId;
          const isSaved = this.saved.some((x) => x.id === r.id);
          return `<tr data-id="${esc(r.id)}"${on ? ' class="sel"' : ""} title="Right-click for actions">
            <td>${on ? `<span class="bt-on" title="Shown on the chart">on chart</span>` : ""}${kind === "runs" && isSaved ? ` <span class="bt-saved" title="Also kept on the Backtests page">saved</span>` : ""}</td>
            <td><b>${esc(r.strategyName)}</b></td>
            <td>${r.from} → ${r.to}${r.partial ? ` <span class="st open" title="${esc(r.partial)}">partial</span>` : ""}</td>
            <td class="n">${r.days.length}</td>
            <td>${stamp(r.ranAt)}</td>
            ${savedCol ? `<td>${r.savedAt ? stamp(r.savedAt) : ""}</td>` : ""}
            <td class="n">${s.trades}</td>
            <td class="n">${s.winRate.toFixed(1)}%</td>
            <td class="n ${cls(s.totalR)}">${rFmt(s.totalR)}</td>
            <td class="n">${usd(s.deposited)}</td>
            <td class="n">${usd(s.final)}</td>
            <td class="n ${cls(s.net)}">${usd(s.net, true)}</td>
            <td><button class="icon sm" data-del title="${kind === "runs" ? "Delete from this list (a saved copy stays on the Backtests page)" : "Delete from the Backtests page"}">${CLOSE_ICON}</button></td>
          </tr>`;
        })
        .join("")}</tbody>
    </table>`;
    body.querySelectorAll<HTMLElement>("tr[data-id]").forEach((tr) => {
      const r = list.find((x) => x.id === tr.dataset.id);
      if (!r) return;
      tr.querySelector("[data-del]")!.addEventListener("click", () => (kind === "runs" ? this.deleteResult(r) : this.deleteSaved(r)));
      tr.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.openMenu(r, kind, e.clientX, e.clientY);
      });
    });
  }

  /** Right-click menu on a run (bottom panel) or a saved run (Backtests page). */
  private openMenu(r: Result, kind: ListKind, x: number, y: number) {
    const on = r.id === this.activeId;
    const isSaved = this.saved.some((s) => s.id === r.id);
    type Item = { label: string; fn: () => void; danger?: boolean; disabled?: boolean };
    const items: Item[] = [
      on ? { label: "Hide from chart", fn: () => this.setActive(NONE) } : { label: "Show on chart", fn: () => this.showOnChart(r) },
      { label: "Open details", fn: () => this.openDetails(r) },
    ];
    if (kind === "runs") {
      items.push(isSaved ? { label: "Saved on Backtests page", fn: () => {}, disabled: true } : { label: "Save to Backtests page", fn: () => void this.saveForLater(r) });
      items.push({ label: "Delete…", fn: () => void this.deleteResult(r), danger: true });
    } else {
      items.push({ label: "Delete saved backtest…", fn: () => void this.deleteSaved(r), danger: true });
    }
    this.menu.innerHTML = "";
    for (const it of items) {
      const b = document.createElement("button");
      b.textContent = it.label;
      b.disabled = !!it.disabled;
      if (it.danger) b.className = "danger";
      b.addEventListener("click", () => {
        this.menu.hidden = true;
        it.fn();
      });
      this.menu.appendChild(b);
    }
    this.menu.hidden = false;
    // Keep it on screen (the bottom panel is low, so there it usually opens upwards).
    const w = this.menu.offsetWidth;
    const h = this.menu.offsetHeight;
    this.menu.style.left = `${Math.min(x, window.innerWidth - w - 8)}px`;
    this.menu.style.top = `${y + h + 8 > window.innerHeight ? y - h : y}px`;
  }

  private openDetails(r: Result) {
    this.back.hidden = false;
    this.showResults(r);
  }

  /**
   * Draws a run's trades on the chart and switches to the chart page: on the
   * day already shown if it's inside the run, else the run's first day with a trade.
   */
  private showOnChart(r: Result) {
    this.setActive(r.id);
    const inRange = this.date >= r.from && this.date <= r.to;
    const day = inRange ? this.date : (r.days.find((d) => d.trades.length)?.date ?? r.from);
    this.d.showChart(day);
  }

  // ── Chart painter ─────────────────────────────────────────────────────
  private paint(ctx: CanvasRenderingContext2D, W: number, H: number) {
    if (!this.show) return;
    this.paintDayPnl(ctx, W);
    const o = this.d.overlay;
    for (const t of this.dayTrades()) {
      const xa = o.x(t.entryTime);
      const xb = o.x(t.exitTime);
      const yE = o.y(t.entry);
      const yT = o.y(t.target);
      const yS = o.y(t.stop);
      const yX = o.y(t.exit);
      if (xa === null || xb === null || yE === null || yT === null || yS === null || yX === null) continue;
      const x0 = xa;
      const x1 = Math.max(xb, xa + 6);
      if (x1 < 0 || x0 > W) continue;
      const tc = t.reason === "target" ? GREEN : GREY;
      const sc = t.reason === "stop" ? RED : GREY;
      const outcome = t.reason === "target" ? GREEN.line : t.reason === "stop" ? RED.line : "#757575";
      // Target zone and stop zone, each from the entry.
      const zone = (y: number, c: typeof GREEN) => {
        const top = Math.min(y, yE);
        ctx.fillStyle = c.fill;
        ctx.fillRect(x0, top, x1 - x0, Math.abs(y - yE));
      };
      zone(yT, tc);
      zone(yS, sc);
      const hline = (y: number, color: string, dash: number[], w: number) => {
        ctx.strokeStyle = color;
        ctx.setLineDash(dash);
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(x0, Math.round(y) + 0.5);
        ctx.lineTo(x1, Math.round(y) + 0.5);
        ctx.stroke();
      };
      hline(yT, tc.line, [5, 3], 1);
      hline(yS, sc.line, [5, 3], 1);
      hline(yE, INK, [], 1.5);
      // Path from entry to exit, and the exit point.
      ctx.strokeStyle = INK;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, yE);
      ctx.lineTo(x1, yX);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = outcome;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x1, yX, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Entry triangle outside the box: below and pointing up for a long, above and pointing down for a short.
      const up = t.side === "long";
      const top = Math.min(yT, yS);
      const bottom = Math.max(yT, yS);
      const ty = up ? bottom + 4 : top - 4;
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.moveTo(x0, ty);
      ctx.lineTo(x0 - 5, ty + (up ? 8 : -8));
      ctx.lineTo(x0 + 5, ty + (up ? 8 : -8));
      ctx.closePath();
      ctx.fill();
      // Result pill on the far side from the triangle, in the outcome's colour.
      const text = `${up ? "LONG" : "SHORT"} ${rFmt(t.r)} ${usd(t.pnl, true)}${t.reason === "time" ? " (16:00)" : t.reason === "data" ? " (open)" : ""}`;
      ctx.font = FONT;
      const tw = ctx.measureText(text).width + 10;
      const py = up ? top - 18 : bottom + 4;
      const px = Math.min(Math.max(2, x0), W - tw - 2);
      if (py > -14 && py < H) {
        ctx.fillStyle = outcome;
        ctx.beginPath();
        ctx.roundRect(px, py, tw, 15, 4);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(text, px + 5, py + 8);
      }
    }
  }

  /** The active run's result for the day on screen, in a box right of the title / colour key. */
  private paintDayPnl(ctx: CanvasRenderingContext2D, W: number) {
    const r = this.active;
    const tb = this.d.overlay.titleBox;
    if (!r || !tb || this.date < r.from || this.date > r.to) return;
    const trades = this.dayTrades();
    const pnl = trades.reduce((s, t) => s + t.pnl, 0);
    const rs = trades.reduce((s, t) => s + t.r, 0);
    const head = r.strategyName;
    const body = trades.length ? `${usd(pnl, true)}  ·  ${rFmt(rs)}  ·  ${trades.length} trade${trades.length > 1 ? "s" : ""}` : "no trades";
    const color = !trades.length ? "#6b7280" : pnl > 0.0049 ? "#2e7d32" : pnl < -0.0049 ? "#c62828" : "#6b7280";
    const headFont = "12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    const bodyFont = "600 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.font = headFont;
    const hw = ctx.measureText(head).width;
    ctx.font = bodyFont;
    const bw = ctx.measureText(body).width;
    const x = tb.x + tb.w + 8;
    const w = hw + bw + 30;
    if (x + w > W) return;
    const y = tb.y;
    const h = 30;
    ctx.fillStyle = "rgba(255,255,255,0.88)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "rgba(0,0,0,0.12)";
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = headFont;
    ctx.fillStyle = "#6b7280";
    ctx.fillText(head, x + 10, y + h / 2 + 0.5);
    ctx.font = bodyFont;
    ctx.fillStyle = color;
    ctx.fillText(body, x + 20 + hw, y + h / 2 + 0.5);
  }

  // ── Popup ─────────────────────────────────────────────────────────────
  /** Opens the backtest popup: the active run's results if asked and available, else the input form. */
  open(results = false) {
    this.back.hidden = false;
    const r = this.active;
    if (results && r) this.showResults(r);
    else this.showForm();
  }
  private close() {
    this.back.hidden = true;
    this.equity?.remove();
    this.equity = null;
  }

  /** What the open form shows now, so a re-render (an error, a newly loaded strategy) keeps it. */
  private formNow(): Partial<typeof this.last> {
    const v = (id: string) => this.modal.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)?.value;
    if (!v("btStrategy")) return {};
    const num = (s?: string) => (s && Number.isFinite(parseFloat(s)) ? parseFloat(s) : undefined);
    return { strategyId: v("btStrategy"), from: v("btFrom"), to: v("btTo"), capital: num(v("btCapital")), risk: num(v("btRisk")) };
  }

  /** `prefer`: a strategy id to select (e.g. one just loaded). Otherwise the form keeps what it shows. */
  private showForm(error = "", prefer?: string) {
    // A re-render keeps the inputs on screen; a fresh open starts from the last run's.
    const now = this.back.hidden ? {} : this.formNow();
    const last = { ...this.last, ...Object.fromEntries(Object.entries(now).filter(([, x]) => x !== undefined && x !== "")) };
    this.equity?.remove();
    this.equity = null;
    const dates = this.d.dates();
    const ready = this.strategies.filter((s) => s.mod);
    const ts = this.d.trading();
    const first = dates[0] ?? "";
    const lastD = dates[dates.length - 1] ?? "";
    const from = last.from && last.from >= first ? last.from : dates[Math.max(0, dates.length - 60)] ?? "";
    const to = last.to && last.to <= lastD ? last.to : lastD;
    const has = (id?: string) => !!id && ready.some((s) => s.rec.id === id);
    const pick = has(prefer) ? prefer : has(last.strategyId) ? last.strategyId : ready[0]?.rec.id;
    this.modal.innerHTML = `
      <div class="modal-head"><span>Run strategy backtest</span><button class="icon" data-act="close" title="Close (Esc)">${CLOSE_ICON}</button></div>
      ${
        ready.length
          ? `<div class="bt-form">
        <label class="span2">Strategy<span class="bt-strat-row"><select id="btStrategy">${ready.map((s) => `<option value="${esc(s.rec.id)}" ${s.rec.id === pick ? "selected" : ""}>${esc(s.mod!.name)} (${esc(s.rec.fileName)}${s.rec.configName ? ` + ${esc(s.rec.configName)}` : ""})</option>`).join("")}</select><button type="button" class="icon sm txt" data-act="remove" title="Remove the selected strategy (the file on disk is not touched)">Remove</button><button type="button" class="icon sm txt" data-act="load" title="Load a strategy .js file (with its .json settings)">Load new…</button></span></label>
        <label>From<input type="date" id="btFrom" min="${first}" max="${lastD}" value="${from}"></label>
        <label>To<input type="date" id="btTo" min="${first}" max="${lastD}" value="${to}"></label>
        <label>Capital per deposit (USD)<input type="number" id="btCapital" min="1" step="10" value="${last.capital ?? ts.capital}"></label>
        <label>Risk per trade (USD)<input type="number" id="btRisk" min="0.01" step="1" value="${last.risk ?? 20}"></label>
      </div>
      <p class="hint">The account starts with one deposit of the capital. When the balance can't cover the next trade's risk, another deposit of the same amount is added; winnings stay in the account. The results show the total deposited.</p>
      <p class="hint">Size = risk ÷ (stop distance × $${ts.pointValue}/point), so a full stop loses exactly the risk. $/point ${ts.pointValue} and leverage 1:${ts.leverage} come from Settings → Trading. Entries fill at the signal candle's close; a candle that hits stop and target counts as the stop; one position at a time.</p>
      <div class="bt-err">${esc(error)}</div>
      <div class="modal-foot">
        <button class="primary" data-act="run">Run backtest</button>
      </div>`
          : `<p class="hint">No strategy is loaded yet. Pick a strategy's <code>.js</code> file (and its <code>.json</code> settings, if it has one), for example <code>pine/strategy/asia_sweep/asia_sweep.js</code>.</p>
      <div class="bt-err">${esc(error)}</div>
      <div class="modal-foot"><button class="primary" data-act="load">Load strategy script…</button></div>`
      }`;
    this.modal.querySelector("[data-act=close]")!.addEventListener("click", () => this.close());
    this.modal.querySelector("[data-act=run]")?.addEventListener("click", () => this.startRun());
    this.modal.querySelector("[data-act=remove]")?.addEventListener("click", async () => {
      const lp = this.strategies.find((x) => x.rec.id === this.formNow().strategyId);
      if (!lp || !confirm(`Remove ${lp.mod?.name ?? lp.rec.fileName}? The file on disk is not touched.`)) return;
      try {
        await this.removeStrategy(lp);
        this.showForm();
      } catch (e) {
        this.showForm(errText(e));
      }
    });
    this.modal.querySelector("[data-act=load]")?.addEventListener("click", async () => {
      const before = new Set(this.strategies.map((s) => s.rec.id));
      try {
        const err = await this.loadStrategy();
        // Select the strategy just loaded.
        this.showForm(err, this.strategies.find((s) => !before.has(s.rec.id))?.rec.id);
      } catch (e) {
        this.showForm(errText(e));
      }
    });
  }

  private startRun() {
    const val = (id: string) => (this.modal.querySelector(`#${id}`) as HTMLInputElement).value;
    const from = val("btFrom");
    const to = val("btTo");
    const capital = parseFloat(val("btCapital"));
    const risk = parseFloat(val("btRisk"));
    const lp = this.strategies.find((s) => s.rec.id === val("btStrategy"));
    if (!lp?.mod) return this.showForm("Pick a strategy.");
    if (!from || !to || from > to) return this.showForm("Pick a From date on or before the To date.");
    if (!(capital > 0)) return this.showForm("Capital must be more than 0.");
    if (!(risk > 0)) return this.showForm("Risk per trade must be more than 0.");
    this.last = { strategyId: lp.rec.id, from, to, capital, risk };
    localStorage.setItem(INPUTS_KEY, JSON.stringify(this.last));
    this.run(lp, from, to, capital, risk);
  }

  private async run(lp: LoadedPlugin, from: string, to: string, capital: number, risk: number) {
    const list = this.d.dates().filter((x) => x >= from && x <= to);
    const ts = this.d.trading();
    const opt = { risk, pointValue: ts.pointValue, leverage: ts.leverage };
    this.running = true;
    this.stopRequested = false;
    this.modal.innerHTML = `
      <div class="modal-head"><span>Running ${esc(lp.mod!.name)}…</span></div>
      <div class="sync-progress"><div class="bar"><i></i></div><div class="sync-line"><span id="btProg">0 / ${list.length} days</span><button class="icon txt sm" data-act="stop">Stop</button></div></div>`;
    this.modal.querySelector("[data-act=stop]")!.addEventListener("click", () => (this.stopRequested = true));
    const bar = this.modal.querySelector<HTMLElement>(".bar i")!;
    const prog = this.modal.querySelector<HTMLElement>("#btProg")!;

    const result: Result = {
      id: crypto.randomUUID(),
      strategyId: lp.rec.id,
      strategyName: lp.mod!.name,
      from,
      to,
      capital,
      risk,
      pointValue: ts.pointValue,
      leverage: ts.leverage,
      ranAt: Date.now(),
      days: [],
      skipped: 0,
    };
    const index = this.d.index();
    // Fetch a few days ahead while the strategy runs on the current one.
    const fetchDay = (date: string) => fetch(`/data/days/${date}.json`).then((r) => (r.ok ? (r.json() as Promise<DayFile>) : Promise.reject(new Error(`No data for ${date}`))));
    const ahead = new Map<string, Promise<DayFile>>();
    const want = (i: number) => {
      for (let k = i; k < Math.min(list.length, i + 6); k++) if (!ahead.has(list[k])) ahead.set(list[k], fetchDay(list[k]));
    };
    try {
      for (let i = 0; i < list.length; i++) {
        if (this.stopRequested) {
          result.partial = `Stopped after ${i} of ${list.length} days.`;
          break;
        }
        want(i);
        const day = await ahead.get(list[i])!;
        ahead.delete(list[i]);
        const ctx = buildContext(day, index, this.d.cfg);
        let out;
        try {
          out = runStrategyDay(lp.mod!, ctx, lp.rec.config, opt);
        } catch (e) {
          throw new Error(`${list[i]}: ${errText(e)}`);
        }
        result.days.push({ date: list[i], trades: out.trades });
        result.skipped += out.skipped;
        bar.style.width = `${((i + 1) / list.length) * 100}%`;
        prog.textContent = `${i + 1} / ${list.length} days · ${result.days.reduce((s, x) => s + x.trades.length, 0)} trades`;
        if (i % 10 === 9) await new Promise((r) => setTimeout(r));
      }
    } catch (e) {
      result.partial = `Failed: ${errText(e)}`;
      if (!result.days.length) {
        this.running = false;
        return this.showForm(result.partial);
      }
    }
    this.running = false;
    if (result.days.length) result.to = result.days[result.days.length - 1].date;
    await this.saveResult(result);
    this.setActive(result.id);
    this.d.showDock();
    this.showResults(result);
  }

  private showResults(r: Result) {
    const { curve, ledger, summary: s } = this.sum(r);
    const tz = this.d.cfg.displayTimeZone;
    const nyTz = this.d.cfg.timeZone;
    const pct = s.deposited ? (s.net / s.deposited) * 100 : 0;
    const rows = ledger.map(({ trade: t, deposit, balance }) => {
      const res = t.reason === "target" ? "pos" : t.reason === "stop" ? "neg" : "";
      return `<tr data-date="${t.date}" title="Open ${t.date} on the chart · NY ${fmtTime(t.entryTime, nyTz)} → ${fmtTime(t.exitTime, nyTz)}">
        <td>${t.date}</td><td><span class="bt-side">${t.side === "long" ? "▲ Long" : "▼ Short"}</span></td><td>${esc(t.label)}</td>
        <td>${fmtTime(t.entryTime, tz)} → ${fmtTime(t.exitTime, tz)}</td><td>${fmtPrice(t.entry)}</td><td>${fmtPrice(t.exit)}</td>
        <td><span class="bt-res ${res}">${t.reason}</span></td><td class="num ${cls(t.r)}">${rFmt(t.r)}</td><td class="num ${cls(t.pnl)}">${usd(t.pnl, true)}</td>
        <td class="num">${deposit ? `<span class="bt-dep">+${usd(deposit)}</span>` : ""}</td><td class="num">${usd(balance)}</td></tr>`;
    });
    const tile = (label: string, value: string, sub = "") => `<div class="bt-tile"><span>${label}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;
    const notes = [
      r.partial,
      s.overMargin ? `${s.overMargin} trade${s.overMargin > 1 ? "s" : ""} needed more margin than the balance at the time (1:${r.leverage}); they are counted anyway.` : "",
      r.skipped ? `${r.skipped} signal${r.skipped > 1 ? "s were" : " was"} skipped (a trade was already open, or the stop/target was on the wrong side).` : "",
    ].filter(Boolean);
    this.modal.innerHTML = `
      <div class="modal-head"><span>${esc(r.strategyName)} · ${r.from} → ${r.to}</span><button class="icon" data-act="close" title="Close (Esc)">${CLOSE_ICON}</button></div>
      <div class="bt-sub">${r.days.length} days · capital ${usd(r.capital)} per deposit · risk ${usd(r.risk)} per trade · $${r.pointValue}/point · tested ${stamp(r.ranAt)}</div>
      <div class="bt-hero">
        <span>Final balance</span><b>${usd(s.final)}</b>
        <em class="${cls(s.net)}">${usd(s.net, true)} net (${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(1)}% of ${usd(s.deposited)} deposited)</em>
      </div>
      <div class="bt-tiles">
        ${tile("Deposited", usd(s.deposited), s.topUps ? `${usd(s.capital)} + ${s.topUps} top-up${s.topUps > 1 ? "s" : ""}` : "no top-ups")}
        ${tile("Trades", String(s.trades), `${s.wins} won · ${s.losses} lost`)}
        ${tile("Win rate", `${s.winRate.toFixed(1)}%`)}
        ${tile("Total R", rFmt(s.totalR), `avg ${rFmt(s.avgR)} / trade`)}
        ${tile("Profit factor", Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "∞")}
        ${tile("Max drawdown", usd(s.maxDd), `${(s.maxDd / r.risk).toFixed(1)}R, net of deposits`)}
      </div>
      <div class="bt-chart-head">
        <span class="bt-legend"><i class="sw bal"></i>Balance <i class="sw dep"></i>Deposited <small>(end of each day)</small></span>
        <span id="btHover" class="bt-hover"></span>
      </div>
      <div id="btEquity" class="bt-equity"></div>
      ${notes.length ? `<div class="bt-notes">${notes.map((n) => `<div>${esc(n)}</div>`).join("")}</div>` : ""}
      <div class="bt-table-wrap">${
        ledger.length
          ? `<table class="bt-table"><thead><tr><th>Date</th><th>Side</th><th>Setup</th><th>Time (IST)</th><th>Entry</th><th>Exit</th><th>Exit by</th><th class="num">R</th><th class="num">P&amp;L</th><th class="num">Top-up</th><th class="num">Balance</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
          : `<p class="hint">No trades in this range.</p>`
      }</div>
      <div class="modal-foot">
        <span class="hint">Click a trade to open its day on the chart.</span>
        <button data-act="csv">Download CSV</button>
        <button class="primary" data-act="again">New backtest</button>
      </div>`;
    this.modal.querySelector("[data-act=close]")!.addEventListener("click", () => this.close());
    this.modal.querySelector("[data-act=again]")!.addEventListener("click", () => this.showForm());
    this.modal.querySelector("[data-act=csv]")!.addEventListener("click", () => downloadCsv(r, this.sum(r)));
    this.modal.querySelectorAll<HTMLTableRowElement>("tr[data-date]").forEach((tr) =>
      tr.addEventListener("click", () => {
        this.close();
        this.d.goTo(tr.dataset.date!);
      })
    );
    this.drawEquity(curve);
  }

  private drawEquity(curve: DayPoint[]) {
    this.equity?.remove();
    const el = this.modal.querySelector<HTMLElement>("#btEquity")!;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { color: "#ffffff" }, textColor: "#6b7280", fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: "#f1f3f6" } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.08 } },
      timeScale: { borderVisible: false },
      localization: { priceFormatter: (p: number) => usd(p) },
      crosshair: { mode: 0, vertLine: { labelVisible: true }, horzLine: { labelVisible: true } },
      handleScroll: false,
      handleScale: false,
    });
    this.equity = chart;
    const deposited = chart.addSeries(LineSeries, { color: "#9ca3af", lineWidth: 1, lineStyle: LwLineStyle.Dashed, lineType: LineType.WithSteps, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    deposited.setData(curve.map((p) => ({ time: p.date as Time, value: p.deposited })));
    const balance = chart.addSeries(LineSeries, { color: "#1c1c1e", lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerRadius: 4 });
    balance.setData(curve.map((p) => ({ time: p.date as Time, value: p.balance })));
    chart.timeScale().fitContent();
    const hover = this.modal.querySelector<HTMLElement>("#btHover")!;
    const byDate = new Map(curve.map((p) => [p.date, p]));
    const keyOf = (t: any) => (typeof t === "string" ? t : typeof t === "object" ? `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}` : new Date(t * 1000).toISOString().slice(0, 10));
    const showPoint = (p?: DayPoint) => {
      hover.innerHTML = p ? `${p.date} · balance <b>${usd(p.balance)}</b> · deposited ${usd(p.deposited)} · day ${usd(p.pnl, true)} · ${p.trades} trade${p.trades === 1 ? "" : "s"}` : "";
    };
    chart.subscribeCrosshairMove((param) => showPoint(param.time ? byDate.get(keyOf(param.time)) : curve[curve.length - 1]));
    chart.subscribeClick((param) => {
      if (!param.time) return;
      const key = keyOf(param.time);
      if (byDate.has(key)) {
        this.close();
        this.d.goTo(key);
      }
    });
    showPoint(curve[curve.length - 1]);
  }
}

function loadLastInputs(): { strategyId?: string; from?: string; to?: string; capital?: number; risk?: number } {
  try {
    return JSON.parse(localStorage.getItem(INPUTS_KEY) || "{}");
  } catch {
    return {};
  }
}

function downloadCsv(r: Result, sum: { ledger: ReturnType<typeof summarise>["ledger"]; summary: Summary }) {
  const head = ["date", "side", "setup", "entry_time_utc", "entry", "stop", "target", "exit_time_utc", "exit", "exit_reason", "size", "risk_usd", "r", "pnl_usd", "deposit_usd", "balance_usd"];
  const lines = [head.join(",")];
  for (const { trade: t, deposit, balance } of sum.ledger) {
    lines.push(
      [t.date, t.side, JSON.stringify(t.label), new Date(t.entryTime).toISOString(), t.entry, t.stop, t.target, new Date(t.exitTime).toISOString(), t.exit, t.reason, t.size.toFixed(4), t.riskUsd, t.r.toFixed(3), t.pnl.toFixed(2), deposit.toFixed(2), balance.toFixed(2)].join(",")
    );
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/csv" }));
  a.download = `backtest_${r.strategyName.replace(/\W+/g, "_")}_${r.from}_${r.to}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
