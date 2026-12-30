/**
 * Shared drafting-board & constellation SVG loading skeletons.
 *
 * Used by DashboardIsland (full 3-card + map board skeleton) and
 * ForceDirectedGraph (inline constellation loader). Pure CSS opacity +
 * transform animation — zero JS loop, respects prefers-reduced-motion.
 */

const CONSTELLATION_NODES = [
  { cx: 26, cy: 62, r: 7 },
  { cx: 50, cy: 30, r: 9 },
  { cx: 74, cy: 58, r: 6 },
  { cx: 40, cy: 88, r: 5 },
  { cx: 88, cy: 88, r: 6 },
] as const;

const CONSTELLATION_EDGES = [
  [0, 1],
  [1, 2],
  [0, 3],
  [2, 4],
] as const;

export function ConstellationSkeleton() {
  return (
    <svg
      class="board-skeleton__constellation"
      viewBox="0 0 114 114"
      preserveAspectRatio="xMidYMid meet"
    >
      {CONSTELLATION_EDGES.map(([a, b], i) => (
        <line
          key={`e${i}`}
          x1={CONSTELLATION_NODES[a].cx}
          y1={CONSTELLATION_NODES[a].cy}
          x2={CONSTELLATION_NODES[b].cx}
          y2={CONSTELLATION_NODES[b].cy}
          class="board-skeleton__edge"
          style={`--i:${i}`}
        />
      ))}
      {CONSTELLATION_NODES.map((n, i) => (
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
  );
}

export default function BoardSkeleton() {
  return (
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
        <ConstellationSkeleton />
      </div>
    </div>
  );
}
