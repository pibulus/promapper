/**
 * Shared backup export, import, and undoable conversation deletion actions.
 *
 * Used by MobileHistoryMenu, PorchHistoryPanel, and DashboardIsland so all
 * three share the same v2 snapshot handling, 10MB cap, active-board
 * reconciliation, and quota-warning guarantees.
 */

import {
  deleteConversation,
  flushPendingSave,
  getAllConversations,
  loadConversation,
  peekPendingSave,
  primeConversationRevision,
  replaceAllConversations,
  restoreConversation,
} from "@core/storage/localStorage.ts";
import {
  parseBackup,
  parseBackupSnapshots,
  planBackupMerge,
  remapImportedSnapshots,
  serializeBackup,
} from "@core/storage/backup.ts";
import {
  getAllSnapshots,
  mergeSnapshots,
  writeSnapshots,
} from "@core/storage/exportSnapshots.ts";
import {
  conversationData,
  isViewingShared,
} from "@signals/conversationStore.ts";
import { downloadBlob } from "@utils/download.ts";
import { showToast, showUndoToast } from "@utils/toast.ts";

const MAX_IMPORT_BYTES = 10 * 1024 * 1024; // 10MB

export function exportFullBackup(toastMessage?: string): boolean {
  try {
    const conversations = getAllConversations();
    // The quota toast recommends exporting to save work, so the export must
    // include the open board's unsaved draft — not just what already landed on
    // disk. Read-only shared snapshots are not the user's map and stay out.
    const pendingDraft = peekPendingSave();
    const open = pendingDraft ?? conversationData.value;
    const openId = open?.conversation?.id;
    if (pendingDraft && open && openId && !isViewingShared.value) {
      const persisted = conversations[openId];
      const openUpdated = (open as { updatedAt?: string }).updatedAt ??
        persisted?.updatedAt ??
        "";
      conversations[openId] = {
        ...open,
        id: openId,
        createdAt: persisted?.createdAt ?? (open as { createdAt?: string })
          .createdAt ??
          new Date().toISOString(),
        updatedAt: openUpdated,
        starred: persisted?.starred ?? false,
      } as typeof conversations[string];
    }
    const json = serializeBackup(
      conversations,
      new Date().toISOString(),
      getAllSnapshots(),
    );
    const blob = new Blob([json], { type: "application/json" });
    const dateTag = new Date().toISOString().slice(0, 10);
    downloadBlob(blob, `promapper-backup-${dateTag}.json`);
    showToast(
      toastMessage ?? "Backup downloaded — keep it somewhere safe",
      "success",
    );
    return true;
  } catch (error) {
    console.error("Backup export failed:", error);
    showToast("Couldn't build the backup", "error");
    return false;
  }
}

export async function importBackupFile(
  file: File,
  onRefresh?: () => void,
): Promise<boolean> {
  if (file.size > MAX_IMPORT_BYTES) {
    showToast("That file's too big to be a backup (max 10MB).", "error");
    return false;
  }

  try {
    const text = await file.text();
    const parsed = parseBackup(text);
    const count = Object.keys(parsed).length;
    if (count === 0) {
      showToast(
        "No conversations found — is this a ProMapper backup?",
        "error",
      );
      return false;
    }

    // Flush and verify the open board's pending edit BEFORE merging. If it
    // didn't persist, abort with the draft still intact rather than cancelling
    // the timer and losing it.
    if (!flushPendingSave()) {
      showToast(
        "Import paused — the open map's latest edit didn't save. Free some space and try again.",
        "error",
        6000,
      );
      return false;
    }
    const before = getAllConversations();
    const { merged, remapped } = planBackupMerge(before, parsed);
    if (!replaceAllConversations(merged)) {
      showToast(
        "Import couldn't be saved — storage is full. Free some space and try again.",
        "error",
      );
      return false;
    }

    // Restore v2 saved export snapshots AFTER conversations persist cleanly.
    const importedSnapshots = remapImportedSnapshots(
      parseBackupSnapshots(text),
      remapped,
    );
    if (
      importedSnapshots.length &&
      !writeSnapshots(mergeSnapshots(getAllSnapshots(), importedSnapshots))
    ) {
      showToast(
        "Your conversations came back, but their saved exports didn't fit. Free some space and import again.",
        "warning",
        6000,
      );
    }

    // Rebind the open board ONLY if the import actually replaced it; an
    // unrelated import (or one that lost the merge) leaves the open draft alone.
    const openId = conversationData.value?.conversation.id;
    if (openId && merged[openId]) {
      for (const [id, record] of Object.entries(merged)) {
        primeConversationRevision(id, record.updatedAt ?? "");
      }
      if (merged[openId] !== before[openId]) {
        conversationData.value = merged[openId];
      }
    }

    onRefresh?.();
    showToast(
      `Imported ${count} conversation${count !== 1 ? "s" : ""}`,
      "success",
    );
    return true;
  } catch (error) {
    console.error("Backup import failed:", error);
    showToast("Import failed — file may be corrupt", "error");
    return false;
  }
}

export function deleteConversationWithUndo(
  id: string,
  title: string,
  onRefresh?: () => void,
): boolean {
  const removed = loadConversation(id);
  const wasActive = conversationData.value?.conversation.id === id;
  const { snapshots: removedSnapshots, ok } = deleteConversation(id);

  if (!ok) {
    showToast(
      "That didn't quite delete — it'll still be here when you reload.",
      "error",
    );
    return false;
  }

  if (wasActive) conversationData.value = null;
  onRefresh?.();

  if (removed) {
    const label = (title || removed.conversation.title || "conversation").slice(
      0,
      40,
    );
    showUndoToast(`Deleted "${label}"`, () => {
      if (!restoreConversation(removed, removedSnapshots)) {
        showToast(
          "Couldn't bring that back — storage is full. Free some space and try again.",
          "error",
        );
      }
      if (wasActive) conversationData.value = removed;
      onRefresh?.();
    });
  }

  return true;
}
