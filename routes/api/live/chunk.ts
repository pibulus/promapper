/**
 * Live meeting chunk endpoint — lightweight audio transcription for
 * streaming meeting capture. Transcribes a short audio chunk and returns
 * the transcript text. No analysis (topics/actions run separately).
 */

import { Handlers } from "$fresh/server.ts";
import {
  getByoKey,
  guardAudioBudget,
  guardRequest,
  rejectOversizedBody,
} from "@services/requestGuard.ts";
import { getAIService } from "@services/ai.ts";
import { MAX_AUDIO_SIZE } from "@services/audio.ts";
import {
  houseFastSttConfigured,
  transcribeWithHouseCascade,
} from "@services/deepgram.ts";
import { normalizeExpectedSpeakers } from "@core/ai/helpers.ts";

/** Live chunks can be very small (Opus compressed silence <200 bytes).
 *  Raise the floor only for clearly invalid blobs (<64 bytes = no audio). */
const LIVE_CHUNK_MIN_SIZE = 64;
/** Live/marathon chunk transcription timeout — generous enough for a 15-minute marathon checkpoint. */
const CHUNK_TRANSCRIBE_TIMEOUT_MS = 45_000;

export const handler: Handlers = {
  async POST(req) {
    const guardResponse = await guardRequest(req);
    if (guardResponse) return guardResponse;

    const oversized = rejectOversizedBody(
      req,
      MAX_AUDIO_SIZE + 131_072,
      "Chunk too large",
    );
    if (oversized) return oversized;

    try {
      const formData = await req.formData();
      const audioFile = formData.get("audio") as File | null;

      if (!audioFile || audioFile.size < LIVE_CHUNK_MIN_SIZE) {
        return new Response(
          JSON.stringify({ error: "No audio data in chunk" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      // Prevent OOM — live chunks shouldn't exceed the general audio limit
      if (audioFile.size > MAX_AUDIO_SIZE) {
        return new Response(
          JSON.stringify({ error: "Chunk too large" }),
          { status: 413, headers: { "Content-Type": "application/json" } },
        );
      }

      // Free-tier audio metering (no-op until AUDIO_BYTES_PER_DAY is set).
      // A BYO request uses only that person's OpenRouter key. House Groq/Deepgram
      // would otherwise run outside the house call ceiling on their behalf.
      const byoKey = getByoKey(req);
      const useHouseStt = houseFastSttConfigured() && !byoKey;
      const budgetBlock = await guardAudioBudget(
        req,
        audioFile.size,
        useHouseStt,
      );
      if (budgetBlock) return budgetBlock;

      const reqUrl = new URL(req.url);
      const expectedSpeakers = normalizeExpectedSpeakers(
        formData.get("speakerCount") ?? reqUrl.searchParams.get("speakers"),
      );
      const preferDiarization =
        Deno.env.get("PROMAPPER_LIVE_DIARIZE") === "true" ||
        reqUrl.searchParams.get("diarize") === "1";

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), CHUNK_TRANSCRIBE_TIMEOUT_MS);
      let transcription: { text: string; speakers: string[] };
      try {
        // House cascade: Groq whisper-large-v3-turbo (US$0.04/hr, ~320ms) →
        // Deepgram nova-3 (language=multi, diarize=true) → OpenRouter audio.
        transcription = await transcribeWithHouseCascade(
          audioFile,
          getAIService(byoKey),
          {
            byoKey,
            preferDiarization,
            expectedSpeakers,
            signal: ctrl.signal,
          },
        );
      } finally {
        clearTimeout(timer);
      }

      return new Response(
        JSON.stringify({
          text: transcription.text,
          speakers: transcription.speakers,
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    } catch (error) {
      console.error("Live chunk transcription failed:", error);
      return new Response(
        JSON.stringify({ error: "Transcription failed" }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  },
};
