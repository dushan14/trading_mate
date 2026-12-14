import { buildPdf, pdfPage, type PdfPage } from "./pdf";
import { createChart, CandlestickSeries, LineSeries, LineStyle as LwLineStyle, type IChartApi, type ISeriesApi, type UTCTimestamp, type Time } from "lightweight-charts";
import appConfig from "../app.config.json";
import boxRangeKitConfig from "../pine/indicator/box_range_kit/config.json";
import indicator from "../pine/indicator/box_range_kit/box_range_kit";
import type { Bar, IndicatorOutput, LineStyle } from "../lib/types";
import { fmtTime, wallClock, zoned } from "../lib/time";
import { buildContext, type DayFile, type IndexFile } from "../lib/context";
import { Overlay, fmtPrice } from "./overlay";
import { OrderTool, type TradingSettings } from "./orders";
import { initSync } from "./sync";
import { StrategyUI } from "./strategy";
import { runPlugin } from "../lib/plugin";
import { clearConfig, deleteRecord, errText, pickConfig, pickNew, reload, restorePlugins, saveRecord, canKeepHandles, type LoadedPlugin } from "./plugins";
import "./style.css";

/** App settings (time zones, view, export) plus the Box Range Kit settings, as one object. */
const cfg: any = { ...appConfig, ...boxRangeKitConfig };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ── Pages ──────────────────────────────────────────────────────────────
// The path says which page is open: /chart/#YYYY-MM-DD, /backtests, /journal.
// Anything else (e.g. "/") opens the chart. The Vite dev server answers every
// path with index.html, so these URLs can be reloaded and bookmarked.
type Page = "chart" | "backtests" | "journal";
const PAGES: Record<Page, string> = { chart: "pageChart", backtests: "pageBacktests", journal: "pageJournal" };
const pageFromPath = (path: string): Page => (path.startsWith("/backtests") ? "backtests" : path.startsWith("/journal") ? "journal" : "chart");
let page: Page = pageFromPath(location.pathname);
const urlFor = (p: Page, date = current) => (p === "chart" ? `/chart/${date ? `#${date}` : ""}` : `/${p}`);

/** Shows a page. `push` adds a browser-history entry (nav clicks); otherwise the URL is replaced. */
function showPage(p: Page, push: boolean, date?: string) {
  page = p;
  const url = urlFor(p, date ?? current);
  if (location.pathname + location.hash !== url) {
    if (push) history.pushState(null, "", url);
    else history.replaceState(null, "", url);
  }
  for (const [k, id] of Object.entries(PAGES)) $(id).hidden = k !== p;
  document.querySelectorAll<HTMLElement>(".rail-item[data-page]").forEach((a) => a.classList.toggle("active", a.dataset.page === p));
  // The rail's bottom group holds the open page's own actions.
  document.querySelectorAll<HTMLElement>(".rail-foot[data-page]").forEach((f) => (f.hidden = f.dataset.page !== p));
}
document.querySelectorAll<HTMLAnchorElement>(".rail-item[data-page]").forEach((a) =>
  a.addEventListener("click", (e) => {
    e.preventDefault();
    if (!a.classList.contains("disabled")) showPage(a.dataset.page as Page, true);
  })
);
window.addEventListener("popstate", () => {
  showPage(pageFromPath(location.pathname), false);
  const d = location.hash.slice(1);
  if (page === "chart" && d && d !== current && dates.includes(d)) render(d);
});

// ── State ──────────────────────────────────────────────────────────────
let index: IndexFile;
let dates: string[] = [];
let current = "";
const prefs = loadPrefs();
const dayCache = new Map<string, DayFile>();
/** Indicators loaded from disk (see src/plugins.ts). */
let plugins: LoadedPlugin[] = [];
/** Errors from running a loaded indicator on the current day, by plugin id. */
const runErrors = new Map<string, string>();

const BUILTIN = "builtin";
/** One indicator's output for the current day. */
type Run = { id: string; name: string; out: IndicatorOutput };
/** Key for hiding a group. Built-in groups keep their plain name (older saved prefs). */
const hideKey = (runId: string, group: string) => (runId === BUILTIN ? group : `${runId}/${group}`);
const isHidden = (runId: string, group: string) => prefs.hidden.includes(hideKey(runId, group));
const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

type Prefs = { context: boolean; hidden: string[]; legend: boolean; builtin: boolean; overlay: boolean };
function loadPrefs(): Prefs {
  const defaults: Prefs = { context: true, hidden: [], legend: true, builtin: true, overlay: true };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem("brk-prefs") || "{}") };
  } catch {
    return defaults;
  }
}
function savePrefs() {
  try {
    localStorage.setItem("brk-prefs", JSON.stringify(prefs));
  } catch {}
}

// ── Chart ──────────────────────────────────────────────────────────────
const chartEl = $("chart");
const chart: IChartApi = createChart(chartEl, {
  autoSize: true,
  // No logo on the chart: the attribution Lightweight Charts asks for is the
  // "Charts by TradingView" link in the settings popup's footer.
  layout: { background: { color: "#ffffff" }, textColor: "#333", fontSize: 12, attributionLogo: false },
  grid: { vertLines: { visible: false }, horzLines: { visible: false } },
  rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.05 } },
  timeScale: {
    borderVisible: false,
    rightOffset: 40,
    tickMarkFormatter: (t: Time) => fmtTime((t as number) * 1000, cfg.displayTimeZone),
  },
  localization: {
    timeFormatter: (t: Time) => {
      const ms = (t as number) * 1000;
      return `IST ${fmtTime(ms, cfg.displayTimeZone)}  ·  NY ${fmtTime(ms, cfg.timeZone)}`;
    },
    priceFormatter: (p: number) => fmtPrice(p),
  },
  crosshair: { mode: 0 },
});
const candles: ISeriesApi<"Candlestick"> = chart.addSeries(CandlestickSeries, {
  upColor: "#73A4F8",
  downColor: "#FA8A92",
  borderVisible: true,
  borderUpColor: "#3179F5",
  borderDownColor: "#F7525F",
  wickUpColor: "#3179F5",
  wickDownColor: "#F7525F",
  priceLineVisible: false,
  lastValueVisible: false,
});
const overlay = new Overlay();
candles.attachPrimitive(overlay);
/** Long / short position previews (right-click the chart). */
const orders = new OrderTool(chart, chartEl, overlay, document.querySelector<HTMLElement>(".stage")!, $("dock"), (t) => `${fmtTime(t, cfg.displayTimeZone)} IST`);
let ordersDate = "";
// Bottom panel tabs: Orders (order previews) and Backtests (saved strategy runs).
const dockEl = $("dock");
function setDockTab(tab: string, open = false) {
  try {
    localStorage.setItem("brk-dock-tab", tab);
  } catch {}
  dockEl.querySelectorAll<HTMLElement>("[data-for]").forEach((el) => (el.hidden = el.dataset.for !== tab));
  dockEl.querySelectorAll<HTMLElement>(".dock-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  if (open && dockEl.classList.contains("collapsed")) dockEl.querySelector<HTMLElement>(".dock-toggle")!.click();
}
dockEl.querySelectorAll<HTMLElement>(".dock-tab").forEach((b) => b.addEventListener("click", () => setDockTab(b.dataset.tab!, true)));
// Drag the panel's top edge to change its height (remembered between visits).
{
  const MIN_H = 80;
  const maxH = () => Math.max(MIN_H, window.innerHeight - 260);
  const setH = (h: number) => {
    const v = Math.round(Math.min(maxH(), Math.max(MIN_H, h)));
    dockEl.style.setProperty("--dock-h", `${v}px`);
    return v;
  };
  const saved = Number(localStorage.getItem("brk-dock-h"));
  if (saved > 0) setH(saved);
  let drag: { y: number; h: number } | null = null;
  dockEl.querySelector<HTMLElement>(".dock-resize")!.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const body = dockEl.querySelector<HTMLElement>(".dock-body:not([hidden])")!;
    drag = { y: e.clientY, h: body.getBoundingClientRect().height };
    dockEl.classList.add("resizing");
    document.body.classList.add("dock-resizing");
  });
  window.addEventListener("mousemove", (e) => {
    if (drag) setH(drag.h + (drag.y - e.clientY));
  });
  window.addEventListener("mouseup", () => {
    if (!drag) return;
    drag = null;
    dockEl.classList.remove("resizing");
    document.body.classList.remove("dock-resizing");
    const h = parseInt(dockEl.style.getPropertyValue("--dock-h"));
    if (h) {
      try {
        localStorage.setItem("brk-dock-h", String(h));
      } catch {}
    }
  });
}
setDockTab(localStorage.getItem("brk-dock-tab") === "backtests" ? "backtests" : "orders");

/** Strategy backtests: Settings → Strategy, the toolbar button, and trades drawn on the chart. */
const strategy = new StrategyUI({
  overlay,
  panelList: $("stratList"),
  loadButton: $("loadStrat"),
  runButton: $("runStrat"),
  msg: $("stratMsg"),
  dayInfo: $("stratDay"),
  showToggle: $<HTMLInputElement>("stratShow"),
  dockBody: $("btDock"),
  dockCount: $("btCount"),
  showDock: () => setDockTab("backtests", true),
  savedBody: $("savedList"),
  showChart: (d) => {
    showPage("chart", true, d);
    goTo(d);
  },
  dates: () => dates,
  index: () => index,
  cfg,
  trading: () => orders.settings,
  // Trade rows and the balance line open a day: switch to the chart first.
  goTo: (d) => {
    showPage("chart", true, d);
    goTo(d);
  },
});
$("btOpen").addEventListener("click", () => strategy.open());
$("btDockRun").addEventListener("click", () => strategy.open());
let curveSeries: ISeriesApi<"Line">[] = [];

/**
 * Fits the whole day on screen: all candles across, and the price axis back
 * in auto-scale. Dragging the price axis switches auto-scale off, and it would
 * otherwise stay off, leaving the next day's candles out of view.
 */
function fitView() {
  chart.priceScale("right").applyOptions({ autoScale: true });
  chart.timeScale().fitContent();
}

/** Space for the collapse chevron left of the chart title, on screen only. */
const LEGEND_INDENT = 20;

const lwStyle = (s: LineStyle) => (s === "dashed" ? LwLineStyle.Dashed : s === "dotted" ? LwLineStyle.Dotted : LwLineStyle.Solid);

// ── Data ───────────────────────────────────────────────────────────────
async function loadDay(date: string): Promise<DayFile> {
  let d = dayCache.get(date);
  if (!d) {
    const res = await fetch(`/data/days/${date}.json`, { cache: "no-cache" });
    if (!res.ok) throw new Error(`No data for ${date}`);
    d = (await res.json()) as DayFile;
    dayCache.set(date, d);
    if (dayCache.size > 20) dayCache.delete(dayCache.keys().next().value!);
  }
  return d;
}

/** Bars to display: context minutes merged into N-minute candles, then 1-minute. */
function displayBars(bars: Bar[], viewStart: number, viewEnd: number, contextUntil: number): { bars: Bar[]; lengths: number[] } {
  const out: Bar[] = [];
  const lengths: number[] = [];
  const step = prefs.context ? cfg.view.contextMinutes * 60_000 : 60_000;
  let agg: Bar | null = null;
  let aggKey = -1;
  for (const b of bars) {
    if (b.t < viewStart || b.t >= viewEnd) continue;
    if (prefs.context && b.t < contextUntil && step > 60_000) {
      const key = Math.floor(b.t / step) * step;
      if (agg && key === aggKey) {
        agg.h = Math.max(agg.h, b.h);
        agg.l = Math.min(agg.l, b.l);
        agg.c = b.c;
        agg.v += b.v;
      } else {
        if (agg) {
          out.push(agg);
          lengths.push(step);
        }
        agg = { t: key, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v };
        aggKey = key;
      }
    } else {
      if (agg) {
        out.push(agg);
        lengths.push(step);
        agg = null;
      }
      out.push(b);
      lengths.push(60_000);
    }
  }
  if (agg) {
    out.push(agg);
    lengths.push(step);
  }
  return { bars: out, lengths };
}

function legendFor(runs: Run[]) {
  const seen = new Map<string, { name: string; color: string; style: LineStyle; width: number }>();
  const names: Record<string, string> = { Box: "Box H / L", VWAP: "Box VWAP", POC: "POC", Asia: "Asia H / L / M", London: "London H / L", "PDH/PDL": "PDH / PDL", "Older days": "PDH-1..3 / PDL", "PWH/PWL": "PWH / PWL" };
  for (const r of runs) {
    for (const l of r.out.lines) {
      const k = hideKey(r.id, l.group);
      if (!l.key || isHidden(r.id, l.group) || seen.has(k)) continue;
      seen.set(k, { name: (r.id === BUILTIN && names[l.group]) || l.group, color: l.color, style: "solid", width: Math.min(2, l.width) });
    }
    for (const c of r.out.curves) if (!isHidden(r.id, c.group)) seen.set(`${r.id}/curve/${c.id}`, { name: c.name, color: c.color, style: c.style, width: c.width });
  }
  return [...seen.values()];
}

/** Runs every switched-on indicator. A failing loaded indicator is skipped and its error shown. */
function runAll(ctx: ReturnType<typeof buildContext>): Run[] {
  const runs: Run[] = [];
  if (prefs.builtin) runs.push({ id: BUILTIN, name: "Box Range Kit", out: indicator(ctx, cfg) });
  runErrors.clear();
  for (const lp of plugins) {
    if (!lp.rec.enabled || !lp.mod) continue;
    try {
      runs.push({ id: lp.rec.id, name: lp.mod.name, out: runPlugin(lp.mod, ctx, lp.rec.config) });
    } catch (e) {
      runErrors.set(lp.rec.id, errText(e));
    }
  }
  return runs;
}

async function render(date: string) {
  current = date;
  // Each day is its own history entry (back / forward step through days).
  if (page === "chart" && location.hash.slice(1) !== date) location.hash = date;
  $<HTMLInputElement>("date").value = date;
  $("status").textContent = "Loading…";
  let day: DayFile;
  try {
    day = await loadDay(date);
  } catch (e) {
    $("status").textContent = String(e);
    return;
  }
  const ctx = buildContext(day, index, cfg);
  const runs = runAll(ctx);
  // The Overlay button (left nav) hides every indicator drawing at once.
  const visibleOf = <T extends { group: string }>(pick: (o: IndicatorOutput) => T[]) =>
    prefs.overlay ? runs.flatMap((r) => pick(r.out).filter((x) => !isHidden(r.id, x.group))) : [];
  const contextUntil = zoned(date, cfg.view.contextUntilNY, cfg.timeZone);
  const { bars, lengths } = displayBars(ctx.bars, ctx.viewStart, ctx.viewEnd, contextUntil);

  candles.setData(bars.map((b) => ({ time: (b.t / 1000) as UTCTimestamp, open: b.o, high: b.h, low: b.l, close: b.c })));

  for (const s of curveSeries) chart.removeSeries(s);
  curveSeries = [];
  const barTimes = new Set(bars.map((b) => b.t));
  for (const c of visibleOf((o) => o.curves)) {
    const s = chart.addSeries(LineSeries, { color: c.color, lineWidth: c.width as any, lineStyle: lwStyle(c.style), priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    // Only at candle times on the chart: extra times would stretch the time
    // axis (e.g. 1-minute points inside merged overnight candles).
    s.setData(c.points.filter((p) => barTimes.has(p.t)).map((p) => ({ time: (p.t / 1000) as UTCTimestamp, value: p.v })));
    curveSeries.push(s);
  }

  const w = wallClock(zoned(date, "12:00", cfg.timeZone), cfg.timeZone);
  overlay.set({
    lines: visibleOf((o) => o.lines),
    bands: visibleOf((o) => o.bands),
    areas: visibleOf((o) => o.areas),
    times: bars.map((b) => b.t),
    lengths,
    title: `${index.symbol.split(" ")[0]}  ·  ${w.weekday} ${date}`,
    subtitle: `IST ${fmtTime(ctx.viewStart, cfg.displayTimeZone)} → ${fmtTime(ctx.viewEnd, cfg.displayTimeZone)}   (NY ${fmtTime(ctx.viewStart, cfg.timeZone)} → ${fmtTime(ctx.viewEnd, cfg.timeZone)})   ·   solid = high, dashed = low, dotted = middle`,
    divider: prefs.context && cfg.view.contextMinutes > 1 ? { t: contextUntil, left: `${cfg.view.contextMinutes}m`, right: "1m" } : undefined,
    legend: legendFor(runs),
    showLegend: prefs.overlay,
    collapsed: !prefs.legend,
    indent: LEGEND_INDENT,
  });

  if (ordersDate !== date) {
    ordersDate = date;
    orders.load(date, ctx.bars);
  }
  strategy.setDay(date);
  fitView();
  renderLines(runs);
  renderIndicators();
  const i = dates.indexOf(date);
  $("status").textContent = `${i + 1} / ${dates.length}  ·  ${bars.length} candles`;
}

function renderLines(runs: Run[]) {
  const list = $("groups");
  list.innerHTML = "";
  if (!runs.length) list.innerHTML = `<p class="hint">No indicator is switched on.</p>`;
  for (const r of runs) {
    const out = r.out;
    if (runs.length > 1) {
      const h = document.createElement("div");
      h.className = "run-head";
      h.textContent = r.name;
      list.appendChild(h);
    }
    const groups = [...new Set([...out.lines.map((l) => l.group), ...out.bands.map((b) => b.group), ...out.areas.map((a) => a.group), ...out.curves.map((c) => c.group)])];
    for (const g of groups) {
      const items = out.lines.filter((l) => l.group === g && l.key);
      const color = items[0]?.color ?? out.curves.find((c) => c.group === g)?.color ?? out.bands.find((b) => b.group === g)?.color ?? out.areas.find((a) => a.group === g)?.color ?? "#999";
      const hidden = isHidden(r.id, g);
      const row = document.createElement("div");
      row.className = hidden ? "group off" : "group";
      row.innerHTML = `<label><input type="checkbox" ${hidden ? "" : "checked"}><span class="swatch" style="background:${esc(color)}"></span>${esc(g)}</label>`;
      for (const l of items) {
        const p = document.createElement("div");
        p.className = "price";
        p.innerHTML = `<span style="color:${esc(l.color)}">${esc(l.name)}</span><span>${fmtPrice(l.price)}</span>`;
        row.appendChild(p);
      }
      row.querySelector("input")!.addEventListener("change", (e) => {
        const on = (e.target as HTMLInputElement).checked;
        const k = hideKey(r.id, g);
        prefs.hidden = on ? prefs.hidden.filter((x) => x !== k) : [...prefs.hidden, k];
        savePrefs();
        render(current);
      });
      list.appendChild(row);
    }
  }
}

// ── Indicators panel ───────────────────────────────────────────────────
const EYE = {
  on: `<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>`,
  off: `<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>`,
};
const ICON = {
  reload: `<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" /></svg>`,
  config: `<svg viewBox="0 0 24 24"><path d="M9 4H7a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h2M15 4h2a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-2" /></svg>`,
  remove: `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>`,
};

function switchHtml(on: boolean) {
  return `<label class="switch" title="${on ? "Switch off" : "Switch on"}"><input type="checkbox" ${on ? "checked" : ""}><i></i></label>`;
}

function renderIndicators() {
  const list = $("indList");
  list.innerHTML = "";

  const builtin = document.createElement("div");
  builtin.className = "card ind";
  builtin.innerHTML = `<div class="ind-main"><div class="ind-name">Box Range Kit</div><div class="ind-sub">Built in · pine/indicator/box_range_kit/box_range_kit.ts</div></div>${switchHtml(prefs.builtin)}`;
  builtin.querySelector("input")!.addEventListener("change", (e) => {
    prefs.builtin = (e.target as HTMLInputElement).checked;
    savePrefs();
    render(current);
  });
  list.appendChild(builtin);

  for (const lp of plugins) {
    const card = document.createElement("div");
    const err = lp.error ?? runErrors.get(lp.rec.id);
    card.className = `card ind${err ? " has-err" : ""}${lp.rec.enabled ? "" : " off"}`;
    const name = lp.mod?.name ?? lp.rec.fileName;
    const sub = [lp.rec.fileName, lp.rec.configName ? `settings: ${lp.rec.configName}` : "no settings file"].join(" · ");
    card.innerHTML = `
      <div class="ind-main">
        <div class="ind-name">${esc(name)}</div>
        <div class="ind-sub">${esc(sub)}</div>
        ${err ? `<div class="ind-err">${esc(err)}</div>` : ""}
        <div class="ind-actions">
          <button class="icon sm" data-act="reload" title="Reload from disk${canKeepHandles() ? "" : " (asks for the file again)"}">${ICON.reload}</button>
          <button class="icon sm" data-act="config" title="${lp.rec.configName ? "Replace" : "Load"} settings JSON">${ICON.config}</button>
          ${lp.rec.configName ? `<button class="icon sm txt" data-act="noconfig" title="Use empty settings">clear</button>` : ""}
          <button class="icon sm" data-act="remove" title="Remove">${ICON.remove}</button>
        </div>
      </div>
      ${switchHtml(lp.rec.enabled)}`;
    card.querySelector<HTMLInputElement>(".switch input")!.addEventListener("change", async (e) => {
      lp.rec.enabled = (e.target as HTMLInputElement).checked;
      await saveRecord(lp.rec);
      render(current);
    });
    card.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((b) =>
      b.addEventListener("click", () =>
        guard(async () => {
          const act = b.dataset.act;
          if (act === "reload") await reload(lp);
          else if (act === "config") await pickConfig(lp);
          else if (act === "noconfig") await clearConfig(lp);
          else if (act === "remove") {
            if (!confirm(`Remove ${name}? The file on disk is not touched.`)) return;
            await deleteRecord(lp.rec.id);
            plugins = plugins.filter((x) => x !== lp);
            prefs.hidden = prefs.hidden.filter((k) => !k.startsWith(`${lp.rec.id}/`));
            savePrefs();
          }
          await refresh();
        })
      )
    );
    list.appendChild(card);
  }
}

/** Shows a short message under the Indicators list. */
function indMessage(text: string) {
  $("indMsg").textContent = text;
}
async function guard(fn: () => Promise<void>) {
  indMessage("");
  try {
    await fn();
  } catch (e) {
    indMessage(errText(e));
  }
}
async function refresh() {
  if (current) await render(current);
  else renderIndicators();
}

$("loadInd").addEventListener("click", () =>
  guard(async () => {
    const added = await pickNew();
    plugins.push(...added.filter((p) => p.mod));
    const failed = added.filter((p) => p.error);
    if (failed.length) indMessage(failed.map((p) => `${p.rec.fileName}: ${p.error}`).join("\n"));
    await refresh();
  })
);

// ── Trading settings (order previews) ──────────────────────────────────
const tradeFields: [keyof TradingSettings, string][] = [
  ["capital", "tsCapital"],
  ["leverage", "tsLeverage"],
  ["contractSize", "tsSize"],
  ["pointValue", "tsPoint"],
];
for (const [key, id] of tradeFields) {
  const inp = $<HTMLInputElement>(id);
  inp.value = String(orders.settings[key]);
  inp.addEventListener("change", () => {
    const v = parseFloat(inp.value);
    if (Number.isFinite(v) && v > 0) orders.saveSettings({ [key]: v });
    else inp.value = String(orders.settings[key]);
  });
}
// Top bar: fit the whole day on screen. Left nav bottom: show / hide the indicator overlay.
$("fit").addEventListener("click", fitView);
function syncOverlayButton() {
  const b = $("overlayToggle");
  b.classList.toggle("off", !prefs.overlay);
  b.title = prefs.overlay ? "Hide indicator overlay (H)" : "Show indicator overlay (H)";
  b.innerHTML = `${prefs.overlay ? EYE.on : EYE.off}<span>Overlay</span>`;
}
function toggleOverlay() {
  prefs.overlay = !prefs.overlay;
  savePrefs();
  syncOverlayButton();
  render(current);
}
$("overlayToggle").addEventListener("click", toggleOverlay);
syncOverlayButton();

// New previews appear just below the Long / Short buttons.
$("placeLong").addEventListener("click", () => orders.placeBelow("long", $("placeLong").parentElement!));
$("placeShort").addEventListener("click", () => orders.placeBelow("short", $("placeLong").parentElement!));

// ── Navigation ─────────────────────────────────────────────────────────
function step(n: number) {
  const i = dates.indexOf(current);
  const j = Math.min(dates.length - 1, Math.max(0, i + n));
  if (j !== i) render(dates[j]);
}
function goTo(date: string) {
  const d = dates.find((x) => x >= date) ?? dates[dates.length - 1];
  render(d);
}

$("prev").addEventListener("click", () => step(-1));
$("next").addEventListener("click", () => step(1));
$<HTMLInputElement>("date").addEventListener("change", (e) => goTo((e.target as HTMLInputElement).value));
$<HTMLInputElement>("context").addEventListener("change", (e) => {
  prefs.context = (e.target as HTMLInputElement).checked;
  savePrefs();
  render(current);
});
/** Expands or collapses the title / colour-key box (chevron on it, or the Display switch). */
function setLegend(open: boolean) {
  prefs.legend = open;
  savePrefs();
  $<HTMLInputElement>("legend").checked = open;
  const b = $("legendToggle");
  b.classList.toggle("collapsed", !open);
  b.title = open ? "Collapse title and colour key" : "Expand title and colour key";
  if (overlay.data) overlay.set({ ...overlay.data, collapsed: !open });
}
$<HTMLInputElement>("legend").addEventListener("change", (e) => setLegend((e.target as HTMLInputElement).checked));
$("legendToggle").addEventListener("click", () => setLegend(!prefs.legend));
setLegend(prefs.legend);
// Settings popup (left nav → Settings): one tab per section, last tab remembered.
const settingsBack = $("settingsBack");
function setSettingsTab(tab: string) {
  try {
    localStorage.setItem("brk-settings-tab", tab);
  } catch {}
  settingsBack.querySelectorAll<HTMLElement>(".set-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  settingsBack.querySelectorAll<HTMLElement>(".set-pane").forEach((p) => (p.hidden = p.dataset.tab !== tab));
}
function setSettings(open: boolean) {
  settingsBack.hidden = !open;
  $("settingsOpen").classList.toggle("open", open);
}
settingsBack.querySelectorAll<HTMLElement>(".set-tab").forEach((b) => b.addEventListener("click", () => setSettingsTab(b.dataset.tab!)));
setSettingsTab(localStorage.getItem("brk-settings-tab") || "indicators");
$("settingsOpen").addEventListener("click", () => setSettings(settingsBack.hidden !== false));
$("settingsClose").addEventListener("click", () => setSettings(false));
settingsBack.addEventListener("mousedown", (e) => {
  if (e.target === settingsBack) setSettings(false);
});
// Esc closes settings, unless the backtest popup is open on top of it (that one closes first).
// Capture phase: runs before the backtest popup's own Esc handler hides it.
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Escape" && !document.querySelector(".modal-back.bt-back:not([hidden])")) setSettings(false);
  },
  true
);
// Refit whenever the chart area changes width (window resized).
let stageWidth = 0;
new ResizeObserver(([entry]) => {
  const w = Math.round(entry.contentRect.width);
  if (w === stageWidth) return;
  stageWidth = w;
  requestAnimationFrame(() => chart.timeScale().fitContent());
}).observe(document.querySelector(".stage")!);

// Date-range export popover above the screenshot button.
const rangePop = $("rangePop");
function setRangePop(open: boolean) {
  rangePop.hidden = !open;
  $("rangeToggle").classList.toggle("open", open);
}
$("rangeToggle").addEventListener("click", (e) => {
  e.stopPropagation();
  setRangePop(rangePop.hidden !== false);
});
rangePop.addEventListener("click", (e) => e.stopPropagation());
document.addEventListener("click", () => setRangePop(false));

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") setRangePop(false);
  const el = e.target as HTMLElement;
  if ((el.tagName === "INPUT" && (el as HTMLInputElement).type !== "checkbox") || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return;
  if (page !== "chart") return;
  if (e.key === "ArrowLeft") step(-1);
  else if (e.key === "ArrowRight") step(1);
  else if (e.key === "f") fitView();
  else if (e.key === "h") toggleOverlay();
});
window.addEventListener("hashchange", () => {
  if (page !== "chart") return;
  const d = location.hash.slice(1);
  if (d && d !== current && dates.includes(d)) render(d);
});

// ── Export ─────────────────────────────────────────────────────────────
async function frame() {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

async function snapshotCanvas(): Promise<HTMLCanvasElement> {
  const { width, height } = cfg.export;
  // No on-screen chevron in the PNG, so no gap left for it.
  if (overlay.data) overlay.set({ ...overlay.data, indent: 0 });
  chartEl.classList.add("exporting");
  chartEl.style.width = `${width}px`;
  chartEl.style.height = `${height}px`;
  chart.applyOptions({ autoSize: false, width, height });
  chart.timeScale().fitContent();
  await frame();
  const shot = chart.takeScreenshot(true, false);
  chartEl.classList.remove("exporting");
  if (overlay.data) overlay.set({ ...overlay.data, indent: LEGEND_INDENT });
  chartEl.style.width = chartEl.style.height = "";
  chart.applyOptions({ autoSize: true });
  await frame();
  chart.timeScale().fitContent();
  // takeScreenshot works in device pixels (2× on Retina screens). Scale it
  // to exactly the configured size; downscaling from 2× keeps lines smooth.
  let canvas = shot;
  if (shot.width !== width || shot.height !== height) {
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext("2d")!;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(shot, 0, 0, width, height);
  }
  return canvas;
}

const toPng = (canvas: HTMLCanvasElement) => new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/png"));
async function snapshot(): Promise<Blob> {
  return toPng(await snapshotCanvas());
}

function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

$("export").addEventListener("click", async () => {
  download(await snapshot(), `${current}.png`);
});

$("exportRange").addEventListener("click", async () => {
  const from = $<HTMLInputElement>("from").value || dates[0];
  const to = $<HTMLInputElement>("to").value || dates[dates.length - 1];
  const list = dates.filter((d) => d >= from && d <= to);
  if (!list.length) return;
  setRangePop(false);
  // Chrome/Edge: pick a folder once and write every PNG into it.
  let dir: any = null;
  if ("showDirectoryPicker" in window) {
    try {
      dir = await (window as any).showDirectoryPicker({ mode: "readwrite" });
    } catch {
      return;
    }
  }
  const save = async (blob: Blob, name: string) => {
    if (dir) {
      const fh = await dir.getFileHandle(name, { create: true });
      const ws = await fh.createWritable();
      await ws.write(blob);
      await ws.close();
    } else download(blob, name);
  };
  const back = current;
  // Every PNG also becomes one page of a PDF, at the image's own size.
  const pages: PdfPage[] = [];
  for (let i = 0; i < list.length; i++) {
    await render(list[i]);
    await frame();
    const canvas = await snapshotCanvas();
    await save(await toPng(canvas), `${list[i]}.png`);
    pages.push(await pdfPage(canvas));
    $("status").textContent = `Exported ${i + 1} / ${list.length}`;
  }
  await render(back);
  const pdfName = list.length > 1 ? `${list[0]}_to_${list[list.length - 1]}.pdf` : `${list[0]}.pdf`;
  await save(buildPdf(pages), pdfName);
  $("status").textContent = `Exported ${list.length} days + ${pdfName}`;
});

// ── Start ──────────────────────────────────────────────────────────────
(async () => {
  showPage(page, false, location.hash.slice(1) || undefined);
  renderIndicators();
  // Saved indicators come back in the background; the chart doesn't wait for them.
  restorePlugins().then(async (restored) => {
    plugins = [...restored, ...plugins.filter((p) => !restored.some((r) => r.rec.id === p.rec.id))];
    await refresh();
  });
  $<HTMLInputElement>("context").checked = prefs.context;
  $<HTMLInputElement>("legend").checked = prefs.legend;
  $("contextLabel").textContent = `Overnight (Asia + London) in ${cfg.view.contextMinutes}m candles`;
  if (!(await loadIndex())) return;
  const want = location.hash.slice(1);
  render(dates.includes(want) ? want : dates[dates.length - 1]);
})();

/** Reads data/index.json into `index` and `dates`. False if there is no data yet. */
async function loadIndex(): Promise<boolean> {
  const res = await fetch("/data/index.json", { cache: "no-store" });
  if (!res.ok) {
    $("status").textContent = "No data yet: use Sync (bottom of the left nav) to download it.";
    return false;
  }
  index = (await res.json()) as IndexFile;
  // Weekend dates never become trading days; keep only Mon–Fri.
  dates = index.days.map((d) => d.key).filter((d) => {
    const dow = new Date(d + "T12:00:00Z").getUTCDay();
    return dow >= 1 && dow <= 5;
  });
  const dateInput = $<HTMLInputElement>("date");
  dateInput.min = $<HTMLInputElement>("from").min = $<HTMLInputElement>("to").min = dates[0];
  dateInput.max = $<HTMLInputElement>("from").max = $<HTMLInputElement>("to").max = dates[dates.length - 1];
  return true;
}

// After a sync: new day list, fresh day files. Stay on the current day, or
// follow the newest day if that's where we were.
initSync(async () => {
  const wasLast = !current || current === dates[dates.length - 1];
  if (!(await loadIndex())) return;
  dayCache.clear();
  ordersDate = "";
  render(wasLast || !dates.includes(current) ? dates[dates.length - 1] : current);
});

// Expose for scripted checks.
(window as any).brk = { render, snapshot, get current() { return current; }, get plugins() { return plugins; } };
