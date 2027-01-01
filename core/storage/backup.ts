/**
 * Backup / Import
 *
 * Framework-neutral serialization for bulk export/import of all conversations.
 * Pure functions over StoredConversation records so they are unit-testable and
 * reusable by any UI. The emergency path deliberately bypasses any schema
 * version gate so a future format bump can never trap a user's data.
 */

import { ts } from "./dates.ts";

import { normalizeStored, type StoredConversation } from "./localStorage.ts";
import type { ExportSnapshot } from "./exportSnapshots.ts";

export const BACKUP_FORMAT = "promapper-backup";
// v2 adds `snapshots` (saved markdown exports). Backups were conversation-only,
// so "back up, wipe the browser, restore" silently lost every saved export —
// data loss in the one path users are told to trust. Reading stays tolerant:
// a v1 file just has no snapshots array.
export const BACKUP_VERSION = 2;

export interface BackupFile {
  format: string;
  version: number;
  exportedAt: string;
  conversations: StoredConversation[];
  snapshots?: ExportSnapshot[];
}

/**
 * Build a backup payload from the conversations map (+ their saved exports).
 */
export function buildBackup(
  conversations: Record<string, StoredConversation>,
  now: string,
  snapshots: ExportSnapshot[] = [],
): BackupFile {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now,
    conversations: Object.values(conversations).map(stripLocalOnlyPointers),
    snapshots,
  };
}

/**
 * Magpie file rows point at bytes in this device's Blob store, and a JSON
 * backup cannot carry bytes. Left in, they restore on a new machine as rows
 * that look completely real — right name, right size — until someone clicks
 * one and gets "that's no longer on the shelf". A backup should never contain
 * a promise it can't keep, so the pointers come out. Links, images and text
 * scraps are self-contained and travel fine.
 */
function stripLocalOnlyPointers(c: StoredConversation): StoredConversation {
  if (!c.magpie?.some((i) => i.kind === "file")) return c;
  return { ...c, magpie: c.magpie.filter((i) => i.kind !== "file") };
}

/**
 * Serialize a backup to a pretty JSON string (ready for download).
 */
export function serializeBackup(
  conversations: Record<string, StoredConversation>,
  now: string,
  // NOT optional. It defaulted to [], which let a caller quietly emit a
  // version-2 backup with zero saved exports — a file that looks complete
  // and silently loses every export on restore. Callers with none pass [].
  snapshots: ExportSnapshot[],
): string {
  return JSON.stringify(buildBackup(conversations, now, snapshots), null, 2);
}

/**
 * Pull saved exports out of a backup file. Tolerant like parseBackup: a v1
 * file (or any shape without a snapshots array) yields none rather than
 * throwing — recovery must never be trapped by a format bump.
 */
export function parseBackupSnapshots(raw: string): ExportSnapshot[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = (parsed as BackupFile)?.snapshots;
  if (!Array.isArray(list)) return [];
  return list.filter((s): s is ExportSnapshot =>
    !!s && typeof s === "object" &&
    typeof (s as ExportSnapshot).id === "string" &&
    typeof (s as ExportSnapshot).conversation_id === "string" &&
    typeof (s as ExportSnapshot).content === "string"
  );
}

/**
 * Parse + validate a backup file string into conversation records.
 *
 * Tolerant by design: accepts the wrapped { format, conversations } shape, a
 * bare array of conversations, or a bare id->conversation map. This is the
 * version-agnostic emergency-recovery path — it never rejects on a version
 * mismatch, it just salvages whatever conversations it can find. Returns a
 * keyed map ready to merge into storage. Throws only on non-JSON input.
 *
 * Every salvaged record goes through `normalizeStored` — whose own docstring
 * calls itself "belt-and-suspenders against the deliberately-permissive import
 * path", while this was the one path that never wore it. A record missing
 * `nodes`/`actionItems` (foreign shape, hand-edited file, pre-array schema)
 * was written to storage raw, and the history drawer reads those arrays
 * directly: the recovery path produced a permanent crash in the UI you'd
 * recover through. Tolerant on the way in, sound on the way out.
 */
export function parseBackup(
  raw: string,
): Record<string, StoredConversation> {
  const parsed = JSON.parse(raw);

  let list: unknown[];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && Array.isArray(parsed.conversations)) {
    list = parsed.conversations;
  } else if (parsed && typeof parsed === "object") {
    list = Object.values(parsed);
  } else {
    return {};
  }

  const out: Record<string, StoredConversation> = {};
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const conv = item as Partial<StoredConversation>;
    const id = conv.id ?? conv.conversation?.id;
    if (!id) continue;
    out[id] = normalizeStored({ ...(conv as StoredConversation), id });
  }
  return out;
}

function contentSignature(conv: StoredConversation): string {
  const norm = normalizeStored(conv);
  return JSON.stringify({
    conversation: norm.conversation,
    transcript: norm.transcript,
    nodes: norm.nodes,
    edges: norm.edges,
    actionItems: norm.actionItems,
    statusUpdates: norm.statusUpdates,
    summary: norm.summary ?? "",
    notes: norm.notes ?? "",
    noteTabs: norm.noteTabs ?? null,
    magpie: norm.magpie ?? null,
    whiteboardScene: norm.whiteboardScene ?? null,
    mapAnnotations: norm.mapAnnotations ?? null,
    detectiveSnapshots: norm.detectiveSnapshots ?? null,
    activeDetectiveSnapshotId: norm.activeDetectiveSnapshotId ?? null,
    deletedTopicLabels: norm.deletedTopicLabels ?? null,
    deletedActionDescriptions: norm.deletedActionDescriptions ?? null,
    mapLens: norm.mapLens ?? null,
  });
}

function hasSubstance(conv: StoredConversation): boolean {
  const norm = normalizeStored(conv);
  return Boolean(
    norm.transcript.text.trim() ||
      norm.conversation.transcript?.trim() ||
      norm.nodes.length ||
      norm.edges.length ||
      norm.actionItems.length ||
      norm.statusUpdates.length ||
      norm.summary?.trim() ||
      norm.notes?.trim() ||
      norm.noteTabs?.length ||
      norm.magpie?.length ||
      norm.whiteboardScene ||
      norm.mapAnnotations?.length ||
      norm.detectiveSnapshots?.length,
  );
}

function uniqueRecoveryId(
  merged: Record<string, StoredConversation>,
  id: string,
): string {
  let n = 1;
  let candidate = `${id}-recovered`;
  while (merged[candidate]) {
    n++;
    candidate = `${id}-recovered-${n}`;
  }
  return candidate;
}

export interface BackupMergePlan {
  merged: Record<string, StoredConversation>;
  /** Imported conversation id -> recovery-copy id when both sides were kept. */
  remapped: Record<string, string>;
}

/**
 * Merge imported conversations into the existing set.
 *
 * Normal newer-complete imports still replace the older record. But an
 * equal-timestamp collision with different content, or a newer record that
 * normalized into an empty/incomplete shape, is preserved as a recovery copy
 * under a fresh id instead of silently erasing local material.
 */
export function planBackupMerge(
  existing: Record<string, StoredConversation>,
  imported: Record<string, StoredConversation>,
): BackupMergePlan {
  const merged: Record<string, StoredConversation> = { ...existing };
  const remapped: Record<string, string> = {};
  for (const [id, conv] of Object.entries(imported)) {
    const current = merged[id];
    if (!current) {
      merged[id] = conv;
      continue;
    }
    if (contentSignature(conv) === contentSignature(current)) {
      // Same content: no recovery copy, but keep the newer timestamp so
      // importing a newer backup still advances the record normally.
      if (ts(conv.updatedAt) > ts(current.updatedAt)) merged[id] = conv;
      continue;
    }

    const importedTs = ts(conv.updatedAt);
    const currentTs = ts(current.updatedAt);
    const importedSubstance = hasSubstance(conv);
    const currentSubstance = hasSubstance(current);

    if (importedTs > currentTs && (importedSubstance || !currentSubstance)) {
      merged[id] = conv;
      continue;
    }
    if (importedTs < currentTs) continue;

    // Divergent tie, or a newer-but-incomplete collision: keep the current
    // map under its id and park the imported material as a recovery copy.
    const recoveryId = uniqueRecoveryId(merged, id);
    merged[recoveryId] = {
      ...conv,
      id: recoveryId,
      conversation: { ...conv.conversation, id: recoveryId },
    };
    remapped[id] = recoveryId;
  }
  return { merged, remapped };
}

/**
 * Merge imported conversations into the existing set (convenience wrapper;
 * import UI uses planBackupMerge so dependent snapshots can be remapped too).
 */
export function mergeBackup(
  existing: Record<string, StoredConversation>,
  imported: Record<string, StoredConversation>,
): Record<string, StoredConversation> {
  return planBackupMerge(existing, imported).merged;
}

/** Retarget imported export snapshots to recovery copies when ids changed. */
export function remapImportedSnapshots(
  snapshots: ExportSnapshot[],
  remapped: Record<string, string>,
): ExportSnapshot[] {
  if (!Object.keys(remapped).length) return snapshots;
  return snapshots.map((snapshot) => {
    const nextConvId = remapped[snapshot.conversation_id];
    if (!nextConvId) return snapshot;
    return {
      ...snapshot,
      id: `${snapshot.id}~${nextConvId}`,
      conversation_id: nextConvId,
    };
  });
}
