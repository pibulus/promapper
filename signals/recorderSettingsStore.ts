/**
 * Persistent recorder source preference ("mic" vs "mic+system").
 *
 * Shared between the Porch (UploadIsland), the Board header (AudioRecorder),
 * and Live Rooms (HomeIsland) so turning on "Mic + Computer" stays armed when
 * exiting back to the porch or starting another take.
 */

import { signal } from "@preact/signals";
import { IS_BROWSER } from "$fresh/runtime.ts";
import {
  type AudioCaptureMode,
  supportsSystemAudioCapture,
} from "@utils/audioCapture.ts";

const STORAGE_KEY = "promapper_capture_mode";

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

export const captureModeSignal = signal<AudioCaptureMode>(loadInitialMode());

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

export function toggleSystemAudioMode(): AudioCaptureMode {
  const next: AudioCaptureMode = captureModeSignal.value === "mic+system"
    ? "mic"
    : "mic+system";
  setCaptureMode(next);
  return captureModeSignal.value;
}
