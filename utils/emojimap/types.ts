/**
 * Emojimap — shared types + default config.
 *
 * The data shapes and configuration for the force-directed topic graph. Kept
 * framework-neutral (no Preact/Fresh) so the physics/render modules can import
 * them without dragging in UI deps.
 */

import type { EdgeKind } from "../../core/types/edge.ts";

export type LayoutMode = "organic" | "spread" | "radial";

export interface NodeData {
  id: string;
  label: string;
  emoji?: string;
  color?: string;
  meta?: { emoji?: string };
  metadata?: { emoji?: string };
  /** Computed connection count for subtle hub scaling & radial layout. */
  degree?: number;
  x?: number;
  y?: number;
  fx?: number | null;
  fy?: number | null;
  vx?: number;
  vy?: number;
  /** Transient: where the node was grabbed, to tell a real drag from a click. */
  _dragStart?: { x: number; y: number };
  /** Transient: this gesture actually moved, so the sim was reheated. */
  _dragMoved?: boolean;
  /** Transient (on the dragged node): the merge target currently frozen in
   * place so it can't be towed away mid-gesture. Held as the OBJECT, not an
   * id: update() hands the sim fresh node clones, so an id lookup after a
   * mid-drag re-render finds the new clone while the stale fx/fy sit on the
   * old object the sim is still stepping — pinning it forever. */
  _mergeTarget?: NodeData;
}

export interface EdgeData {
  id?: string;
  source: string | NodeData;
  target: string | NodeData;
  sourceTopicId?: string;
  targetTopicId?: string;
  source_topic_id?: string;
  target_topic_id?: string;
  color?: string;
  kind?: EdgeKind;
}

export interface Config {
  width: number;
  height: number;
  backgroundColor: string;
  linkColor: string;
  linkStrokeWidth: number;
  linkOpacity: number;
  nodeColor: string;
  emojiFontSize: string;
  labelFontSize: string;
  labelColor: string;
  linkDistance: number;
  chargeStrength: number;
  collisionRadius: number;
  layoutMode?: LayoutMode;
  showEdgeLabels?: boolean;
  isFullscreen?: boolean;
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  linkingSourceId?: string | null;
  /**
   * Transient, internal: the current sim run was started by a hand-drag, so
   * the settle handler must NOT re-fit the camera (the user placed a node —
   * yanking the viewport right after reads as the whole map reloading).
   * Cleared on every settle and by update()/reset, which do want their fit.
   */
  dragSettling?: boolean;
  onMouseOverNode?: (event: any, d: NodeData) => void;
  onClickNode?: (event: any, d: NodeData) => void;
  onDoubleClickNode?: (event: any, d: NodeData) => void;
  onRightClickNode?: (event: any, d: NodeData) => void;
  onMouseOverEdge?: (event: any, d: EdgeData) => void;
  onClickEdge?: (event: any, d: EdgeData) => void;
  onDoubleClickEdge?: (event: any, d: EdgeData) => void;
  onRightClickEdge?: (event: any, d: EdgeData) => void;
  onBackgroundClick?: (event: any) => void;
  onRightClickBackground?: (event: any) => void;
  /** Called after a drag ends with the full id->position map for all nodes. */
  onPositionsChange?: (
    positions: Record<string, { x: number; y: number }>,
  ) => void;
  /**
   * Called when a dragged node is released within MERGE_THRESHOLD (drag.ts,
   * 60 SVG units) of another node. The caller should merge sourceId into
   * targetId.
   */
  onMergeNodes?: (sourceId: string, targetId: string) => void;
}

export const defaultConfig: Config = {
  width: 600,
  height: 400,
  // Warm near-white / warm near-black, never absolute (house law, cross-app).
  backgroundColor: "#fffef7",
  linkColor: "#1e1714",
  linkStrokeWidth: 2.5,
  linkOpacity: 0.85,
  nodeColor: "steelblue",
  emojiFontSize: "26px",
  labelFontSize: "13.5px",
  labelColor: "#1e1714",
  linkDistance: 118,
  chargeStrength: -960,
  collisionRadius: 76,
  layoutMode: "organic",
  showEdgeLabels: false,
  isFullscreen: false,
  selectedNodeId: null,
  selectedEdgeId: null,
  linkingSourceId: null,
  onMouseOverNode: undefined,
  onClickNode: undefined,
  onDoubleClickNode: undefined,
  onRightClickNode: undefined,
  onMouseOverEdge: undefined,
  onClickEdge: undefined,
  onDoubleClickEdge: undefined,
  onRightClickEdge: undefined,
  onBackgroundClick: undefined,
  onRightClickBackground: (event) => {
    event.preventDefault();
    document.dispatchEvent(
      new CustomEvent("show-background-context-menu", {
        detail: { clientX: event.clientX, clientY: event.clientY },
      }),
    );
  },
  onPositionsChange: undefined,
  onMergeNodes: undefined,
};
