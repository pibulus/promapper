/**
 * Emojimap — edge helpers.
 *
 * Pure functions for normalizing edge data, resolving node ids, semantic edge
 * styling, and drawing gently-bowed quadratic curves (including De Casteljau
 * rim-trimming so directional arrowheads land cleanly on target node borders).
 */

import type { EdgeData, NodeData } from "./types.ts";
import { type EdgeKind, normalizeEdgeKind } from "../../core/types/edge.ts";

export interface EdgeKindMeta {
  directional: boolean;
  dashed: boolean;
  shortLabel: string;
  tone: "neutral" | "causal" | "tension" | "support";
}

const EDGE_KIND_META: Record<EdgeKind, EdgeKindMeta> = {
  leads_to: {
    directional: true,
    dashed: false,
    shortLabel: "leads to",
    tone: "causal",
  },
  depends_on: {
    directional: true,
    dashed: false,
    shortLabel: "depends on",
    tone: "causal",
  },
  way_to: {
    directional: true,
    dashed: false,
    shortLabel: "way to",
    tone: "support",
  },
  supports: {
    directional: true,
    dashed: false,
    shortLabel: "supports",
    tone: "support",
  },
  risks: {
    directional: true,
    dashed: true,
    shortLabel: "risks",
    tone: "tension",
  },
  contrasts: {
    directional: false,
    dashed: true,
    shortLabel: "contrasts",
    tone: "tension",
  },
};

const NEUTRAL_META: EdgeKindMeta = {
  directional: false,
  dashed: false,
  shortLabel: "",
  tone: "neutral",
};

export function edgeKindMeta(kind: unknown): EdgeKindMeta {
  const known = normalizeEdgeKind(kind);
  return known ? EDGE_KIND_META[known] : NEUTRAL_META;
}

/**
 * Normalize raw edge data into the {source, target, id} shape D3's force sim
 * expects, dropping self-loops (which make the link force jitter forever) and
 * duplicate connections (which stack doubled link forces).
 */
export function mapEdges(edges: EdgeData[] = []): EdgeData[] {
  if (!edges || !Array.isArray(edges)) {
    console.warn("Invalid edges data passed to mapEdges:", edges);
    return [];
  }

  const seenPairs = new Set<string>();

  return edges.map((edge, i) => {
    if (!edge) {
      console.warn("Null or undefined edge in mapEdges at index", i);
      return null;
    }

    const sourceId = edge.sourceTopicId || edge.source_topic_id ||
      (typeof edge.source === "string" ? edge.source : "");
    const targetId = edge.targetTopicId || edge.target_topic_id ||
      (typeof edge.target === "string" ? edge.target : "");

    if (!sourceId || !targetId) {
      console.warn("Edge missing source or target ID:", edge);
      return null;
    }

    // Drop self-loops: a link from a node to itself makes the link force fight
    // forever (distance can never be satisfied), so the sim never settles.
    if (sourceId === targetId) {
      return null;
    }

    // Drop duplicate connections (same pair, either direction).
    const pairKey = sourceId < targetId
      ? `${sourceId}|${targetId}`
      : `${targetId}|${sourceId}`;
    if (seenPairs.has(pairKey)) {
      return null;
    }
    seenPairs.add(pairKey);

    return {
      ...edge,
      source: sourceId,
      target: targetId,
      id: edge.id || `${sourceId}-${targetId}-${i}`,
      kind: normalizeEdgeKind(edge.kind),
    };
  }).filter(Boolean) as EdgeData[];
}

export function getNodeId(node: string | NodeData | undefined): string {
  if (!node) return "";
  return typeof node === "string" ? node : node.id;
}

export function edgeTouchesNode(
  edge: EdgeData,
  nodeId: string | null | undefined,
) {
  if (!nodeId) return false;
  return getNodeId(edge.source) === nodeId || getNodeId(edge.target) === nodeId;
}

export function nodeTouchesEdge(node: NodeData, edge: EdgeData | undefined) {
  if (!edge) return false;
  return getNodeId(edge.source) === node.id ||
    getNodeId(edge.target) === node.id;
}

export interface EdgeCurveGeometry {
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  len: number;
}

/** Compute the source, target, and gently-bowed quadratic control point. */
export function edgeGeometry(d: any): EdgeCurveGeometry {
  const sx = d.source && Number.isFinite(d.source.x) ? d.source.x : 0;
  const sy = d.source && Number.isFinite(d.source.y) ? d.source.y : 0;
  const tx = d.target && Number.isFinite(d.target.x) ? d.target.x : 0;
  const ty = d.target && Number.isFinite(d.target.y) ? d.target.y : 0;

  const mx = (sx + tx) / 2;
  const my = (sy + ty) / 2;
  const dx = tx - sx;
  const dy = ty - sy;
  const len = Math.hypot(dx, dy) || 1;
  const bow = Math.min(len * 0.14, 40);
  const px = -dy / len;
  const py = dx / len;
  const cx = mx + px * bow;
  const cy = my + py * bow;

  return { sx, sy, cx, cy, tx, ty, len };
}

/**
 * Build a gently-bowed quadratic-curve path between two node centers.
 */
export function edgePath(d: any): string {
  const { sx, sy, cx, cy, tx, ty } = edgeGeometry(d);
  return `M${sx},${sy} Q${cx},${cy} ${tx},${ty}`;
}

/**
 * Trim the quadratic curve slightly before the target node's disc rim using
 * De Casteljau subdivision so SVG arrowheads kiss the circle rim cleanly
 * instead of disappearing behind the node disc.
 */
export function edgeTrimmedPath(d: any, targetTrimPx: number): string {
  const { sx, sy, cx, cy, tx, ty, len } = edgeGeometry(d);
  if (targetTrimPx <= 0 || len <= targetTrimPx + 8) {
    return `M${sx},${sy} Q${cx},${cy} ${tx},${ty}`;
  }
  const t = Math.max(0.35, Math.min(0.98, 1 - targetTrimPx / len));
  const qx = sx + (cx - sx) * t;
  const qy = sy + (cy - sy) * t;
  const r2x = cx + (tx - cx) * t;
  const r2y = cy + (ty - cy) * t;
  const ex = qx + (r2x - qx) * t;
  const ey = qy + (r2y - qy) * t;
  return `M${sx},${sy} Q${qx.toFixed(2)},${qy.toFixed(2)} ${ex.toFixed(2)},${
    ey.toFixed(2)
  }`;
}

/** Exact midpoint on the quadratic Bezier curve (t = 0.5) for edge labels. */
export function edgeMidpoint(d: any): { x: number; y: number } {
  const { sx, sy, cx, cy, tx, ty } = edgeGeometry(d);
  return {
    x: 0.25 * sx + 0.5 * cx + 0.25 * tx,
    y: 0.25 * sy + 0.5 * cy + 0.25 * ty,
  };
}
