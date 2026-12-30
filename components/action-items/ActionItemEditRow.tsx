/**
 * ActionItemEditRow — inline editor for an action item row.
 *
 * The editor is the row, grown: same card, same spine — the textarea holds the
 * words where they already were and the extras unfold underneath (no second
 * box, no jump-cut). Enforces the same 500-char ceiling as quick-add.
 */

import { speakerTextColor } from "@core/theme/speakerColors.ts";
import { DOT_COLORS } from "@utils/actionTags.ts";
import { soundHover, soundTick } from "@utils/sound.ts";

export interface ActionItemEditRowProps {
  description: string;
  assignee: string;
  color: string | null;
  speakers: string[];
  onDescriptionChange: (value: string) => void;
  onAssigneeChange: (value: string) => void;
  onColorChange: (color: string | null) => void;
  onSave: () => void;
  onCancel: () => void;
}

export default function ActionItemEditRow({
  description,
  assignee,
  color,
  speakers,
  onDescriptionChange,
  onAssigneeChange,
  onColorChange,
  onSave,
  onCancel,
}: ActionItemEditRowProps) {
  return (
    <div class="action-edit relative z-[2]">
      <textarea
        aria-label="Edit description"
        maxLength={500}
        value={description}
        ref={(el) => {
          if (!el) return;
          // Auto-grow to fit the words (no scrollbar, no resize nub)
          el.style.height = "auto";
          el.style.height = `${el.scrollHeight}px`;
          // First mount: focus with the caret at the END (autoFocus lands it at the start)
          if (el.dataset.focused !== "true") {
            el.dataset.focused = "true";
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
          }
        }}
        onInput={(e) => {
          const field = e.target as HTMLTextAreaElement;
          onDescriptionChange(field.value);
          field.style.height = "auto";
          field.style.height = `${field.scrollHeight}px`;
          soundTick();
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            onSave();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        onBlur={(e) => {
          const related = (e as FocusEvent)
            .relatedTarget as HTMLElement | null;
          // Don't save if focus moved to controls inside THIS editor (.action-edit).
          if (related && related.closest(".action-edit")) return;
          if ((e.target as HTMLTextAreaElement).value.trim()) {
            onSave();
          } else {
            onCancel();
          }
        }}
        placeholder="What needs doing?"
        class="action-edit-text"
      />

      {/* Everything below the words unfolds in — who + color chips, then actions. */}
      <div class="action-edit-extras">
        <div class="action-edit-extras-inner">
          <div class="action-edit-meta">
            <label
              class={`action-edit-chip${assignee.trim() ? " has-value" : ""}`}
            >
              <i
                class="fa fa-at"
                aria-hidden="true"
                // Identity echo: the sigil wears the person's color once a name exists
                style={assignee.trim()
                  ? {
                    color: speakerTextColor(assignee.trim(), speakers),
                  }
                  : undefined}
              >
              </i>
              <input
                type="text"
                value={assignee}
                onInput={(e) => {
                  onAssigneeChange((e.target as HTMLInputElement).value);
                  soundTick();
                }}
                placeholder="who"
                aria-label="Person"
                class="action-edit-chip-input"
              />
            </label>
            <div
              class="action-color-picker"
              role="group"
              aria-label="Pick a color"
            >
              {DOT_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  class={`action-color-swatch${
                    color === c ? " is-selected" : ""
                  }`}
                  style={{ "--dot-color": c }}
                  aria-label="Set this item's color"
                  onMouseEnter={soundHover}
                  onClick={(e) => {
                    e.stopPropagation();
                    onColorChange(color === c ? null : c);
                    soundTick();
                  }}
                />
              ))}
            </div>
          </div>

          <div class="action-edit-footer">
            <button
              type="button"
              onMouseEnter={soundHover}
              onClick={(e) => {
                e.stopPropagation();
                onCancel();
              }}
              class="action-edit-cancel"
            >
              Cancel
            </button>
            <button
              type="button"
              onMouseEnter={soundHover}
              onClick={(e) => {
                e.stopPropagation();
                onSave();
              }}
              disabled={!description.trim()}
              class="action-edit-save"
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
