/**
 * Topic Map Remap / Lens API Route
 *
 * Lets a user reroll a conversation's Topic Map fresh OR reframe it through a
 * different analytical lens (Decisions & Tensions, Causes & Outcomes, People &
 * Roles, Sequence & Turning Points, or a custom user prompt) without touching
 * the transcript, summary, or action items.
 */

import { Handlers } from "$fresh/server.ts";
import { getByoKey, guardRequest } from "@services/requestGuard.ts";
import { getAIService } from "@services/ai.ts";
import { SHARE_ROOM_LIMITS } from "@core/realtime/shareProtocol.ts";
import { normalizeTopicMapLens, TOPIC_MAP_LENSES } from "@core/ai/prompts.ts";
import { MAX_LABEL_LENGTH } from "@core/orchestration/conversation-ops.ts";

const MAX_TEXT_LENGTH = SHARE_ROOM_LIMITS.MAX_TRANSCRIPT_LENGTH;
const REMAP_TIMEOUT_MS = 45_000;

const clampLabel = (v: unknown) => String(v ?? "").slice(0, MAX_LABEL_LENGTH);
const clampShort = (v: unknown, n: number) => String(v ?? "").slice(0, n);

export const handler: Handlers = {
  async POST(req) {
    try {
      const guardResponse = await guardRequest(req);
      if (guardResponse) return guardResponse;

      const cl = Number(req.headers.get("content-length") || 0);
      if (Number.isFinite(cl) && cl > 2 * 1024 * 1024) {
        return new Response(
          JSON.stringify({ error: "Payload too large" }),
          { status: 413, headers: { "Content-Type": "application/json" } },
        );
      }

      const body = await req.json();
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      const conversationId = typeof body?.conversationId === "string"
        ? body.conversationId.slice(0, 120)
        : crypto.randomUUID();
      const summary = typeof body?.summary === "string"
        ? body.summary.slice(0, 8000)
        : undefined;
      const lens = normalizeTopicMapLens(body?.lens);
      const customFocus = typeof body?.customFocus === "string"
        ? body.customFocus.trim().slice(0, 240)
        : "";

      if (!text) {
        return new Response(
          JSON.stringify({ error: "No conversation text to map" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      if (text.length > MAX_TEXT_LENGTH) {
        return new Response(
          JSON.stringify({ error: "Conversation text is too long to remap" }),
          { status: 413, headers: { "Content-Type": "application/json" } },
        );
      }

      const byoKey = getByoKey(req);
      const aiService = getAIService(byoKey);

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), REMAP_TIMEOUT_MS);
      const garbled = new Set<string>();
      let graph;
      try {
        graph = await aiService.extractTopics(
          text,
          [],
          [],
          summary,
          (what) => garbled.add(what),
          ctrl.signal,
          { lens, customFocus: customFocus || undefined, fresh: true },
        );
      } finally {
        clearTimeout(timer);
      }

      const now = new Date().toISOString();
      const nodes = graph.nodes.map((node) => ({
        id: node.id,
        conversation_id: conversationId,
        label: clampLabel(node.label),
        emoji: clampShort(node.emoji, 16),
        color: clampShort(node.color, 32),
        created_at: now,
      }));
      const edges = graph.edges.map((edge) => ({
        id: crypto.randomUUID(),
        conversation_id: conversationId,
        source_topic_id: edge.source_topic_id,
        target_topic_id: edge.target_topic_id,
        color: edge.color,
        ...(edge.kind ? { kind: edge.kind } : {}),
        created_at: now,
      }));

      if (nodes.length === 0) {
        return new Response(
          JSON.stringify({
            error:
              "Couldn't shape a new map from this — try another lens or focus.",
          }),
          { status: 422, headers: { "Content-Type": "application/json" } },
        );
      }

      const lensMeta = TOPIC_MAP_LENSES.find((l) => l.id === lens) ??
        TOPIC_MAP_LENSES[0];
      const lensLabel = customFocus ? customFocus.slice(0, 40) : lensMeta.label;

      return new Response(
        JSON.stringify({
          nodes,
          edges,
          lens,
          lensLabel,
          warnings: garbled.size > 0
            ? ["Map response was slightly messy — some links may be missing."]
            : [],
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    } catch (error) {
      console.error("❌ Topic remap error:", error);
      return new Response(
        JSON.stringify({
          error: "Couldn't remap topics right now — please try again.",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  },
};
