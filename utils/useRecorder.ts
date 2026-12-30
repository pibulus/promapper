/**
 * useRecorder — shared recording hook for HomeIsland (live) and AudioRecorder
 * (append). Consolidates the duplicated getUserMedia, MediaRecorder lifecycle,
 * chunk accumulation, timer, and cleanup logic. Divergent behaviour (chunk
 * destination, silence detection, max duration) plugs in via callbacks.
 */

import { useEffect, useRef } from "preact/hooks";
import { useSignal } from "@preact/signals";
import { IS_BROWSER } from "$fresh/runtime.ts";
import { showToast } from "@utils/toast.ts";
import { t } from "@utils/i18n.ts";
import {
  acquireAudioCapture,
  type AudioCaptureMode,
  CaptureCancelledError,
  SystemAudioMissingError,
} from "@utils/audioCapture.ts";

export interface RecorderOptions {
  /** Audio constraints passed to getUserMedia. */
  audioConstraints?: MediaTrackConstraints;
  /** Audio source mode: solo mic or mic + computer/tab audio. */
  captureMode?: AudioCaptureMode;
  /** Target Opus bitrate (48kbps keeps a 60-minute call ~21.6MB < 25MB cap). */
  audioBitsPerSecond?: number;
  /** MediaRecorder timeslice (ms). */
  timesliceMs?: number;
  /** MIME type fallback chain (first supported wins). */
  mimeTypes?: string[];
  /** Called before getUserMedia (e.g., ensureApiSession). */
  onBeforeStart?: () => Promise<void>;
  /** Called on every dataavailable chunk. */
  onChunk?: (blob: Blob) => void;
  /** Called with every MediaRecorder just before it starts, including rotated
   * live segments, so each piece has its own crash journal. */
  onTakeStart?: (recorder: MediaRecorder) => void;
  /** Called when recording stops, with the accumulated blob. */
  onStop?: (blob: Blob) => Promise<void>;
  /** Called after stream/recorder teardown (per-stop, not unmount). */
  onCleanup?: () => void;
  /** Max recording duration in seconds (0 = unlimited). */
  maxDurationSeconds?: number;
  /** Show a toast when max duration is approaching (seconds left). */
  warnAtSecondsLeft?: number;
  /** Prevent browser tab-close during active recording. */
  blockNavigation?: boolean;
  /** Silences the "Couldn't access microphone" toast (caller shows own). */
  silentMicError?: boolean;
  /**
   * Catch accidental blink-taps client-side: a stop-blob smaller than this
   * (bytes) shows a kind toast and skips onStop entirely — no wasted upload
   * round-trip. 0 (default) disables; batch recorders want ~1024 to match
   * the server's MIN_AUDIO_SIZE, streaming consumers should leave it off.
   */
  minBlobBytes?: number;
}

export interface RecorderHandle {
  isRecording: ReturnType<typeof useSignal<boolean>>;
  recordingTime: ReturnType<typeof useSignal<number>>;
  isProcessing: ReturnType<typeof useSignal<boolean>>;
  showTimeWarning: ReturnType<typeof useSignal<boolean>>;
  /** True when the active recording includes computer/tab audio. */
  hasSystemAudio: ReturnType<typeof useSignal<boolean>>;
  /** Ref to the live MediaStream (for silence analysis, etc.). */
  streamRef: ReturnType<typeof useRef<MediaStream | null>>;
  /** Ref to the MediaRecorder (for mime type, error handlers). */
  mediaRecorderRef: ReturnType<typeof useRef<MediaRecorder | null>>;
  /** Ref to accumulated audio chunks (for mid-recording flushes). */
  chunksRef: ReturnType<typeof useRef<Blob[]>>;
  startRecording: (overrideMode?: AudioCaptureMode) => Promise<void>;
  stopRecording: () => Promise<void>;
  /**
   * Close off the current recording and reopen on the same stream, returning
   * what was captured as one self-contained file. The only correct way to get
   * a mid-session flush that a decoder can actually read — see the
   * implementation for why slicing chunks cannot work.
   */
  rotateRecording: () => Promise<Blob | null>;
  /** Adopt an already-open MediaStream + running MediaRecorder (Porch → Board auto-bloom). */
  adoptRecording: (handoff: {
    stream: MediaStream;
    recorder: MediaRecorder;
    chunks: Blob[];
    startedAt: number;
    cleanupCapture?: () => void;
    hasSystemAudio?: boolean;
  }) => void;
  /** Full teardown — stops stream tracks, closes recorder. */
  cleanup: () => void;
}

export function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

// In-app webviews (Instagram, Messenger, TikTok…) block the mic without
// saying so, and the plain "denied" copy then sends people to a settings
// page that can't help. UA sniffing is the only tell there is — used ONLY to
// point the message at the right menu, never to gate recording. Most
// specific first: Messenger and Instagram UAs also carry Facebook's tokens.
// (Table from _shared-modules/in-app-browser, the fleet's shared copy.)
const IN_APP_BROWSERS: [RegExp, string][] = [
  [/FB_IAB\/MESSENGER|Messenger/i, "Messenger"],
  [/Instagram/i, "Instagram"],
  [/FBAN|FBAV|FB_IAB/i, "Facebook"],
  [/TikTok|musical_ly|BytedanceWebview/i, "TikTok"],
  [/Threads|Barcelona/i, "Threads"],
  [/Discord/i, "Discord"],
  [/LinkedInApp/i, "LinkedIn"],
  [/Snapchat/i, "Snapchat"],
  [/\bLine\//i, "LINE"],
  [/Twitter/i, "X"],
  [/Pinterest/i, "Pinterest"],
  [/Reddit/i, "Reddit"],
];

type MicEnv = { ua: string; hasMic: boolean };
const browserMicEnv = (): MicEnv => ({
  ua: globalThis.navigator?.userAgent ?? "",
  hasMic: Boolean(globalThis.navigator?.mediaDevices?.getUserMedia),
});

/**
 * The "this browser can't record here" message, or null when the failure is
 * an ordinary one. Shared by both recorders (this hook and UploadIsland's
 * own), localised. `env` is injectable so the table can be tested without a
 * browser.
 */
export function blockedMicMessage(
  err: unknown,
  env: MicEnv = browserMicEnv(),
): string | null {
  const denied = err instanceof DOMException &&
    (err.name === "NotAllowedError" || err.name === "SecurityError");
  const app = IN_APP_BROWSERS.find(([pattern]) => pattern.test(env.ua))?.[1];
  if (app && (denied || !env.hasMic)) return t().micBlocked(app);
  if (!env.hasMic) return t().micBlocked(null);
  return null;
}

/**
 * Turn a getUserMedia (or onBeforeStart) rejection into something the user
 * can act on — "grant permission", "close the other app", "you're offline"
 * and "this browser can't record at all" are four very different problems.
 */
export function describeMicError(
  err: unknown,
  env: MicEnv = browserMicEnv(),
): string {
  const blocked = blockedMicMessage(err, env);
  if (blocked) return blocked;
  if (err instanceof DOMException) {
    switch (err.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Microphone access was denied — allow it in your browser settings.";
      case "NotFoundError":
        return "No microphone found. Plug one in or check your input settings.";
      case "NotReadableError":
        return "Your microphone is busy in another app. Close it and try again.";
    }
  }
  // onBeforeStart failures (auth ping, network) carry their own message.
  if (err instanceof Error && err.message && !(err instanceof TypeError)) {
    return err.message;
  }
  return "Couldn't access microphone. Check permissions.";
}

export function useRecorder(opts: RecorderOptions = {}): RecorderHandle {
  const {
    audioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    captureMode = "mic",
    audioBitsPerSecond = 48_000,
    timesliceMs = 1000,
    // Opus-first: bare "audio/webm" usually resolves to opus anyway, but
    // asking explicitly removes the guess (the daysay chain).
    mimeTypes = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
      "",
    ],
    onBeforeStart,
    onChunk,
    onTakeStart,
    onStop,
    onCleanup,
    maxDurationSeconds = 0,
    warnAtSecondsLeft = 30,
    blockNavigation = false,
    silentMicError = false,
    minBlobBytes = 0,
  } = opts;

  const isRecording = useSignal(false);
  const recordingTime = useSignal(0);
  const isProcessing = useSignal(false);
  const showTimeWarning = useSignal(false);
  const hasSystemAudio = useSignal(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureCleanupRef = useRef<(() => void) | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const isStartingRecording = useRef(false);
  const rotatingRef = useRef<Promise<Blob | null> | null>(null);
  const stoppingRef = useRef<Promise<void> | null>(null);
  const silenced = useRef(false); // track if we've already shown the warning
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  // Keep the screen awake through a long take — a sleeping screen kills the
  // recording. Decorative-adjacent: failures never block recording.
  async function requestWakeLock() {
    if (wakeLockRef.current || !("wakeLock" in navigator)) return;
    if (document.visibilityState !== "visible") return;
    try {
      wakeLockRef.current = await navigator.wakeLock.request("screen");
      wakeLockRef.current?.addEventListener("release", () => {
        wakeLockRef.current = null;
      });
    } catch {
      // Screen may sleep; recording continues.
    }
  }

  function releaseWakeLock() {
    wakeLockRef.current?.release().catch(() => {});
    wakeLockRef.current = null;
  }

  function clearTimer() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  function cleanupMedia() {
    clearTimer();
    releaseWakeLock();
    mediaRecorderRef.current = null;
    if (captureCleanupRef.current) {
      captureCleanupRef.current();
      captureCleanupRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    hasSystemAudio.value = false;
    chunksRef.current = [];
    onCleanup?.();
  }

  function createMediaRecorder(
    stream: MediaStream,
    mimeType: string,
  ): MediaRecorder {
    const withBitrate: MediaRecorderOptions = {
      ...(mimeType ? { mimeType } : {}),
      ...(audioBitsPerSecond > 0 ? { audioBitsPerSecond } : {}),
    };
    try {
      return new MediaRecorder(stream, withBitrate);
    } catch {
      return new MediaRecorder(stream, mimeType ? { mimeType } : {});
    }
  }

  async function startRecording(
    overrideMode?: AudioCaptureMode,
  ): Promise<void> {
    if (
      isRecording.value || mediaRecorderRef.current ||
      isStartingRecording.current
    ) return;

    const effectiveMode = overrideMode ?? captureMode;
    isStartingRecording.current = true;
    try {
      // Acquire audio FIRST while transient user click activation is still
      // fresh — getDisplayMedia rejects if delayed behind an async auth fetch.
      const capture = await acquireAudioCapture({
        mode: effectiveMode,
        audioConstraints,
        onSystemAudioEnded: () => {
          hasSystemAudio.value = false;
          showToast(t().systemAudioEnded, "info", 5000);
        },
        onMicReconnected: () => {
          showToast("Mic reconnected — recording kept going.", "info", 3500);
        },
        onMicLost: () => {
          showToast(
            "Your microphone disconnected — check your audio input.",
            "warning",
            5000,
          );
        },
      });
      if (!isStartingRecording.current) {
        capture.cleanup();
        return;
      }
      streamRef.current = capture.stream;
      captureCleanupRef.current = capture.cleanup;
      hasSystemAudio.value = capture.hasSystemAudio;

      if (effectiveMode === "mic+system" && !capture.hasMicAudio) {
        showToast(
          "Couldn't grab your mic — recording computer audio only.",
          "warning",
          5000,
        );
      }

      await onBeforeStart?.();
      if (!isStartingRecording.current) {
        cleanupMedia();
        return;
      }

      const stream = streamRef.current;
      if (!stream) {
        cleanupMedia();
        return;
      }

      // Pick best supported MIME type
      let mimeType = "";
      for (const candidate of mimeTypes) {
        if (!candidate || MediaRecorder.isTypeSupported(candidate)) {
          mimeType = candidate;
          break;
        }
      }
      const recorder = createMediaRecorder(stream, mimeType);
      if (!isStartingRecording.current) {
        cleanupMedia();
        return;
      }
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
          onChunk?.(e.data);
        }
      };

      onTakeStart?.(recorder);
      recorder.start(timesliceMs);

      isRecording.value = true;
      recordingTime.value = 0;
      showTimeWarning.value = false;
      silenced.current = false;
      isStartingRecording.current = false;
      void requestWakeLock();

      // Derive elapsed from wall clock, not tick counting: iOS throttles
      // background intervals, so a counter silently falls behind (and the
      // max-duration stop fires late). With a timestamp the first foreground
      // tick catches up to the truth.
      const startedAt = Date.now();
      timerRef.current = setInterval(() => {
        recordingTime.value = Math.floor((Date.now() - startedAt) / 1000);
        const remaining = maxDurationSeconds
          ? maxDurationSeconds - recordingTime.value
          : Infinity;
        if (
          warnAtSecondsLeft > 0 && remaining <= warnAtSecondsLeft &&
          !showTimeWarning.value && maxDurationSeconds > 0
        ) {
          showTimeWarning.value = true;
        }
        if (
          maxDurationSeconds > 0 && recordingTime.value >= maxDurationSeconds
        ) {
          stopRecording();
        }
      }, 1000) as unknown as number;
    } catch (err) {
      isStartingRecording.current = false;
      // Release whatever we'd already taken. streamRef is assigned before the
      // MediaRecorder is constructed, so a throw after that point left the mic
      // open (recording light on, tracks live) with a dead recorder still in
      // the ref — and nothing here undid it. cleanupMedia is the teardown both
      // normal paths already use.
      cleanupMedia();
      if (err instanceof CaptureCancelledError) {
        return;
      }
      if (err instanceof SystemAudioMissingError) {
        showToast(err.message, "warning", 7000);
        return;
      }
      console.error("useRecorder start failed:", err);
      if (!silentMicError) {
        showToast(describeMicError(err), "error");
      }
    }
  }

  async function stopRecording(): Promise<void> {
    if (stoppingRef.current) return stoppingRef.current;

    isStartingRecording.current = false;
    clearTimer();
    if (
      (!mediaRecorderRef.current && !rotatingRef.current) ||
      (!isRecording.value && !rotatingRef.current)
    ) {
      return;
    }

    isProcessing.value = true;
    isRecording.value = false;

    const run = (async (): Promise<void> => {
      try {
        // Coordinate with an in-flight rotateRecording() so we never overwrite
        // its recorder.onstop handler or double-capture the same audio chunks.
        const pendingRotate = rotatingRef.current;
        if (pendingRotate) {
          await pendingRotate.catch(() => null);
        }

        const recorder = mediaRecorderRef.current;
        if (recorder && recorder.state !== "inactive") {
          await Promise.race([
            new Promise<void>((resolve) => {
              recorder.onstop = () => resolve();
              recorder.stop();
            }),
            new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
          ]);
        }

        const blob = new Blob(chunksRef.current, {
          type: recorder?.mimeType || "audio/webm",
        });
        chunksRef.current = [];

        // Blink-tap gate: mirror the server's kind copy without the round-trip.
        // Skip the empty-blink toast if an overlapping rotation just claimed
        // and returned the captured chunks to its caller.
        if (minBlobBytes > 0 && blob.size < minBlobBytes) {
          if (!pendingRotate) {
            showToast(
              "That recording came through empty — we didn't catch any audio. Give it another go.",
              "info",
            );
          }
          return;
        }

        try {
          await onStop?.(blob);
        } catch (err) {
          console.error("useRecorder onStop failed:", err);
        }
      } finally {
        cleanupMedia();
        isProcessing.value = false;
      }
    })();

    stoppingRef.current = run;
    try {
      await run;
    } finally {
      if (stoppingRef.current === run) stoppingRef.current = null;
    }
  }

  /**
   * Close off the current recording and immediately open a new one on the SAME
   * stream, returning what was captured as ONE self-contained file.
   *
   * MediaRecorder writes the container header (WebM's EBML/Segment, MP4's
   * ftyp/moov) into its FIRST dataavailable blob and nowhere else. So slicing
   * chunks out of a running recording yields fragments no decoder can read —
   * measured in-browser: the first flush decodes, every flush after it fails
   * with "EncodingError: Unable to decode audio data". Live transcription had
   * been dying after its first chunk for exactly this reason.
   *
   * Prepending the header blob to later flushes does produce a decodable file,
   * but it re-sends the recording's opening audio inside every chunk (measured:
   * 1.92s of audio where only 1.5s was spoken), so the transcript stutters.
   * Rotating is the honest fix: each flush is a real recording.
   *
   * The mic is never released — the new recorder rides the same tracks — so
   * there's no permission re-prompt and no gap beyond the swap itself.
   */
  async function rotateRecording(): Promise<Blob | null> {
    if (rotatingRef.current || stoppingRef.current || !isRecording.value) {
      return null;
    }

    const run = (async (): Promise<Blob | null> => {
      const recorder = mediaRecorderRef.current;
      const stream = streamRef.current;
      if (!recorder || !stream || recorder.state === "inactive") return null;

      await Promise.race([
        new Promise<void>((resolve) => {
          recorder.onstop = () => resolve();
          recorder.stop();
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
      ]);

      const captured = chunksRef.current;
      chunksRef.current = [];
      const mimeType = recorder.mimeType;
      const blob = captured.length
        ? new Blob(captured, { type: mimeType || "audio/webm" })
        : null;

      // If the user hit Stop while we were rotating, don't resurrect the mic.
      if (
        !isRecording.value || stoppingRef.current ||
        streamRef.current !== stream
      ) {
        mediaRecorderRef.current = null;
        return blob;
      }

      const next = createMediaRecorder(stream, mimeType);
      mediaRecorderRef.current = next;
      next.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
          onChunk?.(e.data);
        }
      };
      onTakeStart?.(next);
      next.start(timesliceMs);
      return blob;
    })();

    rotatingRef.current = run;
    try {
      return await run;
    } finally {
      if (rotatingRef.current === run) rotatingRef.current = null;
    }
  }

  function adoptRecording(handoff: {
    stream: MediaStream;
    recorder: MediaRecorder;
    chunks: Blob[];
    startedAt: number;
    cleanupCapture?: () => void;
    hasSystemAudio?: boolean;
  }): void {
    if (isRecording.value || mediaRecorderRef.current) return;
    clearTimer();

    streamRef.current = handoff.stream;
    captureCleanupRef.current = handoff.cleanupCapture ?? null;
    hasSystemAudio.value = Boolean(handoff.hasSystemAudio);
    mediaRecorderRef.current = handoff.recorder;
    chunksRef.current = handoff.chunks;

    handoff.recorder.ondataavailable = (e) => {
      if (e.data.size > 0) {
        chunksRef.current.push(e.data);
        onChunk?.(e.data);
      }
    };

    onTakeStart?.(handoff.recorder);
    isRecording.value = true;
    recordingTime.value = Math.max(
      0,
      Math.floor((Date.now() - handoff.startedAt) / 1000),
    );
    showTimeWarning.value = false;
    silenced.current = false;
    isStartingRecording.current = false;
    void requestWakeLock();

    const startedAt = handoff.startedAt;
    timerRef.current = setInterval(() => {
      recordingTime.value = Math.floor((Date.now() - startedAt) / 1000);
      const remaining = maxDurationSeconds
        ? maxDurationSeconds - recordingTime.value
        : Infinity;
      if (
        warnAtSecondsLeft > 0 && remaining <= warnAtSecondsLeft &&
        !showTimeWarning.value && maxDurationSeconds > 0
      ) {
        showTimeWarning.value = true;
      }
      if (
        maxDurationSeconds > 0 && recordingTime.value >= maxDurationSeconds
      ) {
        stopRecording();
      }
    }, 1000) as unknown as number;
  }

  function cleanup(): void {
    isStartingRecording.current = false;
    isRecording.value = false;
    clearTimer();
    releaseWakeLock();
    if (mediaRecorderRef.current) {
      try {
        if (mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // Ignore already-stopped recorder
      }
      mediaRecorderRef.current = null;
    }
    if (captureCleanupRef.current) {
      captureCleanupRef.current();
      captureCleanupRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    hasSystemAudio.value = false;
    chunksRef.current = [];
  }

  // Teardown on unmount — even if component unmounts during recording.
  useEffect(() => {
    return () => cleanup();
  }, []);

  // The browser drops the wake lock whenever the tab hides and never hands it
  // back, so one glance at another app mid-meeting left the screen free to
  // sleep for the rest of the take. Re-arm on the way back in.
  useEffect(() => {
    if (!IS_BROWSER) return;
    const onVisible = () => {
      if (isRecording.value) void requestWakeLock();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // Block tab-close during active recording.
  useEffect(() => {
    if (!IS_BROWSER || !blockNavigation) return;
    const handler = (e: BeforeUnloadEvent) => {
      if (isRecording.value) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isRecording.value]);

  return {
    isRecording,
    recordingTime,
    isProcessing,
    showTimeWarning,
    hasSystemAudio,
    streamRef,
    mediaRecorderRef,
    chunksRef,
    startRecording,
    stopRecording,
    rotateRecording,
    adoptRecording,
    cleanup,
  };
}
