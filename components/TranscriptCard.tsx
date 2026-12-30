/**
 * TranscriptCard Component
 *
 * Displays conversation transcript with speaker highlighting AND a first-class
 * inline "Speakers" tab for renaming, merging, and fixing diarization splits.
 * Clicking any speaker label inside the transcript lets you fix either that
 * single line OR rename/merge the speaker everywhere.
 */

import type { ComponentChildren } from "preact";
import { copyToClipboard, showUndoToast } from "../utils/toast.ts";
import { formatTranscriptSafe } from "../utils/sanitize.ts";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { openReader } from "@signals/readerStore.ts";
import {
  canUndo,
  conversationData,
  isViewingShared,
  undoLastMutation,
} from "@signals/conversationStore.ts";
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
import TranscriptBack from "./TranscriptBack.tsx";
import Modal from "./Modal.tsx";

interface TranscriptCardProps {
  transcript: {
    text: string;
    speakers?: string[];
  } | null;
  sizeControl?: ComponentChildren;
  onRenameSpeaker?: (oldName: string, newName: string) => void;
  onMergeSpeakers?: (sourceSpeakers: string[], targetSpeaker: string) => void;
  onReassignTurn?: (lineIndex: number, newSpeaker: string) => boolean;
}

export default function TranscriptCard({
  transcript,
  sizeControl,
  onRenameSpeaker,
  onMergeSpeakers,
  onReassignTurn,
}: TranscriptCardProps) {
  const activeTab = useSignal<"transcript" | "speakers">("transcript");
  const editingSpeaker = useSignal<string | null>(null);
  const editingLineIndex = useSignal<number | null>(null);
  const editScope = useSignal<"all" | "turn">("all");
  const speakerName = useSignal("");
  const cardRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const data = conversationData.value;
  const readOnly = isViewingShared.value;
  const speakers = transcript?.speakers ?? [];
  const activeTopic = activeTopicId.value
    ? data?.nodes.find((n) => n.id === activeTopicId.value) ?? null
    : null;
  const topicEvidence = activeTopic
    ? matchTopicEvidence(activeTopic, data)
    : null;

  // Reset to Transcript tab when switching conversations
  const convId = data?.conversation.id ?? "";
  useEffect(() => {
    activeTab.value = "transcript";
  }, [convId]);

  // Highlight matching speaker turns & apply optional speaker filter
  useEffect(() => {
    if (activeTab.value !== "transcript") return;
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
  }, [
    activeTab.value,
    activeTopicId.value,
    activeSpeakerFilter.value,
    transcript?.text,
  ]);

  // Smooth-scroll & pulse a specific turn when clicked from the Map inspector
  useEffect(() => {
    const req = jumpToTranscriptTurn.value;
    if (!req) return;
    activeTab.value = "transcript";
    const timer = setTimeout(() => {
      const container = contentRef.current;
      if (!container) return;
      const utterances = container.querySelectorAll<HTMLElement>(
        ".transcript-utterance",
      );
      const target = utterances[req.turnIndex];
      if (!target) return;
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.remove("is-topic-jump");
      void target.offsetWidth;
      target.classList.add("is-topic-jump");
    }, 120);
    return () => clearTimeout(timer);
  }, [jumpToTranscriptTurn.value?.nonce]);

  function startRename(speaker: string, lineIndex: number | null) {
    if (readOnly) return;
    editingSpeaker.value = speaker;
    editingLineIndex.value = lineIndex;
    editScope.value = "all";
    speakerName.value = speaker;
  }

  function cancelRename() {
    editingSpeaker.value = null;
    editingLineIndex.value = null;
    speakerName.value = "";
  }

  function handleRenameWithFeedback(oldName: string, newName: string) {
    const clean = newName.trim();
    if (!oldName || !clean || clean === oldName) return;
    const isMerge = speakers.includes(clean);
    if (isMerge && onMergeSpeakers) {
      onMergeSpeakers([oldName], clean);
    } else {
      onRenameSpeaker?.(oldName, clean);
    }
    if (activeSpeakerFilter.value === oldName) {
      activeSpeakerFilter.value = clean;
    }
    if (canUndo()) {
      showUndoToast(
        isMerge
          ? `Merged ${oldName} into ${clean}`
          : `Renamed ${oldName} to ${clean}`,
        undoLastMutation,
      );
    }
  }

  function handleMergeWithFeedback(
    sourceSpeakers: string[],
    targetSpeaker: string,
  ) {
    if (!onMergeSpeakers || sourceSpeakers.length === 0) return;
    onMergeSpeakers(sourceSpeakers, targetSpeaker);
    if (
      activeSpeakerFilter.value &&
      sourceSpeakers.includes(activeSpeakerFilter.value)
    ) {
      activeSpeakerFilter.value = targetSpeaker;
    }
    if (canUndo()) {
      const label = sourceSpeakers.length === 1
        ? `Merged ${sourceSpeakers[0]} into ${targetSpeaker}`
        : `Merged ${sourceSpeakers.length} speakers into ${targetSpeaker}`;
      showUndoToast(label, undoLastMutation);
    }
  }

  function saveSpeakerEdit(targetOverride?: string) {
    const oldName = editingSpeaker.value;
    const nextName = (targetOverride ?? speakerName.value).trim();
    const lineIdx = editingLineIndex.value;

    if (!oldName || !nextName || nextName === oldName) {
      cancelRename();
      return;
    }

    if (editScope.value === "turn" && lineIdx !== null && onReassignTurn) {
      const ok = onReassignTurn(lineIdx, nextName);
      if (ok && canUndo()) {
        showUndoToast(`Assigned line to ${nextName}`, undoLastMutation);
      }
    } else {
      handleRenameWithFeedback(oldName, nextName);
    }
    cancelRename();
  }

  const speakerCount = speakers.length;
  const hasText = Boolean(transcript?.text && transcript.text.trim() !== "");

  return (
    <div class="w-full h-full" ref={cardRef}>
      <div class="dashboard-card">
        <div class="dashboard-card-header">
          <div class="card-header-title">
            <span class="card-header-icon" aria-hidden="true">
              <i
                class={activeTab.value === "speakers"
                  ? "fa fa-users"
                  : "fa fa-align-left"}
              >
              </i>
            </span>
            <h3 class="card-header-heading">Transcript</h3>
            {speakerCount > 0 && (
              <button
                type="button"
                class="card-header-count card-header-count--btn"
                onClick={() => {
                  activeTab.value = activeTab.value === "speakers"
                    ? "transcript"
                    : "speakers";
                }}
                title="Manage & merge speakers"
              >
                {speakerCount} {speakerCount === 1 ? "voice" : "voices"}
              </button>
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
                    speakers,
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
            {sizeControl}
          </div>
        </div>

        {/* First-class Transcript | Speakers tab bar */}
        {hasText && (
          <div
            class="transcript-subtabs"
            role="tablist"
            aria-label="Transcript view"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab.value === "transcript"}
              class={`transcript-subtab${
                activeTab.value === "transcript" ? " is-active" : ""
              }`}
              onClick={() => (activeTab.value = "transcript")}
            >
              <i class="fa fa-align-left" aria-hidden="true"></i>
              <span>Transcript</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab.value === "speakers"}
              class={`transcript-subtab${
                activeTab.value === "speakers" ? " is-active" : ""
              }`}
              onClick={() => (activeTab.value = "speakers")}
            >
              <i class="fa fa-users" aria-hidden="true"></i>
              <span>Speakers</span>
              {speakerCount > 0 && (
                <span class="transcript-subtab__count">{speakerCount}</span>
              )}
            </button>
          </div>
        )}

        <div class="dashboard-card-body card-scroll">
          {!hasText
            ? (
              <div class="empty-state">
                <div class="empty-state-icon">
                  <i class="fa fa-file-lines" aria-hidden="true"></i>
                </div>
                <div class="empty-state-text">Quiet here</div>
              </div>
            )
            : activeTab.value === "speakers"
            ? (
              <TranscriptBack
                embedded
                text={transcript?.text ?? ""}
                speakers={speakers}
                activeSpeaker={activeSpeakerFilter.value}
                readOnly={readOnly}
                onSelectSpeaker={(speaker) => {
                  const next = activeSpeakerFilter.value === speaker
                    ? null
                    : speaker;
                  filterTranscriptBySpeaker(next);
                  if (next) activeTab.value = "transcript";
                }}
                onRenameSpeaker={handleRenameWithFeedback}
                onMergeSpeakers={handleMergeWithFeedback}
              />
            )
            : (() => {
              const speakerFilter = activeSpeakerFilter.value;
              const activeShare = speakerFilter
                ? computeTalkShare(
                  transcript!.text,
                  speakers,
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
                              speakers,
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
                      if (el?.dataset.speaker && onRenameSpeaker && !readOnly) {
                        const rawIdx = el.dataset.lineIndex;
                        const parsedIdx = rawIdx !== undefined
                          ? Number.parseInt(rawIdx, 10)
                          : NaN;
                        startRename(
                          el.dataset.speaker,
                          Number.isFinite(parsedIdx) ? parsedIdx : null,
                        );
                      }
                    }}
                    dangerouslySetInnerHTML={{
                      __html: formatTranscriptSafe(
                        transcript!.text,
                        speakers,
                      ),
                    }}
                  />
                </div>
              );
            })()}
        </div>
      </div>

      {/* Rename / Merge / Reassign single line — opened by tapping any speaker name */}
      <Modal
        open={editingSpeaker.value !== null}
        onClose={cancelRename}
        titleId="rename-speaker-title"
        panelClass="rename-speaker-modal"
      >
        <div class="rename-speaker-stack">
          <div class="rename-speaker-header">
            <span class="rename-speaker-badge" aria-hidden="true">
              <i class="fa fa-users"></i>
            </span>
            <h3 id="rename-speaker-title" class="rename-speaker-title">
              Edit {editingSpeaker.value}
            </h3>
          </div>

          {/* Scope switcher: Everywhere vs Just this line */}
          {editingLineIndex.value !== null && onReassignTurn && (
            <div
              class="rename-speaker-scope"
              role="tablist"
              aria-label="Speaker edit scope"
            >
              <button
                type="button"
                role="tab"
                aria-selected={editScope.value === "all"}
                class={`rename-speaker-scope__btn${
                  editScope.value === "all" ? " is-active" : ""
                }`}
                onClick={() => (editScope.value = "all")}
              >
                All lines by {editingSpeaker.value}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editScope.value === "turn"}
                class={`rename-speaker-scope__btn${
                  editScope.value === "turn" ? " is-active" : ""
                }`}
                onClick={() => (editScope.value = "turn")}
              >
                Just this line
              </button>
            </div>
          )}

          {/* Quick merge or reassign pills */}
          {speakers.length > 1 && (
            <div class="rename-speaker-section">
              <p class="rename-speaker-label">
                {editScope.value === "turn"
                  ? "Reassign this line to"
                  : "Merge into another speaker"}
              </p>
              <div class="rename-speaker-pills">
                {speakers
                  .filter((s) => s !== editingSpeaker.value)
                  .map((speaker) => (
                    <button
                      key={speaker}
                      type="button"
                      onClick={() => saveSpeakerEdit(speaker)}
                      class="rename-speaker-pill"
                    >
                      <span
                        class="card-back-speaker-dot"
                        style={{
                          backgroundColor: speakerColor(speaker, speakers),
                        }}
                        aria-hidden="true"
                      />
                      <span>{speaker}</span>
                    </button>
                  ))}
              </div>
            </div>
          )}

          {/* Custom name input */}
          <div class="rename-speaker-section">
            <label for="rename-speaker-input" class="rename-speaker-label">
              {editScope.value === "turn"
                ? "Or type a speaker name for this line"
                : "Rename everywhere"}
            </label>
            <input
              id="rename-speaker-input"
              type="text"
              value={speakerName.value}
              onInput={(e) =>
                speakerName.value = (e.target as HTMLInputElement).value}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveSpeakerEdit();
              }}
              class="rename-speaker-input"
              aria-label={`New name for ${editingSpeaker.value}`}
              placeholder="Type a name…"
              autoFocus
            />
          </div>

          <div class="rename-speaker-actions">
            <button
              type="button"
              onClick={() => saveSpeakerEdit()}
              class="btn btn--accent flex-1"
              disabled={!speakerName.value.trim()}
            >
              {editScope.value === "turn"
                ? "Update this line"
                : "Rename everywhere"}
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
