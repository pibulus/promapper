/**
 * Takes — the conversation's recordings, in the rack.
 *
 * Surfaces what recordingsDB already keeps (the dock saves every take
 * BEFORE analysis runs): listen back, download, and each take's receipt —
 * what that recording actually changed. Same rows as the dock's timeline
 * (shared .recording-dock__take* classes), same exclusive-playback rules.
 * conversation_mapper had this module; this is its ProMapper home.
 */

import type { ComponentChildren } from "preact";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import {
  conversationData,
  isViewingShared,
} from "@signals/conversationStore.ts";
import { hideModule } from "@signals/moduleStore.ts";
import {
  deleteRecording,
  listRecordings,
  RECORDINGS_CHANGED_EVENT,
  saveRecording,
  type StoredRecording,
} from "@core/storage/recordingsDB.ts";
import { formatAppendReceipt } from "@core/orchestration/append-receipt.ts";
import { formatTime } from "@utils/useRecorder.ts";
import { showToast, showUndoToast } from "@utils/toast.ts";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

interface TakesModuleProps {
  /** When paired inside a FlipCard, FlipCard owns the rightmost [×] button. */
  inFlipCard?: boolean;
  /** Inline S/M/L size cycler rendered when shown as a solo card. */
  sizeControl?: ComponentChildren;
  /** Animated hide callback provided by DashboardIsland. */
  onHide?: () => void;
}

export default function TakesModule(
  { inFlipCard = false, sizeControl, onHide }: TakesModuleProps = {},
) {
  const takes = useSignal<StoredRecording[]>([]);
  const playingTakeId = useSignal<string | null>(null);
  const audioElementRef = useRef<HTMLAudioElement | null>(null);
  const currentObjectURLRef = useRef<string | null>(null);

  const conversationId = conversationData.value?.conversation.id ?? "";

  // Reload when the conversation switches or when recordings actually change
  // (save/update/delete in recordingsDB) — avoids re-reading IndexedDB audio
  // Blobs on every action-item tick, drag, or note edit.
  useEffect(() => {
    let cancelled = false;
    if (!conversationId) {
      takes.value = [];
      return;
    }
    const refresh = () => {
      listRecordings(conversationId).then((stored) => {
        if (!cancelled) {
          takes.value = stored.sort((a, b) =>
            b.createdAt.localeCompare(a.createdAt)
          );
        }
      }).catch(() => {});
    };
    refresh();
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ conversationId?: string }>).detail;
      if (!detail?.conversationId || detail.conversationId === conversationId) {
        refresh();
      }
    };
    globalThis.addEventListener(RECORDINGS_CHANGED_EVENT, onChanged);
    return () => {
      cancelled = true;
      globalThis.removeEventListener(RECORDINGS_CHANGED_EVENT, onChanged);
    };
  }, [conversationId]);

  function stopPlayback() {
    if (audioElementRef.current) {
      // Detach handlers BEFORE clearing src — src = "" itself fires an
      // `error` event, which would toast "wouldn't play" after every
      // clip that simply finished.
      audioElementRef.current.onended = null;
      audioElementRef.current.onerror = null;
      audioElementRef.current.pause();
      audioElementRef.current.src = "";
      audioElementRef.current = null;
    }
    if (currentObjectURLRef.current) {
      URL.revokeObjectURL(currentObjectURLRef.current);
      currentObjectURLRef.current = null;
    }
    playingTakeId.value = null;
  }

  // Exclusive play/pause — starting one take pauses any other.
  function togglePlayback(take: StoredRecording) {
    if (playingTakeId.value === take.id) {
      stopPlayback();
      return;
    }
    stopPlayback();

    const objectURL = URL.createObjectURL(take.data);
    currentObjectURLRef.current = objectURL;
    const audio = new Audio(objectURL);

    audio.onended = stopPlayback;
    audio.onerror = () => {
      stopPlayback();
      showToast("That take wouldn't play — the file may be damaged", "error");
    };
    audio.play().catch(() => {
      stopPlayback();
      showToast("That take wouldn't play — check your sound settings", "error");
    });

    audioElementRef.current = audio;
    playingTakeId.value = take.id;
  }

  function downloadTake(take: StoredRecording) {
    const url = URL.createObjectURL(take.data);
    const a = document.createElement("a");
    a.href = url;
    let extension = "webm";
    if (take.mimeType.includes("ogg")) extension = "ogg";
    else if (take.mimeType.includes("mp4")) extension = "m4a";
    else if (take.mimeType.includes("wav")) extension = "wav";
    a.download = `${
      take.fileName.replace(/\s+/g, "-").toLowerCase()
    }.${extension}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 100);
  }

  function deleteTake(take: StoredRecording) {
    if (playingTakeId.value === take.id) stopPlayback();
    deleteRecording(take.id).catch(() => {
      // IDB delete failed (quota weirdness, Safari private mode) — put the
      // row back so the list doesn't drift from storage.
      takes.value = [...takes.value, take].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      );
      showToast("Couldn't delete that take", "warning");
    });
    takes.value = takes.value.filter((t) => t.id !== take.id);
    showUndoToast(`Deleted ${take.fileName}`, () => {
      saveRecording(take).catch(() => {
        showToast("Couldn't restore the take's audio", "warning");
      });
      takes.value = [...takes.value, take].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      );
    });
  }

  // Playback cleanup on unmount — never leak an object URL or a live element.
  useEffect(() => stopPlayback, []);

  return (
    <div class="w-full h-full">
      <div class="dashboard-card">
        <div class="dashboard-card-header">
          <div class="card-header-title">
            <span class="card-header-icon" aria-hidden="true">
              <i class="fa fa-record-vinyl"></i>
            </span>
            <h3 class="card-header-heading">Takes</h3>
            {takes.value.length > 0 && (
              <span class="card-header-count">
                {takes.value.length}
              </span>
            )}
          </div>
          <div class="card-header-actions">
            {!inFlipCard && sizeControl}
            {!isViewingShared.value && !inFlipCard && (
              <button
                type="button"
                onClick={() => (onHide ? onHide() : hideModule("takes"))}
                class="card-header-btn--ghost"
                data-tip="Hide card"
                data-tip-align="right"
                aria-label="Hide Takes card"
              >
                <i class="fa fa-xmark" aria-hidden="true"></i>
              </button>
            )}
          </div>
        </div>
        <div class="dashboard-card-body takes-module-body">
          {takes.value.length === 0
            ? (
              <p class="takes-module-empty">
                Recordings land here — each take keeps its audio and a note of
                what landed on the map.
              </p>
            )
            : (
              <div class="takes-module-list">
                {takes.value.map((take) => (
                  <div key={take.id} class="recording-dock__take">
                    <div class="recording-dock__take-info">
                      <p class="recording-dock__take-name">
                        {take.fileName}
                        {take.durationSec
                          ? (
                            <span class="recording-dock__take-duration">
                              {formatTime(take.durationSec)}
                            </span>
                          )
                          : null}
                      </p>
                      <p class="recording-dock__take-date">
                        {formatDate(take.createdAt)}
                      </p>
                      {take.receipt && formatAppendReceipt(take.receipt) && (
                        <p class="recording-dock__take-receipt">
                          {formatAppendReceipt(take.receipt)}
                        </p>
                      )}
                    </div>
                    <div class="recording-dock__take-actions">
                      <button
                        type="button"
                        onClick={() =>
                          togglePlayback(take)}
                        aria-label={playingTakeId.value === take.id
                          ? `Pause ${take.fileName}`
                          : `Play ${take.fileName}`}
                      >
                        <i
                          class={`fa ${
                            playingTakeId.value === take.id
                              ? "fa-pause animate-pulse"
                              : "fa-play"
                          }`}
                          aria-hidden="true"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadTake(take)}
                        aria-label={`Download ${take.fileName}`}
                      >
                        <i class="fa fa-download" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        class="is-delete"
                        onClick={() => deleteTake(take)}
                        aria-label={`Delete ${take.fileName}`}
                      >
                        <i class="fa fa-times" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
        </div>
      </div>
    </div>
  );
}
