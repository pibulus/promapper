/**
 * Notes module — Peel Stickies pack living inside ProMapper's standard
 * dashboard card and persisted inside `conversationData.noteTabs` (with
 * sticky 0 mirrored to `conversationData.notes` for 100% export/backup/share
 * parity).
 *
 * Adapted from PibStickies.swift's 5 warm peel-paper colors, subtle
 * deterministic tilt, fold-to-strip preview, and tactile dog-ear — kept
 * lean, snappy, silent (no extra audio synth), and visually native to
 * ProMapper's card chrome.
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
import { soundTick } from "@utils/sound.ts";
import {
  deterministicStickyTilt,
  nextFreshStickyColor,
  resolveStickyPalette,
  STICKY_PALETTES,
  type StickyColorId,
} from "@utils/stickyPalette.ts";
import CardHeader from "../../components/CardHeader.tsx";

const SAVE_DEBOUNCE_MS = 600;

interface NotesModuleProps {
  /** When paired inside a FlipCard, FlipCard owns the rightmost [×] button. */
  inFlipCard?: boolean;
  /** Inline S/M/L size cycler rendered when shown as a solo card. */
  sizeControl?: ComponentChildren;
  /** Animated hide callback provided by DashboardIsland. */
  onHide?: () => void;
}

function buildDefaultStickies(notes: string): NoteTab[] {
  return [
    {
      id: "note-main",
      title: "Sticky 1",
      content: notes,
      tint: "butter",
      updatedAt: new Date().toISOString(),
    },
  ];
}

function resolveStickies(): NoteTab[] {
  const data = conversationData.value;
  if (!data) return buildDefaultStickies("");
  if (data.noteTabs && data.noteTabs.length > 0) {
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
  return buildDefaultStickies(data.notes ?? "");
}

function foldedPreview(content: string): string {
  const firstLine = content
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);
  return firstLine || "Empty sticky";
}

function autoResizeTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.max(82, el.scrollHeight)}px`;
}

export default function NotesModule(
  { inFlipCard = false, sizeControl, onHide }: NotesModuleProps = {},
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Map of stickyId -> latest unsaved draft for the current conversation
  const pendingDraftsRef = useRef<{
    forId?: string;
    drafts: Map<string, string>;
  }>({ drafts: new Map() });
  const textareaMapRef = useRef<Map<string, HTMLTextAreaElement>>(new Map());

  const focusedStickyId = useSignal<string | null>(null);
  const draftVersion = useSignal(0);

  const stickies = resolveStickies();
  const readOnly = isViewingShared.value;

  function effectiveContent(tab: NoteTab): string {
    const pending = pendingDraftsRef.current;
    if (
      pending.forId === conversationData.value?.conversation.id &&
      pending.drafts.has(tab.id)
    ) {
      return pending.drafts.get(tab.id) ?? tab.content;
    }
    return tab.content;
  }

  // Subscribe to draftVersion so header Copy/Resample disabled state updates immediately while typing
  void draftVersion.value;
  const anyHasContent = stickies.some((t) =>
    effectiveContent(t).trim().length > 0
  );

  /** Persist updated stickies while mirroring sticky 0 into `notes`. */
  function writeStickies(nextStickies: NoteTab[]) {
    const current = conversationData.value;
    if (!current || isViewingShared.value) return;
    const safe = nextStickies.length > 0
      ? nextStickies
      : buildDefaultStickies("");
    conversationData.value = {
      ...current,
      notes: safe[0].content,
      noteTabs: safe,
    };
  }

  /** Flush all queued per-sticky drafts cleanly to conversationData. */
  function commit() {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const { forId, drafts } = pendingDraftsRef.current;
    if (drafts.size === 0) return;
    const snapshot = new Map(drafts);
    pendingDraftsRef.current = { drafts: new Map() };

    const current = conversationData.value;
    if (!current || current.conversation.id !== forId) return;
    if (isViewingShared.value) return;

    const currentList = current.noteTabs && current.noteTabs.length > 0
      ? current.noteTabs
      : buildDefaultStickies(current.notes ?? "");
    const now = new Date().toISOString();
    let changed = false;
    const updated = currentList.map((tab) => {
      if (!snapshot.has(tab.id)) return tab;
      const nextVal = snapshot.get(tab.id) ?? "";
      if (nextVal === tab.content && current.noteTabs?.length) return tab;
      changed = true;
      return { ...tab, content: nextVal, updatedAt: now };
    });
    if (!changed) return;

    conversationData.value = {
      ...current,
      notes: updated[0].content,
      noteTabs: updated,
    };
  }

  function queueDraft(id: string, value: string) {
    const convId = conversationData.value?.conversation.id;
    if (pendingDraftsRef.current.forId !== convId) {
      pendingDraftsRef.current = { forId: convId, drafts: new Map() };
    }
    pendingDraftsRef.current.drafts.set(id, value);
    draftVersion.value++;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(commit, SAVE_DEBOUNCE_MS);
  }

  function addSticky() {
    if (isViewingShared.value) return;
    commit();
    const latest = resolveStickies();
    const nextColor = nextFreshStickyColor(latest.map((t) => t.tint));
    const created: NoteTab = {
      id: `note_${crypto.randomUUID().slice(0, 8)}`,
      title: `Sticky ${latest.length + 1}`,
      content: "",
      tint: nextColor,
      folded: false,
      updatedAt: new Date().toISOString(),
    };
    writeStickies([...latest, created]);
    focusedStickyId.value = created.id;
    soundTick();
    requestAnimationFrame(() => {
      const ta = textareaMapRef.current.get(created.id);
      if (ta) {
        ta.focus();
        autoResizeTextarea(ta);
      }
    });
  }

  function pickColor(id: string, color: StickyColorId) {
    if (isViewingShared.value) return;
    commit();
    const latest = resolveStickies();
    const next = latest.map((t) => (t.id === id ? { ...t, tint: color } : t));
    writeStickies(next);
    soundTick();
  }

  function toggleFold(id: string) {
    if (isViewingShared.value) return;
    commit();
    const latest = resolveStickies();
    const next = latest.map((t) =>
      t.id === id ? { ...t, folded: !t.folded } : t
    );
    writeStickies(next);
    soundTick();
  }

  function peelSticky(id: string) {
    if (isViewingShared.value) return;
    commit();
    const latest = resolveStickies();
    const idx = latest.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const removed = latest[idx];

    if (latest.length <= 1) {
      // Keep one empty sticky on the desk rather than an empty void
      if (!removed.content.trim()) return;
      const cleared: NoteTab = {
        ...removed,
        content: "",
        folded: false,
        updatedAt: new Date().toISOString(),
      };
      writeStickies([cleared]);
      const ta = textareaMapRef.current.get(removed.id);
      if (ta) {
        ta.value = "";
        autoResizeTextarea(ta);
      }
      soundTick();
      showUndoToast("Cleared sticky note", () => {
        const cur = resolveStickies();
        writeStickies(cur.map((t) => (t.id === removed.id ? removed : t)));
      });
      return;
    }

    const remaining = latest.filter((t) => t.id !== id);
    writeStickies(remaining);
    if (focusedStickyId.value === id) focusedStickyId.value = null;
    soundTick();
    if (removed.content.trim().length > 0) {
      showUndoToast("Peeled off sticky note", () => {
        const cur = resolveStickies();
        const restored = [...cur];
        restored.splice(Math.min(idx, restored.length), 0, removed);
        writeStickies(restored);
      });
    }
  }

  function collectTargetText(): string {
    const focused = focusedStickyId.value
      ? stickies.find((t) => t.id === focusedStickyId.value)
      : undefined;
    if (focused) {
      const txt = effectiveContent(focused).trim();
      if (txt) return txt;
    }
    return stickies
      .map((t) => effectiveContent(t).trim())
      .filter(Boolean)
      .join("\n\n");
  }

  function resampleNotes() {
    commit();
    const text = collectTargetText();
    if (!text) return;
    void resampleIntoFreshMap(text, {
      start: "Resampling stickies into a fresh map…",
      failed: "Couldn't resample stickies.",
    });
  }

  // Sync external updates into unfocused textareas and fit heights cleanly
  useEffect(() => {
    for (const tab of stickies) {
      const ta = textareaMapRef.current.get(tab.id);
      if (!ta) continue;
      const val = effectiveContent(tab);
      if (document.activeElement !== ta && ta.value !== val) {
        ta.value = val;
      }
      autoResizeTextarea(ta);
    }
  }, [
    stickies.map((t) => `${t.id}:${t.folded ? 1 : 0}:${t.content.length}`).join(
      "|",
    ),
  ]);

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

  return (
    <div class="w-full h-full">
      <div class="dashboard-card">
        <CardHeader
          icon="fa-note-sticky"
          title="Notes"
          count={stickies.length > 1 ? stickies.length : undefined}
          actions={
            <>
              {!readOnly && (
                <button
                  type="button"
                  onClick={addSticky}
                  class="cursor-pointer"
                  data-tip="New sticky note"
                  aria-label="Add a new sticky note"
                >
                  <i class="fa fa-plus" aria-hidden="true"></i>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  commit();
                  const text = collectTargetText();
                  if (text) copyToClipboard(text);
                }}
                class="cursor-pointer"
                data-tip="Copy notes"
                aria-label="Copy sticky notes"
                disabled={!anyHasContent}
              >
                <i class="fa fa-copy" aria-hidden="true"></i>
              </button>
              {!readOnly && (
                <button
                  type="button"
                  onClick={resampleNotes}
                  class="cursor-pointer"
                  data-tip="Resample notes as a new map"
                  aria-label="Resample sticky notes as a new map"
                  disabled={!anyHasContent}
                >
                  <i class="fa fa-wand-magic-sparkles" aria-hidden="true"></i>
                </button>
              )}
            </>
          }
          sizeControl={!inFlipCard ? sizeControl : undefined}
          hideControl={!readOnly && !inFlipCard
            ? {
              moduleId: "notes",
              label: "Hide Notes card",
              onHide: () => {
                commit();
                if (onHide) onHide();
                else hideModule("notes");
              },
            }
            : undefined}
        />

        <div class="dashboard-card-body notes-module-body">
          <div class="sticky-pack" role="list" aria-label="Sticky notes">
            {stickies.map((tab) => {
              const palette = resolveStickyPalette(tab.tint);
              const tilt = deterministicStickyTilt(tab.id);
              const isFolded = Boolean(tab.folded);
              const currentText = effectiveContent(tab);
              const canPeel = !readOnly &&
                (stickies.length > 1 || currentText.trim().length > 0);

              return (
                <article
                  key={tab.id}
                  role="listitem"
                  class={`pm-sticky${isFolded ? " is-folded" : ""}`}
                  style={{
                    "--sticky-paper": palette.paper,
                    "--sticky-header": palette.header,
                    "--sticky-tilt": `${tilt}deg`,
                  }}
                >
                  <div
                    class="pm-sticky__bar"
                    onDblClick={() => toggleFold(tab.id)}
                  >
                    <div
                      class="pm-sticky__swatches"
                      role="group"
                      aria-label="Sticky paper color"
                    >
                      {STICKY_PALETTES.map((sw) => {
                        const active = sw.id === palette.id;
                        return (
                          <button
                            key={sw.id}
                            type="button"
                            disabled={readOnly}
                            class={`pm-sticky__dot${
                              active ? " is-active" : ""
                            }`}
                            style={{ "--dot-color": sw.swatch }}
                            aria-label={`${sw.label} paper`}
                            aria-pressed={active}
                            title={sw.label}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!active) pickColor(tab.id, sw.id);
                            }}
                          />
                        );
                      })}
                    </div>

                    {isFolded && (
                      <button
                        type="button"
                        class="pm-sticky__preview"
                        onClick={() => toggleFold(tab.id)}
                        title="Unfold sticky"
                      >
                        {foldedPreview(currentText)}
                      </button>
                    )}

                    <div class="pm-sticky__controls">
                      {!readOnly && (
                        <button
                          type="button"
                          class="pm-sticky__btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFold(tab.id);
                          }}
                          aria-label={isFolded
                            ? "Unfold sticky note"
                            : "Fold sticky note"}
                          title={isFolded ? "Unfold" : "Fold"}
                        >
                          <i
                            class={`fa fa-chevron-down pm-sticky__chev${
                              isFolded ? "" : " is-open"
                            }`}
                            aria-hidden="true"
                          >
                          </i>
                        </button>
                      )}
                      {canPeel && (
                        <button
                          type="button"
                          class="pm-sticky__btn pm-sticky__btn--close"
                          onClick={(e) => {
                            e.stopPropagation();
                            peelSticky(tab.id);
                          }}
                          aria-label={stickies.length > 1
                            ? "Peel off sticky note"
                            : "Clear sticky note"}
                          title={stickies.length > 1
                            ? "Peel off"
                            : "Clear sticky"}
                        >
                          <i class="fa fa-xmark" aria-hidden="true"></i>
                        </button>
                      )}
                    </div>
                  </div>

                  {!isFolded && (
                    <div class="pm-sticky__body">
                      <textarea
                        ref={(el) => {
                          if (el) {
                            textareaMapRef.current.set(tab.id, el);
                            autoResizeTextarea(el);
                          } else {
                            textareaMapRef.current.delete(tab.id);
                          }
                        }}
                        class="pm-sticky__textarea"
                        defaultValue={currentText}
                        rows={3}
                        readOnly={readOnly}
                        placeholder={readOnly
                          ? "Notes live with the original map."
                          : "Write something down…"}
                        aria-label="Sticky note text"
                        onFocus={() => {
                          focusedStickyId.value = tab.id;
                        }}
                        onInput={(e) => {
                          const ta = e.target as HTMLTextAreaElement;
                          autoResizeTextarea(ta);
                          queueDraft(tab.id, ta.value);
                        }}
                        onBlur={commit}
                      />
                      <span class="pm-sticky__dogear" aria-hidden="true" />
                    </div>
                  )}
                </article>
              );
            })}

            {!readOnly && (
              <button
                type="button"
                class="sticky-pack__add"
                onClick={addSticky}
                aria-label="Peel a new sticky note"
              >
                <i class="fa fa-plus" aria-hidden="true"></i>
                <span>New sticky</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
