/**
 * useGridSortable — pointer drag-to-rearrange for the modular dashboard grid.
 *
 * The 2-D sibling of usePointerSortable: data-driven architecture where the
 * component renders cards in `previewOrder`, Preact owns the DOM, and FLIP
 * animates real re-renders across a dense CSS grid (`grid-auto-flow: dense`).
 *
 * Key invariants:
 *   - mouse/pen: grab a card by its header and drag immediately
 *   - touch:     hold a card header for 220ms (`touchmove` > 8px cancels so
 *                vertical scrolling stays native) and drag with non-passive
 *                `touchmove` lock so iOS/iPadOS Safari never hijacks the
 *                gesture into a rubber-band scroll
 *   - scroll-space + proportional-width anchoring: lifted cards stay glued under
 *     the pointer through auto-scroll, manual wheel scroll, dense repacking, and
 *     full-width <-> column-width span transitions
 *   - cached sibling rects + rAF-coalesced pointer writes: zero forced reflow
 *     thrashing at 120-240Hz
 *   - directional target resolution + anti-oscillation hysteresis: forward and
 *     backward adjacent swaps work symmetrically without uneven-height ping-pong
 *   - mobile visual-order seeding: uncustomized CSS `order-*` cards drag and
 *     nudge in true on-screen order without exploding on first drop
 *   - strict cleanup: tracked timers/rAFs and `transitionend` style resets leave
 *     zero leftover inline `transition`/`transform`/`will-change` styles
 */

import { batch, useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import {
  type GridHitBox,
  reorderIds,
  resolveGridDropTarget,
  sortIdsByCssOrder,
} from "./boardLayout.ts";
import { hapticSnap, hapticTap } from "./haptics.ts";
import { soundSettle } from "./sound.ts";

const EDGE_ZONE_PX = 68;
const EDGE_MIN_SPEED_PX = 4;
const EDGE_MAX_SPEED_PX = 18;
const SETTLE_MS = 380;
const FLIP_MS = 280;
const DROP_MS = 350;
/** Minimum beat between consecutive reorders so dense repacking settles cleanly. */
const REORDER_COOLDOWN_MS = 120;
/** Pointer travel required before re-swapping with the card we JUST swapped with. */
const SWAP_HYSTERESIS_PX = 18;
const LIFT_TRANSFORM = "scale(1.02) rotate(0.4deg)";
const FLIP_EASE = `transform ${FLIP_MS}ms cubic-bezier(0.16, 1, 0.3, 1)`;
const DROP_EASE = `transform ${DROP_MS}ms cubic-bezier(0.34, 1.56, 0.64, 1)`;

interface GridSortableOptions {
  /** Stable card ids in current DOM order (the reorderable set). */
  cellIds: () => string[];
  /** Called with the new card-id order once a drag/nudge commits. */
  onReorder: (ids: string[]) => void;
  cellSelector?: string;
  /** The grid that owns every card. */
  containerSelector?: string;
}

interface Point {
  left: number;
  top: number;
}

interface DragSession {
  id: string;
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
  cellEl: HTMLElement;
  container: HTMLElement;
  scroller: HTMLElement | null; // null = page scrolls via scrollingElement
  initialOrder: string[];
  // Grab anchor inside the lifted card (px and horizontal ratio for width swaps).
  grabOffsetX: number;
  grabOffsetY: number;
  grabRatioX: number;
  grabWidth: number;
  // Untransformed layout position of the lifted card in scroller-content space.
  homeDocLeft: number;
  homeDocTop: number;
  homeWidth: number;
  homeHeight: number;
  currentIndex: number;
  lastReorderAt: number;
  lastSwappedWithId: string | null;
  lastSwapX: number;
  lastSwapY: number;
  // Cached bounding boxes of non-dragged siblings (invalidated on reorder/scroll/resize).
  otherBoxes: GridHitBox[];
  boxesDirty: boolean;
  moveRAF: number | null;
  reacquireRAF: number | null;
  autoScrollRAF: number | null;
  autoScrollLastTs: number;
  autoScrollSpeed: number; // signed px per 60fps frame; 0 = idle
}

function getScrollTop(scroller: HTMLElement | null): number {
  if (scroller) return scroller.scrollTop;
  return globalThis.scrollY ?? document.documentElement.scrollTop ?? 0;
}

function getScrollLeft(scroller: HTMLElement | null): number {
  if (scroller) return scroller.scrollLeft;
  return globalThis.scrollX ?? document.documentElement.scrollLeft ?? 0;
}

function scrollByY(scroller: HTMLElement | null, delta: number): boolean {
  const el = scroller ?? document.scrollingElement;
  if (!el || delta === 0) return false;
  const prev = el.scrollTop;
  el.scrollTop = prev + delta;
  return el.scrollTop !== prev;
}

function viewportScrollBounds(
  scroller: HTMLElement | null,
): { top: number; bottom: number } {
  if (scroller) {
    const r = scroller.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  }
  const header = document.querySelector<HTMLElement>(".app-header-glass");
  const footer = document.querySelector<HTMLElement>(".app-footer");
  const topInset = header
    ? Math.max(0, Math.min(96, header.getBoundingClientRect().bottom))
    : 56;
  const bottomInset = footer
    ? Math.max(0, Math.min(96, footer.getBoundingClientRect().height))
    : 48;
  return {
    top: topInset,
    bottom: Math.max(topInset + 80, globalThis.innerHeight - bottomInset),
  };
}

export function useGridSortable(options: GridSortableOptions) {
  const {
    cellIds,
    onReorder,
    cellSelector = "[data-cell-id]",
    containerSelector = ".dashboard-grid",
  } = options;

  const draggingId = useSignal<string | null>(null);
  const settlingId = useSignal<string | null>(null);
  // While dragging, the card order the component should render in.
  const previewOrder = useSignal<string[] | null>(null);

  const session = useRef<DragSession | null>(null);
  const activeTeardown = useRef<(() => void) | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleEl = useRef<HTMLElement | null>(null);
  const pendingRAFs = useRef<Set<number>>(new Set());
  // Per-element active FLIP cleanup so overlapping FLIPs or unmount never leak
  // timers, listeners, or permanent inline `transition` / `will-change` styles.
  const flipCleanups = useRef<Map<HTMLElement, () => void>>(new Map());
  const touchPending = useRef<
    { timer: ReturnType<typeof setTimeout>; teardown: () => void } | null
  >(null);

  function cancelTouchPending() {
    const p = touchPending.current;
    if (!p) return;
    clearTimeout(p.timer);
    p.teardown();
    touchPending.current = null;
  }

  const reducedMotion = () =>
    typeof matchMedia !== "undefined" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches;

  function scheduleRAF(fn: () => void): number {
    const id = requestAnimationFrame(() => {
      pendingRAFs.current.delete(id);
      fn();
    });
    pendingRAFs.current.add(id);
    return id;
  }

  function cancelPendingSettle() {
    if (settleTimer.current !== null) {
      clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    if (settleEl.current) {
      settleEl.current.style.zIndex = "";
      settleEl.current.style.transition = "";
      settleEl.current.style.willChange = "";
      settleEl.current = null;
    }
    settlingId.value = null;
  }

  function clearFlipCleanup(el: HTMLElement) {
    const fn = flipCleanups.current.get(el);
    if (fn) fn();
  }

  function clearAllFlipCleanups() {
    for (const fn of Array.from(flipCleanups.current.values())) {
      fn();
    }
    flipCleanups.current.clear();
  }

  function cardQuery(id: string): string {
    return `[data-cell-id="${CSS.escape(id)}"]`;
  }

  function cells(container: HTMLElement): HTMLElement[] {
    return Array.from(
      container.querySelectorAll<HTMLElement>(cellSelector),
    ).filter((el) => el.dataset.cellId);
  }

  /** Current visual cell id order: respects mobile uncustomized CSS `order-*`
   * classes when present so drags & keyboard nudges match what's on screen. */
  function visualCellIds(container: HTMLElement): string[] {
    const els = cells(container);
    if (els.length === 0) return cellIds();
    const entries = els.map((el) => ({
      id: el.dataset.cellId!,
      cssOrder: Number.parseInt(getComputedStyle(el).order, 10) || 0,
    }));
    const hasCustomCssOrder = entries.some((e) => e.cssOrder !== 0);
    return hasCustomCssOrder ? sortIdsByCssOrder(entries) : cellIds();
  }

  function captureRects(container: HTMLElement): Map<string, Point> {
    const rects = new Map<string, Point>();
    for (const el of cells(container)) {
      const r = el.getBoundingClientRect();
      rects.set(el.dataset.cellId!, { left: r.left, top: r.top });
    }
    return rects;
  }

  /** Batched FLIP: read all deltas, write all inverted transforms, flush once,
   * then play the transition and clean up inline styles on `transitionend`. */
  function flip(
    container: HTMLElement,
    before: Map<string, Point>,
    skipId: string | null,
    ease: string,
    durationMs: number,
  ) {
    if (reducedMotion()) return;
    const moves: Array<{ el: HTMLElement; dx: number; dy: number }> = [];
    for (const el of cells(container)) {
      const id = el.dataset.cellId!;
      if (id === skipId) continue;
      const prev = before.get(id);
      if (!prev) continue;
      const rect = el.getBoundingClientRect();
      const dx = prev.left - rect.left;
      const dy = prev.top - rect.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      moves.push({ el, dx, dy });
    }
    if (moves.length === 0) return;

    // 1. Invert
    for (const { el, dx, dy } of moves) {
      clearFlipCleanup(el);
      el.style.transition = "none";
      el.style.willChange = "transform";
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }

    // 2. Single forced style flush so WebKit & Chromium commit the inverted frame
    void container.offsetHeight;

    // 3. Play + clean up inline transition/will-change once settled
    for (const { el } of moves) {
      el.style.transition = ease;
      el.style.transform = "";

      let done = false;
      const cleanup = () => {
        if (done) return;
        done = true;
        clearTimeout(fallbackTimer);
        el.removeEventListener("transitionend", onEnd);
        flipCleanups.current.delete(el);
        // Never strip styles from a card that became actively dragged mid-FLIP.
        if (session.current?.cellEl !== el) {
          el.style.transition = "";
          el.style.willChange = "";
        }
      };
      const onEnd = (e: TransitionEvent) => {
        if (e.target === el && e.propertyName === "transform") cleanup();
      };
      const fallbackTimer = setTimeout(cleanup, durationMs + 80);
      el.addEventListener("transitionend", onEnd);
      flipCleanups.current.set(el, cleanup);
    }
  }

  function nearestScroller(el: HTMLElement): HTMLElement | null {
    let node: HTMLElement | null = el.parentElement;
    while (node) {
      const oy = getComputedStyle(node).overflowY;
      if (
        (oy === "auto" || oy === "scroll") &&
        node.scrollHeight > node.clientHeight + 1
      ) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  function refreshOtherBoxes(s: DragSession) {
    const boxes: GridHitBox[] = [];
    for (const el of cells(s.container)) {
      const cid = el.dataset.cellId!;
      if (cid === s.id) continue;
      const r = el.getBoundingClientRect();
      boxes.push({
        id: cid,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
      });
    }
    s.otherBoxes = boxes;
    s.boxesDirty = false;
  }

  function applyLift(s: DragSession) {
    const anchorX = Math.abs(s.homeWidth - s.grabWidth) > 16
      ? Math.min(
        Math.max(s.grabRatioX * s.homeWidth, 24),
        Math.max(24, s.homeWidth - 24),
      )
      : s.grabOffsetX;
    const anchorY = Math.min(
      Math.max(s.grabOffsetY, 12),
      Math.max(12, s.homeHeight - 16),
    );
    const curHomeLeft = s.homeDocLeft - getScrollLeft(s.scroller);
    const curHomeTop = s.homeDocTop - getScrollTop(s.scroller);
    const tx = (s.clientX - anchorX) - curHomeLeft;
    const ty = (s.clientY - anchorY) - curHomeTop;
    const liftSuffix = reducedMotion() ? "" : ` ${LIFT_TRANSFORM}`;
    s.cellEl.style.transition = "none";
    s.cellEl.style.transform = `translate3d(${tx}px, ${ty}px, 0)${liftSuffix}`;
  }

  /** Read the lifted card's untransformed home slot in scroller-content space.
   * Safe inside rAF (before paint) — clears transform, reads once, then caller
   * immediately re-applies `applyLift`. */
  function rebase(s: DragSession) {
    s.cellEl.style.transition = "none";
    s.cellEl.style.transform = "";
    const home = s.cellEl.getBoundingClientRect();
    s.homeDocLeft = home.left + getScrollLeft(s.scroller);
    s.homeDocTop = home.top + getScrollTop(s.scroller);
    s.homeWidth = home.width;
    s.homeHeight = home.height;
  }

  function checkReorder(s: DragSession) {
    const now = performance.now();
    if (now - s.lastReorderAt < REORDER_COOLDOWN_MS) return;
    if (s.boxesDirty) refreshOtherBoxes(s);

    const current = previewOrder.value ?? s.initialOrder;
    const hit = resolveGridDropTarget(
      current,
      s.id,
      s.otherBoxes,
      s.clientX,
      s.clientY,
    );
    if (!hit || hit.targetIndex === s.currentIndex) return;

    // Anti-oscillation hysteresis: after dense re-packing swaps an uneven card
    // into place, don't bounce right back with the same target until the
    // pointer travels deliberately (or enters a different card).
    if (hit.targetId && hit.targetId === s.lastSwappedWithId) {
      const movedDist = Math.hypot(
        s.clientX - s.lastSwapX,
        s.clientY - s.lastSwapY,
      );
      if (movedDist < SWAP_HYSTERESIS_PX) return;
    }

    const next = reorderIds(current, s.id, hit.targetIndex);
    if (!next) return;

    const before = captureRects(s.container);
    previewOrder.value = next;
    s.currentIndex = hit.targetIndex;
    s.lastReorderAt = now;
    s.lastSwappedWithId = hit.targetId;
    s.lastSwapX = s.clientX;
    s.lastSwapY = s.clientY;
    s.boxesDirty = true;
    hapticTap();

    if (s.reacquireRAF !== null) cancelAnimationFrame(s.reacquireRAF);
    s.reacquireRAF = scheduleRAF(() => {
      const sess = session.current;
      if (!sess || sess.id !== s.id) return;
      sess.reacquireRAF = null;
      const fresh = sess.container.querySelector<HTMLElement>(
        cardQuery(sess.id),
      );
      if (fresh && fresh !== sess.cellEl) {
        sess.cellEl = fresh;
        sess.cellEl.style.zIndex = "30";
        sess.cellEl.style.willChange = "transform";
      }
      rebase(sess);
      refreshOtherBoxes(sess);
      flip(sess.container, before, sess.id, FLIP_EASE, FLIP_MS);
      applyLift(sess);
    });
  }

  function beginDrag(
    id: string,
    event: PointerEvent,
    cellEl: HTMLElement,
  ) {
    if (session.current) return;
    const container = cellEl.closest<HTMLElement>(containerSelector);
    if (!container) return;

    // Cancel any settling timer from a prior drop so it can never clobber this drag.
    cancelPendingSettle();
    clearFlipCleanup(cellEl);

    const ids = visualCellIds(container);
    const fromIndex = ids.indexOf(id);
    if (fromIndex < 0) return;

    const scroller = nearestScroller(cellEl);
    const grabRect = cellEl.getBoundingClientRect();
    const grabOffsetX = event.clientX - grabRect.left;
    const grabOffsetY = event.clientY - grabRect.top;
    const grabRatioX = Math.max(
      0.05,
      Math.min(0.95, grabOffsetX / Math.max(1, grabRect.width)),
    );
    const before = captureRects(container);

    const s: DragSession = {
      id,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      clientX: event.clientX,
      clientY: event.clientY,
      cellEl,
      container,
      scroller,
      initialOrder: [...ids],
      grabOffsetX,
      grabOffsetY,
      grabRatioX,
      grabWidth: grabRect.width,
      homeDocLeft: grabRect.left + getScrollLeft(scroller),
      homeDocTop: grabRect.top + getScrollTop(scroller),
      homeWidth: grabRect.width,
      homeHeight: grabRect.height,
      currentIndex: fromIndex,
      lastReorderAt: 0,
      lastSwappedWithId: null,
      lastSwapX: event.clientX,
      lastSwapY: event.clientY,
      otherBoxes: [],
      boxesDirty: true,
      moveRAF: null,
      reacquireRAF: null,
      autoScrollRAF: null,
      autoScrollLastTs: 0,
      autoScrollSpeed: 0,
    };
    session.current = s;

    document.documentElement.classList.add("is-board-dragging");
    cellEl.style.zIndex = "30";
    cellEl.style.willChange = "transform";

    batch(() => {
      previewOrder.value = [...ids];
      draggingId.value = id;
    });
    hapticTap();

    s.reacquireRAF = scheduleRAF(() => {
      const sess = session.current;
      if (!sess || sess.id !== id) return;
      sess.reacquireRAF = null;
      const fresh = sess.container.querySelector<HTMLElement>(cardQuery(id));
      if (fresh) sess.cellEl = fresh;
      sess.cellEl.style.zIndex = "30";
      sess.cellEl.style.willChange = "transform";
      rebase(sess);
      refreshOtherBoxes(sess);
      applyLift(sess);
      flip(sess.container, before, id, FLIP_EASE, FLIP_MS);
    });

    const scrollTarget: EventTarget = scroller ?? globalThis;
    const onTouchMoveLock = (e: TouchEvent) => {
      if (session.current && e.cancelable) e.preventDefault();
    };
    const onScrollSync = () => {
      const sess = session.current;
      if (!sess) return;
      sess.boxesDirty = true;
      applyLift(sess);
    };
    const onResizeSync = () => {
      const sess = session.current;
      if (!sess) return;
      sess.boxesDirty = true;
      rebase(sess);
      applyLift(sess);
    };
    const onVisibility = () => {
      if (document.hidden && session.current) {
        onUp({
          pointerId: session.current.pointerId,
          type: "pointercancel",
        } as PointerEvent);
      }
    };

    globalThis.addEventListener("pointermove", onMove, { passive: false });
    globalThis.addEventListener("pointerup", onUp);
    globalThis.addEventListener("pointercancel", onUp);
    globalThis.addEventListener("touchmove", onTouchMoveLock, {
      passive: false,
    });
    globalThis.addEventListener("keydown", onDragKeyDown);
    globalThis.addEventListener("blur", onBlur);
    globalThis.addEventListener("resize", onResizeSync, { passive: true });
    scrollTarget.addEventListener("scroll", onScrollSync, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);

    activeTeardown.current = () => {
      globalThis.removeEventListener("pointermove", onMove);
      globalThis.removeEventListener("pointerup", onUp);
      globalThis.removeEventListener("pointercancel", onUp);
      globalThis.removeEventListener("touchmove", onTouchMoveLock);
      globalThis.removeEventListener("keydown", onDragKeyDown);
      globalThis.removeEventListener("blur", onBlur);
      globalThis.removeEventListener("resize", onResizeSync);
      scrollTarget.removeEventListener("scroll", onScrollSync);
      document.removeEventListener("visibilitychange", onVisibility);
      document.documentElement.classList.remove("is-board-dragging");
    };
  }

  function onBlur() {
    const s = session.current;
    if (!s) return;
    onUp({ pointerId: s.pointerId, type: "pointercancel" } as PointerEvent);
  }

  function onDragKeyDown(event: KeyboardEvent) {
    const s = session.current;
    if (!s || event.key !== "Escape") return;
    event.preventDefault();
    onUp({ pointerId: s.pointerId, type: "pointercancel" } as PointerEvent);
  }

  function onMove(event: PointerEvent) {
    const s = session.current;
    if (!s || event.pointerId !== s.pointerId) return;
    if (event.cancelable) event.preventDefault();

    s.clientX = event.clientX;
    s.clientY = event.clientY;

    // Coalesce high-frequency pointer events (120-240Hz) to 1 paint per frame.
    if (s.moveRAF === null) {
      s.moveRAF = scheduleRAF(() => {
        const sess = session.current;
        if (!sess) return;
        sess.moveRAF = null;
        // Strict Read -> Write order: refresh cached boxes BEFORE writing lift.
        if (sess.boxesDirty) refreshOtherBoxes(sess);
        applyLift(sess);
        checkReorder(sess);
        updateAutoScroll(sess.clientY);
      });
    }
  }

  function updateAutoScroll(clientY: number) {
    const s = session.current;
    if (!s) return;
    const bounds = viewportScrollBounds(s.scroller);
    let speed = 0;

    if (clientY < bounds.top + EDGE_ZONE_PX) {
      const t = Math.max(
        0,
        Math.min(1, (bounds.top + EDGE_ZONE_PX - clientY) / EDGE_ZONE_PX),
      );
      speed = -(EDGE_MIN_SPEED_PX +
        (EDGE_MAX_SPEED_PX - EDGE_MIN_SPEED_PX) * t * t);
    } else if (clientY > bounds.bottom - EDGE_ZONE_PX) {
      const t = Math.max(
        0,
        Math.min(1, (clientY - (bounds.bottom - EDGE_ZONE_PX)) / EDGE_ZONE_PX),
      );
      speed = EDGE_MIN_SPEED_PX +
        (EDGE_MAX_SPEED_PX - EDGE_MIN_SPEED_PX) * t * t;
    }

    s.autoScrollSpeed = speed;
    if (speed !== 0 && s.autoScrollRAF === null) {
      s.autoScrollLastTs = performance.now();
      const step = (ts: number) => {
        const sess = session.current;
        if (!sess || sess.autoScrollSpeed === 0) {
          if (sess) sess.autoScrollRAF = null;
          return;
        }
        const dtFactor = Math.min(
          2.2,
          Math.max(0.25, (ts - sess.autoScrollLastTs) / 16.667),
        );
        sess.autoScrollLastTs = ts;
        const scrolled = scrollByY(
          sess.scroller,
          sess.autoScrollSpeed * dtFactor,
        );
        if (scrolled) {
          sess.boxesDirty = true;
          applyLift(sess);
          checkReorder(sess);
        }
        sess.autoScrollRAF = requestAnimationFrame(step);
      };
      s.autoScrollRAF = requestAnimationFrame(step);
    }
  }

  function onUp(event: PointerEvent) {
    const s = session.current;
    if (!s || event.pointerId !== s.pointerId) return;

    activeTeardown.current?.();
    activeTeardown.current = null;
    if (s.moveRAF !== null) cancelAnimationFrame(s.moveRAF);
    if (s.reacquireRAF !== null) cancelAnimationFrame(s.reacquireRAF);
    if (s.autoScrollRAF !== null) cancelAnimationFrame(s.autoScrollRAF);

    const cancelled = event.type === "pointercancel";
    const finalOrder = previewOrder.value ?? s.initialOrder;
    const moved = !cancelled &&
      finalOrder.join("|") !== s.initialOrder.join("|");
    const { id, cellEl, container } = s;
    session.current = null;

    // Capture every card at its visual position (lifted card included), clear
    // the inline drag transform, hand rendering back to data, then FLIP home.
    const before = captureRects(container);
    cellEl.style.transition = "none";
    cellEl.style.transform = "";
    batch(() => {
      draggingId.value = null;
      previewOrder.value = null;
      if (moved) onReorder(finalOrder);
    });
    if (moved) {
      hapticSnap();
      soundSettle();
    }

    settlingId.value = id;
    settleEl.current = cellEl;
    scheduleRAF(() => {
      flip(container, before, null, DROP_EASE, DROP_MS);
    });
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      if (settlingId.value === id) settlingId.value = null;
      cellEl.style.zIndex = "";
      cellEl.style.transition = "";
      cellEl.style.willChange = "";
      const live = container.querySelector<HTMLElement>(cardQuery(id));
      if (live) {
        live.style.zIndex = "";
        live.style.transition = "";
        live.style.willChange = "";
      }
      if (settleEl.current === cellEl) settleEl.current = null;
    }, SETTLE_MS);
  }

  // Drags and FLIP cleanups never survive unmount.
  useEffect(() => {
    return () => {
      cancelTouchPending();
      const s = session.current;
      if (s?.moveRAF != null) cancelAnimationFrame(s.moveRAF);
      if (s?.reacquireRAF != null) cancelAnimationFrame(s.reacquireRAF);
      if (s?.autoScrollRAF != null) cancelAnimationFrame(s.autoScrollRAF);
      for (const rafId of pendingRAFs.current) cancelAnimationFrame(rafId);
      pendingRAFs.current.clear();
      activeTeardown.current?.();
      activeTeardown.current = null;
      cancelPendingSettle();
      clearAllFlipCleanups();
      session.current = null;
    };
  }, []);

  // --- entry points -------------------------------------------------------

  /** Mouse/pen drag immediately from a card header; touch begins after a 220ms hold
   * so vertical scrolling on card headers stays native and unhindered. */
  function onCellPointerDown(event: PointerEvent, id: string) {
    if (session.current) return;
    const target = event.target as HTMLElement;
    if (!target.closest(".dashboard-card-header")) return;
    if (
      target.closest(
        "button, a, input, textarea, select, [contenteditable=true], [data-no-drag]",
      )
    ) {
      return;
    }
    const cellEl = (event.currentTarget as HTMLElement).closest<HTMLElement>(
      cellSelector,
    );
    if (!cellEl) return;

    cancelTouchPending();
    if (event.pointerType === "touch") {
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      let lastX = startX;
      let lastY = startY;

      const onPendingMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (dx * dx + dy * dy > 64) {
          cancelTouchPending();
          return;
        }
        lastX = moveEvent.clientX;
        lastY = moveEvent.clientY;
      };
      const onPendingEnd = (endEvent: Event) => {
        if (
          "pointerId" in endEvent &&
          (endEvent as PointerEvent).pointerId !== pointerId
        ) {
          return;
        }
        cancelTouchPending();
      };

      globalThis.addEventListener("pointermove", onPendingMove, {
        passive: true,
      });
      globalThis.addEventListener("pointerup", onPendingEnd);
      globalThis.addEventListener("pointercancel", onPendingEnd);
      globalThis.addEventListener("blur", onPendingEnd);

      const teardown = () => {
        globalThis.removeEventListener("pointermove", onPendingMove);
        globalThis.removeEventListener("pointerup", onPendingEnd);
        globalThis.removeEventListener("pointercancel", onPendingEnd);
        globalThis.removeEventListener("blur", onPendingEnd);
      };

      const timer = setTimeout(() => {
        touchPending.current = null;
        teardown();
        if (session.current || !cellEl.isConnected) return;
        beginDrag(
          id,
          {
            pointerId,
            pointerType: "touch",
            clientX: lastX,
            clientY: lastY,
          } as PointerEvent,
          cellEl,
        );
      }, 220);

      touchPending.current = { timer, teardown };
      return;
    }

    if (event.button !== 0) return;
    event.preventDefault();
    beginDrag(id, event, cellEl);
  }

  /** Arrow keys on the header size button nudge the card one slot through visual order. */
  function onGripKeyDown(event: KeyboardEvent, id: string) {
    const delta = event.key === "ArrowLeft" || event.key === "ArrowUp"
      ? -1
      : event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : 0;
    if (!delta || session.current) return;
    event.preventDefault();
    const container = (event.currentTarget as HTMLElement).closest<HTMLElement>(
      containerSelector,
    );
    const ids = container ? visualCellIds(container) : cellIds();
    const from = ids.indexOf(id);
    const next = reorderIds(ids, id, from + delta);
    if (!next) return;

    const before = container ? captureRects(container) : null;
    onReorder(next);
    hapticTap();
    if (container && before) {
      scheduleRAF(() => {
        flip(container, before, null, FLIP_EASE, FLIP_MS);
        container.querySelector<HTMLElement>(`${cardQuery(id)} .card-size-btn`)
          ?.focus();
      });
    }
  }

  /** Run a state change (resize, toggle, reset) with the board FLIP-gliding
   * to its new packing — same spring as a drop. */
  function animateReflow(container: HTMLElement, mutate: () => void) {
    const before = captureRects(container);
    mutate();
    scheduleRAF(() => flip(container, before, null, DROP_EASE, DROP_MS));
  }

  return {
    draggingId,
    settlingId,
    previewOrder,
    onCellPointerDown,
    onGripKeyDown,
    animateReflow,
  };
}
