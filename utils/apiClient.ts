/**
 * apiClient — shared authenticated JSON transport and cloud-first + on-device
 * Whisper rescue pipeline for `/api/process`, `/api/append`, and `/api/live/chunk`.
 *
 * Guarantees:
 *   - Every non-2xx error is parsed with `.json().catch(() => ({}))` into a
 *     structured `ApiError` (never crashing with a raw SyntaxError on HTML 502s).
 *   - Audio submissions share ONE rescue policy:
 *       1. Strict local mode (`localWhisperSignal`) → transcribe on-device.
 *       2. Cloud-first POST → on `429 { use_local_whisper: true }` or
 *          `5xx && hasCachedOfflineWhisper()`, rescue transparently via
 *          On-Device Whisper without losing the take or audio file.
 */

import { localWhisperSignal } from "@signals/supporterStore.ts";
import { ensureApiSession } from "./apiAuth.ts";
import {
  getLocalWhisperModel,
  hasCachedOfflineWhisper,
  transcribeWithOfflineWhisper,
  type WhisperModelTier,
} from "./offlineWhisper.ts";
import { enqueueApiRequest } from "./requestQueue.ts";
import { showToast } from "./toast.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly payload: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    payload: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

async function parseErrorResponse(
  response: Response,
  fallbackError: string,
): Promise<ApiError> {
  const raw = await response.json().catch(() => ({}));
  const payload = raw && typeof raw === "object"
    ? (raw as Record<string, unknown>)
    : {};
  const msg = typeof payload.error === "string" && payload.error.trim()
    ? payload.error
    : fallbackError;
  return new ApiError(msg, response.status, payload);
}

export interface ApiJsonOptions {
  /** Serialize through the client-side AI request queue (default: true). */
  queued?: boolean;
  /** Skip `ensureApiSession()` when the caller already verified the session. */
  skipSessionCheck?: boolean;
  /** Fallback error message when the response has no JSON `error` field. */
  fallbackError?: string;
  /** Request timeout in ms when `queued` is true (defaults to queue default). */
  timeoutMs?: number;
}

/**
 * Fetch a JSON API endpoint with optional session auth check, request queue
 * serialization, and structured `ApiError` handling.
 */
export async function apiJson<T = unknown>(
  url: string,
  init: RequestInit = {},
  opts: ApiJsonOptions = {},
): Promise<T> {
  const {
    queued = true,
    skipSessionCheck = false,
    fallbackError = "Request failed",
    timeoutMs,
  } = opts;

  if (!skipSessionCheck) {
    await ensureApiSession();
  }

  const run = async (signal?: AbortSignal): Promise<T> => {
    const response = await fetch(url, {
      ...init,
      signal: init.signal ?? signal,
    });
    if (!response.ok) {
      throw await parseErrorResponse(response, fallbackError);
    }
    return await response.json() as T;
  };

  if (queued) {
    return await enqueueApiRequest(({ signal }) => run(signal), timeoutMs);
  }
  return await run();
}

const WHISPER_MODEL_MB: Record<WhisperModelTier, number> = {
  tiny: 75,
  base: 140,
  small: 250,
};

export type LocalWhisperReason = "preference" | "rate_limit" | "server_error";

export interface AudioWhisperRescueOptions<T> {
  /** Audio Blob (recorded take, uploaded file, or live segment). */
  audioBlob: Blob;
  /** Cloud endpoint URL (e.g. `"/api/process"`, `"/api/append"`, `"/api/live/chunk"`). */
  url: string;
  /** Build the cloud request body (typically a `FormData` carrying the audio blob). */
  buildCloudBody: () => BodyInit;
  /**
   * Handle the transcript returned by On-Device Whisper:
   * - For `/api/process` and `/api/append`: POST the local transcript and return the JSON result.
   * - For `/api/live/chunk`: return `{ text, speakers: [] }` directly without an extra HTTP call.
   */
  onLocalTranscript: (
    text: string,
    ctx: { signal?: AbortSignal; reason: LocalWhisperReason },
  ) => Promise<T> | T;
  /** Serialize through `enqueueApiRequest` (default: true). */
  queued?: boolean;
  /** Skip `ensureApiSession()` when already verified (default: false). */
  skipSessionCheck?: boolean;
  /** Show status toasts when routing through On-Device Whisper (default: true). */
  notifyOnLocal?: boolean;
  /** Fallback error message when the server doesn't return JSON `{ error }`. */
  fallbackError?: string;
  /** Error message thrown if On-Device Whisper returns blank text (skipped when omitted). */
  emptyTranscriptError?: string;
  /** Optional alternate empty-transcript error when `localWhisperSignal` preference is active. */
  emptyPreferenceTranscriptError?: string;
  /** Request timeout in ms when `queued` is true. */
  timeoutMs?: number;
}

/**
 * Submit an audio Blob cloud-first with automatic On-Device Whisper rescue on
 * `localWhisperSignal`, `429 { use_local_whisper: true }`, or
 * `5xx && hasCachedOfflineWhisper()`.
 */
export async function submitAudioWithWhisperRescue<T = unknown>(
  opts: AudioWhisperRescueOptions<T>,
): Promise<T> {
  const {
    audioBlob,
    url,
    buildCloudBody,
    onLocalTranscript,
    queued = true,
    skipSessionCheck = false,
    notifyOnLocal = true,
    fallbackError = "Processing failed",
    emptyTranscriptError,
    emptyPreferenceTranscriptError,
    timeoutMs,
  } = opts;

  if (!skipSessionCheck) {
    await ensureApiSession();
  }

  const run = async (signal?: AbortSignal): Promise<T> => {
    if (localWhisperSignal.value) {
      if (notifyOnLocal) {
        showToast("Transcribing locally with On-Device Whisper…", "info");
      }
      const localText = await transcribeWithOfflineWhisper(audioBlob);
      const emptyMsg = emptyPreferenceTranscriptError ?? emptyTranscriptError;
      if (!localText.trim() && emptyMsg) {
        throw new Error(emptyMsg);
      }
      return await onLocalTranscript(localText, {
        signal,
        reason: "preference",
      });
    }

    const response = await fetch(url, {
      method: "POST",
      body: buildCloudBody(),
      signal,
    });

    if (!response.ok) {
      const apiErr = await parseErrorResponse(response, fallbackError);
      const isRateLimitRescue = response.status === 429 &&
        Boolean(apiErr.payload.use_local_whisper);
      const isServerRescue = response.status >= 500 &&
        (await hasCachedOfflineWhisper());

      if (isRateLimitRescue || isServerRescue) {
        if (notifyOnLocal) {
          if (isRateLimitRescue) {
            const cached = await hasCachedOfflineWhisper();
            if (cached) {
              showToast(
                "Cloud audio allowance reached — finishing take on-device…",
                "info",
              );
            } else {
              showToast(
                `Cloud audio allowance reached — downloading On-Device Whisper (~${
                  WHISPER_MODEL_MB[getLocalWhisperModel()]
                } MB) to finish this take locally…`,
                "info",
              );
            }
          } else {
            showToast("Cloud speech busy — rescuing take on-device…", "info");
          }
        }
        const localText = await transcribeWithOfflineWhisper(audioBlob);
        if (!localText.trim() && emptyTranscriptError) {
          throw new Error(emptyTranscriptError);
        }
        return await onLocalTranscript(localText, {
          signal,
          reason: isRateLimitRescue ? "rate_limit" : "server_error",
        });
      }

      throw apiErr;
    }

    return await response.json() as T;
  };

  if (queued) {
    return await enqueueApiRequest(({ signal }) => run(signal), timeoutMs);
  }
  return await run();
}
