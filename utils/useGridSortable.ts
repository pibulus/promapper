/**
 * useGridSortable — tactile pointer drag-to-rearrange + FLIP reflow for the
 * modular dashboard grid.
 *
 * Architecture:
 *   - Outer `.board-cell` owns CSS Grid placement & renders the warm dashed
 *     drop-slot socket (`::before`) while `.is-lifting`.
 *   - Inner `.board-cell__lift` owns the 120Hz pointer-follow `translate3d`
 *     plus smooth independent CSS `scale` and velocity-damped `rotate`
 *     (`--drag-tilt`), so pickup lift, velocity lean, and drop settle ease
 *     fluidly in lockstep with zero corner-drift or transform-origin jump.
 *   - Pre-paint `useLayoutEffect` FLIP commits via `sortableCore`: zero
 *     1-frame teleport flickers and true mid-flight retargeting on fast drags.
 *   - 5px mouse/pen drag threshold + `setPointerCapture`: plain header clicks
 *     are 100% inert (no spurious 4-card layout explosions).
 *   - Touch 220ms hold with `.is-press-charging` visual squeeze + 8px scroll
 *     cancel + non-passive `touchmove` lock.
 */

import { batch, useSignal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import {
  type GridHitBox,
  reorderIds,
  resolveGridDropTarget,
  sortIdsByCssOrder,
} from "./boardLayout.ts";
import { hapticSnap, hapticTap } from "./haptics.ts";
import { soundLift, soundSettle, soundTick } from "./sound.ts";
import {
  captureElementRects,
  computeAutoScrollSpeed,
  FlipController,
  getScrollLeft,
  getScrollTop,
  measureScrollBounds,
  nearestScroller,
  prefersReducedMotion,
  type RectSnapshot,
  type ScrollBounds,
  scrollByY,
} from "./sortableCore.ts";

const AUTO_SCROLL_CFG = {
  edgeZonePx: 68,
  minSpeedPx: 4,
  maxSpeedPx: 18,
};
const MOUSE_DRAG_THRESHOLD_PX = 5;
const TOUCH_HOLD_MS = 220;
const TOUCH_CANCEL_DIST_SQ = 64; // 8px Euclidean
const FLIP_MS = 280;
const DROP_MS = 340;
const REFLOW_MS = 320;
/** Minimum beat between consecutive reorders so dense repacking settles cleanly. */
const REORDER_COOLDOWN_MS = 120;
/** Pointer travel required before reversing a swap that just occurred. */
const SWAP_HYSTERESIS_PX = 28;
const MAX_TILT_DEG = 1.6;

const FLIP_EASE = `transform ${FLIP_MS}ms cubic-bezier(0.2, 0.9, 0.3, 1)`;
const DROP_EASE = `transform ${DROP_MS}ms cubic-bezier(0.22, 1.14, 0.36, 1)`;
const REFLOW_EASE = `transform ${REFLOW_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;

interface GridSortableOptions {
  /** Stable card ids in current DOM order (the reorderable set). */
  cellIds: () => string[];
  /** Called with the new card-id order once a drag/nudge commits. */
  onReorder: (ids: string[]) => void;
  cellSelector?: string;
  /** The grid that owns every card. */
  containerSelector?: string;
}

interface DragSession {
  id: string;
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
  prevClientX: number;
  tiltDeg: number;
  cellEl: HTMLElement;
  liftEl: HTMLElement;
  container: HTMLElement;
  scroller: HTMLElement | null;
  scrollBounds: ScrollBounds;
  initialOrder: string[];
  // Grab anchor inside the lifted card (px and horizontal ratio for width swaps).
  grabOffsetX: number;
  grabOffsetY: number;
  grabRatioX: number;
  grabWidth: number;
  // Untransformed layout position of the lifted cell in scroller-content space.
  homeDocLeft: number;
  homeDocTop: number;
  homeWidth: number;
  homeHeight: number;
  currentIndex: number;
  lastReorderAt: number;
  lastSwappedWithId: string | null;
  lastSwapFromIndex: number;
  lastSwapX: number;
  lastSwapY: number;
  // Cached resting bounding boxes of non-dragged siblings.
  otherBoxes: GridHitBox[];
  boxesDirty: boolean;
  moveRAF: number | null;
  tiltDecayRAF: number | null;
  autoScrollRAF: number | null;
  autoScrollLastTs: number;
  autoScrollSpeed: number;
}

interface PendingGesture {
  timer: ReturnType<typeof setTimeout> | null;
  cellEl: HTMLElement;
  teardown: () => void;
}

function liftElOf(cellEl: HTMLElement): HTMLElement {
  return cellEl.querySelector<HTMLElement>(":scope > .board-cell__lift") ??
    cellEl;
}

/** Resolve previous rect when `notes` and `takes` pair into `notes+takes` or split apart. */
function resolvePairedBefore(
  id: string,
  before: Map<string, RectSnapshot>,
): RectSnapshot | undefined {
  if (id.includes("+")) {
    for (const part of id.split("+")) {
      const match = before.get(part);
      if (match) return match;
    }
    return undefined;
  }
  for (const [prevId, rect] of before) {
    if (prevId.includes("+") && prevId.split("+").includes(id)) {
      return rect;
    }
  }
  return undefined;
}

/** Trigger a one-shot CSS class animation and auto-clean it once finished. */
function playOneShotClass(el: HTMLElement, className: string, ms: number) {
  el.classList.remove(className);
  void el.offsetWidth;
  el.classList.add(className);
  const cleanup = () => {
    el.classList.remove(className);
    el.removeEventListener("animationend", onEnd);
    clearTimeout(timer);
  };
  const onEnd = (e: AnimationEvent) => {
    if (e.target === el) cleanup();
  };
  const timer = setTimeout(cleanup, ms + 80);
  el.addEventListener("animationend", onEnd);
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
  const previewOrder = useSignal<string[] | null>(null);
  const flipTick = useSignal(0);

  const session = useRef<DragSession | null>(null);
  const activeTeardown = useRef<(() => void) | null>(null);
  const pendingCommit = useRef<(() => void) | null>(null);
  const settleFallback = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleLiftEl = useRef<HTMLElement | null>(null);
  const pendingRAFs = useRef<Set<number>>(new Set());
  const flipCtrl = useRef<FlipController>(new FlipController());
  const pendingGesture = useRef<PendingGesture | null>(null);

  // Subscribe the host island to `flipTick` so `useLayoutEffect` runs
  // synchronously after Preact patches the DOM — strictly BEFORE paint.
  const tick = flipTick.value;
  useLayoutEffect(() => {
    const task = pendingCommit.current;
    if (!task) return;
    pendingCommit.current = null;
    task();
  }, [tick]);

  function cancelPendingGesture() {
    const p = pendingGesture.current;
    if (!p) return;
    if (p.timer !== null) clearTimeout(p.timer);
    p.cellEl.classList.remove("is-press-charging");
    p.teardown();
    pendingGesture.current = null;
  }

  function scheduleRAF(fn: () => void): number {
    const id = requestAnimationFrame(() => {
      pendingRAFs.current.delete(id);
      fn();
    });
    pendingRAFs.current.add(id);
    return id;
  }

  function cancelPendingSettle() {
    if (settleFallback.current !== null) {
      clearTimeout(settleFallback.current);
      settleFallback.current = null;
    }
    if (settleLiftEl.current) {
      flipCtrl.current.clear(settleLiftEl.current);
      settleLiftEl.current.style.transition = "";
      settleLiftEl.current.style.transform = "";
      settleLiftEl.current.style.willChange = "";
      settleLiftEl.current.style.removeProperty("--drag-tilt");
      settleLiftEl.current = null;
    }
    settlingId.value = null;
  }

  function cardQuery(id: string): string {
    return `[data-cell-id="${CSS.escape(id)}"]`;
  }

  /** Reorderable board cells (excluding the fixed bottom shelf). */
  function cells(container: HTMLElement): HTMLElement[] {
    return Array.from(
      container.querySelectorAll<HTMLElement>(cellSelector),
    ).filter((el) => el.dataset.cellId && el.dataset.cellId !== "__shelf__");
  }

  /** All grid items that should FLIP-glide on reflow (cards + bottom shelf). */
  function reflowItems(container: HTMLElement): HTMLElement[] {
    return Array.from(
      container.querySelectorAll<HTMLElement>(cellSelector),
    ).filter((el) => Boolean(el.dataset.cellId));
  }

  function getCellId(el: HTMLElement): string | undefined {
    return el.dataset.cellId;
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

  function boxesFromResting(
    resting: Map<string, RectSnapshot>,
    skipId: string,
  ): GridHitBox[] {
    const boxes: GridHitBox[] = [];
    for (const [cid, r] of resting) {
      if (cid === skipId || cid === "__shelf__") continue;
      boxes.push({
        id: cid,
        left: r.left,
        right: r.left + r.width,
        top: r.top,
        bottom: r.top + r.height,
      });
    }
    return boxes;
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

    // Outer `.board-cell` stays stationary in the grid (rendering the dashed
    // drop socket); inner `.board-cell__lift` tracks the pointer at 120Hz via
    // `transform` while CSS eases independent `scale` & `rotate(--drag-tilt)`.
    s.liftEl.style.transition =
      "scale 190ms cubic-bezier(0.22, 1, 0.36, 1), rotate 140ms ease-out";
    s.liftEl.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
    if (!prefersReducedMotion()) {
      s.liftEl.style.setProperty("--drag-tilt", `${s.tiltDeg.toFixed(2)}deg`);
    }
  }

  /** Smoothly decay horizontal velocity tilt back to 0° when the pointer pauses. */
  function scheduleTiltDecay(s: DragSession) {
    if (prefersReducedMotion() || s.tiltDecayRAF !== null) return;
    const decay = () => {
      const sess = session.current;
      if (!sess) return;
      sess.tiltDeg *= 0.82;
      if (Math.abs(sess.tiltDeg) < 0.04) {
        sess.tiltDeg = 0;
        sess.tiltDecayRAF = null;
        sess.liftEl.style.setProperty("--drag-tilt", "0deg");
        return;
      }
      sess.liftEl.style.setProperty(
        "--drag-tilt",
        `${sess.tiltDeg.toFixed(2)}deg`,
      );
      sess.tiltDecayRAF = requestAnimationFrame(decay);
    };
    s.tiltDecayRAF = requestAnimationFrame(decay);
  }

  /** Read the lifted cell's untransformed home slot in scroller-content space.
   * Because `.board-cell` itself never receives a drag transform (only
   * `.board-cell__lift` does), reading `cellEl` needs zero transform clearing. */
  function rebase(s: DragSession) {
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

    // Anti-oscillation exit lock: after dense re-packing shifts cards, block
    // immediate bounce-backs (either with the same card OR back to the slot
    // we just vacated via a 3-card dense carousel) until the pointer travels
    // deliberately past SWAP_HYSTERESIS_PX.
    const isReverseBounce =
      (hit.targetId !== null && hit.targetId === s.lastSwappedWithId) ||
      hit.targetIndex === s.lastSwapFromIndex;
    if (isReverseBounce) {
      const movedDist = Math.hypot(
        s.clientX - s.lastSwapX,
        s.clientY - s.lastSwapY,
      );
      if (movedDist < SWAP_HYSTERESIS_PX) return;
    }

    const next = reorderIds(current, s.id, hit.targetIndex);
    if (!next) return;

    const before = captureElementRects(reflowItems(s.container), getCellId);
    const prevIndex = s.currentIndex;
    s.currentIndex = hit.targetIndex;
    s.lastReorderAt = now;
    s.lastSwappedWithId = hit.targetId;
    s.lastSwapFromIndex = prevIndex;
    s.lastSwapX = s.clientX;
    s.lastSwapY = s.clientY;
    s.boxesDirty = true;
    hapticTap();
    soundTick();

    pendingCommit.current = () => {
      const sess = session.current;
      if (!sess || sess.id !== s.id) return;
      const fresh = sess.container.querySelector<HTMLElement>(
        cardQuery(sess.id),
      );
      if (fresh && fresh !== sess.cellEl) {
        sess.cellEl = fresh;
        sess.liftEl = liftElOf(fresh);
        sess.liftEl.style.willChange = "transform";
      }
      rebase(sess);
      flipCtrl.current.play({
        container: sess.container,
        elements: reflowItems(sess.container),
        getId: getCellId,
        before,
        skipId: sess.id,
        ease: FLIP_EASE,
        durationMs: FLIP_MS,
        isActivelyDragged: (el) => session.current?.liftEl === el,
        onRestingRects: (resting) => {
          sess.otherBoxes = boxesFromResting(resting, sess.id);
          sess.boxesDirty = false;
        },
      });
      applyLift(sess);
    };

    batch(() => {
      previewOrder.value = next;
      flipTick.value++;
    });
  }

  function beginDrag(
    id: string,
    pointerId: number,
    pointerType: string,
    clientX: number,
    clientY: number,
    cellEl: HTMLElement,
  ) {
    if (session.current) return;
    const container = cellEl.closest<HTMLElement>(containerSelector);
    if (!container) return;

    cancelPendingSettle();
    const liftEl = liftElOf(cellEl);
    flipCtrl.current.clear(cellEl);
    flipCtrl.current.clear(liftEl);

    const ids = visualCellIds(container);
    const fromIndex = ids.indexOf(id);
    if (fromIndex < 0) return;

    const scroller = nearestScroller(cellEl);
    const grabRect = cellEl.getBoundingClientRect();
    const grabOffsetX = clientX - grabRect.left;
    const grabOffsetY = clientY - grabRect.top;
    const grabRatioX = Math.max(
      0.05,
      Math.min(0.95, grabOffsetX / Math.max(1, grabRect.width)),
    );
    const before = captureElementRects(reflowItems(container), getCellId);

    const s: DragSession = {
      id,
      pointerId,
      pointerType,
      clientX,
      clientY,
      prevClientX: clientX,
      tiltDeg: 0,
      cellEl,
      liftEl,
      container,
      scroller,
      scrollBounds: measureScrollBounds(scroller),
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
      lastSwapFromIndex: -1,
      lastSwapX: clientX,
      lastSwapY: clientY,
      otherBoxes: [],
      boxesDirty: true,
      moveRAF: null,
      tiltDecayRAF: null,
      autoScrollRAF: null,
      autoScrollLastTs: 0,
      autoScrollSpeed: 0,
    };
    session.current = s;

    document.documentElement.classList.add("is-board-dragging");
    liftEl.style.willChange = "transform";

    // Capture pointer when available so fast sweeps outside the viewport
    // never lose the drag session.
    try {
      cellEl.setPointerCapture(pointerId);
    } catch {
      // Synthetic/touch-timer starts may not hold an active capturable pointer.
    }

    pendingCommit.current = () => {
      const sess = session.current;
      if (!sess || sess.id !== id) return;
      const fresh = sess.container.querySelector<HTMLElement>(cardQuery(id));
      if (fresh) {
        sess.cellEl = fresh;
        sess.liftEl = liftElOf(fresh);
      }
      sess.liftEl.style.willChange = "transform";
      rebase(sess);
      flipCtrl.current.play({
        container: sess.container,
        elements: reflowItems(sess.container),
        getId: getCellId,
        before,
        skipId: id,
        ease: FLIP_EASE,
        durationMs: FLIP_MS,
        isActivelyDragged: (el) => session.current?.liftEl === el,
        onRestingRects: (resting) => {
          sess.otherBoxes = boxesFromResting(resting, id);
          sess.boxesDirty = false;
        },
      });
      applyLift(sess);
    };

    batch(() => {
      previewOrder.value = [...ids];
      draggingId.value = id;
      flipTick.value++;
    });
    hapticTap();
    soundLift();

    const scrollTarget: EventTarget = scroller ?? globalThis;
    const onTouchMoveLock = (e: TouchEvent) => {
      if (session.current && e.cancelable) e.preventDefault();
    };
    const onScrollSync = () => {
      const sess = session.current;
      if (!sess) return;
      sess.boxesDirty = true;
      applyLift(sess);
      checkReorder(sess);
    };
    const onResizeSync = () => {
      const sess = session.current;
      if (!sess) return;
      sess.scrollBounds = measureScrollBounds(sess.scroller);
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
      try {
        if (cellEl.hasPointerCapture(pointerId)) {
          cellEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if element detached or capture already released.
      }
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

        // Compute damped horizontal velocity tilt (±1.6° max).
        const vx = sess.clientX - sess.prevClientX;
        sess.prevClientX = sess.clientX;
        const targetTilt = Math.max(
          -MAX_TILT_DEG,
          Math.min(MAX_TILT_DEG, vx * 0.12),
        );
        sess.tiltDeg = sess.tiltDeg * 0.55 + targetTilt * 0.45;
        scheduleTiltDecay(sess);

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
    const speed = computeAutoScrollSpeed(
      clientY,
      s.scrollBounds,
      AUTO_SCROLL_CFG,
    );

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
    if (s.tiltDecayRAF !== null) cancelAnimationFrame(s.tiltDecayRAF);
    if (s.autoScrollRAF !== null) cancelAnimationFrame(s.autoScrollRAF);

    const cancelled = event.type === "pointercancel";
    const finalOrder = previewOrder.value ?? s.initialOrder;
    const moved = !cancelled &&
      finalOrder.join("|") !== s.initialOrder.join("|");
    const { id, liftEl, container } = s;
    session.current = null;

    // Capture every item at its visual position (lifted card reads `.board-cell__lift`,
    // siblings + shelf read `.board-cell`), then hand rendering back to data and
    // run pre-paint FLIP so there is ZERO 1-frame snap or corner drift.
    const before = captureElementRects(
      reflowItems(container),
      getCellId,
      (el, cid) => (cid === id ? liftElOf(el) : el),
    );

    const finishSettle = () => {
      if (settleFallback.current !== null) {
        clearTimeout(settleFallback.current);
        settleFallback.current = null;
      }
      if (settlingId.value === id) settlingId.value = null;
      liftEl.style.transition = "";
      liftEl.style.willChange = "";
      liftEl.style.removeProperty("--drag-tilt");
      const live = container.querySelector<HTMLElement>(cardQuery(id));
      if (live) {
        const liveLift = liftElOf(live);
        liveLift.style.transition = "";
        liveLift.style.willChange = "";
        liveLift.style.removeProperty("--drag-tilt");
      }
      if (settleLiftEl.current === liftEl) settleLiftEl.current = null;
    };

    if (moved) {
      hapticSnap();
      soundSettle();
    }

    settleLiftEl.current = liftEl;

    pendingCommit.current = () => {
      const liveCell = container.querySelector<HTMLElement>(cardQuery(id));
      const liveLift = liveCell ? liftElOf(liveCell) : liftEl;
      liveLift.style.removeProperty("--drag-tilt");

      flipCtrl.current.play({
        container,
        elements: reflowItems(container),
        getId: getCellId,
        before,
        skipId: null,
        ease: FLIP_EASE,
        durationMs: FLIP_MS,
        focalId: id,
        focalEase:
          `${DROP_EASE}, scale 260ms cubic-bezier(0.22, 1, 0.36, 1), rotate 240ms cubic-bezier(0.22, 1, 0.36, 1)`,
        focalDurationMs: DROP_MS,
        focalUseCenter: true,
        targetOf: (el, cid) => (cid === id ? liftElOf(el) : el),
        isActivelyDragged: (el) => session.current?.liftEl === el,
        onFocalSettled: finishSettle,
      });
    };

    settleFallback.current = setTimeout(finishSettle, DROP_MS + 160);

    batch(() => {
      draggingId.value = null;
      previewOrder.value = null;
      settlingId.value = id;
      if (moved) onReorder(finalOrder);
      flipTick.value++;
    });
  }

  // Drags and FLIP cleanups never survive unmount.
  useEffect(() => {
    return () => {
      cancelPendingGesture();
      const s = session.current;
      if (s?.moveRAF != null) cancelAnimationFrame(s.moveRAF);
      if (s?.tiltDecayRAF != null) cancelAnimationFrame(s.tiltDecayRAF);
      if (s?.autoScrollRAF != null) cancelAnimationFrame(s.autoScrollRAF);
      for (const rafId of pendingRAFs.current) cancelAnimationFrame(rafId);
      pendingRAFs.current.clear();
      pendingCommit.current = null;
      activeTeardown.current?.();
      activeTeardown.current = null;
      cancelPendingSettle();
      flipCtrl.current.clearAll();
      session.current = null;
    };
  }, []);

  // --- entry points -------------------------------------------------------

  /** Mouse/pen drag begins after a 5px intentional pull (so plain clicks on
   * headers are 100% inert); touch begins after a 220ms hold with subtle
   * press-charge feedback so vertical scrolling stays native. */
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

    cancelPendingGesture();
    const pointerId = event.pointerId;
    const pointerType = event.pointerType;
    const startX = event.clientX;
    const startY = event.clientY;
    let lastX = startX;
    let lastY = startY;

    if (pointerType === "touch") {
      cellEl.classList.add("is-press-charging");

      const onPendingMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (dx * dx + dy * dy > TOUCH_CANCEL_DIST_SQ) {
          cancelPendingGesture();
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
        cancelPendingGesture();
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
        pendingGesture.current = null;
        cellEl.classList.remove("is-press-charging");
        teardown();
        if (session.current || !cellEl.isConnected) return;
        beginDrag(id, pointerId, "touch", lastX, lastY, cellEl);
      }, TOUCH_HOLD_MS);

      pendingGesture.current = { timer, cellEl, teardown };
      return;
    }

    // Mouse / pen: require 5px movement before promoting to an active drag.
    if (event.button !== 0) return;

    const onPendingMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (
        dx * dx + dy * dy < MOUSE_DRAG_THRESHOLD_PX * MOUSE_DRAG_THRESHOLD_PX
      ) {
        return;
      }
      cancelPendingGesture();
      if (!session.current && cellEl.isConnected) {
        beginDrag(
          id,
          pointerId,
          pointerType,
          moveEvent.clientX,
          moveEvent.clientY,
          cellEl,
        );
      }
    };
    const onPendingEnd = (endEvent: Event) => {
      if (
        "pointerId" in endEvent &&
        (endEvent as PointerEvent).pointerId !== pointerId
      ) {
        return;
      }
      cancelPendingGesture();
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

    pendingGesture.current = { timer: null, cellEl, teardown };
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

    const before = container
      ? captureElementRects(reflowItems(container), getCellId)
      : null;
    hapticTap();
    soundTick();

    if (container && before) {
      pendingCommit.current = () => {
        flipCtrl.current.play({
          container,
          elements: reflowItems(container),
          getId: getCellId,
          before,
          skipId: null,
          ease: FLIP_EASE,
          durationMs: FLIP_MS,
          isActivelyDragged: (el) => session.current?.liftEl === el,
        });
        container.querySelector<HTMLElement>(`${cardQuery(id)} .card-size-btn`)
          ?.focus();
      };
      batch(() => {
        onReorder(next);
        flipTick.value++;
      });
    } else {
      onReorder(next);
    }
  }

  /** Run a state change (resize, module add/hide, reset) with pre-paint FLIP
   * gliding across every card + the bottom shelf, subtle resize feedback on
   * size-changed cells, and one-shot entrance bloom on newly added cards. */
  function animateReflow(container: HTMLElement, mutate: () => void) {
    const before = captureElementRects(reflowItems(container), getCellId);
    pendingCommit.current = () => {
      flipCtrl.current.play({
        container,
        elements: reflowItems(container),
        getId: getCellId,
        before,
        skipId: null,
        ease: REFLOW_EASE,
        durationMs: REFLOW_MS,
        resolveBefore: resolvePairedBefore,
        isActivelyDragged: (el) => session.current?.liftEl === el,
        onEnter: (el, cid) => {
          if (cid === "__shelf__") return;
          playOneShotClass(liftElOf(el), "is-arriving", 340);
        },
        onSizeChange: (el, cid) => {
          if (cid === "__shelf__") return;
          playOneShotClass(liftElOf(el), "is-size-pulsing", 280);
        },
      });
    };
    batch(() => {
      mutate();
      flipTick.value++;
    });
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
