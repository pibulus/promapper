/**
 * Overlay primitives — ref-counted body scroll lock and outside/Escape
 * dismissal for popovers and context menus.
 */

import type { RefObject } from "preact";
import { useEffect, useRef } from "preact/hooks";

let scrollLockCount = 0;
let savedBodyOverflow = "";

function acquireBodyScrollLock(): () => void {
  if (typeof document === "undefined") return () => {};
  if (scrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  scrollLockCount++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    scrollLockCount = Math.max(0, scrollLockCount - 1);
    if (scrollLockCount === 0) {
      document.body.style.overflow = savedBodyOverflow;
    }
  };
}

/**
 * Lock document body scroll while `active` is true. Ref-counted so nested
 * overlays (e.g., modal over drawer) never unlock the body prematurely.
 */
export function useBodyScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return acquireBodyScrollLock();
  }, [active]);
}

export interface DismissableLayerOptions {
  /** Delay listener attachment (ms) so the opening gesture doesn't immediately dismiss. */
  deferMs?: number;
  /** Also dismiss on outside `contextmenu` events (right-click menus). */
  dismissOnContextMenu?: boolean;
}

/**
 * Dismiss a floating popover or menu on outside `pointerdown` or `Escape`.
 */
export function useDismissableLayer(
  open: boolean,
  containerRef: RefObject<HTMLElement>,
  onDismiss: () => void,
  options?: DismissableLayerOptions,
): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const deferMs = options?.deferMs ?? 0;
  const dismissOnContextMenu = options?.dismissOnContextMenu ?? false;

  useEffect(() => {
    if (!open || typeof document === "undefined") return;

    const isOutside = (target: EventTarget | null) =>
      !containerRef.current?.contains(target as Node);

    const onPointerDown = (e: PointerEvent) => {
      if (isOutside(e.target)) onDismissRef.current();
    };
    const onContextMenu = (e: MouseEvent) => {
      if (isOutside(e.target)) onDismissRef.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismissRef.current();
    };

    const attach = () => {
      document.addEventListener("pointerdown", onPointerDown);
      document.addEventListener("keydown", onKeyDown);
      if (dismissOnContextMenu) {
        document.addEventListener("contextmenu", onContextMenu);
      }
    };

    let attached = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (deferMs > 0) {
      timer = setTimeout(() => {
        attached = true;
        attach();
      }, deferMs);
    } else {
      attached = true;
      attach();
    }

    return () => {
      if (timer !== null) clearTimeout(timer);
      if (attached) {
        document.removeEventListener("pointerdown", onPointerDown);
        document.removeEventListener("keydown", onKeyDown);
        if (dismissOnContextMenu) {
          document.removeEventListener("contextmenu", onContextMenu);
        }
      }
    };
  }, [open, containerRef, deferMs, dismissOnContextMenu]);
}
