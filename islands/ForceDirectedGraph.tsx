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
 *   - Zoom-locked Detective Board overlay (lazy-loaded only when needed!)
 *   - Crisp 2× retina SVG-to-PNG export & rock-solid Fullscreen modal
 */

import type { ComponentType } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { useComputed, useSignal } from "@preact/signals";
import {
  canUndo,
  conversationData,
  isViewingShared,
  undoLastMutation,
} from "@signals/conversationStore.ts";
import {
  type EmojimapHandle,
  forceDirectedEmojimap,
  type ViewportTransform,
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
  filterTranscriptBySpeaker,
  focusMapTopicRequest,
  jumpToTranscript,
  mapAnnotateLocked,
  mapAnnotationsVisible,
  setActiveTopic,
} from "@signals/topicLensStore.ts";
import type { DetectiveSnapshot } from "@core/types/conversation-data.ts";
import { parseSketchElements } from "@core/realtime/whiteboardScene.ts";
import { matchTopicEvidence } from "@utils/topicMatch.ts";
import { exportTopicMapAsPng } from "@utils/exportMapPng.ts";
import { showToast, showUndoToast } from "@utils/toast.ts";
import { soundBloom, soundTick, soundToggle } from "@utils/sound.ts";
import { ConstellationSkeleton } from "../components/BoardSkeleton.tsx";
import BodyPortal from "../components/BodyPortal.tsx";
import ContextMenu from "../components/ContextMenu.tsx";
import TopicNodeInspector from "../components/topic-map/TopicNodeInspector.tsx";
import TopicEdgeInspector from "../components/topic-map/TopicEdgeInspector.tsx";
import TopicMapControls, {
  LAYOUT_ORDER,
  LAYOUT_PRESETS,
  TopicDetectiveBar,
  TopicLinkingBanner,
  TopicSearchBox,
} from "../components/topic-map/TopicMapControls.tsx";
import AddTopicModal from "../components/topic-map/AddTopicModal.tsx";
import type {
  SharedWhiteboardProps,
  SketchPadHandle,
} from "./SharedWhiteboard.tsx";

interface ForceDirectedGraphProps {
  loading?: boolean;
}

const EDGE_INK = "#1f1c18";
const MAX_DETECTIVE_SNAPSHOTS = 12;

export default function ForceDirectedGraph(
  { loading = false }: ForceDirectedGraphProps,
) {
  const svgContainerRef = useRef<HTMLDivElement>(null);
  const fullscreenContainerRef = useRef<HTMLDivElement | null>(null);
  const overlayPadRef = useRef<SketchPadHandle | null>(null);
  const positionDebounceTimerRef = useRef<number | undefined>(undefined);
  const emojimapHandleRef = useRef<EmojimapHandle | null>(null);
  const lastLayoutModeRef = useRef<LayoutMode>("organic");
  const viewportTransformRef = useRef<ViewportTransform>({ x: 0, y: 0, k: 1 });

  const isFullscreen = useSignal(false);
  const overlayMarkCount = useSignal(0);
  const OverlayWhiteboard = useSignal<
    ComponentType<SharedWhiteboardProps> | null
  >(null);
  const renamingSnapId = useSignal<string | null>(null);
  const renamingSnapValue = useSignal("");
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
  const quickLinkedLabel = useSignal("");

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

  function connectNewTopic(sourceId: string) {
    if (isViewingShared.value) return;
    const label = quickLinkedLabel.value.trim();
    if (!label) return;
    const newId = addTopic({ label, emoji: "✨" });
    if (!newId) return;
    addEdge({ sourceId, targetId: newId, kind: "leads_to" });
    quickLinkedLabel.value = "";
    pickingLinkTarget.value = false;
    linkingFromId.value = null;
    selectedNodeId.value = newId;
    selectedEdgeId.value = null;
    if (canUndo()) {
      showUndoToast(`Added & linked "${label}"`, undoLastMutation);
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
    lastNodeIdsRef.current = new Set(topics.value.map((n) => n.id));

    emojimapHandleRef.current = forceDirectedEmojimap(container, {
      nodes: topics.value,
      edges: buildD3Edges(),
      seedPositions,
      onZoomTransform: (t) => {
        viewportTransformRef.current = t;
        overlayPadRef.current?.syncViewport(t);
      },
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

    const synced = emojimapHandleRef.current.getZoomTransform();
    viewportTransformRef.current = synced;
    overlayPadRef.current?.syncViewport(synced);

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
      overlayPadRef.current?.flush();
      const title = conversationData.value?.conversation.title || "Topic Map";
      const overlayCanvas = mapAnnotationsVisible.value
        ? overlayPadRef.current?.getCanvas() ?? null
        : null;
      await exportTopicMapAsPng(container, title, overlayCanvas);
    } catch (error) {
      console.error("Error exporting as PNG:", error);
      showToast("Failed to save PNG. Try again in a moment.", "error");
    }
  }

  // ===================================================================
  // DETECTIVE BOARD OVERLAY & SNAPSHOTS
  // ===================================================================

  const detectiveSnapshots = useComputed<DetectiveSnapshot[]>(
    () => conversationData.value?.detectiveSnapshots ?? [],
  );
  const activeSnapId = useComputed<string | null>(
    () => conversationData.value?.activeDetectiveSnapshotId ?? null,
  );
  const activeOverlayScene = useComputed<string | undefined>(() => {
    const data = conversationData.value;
    if (!data) return undefined;
    if (data.activeDetectiveSnapshotId) {
      const snap = (data.detectiveSnapshots ?? []).find(
        (s) => s.id === data.activeDetectiveSnapshotId,
      );
      if (snap) return snap.scene;
    }
    return data.mapAnnotations;
  });

  const shouldRenderOverlay = !loading && topics.value.length > 0 &&
    (mapAnnotateLocked.value ||
      (mapAnnotationsVisible.value &&
        (overlayMarkCount.value > 0 || activeSnapId.value !== null)));

  // Lazy-load SharedWhiteboard only when the Detective overlay actually renders.
  useEffect(() => {
    if (!shouldRenderOverlay || OverlayWhiteboard.value) return;
    let cancelled = false;
    import("./SharedWhiteboard.tsx")
      .then((mod) => {
        if (!cancelled) {
          OverlayWhiteboard.value = mod.default;
        }
      })
      .catch((err) => {
        console.error("Failed to load Detective annotation overlay:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [shouldRenderOverlay]);

  // Immediately push the live D3 camera transform whenever the overlay mounts or remounts.
  useEffect(() => {
    if (!shouldRenderOverlay || !OverlayWhiteboard.value) return;
    const t = emojimapHandleRef.current?.getZoomTransform() ??
      viewportTransformRef.current;
    overlayPadRef.current?.syncViewport(t);
  }, [
    shouldRenderOverlay,
    OverlayWhiteboard.value,
    isFullscreen.value,
    activeSnapId.value,
  ]);

  // Keep overlayMarkCount synced with the active scene (even before locking)
  useEffect(() => {
    const activeEls = parseSketchElements(activeOverlayScene.value).filter(
      (e) => !e.isDeleted,
    );
    overlayMarkCount.value = activeEls.length;
  }, [activeOverlayScene.value]);

  // Entering Annotate lock clears open inspector drawers for a clean drawing stage
  useEffect(() => {
    if (mapAnnotateLocked.value) {
      selectedNodeId.value = null;
      selectedEdgeId.value = null;
      linkingFromId.value = null;
      pickingLinkTarget.value = false;
      pickingMerge.value = false;
      mapAnnotationsVisible.value = true;
    } else {
      overlayPadRef.current?.flush();
    }
  }, [mapAnnotateLocked.value]);

  function handleOverlaySceneChange(scene: string) {
    if (isViewingShared.value) return;
    const current = conversationData.value;
    if (!current) return;
    const snapId = current.activeDetectiveSnapshotId;
    if (snapId) {
      const snaps = (current.detectiveSnapshots ?? []).map((s) =>
        s.id === snapId ? { ...s, scene } : s
      );
      conversationData.value = { ...current, detectiveSnapshots: snaps };
    } else {
      conversationData.value = { ...current, mapAnnotations: scene };
    }
  }

  function captureNodePositions(): Record<string, { x: number; y: number }> {
    const positions: Record<string, { x: number; y: number }> = {};
    for (const node of conversationData.value?.nodes ?? []) {
      if (
        node.position && Number.isFinite(node.position.x) &&
        Number.isFinite(node.position.y)
      ) {
        positions[node.id] = { x: node.position.x, y: node.position.y };
      }
    }
    return positions;
  }

  function saveDetectiveSnapshot() {
    if (isViewingShared.value) return;
    overlayPadRef.current?.flush();
    const current = conversationData.value;
    if (!current) return;
    const existing = current.detectiveSnapshots ?? [];
    if (existing.length >= MAX_DETECTIVE_SNAPSHOTS) {
      showToast(
        `Snapshot cap reached (${MAX_DETECTIVE_SNAPSHOTS}) — clear an older case first`,
        "warning",
      );
      return;
    }
    const scene = overlayPadRef.current?.getScene() ??
      activeOverlayScene.value ??
      JSON.stringify({
        elements: [],
        appState: { viewBackgroundColor: "#fffdf5" },
      });
    let maxCaseNum = 0;
    for (const s of existing) {
      const match = /^Case\s+(\d+)$/i.exec(s.name.trim());
      if (match) {
        const parsed = Number.parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed > maxCaseNum) maxCaseNum = parsed;
      }
    }
    const snap: DetectiveSnapshot = {
      id: `snap_${crypto.randomUUID().slice(0, 8)}`,
      name: `Case ${maxCaseNum + 1}`,
      createdAt: new Date().toISOString(),
      scene,
      nodePositions: captureNodePositions(),
    };
    conversationData.value = {
      ...current,
      detectiveSnapshots: [...existing, snap],
      activeDetectiveSnapshotId: snap.id,
    };
    soundBloom();
    showToast(`Saved snapshot "${snap.name}"`, "success");
  }

  function selectDetectiveSnapshot(snapId: string | null) {
    overlayPadRef.current?.flush();
    const current = conversationData.value;
    if (!current) return;
    const nextSnap = snapId
      ? (current.detectiveSnapshots ?? []).find((s) => s.id === snapId) ?? null
      : null;

    if (
      nextSnap?.nodePositions && Object.keys(nextSnap.nodePositions).length > 0
    ) {
      persistTopicPositions(nextSnap.nodePositions);
    }

    const latest = conversationData.value ?? current;
    conversationData.value = {
      ...latest,
      activeDetectiveSnapshotId: nextSnap ? nextSnap.id : null,
    };
    const nextScene = nextSnap ? nextSnap.scene : latest.mapAnnotations;
    overlayPadRef.current?.loadScene(nextScene);
    mapAnnotationsVisible.value = true;
    soundTick();
  }

  function commitRenameSnapshot(snapId: string) {
    const trimmed = renamingSnapValue.value.trim().slice(0, 32);
    renamingSnapId.value = null;
    if (!trimmed || isViewingShared.value) return;
    const current = conversationData.value;
    if (!current) return;
    const snaps = (current.detectiveSnapshots ?? []).map((s) =>
      s.id === snapId ? { ...s, name: trimmed } : s
    );
    conversationData.value = { ...current, detectiveSnapshots: snaps };
  }

  function deleteDetectiveSnapshot(snapId: string) {
    if (isViewingShared.value) return;
    const current = conversationData.value;
    if (!current) return;
    const prevSnaps = current.detectiveSnapshots ?? [];
    const removed = prevSnaps.find((s) => s.id === snapId);
    if (!removed) return;
    const nextSnaps = prevSnaps.filter((s) => s.id !== snapId);
    const nextActive = current.activeDetectiveSnapshotId === snapId
      ? null
      : current.activeDetectiveSnapshotId ?? null;
    conversationData.value = {
      ...current,
      detectiveSnapshots: nextSnaps,
      activeDetectiveSnapshotId: nextActive,
    };
    if (current.activeDetectiveSnapshotId === snapId) {
      overlayPadRef.current?.loadScene(current.mapAnnotations);
    }
    soundTick();
    showUndoToast(`Deleted "${removed.name}"`, () => {
      const latest = conversationData.value;
      if (!latest) return;
      conversationData.value = {
        ...latest,
        detectiveSnapshots: [...(latest.detectiveSnapshots ?? []), removed],
      };
    });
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
  const lastNodeIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (topics.value.length > 0 && emojimapHandleRef.current) {
      const sig = computeGraphSig();
      if (sig === lastGraphSigRef.current) return;
      lastGraphSigRef.current = sig;

      const nextIds = new Set(topics.value.map((t) => t.id));
      let overlap = 0;
      for (const id of nextIds) {
        if (lastNodeIdsRef.current.has(id)) overlap++;
      }
      const replacedWholeMap = lastNodeIdsRef.current.size > 0 && overlap === 0;
      lastNodeIdsRef.current = nextIds;

      const preset = LAYOUT_PRESETS[layoutMode.value];
      const layoutChanged = lastLayoutModeRef.current !== layoutMode.value ||
        replacedWholeMap;
      lastLayoutModeRef.current = layoutMode.value;

      if (replacedWholeMap) {
        selectedNodeId.value = null;
        selectedEdgeId.value = null;
        focusedNodeId.value = null;
      }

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

  // Unified, layered Escape + Delete/Backspace handler
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      const isTyping = el?.tagName === "INPUT" ||
        el?.tagName === "TEXTAREA" || Boolean(el?.isContentEditable);

      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        !isTyping && !isViewingShared.value && !showAddNode.value &&
        !contextMenuVisible.value && !mapAnnotateLocked.value
      ) {
        if (selectedNodeId.value) {
          event.preventDefault();
          removeTopicWithUndo(selectedNodeId.value);
          return;
        }
        if (selectedEdgeId.value) {
          const edge = relationships.value.find((r, i) =>
            getRelationshipId(r, i) === selectedEdgeId.value
          );
          if (edge) {
            event.preventDefault();
            deleteEdge(edge.source_topic_id, edge.target_topic_id);
            selectedEdgeId.value = null;
            if (canUndo()) {
              showUndoToast("Removed link", undoLastMutation);
            }
          }
          return;
        }
      }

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
      if (
        mapAnnotateLocked.value &&
        !document.querySelector(".sketch-pad__editor")
      ) {
        event.stopPropagation();
        mapAnnotateLocked.value = false;
        soundToggle(false);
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
    return (
      <div
        class="flex h-full items-center justify-center"
        aria-hidden="true"
        style="opacity: 0.6;"
      >
        <ConstellationSkeleton />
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
    ? topics.value.find((node) => node.id === selectedNodeId.value) ?? null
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
    ) ?? null
    : null;
  const edgeSource = selectedEdge
    ? topics.value.find((node) => node.id === selectedEdge.source_topic_id) ??
      null
    : null;
  const edgeTarget = selectedEdge
    ? topics.value.find((node) => node.id === selectedEdge.target_topic_id) ??
      null
    : null;

  const linkingSourceNode = linkingFromId.value
    ? topics.value.find((n) => n.id === linkingFromId.value) ?? null
    : null;

  const searchMatches = searchQuery.value.trim()
    ? topics.value.filter((t) =>
      t.label.toLowerCase().includes(searchQuery.value.trim().toLowerCase()) ||
      t.aliases?.some((a) =>
        a.toLowerCase().includes(searchQuery.value.trim().toLowerCase())
      )
    )
    : topics.value;

  function renderInspectors() {
    return (
      <>
        {selectedNode && (
          <TopicNodeInspector
            node={selectedNode}
            readOnly={readOnly}
            isFocused={focusedNodeId.value === selectedNode.id}
            connectedEntries={connectedEntries}
            otherTopics={otherTopics}
            evidence={selectedEvidence}
            speakers={speakers}
            isRenaming={isRenamingInline.value}
            renameValue={inlineRenameValue.value}
            editingEmoji={editingEmoji.value}
            customEmojiValue={customEmojiValue.value}
            pickingMerge={pickingMerge.value}
            pickingLinkTarget={pickingLinkTarget.value}
            quickLinkedLabel={quickLinkedLabel.value}
            onClose={() => {
              selectedNodeId.value = null;
              isRenamingInline.value = false;
              editingEmoji.value = false;
              pickingMerge.value = false;
              pickingLinkTarget.value = false;
            }}
            onToggleEmojiPicker={() => {
              if (readOnly) return;
              editingEmoji.value = !editingEmoji.value;
              pickingMerge.value = false;
              pickingLinkTarget.value = false;
              customEmojiValue.value = selectedNode.emoji || "";
            }}
            onCustomEmojiInput={(val) => (customEmojiValue.value = val)}
            onApplyEmoji={(em) => applyEmoji(selectedNode.id, em)}
            onStartRename={() => startInlineRename(selectedNode.id)}
            onRenameInput={(val) => (inlineRenameValue.value = val)}
            onCommitRename={commitInlineRename}
            onCancelRename={() => (isRenamingInline.value = false)}
            onToggleFocus={() => {
              focusedNodeId.value = focusedNodeId.value === selectedNode.id
                ? null
                : selectedNode.id;
            }}
            onToggleMergePicker={() => {
              pickingMerge.value = !pickingMerge.value;
              pickingLinkTarget.value = false;
              linkingFromId.value = null;
              editingEmoji.value = false;
            }}
            onMergeInto={(targetId) =>
              mergeTopicInto(selectedNode.id, targetId)}
            onRemove={() => removeTopicWithUndo(selectedNode.id)}
            onToggleLinkPicker={() => {
              const next = !pickingLinkTarget.value;
              pickingLinkTarget.value = next;
              linkingFromId.value = next ? selectedNode.id : null;
              pickingMerge.value = false;
              editingEmoji.value = false;
            }}
            onQuickLinkedLabelInput={(val) => (quickLinkedLabel.value = val)}
            onConnectNewTopic={() => connectNewTopic(selectedNode.id)}
            onConnectExisting={(targetId) =>
              connectTopics(selectedNode.id, targetId)}
            onSelectEdge={(edgeId) => {
              selectedEdgeId.value = edgeId;
              selectedNodeId.value = null;
            }}
            onUnlinkEdge={(sourceId, targetId, peerLabel) => {
              deleteEdge(sourceId, targetId);
              if (canUndo()) {
                showUndoToast(`Unlinked "${peerLabel}"`, undoLastMutation);
              }
            }}
            onSelectPeer={(peerId) => (selectedNodeId.value = peerId)}
            onFilterSpeaker={(voice) => {
              if (isFullscreen.value) isFullscreen.value = false;
              filterTranscriptBySpeaker(voice);
            }}
            onJumpToTranscript={(turnIndex) => {
              if (isFullscreen.value) isFullscreen.value = false;
              jumpToTranscript(turnIndex, selectedNode.label);
            }}
            onCreateAction={(voice) =>
              createActionForTopic(selectedNode.label, voice)}
            onAskAbout={() => {
              if (isFullscreen.value) isFullscreen.value = false;
              askAboutTopic(selectedNode.label);
            }}
          />
        )}
        {selectedEdge && (
          <TopicEdgeInspector
            edge={selectedEdge}
            edgeSource={edgeSource}
            edgeTarget={edgeTarget}
            readOnly={readOnly}
            onClose={() => (selectedEdgeId.value = null)}
            onSetKind={(kind) => {
              if (!edgeSource || !edgeTarget) return;
              updateEdge(edgeSource.id, edgeTarget.id, { kind });
            }}
            onFlipDirection={() => {
              if (!edgeSource || !edgeTarget) return;
              updateEdge(edgeSource.id, edgeTarget.id, { reverse: true });
            }}
            onUnlink={() => {
              if (!edgeSource || !edgeTarget) return;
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
            onSelectEndpoint={(topicId) => {
              selectedNodeId.value = topicId;
              selectedEdgeId.value = null;
            }}
          />
        )}
      </>
    );
  }

  function renderStageChrome() {
    return (
      <>
        <TopicDetectiveBar
          snaps={detectiveSnapshots.value}
          activeSnapId={activeSnapId.value}
          isLocked={mapAnnotateLocked.value}
          hasMarks={overlayMarkCount.value > 0}
          annotationsVisible={mapAnnotationsVisible.value}
          readOnly={readOnly}
          renamingSnapId={renamingSnapId.value}
          renamingSnapValue={renamingSnapValue.value}
          onSelectSnap={selectDetectiveSnapshot}
          onStartRenameSnap={(snapId, name) => {
            renamingSnapId.value = snapId;
            renamingSnapValue.value = name;
          }}
          onRenameSnapInput={(val) => (renamingSnapValue.value = val)}
          onCommitRenameSnap={commitRenameSnapshot}
          onCancelRenameSnap={() => (renamingSnapId.value = null)}
          onDeleteSnap={deleteDetectiveSnapshot}
          onSaveSnap={saveDetectiveSnapshot}
          onToggleVisibility={() => {
            mapAnnotationsVisible.value = !mapAnnotationsVisible.value;
            soundTick();
          }}
          onUnlock={() => {
            mapAnnotateLocked.value = false;
            soundToggle(false);
          }}
        />
        {!mapAnnotateLocked.value && (
          <TopicLinkingBanner
            sourceNode={linkingSourceNode}
            onCancel={() => (linkingFromId.value = null)}
          />
        )}
        {!mapAnnotateLocked.value && (
          <TopicSearchBox
            visible={topics.value.length >= 5 || isFullscreen.value}
            open={searchOpen.value}
            query={searchQuery.value}
            matches={searchMatches}
            onOpen={() => (searchOpen.value = true)}
            onClose={() => {
              searchOpen.value = false;
              searchQuery.value = "";
            }}
            onQueryInput={(val) => (searchQuery.value = val)}
            onSelectTopic={(topicId) => {
              selectedNodeId.value = topicId;
              selectedEdgeId.value = null;
              searchOpen.value = false;
              searchQuery.value = "";
              emojimapHandleRef.current?.focusNodeInView(topicId);
            }}
          />
        )}
        {!mapAnnotateLocked.value && (
          <TopicMapControls
            readOnly={readOnly}
            isFocused={Boolean(focusedNodeId.value)}
            layoutMode={layoutMode.value}
            showEdgeLabels={showEdgeLabels.value}
            onAddTopic={() => (showAddNode.value = true)}
            onExitFocus={() => (focusedNodeId.value = null)}
            onCycleLayout={cycleLayout}
            onToggleEdgeLabels={() => (showEdgeLabels.value = !showEdgeLabels
              .value)}
            onZoomOut={zoomOut}
            onFitToView={fitToView}
            onZoomIn={zoomIn}
            onResetLayout={resetVisualization}
          />
        )}
      </>
    );
  }

  function renderDetectiveOverlay(inFullscreen: boolean) {
    if (!shouldRenderOverlay) return null;
    // Only mount one live overlay instance at a time (fullscreen vs inline)
    if (isFullscreen.value !== inFullscreen) return null;
    const OverlayComp = OverlayWhiteboard.value;
    if (!OverlayComp) return null;
    const activeViewport = emojimapHandleRef.current?.getZoomTransform() ??
      viewportTransformRef.current;
    return (
      <div
        class={`detective-overlay${
          mapAnnotateLocked.value ? " is-interactive" : " is-passive"
        }`}
      >
        <OverlayComp
          key={`${conversationData.value?.conversation.id ?? "local"}-${
            activeSnapId.value ?? "live"
          }-${inFullscreen ? "fs" : "in"}`}
          roomId="detective-overlay"
          initialScene={activeOverlayScene.value}
          readOnly={readOnly}
          overlayMode
          interactive={mapAnnotateLocked.value && !readOnly}
          initialViewport={activeViewport}
          topics={conversationData.value?.nodes}
          onSceneChange={handleOverlaySceneChange}
          onCountChange={(n) => (overlayMarkCount.value = n)}
          padRef={overlayPadRef}
        />
      </div>
    );
  }

  return (
    <div class="topic-map-root relative flex h-full w-full flex-col">
      <div
        class={`topic-map-stage relative flex-1 min-h-0 w-full${
          mapAnnotateLocked.value ? " is-detective-locked" : ""
        }`}
      >
        <div
          ref={svgContainerRef}
          class={`topic-map-canvas topic-map-canvas--bleed w-full overflow-hidden${
            mapAnnotateLocked.value ? " is-map-locked" : ""
          }`}
          style="height: 100%; min-height: 440px;"
        />
        {renderDetectiveOverlay(false)}
        {renderStageChrome()}
        {!mapAnnotateLocked.value && (
          <div class="topic-map-inspector-desktop">{renderInspectors()}</div>
        )}
      </div>

      {/* Mobile non-blocking drawer below the canvas so tapping a node never blacks out the map */}
      {!mapAnnotateLocked.value && (selectedNode || selectedEdge) && (
        <div class="topic-map-inspector-mobile">{renderInspectors()}</div>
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
                    class={`topic-annotate-toggle${
                      mapAnnotateLocked.value ? " is-locked" : ""
                    }`}
                    aria-pressed={mapAnnotateLocked.value}
                    onClick={() => {
                      const next = !mapAnnotateLocked.value;
                      mapAnnotateLocked.value = next;
                      soundToggle(next);
                    }}
                  >
                    <span>
                      {mapAnnotateLocked.value ? "Unlock map" : "Annotate"}
                    </span>
                  </button>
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
              <div
                class={`topic-map-fullscreen__stage${
                  mapAnnotateLocked.value ? " is-detective-locked" : ""
                }`}
              >
                <div
                  ref={fullscreenContainerRef}
                  class={`topic-map-canvas topic-map-fullscreen__canvas${
                    mapAnnotateLocked.value ? " is-map-locked" : ""
                  }`}
                />
                {renderDetectiveOverlay(true)}
                {renderStageChrome()}
                {!mapAnnotateLocked.value && renderInspectors()}
              </div>
            </div>
          </div>
        </BodyPortal>
      )}

      {/* Rendered AFTER fullscreen portal with elevated zIndex so + Topic ALWAYS opens on top of Fullscreen */}
      <AddTopicModal
        open={showAddNode.value}
        emoji={newNodeEmoji.value}
        label={newNodeLabel.value}
        onEmojiInput={(val) => (newNodeEmoji.value = val)}
        onLabelInput={(val) => (newNodeLabel.value = val)}
        onClose={() => (showAddNode.value = false)}
        onSubmit={addManualNode}
      />
    </div>
  );
}
