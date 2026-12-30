/**
 * Markdown API Route
 *
 * Server-side endpoint for AI markdown generation.
 * Provider-agnostic: uses whichever AI provider is configured.
 * Keeps API keys secure, never exposed to the client.
 */

import { FreshContext } from "$fresh/server.ts";
import { jsonError, jsonResponse, withTimeout } from "@services/http.ts";
import {
  getByoKey,
  guardRequest,
  rejectOversizedBody,
} from "@services/requestGuard.ts";
import { getAIService } from "@services/ai.ts";
import { buildExportContext } from "@core/export/exportContext.ts";
import { SHARE_ROOM_LIMITS } from "@core/realtime/shareProtocol.ts";

// Cap the format-instruction prompt (enough for detailed presets + schema rules,
// not enough for novel-length injection) and reuse the shared transcript ceiling.
const MAX_PROMPT_LENGTH = 8_000;
const MAX_TEXT_LENGTH = SHARE_ROOM_LIMITS.MAX_TRANSCRIPT_LENGTH;
const MARKDOWN_TIMEOUT_MS = 45_000;

export const handler = async (req: Request, _ctx: FreshContext) => {
  // Only allow POST
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const guardResponse = await guardRequest(req);
  if (guardResponse) {
    return guardResponse;
  }

  const oversized = rejectOversizedBody(
    req,
    2 * 1024 * 1024,
    "Prompt or text is too large.",
  );
  if (oversized) return oversized;

  try {
    const { prompt, text, conversation } = await req.json();

    // Require actual strings — a non-string truthy value would skip the
    // length caps below.
    if (
      typeof prompt !== "string" || !prompt ||
      typeof text !== "string" || !text
    ) {
      return jsonError("Missing prompt or text", 400);
    }

    if (prompt.length > MAX_PROMPT_LENGTH || text.length > MAX_TEXT_LENGTH) {
      return jsonError("Prompt or text is too large.", 413);
    }

    const aiService = getAIService(getByoKey(req));

    const context = conversation && typeof conversation === "object"
      ? buildExportContext(conversation, text)
      : text;

    // The prompt/text caps don't bound the CONVERSATION payload — cap the
    // built context so an oversized object can't become an unbounded AI
    // call (same hole Rex found in /api/ask).
    if (context.length > MAX_TEXT_LENGTH * 2) {
      return jsonError("Conversation is too large to export.", 413);
    }

    // Server-side so presets AND custom prompts both carry it: the export is
    // a document people hand to others — don't launder hate through it.
    const guardedPrompt = `${prompt}\n\n` +
      `If the material is hateful or demeaning toward people or groups, decline in one warm sentence instead of producing the document.`;

    const markdown = await withTimeout(
      MARKDOWN_TIMEOUT_MS,
      (signal) => aiService.generateMarkdown(guardedPrompt, context, signal),
    );

    return jsonResponse({ markdown });
  } catch (error) {
    console.error("❌ Error in markdown API:", error);
    return jsonError("Failed to generate markdown — please try again.", 500);
  }
};
