/**
 * Recordings DB — durable audio takes in IndexedDB.
 *
 * localStorage can't hold Blobs, so appended recordings live here: one record
 * per take, indexed by conversation. Everything degrades gracefully — if
 * IndexedDB is unavailable (private mode, ancient browser, SSR) every call
 * quietly no-ops and the app behaves like the old session-only version.
 *
 * Deliberately NO cascade delete when a conversation is deleted (that would
 * break the undo toast). Instead `sweepOrphans` runs once per app load and
 * removes takes whose conversation no longer exists.
 */

import type { AppendReceipt } from "../orchestration/append-receipt.ts";

const DB_NAME = "promapper";
const DB_VERSION = 1;
const STORE = "recordings";

export const RECORDING_CAPS = {
  /** Total audio bytes kept across ALL conversations. */
  maxBytes: 200 * 1024 * 1024,
  /** Total take count kept across ALL conversations. */
  maxCount: 100,
};

export interface StoredRecording {
  id: string;
  conversationId: string;
  data: Blob;
  mimeType: string;
  fileName: string;
  createdAt: string;
  durationSec?: number;
  receipt?: AppendReceipt;
}

export interface RecordingMeta {
  id: string;
  bytes: number;
  createdAt: string;
  /** True once the take carries a receipt — its work is already in the map. */
  mapped?: boolean;
}

/**
 * Pure eviction planner: which take ids must go (oldest first) so the set
 * fits under both caps. Exported for tests — the IDB wrapper stays thin.
 *
 * Mapped takes go first. An UNMAPPED take is audio the map never absorbed, and
 * the "N takes not mapped yet" nudge is the only route back to it — evicting
 * one throws away work, while evicting a mapped take only costs listen-back.
 * Age decides within each group.
 */
export function planEviction(
  metas: RecordingMeta[],
  caps: { maxBytes: number; maxCount: number } = RECORDING_CAPS,
): string[] {
  const sorted = [...metas].sort((a, b) =>
    (a.mapped ? 0 : 1) - (b.mapped ? 0 : 1) ||
    a.createdAt.localeCompare(b.createdAt)
  );
  let totalBytes = sorted.reduce((sum, m) => sum + m.bytes, 0);
  let count = sorted.length;
  const drop: string[] = [];
  for (const meta of sorted) {
    if (count <= caps.maxCount && totalBytes <= caps.maxBytes) break;
    drop.push(meta.id);
    totalBytes -= meta.bytes;
    count--;
  }
  return drop;
}

function idbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: "id" });
          store.createIndex("by-conversation", "conversationId");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(req.error ?? new Error("IndexedDB open failed"));
      req.onblocked = () => reject(new Error("IndexedDB open blocked"));
    });
    // A failed open should not poison every future call — allow a retry.
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

async function getAll(db: IDBDatabase): Promise<StoredRecording[]> {
  const tx = db.transaction(STORE, "readonly");
  return await requestToPromise(
    tx.objectStore(STORE).getAll() as IDBRequest<StoredRecording[]>,
  );
}

/**
 * Resolve when the TRANSACTION commits, not when the request succeeds. Only
 * `oncomplete` means the bytes are durable; `request.onsuccess` fires while the
 * transaction is still open, so a tab killed in between loses the write. For a
 * take that is deliberately persisted BEFORE the AI pipeline runs, that gap is
 * the difference between the promise and the appearance of it.
 */
function txComplete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () =>
      reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

async function putRecord(db: IDBDatabase, rec: StoredRecording): Promise<void> {
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).put(rec);
  await txComplete(tx);
}

async function deleteRecord(db: IDBDatabase, id: string): Promise<void> {
  const tx = db.transaction(STORE, "readwrite");
  await requestToPromise(tx.objectStore(STORE).delete(id));
}

export const RECORDINGS_CHANGED_EVENT = "promapper:recordings-changed";

function notifyRecordingsChanged(conversationId?: string): void {
  if (typeof globalThis.dispatchEvent !== "function") return;
  try {
    globalThis.dispatchEvent(
      new CustomEvent(RECORDINGS_CHANGED_EVENT, {
        detail: { conversationId },
      }),
    );
  } catch {
    // Non-browser environment — ignore.
  }
}

/** Persist a take, then enforce the caps (never evicting the take just saved). */
export async function saveRecording(rec: StoredRecording): Promise<boolean> {
  if (!idbAvailable()) return false;
  try {
    const db = await openDB();
    await putRecord(db, rec);
    const all = await getAll(db);
    const drop = planEviction(
      all.map((r) => ({
        id: r.id,
        bytes: r.data?.size ?? 0,
        createdAt: r.createdAt,
        mapped: Boolean(r.receipt),
      })),
    ).filter((id) => id !== rec.id);
    for (const id of drop) {
      await deleteRecord(db, id);
    }
    notifyRecordingsChanged(rec.conversationId);
    return true;
  } catch (err) {
    console.warn("recordingsDB: save failed", err);
    return false;
  }
}

/** Whether a take with this id is kept — a key lookup, no Blob is read. */
export async function hasRecording(id: string): Promise<boolean> {
  if (!idbAvailable()) return false;
  try {
    const db = await openDB();
    const tx = db.transaction(STORE, "readonly");
    const key = await requestToPromise(tx.objectStore(STORE).getKey(id));
    return key !== undefined;
  } catch {
    return false;
  }
}

/** All takes for one conversation, oldest first. */
export async function listRecordings(
  conversationId: string,
): Promise<StoredRecording[]> {
  if (!idbAvailable() || !conversationId) return [];
  try {
    const db = await openDB();
    const tx = db.transaction(STORE, "readonly");
    const index = tx.objectStore(STORE).index("by-conversation");
    const records = await requestToPromise(
      index.getAll(conversationId) as IDBRequest<StoredRecording[]>,
    );
    return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch (err) {
    console.warn("recordingsDB: list failed", err);
    return [];
  }
}

/** Merge a patch (receipt, duration…) into an existing take. */
export async function updateRecording(
  id: string,
  patch: Partial<Pick<StoredRecording, "receipt" | "durationSec" | "fileName">>,
): Promise<boolean> {
  if (!idbAvailable()) return false;
  try {
    const db = await openDB();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const existing = await requestToPromise(
      store.get(id) as IDBRequest<StoredRecording | undefined>,
    );
    if (!existing) return false;
    await requestToPromise(store.put({ ...existing, ...patch }));
    notifyRecordingsChanged(existing.conversationId);
    return true;
  } catch (err) {
    console.warn("recordingsDB: update failed", err);
    return false;
  }
}

export async function deleteRecording(id: string): Promise<boolean> {
  if (!idbAvailable()) return false;
  try {
    const db = await openDB();
    await deleteRecord(db, id);
    notifyRecordingsChanged();
    return true;
  } catch (err) {
    console.warn("recordingsDB: delete failed", err);
    return false;
  }
}

/**
 * Remove takes whose conversation no longer exists. Called once per app load
 * with the ids of all saved conversations.
 */
export async function sweepOrphans(
  liveConversationIds: string[],
): Promise<void> {
  if (!idbAvailable()) return;
  // An empty live-list is never a real sweep request: it means either a brand
  // new user (who has no takes to reap anyway) or a corrupt/unreadable
  // conversations store (getAllConversations returns {} on corruption — and
  // sweeping against that would delete EVERY take in IndexedDB, on exactly
  // the day the corruption quarantine was built for). Refuse; a later load
  // with a healthy store sweeps.
  if (liveConversationIds.length === 0) return;
  try {
    const live = new Set(liveConversationIds);
    const db = await openDB();
    const all = await getAll(db);
    for (const rec of all) {
      if (!live.has(rec.conversationId)) {
        await deleteRecord(db, rec.id);
      }
    }
  } catch (err) {
    console.warn("recordingsDB: orphan sweep failed", err);
  }
}
