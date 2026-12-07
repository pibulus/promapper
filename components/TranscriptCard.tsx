/**
 * TranscriptCard Component
 * Displays conversation transcript with speaker highlighting
 */

import { copyToClipboard } from "../utils/toast.ts";
import { formatTranscriptSafe } from "../utils/sanitize.ts";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { openReader } from "@signals/readerStore.ts";
import { conversationData } from "@signals/conversationStore.ts";
import {
  activeSpeakerFilter,
  activeTopicId,
  clearActiveTopic,
  filterTranscriptBySpeaker,
  jumpToTranscriptTurn,
} from "@signals/topicLensStore.ts";
import { computeTalkShare } from "@core/orchestration/talk-share.ts";
import { speakerColor } from "@core/theme/speakerColors.ts";
import { matchTopicEvidence } from "@utils/topicMatch.ts";
import Modal from "./Modal.tsx";

interface TranscriptCardProps {
  transcript: {
    text: string;
    speakers?: string[];
  } | null;
  onRenameSpeaker?: (oldName: string, newName: string) => void;
}

export default function TranscriptCard(
  { transcript, onRenameSpeaker }: TranscriptCardProps,
) {
  const editingSpeaker = useSignal<string | null>(null);
  const speakerName = useSignal("");
  const cardRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const data = conversationData.value;
  const activeTopic = activeTopicId.value
    ? data?.nodes.find((n) => n.id === activeTopicId.value) ?? null
    : null;
  const topicEvidence = activeTopic
    ? matchTopicEvidence(activeTopic, data)
    : null;

  // Highlight matching speaker turns & apply optional speaker filter from Voices
  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;
    const utterances = container.querySelectorAll<HTMLElement>(
      ".transcript-utterance",
    );
    const matching = topicEvidence?.matchingTurnIndices;
    const speakerFilter = activeSpeakerFilter.value;
    utterances.forEach((el, idx) => {
      const hit = Boolean(matching && matching.has(idx));
      el.classList.toggle("is-topic-match", hit);
      const spk = el.querySelector<HTMLElement>("[data-speaker]")?.dataset
        .speaker;
      el.classList.toggle(
        "is-speaker-hidden",
        Boolean(speakerFilter && spk !== speakerFilter),
      );
    });
  }, [activeTopicId.value, activeSpeakerFilter.value, transcript?.text]);

  // Smooth-scroll & pulse a specific turn when clicked from the Map inspector
  useEffect(() => {
    const req = jumpToTranscriptTurn.value;
    if (!req) return;
    const container = contentRef.current;
    if (!container) return;
    const utterances = container.querySelectorAll<HTMLElement>(
      ".transcript-utterance",
    );
    const target = utterances[req.turnIndex];
    if (!target) return;
    cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setTimeout(() => {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.remove("is-topic-jump");
      // Force reflow so repeat clicks replay the pulse
      void target.offsetWidth;
      target.classList.add("is-topic-jump");
    }, 120);
  }, [jumpToTranscriptTurn.value?.nonce]);

  function startRename(speaker: string) {
    editingSpeaker.value = speaker;
    speakerName.value = speaker;
  }

  function cancelRename() {
    editingSpeaker.value = null;
    speakerName.value = "";
  }

  function saveRename() {
    const oldName = editingSpeaker.value;
    const newName = speakerName.value.trim();

    if (!oldName || !newName || newName === oldName) {
      cancelRename();
      return;
    }

    onRenameSpeaker?.(oldName, newName);
    if (activeSpeakerFilter.value === oldName) {
      activeSpeakerFilter.value = newName;
    }
    cancelRename();
  }

  const speakerCount = transcript?.speakers?.length ?? 0;

  return (
    <div class="w-full h-full" ref={cardRef}>
      <div class="dashboard-card">
        <div class="dashboard-card-header">
          <div class="card-header-title">
            <span class="card-header-icon" aria-hidden="true">
              <i class="fa fa-align-left"></i>
            </span>
            <h3 class="card-header-heading">Transcript</h3>
            {speakerCount > 0 && (
              <span class="card-header-count">
                {speakerCount} {speakerCount === 1 ? "voice" : "voices"}
              </span>
            )}
          </div>
          <div class="card-header-actions">
            <button
              type="button"
              onClick={() =>
                transcript?.text && openReader({
                  title: "Transcript",
                  html: formatTranscriptSafe(
                    transcript.text,
                    transcript.speakers ?? [],
                  ),
                  mono: true,
                })}
              class="cursor-pointer"
              data-tip="Read full-screen"
              aria-label="Expand transcript"
              disabled={!transcript?.text}
            >
              <i
                class="fa fa-up-right-and-down-left-from-center"
                aria-hidden="true"
              >
              </i>
            </button>
            <button
              type="button"
              onClick={() =>
                transcript?.text && copyToClipboard(transcript.text)}
              class="cursor-pointer"
              data-tip="Copy transcript"
              data-tip-align="right"
              aria-label="Copy transcript"
              disabled={!transcript?.text}
            >
              <i class="fa fa-copy" aria-hidden="true"></i>
            </button>
          </div>
        </div>
        <div class="dashboard-card-body card-scroll">
          {!transcript?.text || transcript.text.trim() === ""
            ? (
              <div class="empty-state">
                <div class="empty-state-icon">
                  <i class="fa fa-file-lines" aria-hidden="true"></i>
                </div>
                <div class="empty-state-text">Quiet here</div>
              </div>
            )
            : (() => {
              const speakerFilter = activeSpeakerFilter.value;
              const activeShare = speakerFilter
                ? computeTalkShare(
                  transcript.text,
                  transcript.speakers ?? [],
                ).find((s) => s.speaker === speakerFilter)
                : null;
              return (
                <div class="relative">
                  {activeTopic && topicEvidence &&
                    topicEvidence.mentions.length > 0 && (
                    <div class="board-topic-lens-bar" role="status">
                      <span>
                        {activeTopic.emoji || "✨"}{" "}
                        <strong>{activeTopic.label}</strong> ·{" "}
                        {topicEvidence.mentions.length}{" "}
                        {topicEvidence.mentions.length === 1
                          ? "mention"
                          : "mentions"}
                      </span>
                      <button
                        type="button"
                        class="board-topic-lens-clear"
                        onClick={() =>
                          clearActiveTopic()}
                        aria-label="Clear topic highlight"
                      >
                        <i class="fa fa-xmark" aria-hidden="true"></i>
                      </button>
                    </div>
                  )}
                  {speakerFilter && (
                    <div class="board-topic-lens-bar" role="status">
                      <span class="flex items-center gap-2 min-w-0">
                        <span
                          class="card-back-speaker-dot"
                          style={{
                            backgroundColor: speakerColor(
                              speakerFilter,
                              transcript.speakers ?? [],
                            ),
                          }}
                          aria-hidden="true"
                        />
                        <strong class="truncate">{speakerFilter}</strong>
                        {activeShare && (
                          <span>
                            · {activeShare.turns}{" "}
                            {activeShare.turns === 1 ? "turn" : "turns"}
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        class="board-topic-lens-clear"
                        onClick={() =>
                          filterTranscriptBySpeaker(null)}
                        aria-label="Show all speakers"
                      >
                        <i class="fa fa-xmark" aria-hidden="true"></i>
                      </button>
                    </div>
                  )}
                  <div
                    ref={contentRef}
                    class="whitespace-pre-wrap leading-relaxed transcript-content"
                    onClick={(e) => {
                      const el = (e.target as HTMLElement).closest(
                        "[data-speaker]",
                      ) as HTMLElement | null;
                      if (el?.dataset.speaker && onRenameSpeaker) {
                        startRename(el.dataset.speaker);
                      }
                    }}
                    dangerouslySetInnerHTML={{
                      __html: formatTranscriptSafe(
                        transcript.text,
                        transcript.speakers ?? [],
                      ),
                    }}
                  />
                </div>
              );
            })()}
        </div>
      </div>

      {/* Rename speaker — opened by tapping a name in the transcript */}
      <Modal
        open={editingSpeaker.value !== null}
        onClose={cancelRename}
        titleId="rename-speaker-title"
        panelClass="rename-speaker-modal"
      >
        <div class="rename-speaker-stack">
          <div class="rename-speaker-header">
            <span class="rename-speaker-badge" aria-hidden="true">
              <i class="fa fa-pen"></i>
            </span>
            <h3 id="rename-speaker-title" class="rename-speaker-title">
              Rename {editingSpeaker.value}
            </h3>
          </div>

          {/* Show other speakers for quick merge */}
          {transcript?.speakers && transcript.speakers.length > 1 && (
            <div class="rename-speaker-section">
              <p class="rename-speaker-label">Merge into</p>
              <div class="rename-speaker-pills">
                {transcript.speakers
                  .filter((s) => s !== editingSpeaker.value)
                  .map((speaker) => (
                    <button
                      key={speaker}
                      type="button"
                      onClick={() => {
                        speakerName.value = speaker;
                        saveRename();
                      }}
                      class="rename-speaker-pill"
                    >
                      {speaker}
                    </button>
                  ))}
              </div>
            </div>
          )}

          {/* Custom name input */}
          <div class="rename-speaker-section">
            <label for="rename-speaker-input" class="rename-speaker-label">
              New name
            </label>
            <input
              id="rename-speaker-input"
              type="text"
              value={speakerName.value}
              onInput={(e) =>
                speakerName.value = (e.target as HTMLInputElement).value}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveRename();
              }}
              class="rename-speaker-input"
              aria-label={`New name for ${editingSpeaker.value}`}
              placeholder="Type a new name…"
              autoFocus
            />
          </div>

          <div class="rename-speaker-actions">
            <button
              type="button"
              onClick={saveRename}
              class="btn btn--accent flex-1"
              disabled={!speakerName.value.trim()}
            >
              Rename everywhere
            </button>
            <button
              type="button"
              onClick={cancelRename}
              class="btn btn--secondary rename-speaker-cancel"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
