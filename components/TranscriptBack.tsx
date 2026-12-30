/**
 * TranscriptBack — Speaker Studio ("Speakers" tab inside TranscriptCard).
 *
 * Shows who held the floor (talk-share ribbon + stats) AND gives full control
 * over noisy diarization:
 * - Click a speaker to filter the transcript to their turns
 * - Inline rename (updates transcript, summary, actions, nodes)
 * - 1-click Merge into another speaker (folds turns + collapses adjacent lines)
 * - Multi-select batch merge when diarization split 2 voices into 4-5 speakers
 */

import { useSignal } from "@preact/signals";
import {
  computeTalkShare,
  transcriptWordCount,
} from "@core/orchestration/talk-share.ts";
import { speakerColor } from "@core/theme/speakerColors.ts";
import { copyToClipboard } from "../utils/toast.ts";

interface TranscriptBackProps {
  text: string;
  speakers: string[];
  activeSpeaker?: string | null;
  readOnly?: boolean;
  /** True when rendered inline inside TranscriptCard's Speakers tab. */
  embedded?: boolean;
  onSelectSpeaker?: (speaker: string) => void;
  onRenameSpeaker?: (oldName: string, newName: string) => void;
  onMergeSpeakers?: (sourceSpeakers: string[], targetSpeaker: string) => void;
}

export default function TranscriptBack({
  text,
  speakers,
  activeSpeaker = null,
  readOnly = false,
  embedded = false,
  onSelectSpeaker,
  onRenameSpeaker,
  onMergeSpeakers,
}: TranscriptBackProps) {
  const renamingSpeaker = useSignal<string | null>(null);
  const renameDraft = useSignal("");
  const mergingSpeaker = useSignal<string | null>(null);
  const batchMode = useSignal(false);
  const selectedForBatch = useSignal<string[]>([]);
  const batchTarget = useSignal<string>("");

  const shares = computeTalkShare(text, speakers);
  // Ensure every speaker in `speakers` shows up even if word count is 0
  const shareBySpeaker = new Map(shares.map((s) => [s.speaker, s]));
  const orderedSpeakers = [
    ...shares,
    ...speakers
      .filter((s) => !shareBySpeaker.has(s))
      .map((speaker) => ({ speaker, words: 0, share: 0, turns: 0 })),
  ];

  const words = transcriptWordCount(text);
  const readMinutes = words > 0 ? Math.max(1, Math.round(words / 200)) : 0;
  const totalTurns = shares.reduce((sum, s) => sum + s.turns, 0);
  const canEdit = !readOnly && Boolean(onRenameSpeaker || onMergeSpeakers);

  function startInlineRename(speaker: string) {
    mergingSpeaker.value = null;
    renamingSpeaker.value = speaker;
    renameDraft.value = speaker;
  }

  function commitInlineRename() {
    const oldName = renamingSpeaker.value;
    const nextName = renameDraft.value.trim();
    renamingSpeaker.value = null;
    renameDraft.value = "";
    if (!oldName || !nextName || nextName === oldName) return;
    onRenameSpeaker?.(oldName, nextName);
  }

  function toggleBatchSelect(speaker: string) {
    const cur = selectedForBatch.value;
    const next = cur.includes(speaker)
      ? cur.filter((s) => s !== speaker)
      : [...cur, speaker];
    selectedForBatch.value = next;
    // Default merge target to the first selected speaker if unset or removed
    if (next.length > 0 && !next.includes(batchTarget.value)) {
      batchTarget.value = next[0];
    } else if (next.length === 0) {
      batchTarget.value = "";
    }
  }

  function executeBatchMerge() {
    const chosen = selectedForBatch.value;
    const target = batchTarget.value || chosen[0];
    if (!target || chosen.length < 2) return;
    const sources = chosen.filter((s) => s !== target);
    if (sources.length === 0) return;
    onMergeSpeakers?.(sources, target);
    selectedForBatch.value = [];
    batchTarget.value = "";
    batchMode.value = false;
  }

  const body = words === 0
    ? (
      <div class="empty-state">
        <div class="empty-state-icon">
          <i class="fa fa-comment-slash" aria-hidden="true"></i>
        </div>
        <div class="empty-state-text">Nothing said yet</div>
      </div>
    )
    : (
      <div class="card-back-sections">
        {/* Compact single-line stat strip so all speakers stay above the fold */}
        <div class="speakers-stat-strip" role="status">
          <span>
            <strong>{words.toLocaleString()}</strong> words
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <strong>~{readMinutes} min</strong> read
          </span>
          {totalTurns > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>
                <strong>{totalTurns}</strong>{" "}
                {totalTurns === 1 ? "turn" : "turns"}
              </span>
            </>
          )}
        </div>

        {/* Who held the floor + Speaker management */}
        {orderedSpeakers.length > 0
          ? (
            <div>
              <div class="card-back-section-head">
                <span class="card-back-label">Speakers &amp; talk share</span>
                <div class="speakers-head-actions">
                  {canEdit && onMergeSpeakers && speakers.length >= 2 && (
                    <button
                      type="button"
                      class={`speakers-batch-toggle${
                        batchMode.value ? " is-active" : ""
                      }`}
                      onClick={() => {
                        batchMode.value = !batchMode.value;
                        selectedForBatch.value = [];
                        batchTarget.value = "";
                        mergingSpeaker.value = null;
                        renamingSpeaker.value = null;
                      }}
                    >
                      <i class="fa fa-compress" aria-hidden="true"></i>
                      <span>
                        {batchMode.value ? "Done" : "Combine speakers"}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Combined 100% stacked share ribbon */}
              {shares.length > 0 && (
                <div
                  class="card-back-ribbon"
                  role="group"
                  aria-label="Talk share ribbon"
                >
                  {shares.map((s) => {
                    const pct = Math.round(s.share * 100);
                    const color = speakerColor(s.speaker, speakers);
                    return (
                      <button
                        type="button"
                        key={s.speaker}
                        class="card-back-ribbon__seg"
                        style={{
                          flexGrow: s.words,
                          backgroundColor: color,
                        }}
                        title={`${s.speaker}: ${s.words.toLocaleString()} words (${pct}%)`}
                        aria-label={`Filter transcript by ${s.speaker} (${pct}%)`}
                        onClick={() => onSelectSpeaker?.(s.speaker)}
                      />
                    );
                  })}
                </div>
              )}

              {/* Batch merge helper banner */}
              {batchMode.value && (
                <div class="speakers-batch-bar">
                  <p class="speakers-batch-bar__hint">
                    {selectedForBatch.value.length < 2
                      ? "Pick 2 or more voices below to fold into one speaker."
                      : `Combine ${selectedForBatch.value.length} voices into:`}
                  </p>
                  {selectedForBatch.value.length >= 2 && (
                    <div class="speakers-batch-bar__controls">
                      <div class="speakers-merge-targets">
                        {selectedForBatch.value.map((candidate) => (
                          <button
                            key={candidate}
                            type="button"
                            class={`speakers-target-pill${
                              batchTarget.value === candidate
                                ? " is-selected"
                                : ""
                            }`}
                            onClick={() => (batchTarget.value = candidate)}
                          >
                            <span
                              class="card-back-speaker-dot"
                              style={{
                                backgroundColor: speakerColor(
                                  candidate,
                                  speakers,
                                ),
                              }}
                              aria-hidden="true"
                            />
                            <span>{candidate}</span>
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        class="speakers-batch-apply"
                        onClick={executeBatchMerge}
                      >
                        <i class="fa fa-check" aria-hidden="true"></i>
                        <span>Merge into {batchTarget.value}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Individual speaker rows */}
              <div class="card-back-speaker-list">
                {orderedSpeakers.map((s) => {
                  const pct = Math.round(s.share * 100);
                  const color = speakerColor(s.speaker, speakers);
                  const isFiltered = activeSpeaker === s.speaker;
                  const isRenaming = renamingSpeaker.value === s.speaker;
                  const isMerging = mergingSpeaker.value === s.speaker;
                  const isChecked = selectedForBatch.value.includes(s.speaker);
                  const mergeTargets = speakers.filter((o) => o !== s.speaker);

                  return (
                    <div
                      key={s.speaker}
                      class={`speaker-studio-row${
                        isFiltered ? " is-active" : ""
                      }${isChecked ? " is-checked" : ""}`}
                    >
                      <div class="speaker-studio-row__main">
                        {batchMode.value && (
                          <input
                            type="checkbox"
                            class="speaker-studio-checkbox"
                            checked={isChecked}
                            aria-label={`Select ${s.speaker} to merge`}
                            onChange={() => toggleBatchSelect(s.speaker)}
                          />
                        )}

                        {isRenaming
                          ? (
                            <div class="speaker-studio-rename">
                              <input
                                type="text"
                                class="speaker-studio-rename__input"
                                value={renameDraft.value}
                                onInput={(e) =>
                                  renameDraft.value =
                                    (e.target as HTMLInputElement).value}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") commitInlineRename();
                                  if (e.key === "Escape") {
                                    renamingSpeaker.value = null;
                                  }
                                }}
                                aria-label={`New name for ${s.speaker}`}
                                autoFocus
                              />
                              <button
                                type="button"
                                class="speaker-studio-icon-btn is-save"
                                onClick={commitInlineRename}
                                disabled={!renameDraft.value.trim()}
                                aria-label="Save name"
                              >
                                <i class="fa fa-check" aria-hidden="true"></i>
                              </button>
                              <button
                                type="button"
                                class="speaker-studio-icon-btn"
                                onClick={() => (renamingSpeaker.value = null)}
                                aria-label="Cancel rename"
                              >
                                <i class="fa fa-xmark" aria-hidden="true"></i>
                              </button>
                            </div>
                          )
                          : (
                            <button
                              type="button"
                              class="speaker-studio-select"
                              aria-pressed={isFiltered}
                              onClick={() => {
                                if (batchMode.value) {
                                  toggleBatchSelect(s.speaker);
                                } else {
                                  onSelectSpeaker?.(s.speaker);
                                }
                              }}
                              title={batchMode.value
                                ? `Select ${s.speaker}`
                                : `Filter transcript to ${s.speaker}`}
                            >
                              <div class="card-back-speaker-head">
                                <span class="card-back-speaker-name">
                                  <span
                                    class="card-back-speaker-dot"
                                    style={{ backgroundColor: color }}
                                    aria-hidden="true"
                                  />
                                  <span class="truncate">{s.speaker}</span>
                                </span>
                                <span class="card-back-speaker-nums">
                                  <span class="card-back-speaker-words">
                                    {s.turns} {s.turns === 1 ? "line" : "lines"}
                                  </span>
                                  <span class="card-back-speaker-pct">
                                    {pct}%
                                  </span>
                                </span>
                              </div>
                              <div class="card-back-bar">
                                <div
                                  class="card-back-bar-fill"
                                  style={{
                                    "--fill": `${
                                      pct > 0 ? Math.max(pct, 3) : 0
                                    }%`,
                                    backgroundColor: color,
                                  }}
                                />
                              </div>
                            </button>
                          )}

                        {canEdit && !batchMode.value && !isRenaming && (
                          <div class="speaker-studio-actions">
                            {onRenameSpeaker && (
                              <button
                                type="button"
                                class="speaker-studio-icon-btn"
                                aria-label={`Rename ${s.speaker}`}
                                title="Rename everywhere"
                                onClick={() => startInlineRename(s.speaker)}
                              >
                                <i class="fa fa-pen" aria-hidden="true"></i>
                              </button>
                            )}
                            {onMergeSpeakers && mergeTargets.length > 0 && (
                              <button
                                type="button"
                                class={`speaker-studio-icon-btn${
                                  isMerging ? " is-open" : ""
                                }`}
                                aria-expanded={isMerging}
                                aria-label={`Merge ${s.speaker} into another speaker`}
                                title={`Merge ${s.speaker} into another speaker`}
                                onClick={() => {
                                  mergingSpeaker.value = isMerging
                                    ? null
                                    : s.speaker;
                                }}
                              >
                                <i class="fa fa-compress" aria-hidden="true">
                                </i>
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {isMerging && mergeTargets.length > 0 && (
                        <div class="speaker-studio-merge-drawer">
                          <span class="speaker-studio-merge-drawer__label">
                            Fold all of <strong>{s.speaker}</strong> into:
                          </span>
                          <div class="speakers-merge-targets">
                            {mergeTargets.map((target) => (
                              <button
                                key={target}
                                type="button"
                                class="speakers-target-pill"
                                onClick={() => {
                                  mergingSpeaker.value = null;
                                  onMergeSpeakers?.([s.speaker], target);
                                }}
                              >
                                <span
                                  class="card-back-speaker-dot"
                                  style={{
                                    backgroundColor: speakerColor(
                                      target,
                                      speakers,
                                    ),
                                  }}
                                  aria-hidden="true"
                                />
                                <span>{target}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )
          : (
            <div class="speaker-studio-solo-note">
              <p>
                Single-voice transcript ({words.toLocaleString()}{" "}
                words). Click any speaker name in the transcript if you add
                labels later.
              </p>
            </div>
          )}

        {/* Footer tip */}
        <div class="card-back-footer">
          <div class="card-back-footer__hint">
            <i class="fa fa-align-left" aria-hidden="true"></i>
            {activeSpeaker
              ? (
                <>
                  <span>
                    Filtering: <strong>{activeSpeaker}</strong>
                  </span>
                  <button
                    type="button"
                    class="card-back-footer__clear"
                    onClick={() => onSelectSpeaker?.(activeSpeaker)}
                  >
                    Show all
                  </button>
                </>
              )
              : (
                <span>
                  {totalTurns > 0
                    ? "Tap a voice to filter, or tap any name in Transcript to fix one line"
                    : `Single stream · ~${readMinutes} min read`}
                </span>
              )}
          </div>
        </div>
      </div>
    );

  if (embedded) {
    return body;
  }

  return (
    <div class="dashboard-card">
      <div class="dashboard-card-header">
        <div class="card-header-title">
          <span class="card-header-icon" aria-hidden="true">
            <i class="fa fa-users"></i>
          </span>
          <h3 class="card-header-heading">Speakers</h3>
          {words > 0 && (
            <span class="card-header-count">
              {words.toLocaleString()} words
            </span>
          )}
        </div>
        <div class="card-header-actions">
          <button
            type="button"
            onClick={() => text && copyToClipboard(text)}
            class="cursor-pointer"
            data-tip="Copy transcript"
            data-tip-align="right"
            aria-label="Copy transcript"
            disabled={!text}
          >
            <i class="fa fa-copy" aria-hidden="true"></i>
          </button>
        </div>
      </div>
      <div class="dashboard-card-body">{body}</div>
    </div>
  );
}
