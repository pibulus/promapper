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
import { createIDB, idbCollectMeta, idbRequest, idbTxComplete } from "./idb.ts";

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
  /** Explicit mapped flag for takes (e.g. live segments) without a receipt. */
  mapped?: boolean;
}

export interface RecordingMeta {
  id: string;
  bytes: number;
  createdAt: string;
  /** True once the take carries a receipt — its work is already in the map. */
  mapped?: boolean;
}

export interface EvictionPlan {
  /** Mapped take ids that may be deleted, oldest first. */
  drop: string[];
  /** True when unmapped originals still push the shelf over a cap. */
  overCapacity: boolean;
  remainingBytes: number;
  remainingCount: number;
}

/**
 * Pure eviction planner. Mapped takes are the ONLY takes the automatic cap
 * may delete (oldest first). An UNMAPPED take is audio the map never absorbed,
 * and the "N takes not mapped yet" nudge is the only route back to it — the
 * automatic cap must never throw that away. When mapped takes can't free
 * enough space the plan reports `overCapacity` so the caller can retain the
 * journal and ask for a download or explicit removal.
 */
export function planEvictionDetailed(
  metas: RecordingMeta[],
  caps: { maxBytes: number; maxCount: number } = RECORDING_CAPS,
): EvictionPlan {
  const mapped = metas
    .filter((m) => m.mapped)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let totalBytes = metas.reduce((sum, m) => sum + m.bytes, 0);
  let count = metas.length;
  const drop: string[] = [];
  for (const meta of mapped) {
    if (count <= caps.maxCount && totalBytes <= caps.maxBytes) break;
    drop.push(meta.id);
    totalBytes -= meta.bytes;
    count--;
  }
  const dropped = new Set(drop);
  const remaining = metas.filter((m) => !dropped.has(m.id));
  const remainingBytes = remaining.reduce((sum, m) => sum + m.bytes, 0);
  return {
    drop,
    overCapacity: remaining.length > caps.maxCount ||
      remainingBytes > caps.maxBytes,
    remainingBytes,
    remainingCount: remaining.length,
  };
}

/** Eviction planner: ids safe to delete automatically. Unmapped rows never. */
export function planEviction(
  metas: RecordingMeta[],
  caps: { maxBytes: number; maxCount: number } = RECORDING_CAPS,
): string[] {
  return planEvictionDetailed(metas, caps).drop;
}

const recordingsDB = createIDB(DB_NAME, DB_VERSION, (db) => {
  if (!db.objectStoreNames.contains(STORE)) {
    const store = db.createObjectStore(STORE, { keyPath: "id" });
    store.createIndex("by-conversation", "conversationId");
  }
});

async function putRecord(db: IDBDatabase, rec: StoredRecording): Promise<void> {
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).put(rec);
  await idbTxComplete(tx);
}

async function deleteRecord(db: IDBDatabase, id: string): Promise<void> {
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).delete(id);
  await idbTxComplete(tx);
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

export interface SaveRecordingOutcome {
  saved: boolean;
  /** True when unmapped originals keep the shelf above a cap. */
  overCapacity: boolean;
}

/**
 * Persist a take, then enforce the caps on MAPPED takes only (never evicting
 * the take just saved, never deleting an unmapped original).
 */
export async function saveRecordingDetailed(
  rec: StoredRecording,
): Promise<SaveRecordingOutcome> {
  const db = await recordingsDB.open();
  if (!db) return { saved: false, overCapacity: false };
  try {
    await putRecord(db, rec);
    // Walk with a cursor instead of getAll() so enforcing the 200 MB cap
    // never clones 200 MB of audio Blobs into RAM on every save.
    const metaTx = db.transaction(STORE, "readonly");
    const metas = await idbCollectMeta<RecordingMeta, StoredRecording>(
      metaTx.objectStore(STORE),
      (r) => ({
        id: r.id,
        bytes: r.data?.size ?? 0,
        createdAt: r.createdAt,
        mapped: Boolean(r.receipt || r.mapped),
      }),
    );
    const plan = planEvictionDetailed(metas);
    const drop = plan.drop.filter((id) => id !== rec.id);
    for (const id of drop) {
      await deleteRecord(db, id);
    }
    notifyRecordingsChanged(rec.conversationId);
    return { saved: true, overCapacity: plan.overCapacity };
  } catch (err) {
    console.warn("recordingsDB: save failed", err);
    return { saved: false, overCapacity: false };
  }
}

/** Persist a take; boolean shorthand for callers that only need success. */
export async function saveRecording(rec: StoredRecording): Promise<boolean> {
  return (await saveRecordingDetailed(rec)).saved;
}

/** Whether a take with this id is kept — a key lookup, no Blob is read. */
export async function hasRecording(id: string): Promise<boolean> {
  const db = await recordingsDB.open();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE, "readonly");
    const key = await idbRequest(tx.objectStore(STORE).getKey(id));
    return key !== undefined;
  } catch {
    return false;
  }
}

/** All takes for one conversation, oldest first. */
export async function listRecordings(
  conversationId: string,
): Promise<StoredRecording[]> {
  if (!conversationId) return [];
  const db = await recordingsDB.open();
  if (!db) return [];
  try {
    const tx = db.transaction(STORE, "readonly");
    const index = tx.objectStore(STORE).index("by-conversation");
    const records = await idbRequest(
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
  patch: Partial<
    Pick<StoredRecording, "receipt" | "durationSec" | "fileName" | "mapped">
  >,
): Promise<boolean> {
  const db = await recordingsDB.open();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const existing = await idbRequest(
      store.get(id) as IDBRequest<StoredRecording | undefined>,
    );
    if (!existing) return false;
    store.put({ ...existing, ...patch });
    await idbTxComplete(tx);
    notifyRecordingsChanged(existing.conversationId);
    return true;
  } catch (err) {
    console.warn("recordingsDB: update failed", err);
    return false;
  }
}

export async function deleteRecording(id: string): Promise<boolean> {
  const db = await recordingsDB.open();
  if (!db) return false;
  try {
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
  // An empty live-list is never a real sweep request: it means either a brand
  // new user (who has no takes to reap anyway) or a corrupt/unreadable
  // conversations store (getAllConversations returns {} on corruption — and
  // sweeping against that would delete EVERY take in IndexedDB, on exactly
  // the day the corruption quarantine was built for). Refuse; a later load
  // with a healthy store sweeps.
  if (liveConversationIds.length === 0) return;
  const db = await recordingsDB.open();
  if (!db) return;
  try {
    const live = new Set(liveConversationIds);
    const tx = db.transaction(STORE, "readonly");
    const entries = await idbCollectMeta<
      { id: string; conversationId: string },
      StoredRecording
    >(
      tx.objectStore(STORE),
      (r) => ({ id: r.id, conversationId: r.conversationId }),
    );
    for (const rec of entries) {
      if (!live.has(rec.conversationId)) {
        await deleteRecord(db, rec.id);
      }
    }
  } catch (err) {
    console.warn("recordingsDB: orphan sweep failed", err);
  }
}
