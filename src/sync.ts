// The Sync button at the bottom of the left nav: shows what this PC has, downloads new days
// (or older ones) through the dev server (vite.config.ts → scripts/sync.ts),
// then tells the app to reload its day list.

type Cursor = { from: string; to: string };
type Status = {
  type: "status" | "error";
  cursor: Cursor | null;
  inferred: boolean;
  today: string;
  chart: { days: number; first: string; last: string } | null;
  sample: boolean;
  running: boolean;
  text?: string;
};
type Line = { type: string; text?: string; done?: number; total?: number; phase?: string; cursor?: Cursor; stopped?: boolean };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY) + 1;
const nice = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function initSync(onSynced: () => Promise<void>) {
  const pop = $("syncPop");
  const btn = $("syncToggle");
  const info = $("syncInfo");
  const runBtn = $<HTMLButtonElement>("syncRun");
  const startRow = $("syncStartRow");
  const startInp = $<HTMLInputElement>("syncStart");
  const olderBox = $<HTMLDetailsElement>("syncOlderBox");
  const olderInp = $<HTMLInputElement>("syncOlderDate");
  const olderBtn = $<HTMLButtonElement>("syncOlder");
  const olderHint = $("syncOlderHint");
  const prog = $("syncProgress");
  const bar = prog.querySelector<HTMLElement>(".bar i")!;
  const progText = $("syncText");
  const stopBtn = $<HTMLButtonElement>("syncStop");
  const msg = $("syncMsg");

  let status: Status | null = null;
  let abort: AbortController | null = null;

  function setOpen(open: boolean) {
    pop.hidden = !open;
    btn.classList.toggle("open", open);
    if (open && !abort) refresh();
  }
  // One click = sync: open the popup (for progress) and start downloading new
  // days, then rebuild the chart days. Clicking again while it runs (or once
  // it's done) just toggles the popup. With nothing synced yet it stays open
  // so a start date can be picked first.
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (pop.hidden === false) return setOpen(false);
    pop.hidden = false;
    btn.classList.add("open");
    if (abort) return;
    await refresh();
    if (status?.type === "status" && status.cursor && !status.running && !abort) run({ mode: "new" });
  });
  pop.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => setOpen(false));
  document.addEventListener("keydown", (e) => e.key === "Escape" && setOpen(false));

  async function refresh() {
    msg.textContent = "";
    info.innerHTML = `<p class="hint">Checking…</p>`;
    try {
      const res = await fetch("/api/sync/status");
      if (!res.ok) throw new Error();
      status = (await res.json()) as Status;
    } catch {
      status = null;
      info.innerHTML = `<p class="sync-err">Sync needs the dev server: run <code>pnpm dev</code>.</p>`;
      runBtn.disabled = olderBtn.disabled = true;
      return;
    }
    if (status.type === "error") {
      info.innerHTML = `<p class="sync-err">${status.text}</p>`;
      return;
    }
    render();
  }

  function render() {
    const s = status!;
    const c = s.cursor;
    const yesterday = addDays(s.today, -1);
    const rows: string[] = [];
    if (c) {
      rows.push(`<div class="sync-row"><span>On this PC</span><b>${nice(c.from)} → ${nice(c.to)}</b></div>`);
      const pending = c.to < yesterday ? daysBetween(addDays(c.to, 1), yesterday) : 0;
      rows.push(
        `<div class="sync-row"><span>Next sync</span><b>${pending ? `${nice(addDays(c.to, 1))} → ${nice(s.today)}` : `${nice(s.today)} only`}</b></div>`,
        `<p class="hint">${pending ? `${pending} finished day${pending === 1 ? "" : "s"} to fetch, plus today so far.` : "Up to date. Syncing refreshes today so far."}${s.inferred ? " Range worked out from the files already downloaded." : ""}</p>`
      );
    } else {
      rows.push(`<p class="hint">Nothing synced on this PC yet. Pick the first day to download; it fetches from there up to today.</p>`);
    }
    if (s.chart) rows.push(`<div class="sync-row"><span>Chart days</span><b>${s.chart.days} · ${nice(s.chart.first)} → ${nice(s.chart.last)}</b></div>`);
    if (s.sample) rows.push(`<p class="sync-err">data/raw/sample.csv is made-up data and is still mixed in. Delete it once real data is here.</p>`);
    info.innerHTML = rows.join("");

    startRow.hidden = !!c;
    if (!c && !startInp.value) startInp.value = addDays(s.today, -730);
    startInp.max = s.today;
    runBtn.textContent = c ? "Sync new days" : "Start sync";
    olderBox.hidden = !c;
    if (c) {
      olderInp.max = addDays(c.from, -1);
      if (!olderInp.value || olderInp.value >= c.from) olderInp.value = addDays(c.from, -365);
      olderHint.innerHTML = `Downloads from the date below up to ${nice(addDays(c.from, -1))}, the day before what this PC has, and moves the start back to it.`;
    }
    runBtn.disabled = olderBtn.disabled = !!abort || s.running;
    if (s.running && !abort) msg.textContent = "A sync is already running (another tab or the terminal).";
  }

  async function run(params: Record<string, string>) {
    abort = new AbortController();
    msg.textContent = "";
    runBtn.disabled = olderBtn.disabled = true;
    btn.classList.add("busy");
    prog.hidden = false;
    bar.style.width = "0%";
    progText.textContent = "Starting…";
    let last: Line | null = null;
    try {
      const res = await fetch(`/api/sync/run?${new URLSearchParams(params)}`, { method: "POST", signal: abort.signal });
      if (!res.body) throw new Error(`Sync failed (${res.status})`);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const m = JSON.parse(line) as Line;
          if (m.type === "progress") {
            const pct = m.phase === "build" ? 100 : m.total ? (100 * m.done!) / m.total : 100;
            bar.style.width = `${pct}%`;
            progText.textContent = m.phase === "build" ? m.text! : `${m.done} / ${m.total} · ${m.text}`;
          } else if (m.type === "log") progText.textContent = m.text!;
          if (m.type === "done" || m.type === "error") last = m;
        }
      }
      if (!last) throw new Error("Sync ended without a result.");
      if (last.type === "error") throw new Error(last.text);
      msg.textContent = last.text!;
      await onSynced();
    } catch (e) {
      if ((e as Error).name === "AbortError") {
        // The server finishes the days in flight and rebuilds; wait for it.
        progText.textContent = "Stopping after the days in flight…";
        for (let i = 0; i < 120; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          const s = await fetch("/api/sync/status").then((r) => r.json()).catch(() => null);
          if (s && !s.running) break;
        }
        await onSynced();
        last = { type: "done", text: "Stopped. Every day fetched so far is kept; Sync again to carry on." };
      } else msg.innerHTML = `<span class="sync-err">${(e as Error).message}</span>`;
    } finally {
      abort = null;
      btn.classList.remove("busy");
      prog.hidden = true;
      await refresh();
      if (last?.type === "done") msg.textContent = last.text!;
    }
  }

  runBtn.addEventListener("click", () => run(status?.cursor ? { mode: "new" } : { mode: "new", start: startInp.value }));
  olderBtn.addEventListener("click", () => {
    if (!olderInp.value) return;
    run({ mode: "older", date: olderInp.value });
  });
  stopBtn.addEventListener("click", () => abort?.abort());
}
