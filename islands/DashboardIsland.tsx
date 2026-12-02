/**
 * Dashboard Island - Simplified with Extracted Components
 *
 * Clean grid layout coordinating cards. Every card is a draggable cell
 * (useGridSortable): grab a header, the dense grid re-packs around you,
 * the arrangement persists in @signals/boardOrderStore.
 */

import {
  conversationData,
  isViewingShared,
} from "@signals/conversationStore.ts";
import { renameSpeaker, setActionItems } from "@signals/actionItemsStore.ts";
import {
  activeSpeakerFilter,
  filterTranscriptBySpeaker,
  transcriptFlipFrontNonce,
} from "@signals/topicLensStore.ts";
import {
  clearCompletedActionItems,
  completeAllActionItems,
} from "@core/orchestration/conversation-ops.ts";
import { liveSession } from "@signals/liveSessionStore.ts";
import { sendWhiteboardUpdate } from "@signals/partyService.ts";
import { remoteWhiteboardUpdate } from "@signals/partyConnectionStore.ts";
import { mergeWhiteboardScenes } from "@core/realtime/whiteboardScene.ts";
import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { useSignal } from "@preact/signals";
import { hapticTap } from "@utils/haptics.ts";
import { soundTick } from "@utils/sound.ts";
import { showToast } from "@utils/toast.ts";
import { ensureApiSession } from "@utils/apiAuth.ts";
import CardSizeButton from "../components/CardSizeButton.tsx";
import TranscriptCard from "../components/TranscriptCard.tsx";
import TranscriptBack from "../components/TranscriptBack.tsx";
import SummaryCard from "../components/SummaryCard.tsx";
import SummaryBack from "../components/SummaryBack.tsx";
import ActionItemsCard from "../components/ActionItemsCard.tsx";
import ActionItemsBack from "../components/ActionItemsBack.tsx";
import {
  listRecordings,
  RECORDINGS_CHANGED_EVENT,
  type StoredRecording,
} from "@core/storage/recordingsDB.ts";
import {
  getAllConversations,
  saveConversation,
} from "../core/storage/localStorage.ts";
import { serializeBackup } from "../core/storage/backup.ts";
import { getAllSnapshots } from "../core/storage/exportSnapshots.ts";
import TopicVisualizationsCard from "./TopicVisualizationsCard.tsx";
import SharedWhiteboard from "./SharedWhiteboard.tsx";
import BodyPortal from "../components/BodyPortal.tsx";
import FlipCard from "./FlipCard.tsx";
import ReaderModal from "./ReaderModal.tsx";
import ModuleRack from "./ModuleRack.tsx";
import { moduleRegistry } from "@utils/moduleRegistry.ts";
import NotesModule from "./modules/NotesModule.tsx";
import TakesModule from "./modules/TakesModule.tsx";
import {
  dismissedModules,
  enabledModules,
  hideModule,
} from "@signals/moduleStore.ts";
import {
  boardOrder,
  boardSizes,
  setBoardOrder,
  setCardSize,
} from "@signals/boardOrderStore.ts";
import {
  type BoardSize,
  type CellPlan,
  colSpanClassForCell,
  CORE_CELL_IDS,
  effectiveOrder,
  hasCardContent,
  mergeVisibleOrder,
  NEXT_SIZE,
  planCells,
  resolveVisibleBoardIds,
} from "@utils/boardLayout.ts";
import { useGridSortable } from "@utils/useGridSortable.ts";

/** Minimum seconds between auto-draws so it doesn't fire too often. */
const AUTO_DRAW_COOLDOWN_MS = 30_000;
/** Fire an auto-draw every Nth transcript chunk. */
const AUTO_DRAW_EVERY = 3;

const CORE_CARD_META = [
  { id: "transcript", name: "Transcript", icon: "fa-align-left" },
  { id: "summary", name: "Summary", icon: "fa-file-lines" },
  { id: "actions", name: "Actions", icon: "fa-list-check" },
  { id: "canvas", name: "Topic Map", icon: "fa-diagram-project" },
] as const;

/** A card's row-span size: user override, else its designed default. The
 * canvas returns undefined — full row, fixed height, not resizable. */
function sizeOf(id: string): BoardSize | undefined {
  if (id === "canvas") return undefined;
  const override = boardSizes.value[id];
  if (override) return override;
  // Core cards default to balanced medium height (2 row units) so the top row
  // and the Topic Map fit together comfortably without giant empty boxes;
  // clicking the inline header size button cycles medium → tall → small per card.
  if ((CORE_CELL_IDS as readonly string[]).includes(id)) return "medium";
  return moduleRegistry.find((m) => m.id === id)?.size ?? "medium";
}

/** True on single-column phone viewports where masonry row-spans collapse to
 * `grid-row: auto` — tapping resize there must not silently mutate saved
 * tablet/desktop card sizes in localStorage with zero visual change. */
function isSingleColumnBoard(): boolean {
  return typeof matchMedia !== "undefined" &&
    matchMedia("(max-width: 767px)").matches;
}

/** Cycle card size: small → medium → tall → small. Sizes persist per card
 * (the pair stores under its anchor member). */
function cycleSize(cardId: string) {
  if (isSingleColumnBoard()) return;
  const anchor = cardId.split("+")[0];
  const current = sizeOf(anchor);
  if (!current) return; // the canvas doesn't resize
  setCardSize(anchor, NEXT_SIZE[current]);
}

export default function DashboardIsland() {
  // Throttle whiteboard broadcasts during active drawing: Excalidraw's
  // onChange fires at pointer-move rate and scenes run up to 500KB, so an
  // ungated send is megabytes/sec through the room. Leading send + trailing
  // send so the final stroke state always lands.
  // conversationData persistence is debounced at 2s to avoid hammering signals.
  const WB_THROTTLE_MS = 200;
  const lastWhiteboardPush = useRef(0);
  const wbTrailingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function handleSceneChange(scene: string) {
    const now = Date.now();
    const elapsed = now - lastWhiteboardPush.current;
    if (wbTrailingTimer.current) clearTimeout(wbTrailingTimer.current);
    if (elapsed >= WB_THROTTLE_MS) {
      lastWhiteboardPush.current = now;
      sendWhiteboardUpdate(scene);
    } else {
      wbTrailingTimer.current = setTimeout(() => {
        lastWhiteboardPush.current = Date.now();
        sendWhiteboardUpdate(scene);
      }, WB_THROTTLE_MS - elapsed);
    }

    // Debounce conversationData write — only persist after user stops drawing.
    // Capture the conversation the stroke belongs to: switching mid-debounce
    // must DROP the sketch, not stamp it onto the new conversation.
    pendingScene.current = {
      scene,
      forId: conversationData.value?.conversation.id,
    };
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(flushSceneWrite, 2000);
  }

  // Write the debounced scene NOW. Expand/collapse remounts the whiteboard
  // from conversationData — without this flush the last 2s of strokes would
  // vanish across the toggle.
  const pendingScene = useRef<{ scene: string; forId?: string } | null>(null);
  function flushSceneWrite() {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    const pending = pendingScene.current;
    pendingScene.current = null;
    if (!pending) return;
    const current = conversationData.value;
    if (!current || current.conversation.id !== pending.forId) return;
    // Nothing to draw on in a snapshot — the sender's scene isn't shared
    // either. Same rule as Notes and Magpie.
    if (isViewingShared.value) return;
    conversationData.value = { ...current, whiteboardScene: pending.scene };
  }

  // ---------------------------------------------------------------
  // The board draws itself from the conversation.
  // Manual: click the pencil.  Auto: every few transcript chunks.
  // ---------------------------------------------------------------
  const isDrawing = useSignal(false);
  const transcriptChunkCount = useRef(0);
  const lastAutoDraw = useRef(0);
  const lastDrawnLength = useRef(0);
  const whiteboardRef = useRef<HTMLDivElement>(null);

  // Map ↔ Canvas flip state. The canvas (Excalidraw + a React root) is heavy,
  // so solo boards mount on first flip; live sessions mount immediately —
  // remote strokes and AI draws need a live API even while the map shows.
  const canvasShowing = useSignal(false);
  const canvasMounted = useSignal(false);
  // News dots: something landed on the face you're not looking at.
  const canvasNews = useSignal(false);
  const mapNews = useSignal(false);
  // Expanded: the board rides a body portal at viewport size — on a phone
  // the inline card is too cramped to actually draw in.
  const canvasExpanded = useSignal(false);

  function toggleCanvasExpand() {
    flushSceneWrite();
    canvasExpanded.value = !canvasExpanded.value;
  }

  useEffect(() => {
    if (!canvasExpanded.value) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") canvasExpanded.value = false;
    };
    document.addEventListener("keydown", onEsc);
    return () => document.removeEventListener("keydown", onEsc);
  }, [canvasExpanded.value]);

  useEffect(() => {
    if (liveSession.value) canvasMounted.value = true;
  }, [liveSession.value]);

  // Tab close/background + unmount: flush pending whiteboard strokes and kill
  // trailing broadcast/debounce timers so nothing leaks after DashboardIsland
  // unmounts or switches conversations.
  useEffect(() => {
    const flush = () => {
      flushSceneWrite();
      const data = conversationData.value;
      // Everyone in a live room keeps their copy — the flag is only ever set
      // for a read-only /shared/<id> snapshot now, which genuinely isn't yours.
      if (data && !isViewingShared.value) saveConversation(data);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    globalThis.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (wbTrailingTimer.current) {
        clearTimeout(wbTrailingTimer.current);
        wbTrailingTimer.current = null;
      }
      flushSceneWrite();
      globalThis.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Remote strokes while the map is up → dot on the flip button.
  useEffect(() => {
    let first = true;
    const unsubscribe = remoteWhiteboardUpdate.subscribe(() => {
      // subscribe() fires immediately with the current value — that's
      // history, not news.
      if (first) {
        first = false;
        return;
      }
      const scene = remoteWhiteboardUpdate.value;
      const current = conversationData.value;
      if (scene && current) {
        const local = pendingScene.current?.scene ??
          current.whiteboardScene ?? null;
        const merged = local
          ? mergeWhiteboardScenes(scene, local) ?? scene
          : scene;
        pendingScene.current = null;
        if (debounceTimer.current) clearTimeout(debounceTimer.current);
        conversationData.value = { ...current, whiteboardScene: merged };
      }
      if (!canvasShowing.value) canvasNews.value = true;
    });
    return unsubscribe;
  }, []);

  // Topic changes while the canvas is up → dot on the flip-back button.
  const prevNodesSig = useRef("");
  useEffect(() => {
    const sig = (conversationData.value?.nodes ?? [])
      .map((n: { id: string }) => n.id)
      .join("|");
    if (
      prevNodesSig.current && sig !== prevNodesSig.current &&
      canvasShowing.value
    ) {
      mapNews.value = true;
    }
    prevNodesSig.current = sig;
  }, [conversationData.value]);

  // Takes (with append receipts) for the Summary card's Pulse back. Reloaded
  // whenever the conversation changes — an append finishing updates the store,
  // which re-runs this and picks up the freshly stamped receipt.
  const takes = useSignal<StoredRecording[]>([]);
  const revealedCoreByConv = useSignal<Record<string, string[]>>({});
  const seenCoreRef = useRef<{ id: string; seen: Set<string> }>({
    id: "",
    seen: new Set(),
  });
  const activeConversationId = conversationData.value?.conversation.id ?? "";

  function revealCoreCard(cardId: string) {
    const convKey = activeConversationId || "__active__";
    const existing = revealedCoreByConv.value[convKey] ?? [];
    if (!existing.includes(cardId)) {
      revealedCoreByConv.value = {
        ...revealedCoreByConv.value,
        [convKey]: [...existing, cardId],
      };
    }
  }

  function planBoard(
    previewCards?: string[] | null,
  ): { full: string[]; visible: string[]; cells: CellPlan[] } {
    const defaults = [...CORE_CELL_IDS, ...moduleRegistry.map((m) => m.id)];
    const full = effectiveOrder(boardOrder.value, defaults);
    const data = conversationData.value;
    const convKey = data?.conversation.id || "__active__";
    if (seenCoreRef.current.id !== convKey) {
      seenCoreRef.current = { id: convKey, seen: new Set() };
    }
    for (const coreId of CORE_CELL_IDS) {
      if (hasCardContent(coreId, data, takes.value.length)) {
        seenCoreRef.current.seen.add(coreId);
      }
    }
    const revealed = [
      ...(revealedCoreByConv.value[convKey] ?? []),
      ...seenCoreRef.current.seen,
    ];
    const resolvedVisible = resolveVisibleBoardIds({
      fullOrder: full,
      data,
      takesCount: takes.value.length,
      enabledModules: enabledModules.value,
      dismissedModules: dismissedModules.value,
      revealedCoreIds: revealed,
      isLive: Boolean(liveSession.value),
    });
    const visible = previewCards
      ? previewCards.flatMap((cid) => cid.split("+"))
      : resolvedVisible;
    return {
      full,
      visible: resolvedVisible,
      cells: planCells(visible, sizeOf),
    };
  }
  // Load takes for the active conversation and refresh only when recordings
  // actually change (save/update/delete in recordingsDB) — never re-reading
  // IndexedDB audio Blobs on every action-item tick, note save, or card drag.
  useEffect(() => {
    let cancelled = false;
    if (!activeConversationId) {
      takes.value = [];
      return;
    }
    const refresh = () => {
      listRecordings(activeConversationId).then((stored) => {
        if (!cancelled) takes.value = stored;
      }).catch(() => {});
    };
    refresh();
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ conversationId?: string }>).detail;
      if (
        !detail?.conversationId ||
        detail.conversationId === activeConversationId
      ) {
        refresh();
      }
    };
    globalThis.addEventListener(RECORDINGS_CHANGED_EVENT, onChanged);
    return () => {
      cancelled = true;
      globalThis.removeEventListener(RECORDINGS_CHANGED_EVENT, onChanged);
    };
  }, [activeConversationId]);

  // Same backup as the history drawer — surfaced on the Pulse back so the
  // saving story lives next to the growing story.
  function downloadBackup() {
    try {
      const json = serializeBackup(
        getAllConversations(),
        new Date().toISOString(),
        // The saved exports. Omitting them still produced a file stamped
        // version 2, so it LOOKED complete while carrying "snapshots": [] —
        // the exact loss BACKUP_VERSION 2 was created to stop. The comment
        // above says "same backup as the history drawer"; now it is one.
        getAllSnapshots(),
      );
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      const dateTag = new Date().toISOString().slice(0, 10);
      anchor.download = `promapper-backup-${dateTag}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      showToast("Backup downloaded — keep it somewhere safe", "success");
    } catch (error) {
      console.error("Backup failed:", error);
      showToast("Couldn't build the backup", "error");
    }
  }

  function getExcalidrawAPI() {
    // The API rides the .shared-whiteboard container INSIDE the flip wrapper
    // (SharedWhiteboard attaches it to its own div, not to our ref). When the
    // board is expanded it lives in a body portal, outside whiteboardRef —
    // the document fallback finds it there (only one board exists at a time).
    const el = (whiteboardRef.current?.querySelector(".shared-whiteboard") ??
      document.querySelector(".shared-whiteboard")) as
        | (HTMLElement & {
          excalidrawAPI?: {
            getSceneElements?: () => unknown[];
            updateScene(
              opts: { elements: unknown[]; commitToHistory?: boolean },
            ): void;
            exportToBlob(opts: {
              mimeType?: string;
              quality?: number;
            }): Promise<Blob>;
          };
        })
        | null;
    return el?.excalidrawAPI;
  }

  async function downloadBoard() {
    const api = getExcalidrawAPI();
    const blob = await api?.exportToBlob({
      mimeType: "image/png",
      quality: 1,
    });
    if (!blob) {
      showToast("Couldn't export the board", "warning");
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `whiteboard-${new Date().toISOString().slice(0, 10)}.png`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function drawFromConversation(silent = false) {
    if (isDrawing.value) return;
    const api = getExcalidrawAPI();
    const sceneElements = api?.getSceneElements;
    if (!sceneElements) {
      if (!silent) showToast("The board isn't ready yet", "warning");
      return;
    }

    const transcript = conversationData.value?.transcript?.text?.trim();
    if (!transcript) {
      if (!silent) {
        showToast("Nothing to draw from yet. Say something first.", "warning");
      }
      return;
    }

    isDrawing.value = true;

    try {
      await ensureApiSession();
      const elements = sceneElements();
      const topics = conversationData.value?.nodes
        ?.map((n: { label?: string; emoji?: string; color?: string }) => ({
          label: n.label || "",
          emoji: n.emoji,
          color: n.color,
        }))
        .filter((t) => t.label) ?? [];
      const res = await fetch("/api/live/whiteboard-agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ elements, transcript, topics }),
      });
      if (!res.ok) {
        if (!silent) {
          showToast("Couldn't draw right now — try again", "warning");
        }
        return;
      }
      const payload = await res.json().catch(() => null);
      const updated = payload && typeof payload === "object"
        ? (payload as { elements?: unknown }).elements
        : null;
      if (updated && Array.isArray(updated)) {
        api?.updateScene({ elements: updated, commitToHistory: false });
        sendWhiteboardUpdate(
          JSON.stringify({ elements: updated, appState: {} }),
        );
        // The AI drew on the hidden face — light the flip button.
        if (!canvasShowing.value) canvasNews.value = true;
        if (!silent) showToast("Added to the board", "success");
      }
    } catch {
      if (!silent) {
        showToast("Couldn't draw right now — try again", "warning");
      }
    } finally {
      isDrawing.value = false;
    }
  }

  // Registered in an effect (not the render body) so it's not a render-phase
  // side effect, and cleaned up on unmount so a stale closure never lingers on
  // globalThis after the dashboard goes away.
  useEffect(() => {
    const g = globalThis as typeof globalThis & {
      __onTranscriptChunk?: () => void;
    };
    g.__onTranscriptChunk = () => {
      if (!liveSession.value) return;
      transcriptChunkCount.current++;
      const now = Date.now();
      if (transcriptChunkCount.current % AUTO_DRAW_EVERY !== 0) return;
      if (now - lastAutoDraw.current < AUTO_DRAW_COOLDOWN_MS) return;
      // Skip if barely anything new was said — saves a call for "yeah"/"okay".
      const currentLen = conversationData.value?.transcript?.text?.length ?? 0;
      if (currentLen - lastDrawnLength.current < 200) return;
      lastDrawnLength.current = currentLen;
      lastAutoDraw.current = now;
      drawFromConversation(true);
    };
    return () => {
      delete g.__onTranscriptChunk;
    };
  }, []);

  const gridRef = useRef<HTMLDivElement>(null);
  // Zero-FOUC CSS entrance on none → some board load. Automatically clears
  // after the stagger completes (and immediately on first drag/resize), leaves
  // zero inline styles behind, and skips under prefers-reduced-motion.
  const isEntering = useSignal(false);
  const hasConversation = Boolean(conversationData.value);
  useEffect(() => {
    if (!hasConversation) {
      isEntering.value = false;
      return;
    }
    const reduced = typeof matchMedia !== "undefined" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    isEntering.value = true;
    const timer = setTimeout(() => {
      isEntering.value = false;
    }, 680);
    return () => {
      clearTimeout(timer);
      isEntering.value = false;
    };
  }, [hasConversation]);

  // Drag-to-rearrange from card headers; inline S/M/L size cycler lives in each
  // resizable header's utility cluster. The arrangement persists per user.
  const sortable = useGridSortable({
    cellIds: () => planBoard().cells.map((c) => c.id),
    onReorder: (cardOrder) => {
      isEntering.value = false;
      const { full } = planBoard();
      const nextVisible = cardOrder.flatMap((cid) => cid.split("+"));
      setBoardOrder(mergeVisibleOrder(full, nextVisible));
    },
  });

  function handleCycleSize(cellId: string) {
    if (isSingleColumnBoard()) return;
    isEntering.value = false;
    if (gridRef.current) {
      sortable.animateReflow(gridRef.current, () => cycleSize(cellId));
    } else {
      cycleSize(cellId);
    }
    hapticTap();
    soundTick();
  }

  function renderSizeControl(cell: CellPlan): ComponentChildren {
    if (!cell.size) return null;
    return (
      <CardSizeButton
        size={cell.size}
        onCycle={() => handleCycleSize(cell.id)}
        onKeyDown={(e) => sortable.onGripKeyDown(e, cell.id)}
      />
    );
  }

  function animateBoardChange(mutate: () => void) {
    isEntering.value = false;
    if (gridRef.current) {
      sortable.animateReflow(gridRef.current, mutate);
    } else {
      mutate();
    }
  }

  if (!conversationData.value) {
    // THE BOARD ARRIVING, not a grey rectangle farm. Four identical pulsing
    // slabs said "generic web app loading"; this says "your board is being
    // set" — the real layout (three cards over a wide map), wearing the
    // theme's own band, with the map slot drawing a little constellation
    // while it waits.
    //
    // Perf law: opacity + transform only, no filters, no canvas, no JS loop.
    // The whole thing is CSS on ~12 elements and stops dead under
    // prefers-reduced-motion.
    const NODES = [
      { cx: 26, cy: 62, r: 7 },
      { cx: 50, cy: 30, r: 9 },
      { cx: 74, cy: 58, r: 6 },
      { cx: 40, cy: 88, r: 5 },
      { cx: 88, cy: 88, r: 6 },
    ];
    const EDGES = [[0, 1], [1, 2], [0, 3], [2, 4]];
    return (
      // Same drafting board as the loaded dashboard, so nothing jumps when
      // the result lands.
      <div class="dashboard-shell board-skeleton" aria-hidden="true">
        <div class="board-skeleton__row">
          {[0, 1, 2].map((i) => (
            <div class="board-skeleton__card" key={i} style={`--i:${i}`}>
              <div class="board-skeleton__band"></div>
              <div class="board-skeleton__lines">
                <span style="width:82%"></span>
                <span style="width:64%"></span>
                <span style="width:74%"></span>
                <span style="width:48%"></span>
              </div>
            </div>
          ))}
        </div>
        <div class="board-skeleton__card board-skeleton__map" style="--i:3">
          <div class="board-skeleton__band"></div>
          <svg
            class="board-skeleton__constellation"
            viewBox="0 0 114 114"
            preserveAspectRatio="xMidYMid meet"
          >
            {EDGES.map(([a, b], i) => (
              <line
                key={`e${i}`}
                x1={NODES[a].cx}
                y1={NODES[a].cy}
                x2={NODES[b].cx}
                y2={NODES[b].cy}
                class="board-skeleton__edge"
                style={`--i:${i}`}
              />
            ))}
            {NODES.map((n, i) => (
              <circle
                key={`n${i}`}
                cx={n.cx}
                cy={n.cy}
                r={n.r}
                class="board-skeleton__node"
                style={`--i:${i}`}
              />
            ))}
          </svg>
        </div>
      </div>
    );
  }

  const { conversation, transcript, actionItems, nodes, summary } =
    conversationData.value;

  const { visible: visibleIds, cells } = planBoard(sortable.previewOrder.value);
  const customized = boardOrder.value !== null;
  // During an active drag, `previewOrder` is ALREADY seeded from the exact
  // on-screen order (including mobile's default Actions-first order), so clear
  // CSS `order-*` classes immediately and align column spans with the settled
  // post-drop layout — zero visual freeze mid-drag and zero snap on drop.
  const layoutCustomized = customized || sortable.previewOrder.value !== null;
  const visibleSet = new Set(visibleIds);
  const hiddenCoreCards = isViewingShared.value
    ? []
    : CORE_CARD_META.filter((c) => !visibleSet.has(c.id));
  const visibleModuleIds = moduleRegistry
    .map((m) => m.id)
    .filter((id) => visibleSet.has(id));

  // Mobile hierarchy (until the user arranges the board themselves): a
  // returning user's question is "what do I do next" — Action Items lead the
  // single-column stack, transcript recedes. Desktop reading order
  // (Transcript | Summary | Actions) is restored with md:order-none. An
  // explicit user order (or active drag preview) replaces both at every width.
  const mobileOrderFor = (cellId: string) =>
    layoutCustomized ? "" : ` ${
      ({
        transcript: "order-3",
        summary: "order-2",
        actions: "order-1",
        canvas: "order-4",
      } as Record<string, string>)[cellId] ?? "order-6"
    } md:order-none`;

  const renderModuleCard = (
    members: string[],
    sizeControl: ComponentChildren,
  ) => {
    // Two members in one card = notes + takes sharing a cell: scraps on the
    // front, recordings on the back (same-data-adjacent, both quiet
    // surfaces). Either alone renders as its own card.
    if (members.length === 2) {
      return (
        <FlipCard
          label="Takes"
          pillIcon={{ front: "fa-record-vinyl", back: "fa-rotate-left" }}
          tipLabel={{ front: "Recorded takes", back: "Back to Notes" }}
          sizeControl={sizeControl}
          hideAction={!isViewingShared.value
            ? {
              onHide: () => hideModule("notes"),
              label: "Hide Notes card",
            }
            : undefined}
          backHideAction={!isViewingShared.value
            ? {
              onHide: () => hideModule("takes"),
              label: "Hide Takes card",
            }
            : undefined}
          front={<NotesModule inFlipCard />}
          back={<TakesModule inFlipCard />}
        />
      );
    }
    const entry = moduleRegistry.find((m) => m.id === members[0]);
    if (!entry) return null;
    const Module = entry.component;
    return <Module sizeControl={sizeControl} />;
  };

  function renderCore(id: string, sizeControl: ComponentChildren) {
    switch (id) {
      // Transcript — flips to Voices (who held the floor)
      case "transcript":
        return (
          <FlipCard
            label="Voices & talk share"
            pillIcon={{ front: "fa-users", back: "fa-rotate-left" }}
            tipLabel={{
              front: "Voices & talk share",
              back: "Back to Transcript",
            }}
            sizeControl={sizeControl}
            forceFrontNonce={transcriptFlipFrontNonce.value}
            front={
              <TranscriptCard
                transcript={transcript}
                onRenameSpeaker={renameSpeaker}
              />
            }
            back={
              <TranscriptBack
                text={transcript?.text ?? ""}
                speakers={transcript?.speakers ?? []}
                activeSpeaker={activeSpeakerFilter.value}
                onSelectSpeaker={(speaker) =>
                  filterTranscriptBySpeaker(
                    activeSpeakerFilter.value === speaker ? null : speaker,
                  )}
              />
            }
          />
        );
      // Summary — flips to Pulse (takes + receipts, the append story)
      case "summary":
        return (
          <FlipCard
            label="Project pulse"
            pillIcon={{ front: "fa-wave-square", back: "fa-rotate-left" }}
            tipLabel={{
              front: "Project pulse & takes",
              back: "Back to Summary",
            }}
            sizeControl={sizeControl}
            front={<SummaryCard summary={summary ?? null} />}
            back={
              <SummaryBack
                summary={summary ?? ""}
                transcriptText={transcript?.text ?? ""}
                topicCount={nodes.length}
                taskCount={actionItems.length}
                createdAt={conversation.created_at}
                takes={takes.value}
                onBackup={downloadBackup}
              />
            }
          />
        );
      // Action Items — flips to an overview/bulk-actions back
      case "actions":
        return (
          <FlipCard
            label="Task overview"
            pillIcon={{ front: "fa-chart-simple", back: "fa-rotate-left" }}
            tipLabel={{
              front: "Progress & overview",
              back: "Back to Actions",
            }}
            sizeControl={sizeControl}
            front={
              <ActionItemsCard
                actionItems={actionItems}
                conversationId={conversation.id ?? ""}
                speakers={transcript?.speakers ?? []}
                onUpdateItems={setActionItems}
              />
            }
            back={
              <ActionItemsBack
                items={actionItems}
                // Same pure ops as the front card, so both faces stamp
                // updated_at and strip AI-attribution flags identically.
                onMarkAllDone={() =>
                  setActionItems(
                    completeAllActionItems(
                      actionItems,
                      new Date().toISOString(),
                    ),
                  )}
                onClearDone={() =>
                  setActionItems(clearCompletedActionItems(actionItems))}
              />
            }
          />
        );
      // The centerpiece, two authors — the AI draws the front (topic map),
      // you draw the back (canvas). One spatial surface, flipped. News dots
      // mark activity on the hidden face. Keyed by conversation so a switch
      // resets flip state AND remounts the board (no stale scene bleeding
      // across conversations).
      case "canvas":
        return (
          <>
            <FlipCard
              key={conversation.id}
              label="Canvas"
              pillLabel={{ front: "Canvas", back: "Map" }}
              pillIcon={{ front: "fa-pen", back: "fa-diagram-project" }}
              tipLabel={{
                front: "Flip to drawing canvas",
                back: "Flip back to topic map",
              }}
              frontBadge={canvasNews.value}
              backBadge={mapNews.value}
              onFlip={(flipped) => {
                canvasShowing.value = flipped;
                if (flipped) {
                  canvasMounted.value = true;
                  canvasNews.value = false;
                } else {
                  mapNews.value = false;
                }
              }}
              front={<TopicVisualizationsCard />}
              back={
                <div class="dashboard-card">
                  <div class="dashboard-card-header">
                    <div
                      class="card-header-title"
                      data-tip={liveSession.value
                        ? "Drawing live with the room"
                        : "Draw alongside the map — it remembers"}
                    >
                      <span class="card-header-icon" aria-hidden="true">
                        <i class="fa fa-pen"></i>
                      </span>
                      <h3 class="card-header-heading">Canvas</h3>
                    </div>
                    <div class="card-header-actions">
                      <button
                        type="button"
                        onClick={() => downloadBoard()}
                        data-tip="Save canvas as PNG"
                        aria-label="Save canvas as PNG"
                      >
                        <i class="fa fa-camera" aria-hidden="true"></i>
                      </button>
                      <button
                        type="button"
                        onClick={() => drawFromConversation(false)}
                        disabled={isDrawing.value}
                        data-tip="Draw from the conversation"
                        aria-label="Draw topics onto the board"
                      >
                        <i
                          class={`fa ${
                            isDrawing.value
                              ? "fa-hourglass-half"
                              : "fa-wand-magic-sparkles"
                          }`}
                          aria-hidden="true"
                        >
                        </i>
                      </button>
                      <button
                        type="button"
                        onClick={toggleCanvasExpand}
                        data-tip="Open fullscreen"
                        data-tip-align="right"
                        aria-label="Expand canvas fullscreen"
                      >
                        <i
                          class="fa fa-up-right-and-down-left-from-center"
                          aria-hidden="true"
                        >
                        </i>
                      </button>
                    </div>
                  </div>
                  <div class="dashboard-card-body canvas-flip-body">
                    {
                      /* Unmounts while expanded — the board lives in the
                        portal overlay; the scene survives the move via the
                        flushed conversationData write. */
                    }
                    {canvasMounted.value && !canvasExpanded.value && (
                      <SharedWhiteboard
                        roomId={liveSession.value?.roomId ?? "local"}
                        initialScene={conversationData.value?.whiteboardScene}
                        onSceneChange={handleSceneChange}
                      />
                    )}
                  </div>
                </div>
              }
            />
            {
              /* Portaled: flip-card transforms trap fixed overlays, same as
                the map fullscreen. */
            }
            {canvasExpanded.value && (
              <BodyPortal>
                <div
                  class="topic-map-fullscreen"
                  role="dialog"
                  aria-modal="true"
                >
                  <div class="topic-map-fullscreen__panel">
                    <div class="topic-map-fullscreen__header">
                      <div>
                        <h3>Canvas</h3>
                        <p>Draw big. Esc or ✕ brings the card back.</p>
                      </div>
                      <div class="flex gap-2">
                        <button
                          type="button"
                          onClick={() => downloadBoard()}
                          aria-label="Download the board as an image"
                        >
                          <i class="fa fa-download" aria-hidden="true"></i>
                        </button>
                        <button
                          type="button"
                          onClick={() => drawFromConversation(false)}
                          disabled={isDrawing.value}
                          aria-label="Draw topics onto the board"
                        >
                          <i
                            class={`fa ${
                              isDrawing.value
                                ? "fa-hourglass-half"
                                : "fa-wand-magic-sparkles"
                            }`}
                            aria-hidden="true"
                          >
                          </i>
                        </button>
                        <button
                          type="button"
                          onClick={toggleCanvasExpand}
                          aria-label="Close the expanded board"
                        >
                          ×
                        </button>
                      </div>
                    </div>
                    <div class="canvas-flip-body">
                      <SharedWhiteboard
                        roomId={liveSession.value?.roomId ?? "local"}
                        initialScene={conversationData.value?.whiteboardScene}
                        onSceneChange={handleSceneChange}
                      />
                    </div>
                  </div>
                </div>
              </BodyPortal>
            )}
          </>
        );
      default:
        return null;
    }
  }

  // Mutations delegate to the action-items store (pure transforms in core/).
  return (
    <div class="dashboard-shell">
      {/* Grid Container - Simple CSS Grid */}
      {
        /* 6-unit rack grid (4 on tablet): core cards span 2, small modules
          span 1, wide spans the row — docs/MODULES.md. Cells render in the
          user's order (or the preview order mid-drag); dense packing settles
          the board around whatever gets moved. */
      }
      <div
        ref={gridRef}
        class={`dashboard-grid grid grid-cols-1 md:grid-cols-4 lg:grid-cols-6 gap-3 sm:gap-4${
          isEntering.value && !sortable.draggingId.value ? " is-entering" : ""
        }`}
      >
        {
          /* Conversation-scoped keys on module cells: switching conversations
            REMOUNTS every module, so stale textareas/canvases/in-flight
            answers can't leak across conversations (Bumblefuzz's
            hall-of-fame find). */
        }
        {cells.map((cell, index) => {
          const cellId = cell.id;
          const lifting = sortable.draggingId.value === cellId;
          const settling = sortable.settlingId.value === cellId;
          const isCanvas = cellId === "canvas";
          const colSpan = colSpanClassForCell(cells, index, layoutCustomized);
          const shape = isCanvas
            ? colSpan
            : `${colSpan} board-cell--${cell.size}${
              cell.core ? "" : " module-cell"
            }${
              !cell.core && cell.size === "small" ? " module-cell--small" : ""
            }`;
          const sizeControl = renderSizeControl(cell);
          return (
            <div
              key={cell.core
                ? cellId
                : `${conversation.id}-${cell.members.join("-")}`}
              data-cell-id={cellId}
              class={`board-cell ${shape}${mobileOrderFor(cellId)}${
                lifting ? " is-lifting" : ""
              }${settling ? " is-settling" : ""}`}
              style={isEntering.value && !sortable.draggingId.value
                ? { "--enter-i": String(Math.min(index, 8)) }
                : undefined}
              ref={isCanvas ? whiteboardRef : undefined}
              onPointerDown={(e) => {
                if (isEntering.value) isEntering.value = false;
                sortable.onCellPointerDown(e, cellId);
              }}
            >
              {cell.core
                ? renderCore(cellId, sizeControl)
                : renderModuleCard(cell.members, sizeControl)}
            </div>
          );
        })}

        {/* Tactile Board Shelf — always spans full width at the foot of the board */}
        <div class="order-last md:order-none min-w-0 board-shelf-cell">
          <ModuleRack
            hiddenCoreCards={hiddenCoreCards}
            onRevealCoreCard={revealCoreCard}
            visibleModuleIds={visibleModuleIds}
            onAnimateChange={animateBoardChange}
          />
        </div>
      </div>

      {
        /* Roomy reader for long transcript/summary content — opened from a card's
          expand button, keeps the grid itself compact + equal-height. */
      }
      <ReaderModal />
    </div>
  );
}
