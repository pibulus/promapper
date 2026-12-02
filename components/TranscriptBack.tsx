/**
 * TranscriptBack — the flip side of the Transcript card: "who held the floor".
 *
 * Talk-share bars per speaker + a small stats row. Presentational, composes
 * from the shared .card-back-* vocabulary (same rules as ActionItemsBack).
 */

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
  onSelectSpeaker?: (speaker: string) => void;
}

export default function TranscriptBack(
  { text, speakers, activeSpeaker = null, onSelectSpeaker }:
    TranscriptBackProps,
) {
  const shares = computeTalkShare(text, speakers);
  const words = transcriptWordCount(text);
  // ~200 wpm reading speed, floor at 1 min for anything non-trivial.
  const readMinutes = words > 0 ? Math.max(1, Math.round(words / 200)) : 0;
  const totalTurns = shares.reduce((sum, s) => sum + s.turns, 0);
  const leader = shares[0] ?? null;

  return (
    <div class="dashboard-card">
      <div class="dashboard-card-header">
        <div class="card-header-title">
          <span class="card-header-icon" aria-hidden="true">
            <i class="fa fa-users"></i>
          </span>
          <h3 class="card-header-heading">Voices</h3>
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
      <div class="dashboard-card-body">
        {words === 0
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
              {/* Top KPI strip */}
              <div class="card-back-kpi-grid">
                <div class="card-back-kpi">
                  <span class="card-back-kpi__value">
                    {words.toLocaleString()}
                  </span>
                  <span class="card-back-kpi__label">Words</span>
                </div>
                <div class="card-back-kpi">
                  <span class="card-back-kpi__value">{speakers.length}</span>
                  <span class="card-back-kpi__label">
                    {speakers.length === 1 ? "Speaker" : "Speakers"}
                  </span>
                </div>
                <div class="card-back-kpi">
                  <span class="card-back-kpi__value">~{readMinutes} min</span>
                  <span class="card-back-kpi__label">Read time</span>
                </div>
              </div>

              {/* Who held the floor */}
              {shares.length > 0 && (
                <div>
                  <div class="card-back-section-head">
                    <span class="card-back-label">Who held the floor</span>
                    <span class="card-back-section-meta">
                      {totalTurns} {totalTurns === 1 ? "turn" : "turns"}
                    </span>
                  </div>

                  {/* Combined 100% stacked share ribbon */}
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

                  {/* Individual speaker rows */}
                  <div class="card-back-speaker-list">
                    {shares.map((s) => {
                      const pct = Math.round(s.share * 100);
                      const color = speakerColor(s.speaker, speakers);
                      const isFiltered = activeSpeaker === s.speaker;
                      return (
                        <button
                          type="button"
                          key={s.speaker}
                          class={`card-back-speaker-row${
                            isFiltered ? " is-active" : ""
                          }`}
                          aria-pressed={isFiltered}
                          onClick={() => onSelectSpeaker?.(s.speaker)}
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
                                {s.words.toLocaleString()}w
                              </span>
                              <span class="card-back-speaker-pct">{pct}%</span>
                            </span>
                          </div>
                          <div class="card-back-bar">
                            <div
                              class="card-back-bar-fill"
                              style={{
                                "--fill": `${pct > 0 ? Math.max(pct, 3) : 0}%`,
                                backgroundColor: color,
                              }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Bottom-anchored footer strip */}
              <div class="card-back-footer">
                {leader
                  ? (
                    <>
                      <div class="card-back-footer__lead">
                        <span
                          class="card-back-speaker-dot"
                          style={{
                            backgroundColor: speakerColor(
                              leader.speaker,
                              speakers,
                            ),
                          }}
                          aria-hidden="true"
                        />
                        <span>
                          <strong>{leader.speaker}</strong>
                          {shares.length > 1 ? " led" : ""}
                        </span>
                        <span class="card-back-footer__turns">
                          · {totalTurns} {totalTurns === 1 ? "turn" : "turns"}
                        </span>
                      </div>
                      <div class="card-back-footer__hint">
                        <i class="fa fa-align-left" aria-hidden="true"></i>
                        {activeSpeaker
                          ? (
                            <>
                              <span>
                                <strong>{activeSpeaker}</strong>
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
                          : <span>Pick a voice to filter</span>}
                      </div>
                    </>
                  )
                  : (
                    <div class="card-back-footer__hint">
                      <span>Single stream · ~{readMinutes} min read</span>
                    </div>
                  )}
              </div>
            </div>
          )}
      </div>
    </div>
  );
}
