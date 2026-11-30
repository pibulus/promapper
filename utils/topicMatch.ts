/**
 * Topic ↔ Board Matcher (Zero-AI Local Evidence)
 *
 * Pure, deterministic helpers that link a topic node (its label + merged
 * aliases) to speaker utterances in the transcript and matching action items.
 * Runs in <1ms locally so clicking a node on the map immediately reveals who
 * talked about it, exact transcript snippets, and related tasks.
 */

import type { ConversationData } from "../core/types/conversation-data.ts";

export interface TranscriptTurn {
  index: number;
  speaker: string | null;
  text: string;
}

export interface TopicMention {
  turnIndex: number;
  speaker: string | null;
  excerpt: string;
  score: number;
}

export interface TopicEvidence {
  terms: string[];
  mentions: TranscriptTurnMention[];
  matchingTurnIndices: Set<number>;
  voices: string[];
  matchingActionIds: Set<string>;
  relatedActions: ConversationData["actionItems"];
}

export type TranscriptTurnMention = TopicMention;

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "onto",
  "about",
  "over",
  "under",
  "your",
  "our",
  "their",
  "his",
  "her",
  "its",
  "was",
  "were",
  "are",
  "been",
  "have",
  "has",
  "had",
  "not",
  "but",
  "all",
  "can",
  "will",
  "just",
  "more",
  "also",
  "then",
  "than",
  "when",
  "what",
  "where",
  "which",
  "who",
  "how",
  "why",
  "out",
  "off",
  "per",
  "via",
  "los",
  "las",
  "una",
  "uno",
  "por",
  "para",
  "con",
  "del",
  "que",
  "como",
]);

/** Escape regex metacharacters. */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Extract meaningful lowercase search terms from a topic's label + aliases.
 * Keeps words ≥3 chars (excluding stopwords) plus full normalized phrases.
 */
export function extractTopicTerms(
  topic: { label: string; aliases?: string[] },
): { phrases: string[]; words: string[] } {
  const rawNames = [topic.label, ...(topic.aliases ?? [])]
    .map((s) => s.trim())
    .filter(Boolean);

  const phrases: string[] = [];
  const wordSet = new Set<string>();

  for (const name of rawNames) {
    const clean = name
      .toLowerCase()
      .replace(/['’]s\b/g, "")
      .replace(/[^a-z0-9\u00C0-\u024F\s-]/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (clean.length >= 3) phrases.push(clean);

    for (const part of clean.split(/[\s-]+/)) {
      if (part.length < 3) continue;
      if (STOPWORDS.has(part)) continue;
      wordSet.add(part);
      // Light stem for simple plurals / -ing so "biting" matches "bit"/"bite",
      // "gardens" matches "garden", "fences" matches "fence".
      if (part.length >= 5 && part.endsWith("ing")) {
        const stem = part.slice(0, -3);
        if (stem.length >= 3 && !STOPWORDS.has(stem)) wordSet.add(stem);
      } else if (
        part.length >= 4 && part.endsWith("s") && !part.endsWith("ss")
      ) {
        const singular = part.slice(0, -1);
        if (singular.length >= 3 && !STOPWORDS.has(singular)) {
          wordSet.add(singular);
        }
      }
    }
  }

  // Fallback: if every word was short/stopword, keep the raw label tokens ≥2 chars
  if (wordSet.size === 0) {
    for (const name of rawNames) {
      for (const part of name.toLowerCase().split(/\s+/)) {
        const t = part.replace(/[^a-z0-9]/g, "");
        if (t.length >= 2) wordSet.add(t);
      }
    }
  }

  return { phrases, words: [...wordSet] };
}

/**
 * Parse raw transcript text into speaker utterances matching the exact
 * splitting rules used by formatTranscriptSafe() in utils/sanitize.ts so turn
 * indices line up 1-to-1 with `.transcript-utterance` DOM nodes.
 */
export function parseTranscriptTurns(
  text: string,
  speakers: string[] = [],
): TranscriptTurn[] {
  if (!text || !text.trim()) return [];
  const lines = text.split("\n");
  const knownRegex = speakers.length > 0
    ? new RegExp(
      `^(${speakers.map(escapeRegex).join("|")}):\\s*(.*)$`,
    )
    : null;
  const fallbackRegex = /^([A-Z][a-zA-Z0-9\s]{0,20}):\s*(.*)$/;

  const turns: TranscriptTurn[] = [];
  let current: TranscriptTurn | null = null;

  for (const line of lines) {
    let newSpeaker: string | null = null;
    let restOfLine = line;

    if (knownRegex && knownRegex.test(line)) {
      const m = line.match(knownRegex);
      if (m) {
        newSpeaker = m[1];
        restOfLine = m[2];
      }
    } else if (fallbackRegex.test(line)) {
      const m = line.match(fallbackRegex);
      if (m) {
        newSpeaker = m[1];
        restOfLine = m[2];
      }
    }

    if (newSpeaker) {
      if (current) turns.push(current);
      current = {
        index: turns.length,
        speaker: newSpeaker,
        text: restOfLine.trim(),
      };
    } else {
      if (!current) {
        current = { index: 0, speaker: null, text: line };
      } else {
        current.text = current.text ? `${current.text}\n${line}` : line;
      }
    }
  }

  if (current) turns.push(current);
  return turns;
}

/** Build a clean ~130-char excerpt centered around the first matched term. */
function makeExcerpt(text: string, terms: string[], maxLen = 132): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= maxLen) return flat;

  const lower = flat.toLowerCase();
  let hitPos = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (hitPos === -1 || idx < hitPos)) {
      hitPos = idx;
    }
  }

  if (hitPos === -1 || hitPos < 48) {
    return `${flat.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const start = Math.max(0, hitPos - 40);
  const end = Math.min(flat.length, start + maxLen - 2);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < flat.length ? "…" : "";
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

function scoreText(
  text: string,
  phrases: string[],
  words: string[],
): number {
  if (!text) return 0;
  const lower = text.toLowerCase();
  let score = 0;

  for (const phrase of phrases) {
    if (lower.includes(phrase)) score += 6;
  }

  for (const word of words) {
    // Match as word start so "pig" matches "pigs"/"pig-riding" but not "epigram"
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(word)}`, "i");
    if (re.test(lower)) score += 2;
  }

  return score;
}

/**
 * Compute all local cross-board evidence for a single topic node.
 */
export function matchTopicEvidence(
  topic: { id: string; label: string; aliases?: string[] } | null | undefined,
  data: ConversationData | null | undefined,
): TopicEvidence {
  const empty: TopicEvidence = {
    terms: [],
    mentions: [],
    matchingTurnIndices: new Set(),
    voices: [],
    matchingActionIds: new Set(),
    relatedActions: [],
  };
  if (!topic || !data) return empty;

  const { phrases, words } = extractTopicTerms(topic);
  const terms = [...new Set([...phrases, ...words])];
  if (terms.length === 0) return empty;

  const turns = parseTranscriptTurns(
    data.transcript?.text ?? "",
    data.transcript?.speakers ?? [],
  );

  const scoredMentions: TopicMention[] = [];
  const voiceCounts = new Map<string, number>();

  for (const turn of turns) {
    const score = scoreText(
      `${turn.speaker ?? ""} ${turn.text}`,
      phrases,
      words,
    );
    if (score >= 2) {
      scoredMentions.push({
        turnIndex: turn.index,
        speaker: turn.speaker,
        excerpt: makeExcerpt(turn.text, terms),
        score,
      });
      if (turn.speaker) {
        voiceCounts.set(turn.speaker, (voiceCounts.get(turn.speaker) ?? 0) + 1);
      }
    }
  }

  scoredMentions.sort((a, b) => b.score - a.score || a.turnIndex - b.turnIndex);

  const matchingTurnIndices = new Set(scoredMentions.map((m) => m.turnIndex));
  const voices = [...voiceCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  const relatedActions = (data.actionItems ?? []).filter((item) => {
    const hay = `${item.description} ${item.assignee ?? ""}`;
    return scoreText(hay, phrases, words) >= 2;
  });
  const matchingActionIds = new Set(relatedActions.map((a) => a.id));

  return {
    terms,
    mentions: scoredMentions,
    matchingTurnIndices,
    voices,
    matchingActionIds,
    relatedActions,
  };
}
