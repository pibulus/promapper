/**
 * Context Menu Component
 *
 * Right-click menu for graph interactions — portaled to body, clamped cleanly
 * inside the viewport, and leak-free on rapid open/close.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import BodyPortal from "./BodyPortal.tsx";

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

  // Close on click outside or Escape (clearing timer prevents listener leaks)
  useEffect(() => {
    if (!visible) return;

    const handleClickOutside = () => onClose();
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };

    let attached = false;
    const timer = setTimeout(() => {
      attached = true;
      document.addEventListener("pointerdown", handleClickOutside);
      document.addEventListener("contextmenu", handleClickOutside);
      document.addEventListener("keydown", handleEscape);
    }, 10);

    return () => {
      clearTimeout(timer);
      if (attached) {
        document.removeEventListener("pointerdown", handleClickOutside);
        document.removeEventListener("contextmenu", handleClickOutside);
        document.removeEventListener("keydown", handleEscape);
      }
    };
  }, [visible, onClose]);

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
