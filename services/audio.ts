import { encodeBase64 } from "$std/encoding/base64.ts";
import { inferAudioFormat } from "@core/ai/openrouter.ts";
import type { OpenRouterAudioPart } from "@core/ai/types.ts";

export { inferAudioFormat as inferOpenRouterAudioFormat };

export interface UploadedAudioFile {
  part: OpenRouterAudioPart;
  fileName: null;
}

/**
 * Smallest audio upload we treat as a real recording. A glitched/empty capture
 * (permission race, instant tap, backgrounded mobile tab) produces a valid File
 * of only a few hundred bytes of container header; anything with actual audio is
 * comfortably over 1KB. Routes reject below this with a clear message instead of
 * forwarding a doomed request to the provider.
 */
export const MIN_AUDIO_SIZE = 1024;

/** Maximum audio upload accepted, to prevent abuse.
 *  Kept under 25MB so base64 encoding (~33% overhead) stays within
 *  Deno Deploy's 128MB free-tier memory budget. */
export const MAX_AUDIO_SIZE = 25 * 1024 * 1024;

/** Placeholder AudioPart when transcription is delegated to the house Groq→Deepgram→OpenRouter cascade, avoiding upfront base64 heap allocation unless OpenRouter audio fallback is reached. */
export const LAZY_AUDIO_PART: OpenRouterAudioPart = {
  inputAudio: { data: "", format: "webm", mimeType: "audio/webm" },
};

export function validateAudioMimeType(file: File): string {
  const mimeType = file.type || "audio/webm";
  if (mimeType && !mimeType.startsWith("audio/")) {
    throw new Error(
      `Unsupported file type: ${mimeType}. Please upload an audio file.`,
    );
  }
  return mimeType;
}

export async function uploadAudioFile(file: File): Promise<UploadedAudioFile> {
  const mimeType = validateAudioMimeType(file);
  const part: OpenRouterAudioPart = {
    inputAudio: {
      data: encodeBase64(new Uint8Array(await file.arrayBuffer())),
      format: inferAudioFormat(mimeType, file.name),
      mimeType,
    },
  };

  return { part, fileName: null };
}
