/**
 * Conversation Processing API Route
 *
 * Accepts audio or text input and processes it through the nervous system
 * Returns: conversation data, transcript, nodes, edges, action items
 */

import { Handlers } from "$fresh/server.ts";
import {
  processAudio,
  processText,
} from "@core/orchestration/conversation-flow.ts";
import {
  getByoKey,
  guardAudioBudget,
  guardRequest,
} from "@services/requestGuard.ts";
import { getAIService } from "@services/ai.ts";
import {
  LAZY_AUDIO_PART,
  MAX_AUDIO_SIZE,
  MIN_AUDIO_SIZE,
  validateAudioMimeType,
} from "@services/audio.ts";
import {
  houseFastSttConfigured,
  withHouseCascadeTranscription,
} from "@services/deepgram.ts";
import { pushResultToRoom } from "@services/partyUpdates.ts";
import { SHARE_ROOM_LIMITS } from "@core/realtime/shareProtocol.ts";
import { normalizeExpectedSpeakers } from "@core/ai/helpers.ts";

// Max accepted text length, reusing the existing transcript ceiling so anything
// processable is also shareable (one source of truth, no second magic number).
const MAX_TEXT_LENGTH = SHARE_ROOM_LIMITS.MAX_TRANSCRIPT_LENGTH;
/** Audio processing can take up to 60s for large files (transcription + analysis). */
const PROCESS_TIMEOUT_MS = 60_000;

export const handler: Handlers = {
  async POST(req) {
    try {
      const guardResponse = await guardRequest(req);
      if (guardResponse) {
        return guardResponse;
      }

      const contentType = req.headers.get("content-type") || "";
      const byoKey = getByoKey(req);
      const aiService = getAIService(byoKey);

      const conversationId = crypto.randomUUID();

      // ===============================================================
      // AUDIO UPLOAD PROCESSING
      // ===============================================================

      if (contentType.includes("multipart/form-data")) {
        // Reject oversized uploads before buffering the full body into memory.
        // MAX_AUDIO_SIZE + 2MB for form overhead (boundaries, metadata, fields).
        const cl = req.headers.get("content-length");
        if (cl && parseInt(cl, 10) > MAX_AUDIO_SIZE + 2_097_152) {
          return new Response(
            JSON.stringify({ error: "Request body too large" }),
            { status: 413, headers: { "Content-Type": "application/json" } },
          );
        }
        const formData = await req.formData();
        const audioFile = formData.get("audio") as File;

        if (!audioFile) {
          return new Response(
            JSON.stringify({ error: "No audio file provided" }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }

        // Reject empty/near-empty recordings before they hit the provider — a
        // glitched mobile capture yields a valid-but-tiny File that would
        // otherwise become a cryptic transcription failure (see append route).
        if (audioFile.size < MIN_AUDIO_SIZE) {
          return new Response(
            JSON.stringify({
              error:
                "That recording came through empty — we didn't catch any audio. Give it another go.",
            }),
            { status: 422, headers: { "Content-Type": "application/json" } },
          );
        }

        // Validate file size (max to prevent abuse)
        if (audioFile.size > MAX_AUDIO_SIZE) {
          return new Response(
            JSON.stringify({
              error: `File too large. Maximum size is 25MB (received ${
                (audioFile.size / 1024 / 1024).toFixed(1)
              }MB)`,
            }),
            { status: 413, headers: { "Content-Type": "application/json" } },
          );
        }

        // Free-tier audio metering (no-op until AUDIO_BYTES_PER_DAY is set).
        const useHouseStt = houseFastSttConfigured() && !byoKey;
        const budgetBlock = await guardAudioBudget(
          req,
          audioFile.size,
          useHouseStt,
        );
        if (budgetBlock) return budgetBlock;

        validateAudioMimeType(audioFile);
        const expectedSpeakers = normalizeExpectedSpeakers(
          formData.get("speakerCount"),
        );
        const preferDiarization = formData.get("diarize") === "1" ||
          Deno.env.get("PROMAPPER_PREFER_DIARIZE") === "true";
        const cascadeAiService = withHouseCascadeTranscription(
          audioFile,
          aiService,
          { byoKey, preferDiarization, expectedSpeakers },
        );

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), PROCESS_TIMEOUT_MS);
        let result;
        try {
          result = await processAudio(
            cascadeAiService,
            LAZY_AUDIO_PART,
            conversationId,
            {
              signal: ctrl.signal,
            },
          );
        } finally {
          clearTimeout(timer);
        }

        // If this came from a live room, push the result to all collaborators.
        await pushResultToRoom(
          formData.get("roomId") as string | null,
          result,
          formData.get("roomRev") as string | null,
        );

        return new Response(JSON.stringify(result), {
          headers: { "Content-Type": "application/json" },
        });
      }

      // ===============================================================
      // TEXT INPUT PROCESSING
      // ===============================================================

      const cl = Number(req.headers.get("content-length") || 0);
      if (Number.isFinite(cl) && cl > 2 * 1024 * 1024) {
        return new Response(
          JSON.stringify({ error: "Payload too large" }),
          { status: 413, headers: { "Content-Type": "application/json" } },
        );
      }

      const body = await req.json();
      const { text, speakers = [], roomId = null, roomRev = null } = body;

      // Non-string text (objects/arrays) would sail past the length cap below,
      // so the type check and the presence check happen together.
      if (typeof text !== "string" || !text) {
        return new Response(
          JSON.stringify({ error: "No text provided" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      // Speakers ride along into AI prompts — keep them short strings only.
      const safeSpeakers: string[] = Array.isArray(speakers)
        ? speakers.filter((s: unknown): s is string => typeof s === "string")
          .map((s: string) => s.slice(0, 100)).slice(0, 50)
        : [];

      // Cap input length before allocating/forwarding to the AI. Aligns with the
      // existing transcript ceiling (SHARE_ROOM_LIMITS.MAX_TRANSCRIPT_LENGTH):
      // anything we accept for processing must also be shareable.
      if (text.length > MAX_TEXT_LENGTH) {
        return new Response(
          JSON.stringify({
            error:
              `That's a lot of text — keep it under ${MAX_TEXT_LENGTH.toLocaleString()} characters.`,
          }),
          { status: 413, headers: { "Content-Type": "application/json" } },
        );
      }

      // Process through nervous system
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), PROCESS_TIMEOUT_MS);
      let result;
      try {
        result = await processText(
          aiService,
          text,
          conversationId,
          safeSpeakers,
          [],
          [],
          [],
          undefined,
          ctrl.signal,
        );
      } finally {
        clearTimeout(timer);
      }

      // If this came from a live room, push the result to all collaborators.
      await pushResultToRoom(roomId, result, roomRev);

      return new Response(JSON.stringify(result), {
        headers: { "Content-Type": "application/json" },
      });
    } catch (error) {
      console.error("❌ Processing error:", error);
      return new Response(
        JSON.stringify({
          error: error instanceof Error &&
              error.name === "IncompleteTranscriptError"
            ? "The transcript stopped early. Your audio is still here — please try again."
            : "Processing failed — please try again.",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  },
};
