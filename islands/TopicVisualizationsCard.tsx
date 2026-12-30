/**
 * TopicVisualizationsCard Island
 * Lazy-loading hydration wrapper for the topic visualizations, with a clean
 * header toolbar: Remap/Lens studio, Annotate lock toggle, PNG export, and
 * Fullscreen.
 */

import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import {
  canUndo,
  conversationData,
  isProcessing,
  isViewingShared,
  undoLastMutation,
} from "@signals/conversationStore.ts";
import { replaceTopicMap } from "@signals/actionItemsStore.ts";
import { activeMapViz, mapAnnotateLocked } from "@signals/topicLensStore.ts";
import { TOPIC_MAP_LENSES, type TopicMapLens } from "@core/ai/prompts.ts";
import { ensureApiSession } from "@utils/apiAuth.ts";
import { enqueueApiRequest } from "@utils/requestQueue.ts";
import { soundBloom, soundTick, soundToggle } from "@utils/sound.ts";
import { showErrorToast, showToast, showUndoToast } from "@utils/toast.ts";
import Modal from "../components/Modal.tsx";
import ForceDirectedGraph from "./ForceDirectedGraph.tsx";
import TopicThreadsViz from "./TopicThreadsViz.tsx";

const VIZ_MODES = [
  { id: "map", label: "Map", icon: "fa-diagram-project" },
  { id: "threads", label: "Threads", icon: "fa-layer-group" },
] as const;

const LENS_ICON_META: Record<
  TopicMapLens,
  { icon: string; bg: string }
> = {
  concepts: { icon: "fa-diagram-project", bg: "#f9e3d4" },
  decisions: { icon: "fa-compass", bg: "#f7ecc7" },
  causal: { icon: "fa-share-nodes", bg: "#d9eee4" },
  people: { icon: "fa-users", bg: "#dfe6fb" },
  timeline: { icon: "fa-clock", bg: "#eee1f7" },
};

export default function TopicVisualizationsCard() {
  const isVisible = useSignal(false);
  const remapOpen = useSignal(false);
  const isRemapping = useSignal(false);
  const customFocus = useSignal("");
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

  async function runRemap(lens: TopicMapLens, focusText?: string) {
    const current = conversationData.value;
    if (!current || isViewingShared.value || isRemapping.value) return;
    const sourceText = current.transcript?.text?.trim() ||
      current.summary?.trim() || "";
    if (!sourceText) {
      showToast("Need a transcript or summary before remapping.", "warning");
      return;
    }

    const convId = current.conversation.id;
    const trimmedFocus = (focusText ?? "").trim();
    isRemapping.value = true;
    remapOpen.value = false;
    soundTick();

    try {
      await ensureApiSession();
      const payload = await enqueueApiRequest(async ({ signal }) => {
        const res = await fetch("/api/remap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId: convId,
            text: sourceText,
            summary: current.summary ?? "",
            lens,
            customFocus: trimmedFocus || undefined,
          }),
          signal,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json.error || "Remap failed");
        }
        return json;
      });

      // Drop result if the user switched boards mid-flight
      if (conversationData.value?.conversation.id !== convId) return;

      const nodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
      const edges = Array.isArray(payload?.edges) ? payload.edges : [];
      if (nodes.length === 0) {
        showToast(
          "No topics came back from that angle — try another lens.",
          "warning",
        );
        return;
      }

      const lensLabel = typeof payload?.lensLabel === "string"
        ? payload.lensLabel
        : undefined;
      replaceTopicMap(nodes, edges, lensLabel);
      customFocus.value = "";
      soundBloom();
      if (canUndo()) {
        showUndoToast(
          lensLabel
            ? `Remapped as ${lensLabel} (${nodes.length} topics)`
            : `Rerolled map (${nodes.length} topics)`,
          undoLastMutation,
        );
      } else {
        showToast(`Mapped ${nodes.length} topics`, "success");
      }
    } catch (err) {
      console.error("Topic map remap failed:", err);
      showErrorToast(err, "Couldn't remap topics — try again.");
    } finally {
      isRemapping.value = false;
    }
  }

  const data = conversationData.value;
  const nodeCount = data?.nodes?.length ?? 0;
  const edgeCount = data?.edges?.length ?? 0;
  const activeViz = activeMapViz.value === "threads" ? "threads" : "map";
  const isMapView = activeViz === "map";
  const readOnly = isViewingShared.value;
  const hasSourceText = Boolean(
    data?.transcript?.text?.trim() || data?.summary?.trim(),
  );
  const activeLens = data?.mapLens && data.mapLens !== "Concepts"
    ? data.mapLens
    : null;

  return (
    <div class="dashboard-card" ref={cardRef}>
      <div class="dashboard-card-header topic-map-card-header">
        <div class="card-header-title">
          <span class="card-header-icon" aria-hidden="true">
            <i class="fa fa-diagram-project"></i>
          </span>
          <h3 class="card-header-heading">Topic Map</h3>
          {nodeCount > 0 && (
            <span class="card-header-count">
              {nodeCount} {nodeCount === 1 ? "topic" : "topics"}
              {edgeCount > 0 && (
                <span class="hidden sm:inline">&nbsp;· {edgeCount} links</span>
              )}
            </span>
          )}
          {activeLens && (
            <span
              class="topic-lens-chip hidden md:inline-flex"
              title={`Map lens: ${activeLens}`}
            >
              {activeLens}
            </span>
          )}
        </div>
        <div class="card-header-actions topic-map-header-actions">
          {isVisible.value && !readOnly && hasSourceText && (
            <button
              type="button"
              class={`card-header-btn--pill topic-remap-btn${
                remapOpen.value ? " is-active" : ""
              }`}
              disabled={isRemapping.value}
              aria-haspopup="dialog"
              aria-expanded={remapOpen.value}
              data-tip="Reroll or switch map type"
              onClick={() => {
                remapOpen.value = true;
              }}
            >
              <i
                class={`fa ${
                  isRemapping.value
                    ? "fa-spinner fa-spin"
                    : "fa-wand-magic-sparkles"
                }`}
                aria-hidden="true"
              >
              </i>
              <span class="hidden sm:inline">
                {isRemapping.value ? "Mapping…" : "Remap"}
              </span>
            </button>
          )}

          {isVisible.value && nodeCount > 0 && isMapView && (
            <>
              <button
                type="button"
                class={`card-header-btn--pill topic-annotate-toggle${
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
                  : <i class="fa fa-feather" aria-hidden="true"></i>}
                <span class="hidden sm:inline">
                  {mapAnnotateLocked.value ? "Locked" : "Annotate"}
                </span>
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
          ? (
            <div class="topic-viz-wrap relative h-full">
              <div
                class="topic-viz-switcher topic-viz-segmented"
                role="tablist"
                aria-label="Topic map view"
              >
                {VIZ_MODES.map((viz) => {
                  const isActive = activeViz === viz.id;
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
              {activeViz === "threads"
                ? <TopicThreadsViz />
                : <ForceDirectedGraph loading={isProcessing.value} />}
            </div>
          )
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

      <Modal
        open={remapOpen.value}
        onClose={() => (remapOpen.value = false)}
        titleId="topic-remap-modal-title"
        panelClass="topic-remap-modal"
      >
        <div class="topic-remap-modal__stack">
          <div class="topic-remap-popover__head">
            <h3 id="topic-remap-modal-title">Shape this topic map</h3>
            <p>
              Reroll fresh or reframe the same conversation through a different
              lens. Your previous map stays one click away with Undo.
            </p>
          </div>

          <div class="topic-remap-lenses">
            {TOPIC_MAP_LENSES.map((lens) => {
              const iconSpec = LENS_ICON_META[lens.id];
              const isCurrent = (data?.mapLens ?? "Concepts") === lens.label;
              return (
                <button
                  key={lens.id}
                  type="button"
                  class={`topic-remap-lens-btn${
                    isCurrent ? " is-current" : ""
                  }`}
                  onClick={() => runRemap(lens.id)}
                >
                  <span
                    class="topic-remap-lens-btn__badge"
                    style={{ backgroundColor: iconSpec.bg }}
                    aria-hidden="true"
                  >
                    <i class={`fa ${iconSpec.icon}`}></i>
                  </span>
                  <span class="topic-remap-lens-btn__copy">
                    <span class="topic-remap-lens-btn__title-row">
                      <strong>{lens.label}</strong>
                      {isCurrent && (
                        <span class="topic-remap-active-tag">Current</span>
                      )}
                    </span>
                    <span>{lens.tagline}</span>
                  </span>
                  <i
                    class="fa fa-arrow-right topic-remap-lens-btn__arrow"
                    aria-hidden="true"
                  >
                  </i>
                </button>
              );
            })}
          </div>

          <div class="topic-remap-custom">
            <label
              for="topic-remap-focus-input"
              class="topic-remap-custom__label"
            >
              Or request a custom map focus
            </label>
            <div class="topic-remap-custom__row">
              <input
                id="topic-remap-focus-input"
                type="text"
                value={customFocus.value}
                onInput={(e) =>
                  customFocus.value = (e.target as HTMLInputElement).value}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && customFocus.value.trim()) {
                    runRemap("concepts", customFocus.value);
                  }
                }}
                placeholder="e.g. pricing, blockers, owners…"
                maxLength={240}
              />
              <button
                type="button"
                class="topic-remap-custom__go"
                disabled={!customFocus.value.trim()}
                onClick={() => runRemap("concepts", customFocus.value)}
              >
                Map it
              </button>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
