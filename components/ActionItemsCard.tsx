/**
 * ActionItemsCard Component
 *
 * The item is a SENTENCE (July 23): "@mabel fix the fence #garden friday".
 * @word = the person (a chip, not a form field), #word = a colored tag,
 * "when" is human words behind one clock icon. Order is drag; color is the
 * grouping. No sort MODES, no filters, no date pickers, no presets — the
 * header's sort button is a one-shot reorder gesture (newest/oldest/shuffle),
 * dealing a new manual order for drag to refine.
 */

import { useComputed, useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { toggleActionItemInList } from "@core/orchestration/conversation-ops.ts";
import { usePointerSortable } from "@utils/usePointerSortable.ts";
import { hapticBump, hapticTap } from "@utils/haptics.ts";
import {
  soundBloom,
  soundCheckoff,
  soundHover,
  soundSettle,
  soundTick,
  soundToggle,
} from "@utils/sound.ts";
import { showToast, showUndoToast } from "@utils/toast.ts";
import {
  canUndo,
  conversationData,
  isViewingShared,
  undoLastMutation,
} from "@signals/conversationStore.ts";
import { activeTopicId } from "@signals/topicLensStore.ts";
import { matchTopicEvidence } from "@utils/topicMatch.ts";
import { speakerColor } from "@core/theme/speakerColors.ts";
import {
  DOT_COLORS,
  parseQuickAdd,
  tokenizeActionText,
} from "@utils/actionTags.ts";
import Confetti from "./Confetti.tsx";

interface ActionItem {
  id: string;
  conversation_id: string;
  description: string;
  assignee: string | null;
  due_date: string | null;
  color?: string | null;
  status: "pending" | "completed";
  created_at: string;
  updated_at: string;
}

interface ActionItemsCardProps {
  actionItems: ActionItem[];
  conversationId: string;
  /** Conversation speakers — anchors each assignee's stable dot color. */
  speakers?: string[];
  onUpdateItems: (items: ActionItem[]) => void;
}

/** Optional AI-attribution fields set by the server's append merge. */
type AIFlaggedItem = ActionItem & {
  ai_checked?: boolean;
  checked_reason?: string;
};

/** Sometimes the add row's placeholder quietly teaches the sigils — most
 * mounts it just says "add one…". Hints are seasoning, not signage. */
const ADD_HINTS = [
  "fix the fence @mabel #garden",
  "tune the antenna #radio friday",
  "ask @doc about the pig",
];
function pickAddPlaceholder(): string {
  return Math.random() < 0.3
    ? ADD_HINTS[Math.floor(Math.random() * ADD_HINTS.length)]
    : "add one…";
}

export default function ActionItemsCard(
  { actionItems, conversationId, speakers = [], onUpdateItems }:
    ActionItemsCardProps,
) {
  // A `/shared/<id>` snapshot is a photo: the share API is GET-only and a URL
  // share is bytes in a link, so there is nowhere for a tick, an edit or a new
  // task to go. This card used to offer all three anyway and throw the work
  // away on refresh. Ticking has a better answer than a checkbox here — say it
  // happened on the next take and the item checks itself off on the original.
  const readOnly = isViewingShared.value;

  // State
  const visibleItems = useSignal<ActionItem[]>(actionItems);
  // Done items live behind a collapsed drawer at the list's tail — a visible
  // graveyard was crowding the card's bottom. Search auto-opens it.
  const doneOpen = useSignal(false);

  // Pointer-based drag-to-reorder (mouse + touch + pen). Declared here, above
  // the sortedActionItems computed that reads previewOrder, so there's no
  // temporal-dead-zone on previewOrder. publishItems is hoisted, so the
  // forward reference in onReorder is safe. Only pending items in manual sort
  // are reorderable; the new order is spliced back (pending then completed).
  const {
    draggingId,
    settlingId,
    previewOrder,
    onHandlePointerDown,
    onRowPointerDown,
  } = usePointerSortable({
    orderedIds: () =>
      visibleItems.value
        .filter((item) => item.status === "pending")
        .map((item) => item.id),
    onReorder: (orderedPendingIds) => {
      const byId = new Map(visibleItems.value.map((item) => [item.id, item]));
      const reorderedPending = orderedPendingIds
        .map((id) => byId.get(id))
        .filter((item): item is ActionItem => Boolean(item));
      const completed = visibleItems.value.filter(
        (item) => item.status === "completed",
      );
      publishItems([...reorderedPending, ...completed]);
      soundSettle(); // warm thunk on drop (hook already fires the haptic)
    },
  });
  const editingItemId = useSignal<string | null>(null);
  const editingDescription = useSignal("");
  const editingAssignee = useSignal("");
  const editingColor = useSignal<string | null>(null);
  const triggerConfetti = useSignal(false);
  // Where the last-item confetti bursts FROM — the checkbox that earned it.
  const confettiOrigin = useSignal<{ x: number; y: number } | undefined>(
    undefined,
  );
  const searchQuery = useSignal("");
  // Search lives behind a header button — the input only exists while open,
  // and closing it clears the filter (no stale invisible query). Tags are
  // searchable text ("#garden" finds its items) — no separate filter UI.
  const searchOpen = useSignal(false);
  // Just-checked items linger in place briefly — the checkbox pop and the
  // strikethrough get their beat — before tucking into the done drawer.
  // A SET, not a scalar: checking two items quickly must not cut the first
  // one's linger short (each id gets its own timer in lingerTimersRef).
  const lingeringIds = useSignal<ReadonlySet<string>>(new Set());
  // One-shot bump on the done-drawer toggle when an item tucks in.
  const doneBump = useSignal(false);
  // Touch-only: tapping the words unclamps them for reading (desktop reads
  // via hover title / the editor; editing on touch rides the pencil).
  const expandedItemId = useSignal<string | null>(null);
  // The quick-add line's live text (the input at the card's foot).
  const quickAddText = useSignal("");
  // A dragged text chunk (a key point, a transcript line) is hovering the
  // card — same drop-zone pattern as MagpieModule.
  const isDropTarget = useSignal(false);
  // Which item's color swatch picker is open (row-level quick picker).
  const pickingColorId = useSignal<string | null>(null);
  // Re-render tick after a tag color re-roll (colors live in localStorage).
  // Transient "just checked off" id — drives a one-shot checkbox pop. Kept
  // separate from the persistent completed state so it never replays on
  // re-render (scroll/filter/append); cleared after the animation.
  const poppingId = useSignal<string | null>(null);
  // Which item's AI-reason line is expanded (one at a time).
  const expandedReasonId = useSignal<string | null>(null);

  // Refs
  const lingerTimersRef = useRef<Map<string, number>>(new Map());
  // The confetti burst's off-switch — one at a time, cleared on unmount.
  const confettiTimerRef = useRef<number | undefined>(undefined);
  const poppingTimerRef = useRef<number | undefined>(undefined);
  // What the open editor started from — if a live-collab update rewrites the
  // item underneath the editor, we bail honestly instead of clobbering it.
  const editSnapshotRef = useRef<
    {
      description: string;
      assignee: string | null;
      color: string | null;
    } | null
  >(null);
  const selectedItemIndex = useSignal<number>(-1);
  // Set when a mouse pointerdown already toggled a checkbox, so the click that
  // follows doesn't double-toggle. Touch/pen toggle on click only (a scroll
  // flick that starts on the checkbox must not check it).
  const checkboxHandledByPointer = useRef(false);
  const listContainerRef = useRef<HTMLDivElement>(null);

  // Arrow key handler ref — always points to the current closure so the effect
  // only registers once but never goes stale.
  const arrowKeyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});

  // Picked once per mount so the placeholder doesn't flicker mid-session.
  const addPlaceholder = useRef(pickAddPlaceholder()).current;

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      for (const timer of lingerTimersRef.current.values()) {
        clearTimeout(timer);
      }
      lingerTimersRef.current.clear();
      if (confettiTimerRef.current !== undefined) {
        clearTimeout(confettiTimerRef.current);
        confettiTimerRef.current = undefined;
      }
      if (poppingTimerRef.current !== undefined) {
        clearTimeout(poppingTimerRef.current);
        poppingTimerRef.current = undefined;
      }
    };
  }, []);

  useEffect(() => {
    visibleItems.value = actionItems;
    // If a live-collab/remote update rewrote or removed the item under an
    // open editor, bail out honestly instead of clobbering the newer copy
    // on save.
    const editingId = editingItemId.value;
    const snapshot = editSnapshotRef.current;
    if (!editingId || !snapshot) return;
    const current = actionItems.find((item) => item.id === editingId);
    if (!current) {
      cancelEdit();
      showToast("That item was removed elsewhere — edit discarded", "warning");
    } else if (
      current.description !== snapshot.description ||
      (current.assignee || null) !== (snapshot.assignee || null) ||
      (current.color || null) !== (snapshot.color || null)
    ) {
      cancelEdit();
      showToast("That item changed elsewhere — reopen it to edit", "warning");
    }
  }, [actionItems]);

  const sortedActionItems = useComputed(() => {
    let processedItems = [...visibleItems.value];

    if (searchQuery.value) {
      const query = searchQuery.value.toLowerCase();
      // The chip renders "@mabel" but parseQuickAdd strips the sigil into the
      // assignee field, so the stored value is "mabel" — searching for the
      // thing you can actually SEE on screen matched nothing. #tags never had
      // this problem because they stay inline in the description.
      const bare = query.replace(/^@/, "");
      processedItems = processedItems.filter((item) =>
        item.description.toLowerCase().includes(query) ||
        item.assignee?.toLowerCase().includes(bare) ||
        item.due_date?.toLowerCase().includes(query)
      );
    }

    // Just-checked lingering items count as pending so they hold their spot
    // in the list while their checkoff animation plays.
    const lingering = lingeringIds.value;
    const completed = processedItems.filter((item) =>
      item.status === "completed" && !lingering.has(item.id)
    );
    const pending = processedItems.filter((item) =>
      item.status === "pending" || lingering.has(item.id)
    );

    // Order is manual — drag is the sort. While dragging, render the pending
    // group in the live preview order.
    const preview = previewOrder.value;
    let orderedPending = pending;
    if (preview) {
      const byId = new Map(pending.map((item) => [item.id, item]));
      const fromPreview = preview
        .map((id) => byId.get(id))
        .filter((item): item is ActionItem => Boolean(item));
      const seen = new Set(preview);
      const rest = pending.filter((item) => !seen.has(item.id));
      orderedPending = [...fromPreview, ...rest];
    }

    return [...orderedPending, ...completed];
  });

  // Rows actually on screen — the done drawer may be closed, and keyboard
  // nav/selection must never land on a hidden row. Search auto-opens done
  // (you're looking for something; don't make it a two-step find).
  const doneShown = useComputed(() =>
    doneOpen.value || Boolean(searchQuery.value)
  );
  const renderedItems = useComputed(() =>
    doneShown.value ? sortedActionItems.value : sortedActionItems.value.filter(
      (item) => item.status !== "completed" || lingeringIds.value.has(item.id),
    )
  );

  // The drawer label bumps whenever a completed item actually LANDS in it —
  // a local tuck after the linger, an undo restoring a done item, a remote
  // sync. Watching the count catches every arrival path, not just the tuck.
  const tuckedCount = useComputed(() =>
    visibleItems.value.filter((item) =>
      item.status === "completed" && !lingeringIds.value.has(item.id)
    ).length
  );
  const prevTuckedRef = useRef(0);
  useEffect(() => {
    const count = tuckedCount.value;
    const grew = count > prevTuckedRef.current;
    prevTuckedRef.current = count;
    if (!grew) return;
    doneBump.value = true;
    const timer = setTimeout(() => {
      doneBump.value = false;
    }, 450);
    return () => clearTimeout(timer);
  }, [tuckedCount.value]);

  // Reset keyboard selection when list length changes
  useEffect(() => {
    selectedItemIndex.value = -1;
  }, [renderedItems.value.length]);

  // Keep the arrow key handler ref current on every render — this avoids the
  // stale closure problem without re-registering the event listener.
  arrowKeyHandlerRef.current = (e: KeyboardEvent) => {
    if (renderedItems.value.length === 0) return;
    // An open editor owns the keyboard entirely — Enter on a preset BUTTON
    // inside it must not fall through and toggle the row being edited.
    if (editingItemId.value !== null) return;
    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      selectedItemIndex.value = Math.min(
        selectedItemIndex.value + 1,
        renderedItems.value.length - 1,
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      selectedItemIndex.value = Math.max(selectedItemIndex.value - 1, 0);
    } else if (e.key === "Enter" && selectedItemIndex.value >= 0) {
      e.preventDefault();
      const item = renderedItems.value[selectedItemIndex.value];
      if (item) toggleActionItem(item.id);
    } else if (
      (e.key === "e" || e.key === "F2") && selectedItemIndex.value >= 0
    ) {
      e.preventDefault();
      const item = renderedItems.value[selectedItemIndex.value];
      if (item) {
        startEditing(
          item.id,
          item.description,
          item.assignee,
          item.color ?? null,
        );
      }
    }
  };

  // Register the arrow key listener once — the ref keeps the handler current
  useEffect(() => {
    const container = listContainerRef.current;
    if (!container) return;
    const handler = (e: KeyboardEvent) => arrowKeyHandlerRef.current(e);
    container.addEventListener("keydown", handler);
    return () => container.removeEventListener("keydown", handler);
  }, []);

  // ===================================================================
  // HANDLERS
  // ===================================================================

  function publishItems(items: ActionItem[]) {
    visibleItems.value = items;
    onUpdateItems(items);
  }

  // End an item's linger hold: kill its timer and drop it from the set.
  function stopLinger(itemId: string) {
    const timer = lingerTimersRef.current.get(itemId);
    if (timer !== undefined) {
      clearTimeout(timer);
      lingerTimersRef.current.delete(itemId);
    }
    if (lingeringIds.value.has(itemId)) {
      const next = new Set(lingeringIds.value);
      next.delete(itemId);
      lingeringIds.value = next;
    }
  }

  function toggleActionItem(itemId: string) {
    const target = visibleItems.value.find((item) => item.id === itemId);
    // Completing is the rewarding beat (warm chime + firm buzz); un-completing
    // is a quiet tick.
    if (target?.status === "completed") {
      hapticTap();
      soundTick();
      // Un-checking during the linger = a changed mind; cancel the tuck.
      stopLinger(itemId);
    } else {
      hapticBump();
      // Escalation: if THIS checkoff finishes the whole list, play the warmer
      // bloom cue and trigger confetti instead of the per-item tick — a little payoff for clearing it.
      const wasLast = visibleItems.value.length > 0 &&
        visibleItems.value.every((i) =>
          i.id === itemId || i.status === "completed"
        );
      if (wasLast) {
        soundBloom();
        // Burst from the checkbox that cleared the list (works for keyboard
        // toggles too — we look the row up, not the pointer).
        const box = listContainerRef.current?.querySelector(
          `[data-row-id="${itemId}"] .action-item-checkbox-button`,
        )?.getBoundingClientRect();
        confettiOrigin.value = box
          ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
          : undefined;
        triggerConfetti.value = true;
        // Tracked and restarted, like the linger timers below. Untracked, two
        // checkoffs inside a second meant the FIRST item's timer switched the
        // confetti off mid-burst for the second — and nothing cleared it on
        // unmount either.
        if (confettiTimerRef.current !== undefined) {
          clearTimeout(confettiTimerRef.current);
        }
        confettiTimerRef.current = setTimeout(() => {
          confettiTimerRef.current = undefined;
          triggerConfetti.value = false;
        }, 1000) as unknown as number;
      } else {
        soundCheckoff();
      }
      // One-shot pop on the moment of completion (the rewarding beat).
      poppingId.value = itemId;
      if (poppingTimerRef.current !== undefined) {
        clearTimeout(poppingTimerRef.current);
      }
      poppingTimerRef.current = setTimeout(() => {
        poppingTimerRef.current = undefined;
        if (poppingId.value === itemId) poppingId.value = null;
      }, 240) as unknown as number;
      // Hold the checked row in place while the pop + strikethrough play,
      // then tuck it into the done drawer (the tuckedCount effect bumps the
      // drawer toggle when it lands). Per-item timers: concurrent checkoffs
      // each get their full hold.
      const previous = lingerTimersRef.current.get(itemId);
      if (previous !== undefined) clearTimeout(previous);
      lingeringIds.value = new Set(lingeringIds.value).add(itemId);
      lingerTimersRef.current.set(
        itemId,
        setTimeout(() => {
          lingerTimersRef.current.delete(itemId);
          if (!lingeringIds.value.has(itemId)) return;
          const next = new Set(lingeringIds.value);
          next.delete(itemId);
          lingeringIds.value = next;
        }, 900) as unknown as number,
      );
    }
    // The manual-override rule (strip AI flags + stamp updated_at) lives in
    // the shared pure op — same seam the store and tests use.
    publishItems(
      toggleActionItemInList(
        visibleItems.value,
        itemId,
        new Date().toISOString(),
      ),
    );
  }

  // Shared creation path: one raw sentence in, one item out. @word →
  // assignee, #tags stay inline. Used by the quick-add row and by dropping
  // text (a summary line, a key point, a transcript chunk) onto the card.
  function addItemFromText(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const { description, assignee } = parseQuickAdd(trimmed);
    if (!description) return false;
    const now = new Date().toISOString();
    publishItems([...visibleItems.value, {
      id: crypto.randomUUID(),
      conversation_id: conversationId ||
        visibleItems.value[0]?.conversation_id || "",
      description,
      assignee,
      due_date: null,
      status: "pending",
      created_at: now,
      updated_at: now,
    }]);
    return true;
  }

  function submitQuickAdd() {
    if (!addItemFromText(quickAddText.value)) return;
    quickAddText.value = "";
    soundBloom();
  }

  function startEditing(
    itemId: string,
    currentDescription: string,
    currentAssignee: string | null,
    currentColor: string | null,
  ) {
    // A shared snapshot is a photo — there's nowhere for an edit to land.
    if (isViewingShared.value) return;
    // Switching rows mid-edit SAVES the previous draft — the old silent
    // cancelEdit() here was a no-warning text eater when you clicked
    // another row's pencil (blur skips saving for in-card targets).
    if (editingItemId.value && editingItemId.value !== itemId) {
      saveEdit();
    }
    editSnapshotRef.current = {
      description: currentDescription,
      assignee: currentAssignee,
      color: currentColor,
    };
    editingItemId.value = itemId;
    editingDescription.value = currentDescription;
    editingAssignee.value = currentAssignee || "";
    editingColor.value = currentColor || null;
  }

  function saveEdit() {
    if (!editingItemId.value) return;
    if (!editingDescription.value.trim()) {
      cancelEdit();
      return;
    }

    const existing = visibleItems.value.find(
      (item) => item.id === editingItemId.value,
    );
    // The item vanished mid-edit (deleted here or remotely) — nothing to
    // save onto, and a publish would broadcast a pointless no-op.
    if (!existing) {
      cancelEdit();
      return;
    }
    // No-change guard: click-to-edit means rows open casually — a look
    // around that touches nothing must not stamp updated_at or push a sync.
    const description = editingDescription.value.trim();
    const assignee = editingAssignee.value.trim() || null;
    const color = editingColor.value || null;
    if (
      existing.description === description &&
      (existing.assignee || null) === assignee &&
      (existing.color || null) === color
    ) {
      cancelEdit();
      return;
    }
    publishItems(
      visibleItems.value.map((item) =>
        item.id === editingItemId.value
          ? {
            ...item,
            description,
            assignee,
            color,
            updated_at: new Date().toISOString(),
          }
          : item
      ),
    );
    soundTick();

    cancelEdit();
  }

  function cancelEdit() {
    const closingId = editingItemId.value;
    editingItemId.value = null;
    editingDescription.value = "";
    editingAssignee.value = "";
    editingColor.value = null;
    editSnapshotRef.current = null;
    // Return focus to the row the editor came from — otherwise closing the
    // editor (Esc / Ctrl+Enter) drops keyboard focus onto <body>. Skipped
    // when another editor opened in the same beat (row switch).
    if (closingId) {
      requestAnimationFrame(() => {
        if (editingItemId.value !== null) return;
        const row = listContainerRef.current?.querySelector(
          `[data-row-id="${closingId}"]`,
        ) as HTMLElement | null;
        row?.focus();
      });
    }
  }

  // Same no-change guard saveEdit has, and for the same reason: a look
  // around that touches nothing must not stamp updated_at or push a sync
  // (publishItems routes through withUndo, which arms on reference change —
  // a no-op write would silently overwrite a live undo snapshot).
  function setItemColor(itemId: string, color: string | null) {
    const current = visibleItems.value.find((i) => i.id === itemId);
    if (!current || (current.color || null) === (color || null)) return;
    const updatedItems = visibleItems.value.map((item) =>
      item.id === itemId
        ? { ...item, color, updated_at: new Date().toISOString() }
        : item
    );
    publishItems(updatedItems);
  }

  // Delete immediately; the undo toast is the safety net (no confirm modal —
  // that's the app's danger law: calm recession + undo, not alarm friction).
  function deleteItem(itemId: string) {
    // Deleting a mid-linger item must also kill its timer, or the dangling
    // timeout bumps the drawer 900ms later over nothing.
    stopLinger(itemId);
    const removed = visibleItems.value.find((item) => item.id === itemId);
    publishItems(visibleItems.value.filter((item) => item.id !== itemId));
    if (canUndo()) {
      const label = removed?.description?.slice(0, 40) || "item";
      showUndoToast(`Deleted "${label}"`, undoLastMutation);
    }
  }

  function toggleSearch() {
    searchOpen.value = !searchOpen.value;
    if (!searchOpen.value) searchQuery.value = "";
  }

  // Sort stays MANUAL (the July 23 law: order is drag). This button is a bulk
  // reorder GESTURE, not a mode: each press deals the pending rows one new
  // manual order — newest → oldest → shuffle — which drag can then refine.
  // Completed rows keep their place in the done drawer.
  const sortCycleRef = useRef(0);
  function cycleSort() {
    const mode = (["newest", "oldest", "shuffle"] as const)[
      sortCycleRef.current % 3
    ];
    sortCycleRef.current++;
    const pending = visibleItems.value.filter((i) => i.status === "pending");
    const completed = visibleItems.value.filter(
      (i) => i.status === "completed",
    );
    let dealt: ActionItem[];
    if (mode === "shuffle") {
      dealt = [...pending];
      for (let i = dealt.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [dealt[i], dealt[j]] = [dealt[j], dealt[i]];
      }
    } else {
      dealt = [...pending].sort((a, b) =>
        mode === "newest"
          ? b.created_at.localeCompare(a.created_at)
          : a.created_at.localeCompare(b.created_at)
      );
    }
    publishItems([...dealt, ...completed]);
    soundSettle();
    showToast(
      mode === "newest"
        ? "Newest first"
        : mode === "oldest"
        ? "Oldest first"
        : "Shuffled",
      "info",
      1500,
    );
  }

  // Bulk complete/clear live on the flip side (Overview back) only — done
  // items fade hard on the front, no divider chrome between the groups.

  // ===================================================================
  // RENDER
  // ===================================================================

  return (
    <>
      <Confetti
        trigger={triggerConfetti.value}
        origin={confettiOrigin.value}
        particleCount={40}
        spread={70}
      />
      <div class="w-full h-full">
        <div
          class={`dashboard-card action-items-card${
            isDropTarget.value ? " magpie-card--dropping" : ""
          }`}
          onDragOver={(e) => {
            // preventDefault first: otherwise a read-only shared card isn't a
            // drop target and the browser navigates the tab to the dropped
            // text/link instead.
            e.preventDefault();
            if (readOnly) return;
            isDropTarget.value = true;
          }}
          onDragLeave={(e) => {
            const to = e.relatedTarget as Node | null;
            if (!to || !(e.currentTarget as Node).contains(to)) {
              isDropTarget.value = false;
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            isDropTarget.value = false;
            if (readOnly) return;
            const text = e.dataTransfer?.getData("text/plain")?.trim();
            if (text && addItemFromText(text)) soundBloom();
          }}
        >
          <div class="dashboard-card-header">
            <div class="card-header-title">
              <span class="card-header-icon" aria-hidden="true">
                <i class="fa fa-list-check"></i>
              </span>
              <h3 class="card-header-heading">Actions</h3>
              {visibleItems.value.length > 0 && (
                <span class="card-header-count">
                  {visibleItems.value.length - tuckedCount.value > 0
                    ? `${visibleItems.value.length - tuckedCount.value} open`
                    : `${visibleItems.value.length} done`}
                </span>
              )}
            </div>
            {
              /* card-header-actions like every other card — ZipList handoff
                lives on the Overview flip side so front controls stay focused
                on sorting and finding tasks. */
            }
            <div class="card-header-actions">
              {!readOnly && visibleItems.value.length > 1 && (
                <button
                  type="button"
                  onClick={cycleSort}
                  onMouseEnter={soundHover}
                  aria-label="Reorder tasks — newest, oldest, or shuffled"
                  data-tip="Sort: newest / oldest / shuffle"
                >
                  <i class="fa fa-arrow-down-wide-short" aria-hidden="true"></i>
                </button>
              )}
              <button
                type="button"
                onClick={toggleSearch}
                onMouseEnter={soundHover}
                class={searchOpen.value ? "is-active" : undefined}
                aria-label={searchOpen.value ? "Close search" : "Search tasks"}
                aria-pressed={searchOpen.value}
                data-tip="Search"
                data-tip-align="right"
              >
                <i class="fa fa-magnifying-glass" aria-hidden="true"></i>
              </button>
            </div>
          </div>

          {
            /* Search input — only exists while open (filters + sort live in
              the header pulldown; no permanent chrome row at all) */
          }
          {searchOpen.value && (
            <div class="action-items-search">
              <input
                type="text"
                value={searchQuery.value}
                onInput={(e) => {
                  searchQuery.value = (e.target as HTMLInputElement).value;
                  soundTick(); // play typing sound
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") toggleSearch();
                }}
                placeholder="Search tasks…"
                aria-label="Search action items"
                autoFocus
                class="action-items-search__input w-full rounded-lg px-2.5 py-1.5 focus:outline-none font-mono"
              />
            </div>
          )}

          {/* List */}
          <div
            ref={listContainerRef}
            tabIndex={0}
            class="action-items-scroll overflow-y-auto focus-visible:outline-none"
          >
            {sortedActionItems.value.length === 0
              ? (
                visibleItems.value.length === 0
                  ? (
                    <div class="empty-state">
                      {
                        /* Just the greeter — the quiet add row below is the
                        affordance (it's always there, just type). */
                      }
                      <div class="empty-state-face" aria-hidden="true">
                        ( • ᴗ • )
                      </div>
                    </div>
                  )
                  : (
                    // Text only — Inter, no icon badge (the big grey circle
                    // read as noise, and mono is for machine text).
                    <div class="empty-state">
                      <div class="empty-state-text">Nothing matches</div>
                    </div>
                  )
              )
              : (
                <div class="action-items-list">
                  {(() => {
                    // Tag colors re-read after a re-roll (the tick is the
                    // dependency; colors themselves live in localStorage).
                    const lingering = lingeringIds.value;
                    const activeTopicNode = activeTopicId.value
                      ? conversationData.value?.nodes.find(
                        (n) => n.id === activeTopicId.value,
                      ) ?? null
                      : null;
                    const topicMatchedActionIds = activeTopicNode
                      ? matchTopicEvidence(
                        activeTopicNode,
                        conversationData.value,
                      ).matchingActionIds
                      : null;
                    const isPendingRow = (row: ActionItem) =>
                      row.status === "pending" || lingering.has(row.id);
                    const pendingRows = sortedActionItems.value.filter(
                      isPendingRow,
                    );
                    const completedRows = sortedActionItems.value.filter(
                      (row) => !isPendingRow(row),
                    );
                    // doneIndex >= 0 marks a row inside the done drawer — it
                    // gets the staggered reveal when the drawer opens.
                    const renderRow = (
                      item: ActionItem,
                      index: number,
                      doneIndex = -1,
                    ) => {
                      const isDragging = draggingId.value === item.id;
                      const isSettling = settlingId.value === item.id;
                      const isEditing = editingItemId.value === item.id;
                      const canDrag = item.status === "pending" &&
                        !searchQuery.value && !isEditing && !readOnly;
                      const isSelected = selectedItemIndex.value === index;

                      return (
                        <div
                          key={item.id}
                          data-row-id={item.id}
                          data-sortable-id={canDrag ? item.id : undefined}
                          // Focusable (not tabbable) so the closing editor
                          // can hand keyboard focus back to its row.
                          tabIndex={-1}
                          onPointerDown={(e) =>
                            canDrag && onRowPointerDown(e, item.id)}
                          onClick={() => selectedItemIndex.value = index}
                          class={`action-item-card relative${
                            item.status === "completed" ? " is-completed" : ""
                          }${isEditing ? " is-editing" : ""}${
                            isSelected ? " is-selected" : ""
                          }${
                            topicMatchedActionIds?.has(item.id)
                              ? " is-topic-match"
                              : ""
                          }${isDragging ? " is-lifting is-dragging" : ""}${
                            isSettling ? " is-settling" : ""
                          }${doneIndex >= 0 ? " done-enter" : ""}`}
                          style={{
                            // pan-y keeps native vertical scroll on draggable
                            // rows; the long-press grab (usePointerSortable)
                            // takes over once it fires. Anything stricter
                            // would kill scrolling over the list on touch.
                            touchAction: canDrag ? "pan-y" : undefined,
                            ...(doneIndex >= 0
                              ? { "--stagger": String(doneIndex) }
                              : {}),
                          }}
                        >
                          {
                            /* THE EDITOR IS THE ROW, GROWN: same card, same
                              spine — the textarea holds the words where they
                              already were and the extras unfold underneath
                              (no second box, no jump-cut). */
                          }
                          {isEditing && (
                            <div class="action-edit relative z-[2]">
                              <textarea
                                aria-label="Edit description"
                                value={editingDescription.value}
                                ref={(el) => {
                                  if (!el) return;
                                  // Auto-grow to fit the words (no scrollbar,
                                  // no resize nub)
                                  el.style.height = "auto";
                                  el.style.height = `${el.scrollHeight}px`;
                                  // First mount: focus with the caret at the
                                  // END (autoFocus lands it at the start)
                                  if (el.dataset.focused !== "true") {
                                    el.dataset.focused = "true";
                                    el.focus();
                                    el.setSelectionRange(
                                      el.value.length,
                                      el.value.length,
                                    );
                                  }
                                }}
                                onInput={(e) => {
                                  const field = e
                                    .target as HTMLTextAreaElement;
                                  editingDescription.value = field.value;
                                  field.style.height = "auto";
                                  field.style.height =
                                    `${field.scrollHeight}px`;
                                  soundTick(); // typing sound
                                }}
                                onKeyDown={(e) => {
                                  if (
                                    (e.ctrlKey || e.metaKey) &&
                                    e.key === "Enter"
                                  ) {
                                    e.preventDefault();
                                    saveEdit();
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    cancelEdit();
                                  }
                                }}
                                onBlur={(e) => {
                                  const related = (e as FocusEvent)
                                    .relatedTarget as HTMLElement | null;
                                  // Don't save if focus moved to controls
                                  // inside THIS editor (.action-edit). The
                                  // old any-card check let a click on
                                  // ANOTHER row's pencil skip the save.
                                  if (
                                    related &&
                                    related.closest(".action-edit")
                                  ) return;
                                  if (editingDescription.value.trim()) {
                                    saveEdit();
                                  } else {
                                    cancelEdit();
                                  }
                                }}
                                placeholder="What needs doing?"
                                class="action-edit-text"
                              />

                              {
                                /* Everything below the words unfolds in —
                                  who + when chips, then the actions. */
                              }
                              <div class="action-edit-extras">
                                <div class="action-edit-extras-inner">
                                  <div class="action-edit-meta">
                                    {
                                      /* Two plain words-in fields — no
                                        dropdowns, no pickers, no presets. */
                                    }
                                    <label
                                      class={`action-edit-chip${
                                        editingAssignee.value.trim()
                                          ? " has-value"
                                          : ""
                                      }`}
                                    >
                                      <i
                                        class="fa fa-at"
                                        aria-hidden="true"
                                        // Identity echo: the sigil wears the
                                        // person's color once a name exists
                                        style={editingAssignee.value.trim()
                                          ? {
                                            // Deepened, not raw: the bare
                                            // palette hex on card cream runs
                                            // 2.81-3.82:1. 70% keeps the most
                                            // identity colour that still
                                            // clears AA (4.69-5.93:1).
                                            color: `color-mix(in srgb, ${
                                              speakerColor(
                                                editingAssignee.value.trim(),
                                                speakers,
                                              )
                                            } 70%, var(--soft-black))`,
                                          }
                                          : undefined}
                                      >
                                      </i>
                                      <input
                                        type="text"
                                        value={editingAssignee.value}
                                        onInput={(e) => {
                                          editingAssignee.value = (e
                                            .target as HTMLInputElement)
                                            .value;
                                          soundTick();
                                        }}
                                        placeholder="who"
                                        aria-label="Person"
                                        class="action-edit-chip-input"
                                      />
                                    </label>
                                    <div
                                      class="action-color-picker"
                                      role="group"
                                      aria-label="Pick a color"
                                    >
                                      {DOT_COLORS.map((c) => (
                                        <button
                                          type="button"
                                          key={c}
                                          class={`action-color-swatch${
                                            editingColor.value === c
                                              ? " is-selected"
                                              : ""
                                          }`}
                                          style={{ "--dot-color": c }}
                                          aria-label="Set this item's color"
                                          onMouseEnter={soundHover}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            editingColor.value =
                                              editingColor.value === c
                                                ? null
                                                : c;
                                            soundTick();
                                          }}
                                        />
                                      ))}
                                    </div>
                                  </div>

                                  <div class="action-edit-footer">
                                    <button
                                      type="button"
                                      onMouseEnter={soundHover}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        cancelEdit();
                                      }}
                                      class="action-edit-cancel"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      onMouseEnter={soundHover}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        saveEdit();
                                      }}
                                      disabled={!editingDescription.value
                                        .trim()}
                                      class="action-edit-save"
                                    >
                                      Save
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </div>
                          )}
                          {!isEditing && (() => {
                            const hasMeta = Boolean(
                              item.assignee ||
                                item.color ||
                                pickingColorId.value === item.id,
                            );
                            return (
                              <div class="grid grid-cols-[auto_auto_1fr] gap-2 items-start relative z-[2]">
                                {/* Left-rail Drag Handle (mouse/pen: press to grab; touch: long-press the row) */}
                                <div class="action-item-rail flex items-center pt-1">
                                  {canDrag
                                    ? (
                                      <i
                                        class="fa fa-grip-vertical drag-handle"
                                        title="Drag to reorder"
                                        onPointerDown={(e) =>
                                          onHandlePointerDown(e, item.id)}
                                      >
                                      </i>
                                    )
                                    : (
                                      <div class="drag-handle-placeholder">
                                      </div>
                                    )}
                                </div>

                                {/* Checkbox leads the item beside the quiet left rail */}
                                <div class="flex items-center pt-0.5">
                                  <button
                                    type="button"
                                    onMouseEnter={soundHover}
                                    disabled={readOnly}
                                    onPointerDown={(event) => {
                                      event.stopPropagation();
                                      if (event.pointerType === "mouse") {
                                        event.preventDefault();
                                        checkboxHandledByPointer.current = true;
                                        toggleActionItem(item.id);
                                      }
                                    }}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      if (checkboxHandledByPointer.current) {
                                        checkboxHandledByPointer.current =
                                          false;
                                        return;
                                      }
                                      toggleActionItem(item.id);
                                    }}
                                    onKeyDown={(event) => {
                                      if (
                                        event.key !== "Enter" &&
                                        event.key !== " "
                                      ) {
                                        return;
                                      }
                                      event.preventDefault();
                                      event.stopPropagation();
                                      toggleActionItem(item.id);
                                    }}
                                    class={`action-item-checkbox-button${
                                      item.status === "completed"
                                        ? " is-checked"
                                        : ""
                                    }${
                                      poppingId.value === item.id
                                        ? " is-popping"
                                        : ""
                                    }`}
                                    title={item.assignee
                                      ? `Assigned to ${item.assignee}`
                                      : undefined}
                                    role="checkbox"
                                    aria-checked={item.status === "completed"}
                                    aria-label={`Mark ${item.description} as ${
                                      item.status === "completed"
                                        ? "pending"
                                        : "completed"
                                    }`}
                                  >
                                    {item.status === "completed" && (
                                      <i
                                        class="fa fa-check"
                                        aria-hidden="true"
                                      >
                                      </i>
                                    )}
                                  </button>
                                </div>

                                {/* Content */}
                                <div class="action-item-content flex flex-col gap-1.5 min-w-0 w-full">
                                  {
                                    /* Two-line clamp keeps every row the same
                                            shape. Desktop: click the words to
                                            edit them in place (hover title
                                            reads the full text). Touch: a tap
                                            UNCLAMPS to read — no keyboard pop
                                            for "just reading". */
                                  }
                                  <p
                                    class={`action-item-description leading-relaxed${
                                      item.status === "completed"
                                        ? " is-completed"
                                        : ""
                                    }${
                                      expandedItemId.value === item.id
                                        ? " is-expanded"
                                        : ""
                                    }`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      selectedItemIndex.value = index;
                                      if (matchMedia("(hover: none)").matches) {
                                        expandedItemId.value =
                                          expandedItemId.value === item.id
                                            ? null
                                            : item.id;
                                        return;
                                      }
                                      startEditing(
                                        item.id,
                                        item.description,
                                        item.assignee,
                                        item.color ?? null,
                                      );
                                    }}
                                    // Full text on hover (truncated rows), native so it wraps.
                                    title={item.description}
                                  >
                                    {
                                      /* The sentence, tokenized: #tags render
                                        as colored chips in place. */
                                    }
                                    {tokenizeActionText(item.description).map(
                                      (token, ti) =>
                                        token.kind === "tag"
                                          ? (
                                            <span
                                              key={ti}
                                              class="action-tag-chip"
                                            >
                                              #{token.value}
                                            </span>
                                          )
                                          : <span key={ti}>{token.raw}</span>,
                                    )}
                                  </p>

                                  {/* Metadata + inline row controls on the right edge (clear of text) */}
                                  {(hasMeta || !readOnly) && (
                                    <div class="action-item-footer">
                                      <div class="action-item-meta">
                                        {item.assignee && (
                                          <span
                                            class="action-person-chip"
                                            style={{
                                              "--person-color": speakerColor(
                                                item.assignee,
                                                speakers,
                                              ),
                                            }}
                                          >
                                            @{item.assignee}
                                          </span>
                                        )}
                                        {pickingColorId.value === item.id
                                          ? (
                                            <div
                                              class="action-color-picker"
                                              role="group"
                                              aria-label="Pick a color"
                                            >
                                              {DOT_COLORS.map((c) => (
                                                <button
                                                  type="button"
                                                  key={c}
                                                  class={`action-color-swatch${
                                                    item.color === c
                                                      ? " is-selected"
                                                      : ""
                                                  }`}
                                                  style={{ "--dot-color": c }}
                                                  aria-label="Set this item's color"
                                                  onMouseEnter={soundHover}
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    setItemColor(
                                                      item.id,
                                                      item.color === c
                                                        ? null
                                                        : c,
                                                    );
                                                    pickingColorId.value = null;
                                                  }}
                                                />
                                              ))}
                                            </div>
                                          )
                                          : item.color && (
                                            <button
                                              type="button"
                                              onMouseEnter={soundHover}
                                              class="action-color-dot"
                                              style={{
                                                "--dot-color": item.color,
                                              }}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                pickingColorId.value = item.id;
                                              }}
                                              data-tip="Change color"
                                              aria-label="Change this item's color"
                                            />
                                          )}
                                      </div>

                                      {!readOnly && (
                                        <div
                                          class={`action-item-actions${
                                            pickingColorId.value === item.id
                                              ? " is-hidden"
                                              : ""
                                          }`}
                                        >
                                          {!item.color &&
                                            item.status === "pending" && (
                                            <button
                                              type="button"
                                              onMouseEnter={soundHover}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                pickingColorId.value = item.id;
                                              }}
                                              class="action-item-icon-btn"
                                              aria-label={`Add a color to "${item.description}"`}
                                              title="Add a color"
                                            >
                                              <i
                                                class="fa fa-circle text-xs"
                                                aria-hidden="true"
                                              >
                                              </i>
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onMouseEnter={soundHover}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              startEditing(
                                                item.id,
                                                item.description,
                                                item.assignee,
                                                item.color ?? null,
                                              );
                                            }}
                                            class="action-item-icon-btn"
                                            aria-label={`Edit "${item.description}"`}
                                            title="Edit"
                                          >
                                            <i
                                              class="fa fa-pencil text-xs"
                                              aria-hidden="true"
                                            >
                                            </i>
                                          </button>
                                          <button
                                            type="button"
                                            onMouseEnter={soundHover}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              deleteItem(item.id);
                                            }}
                                            class="action-item-icon-btn action-item-icon-btn--delete"
                                            aria-label={`Delete "${item.description}"`}
                                            title="Delete (undoable)"
                                          >
                                            <i
                                              class="fa fa-times text-xs"
                                              aria-hidden="true"
                                            >
                                            </i>
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  {
                                    /* AI self-checkoff — make the magic take
                                          a bow. Chip shows when the AI flipped
                                          this item; tap reveals what it heard.
                                          Fields vanish on manual toggle (by
                                          design) and the chip goes with them. */
                                  }
                                  {(item as AIFlaggedItem).ai_checked && (
                                    // aria-live: the checked_reason paragraph
                                    // mounts on tap — announce it.
                                    <div
                                      class="action-item-ai"
                                      aria-live="polite"
                                    >
                                      <button
                                        type="button"
                                        onMouseEnter={soundHover}
                                        class="action-item-chip action-item-chip--ai px-3 py-1 rounded text-xs"
                                        aria-expanded={expandedReasonId
                                          .value === item.id}
                                        onClick={() =>
                                          expandedReasonId.value =
                                            expandedReasonId.value ===
                                                item.id
                                              ? null
                                              : item.id}
                                        title="This updated itself from the conversation — tap for why"
                                      >
                                        {item.status === "completed"
                                          ? "ticked itself off"
                                          : "reopened itself"}
                                      </button>
                                      {expandedReasonId.value === item.id &&
                                        (item as AIFlaggedItem)
                                          .checked_reason &&
                                        (
                                          <p class="action-item-ai-reason">
                                            "{(item as AIFlaggedItem)
                                              .checked_reason}"
                                          </p>
                                        )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      );
                    };

                    return (
                      <>
                        {pendingRows.map((item, i) => renderRow(item, i))}
                        {
                          /* Done drawer — completed items rest behind this
                            slim divider-toggle; search peeks inside it. */
                        }
                        {completedRows.length > 0 && (
                          <button
                            type="button"
                            onMouseEnter={soundHover}
                            class={`action-done-toggle font-mono${
                              doneShown.value ? " is-open" : ""
                            }${doneBump.value ? " is-bumping" : ""}`}
                            onClick={() => {
                              doneOpen.value = !doneOpen.value;
                              soundToggle(doneOpen.value);
                            }}
                            aria-expanded={doneShown.value}
                          >
                            <i class="fa fa-chevron-down" aria-hidden="true">
                            </i>
                            <span>{completedRows.length} done</span>
                          </button>
                        )}
                        {doneShown.value &&
                          completedRows.map((item, i) =>
                            renderRow(item, pendingRows.length + i, i)
                          )}
                      </>
                    );
                  })()}
                </div>
              )}
          </div>

          {
            /* The quiet add row — always here, just type. One sentence in,
              one item out: @word names the person, #tags group the work.
              Enter keeps focus for the next thought. */
          }
          {/* No quick-add on a snapshot — a new task would have no home. */}
          {!readOnly && (
            <form
              class="action-quickadd"
              onSubmit={(e) => {
                e.preventDefault();
                submitQuickAdd();
              }}
            >
              <input
                type="text"
                class="action-quickadd-input"
                value={quickAddText.value}
                onInput={(e) => {
                  quickAddText.value = (e.target as HTMLInputElement).value;
                }}
                placeholder={addPlaceholder}
                aria-label="Add an action item — @word names the person, #tags group the work"
                data-tip="@who and #tags go right in the sentence"
                maxLength={500}
              />
            </form>
          )}
        </div>
      </div>

      {
        /* Delete + clear-done confirm modals removed on purpose: destructive
          actions here are calm + immediately undoable via toast (the old
          clear-done modal even claimed "cannot be undone" while showing an
          Undo toast). Safety comes from the undo seam, not alarm friction. */
      }
    </>
  );
}
