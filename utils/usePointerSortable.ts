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
 *   - non-passive `touchmove` lock during active drag so iOS/iPadOS Safari never
 *     hijacks an active reorder into a page scroll
 *   - falls back to `document.scrollingElement` when the list expands naturally
 *     on mobile (`overflow-y: visible`), with FPS-independent smooth auto-scroll
 *   - batched FLIP with `prefers-reduced-motion` support and clean inline style
 *     teardown on `transitionend` / unmount
 */

import { useEffect, useRef } from "preact/hooks";
import { batch, useSignal } from "@preact/signals";
import { hapticSnap, hapticTap } from "./haptics.ts";

const LONG_PRESS_MS = 220;
const CANCEL_MOVE_PX = 10;
const EDGE_ZONE_PX = 64;
const EDGE_MIN_SPEED_PX = 3.5;
const EDGE_MAX_SPEED_PX = 14;
const FLIP_MS = 260;
const DROP_MS = 300;
const SETTLE_MS = 320;
const FLIP_EASE = `transform ${FLIP_MS}ms cubic-bezier(0.16, 1, 0.3, 1)`;
const DROP_EASE = `transform ${DROP_MS}ms cubic-bezier(0.34, 1.56, 0.64, 1)`;

interface SortableOptions {
  /** Stable ids in current visual order (the reorderable subset). */
  orderedIds: () => string[];
  /** Called with the new id order once a drag commits to a new position. */
  onReorder: (ids: string[]) => void;
  rowSelector?: string;
}

interface ListDragSession {
  id: string;
  pointerId: number;
  clientY: number;
  grabOffsetY: number;
  homeDocTop: number;
  rowEl: HTMLElement;
  container: HTMLElement;
  scroller: HTMLElement | null; // null = page scrolls via scrollingElement
  fromIndex: number;
  currentIndex: number;
  moveRAF: number | null;
  reacquireRAF: number | null;
  autoScrollRAF: number | null;
  autoScrollLastTs: number;
  autoScrollSpeed: number;
}

function getScrollTop(scroller: HTMLElement | null): number {
  if (scroller) return scroller.scrollTop;
  return globalThis.scrollY ?? document.documentElement.scrollTop ?? 0;
}

function scrollByY(scroller: HTMLElement | null, delta: number): boolean {
  const el = scroller ?? document.scrollingElement;
  if (!el || delta === 0) return false;
  const prev = el.scrollTop;
  el.scrollTop = prev + delta;
  return el.scrollTop !== prev;
}

function scrollBounds(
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

export function usePointerSortable(options: SortableOptions) {
  const { orderedIds, onReorder, rowSelector = "[data-sortable-id]" } = options;

  const draggingId = useSignal<string | null>(null);
  const settlingId = useSignal<string | null>(null);
  const previewOrder = useSignal<string[] | null>(null);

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
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleRowEl = useRef<HTMLElement | null>(null);
  const pendingRAFs = useRef<Set<number>>(new Set());
  const flipCleanups = useRef<Map<HTMLElement, () => void>>(new Map());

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
    if (settleRowEl.current) {
      settleRowEl.current.style.zIndex = "";
      settleRowEl.current.style.transition = "";
      settleRowEl.current.style.transform = "";
      settleRowEl.current.style.willChange = "";
      settleRowEl.current = null;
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

  function rowQuery(id: string): string {
    return `[data-sortable-id="${CSS.escape(id)}"]`;
  }

  function rows(container: HTMLElement): HTMLElement[] {
    return Array.from(
      container.querySelectorAll<HTMLElement>(rowSelector),
    ).filter((el) => el.dataset.sortableId);
  }

  function captureTops(container: HTMLElement): Map<string, number> {
    const tops = new Map<string, number>();
    for (const el of rows(container)) {
      tops.set(el.dataset.sortableId!, el.getBoundingClientRect().top);
    }
    return tops;
  }

  /** Batched FLIP with clean `transitionend` inline-style teardown. */
  function flip(
    container: HTMLElement,
    before: Map<string, number>,
    liftedId: string | null,
    ease = FLIP_EASE,
    durationMs = FLIP_MS,
  ) {
    if (reducedMotion()) return;
    const moves: Array<{ el: HTMLElement; dy: number }> = [];
    for (const el of rows(container)) {
      const id = el.dataset.sortableId!;
      if (id === liftedId) continue;
      const prevTop = before.get(id);
      if (prevTop == null) continue;
      const dy = prevTop - el.getBoundingClientRect().top;
      if (Math.abs(dy) < 0.5) continue;
      moves.push({ el, dy });
    }
    if (moves.length === 0) return;

    for (const { el, dy } of moves) {
      clearFlipCleanup(el);
      el.style.transition = "none";
      el.style.willChange = "transform";
      el.style.transform = `translate3d(0, ${dy}px, 0)`;
    }

    void container.offsetHeight;

    for (const { el } of moves) {
      el.style.transition = ease;
      el.style.transform = "";
      let done = false;
      const cleanup = () => {
        if (done) return;
        done = true;
        clearTimeout(fallback);
        el.removeEventListener("transitionend", onEnd);
        flipCleanups.current.delete(el);
        if (session.current?.rowEl !== el) {
          el.style.transition = "";
          el.style.willChange = "";
        }
      };
      const onEnd = (e: TransitionEvent) => {
        if (e.target === el && e.propertyName === "transform") cleanup();
      };
      const fallback = setTimeout(cleanup, durationMs + 80);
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

  function applyLift(s: ListDragSession) {
    const curHomeTop = s.homeDocTop - getScrollTop(s.scroller);
    const ty = (s.clientY - s.grabOffsetY) - curHomeTop;
    const scale = reducedMotion() ? "" : " scale(1.02)";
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
    const others = rows(s.container).filter((el) =>
      el.dataset.sortableId !== s.id
    );
    let targetAmongOthers = others.length;
    for (let i = 0; i < others.length; i++) {
      const rect = others[i].getBoundingClientRect();
      if (s.clientY < rect.top + rect.height / 2) {
        targetAmongOthers = i;
        break;
      }
    }

    if (targetAmongOthers !== s.currentIndex) {
      const before = captureTops(s.container);
      const current = previewOrder.value ?? orderedIds();
      const without = current.filter((id) => id !== s.id);
      without.splice(targetAmongOthers, 0, s.id);
      previewOrder.value = without;
      s.currentIndex = targetAmongOthers;
      hapticTap();

      if (s.reacquireRAF !== null) cancelAnimationFrame(s.reacquireRAF);
      s.reacquireRAF = scheduleRAF(() => {
        const sess = session.current;
        if (!sess || sess.id !== s.id) return;
        sess.reacquireRAF = null;
        const fresh = sess.container.querySelector<HTMLElement>(
          rowQuery(sess.id),
        );
        if (fresh && fresh !== sess.rowEl) {
          sess.rowEl = fresh;
          sess.rowEl.style.zIndex = "30";
          sess.rowEl.style.willChange = "transform";
        }
        rebase(sess);
        flip(sess.container, before, sess.id);
        applyLift(sess);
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
    clearFlipCleanup(rowEl);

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
      fromIndex,
      currentIndex: fromIndex,
      moveRAF: null,
      reacquireRAF: null,
      autoScrollRAF: null,
      autoScrollLastTs: 0,
      autoScrollSpeed: 0,
    };
    session.current = s;

    document.documentElement.classList.add("is-board-dragging");
    rowEl.style.zIndex = "30";
    rowEl.style.willChange = "transform";
    applyLift(s);

    batch(() => {
      previewOrder.value = [...ids];
      draggingId.value = id;
    });
    hapticTap();

    const scrollTarget: EventTarget = scroller ?? globalThis;
    const onTouchMoveLock = (e: TouchEvent) => {
      if (session.current && e.cancelable) e.preventDefault();
    };
    const onScrollSync = () => {
      const sess = session.current;
      if (!sess) return;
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
    scrollTarget.addEventListener("scroll", onScrollSync, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);

    activeTeardown.current = () => {
      globalThis.removeEventListener("pointermove", onMove);
      globalThis.removeEventListener("pointerup", onUp);
      globalThis.removeEventListener("pointercancel", onUp);
      globalThis.removeEventListener("touchmove", onTouchMoveLock);
      globalThis.removeEventListener("keydown", onDragKeyDown);
      globalThis.removeEventListener("blur", onBlur);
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

    s.clientY = event.clientY;
    if (s.moveRAF === null) {
      s.moveRAF = scheduleRAF(() => {
        const sess = session.current;
        if (!sess) return;
        sess.moveRAF = null;
        applyLift(sess);
        checkReorder(sess);
        updateAutoScroll(sess.clientY);
      });
    }
  }

  function updateAutoScroll(clientY: number) {
    const s = session.current;
    if (!s) return;
    const bounds = scrollBounds(s.scroller);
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
    const committed = !cancelled && s.currentIndex !== s.fromIndex;
    const finalOrder = previewOrder.value ?? orderedIds();
    const { id, rowEl, container } = s;
    session.current = null;

    const before = captureTops(container);
    rowEl.style.transition = "none";
    rowEl.style.transform = "";

    batch(() => {
      draggingId.value = null;
      previewOrder.value = null;
      if (committed) onReorder(finalOrder);
    });

    if (committed) {
      hapticSnap();
      settlingId.value = id;
    }
    settleRowEl.current = rowEl;
    scheduleRAF(() => {
      flip(container, before, null, DROP_EASE, DROP_MS);
    });
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      if (settlingId.value === id) settlingId.value = null;
      rowEl.style.zIndex = "";
      rowEl.style.transition = "";
      rowEl.style.transform = "";
      rowEl.style.willChange = "";
      if (settleRowEl.current === rowEl) settleRowEl.current = null;
    }, SETTLE_MS);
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
      if (s?.reacquireRAF != null) cancelAnimationFrame(s.reacquireRAF);
      if (s?.autoScrollRAF != null) cancelAnimationFrame(s.autoScrollRAF);
      for (const rafId of pendingRAFs.current) cancelAnimationFrame(rafId);
      pendingRAFs.current.clear();
      activeTeardown.current?.();
      activeTeardown.current = null;
      clearPending();
      cancelPendingSettle();
      clearAllFlipCleanups();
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
