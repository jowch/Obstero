/**
 * Saves the cache's libraries in IndexedDB. IndexedDB is per device and outside the vault, so a
 * vault synced between devices doesn't carry (or fight over) the copy. Each library is four
 * entries: its own fields under its ID, and each list under "<ID>:<kind>", so a change to one list
 * rewrites only that one.
 */
import { KINDS, type Kind, type CacheStore, type LibraryRecord } from "./zoterocache.ts";

const STORE = "libraries";

export function idbStore(name: string): CacheStore & { close(): void } {
  let db: Promise<IDBDatabase> | null = null;
  let closed = false;
  const open = (): Promise<IDBDatabase> => {
    if (closed) return Promise.reject(new Error("Zite's cache is closed"));
    if (db) return db;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => {
        // Closed by the browser (say storage cleared): open again next time.
        req.result.onclose = () => {
          if (db === opening) db = null;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error ?? new Error("Could not open Zite's cache"));
    });
    // A failed open is tried again next time, rather than remembered.
    opening.catch(() => {
      if (db === opening) db = null;
    });
    db = opening;
    return db;
  };
  const done = (tx: IDBTransaction) =>
    new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("Zite's cache could not be saved"));
    });
  return {
    load: async () => {
      // Keys and values in one transaction, so they line up.
      const tx = (await open()).transaction(STORE, "readonly");
      const keys = tx.objectStore(STORE).getAllKeys();
      const values = tx.objectStore(STORE).getAll();
      await done(tx);
      const entries = new Map((keys.result as string[]).map((k, i): [string, unknown] => [k, values.result[i]]));
      const records: LibraryRecord[] = [];
      for (const [key, value] of entries) {
        if (key.includes(":")) continue;
        const record = value as LibraryRecord;
        for (const kind of KINDS) {
          const list = entries.get(`${key}:${kind}`) as LibraryRecord[Kind] | undefined;
          // A list not saved yet (a fill cut short before it) starts empty and is fetched then.
          (record as unknown as Record<Kind, unknown>)[kind] = list ?? { app: new Map(), web: new Map(), records: new Map() };
        }
        records.push(record);
      }
      return records;
    },
    save: async (record, kinds) => {
      const tx = (await open()).transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const { papers: _p, highlights: _h, files: _f, ...own } = record;
      store.put(own, record.id);
      for (const kind of kinds) store.put(record[kind], `${record.id}:${kind}`);
      await done(tx);
    },
    remove: async (id) => {
      const tx = (await open()).transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      store.delete(id);
      for (const kind of KINDS) store.delete(`${id}:${kind}`);
      await done(tx);
    },
    close: () => {
      closed = true;
      void db?.then((d) => d.close(), () => {});
      db = null;
    },
  };
}
