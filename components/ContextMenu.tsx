/**
 * Context Menu Component
 *
 * Right-click menu for graph interactions — portaled to body, clamped cleanly
 * inside the viewport, and leak-free on rapid open/close.
 */

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import BodyPortal from "./BodyPortal.tsx";
import { useDismissableLayer } from "../utils/useOverlay.ts";

interface ContextMenuProps {
  visible: boolean;
  x: number;
  y: number;
  items: Array<{
    label: string;
    icon?: string;
    onClick: () => void;
  }>;
  onClose: () => void;
}

export default function ContextMenu(
  { visible, x, y, items, onClose }: ContextMenuProps,
) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // Clamp inside viewport so right-clicking near right/bottom edges never clips
  useLayoutEffect(() => {
    if (!visible) return;
    const el = menuRef.current;
    const pad = 12;
    const w = el?.offsetWidth ?? 200;
    const h = el?.offsetHeight ?? 180;
    const maxLeft = Math.max(pad, globalThis.innerWidth - w - pad);
    const maxTop = Math.max(pad, globalThis.innerHeight - h - pad);
    setPos({
      left: Math.min(Math.max(pad, x), maxLeft),
      top: Math.min(Math.max(pad, y), maxTop),
    });
  }, [visible, x, y, items.length]);

  // Close on click/right-click outside or Escape (deferred slightly so opening gesture doesn't dismiss)
  useDismissableLayer(visible, menuRef, onClose, {
    deferMs: 10,
    dismissOnContextMenu: true,
  });

  if (!visible) return null;

  return (
    <BodyPortal>
      <div
        ref={menuRef}
        class="context-menu"
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        {items.map((item, index) => (
          <button
            type="button"
            key={index}
            class="context-menu__item"
            onClick={() => {
              item.onClick();
              onClose();
            }}
          >
            {item.icon && <i class={`fa ${item.icon}`} aria-hidden="true"></i>}
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </BodyPortal>
  );
}
