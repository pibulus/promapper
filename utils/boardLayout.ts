/**
 * Board layout math — the pure half of the modular dashboard (useGridSortable
 * does the pointers, this does the thinking). No DOM, no Preact: everything
 * here is covered by core/tests/board_layout_test.ts.
 *
 * THE SIZE SYSTEM (1 : 2 : 3 — newspaper thirds):
 * every card is ONE pillar wide (3 pillars desktop / 2 tablet / 1 phone) and
 * spans fixed grid row-units: small = 1, medium = 2, tall = 3. Two smalls
 * make a medium, a tall levels with medium + small or three smalls — the
 * GRID does that math natively (grid-auto-rows + dense flow), gaps
 * included, so this module never computes positions or pillars. The node
 * map (canvas) is the one exception: full row, fixed height, not resizable.
 *
 * The dashboard is one flat id order: four core cards + every registered
 * module. The user's saved arrangement reorders that list; switched-off
 * modules keep their slot so re-enabling one puts it back where it lived.
 */

export const CORE_CELL_IDS = [
  "transcript",
  "summary",
  "actions",
  "canvas",
] as const;

export type BoardSize = "small" | "medium" | "tall";

/** Cycle card size: small → medium → tall → small. */
export const NEXT_SIZE: Record<BoardSize, BoardSize> = {
  small: "medium",
  medium: "tall",
  tall: "small",
};

/** One board cell in render order — a core card or a module card. */
export interface CellPlan {
  /** Stable cell id: the core id, or the member ids joined with "+". */
  id: string;
  /** Every id living in this cell — what a drag moves together. */
  members: string[];
  core: boolean;
  /** Row-span size; undefined only for the canvas (the full-row exception). */
  size?: BoardSize;
}

/** Saved order reconciled with today's board: known ids keep their saved
 * order, ids the save has never met join at the end of the rack. */
export function effectiveOrder(
  saved: string[] | null,
  defaults: string[],
): string[] {
  if (!saved) return [...defaults];
  const seen = new Set<string>();
  const known: string[] = [];
  for (const id of saved) {
    if (defaults.includes(id) && !seen.has(id)) {
      known.push(id);
      seen.add(id);
    }
  }
  return [...known, ...defaults.filter((id) => !seen.has(id))];
}

/** Write a reordering of the VISIBLE ids back into the full order without
 * disturbing the hidden ones — a switched-off module keeps its slot. */
export function mergeVisibleOrder(
  fullOrder: string[],
  newVisible: string[],
): string[] {
  const visible = new Set(newVisible);
  let next = 0;
  return fullOrder.map((id) => (visible.has(id) ? newVisible[next++] : id));
}

/** Turn the visible id order into cards. One grouping rule lives here:
 * notes + takes both present share one card (scraps on the front,
 * recordings on the back), anchored where the first of the two sits.
 * Heights and pillar composition are the grid's job, not ours.
 *
 * `sizeOf` resolves a card's size (defaults + user overrides); it may
 * return undefined only for the canvas. */
export function planCells(
  visible: string[],
  sizeOf: (id: string) => BoardSize | undefined,
): CellPlan[] {
  const core = new Set<string>(CORE_CELL_IDS);
  const paired = ["notes", "takes"].every((id) => visible.includes(id));

  const cells: CellPlan[] = [];
  let pairCell: CellPlan | null = null;
  for (const id of visible) {
    if (core.has(id)) {
      cells.push({ id, members: [id], core: true, size: sizeOf(id) });
      continue;
    }
    if (paired && (id === "notes" || id === "takes")) {
      if (pairCell) {
        // Rides the earlier member's card, wherever that card lives.
        pairCell.members.push(id);
        pairCell.id = pairCell.members.join("+");
        continue;
      }
      pairCell = { id, members: [id], core: false, size: sizeOf(id) };
      cells.push(pairCell);
      continue;
    }
    cells.push({ id, members: [id], core: false, size: sizeOf(id) });
  }
  return cells;
}

/** Minimal conversation data shape inspected for content-aware card visibility. */
export interface CardContentSnapshot {
  transcript?: {
    text?: string | null;
    raw_text?: string | null;
    formatted_text?: string | null;
  } | null;
  summary?: string | null;
  actionItems?: readonly unknown[] | null;
  nodes?: readonly unknown[] | null;
  whiteboardScene?: string | null;
  notes?: string | null;
  magpie?: readonly unknown[] | null;
}

/** True when a serialized Sketch Pad scene contains at least one non-deleted element. */
export function hasWhiteboardElements(scene?: string | null): boolean {
  if (!scene || !scene.trim()) return false;
  try {
    const parsed = JSON.parse(scene) as {
      elements?: Array<{ isDeleted?: boolean }>;
    };
    return Array.isArray(parsed?.elements) &&
      parsed.elements.some((el) => Boolean(el) && !el.isDeleted);
  } catch {
    return false;
  }
}

/** Whether a core or optional card currently holds meaningful content to display. */
export function hasCardContent(
  id: string,
  data: CardContentSnapshot | null | undefined,
  takesCount = 0,
): boolean {
  if (!data) return false;
  switch (id) {
    case "transcript":
      return Boolean(
        data.transcript?.text?.trim() ||
          data.transcript?.raw_text?.trim() ||
          data.transcript?.formatted_text?.trim(),
      );
    case "summary": {
      const s = data.summary?.trim() ?? "";
      return s.length > 0 && s !== "No summary generated";
    }
    case "actions":
      return (data.actionItems?.length ?? 0) > 0;
    case "canvas":
      return (data.nodes?.length ?? 0) > 0 ||
        hasWhiteboardElements(data.whiteboardScene);
    case "notes":
      return Boolean(data.notes?.trim());
    case "magpie":
      return (data.magpie?.length ?? 0) > 0;
    case "takes":
      return takesCount > 0;
    default:
      return false;
  }
}

export interface ResolveVisibleOptions {
  fullOrder: string[];
  data: CardContentSnapshot | null | undefined;
  takesCount?: number;
  enabledModules: readonly string[];
  dismissedModules?: readonly string[];
  revealedCoreIds?: readonly string[];
  isLive?: boolean;
}

/** Determine which cards appear on the dashboard in user order.
 * - Core cards show when they have content, when revealed for this session,
 *   or (for transcript) during a live room.
 * - Optional modules show when switched on OR when they carry content and
 *   haven't been explicitly dismissed.
 * - Fallback: an all-empty conversation opens Transcript + Notes so the desk
 *   never renders completely blank. */
export function resolveVisibleBoardIds(opts: ResolveVisibleOptions): string[] {
  const {
    fullOrder,
    data,
    takesCount = 0,
    enabledModules,
    dismissedModules = [],
    revealedCoreIds = [],
    isLive = false,
  } = opts;
  const core = new Set<string>(CORE_CELL_IDS);
  const enabled = new Set<string>(enabledModules);
  const dismissed = new Set<string>(dismissedModules);
  const revealed = new Set<string>(revealedCoreIds);

  const visible = fullOrder.filter((id) => {
    if (core.has(id)) {
      if (revealed.has(id)) return true;
      if (isLive && id === "transcript") return true;
      return hasCardContent(id, data, takesCount);
    }
    if (enabled.has(id)) return true;
    if (dismissed.has(id)) return false;
    return hasCardContent(id, data, takesCount);
  });

  if (visible.length === 0) {
    return fullOrder.filter((id) => id === "transcript" || id === "notes");
  }
  return visible;
}

/** Responsive Tailwind column-span classes for a cell inside a contiguous
 * non-canvas run, so 1-card, 2-card, 4-card, and tablet odd runs fill the
 * grid cleanly without orphan holes. Must return static class tokens for
 * Tailwind. */
export function colSpanClassForCell(
  cells: readonly CellPlan[],
  index: number,
  customized = false,
): string {
  const target = cells[index];
  if (!target || target.id === "canvas") return "w-full board-cell--canvas";

  let start = index;
  while (start > 0 && cells[start - 1].id !== "canvas") start--;
  let end = index;
  while (end < cells.length - 1 && cells[end + 1].id !== "canvas") end++;
  const runLength = end - start + 1;

  if (runLength === 1) {
    return "min-w-0 md:col-span-4 lg:col-span-6";
  }
  if (runLength === 2 || (runLength === 4 && !customized)) {
    return "min-w-0 md:col-span-2 lg:col-span-3";
  }
  // On tablet (md:grid-cols-4 = 2 cards per row), an odd run whose cards all
  // share the same height leaves an unfillable 50% hole beside its trailing
  // card (the default Transcript / Summary / Actions board on iPad portrait).
  // Stretch that trailing card across both tablet columns while preserving
  // desktop's 3-column rhythm (lg:col-span-2). Mixed-size runs keep half-width
  // so dense masonry can pack short cards beside tall ones.
  if (runLength % 2 === 1 && index === end) {
    const baseSize = cells[start].size;
    let uniform = true;
    for (let i = start + 1; i <= end; i++) {
      if (cells[i].size !== baseSize) {
        uniform = false;
        break;
      }
    }
    if (uniform) {
      return "min-w-0 md:col-span-4 lg:col-span-2";
    }
  }
  return "min-w-0 md:col-span-2 lg:col-span-2";
}

/** Pure helper: move `draggedId` into `targetIndex` within `currentOrder`,
 * returning a new array or `null` when the move is a no-op or out of range. */
export function reorderIds(
  currentOrder: readonly string[],
  draggedId: string,
  targetIndex: number,
): string[] | null {
  const from = currentOrder.indexOf(draggedId);
  if (from < 0) return null;
  const clamped = Math.max(0, Math.min(currentOrder.length - 1, targetIndex));
  if (clamped === from) return null;
  const next = currentOrder.filter((id) => id !== draggedId);
  next.splice(clamped, 0, draggedId);
  return next;
}

export interface GridHitBox {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface GridHitResult {
  targetIndex: number;
  targetId: string | null;
}

/** Pure 2-D hit-test for `useGridSortable`: resolves the full-order target
 * index for a pointer at `(pointerX, pointerY)` over the non-dragged cells.
 *
 * Uses an inner hit zone (12% inset, capped at 24px) so grazing 1px of a
 * neighbor's border never triggers accidental swaps, leaves tight card
 * gutters inert, and resolves open space on partial rows to the row's
 * trailing/leading slot instead of acting as a dead zone. */
export function resolveGridDropTarget(
  currentOrder: readonly string[],
  draggedId: string,
  otherBoxes: readonly GridHitBox[],
  pointerX: number,
  pointerY: number,
): GridHitResult | null {
  if (otherBoxes.length === 0) return null;

  let aboveAll = true;
  let pastAll = true;
  let hoveredId: string | null = null;
  let inOuterBox = false;

  for (let i = 0; i < otherBoxes.length; i++) {
    const box = otherBoxes[i];
    if (box.id === draggedId) continue;
    if (pointerY >= box.top) aboveAll = false;
    if (pointerY <= box.bottom) pastAll = false;

    if (
      pointerX >= box.left && pointerX <= box.right &&
      pointerY >= box.top && pointerY <= box.bottom
    ) {
      inOuterBox = true;
      const w = box.right - box.left;
      const h = box.bottom - box.top;
      const padX = Math.min(24, w * 0.12);
      const padY = Math.min(24, h * 0.12);
      if (
        hoveredId === null &&
        pointerX >= box.left + padX && pointerX <= box.right - padX &&
        pointerY >= box.top + padY && pointerY <= box.bottom - padY
      ) {
        hoveredId = box.id;
      }
    }
  }

  if (hoveredId !== null) {
    const targetIndex = currentOrder.indexOf(hoveredId);
    if (targetIndex >= 0) {
      return { targetIndex, targetId: hoveredId };
    }
  }
  if (inOuterBox) return null;

  if (aboveAll) {
    return { targetIndex: 0, targetId: null };
  }
  if (pastAll) {
    return { targetIndex: currentOrder.length - 1, targetId: null };
  }

  // Open space on a partial row: if pointer is clearly past the rightmost
  // (or leftmost) card in the same vertical row band (beyond a normal 36px
  // gutter), snap to the slot after/before that row's edge card instead of
  // acting as a dead zone.
  const GUTTER_DEADBAND_PX = 36;
  let rowLeftmost: GridHitBox | null = null;
  let rowRightmost: GridHitBox | null = null;
  for (let i = 0; i < otherBoxes.length; i++) {
    const box = otherBoxes[i];
    if (box.id === draggedId) continue;
    if (pointerY < box.top || pointerY > box.bottom) continue;
    if (!rowLeftmost || box.left < rowLeftmost.left) rowLeftmost = box;
    if (!rowRightmost || box.right > rowRightmost.right) rowRightmost = box;
  }

  if (rowRightmost && pointerX > rowRightmost.right + GUTTER_DEADBAND_PX) {
    const idx = currentOrder.indexOf(rowRightmost.id);
    if (idx >= 0) {
      const from = currentOrder.indexOf(draggedId);
      const targetIndex = from >= 0 && from < idx
        ? idx
        : Math.min(currentOrder.length - 1, idx + 1);
      return { targetIndex, targetId: null };
    }
  }
  if (rowLeftmost && pointerX < rowLeftmost.left - GUTTER_DEADBAND_PX) {
    const idx = currentOrder.indexOf(rowLeftmost.id);
    if (idx >= 0) {
      const from = currentOrder.indexOf(draggedId);
      const targetIndex = from >= 0 && from > idx ? idx : Math.max(0, idx - 1);
      return { targetIndex, targetId: null };
    }
  }

  return null;
}

/** Sort cell ids into their current visual CSS `order` (ascending, stable on
 * DOM index). Used on mobile before customization where `order-*` classes
 * present Actions -> Summary -> Transcript -> Canvas ahead of DOM order. */
export function sortIdsByCssOrder(
  entries: ReadonlyArray<{ id: string; cssOrder: number }>,
): string[] {
  return entries
    .map((entry, domIndex) => ({ ...entry, domIndex }))
    .sort((a, b) => a.cssOrder - b.cssOrder || a.domIndex - b.domIndex)
    .map((entry) => entry.id);
}
