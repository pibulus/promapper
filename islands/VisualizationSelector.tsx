/**
 * Visualization Selector — switcher for the topic-map lenses.
 *
 * Renders whatever is registered in vizRegistry.ts:
 *  - 2–3 entries → crisp segmented tactile pill (`Map | Threads`) in one click.
 *  - 4+ entries  → compact dropdown menu using pointerdown.
 */

import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { defaultVizId, vizRegistry } from "@utils/vizRegistry.ts";
import { activeMapViz } from "@signals/topicLensStore.ts";

export default function VisualizationSelector() {
  const menuOpen = useSignal(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const active = vizRegistry.find((v) => v.id === activeMapViz.value) ??
    vizRegistry.find((v) => v.id === defaultVizId) ??
    vizRegistry[0];
  const ActiveComponent = active.component;
  const count = vizRegistry.length;

  useEffect(() => {
    if (!menuOpen.value) return;
    function onDown(e: PointerEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        menuOpen.value = false;
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") menuOpen.value = false;
    }
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen.value]);

  return (
    <div class="topic-viz-wrap relative h-full">
      {count >= 2 && count <= 3 && (
        <div
          class="topic-viz-switcher topic-viz-segmented"
          role="tablist"
          aria-label="Topic map view"
        >
          {vizRegistry.map((viz) => {
            const isActive = viz.id === active.id;
            return (
              <button
                key={viz.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                class={`topic-viz-seg-btn ${isActive ? "is-active" : ""}`}
                onClick={() => (activeMapViz.value = viz.id)}
              >
                <i class={`fa ${viz.icon}`} aria-hidden="true"></i>
                <span>{viz.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {count > 3 && (
        <div class="topic-viz-switcher" ref={wrapRef}>
          <button
            type="button"
            class="topic-viz-trigger"
            onClick={() => (menuOpen.value = !menuOpen.value)}
            aria-haspopup="menu"
            aria-expanded={menuOpen.value}
            data-tip="Switch view"
          >
            <i class={`fa ${active.icon}`} aria-hidden="true"></i>
            <span>{active.label}</span>
            <i class="fa fa-chevron-down text-xs" aria-hidden="true"></i>
          </button>
          {menuOpen.value && (
            <div class="topic-viz-menu" role="menu">
              {vizRegistry.map((viz) => (
                <button
                  key={viz.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={viz.id === active.id}
                  class={`topic-viz-menu-item ${
                    viz.id === active.id ? "active" : ""
                  }`}
                  onClick={() => {
                    activeMapViz.value = viz.id;
                    menuOpen.value = false;
                  }}
                >
                  <i class={`fa ${viz.icon}`} aria-hidden="true"></i>
                  <span>{viz.label}</span>
                  {viz.id === active.id && (
                    <i class="fa fa-check ml-auto" aria-hidden="true"></i>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <ActiveComponent />
    </div>
  );
}
