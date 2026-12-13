// The app's IndexedDB: loaded indicators/strategies ("indicators"), the
// bottom panel's backtest runs ("backtests") and the runs kept on the
// Backtests page ("saved", independent copies). Version 2 added backtests,
// version 3 saved; opening an older database creates only the missing stores.

const DB = "trading-mate";
const VERSION = 3;
export type Store = "indicators" | "backtests" | "saved";

let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      for (const name of ["indicators", "backtests", "saved"] as Store[]) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath: "id" });
      }
    };
    req.onsuccess = () => {
      const d = req.result;
      // Another tab opening a newer version: let go, so its upgrade isn't blocked.
      d.onversionchange = () => {
        d.close();
        opening = null;
      };
      resolve(d);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

/** Runs one request on a store and resolves with its result. */
export async function tx<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
