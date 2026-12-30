/**
 * Recording Dock — the heartbeat of the app.
 *
 * The header mic: tap to record another take. Each take is persisted to
 * IndexedDB BEFORE the AI pipeline runs (audio survives a failed append),
 * then stamped with a receipt of what it changed (+topics · new tasks ·
 * ✓ done). Listening back / download / delete live in the Takes card on the
 * dashboard (the header takes sheet was retired in the July 23 icon audit —
 * one surface, not two). A retry chip appears here only when the last take
 * failed to map.
 *
 * Mount rules (see HomeIsland): stays mounted while a conversation exists —
 * unmounting mid-recording kills the take without onStop. Hidden via CSS
 * during a live session (live mode has its own mic flow; two recorders would
 * fight over getUserMedia) — an effect stops any active take when live starts.
 */

import { useComputed, useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import LevelBars from "../components/LevelBars.tsx";

import { liveSession } from "@signals/liveSessionStore.ts";
import { hasProAccess, localWhisperSignal } from "@signals/supporterStore.ts";
import { reconcileAppendResult } from "@core/orchestration/append-reconcile.ts";
import { clearUndo, conversationData } from "@signals/conversationStore.ts";
import {
  appendLocalLiveTranscriptChunk,
  flushLiveAnalysis,
  liveAnalysisInFlight,
  resetLiveAnalysis,
} from "@signals/liveAnalysis.ts";
import { claimLiveStreamHandoff } from "../utils/liveStreamHandoff.ts";
import {
  computeAppendReceipt,
  formatAppendReceipt,
} from "@core/orchestration/append-receipt.ts";
import { showActionToast } from "@utils/toast.ts";
import {
  listRecordings,
  saveRecording,
  type StoredRecording,
  updateRecording,
} from "@core/storage/recordingsDB.ts";
import { showErrorToast, showToast } from "../utils/toast.ts";
import { ensureApiSession } from "../utils/apiAuth.ts";
import { saveAudioBackup } from "../utils/downloadBackup.ts";
import { enqueueApiRequest } from "../utils/requestQueue.ts";
import { coerceFlowResult } from "../utils/coerceFlowResult.ts";
import { soundBloom } from "@utils/sound.ts";
import { isSpanish } from "@utils/i18n.ts";
import { formatTime, useRecorder } from "@utils/useRecorder.ts";
import { supportsSystemAudioCapture } from "@utils/audioCapture.ts";
import {
  captureModeSignal,
  expectedSpeakersSignal,
  shouldPreferDiarization,
  toggleSystemAudioMode,
} from "@signals/recorderSettingsStore.ts";
import {
  hasCachedOfflineWhisper,
  transcribeWithOfflineWhisper,
} from "../utils/offlineWhisper.ts";
import {
  clearTake,
  startJournal,
  type TakeJournal,
} from "@core/storage/takeJournal.ts";

interface AudioRecorderProps {
  conversationId: string;
  onRecordingComplete?: () => void;
}

// Cycling processing messages — change every few seconds to show progress.
function getProcessingMessage(seconds: number): string {
  const messages = [
    "Mapping your words…",
    "Finding the topics…",
    "Checking action items…",
    "Almost there…",
    "Wrapping it up…",
  ];
  const index = Math.floor(seconds / 3) % messages.length;
  return messages[index];
}

export default function AudioRecorder(
  { conversationId, onRecordingComplete }: AudioRecorderProps,
) {
  const retryRecordingReady = useSignal(false);
  // Takes are still tracked here for numbering, receipts, and the unmapped
  // nudge — the browsing UI lives in the dashboard Takes card.
  const takes = useSignal<StoredRecording[]>([]);

  const lastRecordingBlobRef = useRef<Blob | null>(null);
  const lastTakeIdRef = useRef<string | null>(null);
  const journalRef = useRef<TakeJournal | null>(null);
  const journalUnsafe = useSignal(false);
  // Re-entry guard for processAudioAppend — see the note at its definition.
  const appendingRef = useRef(false);

  // Processing feedback: elapsed time + cycling messages.
  const processingTime = useSignal(0);
  const processingStartRef = useRef<number | null>(null);

  // Marathon rolling checkpoints: normal takes (<14 min) record continuously
  // as one clean file with zero mid-sentence breaks. Once a long call crosses
  // 14-15 minutes, it checkpoints seamlessly in the background so multi-hour
  // sessions never exceed the 25MB audio upload cap.
  const liveChunkedModeRef = useRef(false);
  const liveChunkQueueRef = useRef<Promise<void>>(Promise.resolve());
  const closedJournalsRef = useRef<TakeJournal[]>([]);
  const silenceMonitorRef = useRef<number | null>(null);
  const monitorAudioCtxRef = useRef<AudioContext | null>(null);
  const audioMonitorUnavailableRef = useRef<boolean>(false);
  const chunkCreatedAtRef = useRef<number>(0);
  const chunkStartRef = useRef<number>(0);
  const lastSpeechRef = useRef<number>(0);
  const chunkHadSpeechRef = useRef<boolean>(false);
  const liveLimitNotifiedRef = useRef<boolean>(false);
  const liveChunkErrorNotifiedRef = useRef<boolean>(false);
  const liveFailedChunksRef = useRef<number>(0);
  const recordingUsedSystemAudioRef = useRef<boolean>(false);
  const canCaptureSystemAudio = supportsSystemAudioCapture();

  // Up to 60 minutes free / 4 hours for Supporters & BYOK.
  const MAX_RECORDING_TIME = hasProAccess.value ? 4 * 60 * 60 : 60 * 60;
  const MARATHON_CHUNK_MIN_MS = 14 * 60 * 1000;
  const MARATHON_CHUNK_MAX_MS = 15 * 60 * 1000;
  const MARATHON_SILENCE_FLUSH_MS = 1_800;
  const LIVE_SPEAKING_RMS = 0.008;
  const WARNING_TIME = 60;
  const MIN_BACKUP_DURATION = 30;

  async function persistRecordedTake(
    blob: Blob,
    durationSec: number,
  ): Promise<StoredRecording> {
    lastRecordingBlobRef.current = blob;
    retryRecordingReady.value = true;
    const nextTakeNumber = takes.value.reduce((max, t) => {
      const m = /^Take (\d+)$/.exec(t.fileName ?? "");
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0) + 1;
    const take: StoredRecording = {
      id: journalRef.current?.takeId ?? crypto.randomUUID(),
      conversationId,
      data: blob,
      mimeType: blob.type || "audio/webm",
      fileName: `Take ${nextTakeNumber}`,
      createdAt: new Date().toISOString(),
      durationSec,
    };
    lastTakeIdRef.current = take.id;
    const persisted = await saveRecording(take);
    if (persisted) void clearTake(take.id);
    takes.value = [...takes.value, take];
    if (
      !persisted &&
      (journalUnsafe.value || durationSec >= MIN_BACKUP_DURATION)
    ) {
      try {
        saveAudioBackup(blob, conversationId);
        showToast("Saved a backup copy to your Downloads folder", "info");
      } catch (error) {
        console.warn("Failed to auto-save recording backup:", error);
      }
    } else if (!persisted) {
      showToast(
        "This take couldn't be kept on this device — it'll fade when you leave.",
        "warning",
      );
    }
    if (persisted) journalUnsafe.value = false;
    return take;
  }

  const {
    isRecording,
    recordingTime,
    isProcessing,
    showTimeWarning,
    hasSystemAudio,
    startRecording: _startRecording,
    stopRecording,
    rotateRecording,
    adoptRecording,
    streamRef,
    chunksRef,
  } = useRecorder({
    captureMode: captureModeSignal.value,
    audioBitsPerSecond: 40_000,
    maxDurationSeconds: MAX_RECORDING_TIME,
    warnAtSecondsLeft: WARNING_TIME,
    blockNavigation: true,
    mimeTypes: [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
      "",
    ],
    // Blink-tap floor is checked inside onStop only for non-chunked quick takes,
    // so stopping a live meeting right after a chunk boundary still flushes cleanly.
    minBlobBytes: 0,
    onBeforeStart: ensureApiSession,
    // Journal the take as it records, so a crash mid-take leaves something
    // to hand back (utils/takeRecovery.ts).
    onTakeStart: (recorder) => {
      if (journalRef.current) {
        closedJournalsRef.current.push(journalRef.current);
      }
      journalUnsafe.value = false;
      journalRef.current = startJournal(recorder, {
        conversationId,
        title: conversationData.value?.conversation?.title,
      }, () => {
        journalUnsafe.value = true;
        showToast(
          "This take isn't backed up while recording. Stop and save it soon.",
          "warning",
          7000,
        );
      });
    },
    onStop: async (blob) => {
      teardownSilenceMonitor();
      const wasLiveChunked = liveChunkedModeRef.current;
      liveChunkedModeRef.current = false;

      if (wasLiveChunked) {
        const tailJournal = journalRef.current;
        journalRef.current = null;
        if (blob.size >= 512 && chunkHadSpeechRef.current) {
          enqueueLiveChunk(blob, tailJournal);
        } else if (tailJournal) {
          await tailJournal.whenFlushed();
          await clearTake(tailJournal.takeId);
        }
        await liveChunkQueueRef.current.catch(() => {});
        await flushLiveAnalysis();
        const failedChunks = liveFailedChunksRef.current;
        liveFailedChunksRef.current = 0;
        liveChunkErrorNotifiedRef.current = false;
        if (failedChunks > 0) {
          if (onRecordingComplete) onRecordingComplete();
          showToast(
            failedChunks === 1
              ? "Live session wrapped — 1 segment couldn't be transcribed."
              : `Live session wrapped — ${failedChunks} segments couldn't be transcribed.`,
            "warning",
            7000,
          );
          return;
        }
        soundBloom();
        if (onRecordingComplete) onRecordingComplete();
        showToast("Live session wrapped — board is up to date", "success");
        return;
      }

      if (blob.size < 1024) {
        if (journalRef.current) {
          const j = journalRef.current;
          journalRef.current = null;
          await j.whenFlushed();
          await clearTake(j.takeId);
        }
        showToast(
          "That recording came through empty — we didn't catch any audio. Give it another go.",
          "info",
        );
        return;
      }

      const take = await persistRecordedTake(blob, recordingTime.value);
      journalRef.current = null;
      await processAudioAppend(
        blob,
        take.id,
        recordingUsedSystemAudioRef.current,
      );
    },
  });

  function teardownSilenceMonitor() {
    if (silenceMonitorRef.current) {
      clearInterval(silenceMonitorRef.current);
      silenceMonitorRef.current = null;
    }
    if (monitorAudioCtxRef.current) {
      monitorAudioCtxRef.current.close().catch(() => {});
      monitorAudioCtxRef.current = null;
    }
  }

  async function startRecording() {
    liveChunkedModeRef.current = false;
    liveLimitNotifiedRef.current = false;
    liveChunkErrorNotifiedRef.current = false;
    liveFailedChunksRef.current = 0;
    closedJournalsRef.current = [];
    const mode = captureModeSignal.value;
    recordingUsedSystemAudioRef.current = mode === "mic+system";
    await _startRecording(mode);
    recordingUsedSystemAudioRef.current = hasSystemAudio.value;
  }

  async function deliverLocalLiveChunk(
    blob: Blob,
    rawJournal?: TakeJournal | null,
  ): Promise<void> {
    const targetConversationId = conversationId;
    try {
      let text = "";
      let speakers: string[] = [];

      if (localWhisperSignal.value) {
        text = await transcribeWithOfflineWhisper(blob);
      } else {
        const ext = blob.type.includes("mp4")
          ? "m4a"
          : blob.type.includes("ogg")
          ? "ogg"
          : "webm";
        const form = new FormData();
        form.append("audio", blob, `chunk.${ext}`);
        const speakerCount = expectedSpeakersSignal.value;
        form.append("speakerCount", speakerCount);
        const wantsDiarize = shouldPreferDiarization(
          recordingUsedSystemAudioRef.current,
          speakerCount,
        );
        const chunkUrl = wantsDiarize
          ? "/api/live/chunk?diarize=1"
          : "/api/live/chunk";
        const res = await fetch(chunkUrl, {
          method: "POST",
          body: form,
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          const canRescueLocally =
            (res.status === 429 && Boolean(errBody?.use_local_whisper)) ||
            (res.status >= 500 && (await hasCachedOfflineWhisper()));
          if (canRescueLocally) {
            text = await transcribeWithOfflineWhisper(blob);
          } else {
            liveFailedChunksRef.current++;
            if (res.status === 429) {
              if (!liveLimitNotifiedRef.current) {
                liveLimitNotifiedRef.current = true;
                showToast(
                  typeof errBody?.error === "string" && errBody.error.trim()
                    ? errBody.error
                    : "Today's cloud audio allowance is reached — the map keeps everything so far.",
                  "warning",
                  7000,
                );
              }
            } else if (!liveChunkErrorNotifiedRef.current) {
              liveChunkErrorNotifiedRef.current = true;
              showToast(
                typeof errBody?.error === "string" && errBody.error.trim()
                  ? errBody.error
                  : "A live audio segment couldn't be transcribed — keeping what we caught so far.",
                "error",
                7000,
              );
            }
            return;
          }
        } else {
          liveLimitNotifiedRef.current = false;
          liveChunkErrorNotifiedRef.current = false;
          const payload = await res.json().catch(() => null);
          text = typeof payload?.text === "string" ? payload.text : "";
          speakers = Array.isArray(payload?.speakers)
            ? payload.speakers.filter((s: unknown): s is string =>
              typeof s === "string"
            )
            : [];
        }
      }

      if (
        text.trim() &&
        conversationData.value?.conversation.id === targetConversationId
      ) {
        appendLocalLiveTranscriptChunk(text, speakers);
      }

      if (rawJournal) {
        await rawJournal.whenFlushed();
        await clearTake(rawJournal.takeId);
      }
    } catch (err) {
      console.warn("[AudioRecorder] Live chunk transcription failed:", err);
      liveFailedChunksRef.current++;
      if (!liveChunkErrorNotifiedRef.current) {
        liveChunkErrorNotifiedRef.current = true;
        showToast(
          "Couldn't reach transcription for a live segment — keeping what we caught so far.",
          "error",
          7000,
        );
      }
    }
  }

  function enqueueLiveChunk(blob: Blob, rawJournal?: TakeJournal | null) {
    liveChunkQueueRef.current = liveChunkQueueRef.current
      .catch(() => {})
      .then(() => deliverLocalLiveChunk(blob, rawJournal));
  }

  async function flushLiveRollingChunk() {
    if (!isRecording.value) return;
    liveChunkedModeRef.current = true;
    // In fixed-cadence fallback mode (no AudioContext), keep speech-bearing
    // armed across rotations so stopping before the next 15m boundary never
    // silently drops trailing audio.
    chunkHadSpeechRef.current = audioMonitorUnavailableRef.current;
    const now = Date.now();
    chunkCreatedAtRef.current = now;
    chunkStartRef.current = now;
    lastSpeechRef.current = now;

    const blob = await rotateRecording();
    const rawJournal = closedJournalsRef.current.shift() ?? null;
    if (!blob || blob.size < 512) {
      if (rawJournal) {
        await rawJournal.whenFlushed();
        await clearTake(rawJournal.takeId);
      }
      return;
    }
    enqueueLiveChunk(blob, rawJournal);
  }

  // Adopt an open MediaStream handed off from Porch Auto-Bloom on mount.
  useEffect(() => {
    const handoff = claimLiveStreamHandoff();
    if (handoff) {
      liveChunkedModeRef.current = true;
      liveLimitNotifiedRef.current = false;
      liveChunkErrorNotifiedRef.current = false;
      liveFailedChunksRef.current = 0;
      adoptRecording(handoff);
    }
    return () => teardownSilenceMonitor();
  }, []);

  // Attach WebAudio RMS speech/pause monitor whenever recording is active so
  // marathon sessions (>=14-15m) checkpoint seamlessly in the background while
  // shorter takes record continuously without mid-sentence splits.
  useEffect(() => {
    teardownSilenceMonitor();
    if (!isRecording.value || !streamRef.current) return;

    const nowInit = Date.now();
    audioMonitorUnavailableRef.current = false;
    chunkCreatedAtRef.current = nowInit;
    chunkStartRef.current = nowInit;
    lastSpeechRef.current = nowInit;
    chunkHadSpeechRef.current = liveChunkedModeRef.current;

    try {
      const audioCtx = new AudioContext();
      monitorAudioCtxRef.current = audioCtx;
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      const source = audioCtx.createMediaStreamSource(streamRef.current);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);

      silenceMonitorRef.current = setInterval(() => {
        if (!isRecording.value) return;
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          const norm = (data[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / data.length);
        const now = Date.now();

        if (rms > LIVE_SPEAKING_RMS) {
          if (!chunkHadSpeechRef.current) {
            chunkHadSpeechRef.current = true;
            chunkStartRef.current = now;
          }
          lastSpeechRef.current = now;
        }

        const totalChunkAge = now - chunkCreatedAtRef.current;

        if (!chunkHadSpeechRef.current) {
          // Pure silence since last flush: rotate & discard every 45s so a long
          // silent reading stretch doesn't prepend 45s of dead air to the next sentence.
          if (
            liveChunkedModeRef.current &&
            totalChunkAge >= 45_000 &&
            chunksRef.current.length > 0
          ) {
            chunkCreatedAtRef.current = now;
            chunkStartRef.current = now;
            void rotateRecording().then(async () => {
              const silentJ = closedJournalsRef.current.shift();
              if (silentJ) {
                await silentJ.whenFlushed();
                await clearTake(silentJ.takeId);
              }
            });
          } else if (
            !liveChunkedModeRef.current &&
            totalChunkAge >= MARATHON_CHUNK_MAX_MS &&
            chunksRef.current.length > 0
          ) {
            // Even if initial speech stayed quiet or below RMS threshold, cap
            // unrotated elapsed bytes at MARATHON_CHUNK_MAX_MS so marathon takes
            // can never grow past the upload size limit.
            void flushLiveRollingChunk();
          }
          return;
        }

        const silenceDuration = now - lastSpeechRef.current;
        if (
          chunksRef.current.length > 0 &&
          ((totalChunkAge >= MARATHON_CHUNK_MIN_MS &&
            silenceDuration >= MARATHON_SILENCE_FLUSH_MS) ||
            totalChunkAge >= MARATHON_CHUNK_MAX_MS)
        ) {
          void flushLiveRollingChunk();
        }
      }, 200) as unknown as number;
    } catch {
      // Fallback fixed-cadence marathon checkpoint if AudioContext is blocked.
      // Keep chunkHadSpeechRef armed so stopping before the next 15-minute
      // boundary never silently drops trailing audio.
      audioMonitorUnavailableRef.current = true;
      chunkHadSpeechRef.current = true;
      silenceMonitorRef.current = setInterval(() => {
        if (isRecording.value && chunksRef.current.length > 0) {
          chunkHadSpeechRef.current = true;
          void flushLiveRollingChunk();
        }
      }, MARATHON_CHUNK_MAX_MS) as unknown as number;
    }

    return () => teardownSilenceMonitor();
  }, [isRecording.value]);

  const timeRemaining = useComputed(() =>
    MAX_RECORDING_TIME - recordingTime.value
  );

  // Track processing time for feedback (elapsed seconds).
  useEffect(() => {
    if (!isProcessing.value) {
      processingTime.value = 0;
      processingStartRef.current = null;
      return;
    }
    processingStartRef.current = Date.now();
    const interval = setInterval(() => {
      if (processingStartRef.current) {
        processingTime.value = Math.floor(
          (Date.now() - processingStartRef.current) / 1000,
        );
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [isProcessing.value]);

  // Hydrate takes from IndexedDB whenever the conversation changes. (The orphan
  // sweep moved to HomeIsland's mount — here it only ran once a conversation
  // was already open, which is the one case where nothing needs sweeping.)
  useEffect(() => {
    // A pending retry belongs to the conversation it was recorded in. This
    // component has no key (HomeIsland renders it with a changing prop), so
    // without this reset the chip stayed on screen across a History switch
    // holding the OLD map's audio — and tapping it merged that recording into
    // the new map, then stamped the receipt onto the old map's take so the
    // "not mapped yet" nudge would never offer it again either. The mid-flight
    // id guard can't catch this one: at retry time both ids are the new
    // conversation. The stale blob is the thing that has to go.
    retryRecordingReady.value = false;
    lastRecordingBlobRef.current = null;
    lastTakeIdRef.current = null;
    resetLiveAnalysis();

    let cancelled = false;
    (async () => {
      const stored = await listRecordings(conversationId);
      if (!cancelled) takes.value = stored;
    })();
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  // Offline-first rescue: a take saved while the AI was unreachable has no
  // receipt — it's audio the map never absorbed. Nudge ONCE per conversation
  // (and again if connectivity returns) with a consent-ful action toast; the
  // takes panel also gets a per-take map button. Never auto-spends AI calls.
  const nudgedUnmappedRef = useRef<string | null>(null);
  async function mapStoredTake(take: StoredRecording) {
    await processAudioAppend(take.data, take.id);
  }
  async function mapAllUnmapped() {
    for (const take of takes.value.filter((t) => !t.receipt)) {
      // Each take is a full 5–15s round trip, and the id guard inside
      // processAudioAppend discards a result that lands after a History switch.
      // Without this the loop kept paying for appends it would then throw away.
      if (conversationData.value?.conversation.id !== conversationId) break;
      await mapStoredTake(take);
    }
  }
  function nudgeUnmapped() {
    const unmapped = takes.value.filter((t) => !t.receipt).length;
    if (unmapped === 0 || isProcessing.value) return;
    if (nudgedUnmappedRef.current === conversationId) return;
    nudgedUnmappedRef.current = conversationId;
    showActionToast(
      `${unmapped} take${unmapped === 1 ? "" : "s"} not mapped yet`,
      "Map now",
      () => void mapAllUnmapped(),
    );
  }
  useEffect(() => {
    // After takes hydrate, offer to map strays; re-offer when we come back
    // online (the classic case: recorded in a dead spot).
    const timer = setTimeout(nudgeUnmapped, 1_500);
    const onOnline = () => {
      nudgedUnmappedRef.current = null;
      nudgeUnmapped();
    };
    globalThis.addEventListener("online", onOnline);
    return () => {
      clearTimeout(timer);
      globalThis.removeEventListener("online", onOnline);
    };
  }, [conversationId]);

  // Going live mid-take: stop gracefully (flush + append) so the live-mode
  // recorder can have the mic. The dock hides via CSS while live.
  useEffect(() => {
    if (liveSession.value && isRecording.value) {
      stopRecording();
    }
  }, [liveSession.value]);

  async function retryLastRecording() {
    if (!lastRecordingBlobRef.current) return;
    // Pass the take id PAIRED with this blob — reading lastTakeIdRef at
    // completion time could stamp the receipt onto a different take if the
    // user recorded another one between the failure and the retry.
    await processAudioAppend(
      lastRecordingBlobRef.current,
      lastTakeIdRef.current,
    );
  }

  // Process audio and append to conversation. `takeId` is the take this blob
  // was captured as — the receipt is stamped onto exactly that take.
  async function processAudioAppend(
    audioBlob: Blob,
    takeId: string | null,
    diarize = false,
  ) {
    // Prevent concurrent appends within the same tab.
    //
    // This guard is deliberately NOT `isProcessing`. That signal belongs to
    // useRecorder, which raises it in stopRecording() BEFORE awaiting onStop —
    // and onStop is what calls us. Guarding on it meant every recorded take
    // returned here before ever reaching /api/append: the take landed in
    // IndexedDB, no request was sent, no receipt stamped, no error shown. The
    // append loop was dead on its primary path and only the rescue routes
    // (retry chip, "N takes not mapped yet") still worked, because those fire
    // after stopRecording's finally has lowered the flag. Regression from
    // d8938af, where the hook extraction moved isProcessing out from under
    // this function. `isProcessing` stays as the recorder's UI state.
    if (appendingRef.current) {
      // Reachable for real: record a new take while "Map now" is working
      // through the unmapped ones. The blob is safe in IndexedDB and the retry
      // chip is showing, but bailing mutely looked exactly like a successful
      // append that found nothing — say what happened.
      showToast(
        "Still mapping the last take — this one's saved, give it a moment.",
        "info",
      );
      return;
    }
    appendingRef.current = true;
    isProcessing.value = true;

    try {
      // Snapshot the conversation at request-send time. The server merges its
      // AI extraction against EXACTLY this snapshot, so it's also the BASE we
      // diff the user's in-flight edits against when the result returns. Build
      // the FormData FROM `base` (not re-reading the live signal) so the server's
      // merge baseline and our reconcile baseline are provably identical.
      const base = conversationData.value;

      const buildFormData = (
        payload: { audio?: Blob; transcriptText?: string },
      ) => {
        const fd = new FormData();
        if (payload.audio) {
          fd.append("audio", payload.audio);
          const speakerCount = expectedSpeakersSignal.value;
          fd.append("speakerCount", speakerCount);
          if (shouldPreferDiarization(diarize, speakerCount)) {
            fd.append("diarize", "1");
          }
        }
        if (payload.transcriptText) {
          fd.append("transcriptText", payload.transcriptText);
        }
        fd.append("conversationId", conversationId);

        if (base) {
          if (base.transcript?.text) {
            fd.append("existingTranscript", base.transcript.text);
          }
          if (base.conversation?.title) {
            fd.append("existingTitle", base.conversation.title);
          }
          if (base.actionItems) {
            fd.append(
              "existingActionItems",
              JSON.stringify(base.actionItems),
            );
          }
          if (base.summary) {
            fd.append("existingSummary", base.summary);
          }
          if (base.nodes) {
            fd.append("existingNodes", JSON.stringify(base.nodes));
          }
          if (base.edges) {
            fd.append("existingEdges", JSON.stringify(base.edges));
          }
        }
        return fd;
      };

      await ensureApiSession();
      const result = await enqueueApiRequest(async ({ signal }) => {
        if (localWhisperSignal.value) {
          showToast("Transcribing locally with On-Device Whisper…", "info");
          const localText = await transcribeWithOfflineWhisper(audioBlob);
          if (!localText.trim()) {
            throw new Error(
              "No clear speech detected by On-Device Whisper. Check your mic and give it another go.",
            );
          }
          const localRes = await fetch("/api/append", {
            method: "POST",
            body: buildFormData({ transcriptText: localText }),
            signal,
          });
          if (!localRes.ok) {
            const err = await localRes.json();
            throw new Error(err.error || "Failed to process");
          }
          return localRes.json();
        }

        const response = await fetch("/api/append", {
          method: "POST",
          body: buildFormData({ audio: audioBlob }),
          signal,
        });

        if (!response.ok) {
          const error = await response.json().catch(() => ({}));
          const canRescueWithLocalWhisper =
            (response.status === 429 && Boolean(error.use_local_whisper)) ||
            (response.status >= 500 && (await hasCachedOfflineWhisper()));
          if (canRescueWithLocalWhisper) {
            showToast(
              response.status === 429
                ? "Cloud audio allowance reached — finishing take on-device…"
                : "Cloud speech busy — rescuing take on-device…",
              "info",
            );
            const localText = await transcribeWithOfflineWhisper(audioBlob);
            if (!localText.trim()) {
              throw new Error(
                "No clear speech detected.",
              );
            }
            const fallbackRes = await fetch("/api/append", {
              method: "POST",
              body: buildFormData({ transcriptText: localText }),
              signal,
            });
            if (!fallbackRes.ok) {
              const fallbackErr = await fallbackRes.json().catch(() => ({}));
              throw new Error(fallbackErr.error || "Failed to process");
            }
            return fallbackRes.json();
          }
          throw new Error(error.error || "Failed to process");
        }

        return response.json();
      });

      const flowResult = coerceFlowResult(result);
      if (!flowResult) {
        throw new Error("Server returned an unexpected response — try again.");
      }

      if (flowResult.warnings.length) {
        for (const warning of flowResult.warnings) {
          showToast(warning, "warning");
        }
      }

      // The append takes 5–15s, and nothing stops the user opening a different
      // conversation from History while it runs (MobileHistoryMenu.handleLoad
      // swaps the signal unconditionally). If that happened, `base` is no
      // longer an ancestor of what's on screen — reconciling would splice the
      // NEW map into the OLD one and autosave the mash-up under the old id.
      // Drop the result instead: the take is still in IndexedDB without a
      // receipt, so the "N takes not mapped yet" nudge offers it again once
      // the right conversation is open. Same guard AskModule already uses.
      if (conversationData.value?.conversation.id !== conversationId) {
        console.warn("Append discarded — conversation switched mid-flight");
        return;
      }

      // Reconcile: layer any edits the user made DURING the round-trip (toggle,
      // delete, drag, rename) back on top of the server's AI-growth result so
      // they aren't clobbered (audit Findings 2/3/5). `base` is the request-time
      // snapshot; conversationData.value is the current (possibly-edited) signal.
      // Passthrough when nothing changed (base null, or unchanged by reference).
      const reconciled = reconcileAppendResult(
        base,
        conversationData.value,
        flowResult,
      );
      conversationData.value = reconciled;
      // The append is a NEW BASELINE, so any undo armed before it is now a
      // trap: an in-flight edit (the exact case reconcile exists for) leaves
      // an undo snapshot from BEFORE this take, and Cmd+Z has no expiry. One
      // press would roll back past the whole mapping — and since the take was
      // just receipt-stamped, the "not mapped yet" nudge would never offer it
      // again. applyRemoteConversation already drops the snapshot for exactly
      // this reason; the server's own result deserves the same.
      clearUndo();
      retryRecordingReady.value = false;
      soundBloom();

      // Stamp the take with its receipt — what this recording actually changed.
      // flowResult (THEIRS) goes in so a topic/task the user added while this
      // was in flight isn't credited to the take.
      const receipt = computeAppendReceipt(base, reconciled, flowResult);
      if (takeId) {
        updateRecording(takeId, { receipt });
        takes.value = takes.value.map((t) =>
          t.id === takeId ? { ...t, receipt } : t
        );
      }

      if (onRecordingComplete) {
        onRecordingComplete();
      }

      const line = formatAppendReceipt(receipt);
      showToast(
        line ? `Take mapped — ${line}` : "Take mapped — no new items this time",
        "success",
      );
    } catch (error) {
      console.error("❌ Error processing audio:", error);
      showErrorToast(error, "That take didn't land — give it another go.");
    } finally {
      appendingRef.current = false;
      isProcessing.value = false;
      // The nudge timer runs 1500ms after a conversation opens and bails while
      // an append is in flight — and this component has no `key`, so an append
      // started in the PREVIOUS conversation is still flying when the new one's
      // timer fires. That swallowed the "N takes not mapped yet" offer for the
      // rest of the session (only an `online` event re-armed it). Re-offer here
      // instead of resetting the recorder's own isProcessing, which would lie
      // to the mic button mid-append. No-op once nudged for this conversation,
      // so "Map now" doesn't nudge itself on every take it maps.
      nudgeUnmapped();
    }
  }

  return (
    <div
      class={`recording-hub relative${liveSession.value ? " is-hidden" : ""}`}
    >
      {
        /* The mic — record/stop/processing states in one header button.
          While recording: pulsing dot + live mm:ss timer (amber when the
          10-minute cap is near); click again to stop. */
      }
      {isRecording.value
        ? (
          <div class="inline-flex items-center gap-1.5">
            {liveAnalysisInFlight.value && (
              <span
                class="soft-kicker-pill text-[10px] px-2 py-1 animate-pulse flex items-center gap-1.5"
                role="status"
                title="Updating action items, topics, and summary from live speech"
              >
                <span
                  class="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: "var(--color-accent)" }}
                  aria-hidden="true"
                />
                <span>Updating…</span>
              </span>
            )}
            <button
              type="button"
              class="header-icon-btn is-live"
              onClick={stopRecording}
              aria-label={`Stop recording (${formatTime(recordingTime.value)})`}
              title={showTimeWarning.value
                ? `Auto-stop in ${formatTime(timeRemaining.value)}`
                : "Stop recording"}
            >
              {
                /* Live level meter — silence is visible, "is it hearing me?"
                  answers itself. Pulse stays as the no-stream fallback. */
              }
              {streamRef.current
                ? <LevelBars stream={streamRef.current} />
                : <span class="recording-hub__pulse" aria-hidden="true" />}
              {hasSystemAudio.value && (
                <i
                  class="fa fa-display text-[11px] opacity-90"
                  aria-hidden="true"
                  title="Capturing computer audio + mic"
                />
              )}
              <span
                class={`recording-hub__time${
                  showTimeWarning.value ? " is-warning" : ""
                }`}
              >
                {formatTime(recordingTime.value)}
              </span>
              <i class="fa fa-stop" aria-hidden="true" />
            </button>
          </div>
        )
        : isProcessing.value
        ? (
          <button
            type="button"
            class="header-icon-btn is-processing"
            disabled
            aria-label={`Mapping your words (${processingTime.value}s)`}
            data-tip={getProcessingMessage(processingTime.value)}
            data-tip-align="right"
          >
            <i class="fa fa-spinner fa-spin" aria-hidden="true" />
            <span class="processing-time" aria-hidden="true">
              {processingTime.value}s
            </span>
          </button>
        )
        : (
          <div class="inline-flex items-center gap-1.5">
            {canCaptureSystemAudio && (
              <button
                type="button"
                class={`header-icon-btn recording-hub__source-btn${
                  captureModeSignal.value === "mic+system" ? " is-active" : ""
                }`}
                onClick={() => {
                  const next = toggleSystemAudioMode();
                  showToast(
                    next === "mic+system"
                      ? (isSpanish()
                        ? "Modo Mic + Compu activo — capturará tu voz y el audio de la llamada"
                        : "Mic + Computer armed — captures your voice and call audio")
                      : (isSpanish()
                        ? "Modo solo micrófono activo"
                        : "Mic only armed"),
                    "info",
                    2800,
                  );
                }}
                aria-pressed={captureModeSignal.value === "mic+system"}
                aria-label={isSpanish()
                  ? "Incluir audio de la computadora"
                  : "Include computer audio"}
                data-tip={captureModeSignal.value === "mic+system"
                  ? (isSpanish()
                    ? "Mic + Compu activo (toca para solo mic)"
                    : "Mic + Computer armed (click for mic only)")
                  : (isSpanish()
                    ? "Grabar también el audio de la compu o llamada"
                    : "Also record computer / call audio")}
                data-tip-align="right"
              >
                <i class="fa fa-display" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              class="header-action-btn"
              onClick={startRecording}
              aria-label={isSpanish()
                ? "Grabar una toma nueva"
                : "Record a new take"}
              data-tip={captureModeSignal.value === "mic+system"
                ? (isSpanish()
                  ? "Graba tu voz + audio de la compu en este mapa"
                  : "Record your voice + computer audio into this map")
                : (isSpanish()
                  ? "Agrega más — se suma a este mapa"
                  : "Say more — it folds into this map")}
              data-tip-align="right"
              data-hint="record"
            >
              <i class="fa fa-microphone" aria-hidden="true" />
              <span>{isSpanish() ? "Añadir" : "Add"}</span>
            </button>
          </div>
        )}

      {
        /* Rescue chip — appears ONLY when the last take failed to map, so the
          retry path survives the takes sheet's retirement (browsing takes
          lives in the dashboard Takes card now). */
      }
      {retryRecordingReady.value && !isRecording.value &&
        !isProcessing.value && (
        <button
          type="button"
          class="header-icon-btn"
          onClick={retryLastRecording}
          aria-label="Retry mapping the last take"
          data-tip="Retry mapping the last take"
          data-tip-align="right"
        >
          <i class="fa fa-rotate-left" aria-hidden="true" />
        </button>
      )}
      {isRecording.value && journalUnsafe.value && (
        <span class="recording-hub__safety" role="status">
          Not backed up yet — stop to save this take
        </span>
      )}
    </div>
  );
}
