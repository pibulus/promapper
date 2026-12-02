/**
 * Force-Directed Graph — Living Spatial Switchboard
 *
 * Interactive D3 topic map with:
 *   - 3 genuine spatial layouts: Organic (aspect-aware), Spread, Radial Hub
 *   - Directional, typed edges (arrowheads, dashes, hover/toggle verb pills)
 *   - Full undoable graph editing: + Topic, Link topics, Edit edge kind & flip
 *     direction, Swap emoji, Inline rename, Drag-or-pick Merge, Remove
 *   - Board Magnetism (zero extra AI calls): selecting a topic surfaces voices,
 *     matching transcript quotes (click to jump!), related actions, 1-tap
 *     "+ Action", and 1-tap "Ask about this"
 *   - Crisp 2× retina SVG-to-PNG export & rock-solid Fullscreen modal
 */

import { useEffect, useRef } from "preact/hooks";
import { useComputed, useSignal } from "@preact/signals";
import {
  canUndo,
  conversationData,
  isViewingShared,
  undoLastMutation,
} from "@signals/conversationStore.ts";
import {
  EmojimapHandle,
  forceDirectedEmojimap,
} from "../utils/forceDirectedEmojimap.ts";
import type { LayoutMode } from "../utils/emojimap/types.ts";
import {
  addActionItemFromTopic,
  addEdge,
  addTopic,
  deleteEdge,
  deleteTopic,
  mergeTopics,
  persistTopicPositions,
  renameTopic,
  updateEdge,
  updateTopicEmoji,
} from "@signals/actionItemsStore.ts";
import {
  askAboutTopic,
  focusMapTopicRequest,
  jumpToTranscript,
  setActiveTopic,
} from "@signals/topicLensStore.ts";
import { MAX_LABEL_LENGTH } from "@core/orchestration/conversation-ops.ts";
import { EDGE_KINDS, type EdgeKind, edgePhrase } from "@core/types/edge.ts";
import { speakerColor } from "@core/theme/speakerColors.ts";
import { matchTopicEvidence } from "@utils/topicMatch.ts";
import { exportTopicMapAsPng } from "@utils/exportMapPng.ts";
import { showToast, showUndoToast } from "@utils/toast.ts";
import BodyPortal from "../components/BodyPortal.tsx";
import ContextMenu from "../components/ContextMenu.tsx";
import Modal from "../components/Modal.tsx";

interface ForceDirectedGraphProps {
  loading?: boolean;
}

const EDGE_INK = "#1f1c18";

const QUICK_EMOJIS = [
  "✨",
  "💡",
  "🎯",
  "🧭",
  "🔥",
  "⚡",
  "🧩",
  "📌",
  "🛠️",
  "📣",
  "🌱",
  "🧠",
  "🗓️",
  "⚖️",
  "🚧",
  "💬",
];

const LAYOUT_ORDER: LayoutMode[] = ["organic", "spread", "radial"];

const LAYOUT_PRESETS: Record<
  LayoutMode,
  {
    label: string;
    tip: string;
    linkDistance: number;
    chargeStrength: number;
    collisionRadius: number;
  }
> = {
  organic: {
    label: "Organic",
    tip: "Organic layout — click to switch to Spread",
    linkDistance: 118,
    chargeStrength: -960,
    collisionRadius: 76,
  },
  spread: {
    label: "Spread",
    tip: "Spread layout — click to switch to Radial hub",
    linkDistance: 185,
    chargeStrength: -1850,
    collisionRadius: 98,
  },
  radial: {
    label: "Radial",
    tip: "Radial hub layout — click to switch to Organic",
    linkDistance: 132,
    chargeStrength: -720,
    collisionRadius: 78,
  },
};

const EDGE_KIND_ENTRIES = Object.entries(EDGE_KINDS) as [EdgeKind, string][];

// Crisp 14×14 inline SVG micro-icons (zero FA subset ambiguity)
function CrosshairIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="4.2" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" />
    </svg>
  );
}

function ZoomOutIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <path d="M3.5 8h9" />
    </svg>
  );
}

function ZoomInIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

function RadialIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="2.2" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="5.8" stroke-dasharray="2.5 2" />
    </svg>
  );
}

function LabelsPillIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <rect x="2" y="4.2" width="12" height="7.6" rx="3.8" />
      <path d="M5.2 8h5.6" />
    </svg>
  );
}

export default function ForceDirectedGraph(
  { loading = false }: ForceDirectedGraphProps,
) {
  const svgContainerRef = useRef<HTMLDivElement>(null);
  const fullscreenContainerRef = useRef<HTMLDivElement | null>(null);
  const positionDebounceTimerRef = useRef<number | undefined>(undefined);
  const emojimapHandleRef = useRef<EmojimapHandle | null>(null);
  const lastLayoutModeRef = useRef<LayoutMode>("organic");

  const isFullscreen = useSignal(false);
  const selectedNodeId = useSignal<string | null>(null);
  const selectedEdgeId = useSignal<string | null>(null);
  const focusedNodeId = useSignal<string | null>(null);
  const linkingFromId = useSignal<string | null>(null);

  const showAddNode = useSignal(false);
  const newNodeLabel = useSignal("");
  const newNodeEmoji = useSignal("✨");

  const contextMenuVisible = useSignal(false);
  const contextMenuX = useSignal(0);
  const contextMenuY = useSignal(0);
  const contextMenuNodeId = useSignal<string | null>(null);

  // Inline inspector sub-states
  const isRenamingInline = useSignal(false);
  const inlineRenameValue = useSignal("");
  const editingEmoji = useSignal(false);
  const customEmojiValue = useSignal("");
  const pickingMerge = useSignal(false);
  const pickingLinkTarget = useSignal(false);

  // Map view controls
  const layoutMode = useSignal<LayoutMode>("organic");
  const showEdgeLabels = useSignal(false);
  const searchOpen = useSignal(false);
  const searchQuery = useSignal("");

  function cycleLayout() {
    const idx = LAYOUT_ORDER.indexOf(layoutMode.value);
    layoutMode.value = LAYOUT_ORDER[(idx + 1) % LAYOUT_ORDER.length];
  }

  function handlePositionsChange(
    positions: Record<string, { x: number; y: number }>,
  ) {
    clearTimeout(positionDebounceTimerRef.current);
    positionDebounceTimerRef.current = setTimeout(() => {
      persistTopicPositions(positions);
    }, 400) as unknown as number;
  }

  const topics = useComputed(() =>
    (conversationData.value?.nodes || []).map((n) => ({
      ...n,
      x: n.position?.x,
      y: n.position?.y,
    }))
  );
  const relationships = useComputed(() => conversationData.value?.edges || []);

  function getRelationshipId(
    rel: { id?: string; source_topic_id: string; target_topic_id: string },
    index: number,
  ) {
    return rel.id || `${rel.source_topic_id}-${rel.target_topic_id}-${index}`;
  }

  function buildD3Edges() {
    return relationships.value.map((rel, index) => ({
      id: getRelationshipId(rel, index),
      source: rel.source_topic_id,
      target: rel.target_topic_id,
      color: EDGE_INK,
      kind: rel.kind,
    }));
  }

  // ===================================================================
  // GRAPH MUTATION HELPERS
  // ===================================================================

  function connectTopics(sourceId: string, targetId: string) {
    if (isViewingShared.value || sourceId === targetId) {
      linkingFromId.value = null;
      pickingLinkTarget.value = false;
      return;
    }
    const nodes = conversationData.value?.nodes ?? [];
    const srcLabel = nodes.find((n) => n.id === sourceId)?.label ?? "topic";
    const tgtLabel = nodes.find((n) => n.id === targetId)?.label ?? "topic";
    const edgeId = addEdge({ sourceId, targetId, kind: "leads_to" });
    linkingFromId.value = null;
    pickingLinkTarget.value = false;
    if (edgeId) {
      selectedEdgeId.value = edgeId;
      selectedNodeId.value = null;
      if (canUndo()) {
        showUndoToast(
          `Linked "${srcLabel}" → "${tgtLabel}"`,
          undoLastMutation,
        );
      }
    }
  }

  function mergeTopicInto(sourceId: string, targetId: string) {
    if (isViewingShared.value || sourceId === targetId) return;
    const nodes = conversationData.value?.nodes ?? [];
    const sourceLabel = nodes.find((n) => n.id === sourceId)?.label ?? "topic";
    const targetLabel = nodes.find((n) => n.id === targetId)?.label ?? "topic";
    mergeTopics(sourceId, targetId);
    selectedNodeId.value = targetId;
    selectedEdgeId.value = null;
    pickingMerge.value = false;
    if (canUndo()) {
      showUndoToast(
        `Merged "${sourceLabel}" into "${targetLabel}"`,
        undoLastMutation,
      );
    }
  }

  function toggleFullscreen() {
    isFullscreen.value = !isFullscreen.value;
  }

  useEffect(() => {
    const onExport = () => {
      exportAsPng();
    };
    const onFullscreen = () => {
      toggleFullscreen();
    };
    globalThis.addEventListener("promapper:map-export-png", onExport);
    globalThis.addEventListener("promapper:map-fullscreen", onFullscreen);
    return () => {
      globalThis.removeEventListener("promapper:map-export-png", onExport);
      globalThis.removeEventListener("promapper:map-fullscreen", onFullscreen);
    };
  }, []);

  // ===================================================================
  // VISUALIZATION MANAGEMENT
  // ===================================================================

  function initializeVisualization() {
    const container = isFullscreen.value
      ? fullscreenContainerRef.current
      : svgContainerRef.current;
    if (!container || topics.value.length === 0) return;

    let seedPositions: Record<string, { x: number; y: number }> | undefined;
    if (emojimapHandleRef.current) {
      seedPositions = emojimapHandleRef.current.getPositions();
      emojimapHandleRef.current.destroy();
    }

    const rect = container.getBoundingClientRect();
    const width = rect.width || container.offsetWidth ||
      Math.min(900, window.innerWidth - 32);
    const height = rect.height || container.offsetHeight ||
      Math.min(800, window.innerHeight * 0.6);

    const preset = LAYOUT_PRESETS[layoutMode.value];
    lastLayoutModeRef.current = layoutMode.value;
    lastGraphSigRef.current = computeGraphSig();

    emojimapHandleRef.current = forceDirectedEmojimap(container, {
      nodes: topics.value,
      edges: buildD3Edges(),
      seedPositions,
      config: {
        width,
        height,
        backgroundColor: "transparent",
        linkDistance: preset.linkDistance,
        chargeStrength: preset.chargeStrength,
        collisionRadius: preset.collisionRadius,
        layoutMode: layoutMode.value,
        showEdgeLabels: showEdgeLabels.value,
        isFullscreen: isFullscreen.value,
        selectedNodeId: selectedNodeId.value,
        selectedEdgeId: selectedEdgeId.value,
        linkingSourceId: linkingFromId.value,
        linkStrokeWidth: 2.5,
        linkOpacity: 0.85,
        onClickNode: (_event: MouseEvent, node: { id: string }) => {
          if (linkingFromId.value) {
            if (linkingFromId.value === node.id) {
              linkingFromId.value = null;
            } else {
              connectTopics(linkingFromId.value, node.id);
            }
            return;
          }
          selectedNodeId.value = node.id;
          selectedEdgeId.value = null;
        },
        onDoubleClickNode: (_event: MouseEvent, node: { id: string }) => {
          if (linkingFromId.value) return;
          focusedNodeId.value = focusedNodeId.value === node.id
            ? null
            : node.id;
        },
        onRightClickNode: (event: MouseEvent, node: { id: string }) => {
          event.preventDefault();
          selectedNodeId.value = node.id;
          selectedEdgeId.value = null;
          contextMenuNodeId.value = node.id;
          contextMenuX.value = event.clientX;
          contextMenuY.value = event.clientY;
          contextMenuVisible.value = true;
        },
        onClickEdge: (_event: MouseEvent, edge: { id?: string }) => {
          if (linkingFromId.value) {
            linkingFromId.value = null;
            return;
          }
          selectedEdgeId.value = edge.id || null;
          selectedNodeId.value = null;
        },
        onBackgroundClick: () => {
          linkingFromId.value = null;
          pickingLinkTarget.value = false;
          pickingMerge.value = false;
          editingEmoji.value = false;
          selectedNodeId.value = null;
          selectedEdgeId.value = null;
          focusedNodeId.value = null;
        },
        onRightClickBackground: (event: MouseEvent) => {
          event.preventDefault();
          contextMenuNodeId.value = null;
          contextMenuX.value = event.clientX;
          contextMenuY.value = event.clientY;
          contextMenuVisible.value = true;
        },
        onMergeNodes: (sourceId: string, targetId: string) => {
          mergeTopicInto(sourceId, targetId);
        },
        onPositionsChange: handlePositionsChange,
      },
    });

    if (focusedNodeId.value) {
      emojimapHandleRef.current.setFocus(focusedNodeId.value);
    }
  }

  function resetVisualization() {
    emojimapHandleRef.current?.resetVisualization();
  }

  function fitToView() {
    emojimapHandleRef.current?.updateLayout();
  }

  function zoomIn() {
    emojimapHandleRef.current?.zoomIn();
  }

  function zoomOut() {
    emojimapHandleRef.current?.zoomOut();
  }

  async function exportAsPng() {
    const container = isFullscreen.value
      ? fullscreenContainerRef.current
      : svgContainerRef.current;
    if (!container) return;

    try {
      const title = conversationData.value?.conversation.title || "Topic Map";
      await exportTopicMapAsPng(container, title);
    } catch (error) {
      console.error("Error exporting as PNG:", error);
      showToast("Failed to save PNG. Try again in a moment.", "error");
    }
  }

  function addManualNode() {
    const id = addTopic({
      label: newNodeLabel.value,
      emoji: newNodeEmoji.value || "✨",
    });
    if (!id) return;
    selectedNodeId.value = id;
    selectedEdgeId.value = null;
    newNodeLabel.value = "";
    newNodeEmoji.value = "✨";
    showAddNode.value = false;
  }

  function startInlineRename(id: string) {
    if (isViewingShared.value) return;
    const current = conversationData.value?.nodes.find((n) => n.id === id);
    if (!current) return;
    selectedNodeId.value = id;
    selectedEdgeId.value = null;
    editingEmoji.value = false;
    pickingMerge.value = false;
    pickingLinkTarget.value = false;
    inlineRenameValue.value = current.label ?? "";
    isRenamingInline.value = true;
  }

  function commitInlineRename() {
    const id = selectedNodeId.value;
    if (!id) {
      isRenamingInline.value = false;
      return;
    }
    const val = inlineRenameValue.value.trim();
    const current = conversationData.value?.nodes.find((n) => n.id === id);
    if (val && val !== current?.label) {
      renameTopic(id, val);
    }
    isRenamingInline.value = false;
  }

  function applyEmoji(id: string, emoji: string) {
    if (isViewingShared.value) return;
    const trimmed = emoji.trim();
    if (!trimmed) return;
    updateTopicEmoji(id, trimmed);
    editingEmoji.value = false;
    customEmojiValue.value = "";
  }

  function removeTopicWithUndo(id: string) {
    if (isViewingShared.value) return;
    const current = conversationData.value?.nodes.find((n) => n.id === id);
    const label = current?.label ?? "topic";
    deleteTopic(id);
    if (selectedNodeId.value === id) selectedNodeId.value = null;
    if (focusedNodeId.value === id) focusedNodeId.value = null;
    if (linkingFromId.value === id) linkingFromId.value = null;
    isRenamingInline.value = false;
    editingEmoji.value = false;
    pickingMerge.value = false;
    pickingLinkTarget.value = false;
    if (canUndo()) {
      showUndoToast(`Removed "${label}"`, undoLastMutation);
    }
  }

  function createActionForTopic(label: string, primaryVoice?: string) {
    if (isViewingShared.value) return;
    const id = addActionItemFromTopic({
      description: `Follow up on ${label}`,
      assignee: primaryVoice ?? null,
    });
    if (!id) return;
    if (canUndo()) {
      showUndoToast(`Added action for "${label}"`, undoLastMutation);
    } else {
      showToast(`Added action for "${label}"`, "success");
    }
  }

  // ===================================================================
  // LIFECYCLE & REACTIVE SYNC
  // ===================================================================

  useEffect(() => {
    return () => {
      clearTimeout(positionDebounceTimerRef.current);
      if (emojimapHandleRef.current) {
        emojimapHandleRef.current.destroy();
      }
    };
  }, []);

  function computeGraphSig(): string {
    return JSON.stringify([
      topics.value.map((t) => [t.id, t.label, t.emoji, t.color]),
      relationships.value.map((r) => [
        r.id,
        r.source_topic_id,
        r.target_topic_id,
        r.kind ?? "",
      ]),
      layoutMode.value,
    ]);
  }
  const lastGraphSigRef = useRef<string>("");

  useEffect(() => {
    if (topics.value.length > 0 && emojimapHandleRef.current) {
      const sig = computeGraphSig();
      if (sig === lastGraphSigRef.current) return;
      lastGraphSigRef.current = sig;

      const preset = LAYOUT_PRESETS[layoutMode.value];
      const layoutChanged = lastLayoutModeRef.current !== layoutMode.value;
      lastLayoutModeRef.current = layoutMode.value;

      emojimapHandleRef.current.update({
        nodes: topics.value,
        edges: buildD3Edges(),
        reheatLayout: layoutChanged,
        config: {
          linkDistance: preset.linkDistance,
          chargeStrength: preset.chargeStrength,
          collisionRadius: preset.collisionRadius,
          layoutMode: layoutMode.value,
          showEdgeLabels: showEdgeLabels.value,
          selectedNodeId: selectedNodeId.value,
          selectedEdgeId: selectedEdgeId.value,
          linkingSourceId: linkingFromId.value,
        },
      });
    }
  }, [topics.value, relationships.value, layoutMode.value]);

  // Cheap highlight repaint on selection / link-mode change + Board Magnetism sync
  useEffect(() => {
    isRenamingInline.value = false;
    editingEmoji.value = false;
    pickingMerge.value = false;
    pickingLinkTarget.value = false;
    emojimapHandleRef.current?.setSelection({
      selectedNodeId: selectedNodeId.value,
      selectedEdgeId: selectedEdgeId.value,
      linkingSourceId: linkingFromId.value,
    });
    setActiveTopic(selectedNodeId.value ?? focusedNodeId.value ?? null);
  }, [
    selectedNodeId.value,
    selectedEdgeId.value,
    linkingFromId.value,
    focusedNodeId.value,
  ]);

  // Cheap edge label toggle
  useEffect(() => {
    emojimapHandleRef.current?.setShowEdgeLabels(showEdgeLabels.value);
  }, [showEdgeLabels.value]);

  // Focus mode
  useEffect(() => {
    emojimapHandleRef.current?.setFocus(focusedNodeId.value);
  }, [focusedNodeId.value]);

  // Honor "Show on map" jumps coming from TopicThreadsViz
  useEffect(() => {
    const req = focusMapTopicRequest.value;
    if (!req) return;
    selectedNodeId.value = req.topicId;
    selectedEdgeId.value = null;
    const t = setTimeout(() => {
      emojimapHandleRef.current?.focusNodeInView(req.topicId);
    }, 120);
    return () => clearTimeout(t);
  }, [focusMapTopicRequest.value?.nonce]);

  // Rebuild graph into inline vs fullscreen container when toggling fullscreen
  useEffect(() => {
    if (topics.value.length === 0) return;
    const timeoutId = setTimeout(() => initializeVisualization(), 50);
    return () => clearTimeout(timeoutId);
  }, [isFullscreen.value]);

  // Unified, layered Escape handler (peels strictly ONE layer per press)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Let Modal / ContextMenu handle their own Escape first!
      if (showAddNode.value || contextMenuVisible.value) return;

      if (linkingFromId.value) {
        event.stopPropagation();
        linkingFromId.value = null;
        return;
      }
      if (searchOpen.value) {
        event.stopPropagation();
        searchOpen.value = false;
        searchQuery.value = "";
        return;
      }
      if (isRenamingInline.value) {
        event.stopPropagation();
        isRenamingInline.value = false;
        return;
      }
      if (editingEmoji.value) {
        event.stopPropagation();
        editingEmoji.value = false;
        return;
      }
      if (pickingMerge.value || pickingLinkTarget.value) {
        event.stopPropagation();
        pickingMerge.value = false;
        pickingLinkTarget.value = false;
        return;
      }
      if (selectedNodeId.value || selectedEdgeId.value) {
        event.stopPropagation();
        selectedNodeId.value = null;
        selectedEdgeId.value = null;
        return;
      }
      if (focusedNodeId.value) {
        event.stopPropagation();
        focusedNodeId.value = null;
        return;
      }
      if (isFullscreen.value) {
        event.stopPropagation();
        isFullscreen.value = false;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // ===================================================================
  // RENDER STATES
  // ===================================================================

  if (loading) {
    const NODES = [
      { cx: 26, cy: 62, r: 7 },
      { cx: 50, cy: 30, r: 9 },
      { cx: 74, cy: 58, r: 6 },
      { cx: 40, cy: 88, r: 5 },
      { cx: 88, cy: 88, r: 6 },
    ];
    const EDGES = [[0, 1], [1, 2], [0, 3], [2, 4]];

    return (
      <div
        class="flex h-full items-center justify-center"
        aria-hidden="true"
        style="opacity: 0.6;"
      >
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
    );
  }

  if (topics.value.length === 0) {
    return (
      <div class="empty-state" style="min-height: 400px;">
        <div class="empty-state-icon">🌱</div>
        <div class="empty-state-text">
          No topics mapped yet. Add or record a few thoughts to grow the map.
        </div>
      </div>
    );
  }

  const readOnly = isViewingShared.value;
  const speakers = conversationData.value?.transcript?.speakers ?? [];

  // Contextual right-click menu
  const ctxNodeId = contextMenuNodeId.value;
  const contextMenuItems = ctxNodeId
    ? [
      {
        label: focusedNodeId.value === ctxNodeId
          ? "Show all topics"
          : "Focus neighborhood",
        icon: "fa-compass",
        onClick: () => {
          focusedNodeId.value = focusedNodeId.value === ctxNodeId
            ? null
            : ctxNodeId;
        },
      },
      ...(!readOnly
        ? [
          {
            label: "Link to another topic",
            icon: "fa-link",
            onClick: () => {
              linkingFromId.value = ctxNodeId;
              selectedNodeId.value = ctxNodeId;
              selectedEdgeId.value = null;
            },
          },
          {
            label: "Rename topic",
            icon: "fa-pen",
            onClick: () => startInlineRename(ctxNodeId),
          },
          {
            label: "Remove topic",
            icon: "fa-trash-can",
            onClick: () => removeTopicWithUndo(ctxNodeId),
          },
        ]
        : []),
    ]
    : [
      ...(!readOnly
        ? [
          {
            label: "Add topic",
            icon: "fa-plus",
            onClick: () => {
              showAddNode.value = true;
            },
          },
        ]
        : []),
      {
        label: "Fit map in view",
        icon: "fa-compass",
        onClick: fitToView,
      },
      {
        label: "Re-tidy layout",
        icon: "fa-rotate",
        onClick: resetVisualization,
      },
      {
        label: "Save map as PNG",
        icon: "fa-camera",
        onClick: exportAsPng,
      },
    ];

  const selectedNode = selectedNodeId.value
    ? topics.value.find((node) => node.id === selectedNodeId.value)
    : null;

  const connectedEntries = selectedNode
    ? relationships.value
      .map((edge, idx) => {
        if (edge.source_topic_id === selectedNode.id) {
          const peer = topics.value.find((n) => n.id === edge.target_topic_id);
          return peer
            ? {
              edge,
              edgeId: getRelationshipId(edge, idx),
              peer,
              dir: "out" as const,
            }
            : null;
        }
        if (edge.target_topic_id === selectedNode.id) {
          const peer = topics.value.find((n) => n.id === edge.source_topic_id);
          return peer
            ? {
              edge,
              edgeId: getRelationshipId(edge, idx),
              peer,
              dir: "in" as const,
            }
            : null;
        }
        return null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
    : [];

  const otherTopics = selectedNode
    ? topics.value.filter((t) => t.id !== selectedNode.id)
    : [];

  const selectedEvidence = selectedNode
    ? matchTopicEvidence(selectedNode, conversationData.value)
    : null;

  const selectedEdge = selectedEdgeId.value
    ? relationships.value.find((edge, index) =>
      getRelationshipId(edge, index) === selectedEdgeId.value
    )
    : null;
  const edgeSource = selectedEdge
    ? topics.value.find((node) => node.id === selectedEdge.source_topic_id)
    : null;
  const edgeTarget = selectedEdge
    ? topics.value.find((node) => node.id === selectedEdge.target_topic_id)
    : null;

  const linkingSourceNode = linkingFromId.value
    ? topics.value.find((n) => n.id === linkingFromId.value)
    : null;

  const searchMatches = searchQuery.value.trim()
    ? topics.value.filter((t) =>
      t.label.toLowerCase().includes(searchQuery.value.trim().toLowerCase()) ||
      t.aliases?.some((a) =>
        a.toLowerCase().includes(searchQuery.value.trim().toLowerCase())
      )
    )
    : topics.value;

  function renderLinkingBanner() {
    if (!linkingSourceNode) return null;
    return (
      <div class="topic-map-banner" role="status" aria-live="polite">
        <i class="fa fa-link" aria-hidden="true"></i>
        <span>
          Linking from{" "}
          <strong>
            {linkingSourceNode.emoji || "✨"} {linkingSourceNode.label}
          </strong>{" "}
          — tap another topic
        </span>
        <button
          type="button"
          class="topic-map-banner__cancel"
          onClick={() => (linkingFromId.value = null)}
        >
          Cancel
        </button>
      </div>
    );
  }

  function renderSearchBox() {
    if (topics.value.length < 5 && !isFullscreen.value) return null;
    return (
      <div class="topic-map-search-wrap">
        {searchOpen.value
          ? (
            <div class="topic-map-search-box">
              <i class="fa fa-magnifying-glass" aria-hidden="true"></i>
              <input
                type="search"
                value={searchQuery.value}
                onInput={(e) =>
                  searchQuery.value = (e.target as HTMLInputElement).value}
                placeholder="Jump to topic…"
                aria-label="Jump to topic"
                autoFocus
              />
              <button
                type="button"
                class="topic-map-search-close"
                onClick={() => {
                  searchOpen.value = false;
                  searchQuery.value = "";
                }}
                aria-label="Close topic search"
              >
                <i class="fa fa-xmark" aria-hidden="true"></i>
              </button>
              {searchQuery.value.trim() && (
                <div class="topic-map-search-results" role="listbox">
                  {searchMatches.length === 0
                    ? (
                      <div class="topic-map-search-empty">
                        No matching topics
                      </div>
                    )
                    : (
                      searchMatches.slice(0, 6).map((t) => (
                        <button
                          type="button"
                          key={t.id}
                          role="option"
                          class="topic-map-search-item"
                          onClick={() => {
                            selectedNodeId.value = t.id;
                            selectedEdgeId.value = null;
                            searchOpen.value = false;
                            searchQuery.value = "";
                            emojimapHandleRef.current?.focusNodeInView(t.id);
                          }}
                        >
                          <span>{t.emoji || "✨"}</span>
                          <span class="truncate">{t.label}</span>
                        </button>
                      ))
                    )}
                </div>
              )}
            </div>
          )
          : (
            <button
              type="button"
              class="topic-map-search-trigger tooltip-btn"
              data-tip="Find topic"
              data-tip-align="right"
              aria-label="Find topic"
              onClick={() => (searchOpen.value = true)}
            >
              <i class="fa fa-magnifying-glass" aria-hidden="true"></i>
            </button>
          )}
      </div>
    );
  }

  function renderNodeDetail() {
    if (!selectedNode) return null;
    const isFocused = focusedNodeId.value === selectedNode.id;
    const evidence = selectedEvidence;

    return (
      <aside class="topic-node-detail" aria-live="polite">
        <button
          type="button"
          class="topic-node-detail__close"
          onClick={() => {
            selectedNodeId.value = null;
            isRenamingInline.value = false;
            editingEmoji.value = false;
            pickingMerge.value = false;
            pickingLinkTarget.value = false;
          }}
          aria-label="Close topic details"
        >
          <i class="fa fa-xmark" aria-hidden="true"></i>
        </button>

        <div class="topic-node-detail__head">
          <button
            type="button"
            class={`topic-node-detail__emoji ${
              !readOnly ? "is-editable" : ""
            } ${editingEmoji.value ? "is-open" : ""}`}
            onClick={() => {
              if (readOnly) return;
              editingEmoji.value = !editingEmoji.value;
              pickingMerge.value = false;
              pickingLinkTarget.value = false;
              customEmojiValue.value = selectedNode.emoji || "";
            }}
            title={!readOnly ? "Change emoji" : undefined}
            aria-label={!readOnly ? "Change topic emoji" : undefined}
            disabled={readOnly}
          >
            {selectedNode.emoji || "✨"}
          </button>

          <div class="min-w-0 flex-1 pr-6">
            {isRenamingInline.value && !readOnly
              ? (
                <div class="topic-node-rename-row">
                  <input
                    type="text"
                    class="topic-node-rename-input"
                    value={inlineRenameValue.value}
                    onInput={(e) =>
                      inlineRenameValue.value =
                        (e.target as HTMLInputElement).value}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitInlineRename();
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        isRenamingInline.value = false;
                      }
                    }}
                    maxLength={MAX_LABEL_LENGTH}
                    aria-label="Topic name"
                    autoFocus
                  />
                  <div class="topic-node-rename-btns">
                    <button
                      type="button"
                      class="topic-node-rename-btn is-save"
                      onClick={commitInlineRename}
                      disabled={!inlineRenameValue.value.trim()}
                      aria-label="Save topic name"
                    >
                      <i class="fa fa-check" aria-hidden="true"></i>
                    </button>
                    <button
                      type="button"
                      class="topic-node-rename-btn"
                      onClick={() => (isRenamingInline.value = false)}
                      aria-label="Cancel rename"
                    >
                      <i class="fa fa-xmark" aria-hidden="true"></i>
                    </button>
                  </div>
                </div>
              )
              : (
                <h4
                  class={!readOnly ? "is-editable" : ""}
                  onClick={() => {
                    if (!readOnly) startInlineRename(selectedNode.id);
                  }}
                  title={!readOnly ? "Click to rename" : undefined}
                >
                  {selectedNode.label}
                </h4>
              )}
            <p class="topic-node-detail__sub">
              {connectedEntries.length === 0
                ? "Standalone thread"
                : `${connectedEntries.length} ${
                  connectedEntries.length === 1 ? "link" : "links"
                }`}
              {evidence && evidence.mentions.length > 0 &&
                ` · ${evidence.mentions.length} ${
                  evidence.mentions.length === 1 ? "mention" : "mentions"
                }`}
            </p>
            {!!selectedNode.aliases?.length && (
              <p class="topic-node-detail__aliases">
                Merged: {selectedNode.aliases.join(", ")}
              </p>
            )}
          </div>
        </div>

        {/* Inline emoji swap drawer */}
        {editingEmoji.value && !readOnly && (
          <div class="topic-node-subdrawer">
            <div class="topic-emoji-grid">
              {QUICK_EMOJIS.map((em) => (
                <button
                  type="button"
                  key={em}
                  class={`topic-emoji-choice ${
                    selectedNode.emoji === em ? "is-current" : ""
                  }`}
                  onClick={() => applyEmoji(selectedNode.id, em)}
                >
                  {em}
                </button>
              ))}
            </div>
            <div class="topic-emoji-custom-row">
              <input
                type="text"
                value={customEmojiValue.value}
                onInput={(e) =>
                  customEmojiValue.value = (e.target as HTMLInputElement).value}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    applyEmoji(selectedNode.id, customEmojiValue.value);
                  }
                }}
                placeholder="Any emoji…"
                maxLength={16}
                aria-label="Custom emoji"
              />
              <button
                type="button"
                class="topic-node-action"
                onClick={() =>
                  applyEmoji(selectedNode.id, customEmojiValue.value)}
                disabled={!customEmojiValue.value.trim()}
              >
                Use
              </button>
            </div>
          </div>
        )}

        {/* Primary actions */}
        <div class="topic-node-detail__actions">
          <button
            type="button"
            class={`topic-node-action ${isFocused ? "is-active" : ""}`}
            onClick={() => {
              focusedNodeId.value = isFocused ? null : selectedNode.id;
            }}
          >
            <i class="fa fa-compass" aria-hidden="true"></i>
            <span>{isFocused ? "Unfocus" : "Focus"}</span>
          </button>

          {!readOnly && otherTopics.length > 0 && (
            <button
              type="button"
              class={`topic-node-action ${
                linkingFromId.value === selectedNode.id ||
                  pickingLinkTarget.value
                  ? "is-active"
                  : ""
              }`}
              onClick={() => {
                const next = !pickingLinkTarget.value;
                pickingLinkTarget.value = next;
                linkingFromId.value = next ? selectedNode.id : null;
                pickingMerge.value = false;
                editingEmoji.value = false;
              }}
            >
              <i class="fa fa-link" aria-hidden="true"></i>
              <span>Link</span>
            </button>
          )}

          {!readOnly && (
            <button
              type="button"
              class="topic-node-action"
              onClick={() => startInlineRename(selectedNode.id)}
            >
              <i class="fa fa-pen" aria-hidden="true"></i>
              <span>Rename</span>
            </button>
          )}

          {!readOnly && otherTopics.length > 0 && (
            <button
              type="button"
              class={`topic-node-action ${
                pickingMerge.value ? "is-active" : ""
              }`}
              onClick={() => {
                pickingMerge.value = !pickingMerge.value;
                pickingLinkTarget.value = false;
                linkingFromId.value = null;
                editingEmoji.value = false;
              }}
            >
              <i class="fa fa-compress" aria-hidden="true"></i>
              <span>Merge</span>
            </button>
          )}

          {!readOnly && (
            <button
              type="button"
              class="topic-node-action topic-node-action--recede"
              onClick={() => removeTopicWithUndo(selectedNode.id)}
              aria-label="Remove topic"
              title="Remove topic"
            >
              <i class="fa fa-trash-can" aria-hidden="true"></i>
            </button>
          )}
        </div>

        {/* Inline link-target picker (works alongside clicking directly on the map) */}
        {pickingLinkTarget.value && !readOnly && otherTopics.length > 0 && (
          <div class="topic-node-subdrawer">
            <div class="topic-node-section-label">
              Connect to a topic (or tap one on the map):
            </div>
            <div class="topic-node-picker-list">
              {otherTopics.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  class="topic-node-picker-chip"
                  onClick={() => connectTopics(selectedNode.id, t.id)}
                >
                  <span>{t.emoji || "✨"}</span>
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Accessible merge picker */}
        {pickingMerge.value && !readOnly && otherTopics.length > 0 && (
          <div class="topic-node-subdrawer">
            <div class="topic-node-section-label">
              Merge "{selectedNode.label}" into:
            </div>
            <div class="topic-node-picker-list">
              {otherTopics.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  class="topic-node-picker-chip"
                  onClick={() => mergeTopicInto(selectedNode.id, t.id)}
                >
                  <span>{t.emoji || "✨"}</span>
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Scrollable evidence & connections body */}
        <div class="topic-node-detail__body">
          {/* Voices */}
          {evidence && evidence.voices.length > 0 && (
            <div class="topic-node-section">
              <div class="topic-node-section-label">Voices</div>
              <div class="topic-node-voices">
                {evidence.voices.slice(0, 5).map((voice) => (
                  <span key={voice} class="topic-voice-pill">
                    <span
                      class="topic-voice-pill__dot"
                      style={{
                        backgroundColor: speakerColor(voice, speakers),
                      }}
                    />
                    {voice}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Transcript snippets (click to jump!) */}
          {evidence && evidence.mentions.length > 0 && (
            <div class="topic-node-section">
              <div class="topic-node-section-label">In transcript</div>
              <div class="topic-node-mentions">
                {evidence.mentions.slice(0, 2).map((m) => (
                  <button
                    type="button"
                    key={`${m.turnIndex}`}
                    class="topic-node-mention-btn"
                    onClick={() => {
                      if (isFullscreen.value) isFullscreen.value = false;
                      jumpToTranscript(m.turnIndex, selectedNode.label);
                    }}
                  >
                    {m.speaker && <strong>{m.speaker}:</strong>}
                    <span>“{m.excerpt}”</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Related actions + 1-tap board bridges */}
          <div class="topic-node-section">
            <div class="topic-node-section-row">
              <span class="topic-node-section-label">Board bridges</span>
              <div class="topic-node-bridge-btns">
                {!readOnly && (
                  <button
                    type="button"
                    class="topic-bridge-btn"
                    onClick={() =>
                      createActionForTopic(
                        selectedNode.label,
                        evidence?.voices[0],
                      )}
                  >
                    <i class="fa fa-list-check" aria-hidden="true"></i>
                    <span>+ Action</span>
                  </button>
                )}
                <button
                  type="button"
                  class="topic-bridge-btn"
                  onClick={() => {
                    if (isFullscreen.value) isFullscreen.value = false;
                    askAboutTopic(selectedNode.label);
                  }}
                >
                  <i class="fa fa-comment" aria-hidden="true"></i>
                  <span>Ask</span>
                </button>
              </div>
            </div>
            {evidence && evidence.relatedActions.length > 0 && (
              <ul class="topic-node-actions-list">
                {evidence.relatedActions.slice(0, 3).map((item) => (
                  <li
                    key={item.id}
                    class={item.status === "completed" ? "is-done" : ""}
                  >
                    <span class="topic-node-action-dot" aria-hidden="true" />
                    <span class="truncate">{item.description}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Typed connections */}
          {connectedEntries.length > 0 && (
            <div class="topic-node-section">
              <div class="topic-node-section-label">Connections</div>
              <div class="topic-node-detail__links">
                {connectedEntries.map(({ edge, edgeId, peer, dir }) => (
                  <div key={edgeId} class="topic-node-link-row">
                    <button
                      type="button"
                      class="topic-node-link-peer"
                      onClick={() => (selectedNodeId.value = peer.id)}
                    >
                      <span class="topic-node-link-verb">
                        {dir === "out" ? "→" : "←"} {edgePhrase(edge.kind)}
                      </span>
                      <span class="topic-node-link-name">
                        {peer.emoji || "•"} {peer.label}
                      </span>
                    </button>
                    {!readOnly && (
                      <button
                        type="button"
                        class="topic-node-link-edit"
                        aria-label={`Edit link with ${peer.label}`}
                        title="Edit link"
                        onClick={() => {
                          selectedEdgeId.value = edgeId;
                          selectedNodeId.value = null;
                        }}
                      >
                        <i class="fa fa-pen" aria-hidden="true"></i>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </aside>
    );
  }

  function renderEdgeDetail() {
    if (!selectedEdge) return null;
    return (
      <aside class="topic-node-detail topic-edge-detail" aria-live="polite">
        <button
          type="button"
          class="topic-node-detail__close"
          onClick={() => (selectedEdgeId.value = null)}
          aria-label="Close relationship details"
        >
          <i class="fa fa-xmark" aria-hidden="true"></i>
        </button>

        <div class="topic-node-detail__head">
          <div class="topic-node-detail__emoji">→</div>
          <div class="min-w-0 flex-1 pr-6">
            <h4>Connection</h4>
            <p class="topic-node-detail__sub">
              {(edgeSource || edgeTarget)
                ? `${edgeSource?.emoji || "•"} ${
                  edgeSource?.label || "Topic"
                } ${edgePhrase(selectedEdge.kind)} ${
                  edgeTarget?.emoji || "•"
                } ${edgeTarget?.label || "Topic"}.`
                : "Links two related topics."}
            </p>
          </div>
        </div>

        <div class="topic-node-detail__body">
          {/* Interactive 1-tap relationship kind switcher */}
          {edgeSource && edgeTarget && !readOnly && (
            <div class="topic-node-section">
              <div class="topic-node-section-label">Relationship type</div>
              <div class="topic-edge-kind-grid">
                {EDGE_KIND_ENTRIES.map(([kindKey, phrase]) => {
                  const isCurrent = selectedEdge.kind === kindKey;
                  return (
                    <button
                      type="button"
                      key={kindKey}
                      class={`topic-edge-kind-pill ${
                        isCurrent ? "is-active" : ""
                      }`}
                      onClick={() => {
                        updateEdge(edgeSource.id, edgeTarget.id, {
                          kind: isCurrent ? null : kindKey,
                        });
                      }}
                    >
                      {phrase}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {edgeSource && edgeTarget && !readOnly && (
            <div class="topic-node-detail__actions">
              <button
                type="button"
                class="topic-node-action"
                onClick={() => {
                  updateEdge(edgeSource.id, edgeTarget.id, { reverse: true });
                }}
              >
                <i class="fa fa-arrow-right" aria-hidden="true"></i>
                <span>Flip direction</span>
              </button>
              <button
                type="button"
                class="topic-node-action topic-node-action--recede"
                onClick={() => {
                  const srcLabel = edgeSource.label || "topic";
                  const tgtLabel = edgeTarget.label || "topic";
                  deleteEdge(edgeSource.id, edgeTarget.id);
                  selectedEdgeId.value = null;
                  if (canUndo()) {
                    showUndoToast(
                      `Unlinked "${srcLabel}" and "${tgtLabel}"`,
                      undoLastMutation,
                    );
                  }
                }}
              >
                <i class="fa fa-link-slash" aria-hidden="true"></i>
                <span>Unlink</span>
              </button>
            </div>
          )}

          <div class="topic-node-detail__links topic-edge-endpoints">
            {[edgeSource, edgeTarget].filter(Boolean).map((topic: any) => (
              <button
                type="button"
                key={topic.id}
                class="topic-node-picker-chip"
                onClick={() => {
                  selectedNodeId.value = topic.id;
                  selectedEdgeId.value = null;
                }}
              >
                <span>{topic.emoji || "•"}</span>
                <span>{topic.label}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>
    );
  }

  function renderControls() {
    const layoutInfo = LAYOUT_PRESETS[layoutMode.value];
    return (
      <div class="topic-map-ctrls">
        {!readOnly && (
          <button
            type="button"
            class="topic-map-ctrl topic-map-ctrl--add tooltip-btn"
            data-tip="Add a topic"
            onClick={() => (showAddNode.value = true)}
            aria-label="Add topic"
          >
            <i class="fa fa-plus" aria-hidden="true"></i>
            <span class="hidden sm:inline">Topic</span>
          </button>
        )}

        <div class="topic-map-ctrls__dock">
          {focusedNodeId.value && (
            <button
              type="button"
              class="topic-map-ctrl topic-map-ctrl--active tooltip-btn"
              data-tip="Exit focus mode"
              onClick={() => (focusedNodeId.value = null)}
              aria-label="Show all topics"
            >
              <i class="fa fa-compress" aria-hidden="true"></i>
              <span>All</span>
            </button>
          )}

          <button
            type="button"
            class={`topic-map-ctrl topic-map-ctrl--mode tooltip-btn ${
              layoutMode.value !== "organic" ? "is-engaged" : ""
            }`}
            data-tip={layoutInfo.tip}
            onClick={cycleLayout}
            aria-label={`Layout mode: ${layoutInfo.label}`}
          >
            {layoutMode.value === "radial" ? <RadialIcon /> : (
              <i
                class={layoutMode.value === "spread"
                  ? "fa fa-share-nodes"
                  : "fa fa-diagram-project"}
                aria-hidden="true"
              >
              </i>
            )}
            <span class="hidden lg:inline">{layoutInfo.label}</span>
          </button>

          <button
            type="button"
            class={`topic-map-ctrl tooltip-btn ${
              showEdgeLabels.value ? "is-engaged" : ""
            }`}
            data-tip={showEdgeLabels.value
              ? "Hide link labels"
              : "Show link labels"}
            onClick={() => (showEdgeLabels.value = !showEdgeLabels.value)}
            aria-label="Toggle relationship labels"
            aria-pressed={showEdgeLabels.value}
          >
            <LabelsPillIcon />
          </button>

          <span class="topic-map-ctrls__sep" aria-hidden="true" />

          <button
            type="button"
            class="topic-map-ctrl hidden sm:inline-flex tooltip-btn"
            data-tip="Zoom out"
            onClick={zoomOut}
            aria-label="Zoom out"
          >
            <ZoomOutIcon />
          </button>

          <button
            type="button"
            class="topic-map-ctrl tooltip-btn"
            data-tip="Center & fit map"
            onClick={fitToView}
            aria-label="Fit map in view"
          >
            <CrosshairIcon />
          </button>

          <button
            type="button"
            class="topic-map-ctrl hidden sm:inline-flex tooltip-btn"
            data-tip="Zoom in"
            onClick={zoomIn}
            aria-label="Zoom in"
          >
            <ZoomInIcon />
          </button>

          <button
            type="button"
            class="topic-map-ctrl tooltip-btn"
            data-tip="Re-tidy layout"
            data-tip-align="right"
            onClick={resetVisualization}
            aria-label="Re-tidy layout"
          >
            <i class="fa fa-rotate" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div class="topic-map-root relative flex h-full w-full flex-col">
      <div class="topic-map-stage relative flex-1 min-h-0 w-full">
        <div
          ref={svgContainerRef}
          class="topic-map-canvas topic-map-canvas--bleed w-full overflow-hidden"
          style="height: 100%; min-height: 440px;"
        />
        {renderLinkingBanner()}
        {renderSearchBox()}
        {renderControls()}
        <div class="topic-map-inspector-desktop">
          {renderNodeDetail()}
          {renderEdgeDetail()}
        </div>
      </div>

      {/* Mobile non-blocking drawer below the canvas so tapping a node never blacks out the map */}
      {(selectedNode || selectedEdge) && (
        <div class="topic-map-inspector-mobile">
          {renderNodeDetail()}
          {renderEdgeDetail()}
        </div>
      )}

      <ContextMenu
        visible={contextMenuVisible.value}
        x={contextMenuX.value}
        y={contextMenuY.value}
        items={contextMenuItems}
        onClose={() => (contextMenuVisible.value = false)}
      />

      {isFullscreen.value && (
        <BodyPortal>
          <div
            class="topic-map-fullscreen"
            role="dialog"
            aria-modal="true"
            aria-labelledby="topic-map-fullscreen-title"
          >
            <div class="topic-map-fullscreen__panel">
              <div class="topic-map-fullscreen__header">
                <div class="flex items-center gap-2.5 min-w-0">
                  <span class="card-header-icon" aria-hidden="true">
                    <i class="fa fa-diagram-project"></i>
                  </span>
                  <div class="min-w-0">
                    <div class="flex items-center gap-2">
                      <h3 id="topic-map-fullscreen-title">Topic Map</h3>
                      <span class="card-header-count">
                        {topics.value.length}{" "}
                        {topics.value.length === 1 ? "topic" : "topics"}
                      </span>
                    </div>
                    <p class="topic-map-fullscreen__hint-desktop">
                      Drag to arrange · drop onto another to merge ·
                      double-click to focus
                    </p>
                    <p class="topic-map-fullscreen__hint-touch">
                      Drag to arrange · pinch to zoom · tap a topic to inspect
                      or link
                    </p>
                  </div>
                </div>
                <div class="topic-map-fullscreen__actions">
                  <button
                    type="button"
                    class="topic-fs-btn topic-fs-btn--pill"
                    onClick={exportAsPng}
                    aria-label="Save map as PNG"
                  >
                    <i class="fa fa-camera" aria-hidden="true"></i>
                    <span class="hidden sm:inline">Save PNG</span>
                  </button>
                  <button
                    type="button"
                    class="topic-fs-btn"
                    onClick={toggleFullscreen}
                    aria-label="Close fullscreen map"
                  >
                    <i class="fa fa-xmark" aria-hidden="true"></i>
                  </button>
                </div>
              </div>
              <div class="topic-map-fullscreen__stage">
                <div
                  ref={fullscreenContainerRef}
                  class="topic-map-canvas topic-map-fullscreen__canvas"
                />
                {renderLinkingBanner()}
                {renderSearchBox()}
                {renderControls()}
                {renderNodeDetail()}
                {renderEdgeDetail()}
              </div>
            </div>
          </div>
        </BodyPortal>
      )}

      {/* Rendered AFTER fullscreen portal with elevated zIndex so + Topic ALWAYS opens on top of Fullscreen */}
      {showAddNode.value && (
        <Modal
          open
          onClose={() => (showAddNode.value = false)}
          titleId="add-topic-modal-title"
          panelClass="max-w-sm"
          zIndex={140}
        >
          <div class="modal-stack">
            <h3
              id="add-topic-modal-title"
              style={{
                margin: 0,
                fontSize: "var(--heading-size)",
                fontWeight: 700,
                color: "var(--color-text)",
              }}
            >
              Add topic
            </h3>
            <div class="flex items-center gap-2 mt-1">
              <input
                type="text"
                value={newNodeEmoji.value}
                onInput={(event) =>
                  newNodeEmoji.value = (event.target as HTMLInputElement).value}
                placeholder="✨"
                maxLength={16}
                aria-label="Topic emoji"
                class="w-12 h-11 text-center text-xl shrink-0 border-[1.5px] border-[var(--line-ink-soft)] rounded-lg bg-[var(--paper-recessed)] focus:border-[var(--line-ink)] focus:bg-[var(--paper-cream)] focus:outline-none"
              />
              <input
                type="text"
                value={newNodeLabel.value}
                onInput={(event) =>
                  newNodeLabel.value = (event.target as HTMLInputElement).value}
                onKeyDown={(event) => {
                  if (event.key === "Enter") addManualNode();
                }}
                placeholder="New topic thread…"
                maxLength={MAX_LABEL_LENGTH}
                autoFocus
                aria-label="Topic name"
                class="flex-1 min-w-0 h-11 px-3 border-[1.5px] border-[var(--line-ink-soft)] rounded-lg bg-[var(--paper-recessed)] focus:border-[var(--line-ink)] focus:bg-[var(--paper-cream)] focus:outline-none text-sm font-medium"
              />
            </div>
            <div class="topic-emoji-grid mt-1">
              {QUICK_EMOJIS.slice(0, 8).map((em) => (
                <button
                  type="button"
                  key={em}
                  class={`topic-emoji-choice ${
                    newNodeEmoji.value === em ? "is-current" : ""
                  }`}
                  onClick={() => (newNodeEmoji.value = em)}
                >
                  {em}
                </button>
              ))}
            </div>
            <div class="modal-actions mt-3">
              <button
                type="button"
                class="btn btn--secondary"
                style={{ flex: 1 }}
                onClick={() => (showAddNode.value = false)}
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn btn--primary"
                style={{ flex: 1 }}
                onClick={addManualNode}
                disabled={!newNodeLabel.value.trim()}
              >
                Add topic
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
