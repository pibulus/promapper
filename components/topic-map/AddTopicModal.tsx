/**
 * Pure presentational Add Topic modal (elevated zIndex so it always opens
 * above the Fullscreen Topic Map portal).
 */

import { MAX_LABEL_LENGTH } from "@core/orchestration/conversation-ops.ts";
import Modal from "../Modal.tsx";
import { QUICK_EMOJIS } from "./TopicNodeInspector.tsx";

export interface AddTopicModalProps {
  open: boolean;
  emoji: string;
  label: string;
  onEmojiInput: (value: string) => void;
  onLabelInput: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}

export default function AddTopicModal({
  open,
  emoji,
  label,
  onEmojiInput,
  onLabelInput,
  onClose,
  onSubmit,
}: AddTopicModalProps) {
  if (!open) return null;

  return (
    <Modal
      open
      onClose={onClose}
      titleId="add-topic-modal-title"
      panelClass="max-w-sm"
      zIndex={140}
    >
      <div class="modal-stack">
        <h3
          id="add-topic-modal-title"
          style={{
            margin: 0,
            fontSize: "var(--heading-size)",
            fontWeight: 700,
            color: "var(--color-text)",
          }}
        >
          Add topic
        </h3>
        <div class="flex items-center gap-2 mt-1">
          <input
            type="text"
            value={emoji}
            onInput={(event) =>
              onEmojiInput((event.target as HTMLInputElement).value)}
            placeholder="✨"
            maxLength={16}
            aria-label="Topic emoji"
            class="w-12 h-11 text-center text-xl shrink-0 border-[1.5px] border-[var(--line-ink-soft)] rounded-lg bg-[var(--paper-recessed)] focus:border-[var(--line-ink)] focus:bg-[var(--paper-cream)] focus:outline-none"
          />
          <input
            type="text"
            value={label}
            onInput={(event) =>
              onLabelInput((event.target as HTMLInputElement).value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") onSubmit();
            }}
            placeholder="New topic thread…"
            maxLength={MAX_LABEL_LENGTH}
            autoFocus
            aria-label="Topic name"
            class="flex-1 min-w-0 h-11 px-3 border-[1.5px] border-[var(--line-ink-soft)] rounded-lg bg-[var(--paper-recessed)] focus:border-[var(--line-ink)] focus:bg-[var(--paper-cream)] focus:outline-none text-sm font-medium"
          />
        </div>
        <div class="topic-emoji-grid mt-1">
          {QUICK_EMOJIS.slice(0, 8).map((em) => (
            <button
              type="button"
              key={em}
              class={`topic-emoji-choice ${emoji === em ? "is-current" : ""}`}
              onClick={() => onEmojiInput(em)}
            >
              {em}
            </button>
          ))}
        </div>
        <div class="modal-actions mt-3">
          <button
            type="button"
            class="btn btn--secondary"
            style={{ flex: 1 }}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            class="btn btn--primary"
            style={{ flex: 1 }}
            onClick={onSubmit}
            disabled={!label.trim()}
          >
            Add topic
          </button>
        </div>
      </div>
    </Modal>
  );
}
