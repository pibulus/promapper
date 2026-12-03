/**
 * sortableCore — shared scroll, auto-scroll, and mid-flight-safe FLIP plumbing
 * for both `useGridSortable` (2-D dashboard board) and `usePointerSortable`
 * (1-D action-items list).
 *
 * Key guarantees:
 *   - True mid-flight FLIP retargeting: clears active transforms/transitions in
 *     one batch BEFORE reading resting destination rects, so fast drags never
 *     read stale in-flight positions or teleport siblings.
 *   - Center-anchored inversion option for scaled/rotated dropped elements so
 *     pickup scale/tilt introduces 0px corner drift on drop.
 *   - Cached viewport scroll bounds (measured at drag start / resize, never per
 *     frame inside pointermove).
 *   - Strict cleanup on `transitionend` + generous fallback timer + unmount.
 */

export interface RectSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ScrollBounds {
  top: number;
  bottom: number;
}

export interface AutoScrollConfig {
  edgeZonePx: number;
  minSpeedPx: number;
  maxSpeedPx: number;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia !== "undefined" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function getScrollTop(scroller: HTMLElement | null): number {
  if (scroller) return scroller.scrollTop;
  return globalThis.scrollY ?? document.documentElement.scrollTop ?? 0;
}

export function getScrollLeft(scroller: HTMLElement | null): number {
  if (scroller) return scroller.scrollLeft;
  return globalThis.scrollX ?? document.documentElement.scrollLeft ?? 0;
}

export function scrollByY(
  scroller: HTMLElement | null,
  delta: number,
): boolean {
  const el = scroller ?? document.scrollingElement;
  if (!el || delta === 0) return false;
  const prev = el.scrollTop;
  el.scrollTop = prev + delta;
  return el.scrollTop !== prev;
}

/** Find the nearest scrollable ancestor container. Recognises explicit app
 * scrollers (`.app-scroll` or `overflow-y: auto|scroll`) even when the board
 * is temporarily shorter than the viewport, so scroll tracking never latches
 * to `null` and breaks if content grows mid-drag. */
export function nearestScroller(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  let fallback: HTMLElement | null = null;
  while (node && node !== document.body && node !== document.documentElement) {
    const oy = getComputedStyle(node).overflowY;
    if (oy === "auto" || oy === "scroll") {
      if (node.scrollHeight > node.clientHeight + 1) return node;
      if (!fallback) fallback = node;
    }
    node = node.parentElement;
  }
  return fallback;
}

/** Measure viewport or scroller top/bottom bounds for edge auto-scroll.
 * Call once on drag start and on window resize — never inside per-frame move. */
export function measureScrollBounds(
  scroller: HTMLElement | null,
): ScrollBounds {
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

/** Quadratic edge-zone speed curve (signed px per 60fps frame; 0 = idle). */
export function computeAutoScrollSpeed(
  clientY: number,
  bounds: ScrollBounds,
  cfg: AutoScrollConfig,
): number {
  const { edgeZonePx, minSpeedPx, maxSpeedPx } = cfg;
  if (clientY < bounds.top + edgeZonePx) {
    const t = Math.max(
      0,
      Math.min(1, (bounds.top + edgeZonePx - clientY) / edgeZonePx),
    );
    return -(minSpeedPx + (maxSpeedPx - minSpeedPx) * t * t);
  }
  if (clientY > bounds.bottom - edgeZonePx) {
    const t = Math.max(
      0,
      Math.min(1, (clientY - (bounds.bottom - edgeZonePx)) / edgeZonePx),
    );
    return minSpeedPx + (maxSpeedPx - minSpeedPx) * t * t;
  }
  return 0;
}

/** Capture visual bounding rects for a set of keyed elements.
 * When `targetOf` is provided, reads the visual rect from that sub-element
 * (e.g. a lifted inner `.board-cell__lift` while siblings read `.board-cell`). */
export function captureElementRects(
  elements: readonly HTMLElement[],
  getId: (el: HTMLElement) => string | undefined,
  targetOf?: (el: HTMLElement, id: string) => HTMLElement,
): Map<string, RectSnapshot> {
  const rects = new Map<string, RectSnapshot>();
  for (const el of elements) {
    const id = getId(el);
    if (!id) continue;
    const visualEl = targetOf ? targetOf(el, id) : el;
    const r = visualEl.getBoundingClientRect();
    rects.set(id, {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
    });
  }
  return rects;
}

export interface FlipPlayOptions {
  container: HTMLElement;
  elements: readonly HTMLElement[];
  getId: (el: HTMLElement) => string | undefined;
  before: Map<string, RectSnapshot>;
  skipId?: string | null;
  ease: string;
  durationMs: number;
  /** Optional alternate ease/duration for one focal element (e.g. dropped card). */
  focalId?: string | null;
  focalEase?: string;
  focalDurationMs?: number;
  /** Use center-to-center delta for `focalId` (immune to scale/rotate drift). */
  focalUseCenter?: boolean;
  /** Optional sub-element to animate for a given id (e.g. `.board-cell__lift`). */
  targetOf?: (el: HTMLElement, id: string) => HTMLElement;
  /** Optional fallback lookup when an id merged/split (e.g. `notes+takes`). */
  resolveBefore?: (
    id: string,
    before: Map<string, RectSnapshot>,
  ) => RectSnapshot | undefined;
  /** Guard preventing cleanup from stripping an actively dragged element. */
  isActivelyDragged?: (el: HTMLElement) => boolean;
  /** Called right after resting rects are read (single layout pass) so callers
   * can refresh hit-test boxes from true untransformed slots. */
  onRestingRects?: (rects: Map<string, RectSnapshot>) => void;
  /** Called for newly inserted elements not present in `before`. */
  onEnter?: (el: HTMLElement, id: string) => void;
  /** Called for elements whose width or height changed noticeably. */
  onSizeChange?: (
    el: HTMLElement,
    id: string,
    prev: RectSnapshot,
    next: RectSnapshot,
  ) => void;
  /** Called once `focalId`'s FLIP transition finishes (or immediately if no move). */
  onFocalSettled?: () => void;
}

/** Manages per-element FLIP cleanups so overlapping FLIPs or unmounts never
 * leak listeners, timers, or leftover inline `transition`/`will-change`. */
export class FlipController {
  private cleanups = new Map<HTMLElement, () => void>();

  clear(el: HTMLElement): void {
    const fn = this.cleanups.get(el);
    if (fn) fn();
  }

  clearAll(): void {
    for (const fn of Array.from(this.cleanups.values())) {
      fn();
    }
    this.cleanups.clear();
  }

  play(opts: FlipPlayOptions): void {
    const {
      container,
      elements,
      getId,
      before,
      skipId = null,
      ease,
      durationMs,
      focalId = null,
      focalEase = ease,
      focalDurationMs = durationMs,
      focalUseCenter = false,
      targetOf,
      resolveBefore,
      isActivelyDragged,
      onRestingRects,
      onEnter,
      onSizeChange,
      onFocalSettled,
    } = opts;

    const candidates: Array<{
      cellEl: HTMLElement;
      animEl: HTMLElement;
      id: string;
    }> = [];

    for (const cellEl of elements) {
      const id = getId(cellEl);
      if (!id || id === skipId) continue;
      const animEl = targetOf ? targetOf(cellEl, id) : cellEl;
      candidates.push({ cellEl, animEl, id });
    }

    // 1. Reset any in-flight FLIP transforms/transitions BEFORE reading layout
    //    so destination rects reflect true resting grid/list slots.
    for (const { animEl } of candidates) {
      this.clear(animEl);
      animEl.style.transition = "none";
      animEl.style.transform = "";
    }

    // 2. Single batched layout read of true resting destination rects.
    const resting = new Map<string, RectSnapshot>();
    for (const { animEl, id } of candidates) {
      const r = animEl.getBoundingClientRect();
      resting.set(id, {
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      });
    }
    onRestingRects?.(resting);

    if (prefersReducedMotion()) {
      for (const { animEl } of candidates) {
        if (!isActivelyDragged?.(animEl)) {
          animEl.style.transition = "";
          animEl.style.willChange = "";
        }
      }
      onFocalSettled?.();
      return;
    }

    const moves: Array<{
      animEl: HTMLElement;
      id: string;
      dx: number;
      dy: number;
      isFocal: boolean;
    }> = [];
    const entered: Array<{ animEl: HTMLElement; id: string }> = [];
    const resized: Array<{
      animEl: HTMLElement;
      id: string;
      prev: RectSnapshot;
      next: RectSnapshot;
    }> = [];

    for (const { animEl, id } of candidates) {
      const next = resting.get(id)!;
      const prev = before.get(id) ?? resolveBefore?.(id, before);
      if (!prev) {
        entered.push({ animEl, id });
        continue;
      }

      const isFocal = id === focalId;
      const dx = isFocal && focalUseCenter
        ? (prev.left + prev.width / 2) - (next.left + next.width / 2)
        : prev.left - next.left;
      const dy = isFocal && focalUseCenter
        ? (prev.top + prev.height / 2) - (next.top + next.height / 2)
        : prev.top - next.top;

      if (
        Math.abs(prev.width - next.width) > 2 ||
        Math.abs(prev.height - next.height) > 2
      ) {
        resized.push({ animEl, id, prev, next });
      }

      if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
        moves.push({ animEl, id, dx, dy, isFocal });
      } else {
        // No translation needed — clear temporary `transition: none`.
        if (!isActivelyDragged?.(animEl)) {
          animEl.style.transition = "";
          animEl.style.willChange = "";
        }
      }
    }

    let focalMoving = false;

    // 3. Invert pass.
    for (const { animEl, dx, dy, isFocal } of moves) {
      if (isFocal) focalMoving = true;
      animEl.style.transition = "none";
      animEl.style.willChange = "transform";
      animEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }

    // 4. Single forced reflow so Chromium & WebKit commit the inverted frame.
    if (moves.length > 0) {
      void container.offsetHeight;
    }

    // 5. Play pass + cleanup on `transitionend` / generous fallback.
    for (const { animEl, isFocal } of moves) {
      const targetEase = isFocal ? focalEase : ease;
      const targetMs = isFocal ? focalDurationMs : durationMs;

      animEl.style.transition = targetEase;
      animEl.style.transform = "";

      let done = false;
      const cleanup = () => {
        if (done) return;
        done = true;
        clearTimeout(fallbackTimer);
        animEl.removeEventListener("transitionend", onEnd);
        this.cleanups.delete(animEl);
        if (!isActivelyDragged?.(animEl)) {
          animEl.style.transition = "";
          animEl.style.willChange = "";
        }
        if (isFocal) onFocalSettled?.();
      };
      const onEnd = (e: TransitionEvent) => {
        if (e.target === animEl && e.propertyName === "transform") cleanup();
      };
      const fallbackTimer = setTimeout(cleanup, targetMs + 140);
      animEl.addEventListener("transitionend", onEnd);
      this.cleanups.set(animEl, cleanup);
    }

    if (!focalMoving && onFocalSettled) {
      onFocalSettled();
    }

    for (const { animEl, id } of entered) {
      if (!isActivelyDragged?.(animEl)) {
        animEl.style.transition = "";
      }
      onEnter?.(animEl, id);
    }

    for (const { animEl, id, prev, next } of resized) {
      onSizeChange?.(animEl, id, prev, next);
    }
  }
}
