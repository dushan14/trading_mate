// Indicators loaded from disk while the app runs.
//
// A pick takes one .js file (an ES module) and, optionally, a .json settings
// file with it. The source and settings are kept in IndexedDB, so loaded
// indicators come back after a page reload. In Chrome/Edge the file handles
// are kept too, so "Reload" re-reads the same file without picking it again.

import { fromModule, type PluginModule } from "../lib/plugin";

export interface PluginRecord {
  id: string;
  fileName: string;
  source: string;
  configName?: string;
  config: any;
  enabled: boolean;
  /** FileSystemFileHandle (Chrome/Edge only). */
  handle?: any;
  configHandle?: any;
}

export interface LoadedPlugin {
  rec: PluginRecord;
  mod?: PluginModule;
  /** Load or run error, shown in the panel. */
  error?: string;
}

// ── IndexedDB ──────────────────────────────────────────────────────────
const DB = "trading-mate";
const STORE = "indicators";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function saveRecord(rec: PluginRecord) {
  try {
    await tx("readwrite", (s) => s.put(rec));
  } catch {
    // Some browsers can't store file handles; keep everything else.
    await tx("readwrite", (s) => s.put({ ...rec, handle: undefined, configHandle: undefined }));
  }
}
export const deleteRecord = (id: string) => tx("readwrite", (s) => s.delete(id));
const allRecords = () => tx<PluginRecord[]>("readonly", (s) => s.getAll());

// ── Importing a module from source text ────────────────────────────────
export async function importSource(source: string, fileName: string): Promise<PluginModule> {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    const mod = await import(/* @vite-ignore */ url);
    return fromModule(mod, fileName);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function hydrate(rec: PluginRecord): Promise<LoadedPlugin> {
  try {
    return { rec, mod: await importSource(rec.source, rec.fileName) };
  } catch (e) {
    return { rec, error: errText(e) };
  }
}
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function restorePlugins(): Promise<LoadedPlugin[]> {
  try {
    const recs = await allRecords();
    return Promise.all(recs.map(hydrate));
  } catch {
    return [];
  }
}

// ── Picking files ──────────────────────────────────────────────────────
interface Picked {
  file: File;
  handle?: any;
}
const hasFsa = () => "showOpenFilePicker" in window;

async function pick(accept: string[], multiple: boolean): Promise<Picked[]> {
  if (hasFsa()) {
    try {
      const handles: any[] = await (window as any).showOpenFilePicker({
        multiple,
        types: [{ description: "Indicator files", accept: { "text/javascript": accept.filter((a) => a !== ".json"), ...(accept.includes(".json") ? { "application/json": [".json"] } : {}) } }],
      });
      return Promise.all(handles.map(async (h) => ({ file: await h.getFile(), handle: h })));
    } catch (e: any) {
      if (e?.name === "AbortError") return [];
      // Fall through to the plain file input.
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept.join(",");
    input.multiple = multiple;
    input.onchange = () => resolve([...(input.files ?? [])].map((file) => ({ file })));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

const isJs = (n: string) => /\.m?js$/i.test(n);
const isJson = (n: string) => /\.json$/i.test(n);
const base = (n: string) => n.replace(/\.[^.]+$/, "");

/**
 * Opens the picker for one or more .js files, optionally with .json settings.
 * A JSON pairs with the JS file of the same base name, or with the only JS
 * file picked.
 */
export async function pickNew(): Promise<LoadedPlugin[]> {
  const picked = await pick([".js", ".mjs", ".json"], true);
  const js = picked.filter((p) => isJs(p.file.name));
  const json = picked.filter((p) => isJson(p.file.name));
  if (!js.length && json.length) throw new Error("Pick the indicator's .js file (with its .json, if it has one).");
  const out: LoadedPlugin[] = [];
  for (const p of js) {
    const cfg = json.find((j) => base(j.file.name) === base(p.file.name)) ?? (js.length === 1 && json.length === 1 ? json[0] : undefined);
    const rec: PluginRecord = {
      id: crypto.randomUUID(),
      fileName: p.file.name,
      source: await p.file.text(),
      config: {},
      enabled: true,
      handle: p.handle,
    };
    if (cfg) {
      rec.config = parseJson(await cfg.file.text(), cfg.file.name);
      rec.configName = cfg.file.name;
      rec.configHandle = cfg.handle;
    }
    const lp = await hydrate(rec);
    if (lp.mod) await saveRecord(rec); // keep only ones that load
    out.push(lp);
  }
  return out;
}

/** Picks (or replaces) the settings JSON of a loaded indicator. */
export async function pickConfig(lp: LoadedPlugin): Promise<void> {
  const [p] = await pick([".json"], false);
  if (!p) return;
  lp.rec.config = parseJson(await p.file.text(), p.file.name);
  lp.rec.configName = p.file.name;
  lp.rec.configHandle = p.handle;
  await saveRecord(lp.rec);
}

export async function clearConfig(lp: LoadedPlugin): Promise<void> {
  lp.rec.config = {};
  lp.rec.configName = undefined;
  lp.rec.configHandle = undefined;
  await saveRecord(lp.rec);
}

/**
 * Re-reads the indicator (and its JSON) from disk. With a kept file handle
 * (Chrome/Edge) it reads the same file; otherwise it asks for the file again.
 */
export async function reload(lp: LoadedPlugin): Promise<void> {
  const fresh = async (handle: any): Promise<File | null> => {
    if (!handle) return null;
    try {
      if ((await handle.queryPermission?.({ mode: "read" })) !== "granted" && (await handle.requestPermission?.({ mode: "read" })) !== "granted") return null;
      return await handle.getFile();
    } catch {
      return null;
    }
  };
  let file = await fresh(lp.rec.handle);
  if (!file) {
    const [p] = await pick([".js", ".mjs"], false);
    if (!p) return;
    file = p.file;
    lp.rec.handle = p.handle;
    lp.rec.fileName = p.file.name;
  }
  lp.rec.source = await file.text();
  const cfgFile = await fresh(lp.rec.configHandle);
  if (cfgFile) lp.rec.config = parseJson(await cfgFile.text(), cfgFile.name);
  try {
    lp.mod = await importSource(lp.rec.source, lp.rec.fileName);
    lp.error = undefined;
  } catch (e) {
    lp.mod = undefined;
    lp.error = errText(e);
  }
  await saveRecord(lp.rec);
}

function parseJson(text: string, name: string) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${name} isn't valid JSON: ${errText(e)}`);
  }
}

export const canKeepHandles = hasFsa;
