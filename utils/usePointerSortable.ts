/**
 * usePointerSortable — pointer-based drag-to-reorder for vertical lists.
 *
 * One Pointer Events codepath for mouse + touch + pen:
 *   - dedicated handle (`.drag-handle`): drags IMMEDIATELY on mouse, pen, AND
 *     touch (the handle carries `touch-action: none`)
 *   - row body on touch: long-press (220ms) to grab so vertical scrolling stays
 *     native (`touch-action: pan-y`), with a 10px move tolerance to bail into
 *     scrolling cleanly; skips interactive controls inside the row
 *   - scroll-space rebasing (`homeDocTop`): lifted rows stay glued under the
 *     pointer across sibling swaps AND auto-scroll (never double-jumping)
 *   - pre-paint `useLayoutEffect` FLIP + true mid-flight retargeting via
 *     `sortableCore`: zero 1-frame teleport flickers and zero per-frame layout
 *     thrashing (cached sibling midpoints + cached scroll bounds)
 *   - non-passive `touchmove` lock during active drag so iOS/iPadOS Safari never
 *     hijacks an active reorder into a page scroll
 */

import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { batch, useSignal } from "@preact/signals";
import { hapticSnap, hapticTap } from "./haptics.ts";
import { soundLift, soundSlide } from "./sound.ts";
import {
  captureElementRects,
  computeAutoScrollSpeed,
  FlipController,
  getScrollTop,
  measureScrollBounds,
  nearestScroller,
  prefersReducedMotion,
  type RectSnapshot,
  type ScrollBounds,
  scrollByY,
} from "./sortableCore.ts";

const LONG_PRESS_MS = 220;
const CANCEL_MOVE_PX = 10;
const AUTO_SCROLL_CFG = {
  edgeZonePx: 64,
  minSpeedPx: 3.5,
  maxSpeedPx: 14,
};
const FLIP_MS = 250;
const DROP_MS = 310;
const FLIP_EASE = `transform ${FLIP_MS}ms cubic-bezier(0.2, 0.9, 0.3, 1)`;
const DROP_EASE = `transform ${DROP_MS}ms cubic-bezier(0.22, 1.14, 0.36, 1)`;

interface SortableOptions {
  /** Stable ids in current visual order (the reorderable subset). */
  orderedIds: () => string[];
  /** Called with the new id order once a drag commits to a new position. */
  onReorder: (ids: string[]) => void;
  rowSelector?: string;
}

interface RowMidpoint {
  id: string;
  midY: number;
}

interface ListDragSession {
  id: string;
  pointerId: number;
  clientY: number;
  grabOffsetY: number;
  homeDocTop: number;
  rowEl: HTMLElement;
  container: HTMLElement;
  scroller: HTMLElement | null;
  scrollBounds: ScrollBounds;
  fromIndex: number;
  currentIndex: number;
  otherMids: RowMidpoint[];
  midsDirty: boolean;
  moveRAF: number | null;
  autoScrollRAF: number | null;
  autoScrollLastTs: number;
  autoScrollSpeed: number;
}

export function usePointerSortable(options: SortableOptions) {
  const { orderedIds, onReorder, rowSelector = "[data-sortable-id]" } = options;

  const draggingId = useSignal<string | null>(null);
  const settlingId = useSignal<string | null>(null);
  const previewOrder = useSignal<string[] | null>(null);
  const flipTick = useSignal(0);

  const session = useRef<ListDragSession | null>(null);
  const pending = useRef<
    {
      pointerId: number;
      startX: number;
      startY: number;
      lastY: number;
      timer: ReturnType<typeof setTimeout>;
    } | null
  >(null);

  const activeTeardown = useRef<(() => void) | null>(null);
  const pendingTeardown = useRef<(() => void) | null>(null);
  const pendingCommit = useRef<(() => void) | null>(null);
  const settleFallback = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleRowEl = useRef<HTMLElement | null>(null);
  const pendingRAFs = useRef<Set<number>>(new Set());
  const flipCtrl = useRef<FlipController>(new FlipController());

  // Subscribe the host component to `flipTick` so `useLayoutEffect` runs
  // synchronously after Preact patches the DOM — strictly BEFORE paint.
  const tick = flipTick.value;
  useLayoutEffect(() => {
    const task = pendingCommit.current;
    if (!task) return;
    pendingCommit.current = null;
    task();
  }, [tick]);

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
    const el = settleRowEl.current;
    settleRowEl.current = null;
    if (el) {
      flipCtrl.current.clear(el);
      el.style.zIndex = "";
      el.style.transition = "";
      el.style.transform = "";
      el.style.willChange = "";
    }
    settlingId.value = null;
  }

  function rowQuery(id: string): string {
    return `[data-sortable-id="${CSS.escape(id)}"]`;
  }

  function rows(container: HTMLElement): HTMLElement[] {
    return Array.from(
      container.querySelectorAll<HTMLElement>(rowSelector),
    ).filter((el) => el.dataset.sortableId);
  }

  function getRowId(el: HTMLElement): string | undefined {
    return el.dataset.sortableId;
  }

  function buildMidsFromRects(
    rects: Map<string, RectSnapshot>,
    skipId: string,
  ): RowMidpoint[] {
    const mids: RowMidpoint[] = [];
    for (const [id, r] of rects) {
      if (id === skipId) continue;
      mids.push({ id, midY: r.top + r.height / 2 });
    }
    mids.sort((a, b) => a.midY - b.midY);
    return mids;
  }

  function refreshOtherMids(s: ListDragSession) {
    const mids: RowMidpoint[] = [];
    for (const el of rows(s.container)) {
      const id = el.dataset.sortableId!;
      if (id === s.id) continue;
      const r = el.getBoundingClientRect();
      mids.push({ id, midY: r.top + r.height / 2 });
    }
    s.otherMids = mids;
    s.midsDirty = false;
  }

  function applyLift(s: ListDragSession) {
    const curHomeTop = s.homeDocTop - getScrollTop(s.scroller);
    const ty = (s.clientY - s.grabOffsetY) - curHomeTop;
    const scale = prefersReducedMotion() ? "" : " scale(1.02)";
    s.rowEl.style.transition = "none";
    s.rowEl.style.transform = `translate3d(0, ${ty}px, 0)${scale}`;
  }

  function rebase(s: ListDragSession) {
    s.rowEl.style.transition = "none";
    s.rowEl.style.transform = "";
    const home = s.rowEl.getBoundingClientRect();
    s.homeDocTop = home.top + getScrollTop(s.scroller);
  }

  function checkReorder(s: ListDragSession) {
    if (s.midsDirty) refreshOtherMids(s);

    let targetAmongOthers = s.otherMids.length;
    for (let i = 0; i < s.otherMids.length; i++) {
      if (s.clientY < s.otherMids[i].midY) {
        targetAmongOthers = i;
        break;
      }
    }

    if (targetAmongOthers !== s.currentIndex) {
      const before = captureElementRects(rows(s.container), getRowId);
      const current = previewOrder.value ?? orderedIds();
      const without = current.filter((id) => id !== s.id);
      without.splice(targetAmongOthers, 0, s.id);
      s.currentIndex = targetAmongOthers;
      s.midsDirty = true;
      hapticTap();
      soundSlide();

      pendingCommit.current = () => {
        const sess = session.current;
        if (!sess || sess.id !== s.id) return;
        const fresh = sess.container.querySelector<HTMLElement>(
          rowQuery(sess.id),
        );
        if (fresh && fresh !== sess.rowEl) {
          sess.rowEl = fresh;
          sess.rowEl.style.zIndex = "34";
          sess.rowEl.style.willChange = "transform";
        }
        rebase(sess);
        flipCtrl.current.play({
          container: sess.container,
          elements: rows(sess.container),
          getId: getRowId,
          before,
          skipId: sess.id,
          ease: FLIP_EASE,
          durationMs: FLIP_MS,
          isActivelyDragged: (el) => session.current?.rowEl === el,
          onRestingRects: (resting) => {
            sess.otherMids = buildMidsFromRects(resting, sess.id);
            sess.midsDirty = false;
          },
        });
        applyLift(sess);
      };

      batch(() => {
        previewOrder.value = without;
        flipTick.value++;
      });
    }
  }

  function beginDrag(
    id: string,
    pointerId: number,
    clientY: number,
    rowEl: HTMLElement,
  ) {
    if (session.current) return;
    const container = rowEl.parentElement;
    if (!container) return;
    const ids = orderedIds();
    const fromIndex = ids.indexOf(id);
    if (fromIndex < 0) return;

    cancelPendingSettle();
    flipCtrl.current.clear(rowEl);

    const scroller = nearestScroller(rowEl);
    const rect = rowEl.getBoundingClientRect();
    const s: ListDragSession = {
      id,
      pointerId,
      clientY,
      grabOffsetY: clientY - rect.top,
      homeDocTop: rect.top + getScrollTop(scroller),
      rowEl,
      container,
      scroller,
      scrollBounds: measureScrollBounds(scroller),
      fromIndex,
      currentIndex: fromIndex,
      otherMids: [],
      midsDirty: true,
      moveRAF: null,
      autoScrollRAF: null,
      autoScrollLastTs: 0,
      autoScrollSpeed: 0,
    };
    session.current = s;

    document.documentElement.classList.add("is-board-dragging");
    rowEl.style.zIndex = "34";
    rowEl.style.willChange = "transform";
    try {
      rowEl.setPointerCapture(pointerId);
    } catch {
      // Synthetic/touch-timer starts may not hold an active capturable pointer.
    }
    applyLift(s);

    batch(() => {
      previewOrder.value = [...ids];
      draggingId.value = id;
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
      sess.midsDirty = true;
      applyLift(sess);
      checkReorder(sess);
    };
    const onResizeSync = () => {
      const sess = session.current;
      if (!sess) return;
      sess.scrollBounds = measureScrollBounds(sess.scroller);
      sess.midsDirty = true;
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
        if (rowEl.hasPointerCapture(pointerId)) {
          rowEl.releasePointerCapture(pointerId);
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

    s.clientY = event.clientY;
    if (s.moveRAF === null) {
      s.moveRAF = scheduleRAF(() => {
        const sess = session.current;
        if (!sess) return;
        sess.moveRAF = null;
        // Strict Read -> Write order: refresh cached row midpoints BEFORE write.
        if (sess.midsDirty) refreshOtherMids(sess);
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
          sess.midsDirty = true;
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
    if (s.autoScrollRAF !== null) cancelAnimationFrame(s.autoScrollRAF);

    const cancelled = event.type === "pointercancel";
    const committed = !cancelled && s.currentIndex !== s.fromIndex;
    const finalOrder = previewOrder.value ?? orderedIds();
    const { id, rowEl, container } = s;
    session.current = null;

    const before = captureElementRects(rows(container), getRowId);

    const finishSettle = () => {
      if (settleFallback.current !== null) {
        clearTimeout(settleFallback.current);
        settleFallback.current = null;
      }
      if (settlingId.value === id) settlingId.value = null;
      rowEl.style.zIndex = "";
      rowEl.style.transition = "";
      rowEl.style.transform = "";
      rowEl.style.willChange = "";
      const live = container.querySelector<HTMLElement>(rowQuery(id));
      if (live && live !== rowEl) {
        live.style.zIndex = "";
        live.style.transition = "";
        live.style.transform = "";
        live.style.willChange = "";
      }
      if (settleRowEl.current === rowEl) settleRowEl.current = null;
    };

    if (committed) {
      hapticSnap();
    }
    settleRowEl.current = rowEl;

    pendingCommit.current = () => {
      flipCtrl.current.play({
        container,
        elements: rows(container),
        getId: getRowId,
        before,
        skipId: null,
        ease: FLIP_EASE,
        durationMs: FLIP_MS,
        focalId: id,
        focalEase: DROP_EASE,
        focalDurationMs: DROP_MS,
        focalUseCenter: true,
        isActivelyDragged: (el) => session.current?.rowEl === el,
        onFocalSettled: finishSettle,
      });
    };

    settleFallback.current = setTimeout(finishSettle, DROP_MS + 160);

    batch(() => {
      draggingId.value = null;
      previewOrder.value = null;
      if (committed) {
        settlingId.value = id;
        onReorder(finalOrder);
      }
      flipTick.value++;
    });
  }

  // --- entry points -------------------------------------------------------

  /** Dedicated grip handle: drags immediately on mouse, pen, AND touch. */
  function onHandlePointerDown(event: PointerEvent, id: string) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (session.current) return;
    const rowEl = (event.currentTarget as HTMLElement).closest<HTMLElement>(
      rowSelector,
    );
    if (!rowEl) return;
    clearPending();
    event.preventDefault();
    event.stopPropagation();
    beginDrag(id, event.pointerId, event.clientY, rowEl);
  }

  /** Touch long-press anywhere on the non-interactive row body. */
  function onRowPointerDown(event: PointerEvent, id: string) {
    if (event.pointerType !== "touch" || session.current) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        "button, a, input, textarea, select, [contenteditable=true], .drag-handle",
      )
    ) {
      return;
    }
    const rowEl = (event.currentTarget as HTMLElement).closest<HTMLElement>(
      rowSelector,
    );
    if (!rowEl) return;

    clearPending();
    const timer = setTimeout(() => {
      const p = pending.current;
      if (!p) return;
      clearPending();
      beginDrag(id, p.pointerId, p.lastY, rowEl);
    }, LONG_PRESS_MS);

    pending.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastY: event.clientY,
      timer,
    };
    globalThis.addEventListener("pointermove", onPendingMove, {
      passive: true,
    });
    globalThis.addEventListener("pointerup", clearPending);
    globalThis.addEventListener("pointercancel", clearPending);
    pendingTeardown.current = () => {
      globalThis.removeEventListener("pointermove", onPendingMove);
      globalThis.removeEventListener("pointerup", clearPending);
      globalThis.removeEventListener("pointercancel", clearPending);
    };
  }

  function onPendingMove(event: PointerEvent) {
    const p = pending.current;
    if (!p || event.pointerId !== p.pointerId) return;
    p.lastY = event.clientY;
    if (
      Math.abs(event.clientX - p.startX) > CANCEL_MOVE_PX ||
      Math.abs(event.clientY - p.startY) > CANCEL_MOVE_PX
    ) {
      clearPending();
    }
  }

  function clearPending() {
    const p = pending.current;
    if (p) clearTimeout(p.timer);
    pending.current = null;
    pendingTeardown.current?.();
    pendingTeardown.current = null;
  }

  useEffect(() => {
    return () => {
      const s = session.current;
      if (s?.moveRAF != null) cancelAnimationFrame(s.moveRAF);
      if (s?.autoScrollRAF != null) cancelAnimationFrame(s.autoScrollRAF);
      for (const rafId of pendingRAFs.current) cancelAnimationFrame(rafId);
      pendingRAFs.current.clear();
      pendingCommit.current = null;
      activeTeardown.current?.();
      activeTeardown.current = null;
      clearPending();
      cancelPendingSettle();
      flipCtrl.current.clearAll();
      session.current = null;
    };
  }, []);

  return {
    draggingId,
    settlingId,
    previewOrder,
    onHandlePointerDown,
    onRowPointerDown,
  };
}
