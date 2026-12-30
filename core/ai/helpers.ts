import type {
  ActionItemInput,
  ActionItemStatusUpdate,
  ConversationGraph,
  NodeInput,
} from "../types/index.ts";
import { withEdgeKind } from "../types/edge.ts";

// ===================================================================
// SPEAKERS
// ===================================================================

export type ExpectedSpeakers = "auto" | "1" | "2" | "3" | "4+";

export function normalizeExpectedSpeakers(raw: unknown): ExpectedSpeakers {
  const value = typeof raw === "string"
    ? raw.trim().toLowerCase()
    : typeof raw === "number"
    ? String(raw)
    : "";
  if (value === "1" || value === "solo") return "1";
  if (value === "2") return "2";
  if (value === "3") return "3";
  if (value === "4+" || value === "4" || value === "5" || value === "many") {
    return "4+";
  }
  return "auto";
}

/** Exact numeric upper bound when the user explicitly picks 1, 2, or 3 speakers. */
export function expectedSpeakerCap(
  expected: ExpectedSpeakers | undefined,
): number | null {
  if (expected === "1") return 1;
  if (expected === "2") return 2;
  if (expected === "3") return 3;
  return null;
}

/**
 * Consolidate noisy diarization output when the user declared an expected
 * speaker cap (e.g. 2 speakers in the room, but Deepgram invented Speaker3-5
 * from laughs/crosstalk). Keeps the top `maxSpeakers` voices by word volume
 * and folds minor phantom turns into the nearest adjacent kept speaker.
 */
export function consolidateSpeakerTurns<
  T extends { speaker?: number | null; text: string },
>(turns: T[], maxSpeakers: number): T[] {
  if (turns.length === 0) return turns;
  if (maxSpeakers <= 1) {
    return turns.map((t) => ({ ...t, speaker: null }));
  }

  const wordWeight = new Map<number, number>();
  const firstSeen = new Map<number, number>();
  turns.forEach((turn, idx) => {
    if (typeof turn.speaker !== "number") return;
    const words = turn.text.trim().split(/\s+/).filter(Boolean).length || 1;
    wordWeight.set(turn.speaker, (wordWeight.get(turn.speaker) ?? 0) + words);
    if (!firstSeen.has(turn.speaker)) firstSeen.set(turn.speaker, idx);
  });

  if (wordWeight.size <= maxSpeakers) return turns;

  const kept = new Set(
    [...wordWeight.entries()]
      .sort((a, b) =>
        b[1] - a[1] || (firstSeen.get(a[0]) ?? 0) - (firstSeen.get(b[0]) ?? 0)
      )
      .slice(0, maxSpeakers)
      .map(([id]) => id),
  );
  const topSpeaker = [...kept][0] ?? null;

  return turns.map((turn, idx) => {
    if (typeof turn.speaker !== "number" || kept.has(turn.speaker)) {
      return turn;
    }
    // Fold stray phantom turn into nearest temporal kept speaker
    let replacement: number | null = null;
    for (let dist = 1; dist < turns.length; dist++) {
      const prev = idx - dist >= 0 ? turns[idx - dist].speaker : undefined;
      if (typeof prev === "number" && kept.has(prev)) {
        replacement = prev;
        break;
      }
      const next = idx + dist < turns.length
        ? turns[idx + dist].speaker
        : undefined;
      if (typeof next === "number" && kept.has(next)) {
        replacement = next;
        break;
      }
    }
    return { ...turn, speaker: replacement ?? topSpeaker };
  });
}

export function extractSpeakers(text: string): string[] {
  const speakerSet = new Set<string>();
  const lines = text.split("\n");
  lines.forEach((line) => {
    // Match speaker names with non-Latin scripts, parenthetical annotations,
    // spaces, hyphens, and apostrophes. Captures names like:
    // "José:", "Speaker 1 (Product Lead):", "Søren:", "김민수:"
    const match = line.match(/^([\p{L}\p{N}\s\-'()]+):/u);
    if (match) {
      speakerSet.add(match[1].trim());
    }
  });
  return Array.from(speakerSet);
}

// ===================================================================
// TRANSCRIPT CLEANUP & HALLUCINATION FILTERING
// ===================================================================

/**
 * Common Whisper / LLM hallucination phrases generated on silence or low-level background noise.
 */
const KNOWN_HALLUCINATION_PATTERNS: RegExp[] = [
  /^(?:thanks? (?:you )?(?:for )?(?:watching|listening)|please (?:like and )?(?:subscribe|follow)(?:\s+(?:to\s+)?(?:my|this|the)\s+channel)?|like and subscribe|don't forget to subscribe)[.!?,…\s]*$/i,
  /^(?:subtitles by|translated by|caption(?:ed|ing) by|captions provided by|transcription by).+$/i,
  /^(?:amara\.org|opensubtitles(?:\.org)?|www\.[a-z0-9-]+\.[a-z]{2,})[.!?,…\s]*$/i,
  /^(?:the end|to be continued|bye-?bye|goodbye|see you next time|thanks for coming)[.!?,…\s]*$/i,
  /^(?:mbc\s*뉴스|kbs\s*뉴스|sbs\s*뉴스).*$/i,
  /^\[(?:music|applause|silence|laughter|cheering|static|noise|blank_audio|groan|sigh)\]$/i,
  /^\((?:music|applause|silence|laughter|cheering|static|noise|sigh)\)$/i,
  /^\*(?:music|applause|silence|laughter|cheering|static|noise)\*$/i,
  /^(?:\.{2,}|[-_]{2,}|[?!]{2,})$/,
];

/**
 * Detects if a text consists of a single phrase looped repeatedly (e.g. "yeah yeah yeah yeah" or "Thank you. Thank you. Thank you.").
 */
function isRepetitionLoop(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length < 4) return false;
  const uniqueWords = new Set(
    words.map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).filter(
      Boolean,
    ),
  );
  if (words.length >= 5 && uniqueWords.size === 1) return true;
  if (words.length >= 8 && uniqueWords.size <= 2) return true;

  const sentences = text.split(/[.!?\n]+/).map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (sentences.length >= 3) {
    const uniqueSentences = new Set(sentences);
    if (uniqueSentences.size === 1) return true;
  }
  return false;
}

/**
 * Cleans a transcript and filters out silence/noise hallucinations.
 * Returns empty string if the text contains no legitimate speech.
 */
export function cleanTranscriptText(text: string): string {
  if (!text || typeof text !== "string") return "";

  let cleaned = text.trim();
  if (!cleaned) return "";

  // Strip non-speech brackets like [Music], [Silence]
  cleaned = cleaned.replace(
    /\[(?:music|applause|silence|laughter|cheering|static|noise|blank_audio)\]/gi,
    " ",
  );
  cleaned = cleaned.replace(
    /\((?:music|applause|silence|laughter|cheering|static|noise)\)/gi,
    " ",
  );
  cleaned = cleaned.replace(
    /\*(?:music|applause|silence|laughter|cheering|static|noise)\*/gi,
    " ",
  );

  // Normalize whitespace while preserving line breaks
  cleaned = cleaned
    .split("\n")
    .map((line) => line.replace(/[^\S\r\n]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");

  if (!cleaned) return "";

  for (const pattern of KNOWN_HALLUCINATION_PATTERNS) {
    if (pattern.test(cleaned)) {
      return "";
    }
  }

  if (isRepetitionLoop(cleaned)) {
    return "";
  }

  // If text is only punctuation or symbols with no letter/number
  if (!/[\p{L}\p{N}]/u.test(cleaned)) {
    return "";
  }

  return cleaned;
}

export function isNoiseOrHallucination(text: string): boolean {
  return cleanTranscriptText(text) === "";
}

// ===================================================================
// TRANSIENT-ERROR RETRY
// ===================================================================

/**
 * Retry transient AI failures (503 overload, 429 rate limit, network blips)
 * with exponential backoff. Non-transient errors throw immediately. Shared by
 * both providers and the server service layer so retry behavior is identical.
 */
/**
 * A 429 means two very different things. Rate-limited is a blip and retrying
 * is exactly right. A DEPLETED BALANCE is permanent until someone pays, and
 * retrying it just burns three round trips and ~3s of backoff before the
 * caller can fall over to a provider that still works. Told apart by wording,
 * because the status code alone cannot. (Learned 2026-08-23, when one empty
 * prepay balance took seven apps down at once.)
 */
export function isBalanceExhausted(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /\(402\)|payment required|credits? (?:are )?(?:depleted|exhausted)|insufficient (?:credits|balance|funds)|billing|prepay/i
    .test(message);
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  tries = 3,
  baseMs = 600,
  signal?: AbortSignal,
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
    try {
      return await fn();
    } catch (err) {
      const msg = String((err as Error)?.message || err);
      // Never spend retries on an empty till - it cannot succeed, and every
      // attempt delays the fallback that can.
      if (isBalanceExhausted(err)) throw err;
      // Deno/Web fetch throws TypeError for network failures ("Failed to fetch"
      // / "NetworkError…"), while Node.js surfaces ECONNRESET/ETIMEDOUT as error
      // codes. Match both so a brief packet loss during an AI call gets retried.
      const transient =
        /\b(408|429|500|502|503|504|overload|UNAVAILABLE|RESOURCE_EXHAUSTED|ECONNRESET|ETIMEDOUT)\b/i
          .test(msg) || err instanceof TypeError;
      lastErr = err;
      if (!transient || i === tries - 1) throw err;
      // Jitter (0.5x–1.5x) so concurrent isolates retrying the same provider
      // blip don't re-hit it in lockstep.
      await new Promise((r) =>
        setTimeout(r, baseMs * 2 ** i * (0.5 + Math.random()))
      );
    }
  }
  throw lastErr;
}

// ===================================================================
// JSON CLEANUP
// ===================================================================

export function cleanJsonResponse(text: string): string {
  const trimmed = text.trim();
  // Models sometimes append explanation prose AFTER the closing fence
  // ("```json\n[]\n```\nNo changes were warranted because…"). The old
  // strip-the-edges approach left that prose attached and JSON.parse threw —
  // silently LOSING real results down every parser that uses this. When a
  // complete fenced block exists, its contents are the answer.
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();
  return trimmed
    .replace(/^```(json)?\s*/, "")
    .replace(/\s*```$/, "");
}

/**
 * A model reply's SHAPE, for parse-failure logs. The reply is the user's
 * conversation — topic names, action items, what someone said they'd do — so
 * none of it may reach a server log, not even the first 200 characters the
 * earlier truncation allowed. Everything but structural punctuation is
 * stripped, leaving nesting and format: `{"": [{"": ""}]}`.
 *
 * That is every diagnosis these logs have ever served — fenced reply, prose
 * preamble, truncated mid-object, an array where an object was expected — and
 * the parse error itself still carries the position.
 */
export function describeReplyShape(text: string): string {
  const trimmed = text.trim();
  const shape = trimmed
    .replace(/[^\s{}[\],:"]/g, "")
    .replace(/\s+/g, "")
    .slice(0, 80);
  return `${text.length} chars, fenced=${
    trimmed.startsWith("```")
  }, shape: ${shape}`;
}

// ===================================================================
// PRIMITIVE NORMALIZERS
// ===================================================================

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeNullableString(value: unknown): string | null {
  if (value === undefined || value === null || value === "null") {
    return null;
  }
  const normalized = String(value).trim();
  return normalized ? normalized : null;
}

// ===================================================================
// ACTION ITEMS
// ===================================================================

export function normalizeActionItemInput(
  item: unknown,
): ActionItemInput | null {
  if (!isRecord(item)) return null;

  const description = normalizeString(item.description);
  // Skip empties and the legacy "No action items" sentinel.
  if (!description || description.toLowerCase() === "no action items") {
    return null;
  }

  return {
    description: description.charAt(0).toUpperCase() + description.slice(1),
    assignee: normalizeNullableString(item.assignee),
    due_date: normalizeNullableString(item.due_date),
  };
}

/**
 * Optional sink for parse failures. When the AI returns unparseable JSON we still
 * degrade to an empty result (never throw), but calling this lets the caller
 * surface a user-visible "the AI response was garbled" signal instead of a silent
 * no-op that looks like success. See orchestration's warnings[] plumbing.
 */
export type ParseErrorSink = (what: string) => void;

export function parseActionItemsResponse(
  text: string,
  onParseError?: ParseErrorSink,
): ActionItemInput[] {
  const cleanedText = cleanJsonResponse(text);
  try {
    const actionItems = JSON.parse(cleanedText);
    if (!Array.isArray(actionItems)) {
      onParseError?.("action items");
      return [];
    }
    // Per-item normalization: a single malformed entry is skipped, not fatal.
    return actionItems
      .map(normalizeActionItemInput)
      .filter((item): item is ActionItemInput => item !== null);
  } catch (error) {
    console.error("Error parsing action items JSON:", error);
    // Shape only — the reply IS the conversation (see describeReplyShape).
    console.error("Reply shape:", describeReplyShape(text));
    onParseError?.("action items");
    return [];
  }
}

// ===================================================================
// ACTION ITEM STATUS UPDATES (AI self-checkoff)
// ===================================================================

export function normalizeStatusUpdate(
  update: unknown,
  existingIds: Set<string>,
): ActionItemStatusUpdate | null {
  if (!isRecord(update)) return null;

  const id = normalizeString(update.id);
  // The AI may hallucinate IDs; only accept updates for items we actually have.
  if (!id || !existingIds.has(id)) return null;

  const status = normalizeString(update.status);
  if (status !== "completed" && status !== "pending") return null;

  return {
    id,
    description: normalizeString(update.description),
    status,
    reason: normalizeString(update.reason),
  };
}

export function parseStatusUpdatesResponse(
  text: string,
  existingIds: Set<string>,
  onParseError?: ParseErrorSink,
): ActionItemStatusUpdate[] {
  const cleanedText = cleanJsonResponse(text);
  if (cleanedText.trim() === "[]") return [];
  try {
    const updates = JSON.parse(cleanedText);
    if (!Array.isArray(updates)) {
      onParseError?.("self-checkoff updates");
      return [];
    }
    return updates
      .map((update) => normalizeStatusUpdate(update, existingIds))
      .filter((update): update is ActionItemStatusUpdate => update !== null);
  } catch (error) {
    console.error("Error parsing action item status JSON:", error);
    // Shape only — the reply IS the conversation (see describeReplyShape).
    console.error("Reply shape:", describeReplyShape(text));
    onParseError?.("self-checkoff updates");
    return [];
  }
}

// ===================================================================
// TOPIC GRAPH NORMALIZATION
// ===================================================================

function isEmojiLikeCodepoint(value: string): boolean {
  const codepoint = value.codePointAt(0) || 0;
  return (
    (codepoint >= 0x1f000 && codepoint <= 0x1faff) ||
    (codepoint >= 0x2600 && codepoint <= 0x27bf) ||
    codepoint === 0xfe0f ||
    codepoint === 0x200d
  );
}

function normalizeTopicLabel(value: unknown): string {
  return Array.from(normalizeString(value))
    .filter((char) => !isEmojiLikeCodepoint(char))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

function normalizeTopicId(rawId: string, label: string): string {
  const normalizedId = rawId.trim();
  // Reject generic placeholder IDs like "node1"/"topic-2" in favor of a slug.
  if (normalizedId && !/^(node|topic)-?\d+$/i.test(normalizedId)) {
    return normalizedId;
  }
  return slugify(label) || crypto.randomUUID();
}

function normalizeHexColor(value: unknown): string {
  const color = normalizeString(value);
  return /^#[0-9a-f]{6}$/i.test(color) ? color : "";
}

function colorForLabel(label: string): string {
  const palette = [
    "#5B8DEF",
    "#52A37F",
    "#C47C48",
    "#B66AD9",
    "#D66B8F",
    "#6E9EAE",
    "#A9925A",
    "#7A83C2",
  ];
  const hash = Array.from(label).reduce(
    (sum, char) => sum + char.charCodeAt(0),
    0,
  );
  return palette[hash % palette.length];
}

function fallbackEmoji(label: string): string {
  const normalized = label.toLowerCase();
  if (/(risk|warning|danger|issue|problem)/.test(normalized)) return "⚠️";
  if (/(idea|insight|concept|thinking)/.test(normalized)) return "💡";
  if (/(task|action|todo|plan)/.test(normalized)) return "✅";
  if (/(people|team|user|customer|public)/.test(normalized)) return "👥";
  if (/(science|lab|research|experiment|data)/.test(normalized)) return "🧪";
  if (/(money|cost|revenue|market)/.test(normalized)) return "💰";
  if (/(launch|deploy|release|ship)/.test(normalized)) return "🚀";
  return "🧠";
}

function normalizeEmoji(value: unknown, label: string): string {
  const emoji = normalizeString(value);
  if (emoji) {
    // Keep the full grapheme, not just the first codepoint.
    // Compound emoji (e.g. 👨‍💻, 🇺🇸) span multiple codepoints.
    const first = [...new Intl.Segmenter("en", { granularity: "grapheme" })
      .segment(emoji)];
    return first ? first[0].segment : fallbackEmoji(label);
  }
  return fallbackEmoji(label);
}

function normalizeTopicNode(node: unknown): NodeInput | null {
  if (!isRecord(node)) return null;

  const rawId = normalizeString(node.id);
  const label = normalizeTopicLabel(node.label);
  if (!label) return null;

  return {
    id: normalizeTopicId(rawId, label),
    label,
    color: normalizeHexColor(node.color) || colorForLabel(label),
    emoji: normalizeEmoji(node.emoji, label),
  };
}

/**
 * Normalize a raw AI topic-graph response: dedupe nodes by label, remap raw IDs
 * to stable slugs, drop dangling/self/duplicate edges, validate colors. This is
 * what makes the topic map robust across providers.
 */
export function normalizeTopicGraph(data: unknown): ConversationGraph {
  if (!isRecord(data)) return { nodes: [], edges: [] };

  const rawNodes = Array.isArray(data.nodes) ? data.nodes.filter(isRecord) : [];
  const rawToNormalizedId = new Map<string, string>();
  const seenLabels = new Set<string>();
  const nodes: NodeInput[] = [];

  for (const rawNode of rawNodes) {
    const rawId = normalizeString(rawNode.id);
    const node = normalizeTopicNode(rawNode);
    if (!node) continue;

    const labelKey = node.label.toLowerCase();
    if (seenLabels.has(labelKey)) {
      // Duplicate label: point its raw id at the node we already kept.
      if (rawId) {
        const existing = nodes.find(
          (item) => item.label.toLowerCase() === labelKey,
        );
        if (existing) rawToNormalizedId.set(rawId, existing.id);
      }
      continue;
    }

    seenLabels.add(labelKey);
    nodes.push(node);
    if (rawId) rawToNormalizedId.set(rawId, node.id);
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  const seenEdges = new Set<string>();

  const edges = Array.isArray(data.edges)
    ? data.edges
      .filter(isRecord)
      .map((edge) => ({
        source_topic_id:
          rawToNormalizedId.get(normalizeString(edge.source_topic_id)) ||
          normalizeString(edge.source_topic_id),
        target_topic_id:
          rawToNormalizedId.get(normalizeString(edge.target_topic_id)) ||
          normalizeString(edge.target_topic_id),
        color: normalizeHexColor(edge.color) || "#8A8F98",
        ...withEdgeKind(edge.kind),
      }))
      .filter((edge) => {
        const key = `${edge.source_topic_id}->${edge.target_topic_id}`;
        if (
          !edge.source_topic_id ||
          !edge.target_topic_id ||
          edge.source_topic_id === edge.target_topic_id ||
          !nodeIds.has(edge.source_topic_id) ||
          !nodeIds.has(edge.target_topic_id) ||
          seenEdges.has(key)
        ) {
          return false;
        }
        seenEdges.add(key);
        return true;
      })
    : [];

  return { nodes, edges };
}

/**
 * Parse + normalize a topic-graph response string.
 */
export function parseGraphResponse(
  text: string,
  onParseError?: ParseErrorSink,
): ConversationGraph {
  let jsonString = cleanJsonResponse(text);
  jsonString = jsonString.replace(/^.*?({.*}).*?$/s, "$1");

  try {
    const data = JSON.parse(jsonString);
    return normalizeTopicGraph(data);
  } catch (error) {
    // Shape only, like the other two parse-failure logs in this file — the
    // model response is the conversation (see describeReplyShape).
    console.error("Error parsing JSON response", error);
    console.error("Reply shape:", describeReplyShape(jsonString));
    onParseError?.("topic map");
    return { nodes: [], edges: [] };
  }
}
