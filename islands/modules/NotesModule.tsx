/**
 * Notes module — multi-note scratch hub that lives INSIDE the conversation
 * JSON (same persistence path as the whiteboard scene): autosaved with the
 * conversation, rides shares and backups.
 *
 * Tab 0 always mirrors `conversationData.notes` so exports, backups, and
 * existing single-note flows stay 100% compatible while users can spin up
 * multiple tabbed notes (`Scratch`, `Clues`, `Quotes`, ...) in one card.
 */

import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { useSignal } from "@preact/signals";
import {
  conversationData,
  isViewingShared,
} from "@signals/conversationStore.ts";
import type { NoteTab } from "@core/types/conversation-data.ts";
import { hideModule } from "@signals/moduleStore.ts";
import { flushPendingSave } from "@core/storage/localStorage.ts";
import { copyToClipboard, showUndoToast } from "@utils/toast.ts";
import { resampleIntoFreshMap } from "@utils/resample.ts";
import { soundBloom, soundTick } from "@utils/sound.ts";

const SAVE_DEBOUNCE_MS = 800;

const NOTE_TINTS = [
  "",
  "var(--speaker-0, #f03892)",
  "var(--speaker-2, #e05614)",
  "var(--speaker-3, #10a36e)",
  "var(--speaker-1, #2f6bff)",
] as const;

interface NotesModuleProps {
  /** When paired inside a FlipCard, FlipCard owns the rightmost [×] button. */
  inFlipCard?: boolean;
  /** Inline S/M/L size cycler rendered when shown as a solo card. */
  sizeControl?: ComponentChildren;
  /** Animated hide callback provided by DashboardIsland. */
  onHide?: () => void;
}

function buildDefaultTabs(notes: string): NoteTab[] {
  return [
    {
      id: "note-main",
      title: "Scratch",
      content: notes,
      updatedAt: new Date().toISOString(),
    },
  ];
}

function resolveTabs(): NoteTab[] {
  const data = conversationData.value;
  if (!data) return buildDefaultTabs("");
  if (data.noteTabs && data.noteTabs.length > 0) {
    // Keep tab 0 aligned if external code wrote to `data.notes` directly
    const first = data.noteTabs[0];
    if (
      typeof data.notes === "string" &&
      data.notes !== first.content &&
      data.noteTabs.length === 1 &&
      !first.content
    ) {
      return [{ ...first, content: data.notes }];
    }
    return data.noteTabs;
  }
  return buildDefaultTabs(data.notes ?? "");
}

export default function NotesModule(
  { inFlipCard = false, sizeControl, onHide }: NotesModuleProps = {},
) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<
    { tabId: string; value: string; forId?: string } | null
  >(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const tabs = resolveTabs();
  const activeTabId = useSignal<string>(tabs[0]?.id ?? "note-main");
  const renamingTabId = useSignal<string | null>(null);
  const renameValue = useSignal("");

  const activeTab = tabs.find((t) => t.id === activeTabId.value) ?? tabs[0];
  const activeContent = activeTab?.content ?? "";
  const hasContent = useSignal(activeContent.trim().length > 0);

  /** Persist updated tabs array cleanly while mirroring tab 0 to `notes`. */
  function writeTabs(nextTabs: NoteTab[]) {
    const current = conversationData.value;
    if (!current || isViewingShared.value) return;
    const safeTabs = nextTabs.length > 0 ? nextTabs : buildDefaultTabs("");
    conversationData.value = {
      ...current,
      notes: safeTabs[0].content,
      noteTabs: safeTabs,
    };
  }

  /** Write the pending note now (debounce timer or not). Safe to call twice. */
  function commit() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    const current = conversationData.value;
    if (!current || current.conversation.id !== p.forId) return;
    if (isViewingShared.value) return;

    const currentTabs = current.noteTabs && current.noteTabs.length > 0
      ? current.noteTabs
      : buildDefaultTabs(current.notes ?? "");
    const targetIdx = currentTabs.findIndex((t) => t.id === p.tabId);
    const idx = targetIdx >= 0 ? targetIdx : 0;
    if (currentTabs[idx]?.content === p.value && current.noteTabs?.length) {
      return;
    }

    const now = new Date().toISOString();
    const updated = currentTabs.map((t, i) =>
      i === idx ? { ...t, content: p.value, updatedAt: now } : t
    );
    conversationData.value = {
      ...current,
      notes: updated[0].content,
      noteTabs: updated,
    };
  }

  function save(value: string) {
    hasContent.value = value.trim().length > 0;
    pending.current = {
      tabId: activeTab?.id ?? "note-main",
      value,
      forId: conversationData.value?.conversation.id,
    };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(commit, SAVE_DEBOUNCE_MS);
  }

  function selectTab(id: string) {
    if (id === activeTab?.id) return;
    commit();
    activeTabId.value = id;
    const next = tabs.find((t) => t.id === id);
    const content = next?.content ?? "";
    if (taRef.current) taRef.current.value = content;
    hasContent.value = content.trim().length > 0;
    soundTick();
  }

  function addTab() {
    if (isViewingShared.value) return;
    commit();
    const latest = resolveTabs();
    const nextNum = latest.length + 1;
    const tint = NOTE_TINTS[nextNum % NOTE_TINTS.length];
    const created: NoteTab = {
      id: `note_${crypto.randomUUID().slice(0, 8)}`,
      title: `Note ${nextNum}`,
      content: "",
      ...(tint ? { tint } : {}),
      updatedAt: new Date().toISOString(),
    };
    writeTabs([...latest, created]);
    activeTabId.value = created.id;
    hasContent.value = false;
    soundBloom();
    requestAnimationFrame(() => {
      if (taRef.current) {
        taRef.current.value = "";
        taRef.current.focus();
      }
    });
  }

  function cycleTabTint(id: string) {
    if (isViewingShared.value) return;
    commit();
    const latest = resolveTabs();
    const nextTabs = latest.map((t) => {
      if (t.id !== id) return t;
      const curIdx = NOTE_TINTS.indexOf(
        (t.tint ?? "") as (typeof NOTE_TINTS)[number],
      );
      const nextTint = NOTE_TINTS[(curIdx + 1) % NOTE_TINTS.length];
      return { ...t, tint: nextTint || undefined };
    });
    writeTabs(nextTabs);
    soundTick();
  }

  function commitRenameTab(id: string) {
    const trimmed = renameValue.value.trim().slice(0, 24);
    renamingTabId.value = null;
    if (!trimmed || isViewingShared.value) return;
    commit();
    const latest = resolveTabs();
    writeTabs(latest.map((t) => (t.id === id ? { ...t, title: trimmed } : t)));
  }

  function removeTab(id: string) {
    if (isViewingShared.value) return;
    commit();
    const latest = resolveTabs();
    if (latest.length <= 1) return;
    const removedIdx = latest.findIndex((t) => t.id === id);
    if (removedIdx < 0) return;
    const removed = latest[removedIdx];
    const remaining = latest.filter((t) => t.id !== id);
    writeTabs(remaining);
    if (activeTabId.value === id) {
      const fallback = remaining[Math.max(0, removedIdx - 1)] ?? remaining[0];
      activeTabId.value = fallback.id;
      if (taRef.current) taRef.current.value = fallback.content;
      hasContent.value = fallback.content.trim().length > 0;
    }
    soundTick();
    if (removed.content.trim().length > 0) {
      showUndoToast(`Removed "${removed.title}"`, () => {
        const cur = resolveTabs();
        const restored = [...cur];
        restored.splice(Math.min(removedIdx, restored.length), 0, removed);
        writeTabs(restored);
        activeTabId.value = removed.id;
        if (taRef.current) taRef.current.value = removed.content;
        hasContent.value = removed.content.trim().length > 0;
      });
    }
  }

  // Sync DOM textarea when active tab or external updates change
  useEffect(() => {
    const ta = taRef.current;
    if (ta && document.activeElement !== ta && ta.value !== activeContent) {
      ta.value = activeContent;
      hasContent.value = activeContent.trim().length > 0;
    }
  }, [activeContent, activeTab?.id]);

  // Ensure activeTabId stays valid if tabs changed
  useEffect(() => {
    if (!tabs.some((t) => t.id === activeTabId.value) && tabs[0]) {
      activeTabId.value = tabs[0].id;
    }
  }, [tabs.length]);

  useEffect(() => {
    return () => commit();
  }, []);

  useEffect(() => {
    const flush = () => {
      commit();
      flushPendingSave();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    globalThis.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      globalThis.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  function resampleNotes() {
    commit();
    void resampleIntoFreshMap(taRef.current?.value ?? activeContent, {
      start: "Resampling note into a fresh map…",
      failed: "Couldn't resample note.",
    });
  }

  return (
    <div class="w-full h-full">
      <div class="dashboard-card">
        <div class="dashboard-card-header">
          <div class="card-header-title">
            <span class="card-header-icon" aria-hidden="true">
              <i class="fa fa-note-sticky"></i>
            </span>
            <h3 class="card-header-heading">Notes</h3>
            {tabs.length > 1 && (
              <span class="card-header-count">{tabs.length}</span>
            )}
          </div>
          <div class="card-header-actions">
            {!isViewingShared.value && (
              <button
                type="button"
                onClick={addTab}
                class="cursor-pointer"
                data-tip="Add note tab"
                aria-label="Add a new note tab"
              >
                <i class="fa fa-plus" aria-hidden="true"></i>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const value = taRef.current?.value ?? "";
                if (value.trim()) copyToClipboard(value);
              }}
              class="cursor-pointer"
              data-tip="Copy active note"
              aria-label="Copy active note"
              disabled={!hasContent.value}
            >
              <i class="fa fa-copy" aria-hidden="true"></i>
            </button>
            {!isViewingShared.value && (
              <button
                type="button"
                onClick={resampleNotes}
                class="cursor-pointer"
                data-tip="Resample note as a new map"
                aria-label="Resample note as new map"
                disabled={!hasContent.value}
              >
                <i class="fa fa-wand-magic-sparkles" aria-hidden="true"></i>
              </button>
            )}
            {!inFlipCard && sizeControl}
            {!isViewingShared.value && !inFlipCard && (
              <button
                type="button"
                onClick={() => {
                  commit();
                  if (onHide) onHide();
                  else hideModule("notes");
                }}
                class="card-header-btn--ghost"
                data-tip="Hide card"
                data-tip-align="right"
                aria-label="Hide Notes card"
              >
                <i class="fa fa-xmark" aria-hidden="true"></i>
              </button>
            )}
          </div>
        </div>

        {/* Multi-note tab strip (always accessible for fast collecting) */}
        {(tabs.length > 1 || !isViewingShared.value) && (
          <div class="notes-tabs-bar" role="tablist" aria-label="Note tabs">
            {tabs.map((tab) => {
              const isSelected = tab.id === activeTab?.id;
              const isRenaming = renamingTabId.value === tab.id;
              return (
                <div
                  key={tab.id}
                  class={`notes-tab${isSelected ? " is-active" : ""}`}
                  style={tab.tint ? { "--note-tint": tab.tint } : undefined}
                >
                  {isSelected && !isViewingShared.value && !isRenaming && (
                    <button
                      type="button"
                      class="notes-tab__tint"
                      onClick={(e) => {
                        e.stopPropagation();
                        cycleTabTint(tab.id);
                      }}
                      title="Cycle note tint"
                      aria-label="Cycle note tint"
                    />
                  )}
                  {isRenaming
                    ? (
                      <input
                        type="text"
                        class="notes-tab__input"
                        value={renameValue.value}
                        maxLength={24}
                        autoFocus
                        aria-label="Rename note tab"
                        onInput={(e) =>
                          renameValue.value =
                            (e.target as HTMLInputElement).value}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRenameTab(tab.id);
                          if (e.key === "Escape") {
                            renamingTabId.value = null;
                          }
                        }}
                        onBlur={() =>
                          commitRenameTab(tab.id)}
                      />
                    )
                    : (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        class="notes-tab__btn"
                        onClick={() => selectTab(tab.id)}
                        onDblClick={() => {
                          if (isViewingShared.value) {
                            return;
                          }
                          renamingTabId.value = tab.id;
                          renameValue.value = tab.title;
                        }}
                        title={isViewingShared.value
                          ? tab.title
                          : "Click to switch · Double-click to rename"}
                      >
                        {!isSelected && tab.tint && (
                          <span class="notes-tab__dot" aria-hidden="true" />
                        )}
                        <span class="truncate">{tab.title}</span>
                      </button>
                    )}
                  {!isViewingShared.value && tabs.length > 1 && !isRenaming && (
                    <button
                      type="button"
                      class="notes-tab__close"
                      aria-label={`Remove ${tab.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeTab(tab.id);
                      }}
                    >
                      <i class="fa fa-xmark" aria-hidden="true"></i>
                    </button>
                  )}
                </div>
              );
            })}
            {!isViewingShared.value && (
              <button
                type="button"
                class="notes-tab-add"
                onClick={addTab}
                aria-label="New note tab"
                title="Add note tab"
              >
                <i class="fa fa-plus" aria-hidden="true"></i>
              </button>
            )}
          </div>
        )}

        <div
          class="dashboard-card-body notes-module-body"
          style={activeTab?.tint
            ? { "--note-tint": activeTab.tint }
            : undefined}
        >
          <textarea
            ref={taRef}
            class="notes-module-textarea"
            defaultValue={activeContent}
            onInput={(e) => save((e.target as HTMLTextAreaElement).value)}
            onBlur={commit}
            readOnly={isViewingShared.value}
            placeholder={isViewingShared.value
              ? "Notes live with the original — this is a snapshot."
              : "Jot clues, stray quotes, or side threads…"}
            aria-label={`Note: ${activeTab?.title ?? "Scratch"}`}
          />
        </div>
      </div>
    </div>
  );
}
