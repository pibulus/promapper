/**
 * Emojimap — SVG setup, rendering, and layout.
 *
 * Everything that touches the DOM: SVG/zoom/group creation, arrowhead defs,
 * hub-weighted nodes with subtle family-tint rings, 18px-hit-target curved
 * directional edges with hover/toggle verb pills, selection repaint, and
 * aspect-friendly fit-to-view.
 */

import * as d3 from "d3";
import type { Config, EdgeData, NodeData } from "./types.ts";
import { dragended, dragged, dragstarted } from "./drag.ts";
import {
  edgeKindMeta,
  edgeMidpoint,
  edgePath,
  edgeTouchesNode,
  edgeTrimmedPath,
  nodeTouchesEdge,
} from "./edges.ts";

let svgInstanceSeq = 0;

/** Simple debounce. */
export function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number,
): (...args: Parameters<T>) => void {
  let timeout: number | undefined;
  return function executedFunction(...args: Parameters<T>) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait) as unknown as number;
  };
}

/** Hub-weighted circle radius so high-degree anchors stand out subtly. */
export function nodeDiscRadius(d: NodeData): number {
  const deg = d.degree ?? 0;
  if (deg >= 4) return 25;
  if (deg >= 3) return 23;
  if (deg >= 2) return 21;
  return 19;
}

function nodeEmojiFontSize(d: NodeData, fallback: string): string {
  const deg = d.degree ?? 0;
  if (deg >= 4) return "29px";
  if (deg >= 3) return "27px";
  if (deg >= 2) return "25px";
  return fallback || "24px";
}

function nodeBadgeY(d: NodeData): number {
  return nodeDiscRadius(d) + 13;
}

function resolveEmoji(d: NodeData): string {
  const emoji = d.emoji || d.meta?.emoji || d.metadata?.emoji;
  return emoji && emoji.trim().length > 0 ? emoji : "✨";
}

/** Accept valid non-grey hex colors for the subtle stationery family ring. */
function cleanFamilyColor(hex?: string): string | null {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex.trim())) return null;
  const clean = hex.trim();
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // Skip flat greys / near-blacks / near-whites
  if (max - min < 26) return null;
  return clean;
}

/** Create the root SVG with arrowhead defs + background-click / context-menu wiring. */
export function createSvg(node: HTMLElement, config: Config) {
  const prefix = `em${++svgInstanceSeq}`;
  const svg = d3
    .select(node)
    .append("svg")
    .attr("data-marker-prefix", prefix)
    .attr("width", config.width)
    .attr("height", config.height)
    .attr("viewBox", `0 0 ${config.width} ${config.height}`)
    .attr("preserveAspectRatio", "xMidYMid meet")
    .classed("show-edge-labels", Boolean(config.showEdgeLabels))
    .style("background-color", config.backgroundColor)
    // Inline card uses pan-y so vertical thumb swipes scroll the dashboard.
    // Fullscreen modal has no page to scroll — allow unrestricted 2D panning!
    .style("touch-action", config.isFullscreen ? "none" : "pan-y")
    .on("click", (event) => {
      if (event.target === svg.node() && config.onBackgroundClick) {
        config.onBackgroundClick(event);
      }
    })
    .on("contextmenu", (event) => {
      event.preventDefault();
      if (config.onRightClickBackground) {
        config.onRightClickBackground(event);
      }
    });

  // Crisp triangle arrowhead markers — markerUnits="userSpaceOnUse" keeps
  // arrow tips uniform whether an edge is 2.5px or 4.5px wide.
  const defs = svg.append("defs");
  const markerSpecs = [
    { id: `${prefix}-arrow`, cls: "map-arrow-head" },
    { id: `${prefix}-arrow-active`, cls: "map-arrow-head is-active" },
    { id: `${prefix}-arrow-tension`, cls: "map-arrow-head is-tension" },
  ];
  for (const spec of markerSpecs) {
    defs
      .append("marker")
      .attr("id", spec.id)
      .attr("viewBox", "0 0 10 10")
      .attr("refX", 8.5)
      .attr("refY", 5)
      .attr("markerWidth", 8)
      .attr("markerHeight", 8)
      .attr("markerUnits", "userSpaceOnUse")
      .attr("orient", "auto")
      .append("path")
      .attr("d", "M 1.5 1.5 L 8.5 5 L 1.5 8.5 z")
      .attr("class", spec.cls);
  }

  return svg;
}

/**
 * Attach zoom behavior to the SVG. Tighter scale range + gentler wheel than
 * d3's defaults so desktop zoom feels controlled, not jumpy.
 */
export function createZoomBehavior(
  svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
) {
  const zoom = d3
    .zoom<SVGSVGElement, unknown>()
    .scaleExtent([0.4, 3.5])
    .wheelDelta((event) => {
      const base = -event.deltaY *
        (event.deltaMode === 1 ? 0.04 : event.deltaMode ? 1 : 0.0011);
      return event.ctrlKey ? base * 2.2 : base;
    })
    .on("zoom", (event) => {
      g.attr("transform", event.transform.toString());
    });
  svg.call(zoom);
  // Disarm d3's built-in double-click zoom: node dbl-click is focus mode.
  svg.on("dblclick.zoom", null);
  return zoom;
}

/** Create separate <g> groups for links and nodes (links behind nodes). */
export function createGroups(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
) {
  const linkGroup = g.append("g").attr("class", "links");
  const nodeGroup = g.append("g").attr("class", "nodes");
  return { linkGroup, nodeGroup };
}

/**
 * Creates and configures a node group with drag behavior, hub-scaled disc,
 * subtle topic-family tint ring, emoji, and raised paper label pill.
 */
export function createNodeGroup(
  selection: d3.Selection<SVGGElement, NodeData, SVGGElement, unknown>,
  config: Config,
  simulation: d3.Simulation<NodeData, undefined>,
  nodes: NodeData[],
  nodeGroup: d3.Selection<SVGGElement, unknown, null, undefined>,
) {
  selection
    .attr("class", "node-group")
    .style("cursor", "grab")
    .style("touch-action", "none")
    .call(
      d3
        .drag<SVGGElement, NodeData>()
        .on("start", (event, d) => dragstarted(event, d, simulation, config))
        .on(
          "drag",
          (event, d) => dragged(event, d, nodes, nodeGroup, simulation, config),
        )
        .on(
          "end",
          (event, d) =>
            dragended(event, d, simulation, nodes, config, nodeGroup),
        ),
    )
    .on("mouseover", (event, d) => {
      if (config.onMouseOverNode) config.onMouseOverNode(event, d);
    })
    .on("click", (event, d) => {
      event.stopPropagation();
      if (config.onClickNode) config.onClickNode(event, d);
    })
    .on("dblclick", (event, d) => {
      if (config.onDoubleClickNode) config.onDoubleClickNode(event, d);
    })
    .on("contextmenu", (event, d) => {
      event.preventDefault();
      if (config.onRightClickNode) config.onRightClickNode(event, d);
    });

  // Inner wrapper holds visuals & CSS scale transitions (bloom/hover) so they
  // never fight D3's per-frame translate on the outer <g>.
  const inner = selection.append("g").attr("class", "node-inner");

  // Theme-accent selection/hover aura (invisible at rest — zero smudge!).
  inner
    .append("circle")
    .attr("class", "node-pad")
    .attr("r", (d) => nodeDiscRadius(d) + 5);

  // Hard offset stationery shadow under the emoji stamp.
  inner
    .append("circle")
    .attr("class", "node-disc-shadow")
    .attr("r", (d) => nodeDiscRadius(d))
    .attr("cx", BADGE_SHADOW)
    .attr("cy", BADGE_SHADOW);

  // Crisp warm-paper disc.
  inner
    .append("circle")
    .attr("class", "node-disc")
    .attr("r", (d) => nodeDiscRadius(d));

  // Subtle topic-family tint ring tucked inside the dark ink border.
  inner
    .append("circle")
    .attr("class", "node-family-ring")
    .attr("fill", "none")
    .attr("r", (d) => Math.max(12, nodeDiscRadius(d) - 3))
    .attr("stroke", (d) => cleanFamilyColor(d.color) ?? "none")
    .attr("stroke-width", 2.5)
    .attr("stroke-opacity", (d) => (cleanFamilyColor(d.color) ? 0.45 : 0));

  // Emoji glyph — hero focal point.
  inner
    .append("text")
    .attr("class", "emoji")
    .text((d) => resolveEmoji(d))
    .attr("text-anchor", "middle")
    .attr("dominant-baseline", "central")
    .attr("dy", "0.04em")
    .attr("font-size", (d) => nodeEmojiFontSize(d, config.emojiFontSize));

  // Raised paper label pill underneath the disc.
  const badge = inner
    .append("g")
    .attr("class", "node-label-group")
    .attr("transform", (d) => `translate(0, ${nodeBadgeY(d)})`);
  badge.append("rect").attr("class", "node-label-shadow").attr("rx", 7);
  badge.append("rect").attr("class", "node-label-pill").attr("rx", 7);
  badge
    .append("text")
    .attr("class", "label")
    .text((d) => d.label || "")
    .attr("text-anchor", "middle")
    .attr("dominant-baseline", "central")
    .attr("font-size", config.labelFontSize);
  badge.each(function () {
    fitLabelBadge(this);
  });

  return selection;
}

const BADGE_PAD_X = 9;
const BADGE_PAD_Y = 3.5;
const BADGE_SHADOW = 2;
const CHAR_ESTIMATE_PX = 7.2;

/** Horizontal half-extent of a node covering both disc and label pill. */
export function nodeHalfWidth(d: NodeData): number {
  const label = d.label || "";
  const textWidth = Math.max(32, label.length * CHAR_ESTIMATE_PX);
  return Math.max(
    nodeDiscRadius(d) + 8,
    (textWidth / 2) + BADGE_PAD_X + BADGE_SHADOW + 5,
  );
}

/** Dynamic collision radius sized to keep neighboring label pills clear. */
export function getNodeCollisionRadius(
  d: NodeData,
  baseRadius: number = 42,
): number {
  const label = d.label || "";
  const textWidth = Math.max(32, label.length * CHAR_ESTIMATE_PX);
  const pillRadius = (textWidth / 2) + BADGE_PAD_X + 18;
  return Math.max(baseRadius, pillRadius, nodeDiscRadius(d) + 34);
}

/** Wrap badge rects around the label text's actual bounding box. */
function fitLabelBadge(badge: SVGGElement) {
  const text = badge.querySelector<SVGTextElement>("text.label");
  if (!text) return;
  let box: { x: number; y: number; width: number; height: number } | null =
    null;
  try {
    box = text.getBBox();
  } catch { /* unrendered */ }
  if (!box || box.width === 0) {
    const width = (text.textContent || "").length * CHAR_ESTIMATE_PX;
    box = { x: -width / 2, y: -8, width, height: 16 };
  }
  const w = String(box.width + BADGE_PAD_X * 2);
  const h = String(box.height + BADGE_PAD_Y * 2);
  for (const rect of badge.querySelectorAll<SVGRectElement>("rect")) {
    const off = rect.classList.contains("node-label-shadow") ? BADGE_SHADOW : 0;
    rect.setAttribute("x", String(box.x - BADGE_PAD_X + off));
    rect.setAttribute("y", String(box.y - BADGE_PAD_Y + off));
    rect.setAttribute("width", w);
    rect.setAttribute("height", h);
  }
}

/** Wrap an edge verb micro-pill tightly around its label. */
function fitEdgePill(pill: SVGGElement) {
  const text = pill.querySelector<SVGTextElement>("text.edge-pill-text");
  const rect = pill.querySelector<SVGRectElement>("rect.edge-pill-bg");
  if (!text || !rect) return;
  const content = text.textContent?.trim() ?? "";
  if (!content) {
    rect.setAttribute("width", "0");
    rect.setAttribute("height", "0");
    return;
  }
  let box: { x: number; y: number; width: number; height: number } | null =
    null;
  try {
    box = text.getBBox();
  } catch { /* unrendered */ }
  if (!box || box.width === 0) {
    const width = content.length * 5.8;
    box = { x: -width / 2, y: -6, width, height: 12 };
  }
  const padX = 6;
  const padY = 2.5;
  rect.setAttribute("x", String(box.x - padX));
  rect.setAttribute("y", String(box.y - padY));
  rect.setAttribute("width", String(box.width + padX * 2));
  rect.setAttribute("height", String(box.height + padY * 2));
}

function getMarkerPrefix(
  selection: d3.Selection<any, any, any, any>,
): string {
  const el = selection.node() as Element | null;
  const svg = el?.closest("svg");
  return svg?.getAttribute("data-marker-prefix") ?? "em";
}

function markerForEdge(
  d: EdgeData,
  prefix: string,
  emphasized: boolean,
): string | null {
  const meta = edgeKindMeta(d.kind);
  if (!meta.directional) return null;
  if (emphasized) return `url(#${prefix}-arrow-active)`;
  if (meta.tone === "tension") return `url(#${prefix}-arrow-tension)`;
  return `url(#${prefix}-arrow)`;
}

/**
 * Updates D3 elements for nodes and edge groups using data joins.
 */
export function updateElements({
  nodeGroup,
  linkGroup,
  nodes,
  currentEdges,
  config,
  simulation,
}: {
  nodeGroup: d3.Selection<SVGGElement, unknown, null, undefined>;
  linkGroup: d3.Selection<SVGGElement, unknown, null, undefined>;
  nodes: NodeData[];
  currentEdges: EdgeData[];
  config: Config;
  simulation: d3.Simulation<NodeData, undefined>;
}) {
  const prefix = getMarkerPrefix(linkGroup);

  // Each edge is a <g class="edge-group"> with:
  //  1. 18px transparent .edge-hit path (forgiving mouse + touch target)
  //  2. visible .edge-line curved path (with directional rim-trimmed arrowhead + dashes)
  //  3. floating .edge-pill verb label centered on the curve midpoint
  const linkElements = linkGroup
    .selectAll<SVGGElement, EdgeData>(".edge-group")
    .data(currentEdges, (d: any) => d.id)
    .join(
      (enter) => {
        const eg = enter.append("g").attr("class", "edge-group");

        eg.append("path")
          .attr("class", "edge-hit")
          .attr("fill", "none")
          .attr("stroke", "transparent")
          .attr("stroke-width", 18)
          .style("cursor", "pointer")
          .style("pointer-events", "stroke");

        eg.append("path")
          .attr("class", "edge-line")
          .attr("fill", "none")
          .attr("stroke-linecap", "round")
          .style("pointer-events", "none");

        const pill = eg.append("g").attr("class", "edge-pill");
        pill.append("rect").attr("class", "edge-pill-bg").attr("rx", 6);
        pill
          .append("text")
          .attr("class", "edge-pill-text")
          .attr("text-anchor", "middle")
          .attr("dominant-baseline", "central");

        eg.on("mouseover", function (event, d) {
          const sel = d3.select(this).classed("is-hovered", true);
          sel.select<SVGPathElement>(".edge-line").attr(
            "marker-end",
            markerForEdge(d, prefix, true),
          );
          if (config.onMouseOverEdge) config.onMouseOverEdge(event, d);
        })
          .on("mouseout", function (_event, d) {
            const sel = d3.select(this).classed("is-hovered", false);
            const stillEmph = d.id === config.selectedEdgeId ||
              edgeTouchesNode(d, config.selectedNodeId);
            sel.select<SVGPathElement>(".edge-line").attr(
              "marker-end",
              markerForEdge(d, prefix, stillEmph),
            );
          })
          .on("click", (event, d) => {
            event.stopPropagation();
            if (config.onClickEdge) config.onClickEdge(event, d);
          })
          .on("pointerdown", (event, d) => {
            if (event.pointerType !== "touch") return;
            event.preventDefault();
            event.stopPropagation();
            if (config.onClickEdge) config.onClickEdge(event, d);
          })
          .on("dblclick", (event, d) => {
            if (config.onDoubleClickEdge) config.onDoubleClickEdge(event, d);
          })
          .on("contextmenu", (event, d) => {
            event.preventDefault();
            if (config.onRightClickEdge) config.onRightClickEdge(event, d);
          });

        return eg;
      },
      (update) => update,
      (exit) => exit.remove(),
    );

  // Refresh edge attributes (handles kind edits & direction flips cleanly!)
  linkElements.each(function (d) {
    const eg = d3.select(this);
    const meta = edgeKindMeta(d.kind);
    eg.classed("edge--tension", meta.tone === "tension")
      .classed("edge--support", meta.tone === "support")
      .classed("edge--has-label", Boolean(meta.shortLabel));

    eg.select<SVGPathElement>(".edge-line")
      .attr("stroke", d.color || config.linkColor)
      .attr("stroke-dasharray", meta.dashed ? "6 5" : null);

    eg.select<SVGTextElement>(".edge-pill-text").text(meta.shortLabel);
    const pillEl = (this as SVGGElement).querySelector<SVGGElement>(
      ".edge-pill",
    );
    if (pillEl) fitEdgePill(pillEl);
  });

  // Update nodes (outer .node-group only!)
  const nodeElements = nodeGroup
    .selectAll<SVGGElement, NodeData>(".node-group")
    .data(nodes, (d: any) => d.id)
    .join(
      (enter) => {
        const g = enter
          .append("g")
          .call((selection) =>
            createNodeGroup(selection, config, simulation, nodes, nodeGroup)
          )
          .classed("is-entering", true);
        g.each(function () {
          (this as SVGGElement).getBBox();
        });
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            g.classed("is-entering", false);
          });
        });
        return g;
      },
      // Live updates: refresh label, emoji, hub radius, and family tint ring!
      (update) => {
        update.each(function (d) {
          const g = d3.select(this);
          const r = nodeDiscRadius(d);
          g.classed("is-hub", (d.degree ?? 0) >= 3);
          g.select(".node-pad").attr("r", r + 5);
          g.select(".node-disc-shadow").attr("r", r);
          g.select(".node-disc").attr("r", r);
          const familyColor = cleanFamilyColor(d.color);
          g.select(".node-family-ring")
            .attr("r", Math.max(12, r - 3))
            .attr("stroke", familyColor ?? "none")
            .attr("stroke-opacity", familyColor ? 0.45 : 0);
          g.select(".emoji")
            .text(resolveEmoji(d))
            .attr("font-size", nodeEmojiFontSize(d, config.emojiFontSize));
          g.select(".node-label-group").attr(
            "transform",
            `translate(0, ${nodeBadgeY(d)})`,
          );
          g.select(".label").text(d.label || "");
          const badgeEl = (this as SVGGElement).querySelector<SVGGElement>(
            ".node-label-group",
          );
          if (badgeEl) fitLabelBadge(badgeEl);
        });
        return update;
      },
      (exit) => {
        exit.classed("is-leaving", true);
        return exit.transition().duration(240).remove();
      },
    );

  // Mark hubs on enter too
  nodeElements.classed("is-hub", (d) => (d.degree ?? 0) >= 3);

  applySelection(linkElements, nodeElements, currentEdges, config);

  return { linkElements, nodeElements };
}

/**
 * Re-apply selection, linking-source, and highlight classes without restarting physics.
 */
export function applySelection(
  linkElements: d3.Selection<SVGGElement, EdgeData, SVGGElement, unknown>,
  nodeElements: d3.Selection<SVGGElement, NodeData, SVGGElement, unknown>,
  currentEdges: EdgeData[],
  config: Config,
) {
  const prefix = getMarkerPrefix(linkElements);

  linkElements.each(function (d) {
    const isSel = d.id === config.selectedEdgeId;
    const isConn = edgeTouchesNode(d, config.selectedNodeId);
    const emphasized = isSel || isConn;
    const eg = d3.select(this);
    eg.classed("is-selected", isSel).classed("is-connected", isConn);
    eg.select<SVGPathElement>(".edge-line")
      .attr(
        "stroke-width",
        emphasized ? config.linkStrokeWidth + 1.5 : config.linkStrokeWidth,
      )
      .attr(
        "stroke-opacity",
        emphasized
          ? Math.min(1, config.linkOpacity + 0.25)
          : config.linkOpacity,
      )
      .attr("marker-end", markerForEdge(d, prefix, emphasized));
  });

  const selectedEdge = currentEdges.find((edge) =>
    edge.id === config.selectedEdgeId
  );

  nodeElements
    .classed("is-selected", (d) => d.id === config.selectedNodeId)
    .classed("is-connected", (d) => nodeTouchesEdge(d, selectedEdge))
    .classed("is-linking-source", (d) => d.id === config.linkingSourceId);
}

/**
 * Tick callback: redraw curved hit/visual paths, center edge pills, and move nodes.
 */
export function ticked({
  linkElements,
  nodeElements,
}: {
  linkElements: d3.Selection<SVGGElement, EdgeData, SVGGElement, unknown>;
  nodeElements: d3.Selection<SVGGElement, NodeData, SVGGElement, unknown>;
}) {
  linkElements.each(function (d) {
    const eg = d3.select(this);
    const meta = edgeKindMeta(d.kind);
    const fullPath = edgePath(d);
    eg.select<SVGPathElement>(".edge-hit").attr("d", fullPath);

    let linePath = fullPath;
    if (meta.directional && d.target && typeof d.target !== "string") {
      const targetR = nodeDiscRadius(d.target);
      linePath = edgeTrimmedPath(d, targetR + 5);
    }
    eg.select<SVGPathElement>(".edge-line").attr("d", linePath);

    const mid = edgeMidpoint(d);
    // Nudge verb pill slightly away from node label pills along curve normal
    let offX = 0;
    let offY = 0;
    if (
      d.source && d.target && typeof d.source !== "string" &&
      typeof d.target !== "string"
    ) {
      const dx = (d.target.x ?? 0) - (d.source.x ?? 0);
      const dy = (d.target.y ?? 0) - (d.source.y ?? 0);
      const len = Math.hypot(dx, dy) || 1;
      // Perpendicular upward-biased offset so pill clears label badges
      offX = (-dy / len) * 10;
      offY = (dx / len) * 10 - 4;
    }
    eg.select<SVGGElement>(".edge-pill").attr(
      "transform",
      `translate(${(mid.x + offX).toFixed(1)},${(mid.y + offY).toFixed(1)})`,
    );
  });

  nodeElements.attr("transform", (d) => {
    if (d && Number.isFinite(d.x) && Number.isFinite(d.y)) {
      return `translate(${d.x},${d.y})`;
    }
    return "translate(0,0)";
  });
}

/**
 * Adjust zoom/transform so the given nodes fit cleanly inside the container.
 */
export function fitAllIcons(
  svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
  zoom: d3.ZoomBehavior<SVGSVGElement, unknown>,
  node: HTMLElement,
  nodes: NodeData[],
  immediate = false,
) {
  if (!nodes || nodes.length === 0) return;

  // Reserve safe margins for floating Map|Threads pill (top) and +Topic/zoom
  // dock (bottom) so fitted nodes and label pills never hide behind chrome.
  const sidePad = 36;
  const topPad = 56;
  const bottomPad = 64;
  const fillFactor = 0.96;

  const NODE_EXTENT_UP = 32;
  const NODE_EXTENT_DOWN = 60;

  const minX = d3.min(nodes, (d) => (d.x ?? 0) - nodeHalfWidth(d)) ?? -30;
  const maxX = d3.max(nodes, (d) => (d.x ?? 0) + nodeHalfWidth(d)) ?? 30;
  const minY = (d3.min(nodes, (d) => d.y ?? 0) ?? 0) - NODE_EXTENT_UP;
  const maxY = (d3.max(nodes, (d) => d.y ?? 0) ?? 0) + NODE_EXTENT_DOWN;

  const boxWidth = Math.max(1, maxX - minX);
  const boxHeight = Math.max(1, maxY - minY);

  const containerWidth = node.offsetWidth;
  const containerHeight = node.offsetHeight;
  if (containerWidth < 1 || containerHeight < 1) return;

  const availW = Math.max(120, containerWidth - sidePad * 2);
  const availH = Math.max(120, containerHeight - topPad - bottomPad);

  const baseScale = Math.min(availW / boxWidth, availH / boxHeight);

  const MAX_FIT_SCALE = 1.48;
  const scale = Math.min(baseScale * fillFactor, MAX_FIT_SCALE);
  const centerX = containerWidth / 2;
  const centerY = topPad + availH / 2;
  const translateX = centerX - scale * ((minX + maxX) / 2);
  const translateY = centerY - scale * ((minY + maxY) / 2);

  svg
    .attr("width", containerWidth)
    .attr("height", containerHeight)
    .attr("viewBox", `0 0 ${containerWidth} ${containerHeight}`);

  const nextTransform = d3.zoomIdentity
    .translate(translateX, translateY)
    .scale(scale);

  if (immediate) {
    svg.interrupt();
    svg.call(zoom.transform, nextTransform);
  } else {
    svg
      .transition()
      .duration(480)
      .call(zoom.transform, nextTransform);
  }
}

/** Smoothly pan & center a single node in the viewport (used by search jump). */
export function centerNodeInView(
  svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
  zoom: d3.ZoomBehavior<SVGSVGElement, unknown>,
  node: HTMLElement,
  target: NodeData,
) {
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) return;
  const containerWidth = node.offsetWidth;
  const containerHeight = node.offsetHeight;
  if (containerWidth < 1 || containerHeight < 1) return;

  const current = d3.zoomTransform(svg.node()!);
  const scale = Math.max(current.k, 1.15);
  const tx = containerWidth / 2 - scale * (target.x as number);
  const ty = containerHeight / 2 - scale * (target.y as number);
  const next = d3.zoomIdentity.translate(tx, ty).scale(scale);

  svg.transition().duration(420).call(zoom.transform, next);
}
