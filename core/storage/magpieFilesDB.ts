/**
 * Magpie files — the shelf can hold real things now.
 *
 * Magpie was pointers-only ("no uploads, no file storage") for a good reason:
 * conversations live in localStorage, and base64 payloads would eat the quota
 * that holds the actual maps. That reason still stands, so the LAW is
 * unchanged — the conversation JSON still stores only a pointer. What changed
 * is that there is now somewhere for the bytes to go: a Blob store, the same
 * shape as recordingsDB.
 *
 * Deliberately its OWN database rather than a second store inside `promapper`.
 * Adding a store means bumping that DB's version, and a version upgrade is
 * BLOCKED while another tab holds the old version open — which for an app
 * people routinely run in two tabs (live collab) would mean a shelf drop
 * could knock out audio takes. A separate database cannot interfere.
 *
 * Everything degrades quietly: no IndexedDB (private mode, SSR, ancient
 * browser) and every call no-ops, the same contract recordings honour.
 *
 * Note for the reader who goes looking: these bytes are LOCAL. They do not
 * ride along in a JSON backup and they are stripped from shares, exactly like
 * recorded takes. The UI says so.
 */

import { planEviction } from "./recordingsDB.ts";
import {
  createIDB,
  idbAvailable,
  idbCollectMeta,
  idbRequest,
  idbTxComplete,
} from "./idb.ts";

const DB_NAME = "promapper-magpie";
const DB_VERSION = 1;
const STORE = "files";

export const MAGPIE_FILE_CAPS = {
  /** Total bytes kept across ALL conversations. */
  maxBytes: 60 * 1024 * 1024,
  /** Total file count kept across ALL conversations. */
  maxCount: 80,
};

/** Biggest single file the shelf accepts. Bigger than this is a link's job. */
export const MAGPIE_MAX_FILE_BYTES = 12 * 1024 * 1024;

export interface StoredMagpieFile {
  id: string;
  conversationId: string;
  name: string;
  mimeType: string;
  data: Blob;
  createdAt: string;
}

/**
 * Whether the Blob store can be consulted at all. The shelf uses this before
 * pruning rows whose bytes are missing: with no IndexedDB every lookup
 * returns null, and a pruner that can't tell "gone" from "can't look" would
 * cheerfully delete a private-mode user's entire shelf.
 */
export function magpieFilesAvailable(): boolean {
  return idbAvailable();
}

const magpieDB = createIDB(DB_NAME, DB_VERSION, (db) => {
  if (!db.objectStoreNames.contains(STORE)) {
    const store = db.createObjectStore(STORE, { keyPath: "id" });
    store.createIndex("by-conversation", "conversationId");
  }
});

/**
 * Save a file, then trim the oldest until the caps hold. Returns how many
 * older files were let go to make room (null when nothing was saved), so the
 * shelf can say so — the caps span EVERY map, and a silent trim reads later
 * as a file that vanished from some other map for no reason.
 */
export async function saveMagpieFile(
  rec: StoredMagpieFile,
): Promise<{ evicted: number } | null> {
  const db = await magpieDB.open();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(rec);
    await idbTxComplete(tx);

    // planEviction sorts unmapped-last then oldest-first; with everything
    // marked mapped it degrades to pure oldest-first, which is the whole
    // policy here. Reused rather than re-derived.
    const metaTx = db.transaction(STORE, "readonly");
    const metas = await idbCollectMeta<
      { id: string; bytes: number; createdAt: string; mapped: true },
      StoredMagpieFile
    >(
      metaTx.objectStore(STORE),
      (v) => ({
        id: v.id,
        bytes: v.data?.size ?? 0,
        createdAt: v.createdAt,
        mapped: true,
      }),
    );
    const drop = planEviction(metas, MAGPIE_FILE_CAPS)
      .filter((id) => id !== rec.id);
    for (const id of drop) await deleteMagpieFile(id);
    return { evicted: drop.length };
  } catch (err) {
    console.warn("magpieFilesDB: save failed", err);
    return null;
  }
}

export async function getMagpieFile(
  id: string,
): Promise<StoredMagpieFile | null> {
  const db = await magpieDB.open();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE, "readonly");
    const rec = await idbRequest(
      tx.objectStore(STORE).get(id) as IDBRequest<StoredMagpieFile | undefined>,
    );
    return rec ?? null;
  } catch (err) {
    console.warn("magpieFilesDB: read failed", err);
    return null;
  }
}

export async function deleteMagpieFile(id: string): Promise<void> {
  const db = await magpieDB.open();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    await idbTxComplete(tx);
  } catch (err) {
    console.warn("magpieFilesDB: delete failed", err);
  }
}
