/**
 * Pure presentational Topic Node Inspector drawer.
 *
 * Surfaces topic rename, emoji swap, focus/merge/remove controls, direct
 * concept links, speaker voices, matching transcript snippets, related tasks,
 * and 1-tap "Ask about" follow-up.
 */

import { MAX_LABEL_LENGTH } from "@core/orchestration/conversation-ops.ts";
import { type EdgeKind, edgePhrase } from "@core/types/edge.ts";
import { speakerColor } from "@core/theme/speakerColors.ts";
import type { TopicEvidence } from "@utils/topicMatch.ts";

export const QUICK_EMOJIS = [
  "✨",
  "💡",
  "🎯",
  "🧭",
  "🔥",
  "⚡",
  "🧩",
  "📌",
  "🛠️",
  "📣",
  "🌱",
  "🧠",
  "🗓️",
  "⚖️",
  "🚧",
  "💬",
] as const;

export interface TopicNodeItem {
  id: string;
  label: string;
  emoji?: string;
  aliases?: string[];
}

export interface ConnectedTopicEntry {
  edge: {
    id?: string;
    source_topic_id: string;
    target_topic_id: string;
    kind?: EdgeKind;
  };
  edgeId: string;
  peer: TopicNodeItem;
  dir: "in" | "out";
}

export interface TopicNodeInspectorProps {
  node: TopicNodeItem;
  readOnly: boolean;
  isFocused: boolean;
  connectedEntries: ConnectedTopicEntry[];
  otherTopics: TopicNodeItem[];
  evidence: TopicEvidence | null;
  speakers: string[];
  isRenaming: boolean;
  renameValue: string;
  editingEmoji: boolean;
  customEmojiValue: string;
  pickingMerge: boolean;
  pickingLinkTarget: boolean;
  quickLinkedLabel: string;
  onClose: () => void;
  onToggleEmojiPicker: () => void;
  onCustomEmojiInput: (value: string) => void;
  onApplyEmoji: (emoji: string) => void;
  onStartRename: () => void;
  onRenameInput: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onToggleFocus: () => void;
  onToggleMergePicker: () => void;
  onMergeInto: (targetId: string) => void;
  onRemove: () => void;
  onToggleLinkPicker: () => void;
  onQuickLinkedLabelInput: (value: string) => void;
  onConnectNewTopic: () => void;
  onConnectExisting: (targetId: string) => void;
  onSelectEdge: (edgeId: string) => void;
  onUnlinkEdge: (
    sourceId: string,
    targetId: string,
    peerLabel: string,
  ) => void;
  onSelectPeer: (peerId: string) => void;
  onFilterSpeaker: (voice: string) => void;
  onJumpToTranscript: (turnIndex: number) => void;
  onCreateAction: (primaryVoice?: string) => void;
  onAskAbout: () => void;
}

export default function TopicNodeInspector({
  node,
  readOnly,
  isFocused,
  connectedEntries,
  otherTopics,
  evidence,
  speakers,
  isRenaming,
  renameValue,
  editingEmoji,
  customEmojiValue,
  pickingMerge,
  pickingLinkTarget,
  quickLinkedLabel,
  onClose,
  onToggleEmojiPicker,
  onCustomEmojiInput,
  onApplyEmoji,
  onStartRename,
  onRenameInput,
  onCommitRename,
  onCancelRename,
  onToggleFocus,
  onToggleMergePicker,
  onMergeInto,
  onRemove,
  onToggleLinkPicker,
  onQuickLinkedLabelInput,
  onConnectNewTopic,
  onConnectExisting,
  onSelectEdge,
  onUnlinkEdge,
  onSelectPeer,
  onFilterSpeaker,
  onJumpToTranscript,
  onCreateAction,
  onAskAbout,
}: TopicNodeInspectorProps) {
  return (
    <aside class="topic-node-detail" aria-live="polite">
      <button
        type="button"
        class="topic-node-detail__close"
        onClick={onClose}
        aria-label="Close topic details"
      >
        <i class="fa fa-xmark" aria-hidden="true"></i>
      </button>

      <div class="topic-node-detail__head">
        <button
          type="button"
          class={`topic-node-detail__emoji ${!readOnly ? "is-editable" : ""} ${
            editingEmoji ? "is-open" : ""
          }`}
          onClick={onToggleEmojiPicker}
          title={!readOnly ? "Change emoji" : undefined}
          aria-label={!readOnly ? "Change topic emoji" : undefined}
          disabled={readOnly}
        >
          {node.emoji || "✨"}
        </button>

        <div class="min-w-0 flex-1 pr-6">
          {isRenaming && !readOnly
            ? (
              <div class="topic-node-rename-row">
                <input
                  type="text"
                  class="topic-node-rename-input"
                  value={renameValue}
                  onInput={(e) =>
                    onRenameInput((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onCommitRename();
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      onCancelRename();
                    }
                  }}
                  maxLength={MAX_LABEL_LENGTH}
                  aria-label="Topic name"
                  autoFocus
                />
                <div class="topic-node-rename-btns">
                  <button
                    type="button"
                    class="topic-node-rename-btn is-save"
                    onClick={onCommitRename}
                    disabled={!renameValue.trim()}
                    aria-label="Save topic name"
                  >
                    <i class="fa fa-check" aria-hidden="true"></i>
                  </button>
                  <button
                    type="button"
                    class="topic-node-rename-btn"
                    onClick={onCancelRename}
                    aria-label="Cancel rename"
                  >
                    <i class="fa fa-xmark" aria-hidden="true"></i>
                  </button>
                </div>
              </div>
            )
            : (
              <h4
                class={!readOnly ? "is-editable" : ""}
                onClick={() => {
                  if (!readOnly) onStartRename();
                }}
                title={!readOnly ? "Click to rename" : undefined}
              >
                {node.label}
              </h4>
            )}
          <p class="topic-node-detail__sub">
            {connectedEntries.length === 0
              ? "Standalone thread"
              : `${connectedEntries.length} ${
                connectedEntries.length === 1 ? "link" : "links"
              }`}
            {evidence && evidence.mentions.length > 0 &&
              ` · ${evidence.mentions.length} ${
                evidence.mentions.length === 1 ? "mention" : "mentions"
              }`}
          </p>
          {!!node.aliases?.length && (
            <p class="topic-node-detail__aliases">
              Merged: {node.aliases.join(", ")}
            </p>
          )}
        </div>
      </div>

      {/* Inline emoji swap drawer */}
      {editingEmoji && !readOnly && (
        <div class="topic-node-subdrawer">
          <div class="topic-emoji-grid">
            {QUICK_EMOJIS.map((em) => (
              <button
                type="button"
                key={em}
                class={`topic-emoji-choice ${
                  node.emoji === em ? "is-current" : ""
                }`}
                onClick={() => onApplyEmoji(em)}
              >
                {em}
              </button>
            ))}
          </div>
          <div class="topic-emoji-custom-row">
            <input
              type="text"
              value={customEmojiValue}
              onInput={(e) =>
                onCustomEmojiInput((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onApplyEmoji(customEmojiValue);
              }}
              placeholder="Any emoji…"
              maxLength={16}
              aria-label="Custom emoji"
            />
            <button
              type="button"
              class="topic-node-action"
              onClick={() => onApplyEmoji(customEmojiValue)}
              disabled={!customEmojiValue.trim()}
            >
              Use
            </button>
          </div>
        </div>
      )}

      {/* Primary actions — 3 roomy actions + detached warm-rose delete button */}
      <div class="topic-node-actions-row">
        <div class="topic-node-detail__actions">
          <button
            type="button"
            class={`topic-node-action ${isFocused ? "is-active" : ""}`}
            onClick={onToggleFocus}
          >
            <i class="fa fa-compass" aria-hidden="true"></i>
            <span>{isFocused ? "Unfocus" : "Focus"}</span>
          </button>

          {!readOnly && (
            <button
              type="button"
              class="topic-node-action"
              onClick={onStartRename}
            >
              <i class="fa fa-pen" aria-hidden="true"></i>
              <span>Rename</span>
            </button>
          )}

          {!readOnly && otherTopics.length > 0 && (
            <button
              type="button"
              class={`topic-node-action ${pickingMerge ? "is-active" : ""}`}
              onClick={onToggleMergePicker}
            >
              <i class="fa fa-compress" aria-hidden="true"></i>
              <span>Merge</span>
            </button>
          )}
        </div>

        {!readOnly && (
          <button
            type="button"
            class="topic-node-delete-btn"
            onClick={onRemove}
            aria-label="Remove topic"
            title="Remove topic (Delete)"
          >
            <i class="fa fa-trash-can" aria-hidden="true"></i>
          </button>
        )}
      </div>

      {/* Inline connect drawer — link to existing OR sprout a brand-new linked topic */}
      {pickingLinkTarget && !readOnly && (
        <div class="topic-node-subdrawer">
          <div class="topic-node-section-label">
            Connect to a new topic:
          </div>
          <div class="topic-emoji-custom-row">
            <input
              type="text"
              value={quickLinkedLabel}
              onInput={(e) =>
                onQuickLinkedLabelInput((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onConnectNewTopic();
              }}
              placeholder="Type a new concept…"
              maxLength={MAX_LABEL_LENGTH}
              aria-label="New connected topic name"
            />
            <button
              type="button"
              class="topic-node-action"
              onClick={onConnectNewTopic}
              disabled={!quickLinkedLabel.trim()}
            >
              Add
            </button>
          </div>
          {otherTopics.length > 0 && (
            <>
              <div class="topic-node-section-label">
                Or pick one below (or tap on map):
              </div>
              <div class="topic-node-picker-list">
                {otherTopics.map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    class="topic-node-picker-chip"
                    onClick={() => onConnectExisting(t.id)}
                  >
                    <span>{t.emoji || "✨"}</span>
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Accessible merge picker */}
      {pickingMerge && !readOnly && otherTopics.length > 0 && (
        <div class="topic-node-subdrawer">
          <div class="topic-node-section-label">
            Merge "{node.label}" into:
          </div>
          <div class="topic-node-picker-list">
            {otherTopics.map((t) => (
              <button
                type="button"
                key={t.id}
                class="topic-node-picker-chip"
                onClick={() => onMergeInto(t.id)}
              >
                <span>{t.emoji || "✨"}</span>
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Scrollable evidence & relationships body */}
      <div class="topic-node-detail__body">
        {/* Direct concept links — clear 2-line rows, never cramped */}
        <div class="topic-node-section">
          <div class="topic-node-section-row">
            <span class="topic-node-section-label">
              Linked concepts{connectedEntries.length > 0
                ? ` (${connectedEntries.length})`
                : ""}
            </span>
            {!readOnly && (
              <button
                type="button"
                class="topic-bridge-btn"
                onClick={onToggleLinkPicker}
              >
                <i class="fa fa-plus" aria-hidden="true"></i>
                <span>Link</span>
              </button>
            )}
          </div>
          {connectedEntries.length > 0
            ? (
              <div class="topic-node-detail__links">
                {connectedEntries.map(({ edge, edgeId, peer, dir }) => (
                  <div key={edgeId} class="topic-node-link-card">
                    <div class="topic-node-link-card__top">
                      <button
                        type="button"
                        class="topic-node-link-verb-pill"
                        title={!readOnly
                          ? "Change link type or flip direction"
                          : undefined}
                        onClick={() =>
                          onSelectEdge(edgeId)}
                      >
                        <span>
                          {dir === "out" ? "→" : "←"} {edgePhrase(edge.kind)}
                        </span>
                        {!readOnly && (
                          <i class="fa fa-pen" aria-hidden="true"></i>
                        )}
                      </button>
                      {!readOnly && (
                        <button
                          type="button"
                          class="topic-node-link-unlink"
                          aria-label={`Unlink ${peer.label}`}
                          title="Remove link"
                          onClick={() =>
                            onUnlinkEdge(
                              edge.source_topic_id,
                              edge.target_topic_id,
                              peer.label,
                            )}
                        >
                          <i class="fa fa-xmark" aria-hidden="true"></i>
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      class="topic-node-link-card__peer"
                      onClick={() =>
                        onSelectPeer(peer.id)}
                    >
                      <span class="topic-node-link-card__emoji">
                        {peer.emoji || "•"}
                      </span>
                      <span class="topic-node-link-card__name">
                        {peer.label}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            )
            : (
              <p class="topic-node-empty-hint">
                No links yet — tap Link to connect another concept.
              </p>
            )}
        </div>

        {/* Voices — clickable to filter Transcript */}
        {evidence && evidence.voices.length > 0 && (
          <div class="topic-node-section">
            <div class="topic-node-section-label">Brought up by</div>
            <div class="topic-node-voices">
              {evidence.voices.slice(0, 5).map((voice) => (
                <button
                  type="button"
                  key={voice}
                  class="topic-voice-pill topic-voice-pill--btn"
                  title={`Filter transcript to ${voice}`}
                  onClick={() => onFilterSpeaker(voice)}
                >
                  <span
                    class="topic-voice-pill__dot"
                    style={{
                      backgroundColor: speakerColor(voice, speakers),
                    }}
                  />
                  {voice}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Transcript snippets (click to jump!) */}
        {evidence && evidence.mentions.length > 0 && (
          <div class="topic-node-section">
            <div class="topic-node-section-label">In transcript</div>
            <div class="topic-node-mentions">
              {evidence.mentions.slice(0, 2).map((m) => (
                <button
                  type="button"
                  key={`${m.turnIndex}`}
                  class="topic-node-mention-btn"
                  style={m.speaker
                    ? {
                      "--mention-accent": speakerColor(m.speaker, speakers),
                    }
                    : undefined}
                  onClick={() => onJumpToTranscript(m.turnIndex)}
                >
                  {m.speaker && <strong>{m.speaker}:</strong>}
                  <span>“{m.excerpt}”</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Related tasks + quiet footer follow-up */}
        <div class="topic-node-section">
          <div class="topic-node-section-row">
            <span class="topic-node-section-label">Related tasks</span>
            {!readOnly && (
              <button
                type="button"
                class="topic-bridge-btn"
                onClick={() => onCreateAction(evidence?.voices[0])}
              >
                <i class="fa fa-plus" aria-hidden="true"></i>
                <span>Task</span>
              </button>
            )}
          </div>
          {evidence && evidence.relatedActions.length > 0 && (
            <ul class="topic-node-actions-list">
              {evidence.relatedActions.slice(0, 3).map((item) => (
                <li
                  key={item.id}
                  class={item.status === "completed" ? "is-done" : ""}
                >
                  <span class="topic-node-action-dot" aria-hidden="true" />
                  <span class="truncate">{item.description}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div class="topic-node-ask-footer">
          <button
            type="button"
            class="topic-node-ask-btn"
            onClick={onAskAbout}
          >
            <i class="fa fa-comment" aria-hidden="true"></i>
            <span>Ask about “{node.label}”</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
