/**
 * Mobile History Menu Island - Slide-out Drawer
 *
 * Mobile-optimized conversation history with touch-friendly controls
 *
 * Features: starring, All/Starred filter, backup export & import
 */

import { useComputed, useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import {
  flushPendingSave,
  getConversationList,
  getStorageStats,
  type StoredConversation,
  toggleConversationStarred,
} from "../core/storage/localStorage.ts";
import {
  conversationData,
  historyDrawerOpen as isOpen,
  openStoredConversation,
} from "@signals/conversationStore.ts";
import { resetModules } from "@signals/moduleStore.ts";
import {
  deleteConversationWithUndo,
  exportFullBackup,
  importBackupFile,
} from "../utils/backupActions.ts";
import { formatBytes } from "../utils/drShrink.ts";
import { useBodyScrollLock } from "../utils/useOverlay.ts";
import { showToast } from "../utils/toast.ts";

// Cache date formatter outside component to avoid recreating
const dateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

type FilterMode = "all" | "starred";

export default function MobileHistoryMenu() {
  const refreshTrigger = useSignal(0);
  const showConfirmDelete = useSignal<string | null>(null);
  const filterMode = useSignal<FilterMode>("all");
  const searchQuery = useSignal("");
  const importInputRef = useRef<HTMLInputElement>(null);

  // Memoize conversations list - only recalculates when refreshTrigger changes
  const conversations = useComputed<StoredConversation[]>(() => {
    refreshTrigger.value; // Depend on this to trigger refresh
    return getConversationList();
  });

  // Filtered view — star + search
  const visibleConversations = useComputed<StoredConversation[]>(() => {
    let list = filterMode.value === "starred"
      ? conversations.value.filter((c) => c.starred)
      : conversations.value;

    const q = searchQuery.value.trim().toLowerCase();
    if (q) {
      list = list.filter((c) =>
        (c.conversation.title || "").toLowerCase().includes(q)
      );
    }
    return list;
  });

  // Date-grouped conversations for the list. Groups: Today / Yesterday /
  // This Week / Older. Each group is { label, items }.
  const groupedConversations = useComputed(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const day = now.getDate();
    const today = new Date(y, m, day);
    const yesterday = new Date(y, m, day - 1);
    // This Monday (or today if it's Monday) — calendar arithmetic stays DST-safe.
    const dow = today.getDay(); // 0=Sun
    const monday = new Date(y, m, day - (dow === 0 ? 6 : dow - 1));

    const groups: { label: string; items: StoredConversation[] }[] = [
      { label: "Today", items: [] },
      { label: "Yesterday", items: [] },
      { label: "This Week", items: [] },
      { label: "Older", items: [] },
    ];

    for (const conv of visibleConversations.value) {
      const d = new Date(conv.updatedAt);
      if (!Number.isFinite(d.getTime())) {
        groups[3].items.push(conv);
        continue;
      }
      const dateOnly = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      if (dateOnly.getTime() >= today.getTime()) {
        groups[0].items.push(conv);
      } else if (dateOnly.getTime() >= yesterday.getTime()) {
        groups[1].items.push(conv);
      } else if (dateOnly.getTime() >= monday.getTime()) {
        groups[2].items.push(conv);
      } else {
        groups[3].items.push(conv);
      }
    }

    return groups.filter((g) => g.items.length > 0);
  });

  // Local-storage usage, recomputed whenever the saved set changes. Surfacing
  // this makes the 5MB localStorage ceiling observable — the signal that tells
  // us (later) whether an IndexedDB migration is actually warranted.
  const storage = useComputed(() => {
    refreshTrigger.value; // re-read after any save/delete/import
    return getStorageStats();
  });

  // Load conversations on mount
  useEffect(() => {
    refreshTrigger.value++;
  }, []);

  // Lock body scroll while the drawer is open so iOS momentum scroll inside
  // the list doesn't chain through to the page behind it.
  useBodyScrollLock(isOpen.value);

  // Escape closes the delete confirmation (keyboard parity with the buttons).
  useEffect(() => {
    if (!showConfirmDelete.value) return;
    function onKeydown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelDelete();
      }
    }
    globalThis.addEventListener("keydown", onKeydown);
    return () => globalThis.removeEventListener("keydown", onKeydown);
  }, [showConfirmDelete.value]);

  // Escape closes the drawer itself — every other overlay in the app has
  // this, and without it the open drawer blocks the whole page for keyboard
  // users. Guarded so the delete-confirm handler above wins while it's up.
  useEffect(() => {
    if (!isOpen.value || showConfirmDelete.value) return;
    function onKeydown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        isOpen.value = false;
      }
    }
    globalThis.addEventListener("keydown", onKeydown);
    return () => globalThis.removeEventListener("keydown", onKeydown);
  }, [isOpen.value, showConfirmDelete.value]);

  // Refresh list when conversationData changes (debounced)
  useEffect(() => {
    if (conversationData.value) {
      const timeout = setTimeout(() => {
        refreshTrigger.value++;
      }, 150);
      return () => clearTimeout(timeout);
    }
  }, [conversationData.value]);

  function refreshList() {
    refreshTrigger.value++;
  }

  function handleLoad(id: string) {
    if (openStoredConversation(id)) {
      isOpen.value = false; // Close drawer after loading
    }
  }

  function handleDelete(id: string) {
    showConfirmDelete.value = id;
  }

  function confirmDelete() {
    if (showConfirmDelete.value) {
      const id = showConfirmDelete.value;
      const target = conversations.value.find((c) => c.id === id);
      deleteConversationWithUndo(
        id,
        target?.conversation.title ?? "",
        refreshList,
      );
      showConfirmDelete.value = null;
    }
  }

  function cancelDelete() {
    showConfirmDelete.value = null;
  }

  function handleNew() {
    // Going to null makes the autosave effect CANCEL the pending save (it can't
    // tell "new" from "deleted"), so flush first or the last edit is dropped
    // deliberately rather than raced away.
    flushPendingSave();
    resetModules();
    conversationData.value = null;
    isOpen.value = false;
  }

  function handleToggleStar(e: MouseEvent, id: string) {
    e.stopPropagation();
    // A star writes the whole conversations map, so it's the small write most
    // likely to meet a full store — and it lit up in the UI either way.
    if (!toggleConversationStarred(id).ok) {
      showToast("That star didn't stick — storage is full.", "error");
    }
    refreshList();
  }

  // ===================================================================
  // BACKUP — EXPORT & IMPORT
  // ===================================================================
  function handleExport() {
    exportFullBackup(
      "Backup downloaded — maps, actions, notes, and the open board's unsaved draft. Audio takes stay on this device.",
    );
  }

  async function handleImportFile(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    await importBackupFile(file, refreshList);
    // Reset so the same file can be re-imported if needed
    if (importInputRef.current) importInputRef.current.value = "";
  }

  const activeId = conversationData.value?.conversation.id;

  return (
    <>
      {
        /* The drawer opens from the header History icon (both landing and
          conversation headers) — the old floating trigger pill collided
          with the footer dials. */
      }

      {/* Backdrop */}
      {isOpen.value && (
        <div
          class="fixed inset-0 history-drawer-backdrop"
          onClick={() => (isOpen.value = false)}
        />
      )}

      {
        /* Slide-out Drawer. inert while closed — it's only translated
          off-screen, so without this its whole content stays in the Tab
          order and screen-reader tree while invisible. */
      }
      <div
        class={`history-drawer history-drawer-panel fixed ${
          isOpen.value ? "is-open" : "is-closed"
        }`}
        aria-hidden={!isOpen.value}
        // @ts-ignore inert is valid HTML; Preact's types lag behind
        inert={!isOpen.value ? true : undefined}
      >
        {/* Header — shared dashboard module wash + 1.5px ink border */}
        <div class="dashboard-card-header history-drawer-header">
          <div class="card-header-title">
            <span class="card-header-icon" aria-hidden="true">
              <i class="fa fa-history"></i>
            </span>
            <h2 class="card-header-heading">
              Saved maps
            </h2>
            {conversations.value.length > 0 && (
              <span class="card-header-count">
                {conversations.value.length}
              </span>
            )}
          </div>
          <div class="card-header-actions">
            <button
              type="button"
              onClick={() => (isOpen.value = false)}
              class="history-drawer-close"
              aria-label="Close history"
            >
              <i class="fa fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
        </div>

        {/* New Conversation Button */}
        <div class="history-drawer__new">
          <button
            type="button"
            onClick={handleNew}
            class="history-drawer-new-btn"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            New conversation
          </button>
        </div>

        {/* All / Starred segmented filter */}
        <div class="history-filter-row">
          <div
            class="history-filter-segmented"
            role="tablist"
            aria-label="Filter saved maps"
          >
            {(["all", "starred"] as FilterMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={filterMode.value === mode}
                onClick={() => {
                  filterMode.value = mode;
                  searchQuery.value = "";
                }}
                class={`history-filter-btn${
                  filterMode.value === mode ? " is-active" : ""
                }`}
              >
                {mode === "starred" && (
                  <i
                    class={filterMode.value === "starred"
                      ? "fa-solid fa-star"
                      : "fa-regular fa-star"}
                    aria-hidden="true"
                  >
                  </i>
                )}
                <span>{mode === "all" ? "All" : "Starred"}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Search */}
        <div class="history-search">
          <div class="history-search-wrap">
            <i
              class="fa fa-magnifying-glass history-search__icon"
              aria-hidden="true"
            >
            </i>
            <input
              type="text"
              value={searchQuery.value}
              onInput={(e) =>
                searchQuery.value = (e.target as HTMLInputElement).value}
              placeholder="Search saved maps"
              aria-label="Search conversations"
              class="history-search-input"
            />
            {searchQuery.value && (
              <button
                type="button"
                class="history-search__clear"
                onClick={() => (searchQuery.value = "")}
                aria-label="Clear search"
              >
                <i class="fa fa-xmark" aria-hidden="true"></i>
              </button>
            )}
          </div>
        </div>

        {/* Conversation List */}
        <div class="history-drawer__list space-y-3">
          {groupedConversations.value.length === 0
            ? (
              <div class="history-empty-state">
                <div class="history-empty-icon" aria-hidden="true">
                  <i
                    class={searchQuery.value.trim()
                      ? "fa fa-magnifying-glass"
                      : filterMode.value === "starred"
                      ? "fa-regular fa-star"
                      : "fa fa-history"}
                  >
                  </i>
                </div>
                <p class="history-empty-copy">
                  {searchQuery.value.trim()
                    ? (
                      <>
                        No maps matching &ldquo;{searchQuery.value.trim()}
                        &rdquo;.
                      </>
                    )
                    : filterMode.value === "starred"
                    ? (
                      <>
                        No starred maps yet.<br />
                        Tap the{" "}
                        <i class="fa-regular fa-star" aria-hidden="true"></i>
                        {" "}
                        on any map to pin it here.
                      </>
                    )
                    : (
                      <>
                        No saved maps yet.<br />
                        Start a fresh map to populate the drawer.
                      </>
                    )}
                </p>
              </div>
            )
            : (
              groupedConversations.value.map((group) => (
                <div key={group.label}>
                  <div class="history-date-group">{group.label}</div>
                  <div class="history-group-items">
                    {group.items.map((conv) => {
                      const isActive = activeId === conv.id;
                      const fullTitle = conv.conversation.title || "Untitled";
                      const truncatedTitle = fullTitle.length > 35
                        ? `${fullTitle.substring(0, 35)}…`
                        : fullTitle;
                      // Use cached date formatter for better performance
                      const updatedDate = new Date(conv.updatedAt);
                      const dateStr = Number.isFinite(updatedDate.getTime())
                        ? dateFormatter.format(updatedDate)
                        : "";

                      return (
                        <div
                          key={conv.id}
                          class={`history-item history-drawer__item${
                            isActive ? " active" : ""
                          }`}
                        >
                          <div class="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => handleLoad(conv.id)}
                              class="history-item-main flex-1 text-left bg-transparent border-none cursor-pointer p-0"
                            >
                              <h3
                                title={fullTitle}
                                class="history-item-heading"
                              >
                                {truncatedTitle}
                              </h3>
                              <div class="flex flex-wrap items-center gap-1.5 mt-1.5">
                                <span class="history-item-badge history-item-badge--accent">
                                  {conv.nodes.length} topics
                                </span>
                                <span class="history-item-badge history-item-badge--soft">
                                  {conv.actionItems.length} items
                                </span>
                              </div>
                              <p class="history-item-date">
                                {dateStr}
                              </p>
                            </button>

                            <div class="history-item-actions">
                              {/* Star toggle */}
                              <button
                                type="button"
                                onClick={(e) => handleToggleStar(e, conv.id)}
                                title={conv.starred
                                  ? "Unstar"
                                  : "Star conversation"}
                                aria-label={conv.starred
                                  ? "Unstar map"
                                  : "Star map"}
                                class={`history-action-btn history-star-btn${
                                  conv.starred ? " is-starred" : ""
                                }`}
                              >
                                <i
                                  class={conv.starred
                                    ? "fa-solid fa-star"
                                    : "fa-regular fa-star"}
                                  aria-hidden="true"
                                >
                                </i>
                              </button>

                              {/* Delete */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDelete(conv.id);
                                }}
                                class="history-action-btn history-delete-btn"
                                data-tip="Delete"
                                data-tip-align="right"
                                aria-label="Delete map"
                              >
                                <i
                                  class="fa-regular fa-trash-can"
                                  aria-hidden="true"
                                >
                                </i>
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
        </div>

        {/* Backup / Restore footer */}
        <div class="history-drawer-footer">
          {/* Storage meter — makes the local-space ceiling visible */}
          <div class="history-storage">
            <div class="history-storage__meta">
              <span>
                {conversations.value.length} saved
              </span>
              <span
                class="history-storage__size"
                title="Conversations are stored in this browser's local storage (about 5MB). Export a backup to keep them safe."
              >
                {formatBytes(storage.value.used)} ·{" "}
                {Math.round(storage.value.percentage)}%
              </span>
            </div>
            {
              /* Track + fill. Fill uses the theme accent; as it nears full it
                recedes (desaturates/dims) rather than turning red — per the
                visual contract, warning = recession, never alarm. */
            }
            <div
              class="history-storage__track"
              role="progressbar"
              aria-valuenow={Math.round(storage.value.percentage)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Local storage used"
            >
              <div
                class={`history-storage__fill${
                  storage.value.percentage >= 80 ? " is-high" : ""
                }`}
                style={{
                  width: `${
                    storage.value.used > 0
                      ? Math.min(100, Math.max(2, storage.value.percentage))
                      : 0
                  }%`,
                }}
              />
            </div>
          </div>

          {/* Labeled backup utility pills */}
          <div class="history-backup-row">
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              class="history-backup-btn"
              title="Merge from a backup file"
              aria-label="Import backup file"
            >
              <i class="fa fa-upload" aria-hidden="true"></i>
              <span>Import</span>
            </button>

            <button
              type="button"
              onClick={handleExport}
              class="history-backup-btn"
              title="Save a JSON backup"
              aria-label="Export JSON backup"
            >
              <i class="fa fa-download" aria-hidden="true"></i>
              <span>Export backup</span>
            </button>

            {/* Hidden file input */}
            <input
              ref={importInputRef}
              type="file"
              accept=".json"
              style={{ display: "none" }}
              onChange={handleImportFile}
            />
          </div>
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {showConfirmDelete.value && (
        <div
          class="history-delete-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) cancelDelete();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Delete this conversation?"
            class="history-delete-dialog"
          >
            <h3 class="history-delete-dialog__title">
              Delete this conversation?
            </h3>
            <p class="history-delete-dialog__copy">
              This removes the conversation and all its data. You'll have a few
              seconds to undo if you change your mind.
            </p>
            <div class="history-delete-dialog__actions">
              <button
                type="button"
                onClick={confirmDelete}
                class="history-delete-dialog__btn history-delete-dialog__btn--confirm"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={cancelDelete}
                // Focus lands on the safe action when the dialog opens.
                autofocus
                class="history-delete-dialog__btn history-delete-dialog__btn--cancel"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
