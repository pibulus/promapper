/** Complete live audio segments stay here until the room acknowledges their
 * transcript. A failed request or closed tab can retry the same segment ID. */
import { createIDB, idbRequest, idbTxComplete } from "./idb.ts";

const DB_NAME = "promapper-live-segments";
const STORE = "segments";

export interface LiveSegment {
  id: string;
  roomId: string;
  conversationId: string;
  createdAt: number;
  audio: Blob;
  text?: string;
  speakers?: string[];
}

const liveSegmentDB = createIDB(DB_NAME, 1, (db) => {
  if (!db.objectStoreNames.contains(STORE)) {
    db.createObjectStore(STORE, { keyPath: "id" });
  }
});

export async function saveLiveSegment(segment: LiveSegment): Promise<boolean> {
  const db = await liveSegmentDB.open();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(segment);
    await idbTxComplete(tx);
    return true;
  } catch {
    return false;
  }
}

export async function removeLiveSegment(id: string): Promise<void> {
  const db = await liveSegmentDB.open();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    await idbTxComplete(tx);
  } catch { /* room already owns the text; a duplicate retry is harmless */ }
}

export async function listLiveSegments(roomId: string): Promise<LiveSegment[]> {
  const db = await liveSegmentDB.open();
  if (!db) return [];
  try {
    const tx = db.transaction(STORE, "readonly");
    const [rows] = await Promise.all([
      idbRequest(tx.objectStore(STORE).getAll() as IDBRequest<LiveSegment[]>),
      idbTxComplete(tx),
    ]);
    return rows.filter((row) => row.roomId === roomId)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}
