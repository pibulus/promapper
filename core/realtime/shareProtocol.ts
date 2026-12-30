import type { ConversationData } from "../types/conversation-data.ts";
import { isRecord } from "../ai/helpers.ts";
import { withEdgeKind } from "../types/edge.ts";
import { sanitizeWhiteboardScene } from "./whiteboardScene.ts";

export const SHARE_ROOM_PREFIX = "cm_";

export const SHARE_ROOM_LIMITS = {
  MAX_TRANSCRIPT_LENGTH: 160_000,
  MAX_SUMMARY_LENGTH: 24_000,
  MAX_TITLE_LENGTH: 140,
  MAX_MAP_LENS_LENGTH: 80,
  MAX_SOURCE_LENGTH: 40,
  MAX_SPEAKERS: 40,
  MAX_SPEAKER_LENGTH: 80,
  MAX_NODES: 300,
  MAX_NODE_LABEL_LENGTH: 120,
  MAX_EMOJI_LENGTH: 16,
  MAX_COLOR_LENGTH: 40,
  MAX_EDGES: 800,
  MAX_ACTION_ITEMS: 300,
  MAX_ACTION_DESCRIPTION_LENGTH: 500,
  MAX_ASSIGNEE_LENGTH: 120,
  MAX_STATUS_UPDATES: 300,
  MAX_WHITEBOARD_LENGTH: 120_000,
  DEFAULT_TTL_MS: 30 * 24 * 60 * 60 * 1000,
};

/** Optional pointer from a snapshot share to a live PartyKit room. */
export interface ShareLiveInfo {
  roomId: string;
}

/** Optional per-assignee filter a share was created with. */
export interface ShareFilterInfo {
  assignee: string;
}

/** A share payload: the conversation plus optional live/filter metadata. */
export type SharedConversationPayload = ConversationData & {
  live?: ShareLiveInfo;
  filter?: ShareFilterInfo;
};

const LIVE_ROOM_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;

export function sanitizeShareLive(input: unknown): ShareLiveInfo | undefined {
  if (!isRecord(input)) return undefined;
  const roomId = typeof input.roomId === "string" ? input.roomId.trim() : "";
  return LIVE_ROOM_ID_RE.test(roomId) ? { roomId } : undefined;
}

export function sanitizeShareFilter(
  input: unknown,
): ShareFilterInfo | undefined {
  if (!isRecord(input)) return undefined;
  const assignee = normalizeString(
    input.assignee,
    SHARE_ROOM_LIMITS.MAX_ASSIGNEE_LENGTH,
  );
  return assignee ? { assignee } : undefined;
}

export interface ShareRoomMetadata {
  shareId: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  title?: string;
}

export interface ShareRoomRecord {
  data: ConversationData;
  metadata: ShareRoomMetadata;
}

function normalizeString(value: unknown, maxLength: number): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(/\s+/g, " ")
    .split("")
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join("")
    .trim()
    .slice(0, maxLength);
}

function normalizeLongText(value: unknown, maxLength: number): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(/\r\n/g, "\n")
    .split("")
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code === 10 || code === 9 || (code >= 32 && code !== 127);
    })
    .join("")
    .trim()
    .slice(0, maxLength);
}

function normalizeOptionalString(
  value: unknown,
  maxLength: number,
): string | undefined {
  const normalized = normalizeString(value, maxLength);
  return normalized || undefined;
}

function normalizeTimestamp(
  value: unknown,
  fallback = new Date().toISOString(),
): string {
  if (typeof value !== "string" && typeof value !== "number") return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function sanitizeTranscript(input: unknown, fallbackText: string) {
  const record = isRecord(input) ? input : {};
  const text = normalizeLongText(
    record.text ?? fallbackText,
    SHARE_ROOM_LIMITS.MAX_TRANSCRIPT_LENGTH,
  );
  const speakers = Array.isArray(record.speakers)
    ? record.speakers
      .map((speaker) =>
        normalizeString(speaker, SHARE_ROOM_LIMITS.MAX_SPEAKER_LENGTH)
      )
      .filter(Boolean)
      .slice(0, SHARE_ROOM_LIMITS.MAX_SPEAKERS)
    : [];

  return {
    text,
    speakers: Array.from(new Set(speakers)),
  };
}

function sanitizePosition(
  input: unknown,
): { x: number; y: number } | undefined {
  if (!isRecord(input)) return undefined;
  const x = Number(input.x);
  const y = Number(input.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  const clamp = (n: number) => Math.max(-10000, Math.min(10000, n));
  return { x: clamp(x), y: clamp(y) };
}

export function sanitizeNode(input: unknown) {
  if (!isRecord(input)) return null;
  const id = normalizeString(input.id, 128);
  const label = normalizeString(
    input.label,
    SHARE_ROOM_LIMITS.MAX_NODE_LABEL_LENGTH,
  );
  if (!id || !label) return null;

  const node: {
    id: string;
    label: string;
    emoji: string;
    color: string;
    position?: { x: number; y: number };
    aliases?: string[];
  } = {
    id,
    label,
    emoji: normalizeString(input.emoji, SHARE_ROOM_LIMITS.MAX_EMOJI_LENGTH) ||
      "*",
    color: normalizeString(input.color, SHARE_ROOM_LIMITS.MAX_COLOR_LENGTH) ||
      "#e8839c",
  };
  // Preserve dragged layout positions across share/live round-trips.
  // (Keep in sync with party/conversationProtocol.ts sanitizeNode.)
  const position = sanitizePosition(input.position);
  if (position) node.position = position;
  // Merge memory (absorbed labels) — dropping these would undo a user's
  // merges on every live-sync echo.
  if (Array.isArray(input.aliases)) {
    const aliases = input.aliases
      .map((a) => normalizeString(a, SHARE_ROOM_LIMITS.MAX_NODE_LABEL_LENGTH))
      .filter((a): a is string => !!a)
      .slice(0, 12);
    if (aliases.length) node.aliases = aliases;
  }
  return node;
}

export function sanitizeEdge(input: unknown) {
  if (!isRecord(input)) return null;
  const source = normalizeString(input.source_topic_id, 128);
  const target = normalizeString(input.target_topic_id, 128);
  if (!source || !target) return null;

  return {
    id: normalizeOptionalString(input.id, 128),
    source_topic_id: source,
    target_topic_id: target,
    color: normalizeString(input.color, SHARE_ROOM_LIMITS.MAX_COLOR_LENGTH) ||
      "#e8839c",
    ...withEdgeKind(input.kind),
  };
}

/** statusUpdates was the one array riding into shares with a bare slice —
 * every sibling gets field-level sanitization, so this one does too. */
export function sanitizeStatusUpdate(input: unknown) {
  if (!isRecord(input)) return null;
  const id = normalizeString(input.id, 128);
  if (!id) return null;
  return {
    id,
    description: normalizeLongText(
      input.description,
      SHARE_ROOM_LIMITS.MAX_ACTION_DESCRIPTION_LENGTH,
    ),
    status: (input.status === "completed" ? "completed" : "pending") as
      | "completed"
      | "pending",
    reason: normalizeLongText(
      input.reason,
      SHARE_ROOM_LIMITS.MAX_ACTION_DESCRIPTION_LENGTH,
    ),
  };
}

// A dot colour lands inside an inline CSS color-mix(), so only a plain hex
// survives. null is kept on purpose: it is how "cleared" reaches other peers.
function sanitizeDotColor(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? value
    : undefined;
}

export function sanitizeActionItem(input: unknown, conversationId: string) {
  if (!isRecord(input)) return null;
  const id = normalizeString(input.id, 128);
  const description = normalizeLongText(
    input.description,
    SHARE_ROOM_LIMITS.MAX_ACTION_DESCRIPTION_LENGTH,
  );
  if (!id || !description) return null;

  const now = new Date().toISOString();
  const status: "completed" | "pending" = input.status === "completed"
    ? "completed"
    : "pending";

  const item: {
    id: string;
    conversation_id: string;
    description: string;
    assignee: string | null;
    due_date: string | null;
    status: "completed" | "pending";
    created_at: string;
    updated_at: string;
    color?: string | null;
    ai_checked?: boolean;
    checked_reason?: string;
  } = {
    id,
    conversation_id: normalizeString(input.conversation_id, 128) ||
      conversationId,
    description,
    assignee: normalizeOptionalString(
      input.assignee,
      SHARE_ROOM_LIMITS.MAX_ASSIGNEE_LENGTH,
    ) ?? null,
    due_date: normalizeOptionalString(input.due_date, 40) ?? null,
    status,
    created_at: normalizeTimestamp(input.created_at, now),
    updated_at: normalizeTimestamp(input.updated_at, now),
  };

  const color = sanitizeDotColor(input.color);
  if (color !== undefined) item.color = color;

  // Preserve the AI self-checkoff annotations in shared conversations — the same
  // headline-feature reasoning as the PartyKit sanitizer. Without these, a shared
  // map loses which items the AI marked done and why.
  if (input.ai_checked === true) item.ai_checked = true;
  const reason = normalizeOptionalString(
    input.checked_reason,
    SHARE_ROOM_LIMITS.MAX_ACTION_DESCRIPTION_LENGTH,
  );
  if (reason) item.checked_reason = reason;

  return item;
}

export function generateShareRoomId(): string {
  // Short, human-shareable IDs: 14 base36 chars (14 × log2(36) ≈ 72 bits,
  // exact because of the rejection sampling below) instead of a 36-char
  // UUID — links stay unguessable but stop looking like a hash dump. Old
  // UUID-based IDs keep resolving (lookup is by exact string).
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error("Secure random IDs are not available.");
  }
  let id = "";
  while (id.length < 14) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
    for (const b of bytes) {
      // Reject bytes ≥ 252 (252 = 36 × 7) so b % 36 is UNBIASED — a plain
      // modulo skews toward low characters and quietly shrinks the entropy.
      if (b >= 252) continue;
      id += (b % 36).toString(36);
      if (id.length === 14) break;
    }
  }
  return `${SHARE_ROOM_PREFIX}${id}`;
}

export function sanitizeShareConversation(
  input: unknown,
): SharedConversationPayload | null {
  if (!isRecord(input)) return null;

  const conversationInput = isRecord(input.conversation)
    ? input.conversation
    : {};
  const conversationId = normalizeString(
    conversationInput.id,
    128,
  ) || `shared_${Date.now()}`;
  const conversationTranscript = normalizeLongText(
    conversationInput.transcript,
    SHARE_ROOM_LIMITS.MAX_TRANSCRIPT_LENGTH,
  );
  const transcript = sanitizeTranscript(
    input.transcript,
    conversationTranscript,
  );
  const transcriptText = transcript.text || conversationTranscript;

  if (!transcriptText) return null;

  const live = sanitizeShareLive(input.live);
  const filter = sanitizeShareFilter(input.filter);
  const whiteboardScene = sanitizeWhiteboardScene(
    input.whiteboardScene,
    SHARE_ROOM_LIMITS.MAX_WHITEBOARD_LENGTH,
  );
  const mapLens = typeof input.mapLens === "string"
    ? normalizeOptionalString(
      input.mapLens,
      SHARE_ROOM_LIMITS.MAX_MAP_LENS_LENGTH,
    )
    : undefined;

  return {
    ...(live ? { live } : {}),
    ...(filter ? { filter } : {}),
    ...(whiteboardScene ? { whiteboardScene } : {}),
    conversation: {
      id: conversationId,
      title: normalizeOptionalString(
        conversationInput.title ?? input.title,
        SHARE_ROOM_LIMITS.MAX_TITLE_LENGTH,
      ),
      source: normalizeString(
        conversationInput.source,
        SHARE_ROOM_LIMITS.MAX_SOURCE_LENGTH,
      ) || "shared",
      transcript: transcriptText,
      created_at: normalizeTimestamp(
        conversationInput.created_at ?? input.timestamp,
      ),
    },
    transcript: {
      ...transcript,
      text: transcriptText,
    },
    nodes: Array.isArray(input.nodes)
      ? input.nodes
        .slice(0, SHARE_ROOM_LIMITS.MAX_NODES)
        .map(sanitizeNode)
        .filter((node): node is NonNullable<ReturnType<typeof sanitizeNode>> =>
          Boolean(node)
        )
      : [],
    edges: Array.isArray(input.edges)
      ? input.edges
        .slice(0, SHARE_ROOM_LIMITS.MAX_EDGES)
        .map(sanitizeEdge)
        .filter((edge): edge is NonNullable<ReturnType<typeof sanitizeEdge>> =>
          Boolean(edge)
        )
      : [],
    actionItems: Array.isArray(input.actionItems)
      ? input.actionItems
        .slice(0, SHARE_ROOM_LIMITS.MAX_ACTION_ITEMS)
        .map((item) => sanitizeActionItem(item, conversationId))
        .filter((
          item,
        ): item is NonNullable<ReturnType<typeof sanitizeActionItem>> =>
          Boolean(item)
        )
      : [],
    statusUpdates: Array.isArray(input.statusUpdates)
      ? input.statusUpdates
        .slice(0, SHARE_ROOM_LIMITS.MAX_STATUS_UPDATES)
        .map(sanitizeStatusUpdate)
        .filter((
          item,
        ): item is NonNullable<ReturnType<typeof sanitizeStatusUpdate>> =>
          Boolean(item)
        )
      : [],
    summary: normalizeOptionalString(
      input.summary,
      SHARE_ROOM_LIMITS.MAX_SUMMARY_LENGTH,
    ),
    ...(mapLens ? { mapLens } : {}),
    ...(Array.isArray(input.deletedTopicLabels) &&
        input.deletedTopicLabels.length
      ? {
        deletedTopicLabels: input.deletedTopicLabels
          .map((s) =>
            normalizeString(s, SHARE_ROOM_LIMITS.MAX_NODE_LABEL_LENGTH)
          )
          .filter((s): s is string => !!s)
          .slice(0, 100),
      }
      : {}),
    ...(Array.isArray(input.deletedActionDescriptions) &&
        input.deletedActionDescriptions.length
      ? {
        deletedActionDescriptions: input.deletedActionDescriptions
          .map((s) =>
            normalizeString(
              s,
              SHARE_ROOM_LIMITS.MAX_ACTION_DESCRIPTION_LENGTH,
            )
          )
          .filter((s): s is string => !!s)
          .slice(0, 100),
      }
      : {}),
  };
}

export function createShareRoomMetadata(
  shareId: string,
  data: ConversationData,
  ttlMs = SHARE_ROOM_LIMITS.DEFAULT_TTL_MS,
  now = new Date(),
): ShareRoomMetadata {
  const timestamp = now.toISOString();
  return {
    shareId,
    createdAt: timestamp,
    updatedAt: timestamp,
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    title: data.conversation.title,
  };
}

export function isShareRoomExpired(
  metadata: Pick<ShareRoomMetadata, "expiresAt">,
  now = Date.now(),
): boolean {
  const expiresAt = Date.parse(metadata.expiresAt);
  return !Number.isNaN(expiresAt) && expiresAt <= now;
}
