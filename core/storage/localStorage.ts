/**
 * LocalStorage Service - Browser Persistence
 *
 * Stores conversations and action items in browser localStorage
 * No backend needed, works offline
 */

import type { ConversationData } from "../types/conversation-data.ts";
import { ts } from "./dates.ts";
import {
  deleteSnapshotsFor,
  type ExportSnapshot,
  restoreSnapshots,
} from "./exportSnapshots.ts";

// Storage keys
export const CONVERSATIONS_KEY = "project_mapper_conversations";
const ACTIVE_ID_KEY = "project_mapper_active_id";
const LEGACY_CONVERSATIONS_KEY = "conversation_mapper_conversations";
const LEGACY_ACTIVE_ID_KEY = "conversation_mapper_active_id";
// Corrupted bytes are parked here (not discarded) so a parse failure is
// recoverable instead of being silently overwritten by the next autosave.
const CORRUPT_BACKUP_KEY = "project_mapper_conversations__corrupt_backup";
// Deleted conversation ids -> deletion timestamp. Lets a stale tab notice a
// deletion (instead of resurrecting the map) and lets saveConversation fork a
// conflicting draft rather than overwrite newer work.
const TOMBSTONES_KEY = "project_mapper_tombstones";

export const CONVERSATION_FORKED_EVENT = "promapper:conversation-forked";

// The revision this tab last persisted/loaded per conversation id. A save
// whose base no longer matches what is on disk is a cross-tab conflict.
const lastPersistedRevision = new Map<string, string>();
// When a stale tab forks a conflicting draft, subsequent autosaves from that
// tab route to the fork copy instead of repeatedly colliding.
const forkAlias = new Map<string, string>();

function readTombstones(): Record<string, string> {
  const raw = safeGetItem(TOMBSTONES_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, string>
      : {};
  } catch {
    return {};
  }
}

function addTombstone(id: string): void {
  const tombstones = readTombstones();
  tombstones[id] = new Date().toISOString();
  safeSetItem(TOMBSTONES_KEY, JSON.stringify(tombstones));
}

function clearTombstone(id: string): void {
  const tombstones = readTombstones();
  if (!(id in tombstones)) return;
  delete tombstones[id];
  safeSetItem(TOMBSTONES_KEY, JSON.stringify(tombstones));
}

export function isConversationTombstoned(id: string): boolean {
  return id in readTombstones();
}

export function primeConversationRevision(id: string, updatedAt: string): void {
  forkAlias.delete(id);
  lastPersistedRevision.set(id, updatedAt ?? "");
}

function nextUpdatedAt(existingUpdatedAt?: string): string {
  const prev = ts(existingUpdatedAt);
  return new Date(Math.max(Date.now(), prev + 1)).toISOString();
}

function uniqueDraftId(
  conversations: Record<string, StoredConversation>,
  rawId: string,
): string {
  let n = 1;
  let id = `${rawId}-draft`;
  while (conversations[id] || isConversationTombstoned(id)) {
    n++;
    id = `${rawId}-draft-${n}`;
  }
  return id;
}

/**
 * Wrap localStorage.setItem so a quota/security failure doesn't throw out of a
 * star/delete/restore call (which would leave the UI showing a change that never
 * persisted). Returns whether the write succeeded so callers can warn if needed.
 * saveConversation has its own richer handling; this is for the smaller writes.
 */
function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    console.error(`localStorage read failed for ${key}:`, err);
    return null;
  }
}

function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.error(`localStorage write failed for ${key}:`, err);
    return false;
  }
}

function safeRemoveItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch (err) {
    console.error(`localStorage remove failed for ${key}:`, err);
  }
}

// ===================================================================
// TYPES
// ===================================================================

export interface StoredConversation extends ConversationData {
  id: string;
  createdAt: string;
  updatedAt: string;
  starred?: boolean;
}

// ===================================================================
// CORE OPERATIONS
// ===================================================================

/**
 * Save a conversation. Returns false if the write failed (e.g. localStorage is
 * full) so the caller can warn the user instead of silently losing their work.
 *
 * Both keys are written under one guard: if the big conversations write throws
 * (quota), we don't touch the active-id key and we don't leave a half-written
 * map (setItem either fully succeeds or fully no-ops on a single key, and we
 * write conversations first, active-id second — so a quota failure leaves the
 * PREVIOUS conversations map intact, not a corrupted one).
 */
export function saveConversation(data: ConversationData): boolean {
  if (typeof window === "undefined") return false;

  const { map: conversations, corrupt } = loadConversationsRaw();
  // CRITICAL: never autosave over a corrupt store. Writing now would collapse
  // the map to just this one conversation and overwrite the recoverable bytes,
  // destroying every other saved conversation. Refuse and let the user recover.
  if (corrupt) {
    console.error(
      "saveConversation: store is corrupt, refusing to overwrite (corrupt " +
        "bytes preserved at recovery key). Latest change NOT saved.",
    );
    return false;
  }

  const rawId = data.conversation.id;
  // Guard against a missing id polluting the map under a falsy key.
  if (!rawId) {
    console.warn("saveConversation: conversation has no id, skipping");
    return false;
  }

  // A tab that already forked a conflicting draft keeps writing to its fork.
  const aliased = forkAlias.get(rawId);
  const conversationId = aliased ?? rawId;
  const payload: ConversationData = aliased
    ? { ...data, conversation: { ...data.conversation, id: aliased } }
    : data;
  const existing = conversations[conversationId];
  const base = lastPersistedRevision.get(conversationId);
  const tombstones = readTombstones();
  const deletedAt = tombstones[rawId];

  const editedElsewhere = existing
    ? (base === undefined || existing.updatedAt !== base)
    : false;
  const deletedElsewhere = !existing && Boolean(deletedAt) &&
    (base === undefined || ts(deletedAt) >= ts(base));

  let targetId = conversationId;
  let targetExisting = existing;
  let forked = false;
  if (!aliased && (editedElsewhere || deletedElsewhere)) {
    // The stored copy moved on (or was deleted) since this tab loaded it.
    // Keep the newer stored copy intact; this tab's draft becomes a copy.
    targetId = uniqueDraftId(conversations, rawId);
    targetExisting = undefined;
    forked = true;
  }

  const stored: StoredConversation = {
    ...payload,
    conversation: {
      ...payload.conversation,
      id: targetId,
    },
    id: targetId,
    createdAt: targetExisting?.createdAt || new Date().toISOString(),
    updatedAt: nextUpdatedAt(targetExisting?.updatedAt),
    // Preserve the star across auto-saves (data is ConversationData, no flag).
    starred: targetExisting?.starred ?? false,
  };

  conversations[targetId] = stored;

  try {
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
    localStorage.setItem(
      ACTIVE_ID_KEY,
      forked ? targetId : conversationId,
    );
  } catch (err) {
    // Almost always QuotaExceededError. The conversations map in localStorage is
    // unchanged (the failed write is atomic per key), so no corruption — but the
    // user's latest change is NOT saved. Surface it; don't fail silently.
    console.error("saveConversation failed (storage full?):", err);
    return false;
  }

  if (forked) {
    forkAlias.set(rawId, targetId);
    try {
      globalThis.dispatchEvent?.(
        new CustomEvent(CONVERSATION_FORKED_EVENT, {
          detail: { originalId: rawId, forkId: targetId },
        }),
      );
    } catch {
      // Non-browser environment — ignore.
    }
  }
  lastPersistedRevision.set(targetId, stored.updatedAt);
  return true;
}

/**
 * Toggle a conversation's starred flag. Returns the resulting state AND whether
 * the write landed — a star that silently reverts on reload is the small,
 * trust-eroding end of the same failure the autosave toast exists for.
 * (`setConversationStarred`, the set-absolute twin, had no callers and is gone.)
 */
export function toggleConversationStarred(
  id: string,
): { starred: boolean; ok: boolean } {
  if (typeof window === "undefined") return { starred: false, ok: false };
  const { map: conversations, corrupt } = loadConversationsRaw();
  if (corrupt) return { starred: false, ok: false };
  const conv = conversations[id];
  if (!conv || typeof conv !== "object" || Array.isArray(conv)) {
    return { starred: false, ok: false };
  }
  conv.starred = !conv.starred;
  conversations[id] = conv;
  const ok = safeSetItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
  return { starred: conv.starred, ok };
}

/**
 * Replace the entire conversations map (used by backup import).
 */
export function replaceAllConversations(
  conversations: Record<string, StoredConversation>,
): boolean {
  if (typeof window === "undefined") return false;
  // Callers must check this — a quota failure here previously vanished and
  // the import UI showed a green "Imported N" toast over zero written bytes.
  const ok = safeSetItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
  if (ok) {
    lastPersistedRevision.clear();
    forkAlias.clear();
    const tombstones = readTombstones();
    for (const id of Object.keys(conversations)) delete tombstones[id];
    if (Object.keys(tombstones).length) {
      safeSetItem(TOMBSTONES_KEY, JSON.stringify(tombstones));
    } else {
      safeRemoveItem(TOMBSTONES_KEY);
    }
  }
  return ok;
}

/**
 * Backfill arrays/objects that downstream code (conversation-ops, the graph)
 * assumes are always present. A record from an older schema or a hand-edited
 * backup might omit them; without this, `.nodes.map()` / `.edges.filter()` /
 * `.actionItems.map()` throw a TypeError on load. Belt-and-suspenders against
 * the deliberately-permissive import path.
 */
export function normalizeStored(
  record: StoredConversation,
): StoredConversation {
  const safe = record && typeof record === "object" && !Array.isArray(record)
    ? record
    : ({} as StoredConversation);
  const rawConv = safe.conversation && typeof safe.conversation === "object" &&
      !Array.isArray(safe.conversation)
    ? safe.conversation
    : null;
  const id = typeof safe.id === "string" && safe.id
    ? safe.id
    : (typeof rawConv?.id === "string" ? rawConv.id : "");
  const rawTranscript =
    safe.transcript && typeof safe.transcript === "object" &&
      !Array.isArray(safe.transcript)
      ? safe.transcript
      : null;

  return {
    ...safe,
    id,
    createdAt: typeof safe.createdAt === "string" ? safe.createdAt : "",
    updatedAt: typeof safe.updatedAt === "string" ? safe.updatedAt : "",
    conversation: rawConv
      ? {
        ...rawConv,
        id: typeof rawConv.id === "string" && rawConv.id ? rawConv.id : id,
        source: typeof rawConv.source === "string" ? rawConv.source : "text",
        transcript: typeof rawConv.transcript === "string"
          ? rawConv.transcript
          : "",
      }
      : {
        id,
        source: "text",
        transcript: "",
      },
    transcript: rawTranscript
      ? {
        text: typeof rawTranscript.text === "string" ? rawTranscript.text : "",
        speakers: Array.isArray(rawTranscript.speakers)
          ? rawTranscript.speakers.filter((s): s is string =>
            typeof s === "string"
          )
          : [],
      }
      : { text: "", speakers: [] },
    nodes: Array.isArray(safe.nodes)
      ? safe.nodes.filter((n) => Boolean(n && typeof n === "object"))
      : [],
    edges: Array.isArray(safe.edges)
      ? safe.edges.filter((e) => Boolean(e && typeof e === "object"))
      : [],
    // Sweep `temp-` ghosts: the old inline-create published its draft row into
    // the store, so a reload mid-draft persisted an empty item forever.
    actionItems: Array.isArray(safe.actionItems)
      ? safe.actionItems.filter((item) =>
        Boolean(item && typeof item === "object") &&
        !item?.id?.startsWith?.("temp-")
      )
      : [],
    statusUpdates: Array.isArray(safe.statusUpdates)
      ? safe.statusUpdates.filter((u) => Boolean(u && typeof u === "object"))
      : [],
  };
}

/**
 * Load a specific conversation by ID
 */
export function loadConversation(id: string): StoredConversation | null {
  if (typeof window === "undefined") return null;

  const conversations = getAllConversations();
  const record = conversations[id];
  if (!(record && typeof record === "object" && !Array.isArray(record))) {
    return null;
  }
  // Remember the revision this tab opened, so a later save can detect that
  // another tab (or deletion) moved on underneath it.
  forkAlias.delete(id);
  lastPersistedRevision.set(id, record.updatedAt ?? "");
  return normalizeStored(record);
}

/**
 * Pure: classify the raw conversations string. Kept free of any browser globals
 * so it's directly unit-testable (same pattern as parseBackup). The empty-vs-
 * corrupt distinction is load-bearing: if a parse failure looks like "no
 * conversations", the next autosave overwrites the (recoverable) corrupt bytes
 * with a one-entry map, destroying every other saved conversation forever.
 *
 * - null/empty input  → { map:{}, corrupt:false }  (genuinely empty store)
 * - valid JSON object → { map, corrupt:false }
 * - invalid / non-obj → { map:{}, corrupt:true }   (caller preserves the bytes)
 */
export function classifyConversationsRaw(
  data: string | null,
): { map: Record<string, StoredConversation>; corrupt: boolean } {
  if (!data) return { map: {}, corrupt: false };
  try {
    const parsed = JSON.parse(data);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error("Conversations store is corrupt: expected JSON object");
      return { map: {}, corrupt: true };
    }
    return {
      map: parsed as Record<string, StoredConversation>,
      corrupt: false,
    };
  } catch (error) {
    console.error("Conversations store is corrupt:", error);
    return { map: {}, corrupt: true };
  }
}

/**
 * Internal: read the conversations map from localStorage and classify it. On
 * corruption it parks the raw bytes under a recovery key (once) and reports
 * `corrupt: true` so writers can refuse to overwrite a recoverable store.
 */
function loadConversationsRaw(): {
  map: Record<string, StoredConversation>;
  corrupt: boolean;
} {
  if (typeof window === "undefined") return { map: {}, corrupt: false };

  const currentRaw = safeGetItem(CONVERSATIONS_KEY);
  const data = currentRaw ?? safeGetItem(LEGACY_CONVERSATIONS_KEY);
  if (!data) return { map: {}, corrupt: false };

  // Migrate legacy bytes to the current key on first read.
  if (!currentRaw) {
    safeSetItem(CONVERSATIONS_KEY, data);
  }

  const result = classifyConversationsRaw(data);
  if (result.corrupt && !safeGetItem(CORRUPT_BACKUP_KEY)) {
    // Preserve the corrupt bytes once. Don't clobber an existing backup with a
    // later (possibly already-shrunk) read.
    if (!safeSetItem(CORRUPT_BACKUP_KEY, data)) {
      console.error("Failed to back up corrupt conversations");
    }
  }
  return result;
}

/**
 * Get all conversations. Read callers get `{}` on corruption (they render an
 * empty list, which is harmless); the corrupt bytes are preserved by
 * loadConversationsRaw for recovery. Writers must use loadConversationsRaw
 * directly so they can refuse to overwrite a corrupt store.
 */
export function getAllConversations(): Record<string, StoredConversation> {
  return loadConversationsRaw().map;
}

/**
 * Get conversation list (sorted by updatedAt desc).
 *
 * Normalized on the way out, like loadConversation. The history drawer reads
 * `conv.conversation.title` and `conv.nodes.length` straight off these records,
 * so ONE array-less record — imported from a hand-edited or foreign-shaped
 * backup — threw on every render and made the drawer unopenable, permanently
 * (the bad bytes are on disk). Normalizing here also repairs a store that
 * already took one in.
 */
export function getConversationList(): StoredConversation[] {
  const conversations = getAllConversations();
  return Object.values(conversations)
    .filter((item): item is StoredConversation =>
      Boolean(item && typeof item === "object" && !Array.isArray(item))
    )
    .map(normalizeStored)
    .sort((a, b) => ts(b.updatedAt) - ts(a.updatedAt));
}

/**
 * Delete a conversation. Returns the saved exports that went with it (so the
 * undo path can hand them back — see restoreConversation) and whether the write
 * landed: a deletion that quietly reverts on reload is worse than one that says
 * it failed while the user can still act.
 */
export function deleteConversation(
  id: string,
): { snapshots: ExportSnapshot[]; ok: boolean } {
  if (typeof window === "undefined") return { snapshots: [], ok: false };

  const { map: conversations, corrupt } = loadConversationsRaw();
  if (corrupt) return { snapshots: [], ok: false };
  delete conversations[id];

  const ok = safeSetItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
  if (ok) {
    addTombstone(id);
    forkAlias.delete(id);
    lastPersistedRevision.delete(id);
  }

  // Saved exports describe THIS conversation — they can't outlive it. Without
  // this they orphaned forever: invisible (the drawer filters by a
  // conversation_id that no longer resolves) but still eating the quota that
  // conversation autosave depends on.
  const removedSnapshots = deleteSnapshotsFor(id);

  // Clear active ID if it was this conversation
  const activeId = getActiveConversationId();
  if (activeId === id) {
    safeRemoveItem(ACTIVE_ID_KEY);
  }

  return { snapshots: removedSnapshots, ok };
}

/**
 * Re-insert a previously-deleted conversation exactly as it was (used by the
 * delete-conversation undo). Unlike saveConversation, this preserves the
 * original id/createdAt/updatedAt/starred instead of re-deriving them, so an
 * undo restores the record byte-for-byte and keeps its place in the list.
 *
 * Pass the snapshots deleteConversation returned to bring its saved exports
 * back too. NOT optional: a default `[]` is how a future caller quietly
 * restores a conversation without its exports — the same shape as the
 * version-2 backup bug serializeBackup lost its default over. Callers with
 * none pass [].
 *
 * Returns false if either write failed, so undo can say it didn't take.
 */
export function restoreConversation(
  stored: StoredConversation,
  snapshots: ExportSnapshot[],
): boolean {
  if (typeof window === "undefined" || !stored?.id) return false;
  const { map: conversations, corrupt } = loadConversationsRaw();
  if (corrupt) return false;
  conversations[stored.id] = stored;
  const ok = safeSetItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
  if (ok) {
    clearTombstone(stored.id);
    forkAlias.delete(stored.id);
    lastPersistedRevision.set(stored.id, stored.updatedAt ?? "");
  }
  return restoreSnapshots(snapshots) && ok;
}

/**
 * Get the currently active conversation ID
 */
export function getActiveConversationId(): string | null {
  if (typeof window === "undefined") return null;
  const current = safeGetItem(ACTIVE_ID_KEY);
  const activeId = current ?? safeGetItem(LEGACY_ACTIVE_ID_KEY);
  if (activeId && !current) {
    safeSetItem(ACTIVE_ID_KEY, activeId);
  }
  return activeId;
}

// ===================================================================
// AUTO-SAVE HELPERS
// ===================================================================

let saveTimeout: ReturnType<typeof setTimeout> | null = null;
// The data the pending timer would write. Held OUT of the timer closure so
// flushPendingSave can commit it early — a switch-away has to be able to land
// the edit, not just cancel it.
let pendingSave: {
  data: ConversationData;
  onSaveFailed?: () => void;
} | null = null;

/**
 * Debounced save - prevents too frequent writes
 */
// So the "storage full" warning fires once, not on every keystroke while full.
let warnedStorageFull = false;

function runPendingSave(): boolean {
  const pending = pendingSave;
  if (!pending) return true;
  const ok = saveConversation(pending.data);
  if (ok) {
    if (pendingSave === pending) pendingSave = null;
    warnedStorageFull = false; // recovered → allow the warning again later
  } else {
    // Keep the draft pending so a later flush/retry can still write it.
    if (warnedStorageFull === false) {
      warnedStorageFull = true;
      pending.onSaveFailed?.();
    }
  }
  return ok;
}

/**
 * Debounced save. `onSaveFailed` (if given) is called the first time a save
 * fails (e.g. quota), and not again until a save succeeds — so the caller (the
 * signals layer) can warn the user once without importing UI into this
 * framework-neutral storage module.
 */
export function debouncedSave(
  data: ConversationData,
  delay = 500,
  onSaveFailed?: () => void,
): void {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
  }
  pendingSave = { data, onSaveFailed };

  saveTimeout = setTimeout(() => {
    saveTimeout = null;
    runPendingSave();
  }, delay);
}

/**
 * Write a pending debounced save NOW. Call before replacing `conversationData`
 * with a different conversation: the next debouncedSave clears this timer and
 * the edit it was holding goes with it, so the last ≤500ms of work on the
 * outgoing conversation was simply lost (audit pass 01, RED-1). No-op when
 * nothing is pending.
 */
export function flushPendingSave(): boolean {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }
  if (!pendingSave) return true;
  return runPendingSave();
}

/** True while a debounced save is still waiting to land. */
export function hasPendingSave(): boolean {
  return pendingSave !== null;
}

/** Takes the current pending draft, if any, for emergency export. */
export function peekPendingSave(): ConversationData | null {
  return pendingSave?.data ?? null;
}

/**
 * Cancel a pending debounced save. Critical when conversationData transitions to
 * null (delete) or to a shared/foreign conversation: without this, a save
 * already scheduled with the OLD data fires ~500ms later and re-inserts the
 * just-deleted conversation (or writes shared data into the owner's store).
 * Drops the held data too — otherwise a later flush would resurrect exactly
 * what this cancel exists to prevent.
 */
export function cancelPendingSave(): void {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }
  pendingSave = null;
}

/**
 * Get storage usage stats.
 *
 * Measures the WHOLE origin, not just the conversations key. The quota is
 * shared: saved exports, local shares, the corrupt-store backup, tag tints,
 * board order, theme and sound prefs all spend from the same 5MB — so a meter
 * reading one key told users "12% full" right up to the autosave failing.
 * Summing every key (rather than a hand-kept list of the ones we remember)
 * means the gauge can't drift the next time a key is added.
 */
export function getStorageStats(): {
  used: number;
  total: number;
  percentage: number;
} {
  if (typeof window === "undefined") {
    return { used: 0, total: 0, percentage: 0 };
  }

  try {
    // Browsers bill localStorage in UTF-16 code units, key included — string
    // length is closer to what the quota actually counts than UTF-8 bytes.
    let used = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key === null) continue;
      used += key.length + (localStorage.getItem(key) ?? "").length;
    }
    const total = 5 * 1024 * 1024; // 5MB typical localStorage limit
    const percentage = (used / total) * 100;

    return { used, total, percentage };
  } catch {
    return { used: 0, total: 0, percentage: 0 };
  }
}
