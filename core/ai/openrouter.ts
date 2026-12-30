/**
 * OpenRouter AI Service - Framework Agnostic
 *
 * Uses OpenRouter's OpenAI-compatible chat completions API.
 */

import { encodeBase64 } from "$std/encoding/base64.ts";
import { chatViaGemini, isQuotaError } from "./geminiFallback.ts";
import type { ActionItem, EdgeInput, NodeInput } from "../types/index.ts";
import {
  cleanTranscriptText,
  type ExpectedSpeakers,
  extractSpeakers,
  parseActionItemsResponse,
  parseGraphResponse,
  parseStatusUpdatesResponse,
  withRetry,
} from "./helpers.ts";
import {
  buildActionItemsPrompt,
  buildActionItemStatusPrompt,
  buildMarkdownTransformPrompt,
  buildSummaryPrompt,
  buildTitlePrompt,
  buildTopicExtractionPrompt,
  buildTranscriptionPrompt,
  type TopicExtractionOptions,
} from "./prompts.ts";
import type {
  AIService,
  AudioInput,
  ChatTurn,
  OpenRouterAudioFormat,
  OpenRouterAudioPart,
  ParseErrorSink,
} from "./types.ts";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

type Fetcher = typeof fetch;

export class IncompleteTranscriptError extends Error {
  constructor(reason: string) {
    super(`Audio transcript was incomplete (${reason})`);
    this.name = "IncompleteTranscriptError";
  }
}

export interface OpenRouterServiceOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  siteUrl?: string;
  siteName?: string;
  fetcher?: Fetcher;
  /** Optional model override for audio transcription only. Falls back to model. */
  transcriptionModel?: string;
  /** Optional model override for summary generation (prose quality). */
  summaryModel?: string;
  /** Optional model override for topic extraction (relationship mapping). */
  topicModel?: string;
  /** Optional model override for markdown exports (user-facing prose). */
  markdownModel?: string;
  /** Optional model override for action-item status checks (self-checkoff). */
  statusModel?: string;
  /** House-funded quota rescue must never run for a user's own key. */
  allowHouseFallback?: boolean;
}

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | Array<Record<string, unknown>>;
}

/**
 * Parse one SSE line from an OpenRouter streaming response. Returns the text
 * delta it carries, or null for heartbeats/blank lines/[DONE]/malformed
 * chunks. Pure + exported for tests.
 */
/**
 * Cap reasoning on Google's rolling aliases.
 *
 * ~google/* aliases resolve to whatever Google's current flash tier is, which
 * is thinking-capable and thinks by default. Measured 2026-12-23 on structured
 * topic extraction: effort "low" spent 4.46s and 387 reasoning tokens vs
 * effort "minimal" at 2.21s and 0 reasoning tokens — 2x faster and ~3x cheaper.
 *
 * TRAP: `reasoning: { enabled: false }` is SILENTLY IGNORED by OpenRouter -
 * it still billed reasoning tokens. Only `effort` takes effect.
 *
 * Anthropic models are left alone: roles on Haiku (summary, Ask, markdown) are
 * the user-facing prose calls we want thorough.
 */
function reasoningFor(model: string): Record<string, unknown> {
  return /(^|\/)~?google\//.test(model)
    ? { reasoning: { effort: "minimal" } }
    : {};
}

export function parseOpenRouterStreamLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === "[DONE]") return null;
  try {
    const parsed = JSON.parse(payload);
    const delta = parsed?.choices?.[0]?.delta?.content;
    return typeof delta === "string" && delta.length > 0 ? delta : null;
  } catch {
    return null;
  }
}

function isOpenRouterAudioPart(
  input: AudioInput,
): input is OpenRouterAudioPart {
  return (
    typeof input === "object" &&
    input !== null &&
    "inputAudio" in input
  );
}

export function inferAudioFormat(
  mimeType: string,
  fileName = "",
): OpenRouterAudioFormat {
  const normalized = mimeType.toLowerCase().split(";")[0].trim();
  const byMime: Record<string, OpenRouterAudioFormat> = {
    "audio/wav": "wav",
    "audio/wave": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/aiff": "aiff",
    "audio/x-aiff": "aiff",
    "audio/aac": "aac",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/webm": "webm",
  };
  if (byMime[normalized]) return byMime[normalized];

  const extension = fileName.toLowerCase().split(".").pop();
  const byExt: Record<string, OpenRouterAudioFormat> = {
    wav: "wav",
    mp3: "mp3",
    aiff: "aiff",
    aac: "aac",
    ogg: "ogg",
    flac: "flac",
    m4a: "m4a",
    webm: "webm",
  };
  return (extension && byExt[extension]) ? byExt[extension] : "webm";
}

async function toOpenRouterAudioPart(
  input: AudioInput,
): Promise<OpenRouterAudioPart> {
  if (isOpenRouterAudioPart(input)) {
    return input;
  }

  const blob = input as Blob;
  const mimeType = blob.type || "audio/webm";
  const fileName = "name" in blob ? (blob as { name?: string }).name ?? "" : "";
  return {
    inputAudio: {
      data: encodeBase64(new Uint8Array(await blob.arrayBuffer())),
      format: inferAudioFormat(mimeType, fileName),
      mimeType,
    },
  };
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function buildHeaders(options: OpenRouterServiceOptions): HeadersInit {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.apiKey}`,
    "Content-Type": "application/json",
  };

  if (options.siteUrl) {
    headers["HTTP-Referer"] = options.siteUrl;
  }

  if (options.siteName) {
    headers["X-OpenRouter-Title"] = options.siteName;
  }

  return headers;
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;

  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const record = part as Record<string, unknown>;
      if (typeof record.text === "string") return record.text;
      if (typeof record.content === "string") return record.content;
      return "";
    }).join("");
  }

  return "";
}

async function parseOpenRouterResponse(
  response: Response,
  requireComplete = false,
): Promise<string> {
  if (!response.ok) {
    // Truncated: provider error bodies can echo request details; the thrown
    // message lands in server logs via every route's catch.
    const errorText = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(
      `OpenRouter request failed (${response.status}): ${
        errorText || response.statusText
      }`,
    );
  }

  const payload = await response.json();
  const choice = payload.choices?.[0];
  if (requireComplete && choice?.finish_reason !== "stop") {
    throw new IncompleteTranscriptError(
      `finish_reason: ${String(choice?.finish_reason ?? "missing")}`,
    );
  }
  const content = choice?.message?.content ?? choice?.text;
  const text = extractMessageText(content).trim();

  if (!text) {
    throw new Error("OpenRouter returned an empty response");
  }

  return text;
}

function buildAudioContent(
  prompt: string,
  audioPart: OpenRouterAudioPart,
): Array<Record<string, unknown>> {
  return [
    {
      type: "text",
      text: prompt,
    },
    {
      type: "input_audio",
      input_audio: {
        data: audioPart.inputAudio.data,
        format: audioPart.inputAudio.format,
      },
    },
  ];
}

export function createOpenRouterService(
  options: OpenRouterServiceOptions,
): AIService {
  const fetcher = options.fetcher ?? fetch;
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;

  async function chat(
    messages: ChatMessage[],
    modelHint?: string,
    signal?: AbortSignal,
    requireComplete = false,
  ): Promise<string> {
    const model = modelHint ?? options.model;
    try {
      return await chatViaOpenRouter(messages, model, signal, requireComplete);
    } catch (error) {
      // OpenRouter is one billing account. When its balance dies every AI
      // call in the app dies with it, so a quota failure - and ONLY a quota
      // failure - gets replayed against Gemini directly, on a different
      // account. Anything else is rethrown untouched.
      if (options.allowHouseFallback === false || !isQuotaError(error)) {
        throw error;
      }
      const rescued = await chatViaGemini(
        messages,
        model,
        signal,
        requireComplete,
      );
      if (rescued === null) throw error;
      console.warn("[openrouter] out of credits - served via Gemini direct");
      return rescued;
    }
  }

  async function chatViaOpenRouter(
    messages: ChatMessage[],
    model: string,
    signal?: AbortSignal,
    requireComplete = false,
  ): Promise<string> {
    return await withRetry(
      async () => {
        const response = await fetcher(joinUrl(baseUrl, "/chat/completions"), {
          method: "POST",
          headers: buildHeaders(options),
          body: JSON.stringify({
            model,
            messages,
            stream: false,
            temperature: 0.1, // low temp for consistent structured extraction
            max_tokens: 8192,
            ...reasoningFor(model),
          }),
          signal,
        });

        return await parseOpenRouterResponse(response, requireComplete);
      },
      3,
      600,
      signal,
    );
  }

  async function chatText(
    prompt: string,
    modelHint?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    return await chat([{ role: "user", content: prompt }], modelHint, signal);
  }

  async function chatAudio(
    prompt: string,
    audioInput: AudioInput,
    modelHint?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const audioPart = await toOpenRouterAudioPart(audioInput);
    return await chat(
      [
        {
          role: "user",
          content: buildAudioContent(prompt, audioPart),
        },
      ],
      modelHint,
      signal,
      true,
    );
  }

  return {
    async transcribeAudio(
      audioInput: AudioInput,
      signal?: AbortSignal,
      expectedSpeakers?: ExpectedSpeakers,
    ) {
      try {
        const rawTranscript = await chatAudio(
          buildTranscriptionPrompt(expectedSpeakers),
          audioInput,
          options.transcriptionModel,
          signal,
        );
        const transcriptText = cleanTranscriptText(rawTranscript);
        return {
          text: transcriptText,
          speakers: expectedSpeakers === "1"
            ? []
            : extractSpeakers(transcriptText),
        };
      } catch (error) {
        console.error("❌ Error transcribing audio:", error);
        if (error instanceof IncompleteTranscriptError) throw error;
        throw new Error("Failed to transcribe audio with OpenRouter");
      }
    },

    async generateTitle(
      transcript: string,
      signal?: AbortSignal,
    ): Promise<string> {
      try {
        return (await chatText(buildTitlePrompt(transcript), undefined, signal))
          .trim();
      } catch (error) {
        console.error("❌ Error generating title:", error);
        throw new Error("Failed to generate title with OpenRouter");
      }
    },

    async extractActionItems(
      input: string | AudioInput,
      speakers: string[] = [],
      existingActionItems: ActionItem[] = [],
      existingSummary?: string,
      onParseError?: ParseErrorSink,
      signal?: AbortSignal,
    ) {
      try {
        const prompt = buildActionItemsPrompt(
          input,
          speakers,
          existingActionItems,
          existingSummary,
        );
        const text = typeof input === "string"
          ? await chatText(prompt, undefined, signal)
          : await chatAudio(prompt, input, undefined, signal);
        return parseActionItemsResponse(text, onParseError);
      } catch (error) {
        console.error("Error extracting action items:", error);
        // Signal the caller so a failed CALL degrades as loudly as a failed
        // PARSE. Both end in an empty result, but only the parse path was
        // telling anyone — so a 429, a 500 or a dropped connection here
        // handed back a map with a whole section quietly missing, presented
        // as a complete success.
        onParseError?.("action items");
        return [];
      }
    },

    async checkActionItemStatus(
      input: string | AudioInput,
      existingActionItems: ActionItem[],
      onParseError?: ParseErrorSink,
      signal?: AbortSignal,
    ) {
      try {
        if (!existingActionItems || existingActionItems.length === 0) {
          return [];
        }

        const text = typeof input === "string"
          ? await chatText(
            buildActionItemStatusPrompt(existingActionItems, input),
            options.statusModel,
            signal,
          )
          : await chatAudio(
            buildActionItemStatusPrompt(existingActionItems),
            input,
            options.statusModel,
            signal,
          );

        // Validate against real IDs + enum so a hallucinated id/status can't
        // silently flip the wrong task.
        const existingIds = new Set(existingActionItems.map((item) => item.id));
        return parseStatusUpdatesResponse(text, existingIds, onParseError);
      } catch (error) {
        console.error("Error checking action item status:", error);
        onParseError?.("self-checkoff updates");
        return [];
      }
    },

    async extractTopics(
      text: string,
      existingNodes: NodeInput[] = [],
      existingEdges: EdgeInput[] = [],
      existingSummary?: string,
      onParseError?: ParseErrorSink,
      signal?: AbortSignal,
      topicOptions?: TopicExtractionOptions,
    ) {
      if (!text) return { nodes: [], edges: [] };

      try {
        return parseGraphResponse(
          await chatText(
            buildTopicExtractionPrompt(
              text,
              existingNodes,
              existingEdges,
              existingSummary,
              topicOptions,
            ),
            options.topicModel,
            signal,
          ),
          onParseError,
        );
      } catch (error) {
        console.error("Error extracting topics:", error);
        onParseError?.("topic map");
        return { nodes: [], edges: [] };
      }
    },

    async generateSummary(
      text: string,
      topicLabels: string[] = [],
      existingSummary?: string,
      signal?: AbortSignal,
    ): Promise<string> {
      try {
        return (await chatText(
          buildSummaryPrompt(text, topicLabels, existingSummary),
          options.summaryModel,
          signal,
        )).trim();
      } catch (error) {
        console.error("Error generating summary:", error);
        throw new Error("Failed to generate summary with OpenRouter");
      }
    },

    async generateMarkdown(
      formatPrompt: string,
      text: string,
      signal?: AbortSignal,
    ): Promise<string> {
      try {
        return (await chatText(
          buildMarkdownTransformPrompt(formatPrompt, text),
          options.markdownModel,
          signal,
        )).trim();
      } catch (error) {
        console.error("Error generating markdown:", error);
        throw new Error("Failed to generate markdown with OpenRouter");
      }
    },

    async chatText(
      prompt: string,
      modelHint?: string,
      signal?: AbortSignal,
    ): Promise<string> {
      return await chat(
        [{ role: "user", content: prompt }],
        modelHint,
        signal,
      );
    },

    async chatMessages(
      messages: ChatTurn[],
      modelHint?: string,
      signal?: AbortSignal,
    ): Promise<string> {
      return await chat(messages, modelHint, signal);
    },

    // Streaming chat — yields text deltas as OpenRouter sends them. No retry
    // wrapper: a stream that dies mid-answer can't be transparently replayed
    // (the caller already has half the text) — callers fall back to the
    // non-streaming path instead.
    async *chatStream(
      messages: ChatTurn[],
      modelHint?: string,
      signal?: AbortSignal,
    ): AsyncIterable<string> {
      const response = await fetcher(joinUrl(baseUrl, "/chat/completions"), {
        method: "POST",
        headers: buildHeaders(options),
        body: JSON.stringify({
          model: modelHint ?? options.model,
          messages,
          stream: true,
          temperature: 0.1,
          max_tokens: 8192,
          ...reasoningFor(modelHint ?? options.model),
        }),
        signal,
      });

      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => "");
        throw new Error(
          `OpenRouter stream failed (${response.status}): ${
            detail.slice(0, 200)
          }`,
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const delta = parseOpenRouterStreamLine(line);
            if (delta !== null) yield delta;
          }
        }
        const tail = parseOpenRouterStreamLine(buffer);
        if (tail !== null) yield tail;
      } finally {
        // Client bailed (abort, early return) — release the upstream socket.
        await reader.cancel().catch(() => {});
      }
    },
  };
}
