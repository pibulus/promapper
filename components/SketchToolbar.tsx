/**
 * Pure presentational sketch toolbar dock (pen, highlighter, note, eraser,
 * theme-synced colour swatches, nib weight toggle, undo & clear).
 */

export type SketchTool = "pen" | "marker" | "note" | "eraser";

export interface SketchToolbarProps {
  tool: SketchTool;
  swatches: string[];
  swatchLabels: readonly string[];
  activeSlot: number;
  isBoldNib: boolean;
  canUndo: boolean;
  canClear: boolean;
  onSelectTool: (tool: SketchTool) => void;
  onSelectSwatch: (slot: number) => void;
  onToggleNib: () => void;
  onUndo: () => void;
  onClear: () => void;
}

export default function SketchToolbar({
  tool,
  swatches,
  swatchLabels,
  activeSlot,
  isBoldNib,
  canUndo,
  canClear,
  onSelectTool,
  onSelectSwatch,
  onToggleNib,
  onUndo,
  onClear,
}: SketchToolbarProps) {
  return (
    <div
      class="sketch-dock"
      role="toolbar"
      aria-label="Sketch tools"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div class="sketch-dock__group">
        <button
          type="button"
          class={`sketch-tool-btn${tool === "pen" ? " is-active" : ""}`}
          onClick={() => onSelectTool("pen")}
          aria-pressed={tool === "pen"}
          aria-label="Ink pen"
          data-tip="Pen (P)"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 19l7-7 3 3-7 7-3-3z" />
            <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
            <path d="M2 2l7.586 7.586" />
          </svg>
        </button>

        <button
          type="button"
          class={`sketch-tool-btn${tool === "marker" ? " is-active" : ""}`}
          onClick={() => onSelectTool("marker")}
          aria-pressed={tool === "marker"}
          aria-label="Highlighter"
          data-tip="Highlight (H)"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 11l-6 6v3h9l3-3" />
            <path d="M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
          </svg>
        </button>

        <button
          type="button"
          class={`sketch-tool-btn${tool === "note" ? " is-active" : ""}`}
          onClick={() => onSelectTool("note")}
          aria-pressed={tool === "note"}
          aria-label="Sticky note"
          data-tip="Note (N)"
        >
          <i class="fa fa-note-sticky" aria-hidden="true"></i>
        </button>

        <button
          type="button"
          class={`sketch-tool-btn${tool === "eraser" ? " is-active" : ""}`}
          onClick={() => onSelectTool("eraser")}
          aria-pressed={tool === "eraser"}
          aria-label="Eraser"
          data-tip="Erase (E)"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M20 20H7L3 16c-.6-.6-.6-1.5 0-2.1l10-10c.6-.6 1.5-.6 2.1 0l6 6c.6.6.6 1.5 0 2.1L13 20" />
            <path d="M6 11l7 7" />
          </svg>
        </button>
      </div>

      {(tool === "pen" || tool === "marker") && (
        <>
          <span class="sketch-dock__sep" aria-hidden="true" />
          <div
            class="sketch-dock__group"
            role="group"
            aria-label="Ink colour"
          >
            {swatches.map((hex, idx) => {
              const selected = activeSlot === idx;
              return (
                <button
                  key={`${tool}-${idx}`}
                  type="button"
                  class={`sketch-swatch${selected ? " is-selected" : ""}`}
                  style={{ backgroundColor: hex }}
                  aria-label={swatchLabels[idx] ?? hex}
                  aria-pressed={selected}
                  onClick={() => onSelectSwatch(idx)}
                />
              );
            })}
            {tool === "pen" && (
              <button
                type="button"
                class={`sketch-nib-btn${isBoldNib ? " is-bold" : ""}`}
                onClick={onToggleNib}
                aria-label={isBoldNib
                  ? "Bold nib active — switch to fine"
                  : "Fine nib active — switch to bold"}
                aria-pressed={isBoldNib}
                data-tip={isBoldNib ? "Fine nib" : "Bold nib"}
              >
                <span class="sketch-nib-btn__dot" aria-hidden="true" />
              </button>
            )}
          </div>
        </>
      )}

      <span class="sketch-dock__sep" aria-hidden="true" />

      <div class="sketch-dock__group">
        <button
          type="button"
          class="sketch-util-btn"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="Undo sketch step"
          data-tip="Undo"
        >
          <i class="fa fa-rotate-left" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="sketch-util-btn sketch-util-btn--quiet"
          onClick={onClear}
          disabled={!canClear}
          aria-label="Clear canvas"
          data-tip="Clear"
          data-tip-align="right"
        >
          <i class="fa fa-trash-can" aria-hidden="true"></i>
        </button>
      </div>
    </div>
  );
}
