/**
 * TopicVisualizationsCard Island
 * Lazy-loading hydration wrapper for the topic visualizations. Lives in
 * islands/ (not components/) because it owns browser state — an
 * IntersectionObserver + signal — and gates the viz subtree's hydration.
 */

import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { conversationData } from "@signals/conversationStore.ts";
import { activeMapViz, mapAnnotateLocked } from "@signals/topicLensStore.ts";
import { soundToggle } from "@utils/sound.ts";
import VisualizationSelector from "./VisualizationSelector.tsx";

export default function TopicVisualizationsCard() {
  const isVisible = useSignal(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!cardRef.current) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          isVisible.value = true;
          observer.disconnect();
        }
      },
      {
        rootMargin: "100px",
        threshold: 0.1,
      },
    );

    observer.observe(cardRef.current);

    return () => observer.disconnect();
  }, []);

  const nodeCount = conversationData.value?.nodes?.length ?? 0;
  const edgeCount = conversationData.value?.edges?.length ?? 0;
  const isMapView = activeMapViz.value === "map";

  return (
    <div class="dashboard-card" ref={cardRef}>
      <div class="dashboard-card-header">
        <div class="card-header-title">
          <span class="card-header-icon" aria-hidden="true">
            <i class="fa fa-diagram-project"></i>
          </span>
          <h3 class="card-header-heading">Topic Map</h3>
          {nodeCount > 0 && (
            <span class="card-header-count">
              {nodeCount} {nodeCount === 1 ? "topic" : "topics"}
              {edgeCount > 0 && (
                <span class="hidden sm:inline">· {edgeCount} links</span>
              )}
            </span>
          )}
        </div>
        <div class="card-header-actions">
          {isVisible.value && nodeCount > 0 && isMapView && (
            <>
              <button
                type="button"
                class={`topic-annotate-toggle${
                  mapAnnotateLocked.value ? " is-locked" : ""
                }`}
                aria-pressed={mapAnnotateLocked.value}
                data-tip={mapAnnotateLocked.value
                  ? "Unlock map nodes"
                  : "Lock map & draw directly on top"}
                aria-label={mapAnnotateLocked.value
                  ? "Unlock map nodes"
                  : "Lock map to annotate"}
                onClick={() => {
                  const next = !mapAnnotateLocked.value;
                  mapAnnotateLocked.value = next;
                  soundToggle(next);
                }}
              >
                {mapAnnotateLocked.value
                  ? (
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="4" y="11" width="16" height="10" rx="2" />
                      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                    </svg>
                  )
                  : (
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                    </svg>
                  )}
                <span>{mapAnnotateLocked.value ? "Locked" : "Annotate"}</span>
              </button>
              <button
                type="button"
                class="cursor-pointer"
                data-tip="Save map as PNG"
                aria-label="Save map as PNG"
                onClick={() =>
                  globalThis.dispatchEvent(
                    new CustomEvent("promapper:map-export-png"),
                  )}
              >
                <i class="fa fa-camera" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                class="cursor-pointer"
                data-tip="Open fullscreen"
                data-tip-align="right"
                aria-label="Open map fullscreen"
                onClick={() =>
                  globalThis.dispatchEvent(
                    new CustomEvent("promapper:map-fullscreen"),
                  )}
              >
                <i
                  class="fa fa-up-right-and-down-left-from-center"
                  aria-hidden="true"
                >
                </i>
              </button>
            </>
          )}
        </div>
      </div>
      <div class="topic-visualizations-shell">
        {isVisible.value
          ? <VisualizationSelector />
          : (
            <div class="topic-visualizations-placeholder flex items-center justify-center">
              <div class="topic-visualizations-placeholder__inner">
                <div class="mb-2 topic-visualizations-placeholder__emoji">
                  🗺️
                </div>
                <div>Preparing topic map…</div>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}
