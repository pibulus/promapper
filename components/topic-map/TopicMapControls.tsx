/**
 * Pure presentational chrome & micro-icons for the Topic Map stage:
 * - Layout presets & 5 crisp 14×14 inline SVG micro-icons
 * - Bottom controls dock (`TopicMapControls`)
 * - Search jump box (`TopicSearchBox`)
 * - Linking-mode banner (`TopicLinkingBanner`)
 * - Detective Board snapshots bar (`TopicDetectiveBar`)
 */

import type { LayoutMode } from "../../utils/emojimap/types.ts";
import type { DetectiveSnapshot } from "@core/types/conversation-data.ts";
import type { TopicNodeItem } from "./TopicNodeInspector.tsx";

export const LAYOUT_ORDER: LayoutMode[] = ["organic", "spread", "radial"];

export const LAYOUT_PRESETS: Record<
  LayoutMode,
  {
    label: string;
    tip: string;
    linkDistance: number;
    chargeStrength: number;
    collisionRadius: number;
  }
> = {
  organic: {
    label: "Organic",
    tip: "Organic layout — click to switch to Spread",
    linkDistance: 118,
    chargeStrength: -960,
    collisionRadius: 76,
  },
  spread: {
    label: "Spread",
    tip: "Spread layout — click to switch to Radial hub",
    linkDistance: 185,
    chargeStrength: -1850,
    collisionRadius: 98,
  },
  radial: {
    label: "Radial",
    tip: "Radial hub layout — click to switch to Organic",
    linkDistance: 132,
    chargeStrength: -720,
    collisionRadius: 78,
  },
};

// Crisp 14×14 inline SVG micro-icons (zero FA subset ambiguity)
export function CrosshairIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="4.2" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" />
    </svg>
  );
}

export function ZoomOutIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <path d="M3.5 8h9" />
    </svg>
  );
}

export function ZoomInIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

export function RadialIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="2.2" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="5.8" stroke-dasharray="2.5 2" />
    </svg>
  );
}

export function LabelsPillIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <rect x="2" y="4.2" width="12" height="7.6" rx="3.8" />
      <path d="M5.2 8h5.6" />
    </svg>
  );
}

export function TopicLinkingBanner({
  sourceNode,
  onCancel,
}: {
  sourceNode: TopicNodeItem | null;
  onCancel: () => void;
}) {
  if (!sourceNode) return null;
  return (
    <div class="topic-map-banner" role="status" aria-live="polite">
      <i class="fa fa-link" aria-hidden="true"></i>
      <span>
        Linking from{" "}
        <strong>
          {sourceNode.emoji || "✨"} {sourceNode.label}
        </strong>{" "}
        — tap another topic
      </span>
      <button
        type="button"
        class="topic-map-banner__cancel"
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
  );
}

export function TopicSearchBox({
  visible,
  open,
  query,
  matches,
  onOpen,
  onClose,
  onQueryInput,
  onSelectTopic,
}: {
  visible: boolean;
  open: boolean;
  query: string;
  matches: TopicNodeItem[];
  onOpen: () => void;
  onClose: () => void;
  onQueryInput: (val: string) => void;
  onSelectTopic: (topicId: string) => void;
}) {
  if (!visible) return null;
  return (
    <div class="topic-map-search-wrap">
      {open
        ? (
          <div class="topic-map-search-box">
            <i class="fa fa-magnifying-glass" aria-hidden="true"></i>
            <input
              type="search"
              value={query}
              onInput={(e) =>
                onQueryInput((e.target as HTMLInputElement).value)}
              placeholder="Jump to topic…"
              aria-label="Jump to topic"
              autoFocus
            />
            <button
              type="button"
              class="topic-map-search-close"
              onClick={onClose}
              aria-label="Close topic search"
            >
              <i class="fa fa-xmark" aria-hidden="true"></i>
            </button>
            {query.trim() && (
              <div class="topic-map-search-results" role="listbox">
                {matches.length === 0
                  ? (
                    <div class="topic-map-search-empty">
                      No matching topics
                    </div>
                  )
                  : (
                    matches.slice(0, 6).map((t) => (
                      <button
                        type="button"
                        key={t.id}
                        role="option"
                        class="topic-map-search-item"
                        onClick={() => onSelectTopic(t.id)}
                      >
                        <span>{t.emoji || "✨"}</span>
                        <span class="truncate">{t.label}</span>
                      </button>
                    ))
                  )}
              </div>
            )}
          </div>
        )
        : (
          <button
            type="button"
            class="topic-map-search-trigger tooltip-btn"
            data-tip="Find topic"
            data-tip-align="right"
            aria-label="Find topic"
            onClick={onOpen}
          >
            <i class="fa fa-magnifying-glass" aria-hidden="true"></i>
          </button>
        )}
    </div>
  );
}

export function TopicDetectiveBar({
  snaps,
  activeSnapId,
  isLocked,
  hasMarks,
  annotationsVisible,
  readOnly,
  renamingSnapId,
  renamingSnapValue,
  onSelectSnap,
  onStartRenameSnap,
  onRenameSnapInput,
  onCommitRenameSnap,
  onCancelRenameSnap,
  onDeleteSnap,
  onSaveSnap,
  onToggleVisibility,
  onUnlock,
}: {
  snaps: DetectiveSnapshot[];
  activeSnapId: string | null;
  isLocked: boolean;
  hasMarks: boolean;
  annotationsVisible: boolean;
  readOnly: boolean;
  renamingSnapId: string | null;
  renamingSnapValue: string;
  onSelectSnap: (snapId: string | null) => void;
  onStartRenameSnap: (snapId: string, name: string) => void;
  onRenameSnapInput: (value: string) => void;
  onCommitRenameSnap: (snapId: string) => void;
  onCancelRenameSnap: () => void;
  onDeleteSnap: (snapId: string) => void;
  onSaveSnap: () => void;
  onToggleVisibility: () => void;
  onUnlock: () => void;
}) {
  if (!isLocked && snaps.length === 0 && !hasMarks) return null;

  return (
    <div
      class={`detective-bar${isLocked ? " is-locked" : ""}`}
      role="region"
      aria-label="Detective board snapshots"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {isLocked && (
        <span class="detective-bar__status">
          <span class="detective-bar__dot" aria-hidden="true" />
          <span>Map locked</span>
        </span>
      )}

      <div
        class="detective-bar__snaps"
        role="tablist"
        aria-label="Investigation layers"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSnapId === null}
          class={`detective-snap-pill${
            activeSnapId === null ? " is-active" : ""
          }`}
          onClick={() => onSelectSnap(null)}
        >
          Live
        </button>

        {snaps.map((snap) => {
          const isSelected = activeSnapId === snap.id;
          const isRenaming = renamingSnapId === snap.id;
          return (
            <div
              key={snap.id}
              class={`detective-snap-chip${isSelected ? " is-active" : ""}`}
            >
              {isRenaming
                ? (
                  <input
                    type="text"
                    class="detective-snap-input"
                    value={renamingSnapValue}
                    maxLength={32}
                    autoFocus
                    aria-label="Rename snapshot"
                    onInput={(e) =>
                      onRenameSnapInput((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") onCommitRenameSnap(snap.id);
                      if (e.key === "Escape") onCancelRenameSnap();
                    }}
                    onBlur={() => onCommitRenameSnap(snap.id)}
                  />
                )
                : (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    class="detective-snap-chip__btn"
                    onClick={() => onSelectSnap(snap.id)}
                    onDblClick={() => {
                      if (!readOnly) onStartRenameSnap(snap.id, snap.name);
                    }}
                    title="Click to load · Double-click to rename"
                  >
                    {snap.name}
                  </button>
                )}
              {!readOnly && !isRenaming && (
                <button
                  type="button"
                  class="detective-snap-chip__del"
                  aria-label={`Delete snapshot ${snap.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteSnap(snap.id);
                  }}
                >
                  <i class="fa fa-xmark" aria-hidden="true"></i>
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div class="detective-bar__actions">
        {!readOnly && isLocked && (
          <button
            type="button"
            class="detective-save-btn"
            onClick={onSaveSnap}
            data-tip="Save current markup as a snapshot"
          >
            <i class="fa fa-plus" aria-hidden="true"></i>
            <span>Snapshot</span>
          </button>
        )}
        {!isLocked && (hasMarks || snaps.length > 0) && (
          <button
            type="button"
            class={`detective-vis-btn${annotationsVisible ? " is-on" : ""}`}
            onClick={onToggleVisibility}
            aria-pressed={annotationsVisible}
            data-tip={annotationsVisible
              ? "Hide investigation marks"
              : "Show investigation marks"}
          >
            <span>
              {annotationsVisible ? "Marks on" : "Marks hidden"}
            </span>
          </button>
        )}
        {isLocked && (
          <button
            type="button"
            class="detective-unlock-btn"
            onClick={onUnlock}
          >
            Unlock
          </button>
        )}
      </div>
    </div>
  );
}

export interface TopicMapControlsProps {
  readOnly: boolean;
  isFocused: boolean;
  layoutMode: LayoutMode;
  showEdgeLabels: boolean;
  onAddTopic: () => void;
  onExitFocus: () => void;
  onCycleLayout: () => void;
  onToggleEdgeLabels: () => void;
  onZoomOut: () => void;
  onFitToView: () => void;
  onZoomIn: () => void;
  onResetLayout: () => void;
}

export default function TopicMapControls({
  readOnly,
  isFocused,
  layoutMode,
  showEdgeLabels,
  onAddTopic,
  onExitFocus,
  onCycleLayout,
  onToggleEdgeLabels,
  onZoomOut,
  onFitToView,
  onZoomIn,
  onResetLayout,
}: TopicMapControlsProps) {
  const layoutInfo = LAYOUT_PRESETS[layoutMode];
  return (
    <div class="topic-map-ctrls">
      {!readOnly && (
        <button
          type="button"
          class="topic-map-ctrl topic-map-ctrl--add tooltip-btn"
          data-tip="Add a topic"
          onClick={onAddTopic}
          aria-label="Add topic"
        >
          <i class="fa fa-plus" aria-hidden="true"></i>
          <span class="hidden sm:inline">Topic</span>
        </button>
      )}

      <div class="topic-map-ctrls__dock">
        {isFocused && (
          <button
            type="button"
            class="topic-map-ctrl topic-map-ctrl--active tooltip-btn"
            data-tip="Exit focus mode"
            onClick={onExitFocus}
            aria-label="Show all topics"
          >
            <i class="fa fa-compress" aria-hidden="true"></i>
            <span>All</span>
          </button>
        )}

        <button
          type="button"
          class={`topic-map-ctrl topic-map-ctrl--mode tooltip-btn ${
            layoutMode !== "organic" ? "is-engaged" : ""
          }`}
          data-tip={layoutInfo.tip}
          onClick={onCycleLayout}
          aria-label={`Layout mode: ${layoutInfo.label}`}
        >
          {layoutMode === "radial" ? <RadialIcon /> : (
            <i
              class={layoutMode === "spread"
                ? "fa fa-share-nodes"
                : "fa fa-diagram-project"}
              aria-hidden="true"
            >
            </i>
          )}
          <span class="hidden lg:inline">{layoutInfo.label}</span>
        </button>

        <button
          type="button"
          class={`topic-map-ctrl tooltip-btn ${
            showEdgeLabels ? "is-engaged" : ""
          }`}
          data-tip={showEdgeLabels ? "Hide link labels" : "Show link labels"}
          onClick={onToggleEdgeLabels}
          aria-label="Toggle relationship labels"
          aria-pressed={showEdgeLabels}
        >
          <LabelsPillIcon />
        </button>

        <span class="topic-map-ctrls__sep" aria-hidden="true" />

        <button
          type="button"
          class="topic-map-ctrl hidden sm:inline-flex tooltip-btn"
          data-tip="Zoom out"
          onClick={onZoomOut}
          aria-label="Zoom out"
        >
          <ZoomOutIcon />
        </button>

        <button
          type="button"
          class="topic-map-ctrl tooltip-btn"
          data-tip="Center & fit map"
          onClick={onFitToView}
          aria-label="Fit map in view"
        >
          <CrosshairIcon />
        </button>

        <button
          type="button"
          class="topic-map-ctrl hidden sm:inline-flex tooltip-btn"
          data-tip="Zoom in"
          onClick={onZoomIn}
          aria-label="Zoom in"
        >
          <ZoomInIcon />
        </button>

        <button
          type="button"
          class="topic-map-ctrl tooltip-btn"
          data-tip="Re-tidy layout"
          data-tip-align="right"
          onClick={onResetLayout}
          aria-label="Re-tidy layout"
        >
          <i class="fa fa-rotate" aria-hidden="true"></i>
        </button>
      </div>
    </div>
  );
}
