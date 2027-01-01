/**
 * Share Service - Generate Shareable Links
 *
 * Browser share helpers.
 *
 * Small conversations become portable URL payloads. Larger conversations use
 * the server share API when available, with localStorage as an explicit
 * same-browser fallback.
 */

import type { ConversationData } from "../types/conversation-data.ts";
import { ensureApiSession } from "../../utils/apiAuth.ts";
import {
  sanitizeActionItem,
  sanitizeEdge,
  sanitizeNode,
  sanitizeStatusUpdate,
  SHARE_ROOM_LIMITS,
} from "../realtime/shareProtocol.ts";
import { sanitizeWhiteboardScene } from "../realtime/whiteboardScene.ts";

// Storage key for shared conversations
const SHARES_KEY = "project_mapper_shares";
const LEGACY_SHARES_KEY = "conversation_mapper_shares";

// ===================================================================
// TYPES
// ===================================================================

export interface SharedConversation extends ConversationData {
  shareId: string;
  sharedAt: string;
  expiresAt?: string; // Optional expiration
  /** Pointer to a live PartyKit room (set when shared from a live session). */
  live?: { roomId: string };
  /** Per-assignee filter this share was created with. */
  filter?: { assignee: string };
}

/** Optional metadata attached at share-create time. */
export interface ShareExtras {
  live?: { roomId: string };
  filter?: { assignee: string };
}

export interface ShareCreationResult {
  shareId: string;
  url: string;
  mode: "public-url" | "server-share" | "local-only";
  expiresAt?: string;
  warning?: string;
  /**
   * True when we fell back to a local-only link because the SERVER share failed
   * (not because the data was simply too big for a portable URL). Lets the UI
   * tell the user "the server's down" vs the benign "too large to share by URL".
   */
  serverFailed?: boolean;
}

export type ShareUiLang = "en" | "es";

export interface ShareResultLabel {
  /** Short audience/lifetime label shown before the link is shared. */
  label: string;
  /** One-sentence consequence of this link mode. */
  detail: string;
  /** Whole days left for hosted snapshots (0 when expired). */
  daysRemaining?: number;
  /** ISO date (`YYYY-MM-DD`) a hosted snapshot expires, if known. */
  expiresOn?: string;
}

/**
 * Cache identity for a share result. Includes the conversation content AND the
 * live-room/filter extras so switching rooms (or leaving one) mints a new link
 * instead of reusing an association from the old context.
 */
export function shareCacheKey(
  data: ConversationData,
  extras?: ShareExtras,
): string {
  return JSON.stringify({
    data,
    liveRoomId: extras?.live?.roomId ?? null,
    filterAssignee: extras?.filter?.assignee ?? null,
  });
}

/**
 * Whether a previously minted share result may be reopened on a repeat click.
 * Failed local-only fallbacks and expired hosted snapshots are never reused —
 * retry must mint a fresh result without editing the map.
 */
export function isReusableShareResult(
  result: ShareCreationResult | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!result) return false;
  if (result.mode === "local-only" && result.serverFailed) return false;
  if (result.expiresAt) {
    const expires = Date.parse(result.expiresAt);
    if (Number.isFinite(expires) && expires <= now) return false;
  }
  return true;
}

/**
 * Label a share result by audience and lifetime before distribution:
 * - public-url: self-contained copy inside the link (no server copy, no expiry)
 * - server-share: hosted link (expires date / days remaining)
 * - local-only: this browser only
 */
export function describeShareResult(
  result: ShareCreationResult,
  lang: ShareUiLang = "en",
  now: number = Date.now(),
): ShareResultLabel {
  const es = lang === "es";
  if (result.mode === "public-url") {
    return {
      label: es
        ? "Copia autocontenida dentro del enlace"
        : "Self-contained copy inside the link",
      detail: es
        ? "Sin copia en servidor y sin caducidad: cualquiera con el enlace puede abrir el mapa."
        : "No server copy and no expiry — anyone with the link can open the map.",
    };
  }
  if (result.mode === "server-share") {
    const parsed = result.expiresAt ? Date.parse(result.expiresAt) : NaN;
    if (Number.isFinite(parsed)) {
      const expiresOn = new Date(parsed).toISOString().slice(0, 10);
      const days = Math.max(
        0,
        Math.ceil((parsed - now) / 86_400_000),
      );
      if (parsed <= now) {
        return {
          label: es ? "Enlace alojado (vencido)" : "Hosted link (expired)",
          detail: es
            ? `Esta copia alojada venció el ${expiresOn}. Vuelve a compartir para crear una nueva.`
            : `This hosted snapshot expired on ${expiresOn}. Share again to mint a new one.`,
          daysRemaining: 0,
          expiresOn,
        };
      }
      return {
        label: es ? "Enlace alojado" : "Hosted link",
        detail: es
          ? `Copia alojada en el servidor: vence en ${days} día${
            days === 1 ? "" : "s"
          } (${expiresOn}).`
          : `Hosted snapshot on our server: expires in ${days} day${
            days === 1 ? "" : "s"
          } (${expiresOn}).`,
        daysRemaining: days,
        expiresOn,
      };
    }
    return {
      label: es ? "Enlace alojado" : "Hosted link",
      detail: es
        ? "Copia alojada en el servidor con vencimiento de hasta 30 días."
        : "Hosted snapshot on our server, expiring within up to 30 days.",
    };
  }
  return {
    label: es ? "Solo en este navegador" : "This browser only",
    detail: es
      ? "No es un enlace portable: solo funciona en este navegador. Reintenta más tarde para un enlace portable."
      : "Not a portable link — works only in this browser. Try again later for a portable one.",
  };
}

// ===================================================================
// SHARE ID GENERATION
// ===================================================================

/**
 * Generate a short, URL-friendly share ID
 * Format: 8 character alphanumeric (e.g., "a7k9m2x5")
 */
function generateShareId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "";

  for (let i = 0; i < 8; i++) {
    id += chars.charAt(Math.floor(Math.random() * chars.length));
  }

  return id;
}

function createShareableData(
  data: ConversationData,
  extras?: ShareExtras,
): ConversationData & ShareExtras {
  const whiteboardScene = sanitizeWhiteboardScene(
    data.whiteboardScene,
    SHARE_ROOM_LIMITS.MAX_WHITEBOARD_LENGTH,
  );
  return {
    conversation: {
      id: data.conversation.id,
      title: data.conversation.title,
      source: data.conversation.source,
      transcript: data.conversation.transcript,
      created_at: data.conversation.created_at,
    },
    transcript: data.transcript,
    nodes: data.nodes ?? [],
    edges: data.edges ?? [],
    actionItems: data.actionItems ?? [],
    statusUpdates: data.statusUpdates ?? [],
    summary: data.summary,
    ...(whiteboardScene ? { whiteboardScene } : {}),
    ...(extras?.live ? { live: extras.live } : {}),
    ...(extras?.filter ? { filter: extras.filter } : {}),
  };
}

/** Client-side sanitize of share extras on the decode path. */
// deno-lint-ignore no-explicit-any
function normalizeShareExtras(data: any): ShareExtras {
  const extras: ShareExtras = {};
  const roomId = data?.live?.roomId;
  if (typeof roomId === "string" && /^[A-Za-z0-9_-]{3,64}$/.test(roomId)) {
    extras.live = { roomId };
  }
  const assignee = data?.filter?.assignee;
  if (typeof assignee === "string" && assignee.trim()) {
    extras.filter = { assignee: assignee.trim().slice(0, 120) };
  }
  return extras;
}

function normalizeSharedData(data: any): ConversationData | null {
  if (!data || typeof data !== "object") return null;

  const transcript = data.transcript && typeof data.transcript === "object"
    ? {
      text: String(data.transcript.text ?? data.conversation?.transcript ?? ""),
      speakers: Array.isArray(data.transcript.speakers)
        ? data.transcript.speakers
        : [],
    }
    : {
      text: String(data.transcript ?? data.conversation?.transcript ?? ""),
      speakers: [],
    };

  // Cap array sizes on the URL/localStorage decode path. The server share API
  // (/api/share) sanitizes via sanitizeShareConversation, but this client-side
  // URL-decompression path bypassed it — a crafted (even small) shared URL could
  // otherwise stuff in unbounded nodes/edges/items. Limits mirror the server's
  // SHARE_ROOM_LIMITS (nodes 300, edges 800, items 300).
  const arr = (v: unknown, n: number): unknown[] =>
    Array.isArray(v) ? v.slice(0, n) : [];
  const str = (v: unknown, n: number) => String(v ?? "").slice(0, n);
  // Per-ITEM sanitization now runs through the server's own builders rather
  // than a second set of clamps written here. The old version spread `{...node}`
  // and `{...item}` and passed edges/statusUpdates through as bare slices, so
  // every extra key a crafted URL put on an entity rode into the viewer's
  // conversationData — a NaN `position` alone is enough to poison the force
  // simulation. A comment claimed SharedConversationLoader dropped unknown
  // fields downstream; it rebuilds the TOP-LEVEL keys only and hands the arrays
  // through whole, so nothing was dropping them. One definition per entity is
  // also the only way these two paths stop drifting apart.

  const conversationId = String(
    data.conversation?.id ?? `shared_${Date.now()}`,
  );
  const whiteboardScene = sanitizeWhiteboardScene(
    data.whiteboardScene,
    SHARE_ROOM_LIMITS.MAX_WHITEBOARD_LENGTH,
  );

  return {
    conversation: {
      id: conversationId,
      title: data.conversation?.title == null
        ? data.title
        : str(data.conversation.title, 200),
      source: String(data.conversation?.source ?? "shared"),
      transcript: String(data.conversation?.transcript ?? transcript.text),
      created_at: data.conversation?.created_at ?? data.timestamp,
    },
    transcript,
    nodes: arr(data.nodes, 300).map(sanitizeNode).filter(Boolean),
    edges: arr(data.edges, 800).map(sanitizeEdge).filter(Boolean),
    actionItems: arr(data.actionItems, 300)
      .map((i) => sanitizeActionItem(i, conversationId)).filter(Boolean),
    statusUpdates: arr(data.statusUpdates, 300)
      .map(sanitizeStatusUpdate).filter(Boolean),
    summary: data.summary == null ? data.summary : str(data.summary, 10000),
    ...(whiteboardScene ? { whiteboardScene } : {}),
  } as ConversationData;
}

/**
 * Ensure share ID is unique
 */
function getUniqueShareId(): string {
  const shares = getAllShares();
  let id = generateShareId();

  // Regenerate if collision (extremely rare)
  while (shares[id]) {
    id = generateShareId();
  }

  return id;
}

// ===================================================================
// CORE OPERATIONS
// ===================================================================

/**
 * Compress data for URL encoding
 */
function compressData(data: any): string {
  try {
    const jsonStr = JSON.stringify(data);
    // Simple compression: convert to base64
    return btoa(encodeURIComponent(jsonStr));
  } catch (error) {
    console.error("Failed to compress data:", error);
    return "";
  }
}

/**
 * Decompress data from URL encoding
 */
export function decompressData(compressed: string): any {
  try {
    const jsonStr = decodeURIComponent(atob(compressed));
    return JSON.parse(jsonStr);
  } catch (error) {
    console.error("Failed to decompress data:", error);
    return null;
  }
}

export function encodeShareDataForUrl(
  data: ConversationData,
  extras?: ShareExtras,
): string {
  return compressData(createShareableData(data, extras));
}

export function loadUrlSharedConversation(
  compressed: string,
): SharedConversation | null {
  const data = decompressData(compressed);
  const normalized = normalizeSharedData(data);

  if (!normalized) return null;

  return {
    ...normalized,
    ...normalizeShareExtras(data),
    shareId: "url-share",
    sharedAt: new Date().toISOString(),
  };
}

/**
 * Create a local share link synchronously.
 * Attempts URL-based sharing first, then falls back to localStorage.
 */
function createLocalShareLink(
  data: ConversationData,
  expiresInDays?: number,
  extras?: ShareExtras,
): ShareCreationResult {
  if (typeof window === "undefined") {
    return {
      shareId: "",
      url: "",
      mode: "local-only",
      warning: "Sharing is only available in the browser.",
    };
  }

  const shareableData = createShareableData(data, extras);
  const expiresAt = expiresInDays
    ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
    : undefined;

  // Try to compress for URL sharing
  const compressed = encodeShareDataForUrl(shareableData);

  // Check if data fits in URL (keep under 2000 chars for compatibility)
  if (compressed && compressed.length < 2000) {
    const shareId = `url:${compressed}`;
    return {
      shareId,
      url: getShareUrl(shareId),
      mode: "public-url",
    };
  }

  // Fallback to localStorage for large data. This is intentionally marked
  // local-only because the data does not leave this browser.
  const shareId = getUniqueShareId();
  const shares = getAllShares();

  const shared: SharedConversation = {
    ...data,
    ...extras,
    shareId,
    sharedAt: new Date().toISOString(),
    expiresAt,
  };

  shares[shareId] = shared;
  try {
    localStorage.setItem(SHARES_KEY, JSON.stringify(shares));
  } catch {
    // Quota. A share that didn't write must not hand back a working-looking
    // link — fail with words the ShareButton's catch can show as-is.
    throw new Error(
      "No room to keep this share on this browser — storage is full.",
    );
  }

  return {
    shareId,
    url: getShareUrl(shareId),
    mode: "local-only",
    expiresAt,
    warning:
      "This conversation is too large for a portable URL, so it was saved on this browser only.",
  };
}

/**
 * Mint a server share (`/shared/<id>` short link) regardless of payload size —
 * the form that scans well as a QR. Throws on failure; callers that can
 * degrade to a local link should use createBestShareLink instead.
 */
export async function createServerShareLink(
  data: ConversationData,
  expiresInDays?: number,
  extras?: ShareExtras,
): Promise<ShareCreationResult> {
  await ensureApiSession();
  const response = await fetch("/api/share/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      data: createShareableData(data, extras),
      ttlDays: expiresInDays,
    }),
  });
  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      typeof payload.error === "string"
        ? payload.error
        : "Server share failed.",
    );
  }

  const shareId = typeof payload.shareId === "string" ? payload.shareId : "";
  if (!shareId) {
    throw new Error("Server share response did not include a share ID.");
  }

  return {
    shareId,
    url: getShareUrl(shareId),
    mode: "server-share",
    expiresAt: typeof payload.expiresAt === "string"
      ? payload.expiresAt
      : undefined,
  };
}

export async function createBestShareLink(
  data: ConversationData,
  expiresInDays?: number,
  extras?: ShareExtras,
): Promise<ShareCreationResult> {
  if (typeof window === "undefined") {
    return createLocalShareLink(data, expiresInDays, extras);
  }

  const compressed = encodeShareDataForUrl(data, extras);
  if (compressed && compressed.length < 2000) {
    const shareId = `url:${compressed}`;
    return {
      shareId,
      url: getShareUrl(shareId),
      mode: "public-url",
    };
  }

  try {
    // /api/share/create is guarded, and this was the one client call that
    // never established a session — so an unauthenticated browser got a 401,
    // fell through to the catch, and quietly handed back a LOCAL-only link
    // that looked identical and didn't work for anyone else. Inside the try
    // on purpose: cancelling the auth modal still degrades to the local link
    // with its warning, same as today, minus the lie. After the <2000-char
    // early return too, so small conversations never see a modal at all.
    return await createServerShareLink(data, expiresInDays, extras);
  } catch (error) {
    console.warn("Falling back to local-only share:", error);
    // Keep the extras — dropping them here silently lost the live-room
    // pointer and filter badge whenever the server was down.
    const localResult = createLocalShareLink(data, expiresInDays, extras);
    return {
      ...localResult,
      serverFailed: true,
      warning: error instanceof Error
        ? `${localResult.warning} Server share failed: ${error.message}`
        : localResult.warning,
    };
  }
}

/**
 * Get shareable URL for a conversation
 */
export function getShareUrl(shareId: string): string {
  if (typeof window === "undefined") return "";

  const baseUrl = window.location.origin;

  // Check if it's a URL-based share (compressed data)
  if (shareId.startsWith("url:")) {
    const data = shareId.slice(4); // Remove "url:" prefix
    return `${baseUrl}/shared?data=${encodeURIComponent(data)}`;
  }

  // Regular localStorage-based share
  return `${baseUrl}/shared/${shareId}`;
}

/**
 * Load a shared conversation by ID or from URL data
 */
export function loadSharedConversation(
  shareId: string,
): SharedConversation | null {
  if (typeof window === "undefined") return null;

  // Check if it's URL-based data
  if (shareId.startsWith("data:")) {
    const compressed = shareId.slice(5); // Remove "data:" prefix
    return loadUrlSharedConversation(compressed);
  }

  // Regular localStorage-based share
  const shares = getAllShares();
  const shared = shares[shareId];

  if (!shared) return null;

  // Check if expired
  if (shared.expiresAt && new Date(shared.expiresAt) < new Date()) {
    deleteShare(shareId);
    return null;
  }

  return shared;
}

/**
 * Get all shared conversations
 */
function getAllShares(): Record<string, SharedConversation> {
  if (typeof window === "undefined") return {};

  try {
    const current = localStorage.getItem(SHARES_KEY);
    const data = current ?? localStorage.getItem(LEGACY_SHARES_KEY);
    if (data && !current) {
      localStorage.setItem(SHARES_KEY, data);
    }
    if (!data) return {};
    const parsed = JSON.parse(data);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, SharedConversation>
      : {};
  } catch (error) {
    console.error("Failed to load shares:", error);
    return {};
  }
}

/**
 * Delete a shared conversation
 */
function deleteShare(shareId: string): void {
  if (typeof window === "undefined") return;

  const shares = getAllShares();
  delete shares[shareId];

  try {
    localStorage.setItem(SHARES_KEY, JSON.stringify(shares));
  } catch (error) {
    console.error("Failed to delete share:", error);
  }
}
