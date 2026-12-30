/**
 * PorchHistoryPanel — Inline Saved Maps view right on the front page.
 *
 * Lets returning users browse, search, filter, star, delete (with undo),
 * import/export, and reopen previous ProMaps directly from the Porch tab
 * without hunting for a hidden drawer icon.
 */

import { useComputed, useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import {
  cancelPendingSave,
  deleteConversation,
  getAllConversations,
  getConversationList,
  loadConversation,
  replaceAllConversations,
  restoreConversation,
  type StoredConversation,
  toggleConversationStarred,
} from "@core/storage/localStorage.ts";
import {
  mergeBackup,
  parseBackup,
  parseBackupSnapshots,
  serializeBackup,
} from "@core/storage/backup.ts";
import {
  getAllSnapshots,
  mergeSnapshots,
  writeSnapshots,
} from "@core/storage/exportSnapshots.ts";
import { openStoredConversation } from "@signals/conversationStore.ts";
import { showToast, showUndoToast } from "@utils/toast.ts";
import { soundTick } from "@utils/sound.ts";

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

type FilterMode = "all" | "starred";

interface PorchHistoryPanelProps {
  onStartNew: () => void;
  onCountChange?: (count: number) => void;
  spanish?: boolean;
}

export default function PorchHistoryPanel(
  { onStartNew, onCountChange, spanish = false }: PorchHistoryPanelProps,
) {
  const refreshTrigger = useSignal(0);
  const filterMode = useSignal<FilterMode>("all");
  const searchQuery = useSignal("");
  const importInputRef = useRef<HTMLInputElement>(null);

  const conversations = useComputed<StoredConversation[]>(() => {
    refreshTrigger.value;
    return getConversationList();
  });

  useEffect(() => {
    onCountChange?.(conversations.value.length);
  }, [conversations.value.length]);

  const visibleConversations = useComputed<StoredConversation[]>(() => {
    let list = filterMode.value === "starred"
      ? conversations.value.filter((c) => c.starred)
      : conversations.value;
    const q = searchQuery.value.trim().toLowerCase();
    if (q) {
      list = list.filter((c) =>
        (c.conversation.title || "").toLowerCase().includes(q) ||
        (c.summary || "").toLowerCase().includes(q)
      );
    }
    return list;
  });

  function handleOpen(id: string) {
    soundTick();
    openStoredConversation(id);
  }

  function handleStar(e: MouseEvent, id: string) {
    e.stopPropagation();
    if (!toggleConversationStarred(id).ok) {
      showToast("That star didn't stick — storage is full.", "error");
    }
    refreshTrigger.value++;
  }

  function handleDelete(e: MouseEvent, id: string) {
    e.stopPropagation();
    const removed = loadConversation(id);
    const { snapshots: removedSnapshots, ok } = deleteConversation(id);
    if (!ok) {
      showToast(
        "Couldn't delete that map — it may still be here on reload.",
        "error",
      );
      return;
    }
    refreshTrigger.value++;
    if (removed) {
      const title = removed.conversation.title?.slice(0, 40) || "map";
      showUndoToast(`Deleted "${title}"`, () => {
        if (!restoreConversation(removed, removedSnapshots)) {
          showToast("Couldn't restore — storage is full.", "error");
        }
        refreshTrigger.value++;
      });
    }
  }

  function handleExport() {
    try {
      const json = serializeBackup(
        getAllConversations(),
        new Date().toISOString(),
        getAllSnapshots(),
      );
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const dateTag = new Date().toISOString().slice(0, 10);
      const a = document.createElement("a");
      a.href = url;
      a.download = `promapper-backup-${dateTag}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast("Backup downloaded", "success");
    } catch {
      showToast("Couldn't build the backup", "error");
    }
  }

  async function handleImport(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const MAX_IMPORT = 10 * 1024 * 1024;
    if (file.size > MAX_IMPORT) {
      showToast("That file's too big to be a backup (max 10MB).", "error");
      if (importInputRef.current) importInputRef.current.value = "";
      return;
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
        if (importInputRef.current) importInputRef.current.value = "";
        return;
      }
      cancelPendingSave();
      const merged = mergeBackup(getAllConversations(), parsed);
      if (!replaceAllConversations(merged)) {
        showToast("Import couldn't be saved — storage is full.", "error");
        if (importInputRef.current) importInputRef.current.value = "";
        return;
      }
      const importedSnapshots = parseBackupSnapshots(text);
      if (importedSnapshots.length) {
        writeSnapshots(mergeSnapshots(getAllSnapshots(), importedSnapshots));
      }
      refreshTrigger.value++;
      showToast(
        `Imported ${count} saved map${count === 1 ? "" : "s"}`,
        "success",
      );
    } catch {
      showToast("Import failed — file may be corrupt", "error");
    }
    if (importInputRef.current) importInputRef.current.value = "";
  }

  return (
    <section
      class="porch-history-panel"
      aria-label={spanish ? "Mapas guardados" : "Saved maps"}
    >
      <div class="porch-history-toolbar">
        <div class="porch-history-search">
          <i
            class="fa fa-magnifying-glass porch-history-search__icon"
            aria-hidden="true"
          >
          </i>
          <input
            type="search"
            value={searchQuery.value}
            onInput={(e) =>
              searchQuery.value = (e.target as HTMLInputElement).value}
            placeholder={spanish
              ? "Buscar mapas guardados…"
              : "Search saved maps…"}
            aria-label={spanish
              ? "Buscar mapas guardados"
              : "Search saved maps"}
            class="porch-history-search__input"
          />
          {searchQuery.value && (
            <button
              type="button"
              class="porch-history-search__clear"
              aria-label="Clear search"
              onClick={() => (searchQuery.value = "")}
            >
              <i class="fa fa-xmark" aria-hidden="true"></i>
            </button>
          )}
        </div>

        <div class="porch-history-toolbar__right">
          <div
            class="porch-history-filter"
            role="tablist"
            aria-label={spanish ? "Filtrar mapas" : "Filter saved maps"}
          >
            {(["all", "starred"] as FilterMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={filterMode.value === mode}
                class={`porch-history-filter__btn${
                  filterMode.value === mode ? " is-active" : ""
                }`}
                onClick={() => (filterMode.value = mode)}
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
                <span>
                  {mode === "all"
                    ? (spanish ? "Todos" : "All")
                    : (spanish ? "Favoritos" : "Starred")}
                </span>
              </button>
            ))}
          </div>

          <div class="porch-history-backup">
            <button
              type="button"
              class="porch-history-util-btn"
              onClick={() => importInputRef.current?.click()}
              data-tip={spanish
                ? "Importar respaldo JSON"
                : "Import JSON backup"}
            >
              <i class="fa fa-upload" aria-hidden="true"></i>
              <span>{spanish ? "Importar" : "Import"}</span>
            </button>
            {conversations.value.length > 0 && (
              <button
                type="button"
                class="porch-history-util-btn"
                onClick={handleExport}
                data-tip={spanish
                  ? "Exportar respaldo JSON"
                  : "Export JSON backup"}
                data-tip-align="right"
              >
                <i class="fa fa-download" aria-hidden="true"></i>
                <span>{spanish ? "Respaldo" : "Backup"}</span>
              </button>
            )}
            <input
              ref={importInputRef}
              type="file"
              accept=".json"
              style={{ display: "none" }}
              onChange={handleImport}
            />
          </div>
        </div>
      </div>

      {visibleConversations.value.length === 0
        ? (
          <div class="porch-history-empty">
            <div class="porch-history-empty__icon" aria-hidden="true">
              <i
                class={searchQuery.value.trim()
                  ? "fa fa-magnifying-glass"
                  : filterMode.value === "starred"
                  ? "fa-regular fa-star"
                  : "fa fa-history"}
              >
              </i>
            </div>
            <p class="porch-history-empty__copy">
              {searchQuery.value.trim()
                ? (spanish
                  ? `No hay mapas que coincidan con “${searchQuery.value.trim()}”.`
                  : `No saved maps matching “${searchQuery.value.trim()}”.`)
                : filterMode.value === "starred"
                ? (spanish
                  ? "Todavía no tienes mapas favoritos."
                  : "No starred maps yet. Tap the star on any map to pin it here.")
                : (spanish
                  ? "Aquí aparecerán tus mapas guardados en este dispositivo."
                  : "Your mapped conversations will live right here on this device.")}
            </p>
            {!searchQuery.value.trim() && filterMode.value === "all" && (
              <button
                type="button"
                class="porch-history-cta"
                onClick={onStartNew}
              >
                <i class="fa fa-microphone" aria-hidden="true"></i>
                <span>
                  {spanish ? "Crear tu primer mapa" : "Start a new map"}
                </span>
              </button>
            )}
          </div>
        )
        : (
          <div class="porch-history-grid">
            {visibleConversations.value.map((conv) => {
              const title = conv.conversation.title || "Untitled";
              const updatedDate = new Date(conv.updatedAt);
              const dateStr = Number.isFinite(updatedDate.getTime())
                ? dateFormatter.format(updatedDate)
                : "";
              const speakerCount = conv.transcript?.speakers?.length ?? 0;
              return (
                <article
                  key={conv.id}
                  class="porch-history-card"
                  onClick={() => handleOpen(conv.id)}
                >
                  <div class="porch-history-card__top">
                    <button
                      type="button"
                      class="porch-history-card__title"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpen(conv.id);
                      }}
                    >
                      {title}
                    </button>
                    <div class="porch-history-card__actions">
                      <button
                        type="button"
                        class={`porch-history-card__icon${
                          conv.starred ? " is-starred" : ""
                        }`}
                        aria-label={conv.starred ? "Unstar map" : "Star map"}
                        onClick={(e) => handleStar(e, conv.id)}
                      >
                        <i
                          class={conv.starred
                            ? "fa-solid fa-star"
                            : "fa-regular fa-star"}
                          aria-hidden="true"
                        >
                        </i>
                      </button>
                      <button
                        type="button"
                        class="porch-history-card__icon porch-history-card__icon--del"
                        aria-label="Delete map"
                        onClick={(e) => handleDelete(e, conv.id)}
                      >
                        <i class="fa-regular fa-trash-can" aria-hidden="true">
                        </i>
                      </button>
                    </div>
                  </div>
                  <div class="porch-history-card__meta">
                    <div class="porch-history-card__badges">
                      <span class="porch-history-badge porch-history-badge--accent">
                        {conv.nodes.length}{" "}
                        {conv.nodes.length === 1 ? "topic" : "topics"}
                      </span>
                      <span class="porch-history-badge">
                        {conv.actionItems.length}{" "}
                        {conv.actionItems.length === 1 ? "action" : "actions"}
                      </span>
                      {speakerCount > 0 && (
                        <span class="porch-history-badge">
                          {speakerCount}{" "}
                          {speakerCount === 1 ? "voice" : "voices"}
                        </span>
                      )}
                    </div>
                    <span class="porch-history-card__date">{dateStr}</span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
    </section>
  );
}
