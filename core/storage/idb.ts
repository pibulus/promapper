/**
 * Shared IndexedDB plumbing for ProMapper's browser stores.
 *
 * Each store intentionally owns its own database (`promapper`,
 * `promapper-magpie`, `promapper-take-journal`, `promapper-live-segments`) so
 * a schema upgrade in one feature can never block another tab's open handle.
 * This module extracts the common lifecycle guarantees:
 *   - graceful `null` fallback when IndexedDB is missing, denied, or blocked
 *   - `req.onblocked` wired on every DB open (resolves `null` + warns instead
 *     of hanging forever across tabs)
 *   - `db.onversionchange` releases handles cleanly and clears the cached open
 *   - commit-level durability via `idbTxComplete(tx)`
 *   - cursor-based metadata scanning via `idbCollectMeta` (avoids loading
 *     hundreds of MB of Blobs into RAM with `getAll()`)
 */

export interface IDBHandle {
  /** Open (or return cached) database handle, or `null` if unavailable/blocked. */
  open(): Promise<IDBDatabase | null>;
}

/** Whether IndexedDB exists in the current runtime (false in SSR / Deno tests). */
export function idbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

/**
 * Create a lazily opened, self-healing handle for a named IndexedDB database.
 *
 * Never throws on private-mode restrictions, open errors, or blocked upgrades:
 * clears the cached promise so later calls can retry, logs a warning, and
 * resolves `null`.
 */
export function createIDB(
  name: string,
  version: number,
  onUpgrade: (db: IDBDatabase, event: IDBVersionChangeEvent) => void,
): IDBHandle {
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  return {
    open(): Promise<IDBDatabase | null> {
      if (!idbAvailable()) return Promise.resolve(null);
      if (!dbPromise) {
        dbPromise = new Promise<IDBDatabase | null>((resolve) => {
          let settled = false;
          const fail = (reason: string) => {
            if (settled) return;
            settled = true;
            dbPromise = null;
            console.warn(`[idb:${name}] ${reason}`);
            resolve(null);
          };

          try {
            const req = indexedDB.open(name, version);
            req.onupgradeneeded = (event) => {
              onUpgrade(req.result, event);
            };
            req.onsuccess = () => {
              if (settled) {
                // Upgrade eventually unblocked after we already resolved null;
                // close immediately so we don't leak an unreferenced handle.
                req.result.close();
                return;
              }
              settled = true;
              const db = req.result;
              db.onversionchange = () => {
                db.close();
                dbPromise = null;
              };
              resolve(db);
            };
            req.onerror = () => {
              fail(`open failed: ${req.error?.message ?? "unknown error"}`);
            };
            req.onblocked = () => {
              fail("open blocked by another tab");
            };
          } catch (err) {
            fail(
              `open threw: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        });
      }
      return dbPromise;
    },
  };
}

/** Wrap an `IDBRequest` in a Promise. */
export function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * Resolve when an `IDBTransaction` COMMITS (`oncomplete`), not merely when an
 * individual request's `onsuccess` fires. Only `oncomplete` guarantees bytes
 * are durable on disk.
 */
export function idbTxComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () =>
      reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Walk an object store with a cursor and project each record into a compact
 * metadata shape. Holds one record at a time instead of structured-cloning
 * every Blob in the store via `getAll()`.
 */
export function idbCollectMeta<T, V = any>(
  store: IDBObjectStore,
  pick: (value: V) => T,
): Promise<T[]> {
  return new Promise<T[]>((resolve, reject) => {
    const out: T[] = [];
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(out);
        return;
      }
      out.push(pick(cursor.value as V));
      cursor.continue();
    };
    req.onerror = () =>
      reject(req.error ?? new Error("IndexedDB cursor failed"));
  });
}
