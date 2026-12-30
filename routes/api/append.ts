/**
 * Append Audio API Route
 *
 * Appends new audio to an existing conversation
 * - Transcribes audio
 * - Appends transcript
 * - Re-analyzes action items with smart completion detection
 * - Updates topics if needed
 * - Returns updated conversation data
 */

import { Handlers } from "$fresh/server.ts";
import {
  processAudio,
  processLiveText,
} from "@core/orchestration/conversation-flow.ts";
import type { ConversationFlowResult } from "@core/orchestration/conversation-flow.ts";
import {
  mergeAppendActionItems,
  mergeAppendEdges,
  mergeAppendNodes,
  mergeAppendSummary,
  remapExtractedByAlias,
} from "@core/orchestration/append-merge.ts";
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
import {
  MAX_EXISTING_SUMMARY,
  MAX_EXISTING_TRANSCRIPT,
  parseExistingActionItems,
  parseExistingEdges,
  parseExistingNodes,
} from "@services/appendParsing.ts";
import { normalizeExpectedSpeakers } from "@core/ai/helpers.ts";
/** Append audio processing timeout (threaded as AbortSignal to all fetches). */
const APPEND_TIMEOUT_MS = 60_000;

export const handler: Handlers = {
  async POST(req) {
    try {
      const guardResponse = await guardRequest(req);
      if (guardResponse) {
        return guardResponse;
      }

      const contentType = req.headers.get("content-type") || "";

      if (!contentType.includes("multipart/form-data")) {
        return new Response(
          JSON.stringify({ error: "Expected multipart/form-data" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      // Reject oversized uploads before buffering the full body into memory.
      const cl = req.headers.get("content-length");
      if (cl && parseInt(cl, 10) > MAX_AUDIO_SIZE + 2_097_152) {
        return new Response(
          JSON.stringify({ error: "Request body too large" }),
          { status: 413, headers: { "Content-Type": "application/json" } },
        );
      }

      const byoKey = getByoKey(req);
      const aiService = getAIService(byoKey);

      // Parse form data
      const formData = await req.formData();
      const audioFile = formData.get("audio") as File | null;
      const transcriptText = (
        formData.get("transcriptText") as string | null
      )?.trim() || "";
      const conversationId = formData.get("conversationId") as string;
      const existingTranscript = formData.get("existingTranscript") as
        | string
        | null;
      const existingActionItemsJson = formData.get("existingActionItems") as
        | string
        | null;
      const existingSummary = formData.get("existingSummary") as string | null;
      const existingNodesJson = formData.get("existingNodes") as string | null;
      const existingEdgesJson = formData.get("existingEdges") as string | null;

      if (!audioFile && !transcriptText) {
        return new Response(
          JSON.stringify({
            error: "No audio file or transcript text provided",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      if (!conversationId) {
        return new Response(
          JSON.stringify({ error: "No conversation ID provided" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      const existingActionItems = parseExistingActionItems(
        existingActionItemsJson,
        conversationId,
      );
      const existingNodes = parseExistingNodes(
        existingNodesJson,
        conversationId,
      );
      const existingEdges = parseExistingEdges(
        existingEdgesJson,
        conversationId,
      );
      const existingTitle = (formData.get("existingTitle") as string | null)
        ?.slice(0, 200) ?? undefined;

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), APPEND_TIMEOUT_MS);
      let result: ConversationFlowResult;
      try {
        if (transcriptText && !audioFile) {
          // On-Device Whisper path: audio was already transcribed locally in
          // the browser, so only text analysis runs (zero cloud audio cost).
          result = await processLiveText(
            aiService,
            transcriptText.slice(0, MAX_EXISTING_TRANSCRIPT),
            conversationId,
            [],
            existingTitle || "Conversation Map",
            {
              existingActionItems,
              existingNodes,
              existingEdges,
              existingSummary:
                existingSummary?.slice(0, MAX_EXISTING_SUMMARY) || undefined,
              signal: ctrl.signal,
            },
          );
        } else {
          // Reject empty/near-empty recordings before they hit the provider.
          if (audioFile!.size < MIN_AUDIO_SIZE) {
            return new Response(
              JSON.stringify({
                error:
                  "That recording came through empty — we didn't catch any audio. Give it another go.",
              }),
              { status: 422, headers: { "Content-Type": "application/json" } },
            );
          }

          // Validate file size (max to prevent abuse)
          if (audioFile!.size > MAX_AUDIO_SIZE) {
            return new Response(
              JSON.stringify({
                error: `File too large. Maximum size is 25MB (received ${
                  (audioFile!.size / 1024 / 1024).toFixed(1)
                }MB)`,
              }),
              { status: 413, headers: { "Content-Type": "application/json" } },
            );
          }

          // Audio metering (free tier + supporter high-speed cloud audio cap).
          const useHouseStt = houseFastSttConfigured() && !byoKey;
          const budgetBlock = await guardAudioBudget(
            req,
            audioFile!.size,
            useHouseStt,
          );
          if (budgetBlock) return budgetBlock;

          validateAudioMimeType(audioFile!);
          const expectedSpeakers = normalizeExpectedSpeakers(
            formData.get("speakerCount"),
          );
          const preferDiarization = formData.get("diarize") === "1" ||
            Deno.env.get("PROMAPPER_PREFER_DIARIZE") === "true";
          const cascadeAiService = withHouseCascadeTranscription(
            audioFile!,
            aiService,
            { byoKey, preferDiarization, expectedSpeakers },
          );
          result = await processAudio(
            cascadeAiService,
            LAZY_AUDIO_PART,
            conversationId,
            {
              existingActionItems,
              existingNodes,
              existingEdges,
              existingSummary:
                existingSummary?.slice(0, MAX_EXISTING_SUMMARY) || undefined,
              lightweightIfShort: true,
              existingTitle,
              signal: ctrl.signal,
            },
          );
        }
      } finally {
        clearTimeout(timer);
      }

      // Merge transcripts if we have existing content.
      // Cap the existing transcript to prevent OOM from oversized FormData values
      // (the field is client-controlled, not server-enforced).
      const safeExistingTranscript = existingTranscript
        ? existingTranscript.slice(0, MAX_EXISTING_TRANSCRIPT)
        : "";
      if (safeExistingTranscript) {
        const combinedTranscript =
          `${safeExistingTranscript}\n\n--- New Recording ---\n\n${result.transcript.text}`;
        result.transcript.text = combinedTranscript;
        result.conversation.transcript = combinedTranscript;
      }

      // Append summaries: keep the original base summary and only the LATEST
      // update block, so the summary doesn't grow unbounded across recordings.
      // (Also keeps the existing summary intact on short/lightweight appends,
      // which return an empty summary — previously that blanked it.)
      result.summary = mergeAppendSummary(existingSummary, result.summary);

      // Process status updates from AI analysis
      // These tell us which action items were marked as complete in the new audio

      const mergedActionItems = mergeAppendActionItems(
        existingActionItems,
        result.actionItems,
        result.statusUpdates,
      );

      // Union the topic map: append GROWS the map. Without this the AI's fresh
      // extraction of just the new clip would REPLACE nodes/edges, silently
      // deleting established topics, their relationships, and hand-dragged
      // positions on every recording. New wins on label/emoji; existing
      // positions are preserved; existing topics never vanish.
      // Merge memory first: extracted topics whose label matches an existing
      // node's label or alias get rewired to that node, so a user's merge
      // isn't resurrected by the next extraction.
      const remapped = remapExtractedByAlias(
        existingNodes,
        result.nodes,
        result.edges,
      );
      const mergedNodes = mergeAppendNodes(existingNodes, remapped.nodes);
      const validNodeIds = new Set(mergedNodes.map((n) => n.id));
      const mergedEdges = mergeAppendEdges(
        existingEdges,
        remapped.edges,
        validNodeIds,
      );

      // Build final result
      const finalResult = {
        ...result,
        actionItems: mergedActionItems,
        nodes: mergedNodes,
        edges: mergedEdges,
      };

      // If this came from a live room, push the merged result to collaborators.
      await pushResultToRoom(
        formData.get("roomId") as string | null,
        finalResult,
        formData.get("roomRev") as string | null,
      );

      // NOTE: This endpoint is stateless — two concurrent appends for the
      // same conversationId both see the same existing* state, merge
      // independently, and race on localStorage. Within one tab the client
      // request queue serializes appends; ACROSS tabs the only mitigation is
      // the storage-event "edited in another tab" warning. appendedAt is
      // stamped below but no client consumes it yet — if cross-tab appends
      // ever become a real pattern, it's the ready-made conflict detector.
      const appendedAt = Date.now();

      return new Response(
        JSON.stringify({ ...finalResult, appendedAt }),
        { headers: { "Content-Type": "application/json" } },
      );
    } catch (error) {
      console.error("❌ Append error:", error);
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
