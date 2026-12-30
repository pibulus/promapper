/**
 * ActionItemRow — display row for a single action item (grip rail, checkbox,
 * tokenized sentence with #tag chips, @person + color dot, inline actions, and
 * AI self-checkoff disclosure).
 */

import { useEffect, useRef } from "preact/hooks";
import type { ActionItem } from "@core/types/action-item.ts";
import { speakerColor, speakerTextColor } from "@core/theme/speakerColors.ts";
import { DOT_COLORS, tokenizeActionText } from "@utils/actionTags.ts";
import { soundHover } from "@utils/sound.ts";

export interface ActionItemRowProps {
  item: ActionItem;
  index: number;
  speakers: string[];
  canDrag: boolean;
  readOnly: boolean;
  isPopping: boolean;
  isExpanded: boolean;
  isPickingColor: boolean;
  isReasonExpanded: boolean;
  onHandlePointerDown: (event: PointerEvent, id: string) => void;
  onToggle: (id: string) => void;
  onSelect: (index: number) => void;
  onToggleExpand: (id: string) => void;
  onStartEdit: (
    id: string,
    description: string,
    assignee: string | null,
    color: string | null,
  ) => void;
  onStartPickColor: (id: string) => void;
  onPickColor: (id: string, color: string | null) => void;
  onDelete: (id: string) => void;
  onToggleReason: (id: string) => void;
}

export default function ActionItemRow({
  item,
  index,
  speakers,
  canDrag,
  readOnly,
  isPopping,
  isExpanded,
  isPickingColor,
  isReasonExpanded,
  onHandlePointerDown,
  onToggle,
  onSelect,
  onToggleExpand,
  onStartEdit,
  onStartPickColor,
  onPickColor,
  onDelete,
  onToggleReason,
}: ActionItemRowProps) {
  // Set when a mouse pointerdown already toggled the checkbox, so the click
  // that follows doesn't double-toggle. Cleared on pointercancel, pointerleave,
  // and after a 400ms fallback so dragging the pointer off the button after
  // pointerdown can never swallow a subsequent click.
  const checkboxHandledByPointer = useRef(false);
  const checkboxGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  function clearCheckboxPointerGuard() {
    if (checkboxGuardTimerRef.current !== null) {
      clearTimeout(checkboxGuardTimerRef.current);
      checkboxGuardTimerRef.current = null;
    }
    checkboxHandledByPointer.current = false;
  }

  useEffect(() => clearCheckboxPointerGuard, []);

  const hasMeta = Boolean(item.assignee || item.color || isPickingColor);

  return (
    <div class="grid grid-cols-[auto_auto_1fr] gap-2 items-start relative z-[2]">
      {/* Left-rail Drag Handle (mouse/pen: press to grab; touch: long-press the row) */}
      <div class="action-item-rail flex items-center pt-1">
        {canDrag
          ? (
            <i
              class="fa fa-grip-vertical drag-handle"
              title="Drag to reorder"
              onPointerDown={(e) => onHandlePointerDown(e, item.id)}
            >
            </i>
          )
          : <div class="drag-handle-placeholder"></div>}
      </div>

      {/* Checkbox leads the item beside the quiet left rail */}
      <div class="flex items-center pt-0.5">
        <button
          type="button"
          onMouseEnter={soundHover}
          disabled={readOnly}
          onPointerDown={(event) => {
            event.stopPropagation();
            if (event.pointerType === "mouse") {
              event.preventDefault();
              clearCheckboxPointerGuard();
              checkboxHandledByPointer.current = true;
              checkboxGuardTimerRef.current = setTimeout(() => {
                checkboxGuardTimerRef.current = null;
                checkboxHandledByPointer.current = false;
              }, 400);
              onToggle(item.id);
            }
          }}
          onPointerCancel={clearCheckboxPointerGuard}
          onPointerLeave={clearCheckboxPointerGuard}
          onClick={(event) => {
            event.stopPropagation();
            if (checkboxHandledByPointer.current) {
              clearCheckboxPointerGuard();
              return;
            }
            onToggle(item.id);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            onToggle(item.id);
          }}
          class={`action-item-checkbox-button${
            item.status === "completed" ? " is-checked" : ""
          }${isPopping ? " is-popping" : ""}`}
          title={item.assignee ? `Assigned to ${item.assignee}` : undefined}
          role="checkbox"
          aria-checked={item.status === "completed"}
          aria-label={`Mark ${item.description} as ${
            item.status === "completed" ? "pending" : "completed"
          }`}
        >
          {item.status === "completed" && (
            <i class="fa fa-check" aria-hidden="true"></i>
          )}
        </button>
      </div>

      {/* Content */}
      <div class="action-item-content flex flex-col gap-1.5 min-w-0 w-full">
        {
          /* Two-line clamp keeps every row the same shape. Desktop: click words
            to edit in place. Touch: tap unclamps to read without popping keyboard. */
        }
        <p
          class={`action-item-description leading-relaxed${
            item.status === "completed" ? " is-completed" : ""
          }${isExpanded ? " is-expanded" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(index);
            if (matchMedia("(hover: none)").matches) {
              onToggleExpand(item.id);
              return;
            }
            onStartEdit(
              item.id,
              item.description,
              item.assignee,
              item.color ?? null,
            );
          }}
          title={item.description}
        >
          {tokenizeActionText(item.description).map((token, ti) =>
            token.kind === "tag"
              ? (
                <span key={ti} class="action-tag-chip">
                  #{token.value}
                </span>
              )
              : <span key={ti}>{token.raw}</span>
          )}
        </p>

        {/* Metadata + inline row controls on the right edge (clear of text) */}
        {(hasMeta || !readOnly) && (
          <div class="action-item-footer">
            <div class="action-item-meta">
              {item.assignee && (
                <span
                  class="action-person-chip"
                  style={{
                    "--person-color": speakerColor(item.assignee, speakers),
                    "--person-text": speakerTextColor(item.assignee, speakers),
                  }}
                >
                  @{item.assignee}
                </span>
              )}
              {isPickingColor
                ? (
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
                          item.color === c ? " is-selected" : ""
                        }`}
                        style={{ "--dot-color": c }}
                        aria-label="Set this item's color"
                        onMouseEnter={soundHover}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPickColor(item.id, item.color === c ? null : c);
                        }}
                      />
                    ))}
                  </div>
                )
                : item.color && (
                  <button
                    type="button"
                    onMouseEnter={soundHover}
                    class="action-color-dot"
                    style={{ "--dot-color": item.color }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartPickColor(item.id);
                    }}
                    data-tip="Change color"
                    aria-label="Change this item's color"
                  />
                )}
            </div>

            {!readOnly && (
              <div
                class={`action-item-actions${
                  isPickingColor ? " is-hidden" : ""
                }`}
              >
                {!item.color && item.status === "pending" && (
                  <button
                    type="button"
                    onMouseEnter={soundHover}
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartPickColor(item.id);
                    }}
                    class="action-item-icon-btn"
                    aria-label={`Add a color to "${item.description}"`}
                    title="Add a color"
                  >
                    <i class="fa fa-circle text-xs" aria-hidden="true"></i>
                  </button>
                )}
                <button
                  type="button"
                  onMouseEnter={soundHover}
                  onClick={(e) => {
                    e.stopPropagation();
                    onStartEdit(
                      item.id,
                      item.description,
                      item.assignee,
                      item.color ?? null,
                    );
                  }}
                  class="action-item-icon-btn"
                  aria-label={`Edit "${item.description}"`}
                  title="Edit"
                >
                  <i class="fa fa-pencil text-xs" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  onMouseEnter={soundHover}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(item.id);
                  }}
                  class="action-item-icon-btn action-item-icon-btn--delete"
                  aria-label={`Delete "${item.description}"`}
                  title="Delete (undoable)"
                >
                  <i class="fa fa-times text-xs" aria-hidden="true"></i>
                </button>
              </div>
            )}
          </div>
        )}

        {/* AI self-checkoff disclosure chip */}
        {item.ai_checked && (
          <div class="action-item-ai" aria-live="polite">
            <button
              type="button"
              onMouseEnter={soundHover}
              class="action-item-chip action-item-chip--ai px-3 py-1 rounded text-xs"
              aria-expanded={isReasonExpanded}
              onClick={() => onToggleReason(item.id)}
              title="This updated itself from the conversation — tap for why"
            >
              {item.status === "completed"
                ? "ticked itself off"
                : "reopened itself"}
            </button>
            {isReasonExpanded && item.checked_reason && (
              <p class="action-item-ai-reason">
                "{item.checked_reason}"
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
