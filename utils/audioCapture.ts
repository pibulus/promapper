/**
 * Resilient Audio Capture & Dual-Source Mixing (Mic + Computer Audio)
 *
 * Handles two real-world desktop recording realities:
 * 1. Concurrent recording resilience: when another app (Messenger, Zoom,
 *    Discord, TalkType, OBS) is already using the mic, macOS/Chrome can reject
 *    strict DSP constraints (echoCancellation / Voice Processing IO) with
 *    NotReadableError or OverconstrainedError. We fall back gracefully across
 *    raw constraints, bare `{ audio: true }`, and alternate audio inputs.
 * 2. Dual-source call capture ("mic+system"): combines computer/tab audio from
 *    `getDisplayMedia` (keeping local playback unmuted so the caller still
 *    hears their friend) with the user's microphone through an isolated
 *    Web Audio mixer (DynamicsCompressor → MediaStreamAudioDestinationNode,
 *    never routed to local speakers so there's zero feedback loop).
 */

export type AudioCaptureMode = "mic" | "mic+system";

export class CaptureCancelledError extends Error {
  constructor(message = "Screen/tab audio selection cancelled") {
    super(message);
    this.name = "CaptureCancelledError";
  }
}

export class SystemAudioMissingError extends Error {
  constructor(
    message =
      "No computer audio came through — pick your call tab or Entire Screen and switch ‘Share audio’ on.",
  ) {
    super(message);
    this.name = "SystemAudioMissingError";
  }
}

export interface CaptureEnv {
  ua: string;
  hasDisplayMedia: boolean;
}

function browserCaptureEnv(): CaptureEnv {
  const nav = globalThis.navigator;
  return {
    ua: nav?.userAgent ?? "",
    hasDisplayMedia: Boolean(nav?.mediaDevices?.getDisplayMedia),
  };
}

const MOBILE_UA = /iPhone|iPad|iPod|Android/i;

/**
 * Desktop browsers with getDisplayMedia support tab and/or system audio
 * capture (Chrome/Edge/Arc/Brave on macOS 13+, Windows, ChromeOS, Linux).
 * Mobile browsers do not expose system/tab audio through getDisplayMedia.
 */
export function supportsSystemAudioCapture(
  env: CaptureEnv = browserCaptureEnv(),
): boolean {
  if (!env.hasDisplayMedia) return false;
  if (MOBILE_UA.test(env.ua)) return false;
  return true;
}

function isRetryableMicError(err: unknown): boolean {
  if (!(err instanceof DOMException)) return false;
  return (
    err.name === "OverconstrainedError" ||
    err.name === "ConstraintNotSatisfiedError" ||
    err.name === "NotReadableError" ||
    err.name === "AbortError"
  );
}

/**
 * Acquire a microphone MediaStream resiliently so ProMapper still captures
 * audio when another call or recording app already holds hardware DSP or
 * exclusive audio settings.
 */
export async function acquireMicStream(
  preferredConstraints: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
  mediaDevices: Pick<MediaDevices, "getUserMedia" | "enumerateDevices"> =
    navigator.mediaDevices,
): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    { audio: preferredConstraints },
    // Bypass hardware Voice Processing / DSP when another app holds it
    {
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    },
    // Bare browser default — widest compatibility with virtual/loopback devices
    { audio: true },
  ];

  let lastError: unknown = null;
  for (const constraints of attempts) {
    try {
      return await mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastError = err;
      if (!isRetryableMicError(err)) throw err;
    }
  }

  // Last resort when the default device is locked exclusively by another app:
  // try any other connected microphone input before failing.
  if (
    lastError instanceof DOMException &&
    lastError.name === "NotReadableError" &&
    typeof mediaDevices.enumerateDevices === "function"
  ) {
    try {
      const devices = await mediaDevices.enumerateDevices();
      const altInputs = devices.filter(
        (d) =>
          d.kind === "audioinput" && d.deviceId &&
          d.deviceId !== "default" && d.deviceId !== "communications",
      );
      for (const dev of altInputs) {
        try {
          return await mediaDevices.getUserMedia({
            audio: { deviceId: { exact: dev.deviceId } },
          });
        } catch (altErr) {
          lastError = altErr;
        }
      }
    } catch {
      // Ignore enumeration errors; throw the original error below
    }
  }

  throw lastError;
}

export interface AcquireCaptureOptions {
  mode: AudioCaptureMode;
  audioConstraints?: MediaTrackConstraints;
  /** Called if the user stops sharing computer audio mid-recording. */
  onSystemAudioEnded?: () => void;
  /** Called if the mic track drops and gets hot-swapped back in. */
  onMicReconnected?: () => void;
  /** Called if the mic track drops unexpectedly and cannot be re-acquired. */
  onMicLost?: () => void;
}

export interface AcquiredAudioCapture {
  /** Single-track MediaStream ready for MediaRecorder and visualizers. */
  stream: MediaStream;
  mode: AudioCaptureMode;
  hasMicAudio: boolean;
  hasSystemAudio: boolean;
  /** Stops all underlying mic/display/mixer tracks and closes AudioContext. */
  cleanup: () => void;
}

function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped tracks
    }
  }
}

/**
 * Acquire either a solo microphone stream (`"mic"`) or a live-mixed dual stream
 * (`"mic+system"`) combining computer/tab audio with the microphone.
 *
 * IMPORTANT: When `mode === "mic+system"`, call this BEFORE any async network
 * requests inside the user click handler so `getDisplayMedia()` receives live
 * transient user activation.
 */
export async function acquireAudioCapture(
  options: AcquireCaptureOptions,
): Promise<AcquiredAudioCapture> {
  const {
    mode,
    audioConstraints,
    onSystemAudioEnded,
    onMicReconnected,
    onMicLost,
  } = options;

  if (mode !== "mic+system" || !supportsSystemAudioCapture()) {
    const micStream = await acquireMicStream(audioConstraints);
    let cleaned = false;
    const micTrack = micStream.getAudioTracks()[0];
    const handleMicEnded = () => {
      if (!cleaned) onMicLost?.();
    };
    micTrack?.addEventListener("ended", handleMicEnded);

    return {
      stream: micStream,
      mode: "mic",
      hasMicAudio: Boolean(micTrack),
      hasSystemAudio: false,
      cleanup: () => {
        cleaned = true;
        micTrack?.removeEventListener("ended", handleMicEnded);
        stopStreamTracks(micStream);
      },
    };
  }

  // 1. Request tab / system audio FIRST while transient user activation is hot.
  let displayStream: MediaStream;
  try {
    displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: true, // required by spec to open the browser share picker
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        // Keep local audio unmuted so the user still hears their call/friend!
        suppressLocalAudioPlayback: false,
      } as MediaTrackConstraints,
      // Chrome/Edge/Arc hints: offer system audio & hide ProMapper itself
      systemAudio: "include",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
    } as DisplayMediaStreamOptions);
  } catch (err) {
    if (
      err instanceof DOMException &&
      (err.name === "NotAllowedError" || err.name === "AbortError")
    ) {
      throw new CaptureCancelledError();
    }
    throw err;
  }

  // Immediately stop the mandatory display video track so there's zero screen
  // video capture overhead; audio tracks remain live independently.
  for (const vt of displayStream.getVideoTracks()) {
    try {
      vt.stop();
    } catch {
      // Ignore
    }
  }

  const sysAudioTracks = displayStream.getAudioTracks();
  if (sysAudioTracks.length === 0) {
    stopStreamTracks(displayStream);
    throw new SystemAudioMissingError();
  }

  // 2. Acquire the microphone stream alongside computer audio.
  let micStream: MediaStream | null = null;
  try {
    micStream = await acquireMicStream(audioConstraints);
  } catch (err) {
    // If permission was explicitly denied, fail loudly; if no mic / mic busy
    // we still have computer audio so let the call recording proceed!
    if (
      err instanceof DOMException &&
      (err.name === "NotAllowedError" || err.name === "SecurityError")
    ) {
      stopStreamTracks(displayStream);
      throw err;
    }
    console.warn(
      "[audioCapture] Mic unavailable alongside computer audio, continuing with computer audio:",
      err,
    );
  }

  // 3. Mix computer audio + mic cleanly through Web Audio API into one track.
  // MediaRecorder only encodes ONE audio track from a MediaStream, so mixing
  // through AudioContext → MediaStreamAudioDestinationNode is required for
  // both voices to be heard and transcribed. Never connect to ctx.destination
  // (speakers) so there is zero local echo/feedback.
  let mixCtx: AudioContext;
  try {
    mixCtx = new AudioContext();
    if (mixCtx.state === "suspended") {
      await mixCtx.resume().catch(() => {});
    }
  } catch (err) {
    stopStreamTracks(displayStream);
    stopStreamTracks(micStream);
    throw err;
  }

  const dest = mixCtx.createMediaStreamDestination();
  const limiter = mixCtx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 12;
  limiter.ratio.value = 4;
  limiter.attack.value = 0.005;
  limiter.release.value = 0.1;
  limiter.connect(dest);

  const sysStream = new MediaStream(sysAudioTracks);
  const sysGain = mixCtx.createGain();
  sysGain.gain.value = 1.0;
  const sysSource = mixCtx.createMediaStreamSource(sysStream);
  sysSource.connect(sysGain).connect(limiter);

  const micGain = mixCtx.createGain();
  micGain.gain.value = 1.0;
  let micSource: MediaStreamAudioSourceNode | null = null;
  if (micStream && micStream.getAudioTracks().length > 0) {
    micSource = mixCtx.createMediaStreamSource(micStream);
    micSource.connect(micGain).connect(limiter);
  }

  let cleaned = false;

  // Keep the mixer awake if Chrome suspends AudioContext on background switch.
  const handleCtxState = () => {
    if (!cleaned && mixCtx.state === "suspended") {
      void mixCtx.resume().catch(() => {});
    }
  };
  mixCtx.addEventListener("statechange", handleCtxState);

  const sysTrack = sysAudioTracks[0];
  const handleSysEnded = () => {
    if (!cleaned) onSystemAudioEnded?.();
  };
  sysTrack?.addEventListener("ended", handleSysEnded);

  // Hot-swap mic if macOS switches Bluetooth profiles or another app resets
  // audio mid-call — the mixer destination stream keeps running smoothly.
  const attachMicWatch = (stream: MediaStream | null) => {
    const track = stream?.getAudioTracks()[0];
    if (!track) return;
    track.addEventListener("ended", () => {
      if (cleaned) return;
      void (async () => {
        try {
          const fresh = await acquireMicStream(audioConstraints);
          if (cleaned) {
            stopStreamTracks(fresh);
            return;
          }
          try {
            micSource?.disconnect();
          } catch {
            // Ignore
          }
          stopStreamTracks(micStream);
          micStream = fresh;
          micSource = mixCtx.createMediaStreamSource(fresh);
          micSource.connect(micGain);
          attachMicWatch(fresh);
          onMicReconnected?.();
        } catch {
          if (!cleaned) onMicLost?.();
        }
      })();
    }, { once: true });
  };
  attachMicWatch(micStream);

  return {
    stream: dest.stream,
    mode: "mic+system",
    hasMicAudio: Boolean(micStream && micStream.getAudioTracks().length > 0),
    hasSystemAudio: true,
    cleanup: () => {
      cleaned = true;
      mixCtx.removeEventListener("statechange", handleCtxState);
      sysTrack?.removeEventListener("ended", handleSysEnded);
      try {
        sysSource.disconnect();
      } catch {
        // Ignore
      }
      try {
        micSource?.disconnect();
      } catch {
        // Ignore
      }
      stopStreamTracks(micStream);
      stopStreamTracks(displayStream);
      stopStreamTracks(dest.stream);
      mixCtx.close().catch(() => {});
    },
  };
}
