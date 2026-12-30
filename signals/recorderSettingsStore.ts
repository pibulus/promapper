/**
 * Persistent recorder preferences:
 * - Audio source ("mic" vs "mic+system")
 * - Expected speaker count ("auto" | "1" | "2" | "3" | "4+")
 *
 * Shared between the Porch (UploadIsland), the Board header (AudioRecorder),
 * and Live Rooms (HomeIsland) so settings stay armed across takes.
 */

import { signal } from "@preact/signals";
import { IS_BROWSER } from "$fresh/runtime.ts";
import {
  type AudioCaptureMode,
  supportsSystemAudioCapture,
} from "@utils/audioCapture.ts";
import {
  type ExpectedSpeakers,
  normalizeExpectedSpeakers,
} from "@core/ai/helpers.ts";

export type { ExpectedSpeakers };

const STORAGE_KEY = "promapper_capture_mode";
const SPEAKERS_STORAGE_KEY = "promapper_expected_speakers";

function loadInitialMode(): AudioCaptureMode {
  if (!IS_BROWSER || !supportsSystemAudioCapture()) return "mic";
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "mic+system") return "mic+system";
  } catch {
    // Ignore storage failures (private mode / blocked cookies)
  }
  return "mic";
}

function loadInitialSpeakers(): ExpectedSpeakers {
  if (!IS_BROWSER) return "auto";
  try {
    return normalizeExpectedSpeakers(
      localStorage.getItem(SPEAKERS_STORAGE_KEY),
    );
  } catch {
    return "auto";
  }
}

export const captureModeSignal = signal<AudioCaptureMode>(loadInitialMode());
export const expectedSpeakersSignal = signal<ExpectedSpeakers>(
  loadInitialSpeakers(),
);

export function setCaptureMode(mode: AudioCaptureMode): void {
  const effective: AudioCaptureMode =
    mode === "mic+system" && !supportsSystemAudioCapture() ? "mic" : mode;
  captureModeSignal.value = effective;
  if (IS_BROWSER) {
    try {
      localStorage.setItem(STORAGE_KEY, effective);
    } catch {
      // Ignore storage failures
    }
  }
}

export function setExpectedSpeakers(count: ExpectedSpeakers): void {
  const normalized = normalizeExpectedSpeakers(count);
  expectedSpeakersSignal.value = normalized;
  if (IS_BROWSER) {
    try {
      localStorage.setItem(SPEAKERS_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage failures
    }
  }
}

export function toggleSystemAudioMode(): AudioCaptureMode {
  const next: AudioCaptureMode = captureModeSignal.value === "mic+system"
    ? "mic"
    : "mic+system";
  setCaptureMode(next);
  return captureModeSignal.value;
}

/** True when server STT should prefer diarization for this capture setup. */
export function shouldPreferDiarization(
  hadSystemAudio: boolean,
  expectedSpeakers: ExpectedSpeakers = expectedSpeakersSignal.value,
): boolean {
  if (expectedSpeakers === "1") return false;
  if (
    expectedSpeakers === "2" || expectedSpeakers === "3" ||
    expectedSpeakers === "4+"
  ) {
    return true;
  }
  return hadSystemAudio;
}
