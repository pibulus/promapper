/**
 * Force-Directed Emojimap Visualization
 *
 * D3-based force simulation for topic graphs with emoji nodes.
 *
 * Supports three genuine spatial layouts:
 *   - "organic" : aspect-aware breathing force map (stretches gracefully on wide cards)
 *   - "spread"  : airy expanded spacing for dense constellations
 *   - "radial"  : hub-centered concentric rings ordered by graph distance
 *
 * Incremental data appends keep existing nodes pinned via livePositions so the
 * map grows gently without teleporting, while explicit layout mode changes
 * release pins and morph the constellation smoothly into the new geometry.
 */

import * as d3 from "d3";
import {
  type Config,
  defaultConfig,
  type EdgeData,
  type LayoutMode,
  type NodeData,
} from "./emojimap/types.ts";
import { getNodeId, mapEdges } from "./emojimap/edges.ts";
import {
  applySelection,
  centerNodeInView,
  createGroups,
  createSvg,
  createZoomBehavior,
  debounce,
  fitAllIcons,
  getNodeCollisionRadius,
  ticked,
  updateElements,
} from "./emojimap/render.ts";

// ===================================================================
// PUBLIC API
// ===================================================================

export interface ViewportTransform {
  x: number;
  y: number;
  k: number;
}

export interface EmojimapHandle {
  update: (
    params: {
      nodes?: NodeData[];
      edges?: EdgeData[];
      config?: Partial<Config>;
      /** Force-release pins & morph into the updated layout/physics. */
      reheatLayout?: boolean;
    },
  ) => void;
  /** Cheap selection + linking highlight repaint — never restarts physics. */
  setSelection: (
    selection: {
      selectedNodeId?: string | null;
      selectedEdgeId?: string | null;
      linkingSourceId?: string | null;
    },
  ) => void;
  /** Focus mode: isolate a node + direct neighbors and zoom to fit. */
  setFocus: (focusedNodeId: string | null) => void;
  /** Cheap toggle for always-visible edge verb micro-pills. */
  setShowEdgeLabels: (show: boolean) => void;
  /** Smoothly center a single topic in view (search jump). */
  focusNodeInView: (nodeId: string) => void;
  /** Tactile zoom steppers for desktop / tablet / fullscreen docks. */
  zoomIn: () => void;
  zoomOut: () => void;
  resetVisualization: () => void;
  updateLayout: () => void;
  getPositions: () => Record<string, { x: number; y: number }>;
  /** Current D3 camera transform (`translate(x, y) scale(k)`) for synced overlays. */
  getZoomTransform: () => ViewportTransform;
  destroy: () => void;
}

/** Compute per-node connection counts for hub scaling & radial ring ordering. */
function stampDegrees(nodes: NodeData[], edges: EdgeData[]): void {
  const counts = new Map<string, number>();
  for (const e of edges) {
    const s = getNodeId(e.source);
    const t = getNodeId(e.target);
    if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
    if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  for (const n of nodes) {
    n.degree = counts.get(n.id) ?? 0;
  }
}

/** BFS ring depth from the highest-degree hub(s) for Radial layout. */
function computeRadialRings(
  nodes: NodeData[],
  edges: EdgeData[],
): Map<string, number> {
  const ring = new Map<string, number>();
  if (nodes.length === 0) return ring;

  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    const s = getNodeId(e.source);
    const t = getNodeId(e.target);
    if (adj.has(s) && adj.has(t)) {
      adj.get(s)!.push(t);
      adj.get(t)!.push(s);
    }
  }

  // Pick the highest-degree topic as center anchor (tie-break: earliest node).
  const sorted = [...nodes].sort((a, b) => (b.degree ?? 0) - (a.degree ?? 0));
  const hub = sorted[0];
  ring.set(hub.id, 0);
  const queue: string[] = [hub.id];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const depth = ring.get(cur) ?? 0;
    for (const next of adj.get(cur) ?? []) {
      if (!ring.has(next)) {
        ring.set(next, Math.min(2, depth + 1));
        queue.push(next);
      }
    }
  }

  // Disconnected islands settle cleanly on the outer ring
  for (const n of nodes) {
    if (!ring.has(n.id)) ring.set(n.id, 2);
  }
  return ring;
}

/** Configure D3 forces for Organic, Spread, or Radial layouts. */
function applyLayoutForces(
  simulation: d3.Simulation<NodeData, undefined>,
  nodes: NodeData[],
  currentEdges: EdgeData[],
  config: Config,
) {
  const mode: LayoutMode = config.layoutMode ?? "organic";
  const cx = config.width / 2;
  const cy = config.height / 2;
  const aspect = config.width / Math.max(1, config.height);

  if (mode === "radial") {
    const rings = computeRadialRings(nodes, currentEdges);
    const ringStep = Math.max(118, Math.min(155, Math.min(cx, cy) * 0.54));

    simulation
      .force(
        "link",
        d3
          .forceLink<NodeData, EdgeData>(currentEdges)
          .id((d) => d.id)
          .distance(132)
          .strength(0.45),
      )
      .force("charge", d3.forceManyBody().strength(-720))
      .force(
        "radial",
        d3
          .forceRadial<NodeData>(
            (d) => (rings.get(d.id) ?? 2) * ringStep,
            cx,
            cy,
          )
          .strength(0.78),
      )
      .force("x", null)
      .force("y", null)
      .force(
        "collide",
        d3
          .forceCollide<NodeData>((d) => getNodeCollisionRadius(d, 78))
          .iterations(4),
      );
    return;
  }

  // Organic or Spread: aspect-aware breathing gravity!
  // On wide desktop cards (aspect > 1.3), relax X gravity and gently tighten Y
  // so constellations spread gracefully left-to-right instead of huddling in a
  // tiny central square surrounded by empty white margin.
  const isSpread = mode === "spread";
  const linkDist = isSpread
    ? Math.max(180, config.linkDistance)
    : config.linkDistance;
  const charge = isSpread
    ? Math.min(-1750, config.chargeStrength)
    : config.chargeStrength;
  const collideBase = isSpread
    ? Math.max(96, config.collisionRadius)
    : config.collisionRadius;

  const wide = aspect > 1.3;
  const xStrength = isSpread ? (wide ? 0.024 : 0.04) : (wide ? 0.032 : 0.055);
  const yStrength = isSpread ? (wide ? 0.07 : 0.045) : (wide ? 0.095 : 0.055);

  simulation
    .force(
      "link",
      d3
        .forceLink<NodeData, EdgeData>(currentEdges)
        .id((d) => d.id)
        .distance(linkDist)
        .strength(isSpread ? 0.5 : 0.6),
    )
    .force("charge", d3.forceManyBody().strength(charge))
    .force("radial", null)
    .force("x", d3.forceX(cx).strength(xStrength))
    .force("y", d3.forceY(cy).strength(yStrength))
    .force(
      "collide",
      d3
        .forceCollide<NodeData>((d) => getNodeCollisionRadius(d, collideBase))
        .iterations(4),
    );
}

/**
 * Initializes a force-directed emojimap visualization.
 */
export function forceDirectedEmojimap(
  node: HTMLElement,
  params: {
    nodes?: NodeData[];
    edges?: EdgeData[];
    config?: Partial<Config>;
    seedPositions?: Record<string, { x: number; y: number }>;
    onZoomTransform?: (t: ViewportTransform) => void;
  },
): EmojimapHandle {
  if (!node) {
    console.error("No DOM node provided to forceDirectedEmojimap");
    return {
      update: () => {},
      setSelection: () => {},
      setFocus: () => {},
      setShowEdgeLabels: () => {},
      focusNodeInView: () => {},
      zoomIn: () => {},
      zoomOut: () => {},
      resetVisualization: () => {},
      updateLayout: () => {},
      getPositions: () => ({}),
      getZoomTransform: () => ({ x: 0, y: 0, k: 1 }),
      destroy: () => {},
    };
  }

  let { nodes = [], edges = [], config = {} } = params || {};
  if (!Array.isArray(nodes)) nodes = [];
  if (!Array.isArray(edges)) edges = [];

  const mergedConfig: Config = { ...defaultConfig, ...config };
  let activeLayoutMode: LayoutMode = mergedConfig.layoutMode ?? "organic";

  let currentEdges = mapEdges(edges);
  const svg = createSvg(node, mergedConfig);
  const g = svg.append("g").attr("class", "zoom-layer");
  const zoom = createZoomBehavior(svg, g, params?.onZoomTransform);
  const { linkGroup, nodeGroup } = createGroups(g);

  const nodeMap = new Map<string, NodeData>();
  const livePositions = new Map<string, { x: number; y: number }>();

  if (params?.seedPositions) {
    for (const [id, p] of Object.entries(params.seedPositions)) {
      if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) {
        livePositions.set(id, { x: p.x, y: p.y });
      }
    }
  }

  let focusedId: string | null = null;
  function focusSubset(): NodeData[] {
    if (!focusedId) return nodes;
    const set = new Set<string>([focusedId]);
    for (const e of currentEdges) {
      const s = getNodeId(e.source);
      const t = getNodeId(e.target);
      if (s === focusedId) set.add(t);
      if (t === focusedId) set.add(s);
    }
    return nodes.filter((n) => set.has(n.id));
  }

  function rememberPositions() {
    for (const n of nodes) {
      if (n.id && Number.isFinite(n.x) && Number.isFinite(n.y)) {
        livePositions.set(n.id, { x: n.x as number, y: n.y as number });
      }
    }
  }

  // Seed initial node positions (elliptical golden-angle spread matching aspect ratio)
  let allNodesHadSavedPos = nodes.length > 0;
  const initCx = mergedConfig.width / 2;
  const initCy = mergedConfig.height / 2;
  const initRx = Math.max(70, mergedConfig.width * 0.24);
  const initRy = Math.max(52, mergedConfig.height * 0.22);

  nodes.forEach((n, idx) => {
    if (!n.id) return;
    const inherited = livePositions.get(n.id);
    const savedPos = inherited ?? (n as any).position as
      | { x: number; y: number }
      | undefined;
    if (
      savedPos && Number.isFinite(savedPos.x) && Number.isFinite(savedPos.y)
    ) {
      n.x = savedPos.x;
      n.y = savedPos.y;
    } else {
      allNodesHadSavedPos = false;
      const angle = idx * 2.399963;
      n.x = initCx + Math.cos(angle) * initRx;
      n.y = initCy + Math.sin(angle) * initRy;
    }
    nodeMap.set(n.id, n);
  });

  currentEdges = currentEdges
    .map((e) => {
      const source = nodeMap.get(e.source as string);
      const target = nodeMap.get(e.target as string);
      if (!source || !target) return null;
      return { ...e, source, target };
    })
    .filter(Boolean) as EdgeData[];

  stampDegrees(nodes, currentEdges);

  const simulation = d3
    .forceSimulation(nodes)
    .alphaMin(0.001)
    .alphaDecay(0.025)
    .velocityDecay(0.35);

  applyLayoutForces(simulation, nodes, currentEdges, mergedConfig);

  let renderedElements = updateElements({
    nodeGroup,
    linkGroup,
    nodes,
    currentEdges,
    config: mergedConfig,
    simulation,
  });

  if (nodes.length > 0) {
    if (allNodesHadSavedPos) {
      simulation.alpha(0.05);
    } else {
      simulation.tick(110);
    }
    ticked(renderedElements);
    rememberPositions();
    fitAllIcons(svg, zoom, node, nodes, true);
  }

  const debouncedFit = debounce(
    () => fitAllIcons(svg, zoom, node, focusSubset()),
    200,
  );
  const initRect = node.getBoundingClientRect();
  let lastObservedW = initRect.width;
  let lastObservedH = initRect.height;
  const resizeObserver = new ResizeObserver(() => {
    const rect = node.getBoundingClientRect();
    const widthChanged = Math.abs(rect.width - lastObservedW) > 1;
    const heightDelta = Math.abs(rect.height - lastObservedH);
    lastObservedW = rect.width;
    lastObservedH = rect.height;
    if (!widthChanged && heightDelta < 120) return;
    debouncedFit();
  });
  resizeObserver.observe(node);

  simulation
    .on("tick", () => {
      ticked(renderedElements);
      rememberPositions();
    })
    .on("end", () => {
      rememberPositions();
      for (const n of nodes) {
        n.fx = null;
        n.fy = null;
      }
      simulation.stop();
      if (!mergedConfig.dragSettling) {
        fitAllIcons(svg, zoom, node, focusSubset());
      }
      mergedConfig.dragSettling = false;
      if (mergedConfig.onPositionsChange) {
        const positions: Record<string, { x: number; y: number }> = {};
        for (const n of nodes) {
          if (n.id && Number.isFinite(n.x) && Number.isFinite(n.y)) {
            positions[n.id] = { x: n.x as number, y: n.y as number };
          }
        }
        mergedConfig.onPositionsChange(positions);
      }
    });

  return {
    update(newParams) {
      if (!newParams) return;

      if (Array.isArray(newParams.nodes)) {
        nodes = newParams.nodes;
      }
      if (Array.isArray(newParams.edges)) {
        edges = newParams.edges;
      }

      const prevLayout = activeLayoutMode;
      Object.assign(mergedConfig, newParams.config || {});
      const nextLayout: LayoutMode = mergedConfig.layoutMode ?? prevLayout;
      const layoutChanged = nextLayout !== prevLayout ||
        Boolean(newParams.reheatLayout);
      activeLayoutMode = nextLayout;

      if (newParams.config?.showEdgeLabels !== undefined) {
        svg.classed("show-edge-labels", Boolean(mergedConfig.showEdgeLabels));
      }

      if (!nodes.length) return;

      const liveIds = new Set(nodes.map((n) => n.id));
      for (const id of [...livePositions.keys()]) {
        if (!liveIds.has(id)) livePositions.delete(id);
      }

      // Parent lookup so newly added nodes fly in next to a connected topic
      const parentOf = new Map<string, string>();
      for (const e of edges) {
        const s = e.sourceTopicId || e.source_topic_id ||
          (typeof e.source === "string" ? e.source : "");
        const t = e.targetTopicId || e.target_topic_id ||
          (typeof e.target === "string" ? e.target : "");
        if (s && t) {
          if (!parentOf.has(t)) parentOf.set(t, s);
          if (!parentOf.has(s)) parentOf.set(s, t);
        }
      }

      const hadExistingLayout = livePositions.size > 0;
      const cx = mergedConfig.width / 2;
      const cy = mergedConfig.height / 2;
      let newNodeIndex = 0;
      const jitter = (i: number, radius: number) => {
        const angle = i * 2.399963;
        return {
          dx: Math.cos(angle) * radius,
          dy: Math.sin(angle) * radius,
        };
      };

      nodes.forEach((n) => {
        if (!n.id) return;
        const remembered = livePositions.get(n.id);
        if (remembered) {
          n.x = remembered.x;
          n.y = remembered.y;
          // CRITICAL FIX: Only pin existing nodes during incremental data
          // appends! When the user switches layout mode (Organic / Spread /
          // Radial), leave fx/fy null so the new forces actually move them!
          if (layoutChanged) {
            n.fx = null;
            n.fy = null;
          } else {
            n.fx = remembered.x;
            n.fy = remembered.y;
          }
          return;
        }

        const savedPos = (n as NodeData & {
          position?: { x: number; y: number };
        }).position;
        if (
          !layoutChanged &&
          savedPos && Number.isFinite(savedPos.x) && Number.isFinite(savedPos.y)
        ) {
          n.x = savedPos.x;
          n.y = savedPos.y;
          return;
        }

        const parentId = parentOf.get(n.id);
        const parentPos = parentId ? livePositions.get(parentId) : undefined;
        const { dx, dy } = jitter(newNodeIndex++, 68);
        if (parentPos) {
          n.x = parentPos.x + dx;
          n.y = parentPos.y + dy;
        } else if (n.x == null || n.y == null) {
          n.x = cx + dx;
          n.y = cy + dy;
        }
      });

      const newNodeMap = new Map<string, NodeData>();
      nodes.forEach((n) => {
        if (n && n.id) newNodeMap.set(n.id, n);
      });

      const mappedEdges = mapEdges(edges);
      currentEdges = mappedEdges
        .map((e) => {
          if (!e.source || !e.target) return null;
          const source = newNodeMap.get(e.source as string);
          const target = newNodeMap.get(e.target as string);
          if (!source || !target) return null;
          return { ...e, source, target };
        })
        .filter(Boolean) as EdgeData[];

      stampDegrees(nodes, currentEdges);

      simulation.nodes(nodes);
      applyLayoutForces(simulation, nodes, currentEdges, mergedConfig);

      renderedElements = updateElements({
        nodeGroup,
        linkGroup,
        nodes,
        currentEdges,
        config: mergedConfig,
        simulation,
      });

      // Refresh curves immediately so kind/direction edits paint on frame 0
      ticked(renderedElements);

      mergedConfig.dragSettling = false;
      if (layoutChanged) {
        // Pre-step a compact warm burst so the new geometry is immediately
        // framed and visible, then let the tail glide smoothly into rest.
        simulation.alpha(0.95);
        simulation.tick(65);
        ticked(renderedElements);
        rememberPositions();
        fitAllIcons(svg, zoom, node, focusSubset());
        simulation.alpha(0.32).restart();
      } else {
        const alpha = hadExistingLayout ? 0.45 : 1;
        simulation.alpha(alpha).restart();
      }
    },

    setSelection(selection) {
      mergedConfig.selectedNodeId = selection.selectedNodeId ?? null;
      mergedConfig.selectedEdgeId = selection.selectedEdgeId ?? null;
      if (selection.linkingSourceId !== undefined) {
        mergedConfig.linkingSourceId = selection.linkingSourceId;
      }
      applySelection(
        renderedElements.linkElements,
        renderedElements.nodeElements,
        currentEdges,
        mergedConfig,
      );
    },

    setFocus(focusedNodeId) {
      const { nodeElements, linkElements } = renderedElements;
      focusedId = focusedNodeId;

      if (!focusedNodeId) {
        nodeElements.classed("is-dimmed", false);
        linkElements.classed("is-dimmed", false);
        fitAllIcons(svg, zoom, node, nodes);
        return;
      }

      const inFocus = focusSubset();
      const focusSet = new Set(inFocus.map((n) => n.id));
      nodeElements.classed("is-dimmed", (n) => !focusSet.has(n.id));
      linkElements.classed(
        "is-dimmed",
        (e) =>
          !(focusSet.has(getNodeId(e.source)) &&
            focusSet.has(getNodeId(e.target))),
      );

      fitAllIcons(svg, zoom, node, inFocus);
    },

    setShowEdgeLabels(show) {
      mergedConfig.showEdgeLabels = show;
      svg.classed("show-edge-labels", show);
    },

    focusNodeInView(nodeId) {
      const target = nodes.find((n) => n.id === nodeId);
      if (target) centerNodeInView(svg, zoom, node, target);
    },

    zoomIn() {
      svg.transition().duration(220).call(zoom.scaleBy, 1.3);
    },

    zoomOut() {
      svg.transition().duration(220).call(zoom.scaleBy, 1 / 1.3);
    },

    resetVisualization() {
      nodes.forEach((n, idx) => {
        n.fx = null;
        n.fy = null;
        // Subtle deterministic re-seed kick so re-tidy actually untangles
        // stubborn crossed layouts cleanly.
        const angle = idx * 2.399963 + 0.5;
        n.vx = Math.cos(angle) * 4;
        n.vy = Math.sin(angle) * 4;
      });
      applyLayoutForces(simulation, nodes, currentEdges, mergedConfig);
      mergedConfig.dragSettling = false;
      simulation.alpha(1).restart();
    },

    updateLayout() {
      fitAllIcons(svg, zoom, node, focusSubset());
    },

    getPositions() {
      rememberPositions();
      return Object.fromEntries(livePositions);
    },

    getZoomTransform() {
      const svgNode = svg.node();
      if (!svgNode) return { x: 0, y: 0, k: 1 };
      const t = d3.zoomTransform(svgNode);
      return { x: t.x, y: t.y, k: t.k };
    },

    destroy() {
      simulation.stop();
      svg.remove();
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
    },
  };
}
