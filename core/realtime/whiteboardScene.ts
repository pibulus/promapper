import { sharedWhiteboardAppState } from "./whiteboardState.ts";

export type SketchPoint = [number, number];

export interface SketchStroke {
  id: string;
  version: number;
  type: "stroke";
  tool: "pen" | "marker";
  color: string;
  size: number;
  points: SketchPoint[];
  isDeleted?: false;
}

export interface SketchNote {
  id: string;
  version: number;
  type: "note";
  x: number;
  y: number;
  text: string;
  color?: string;
  emoji?: string;
  isDeleted?: false;
}

export interface SketchTombstone {
  id: string;
  version: number;
  isDeleted: true;
}

export type SketchElement = SketchStroke | SketchNote | SketchTombstone;

export function isSketchStroke(el: SketchElement): el is SketchStroke {
  return el.isDeleted !== true && "points" in el;
}

export function isSketchNote(el: SketchElement): el is SketchNote {
  return el.isDeleted !== true && "text" in el;
}

export interface SketchTopicInput {
  id: string;
  label: string;
  emoji?: string;
  color?: string;
}

interface RawSceneElement {
  id: string;
  version: number;
  isDeleted?: boolean;
  [key: string]: unknown;
}

const SAFE_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const MAX_SCENE_BYTES = 500_000;
const MAX_SCENE_ELEMENTS = 3000;

function roundHalf(n: number): number {
  return Math.round(n * 2) / 2;
}

function perpDistance(p: SketchPoint, a: SketchPoint, b: SketchPoint): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(
    0,
    Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq),
  );
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function rdp(
  pts: SketchPoint[],
  start: number,
  end: number,
  eps: number,
  keep: Uint8Array,
): void {
  if (end <= start + 1) return;
  let maxDist = -1;
  let maxIdx = -1;
  const a = pts[start];
  const b = pts[end];
  for (let i = start + 1; i < end; i++) {
    const d = perpDistance(pts[i], a, b);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > eps && maxIdx !== -1) {
    keep[maxIdx] = 1;
    rdp(pts, start, maxIdx, eps, keep);
    rdp(pts, maxIdx, end, eps, keep);
  }
}

/** Reduce dense pointer samples using Ramer-Douglas-Peucker and quantize to 0.5px. */
export function simplifyPoints(
  points: SketchPoint[],
  epsilon = 0.75,
): SketchPoint[] {
  const valid: SketchPoint[] = [];
  for (const pt of points) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    valid.push([roundHalf(x), roundHalf(y)]);
  }
  if (valid.length <= 2) return valid;

  const keep = new Uint8Array(valid.length);
  keep[0] = 1;
  keep[valid.length - 1] = 1;
  rdp(valid, 0, valid.length - 1, epsilon, keep);

  const out: SketchPoint[] = [];
  for (let i = 0; i < valid.length; i++) {
    if (keep[i]) out.push(valid[i]);
  }
  return out;
}

function cleanColor(value: unknown, fallback: string): string {
  return typeof value === "string" && SAFE_COLOR_RE.test(value.trim())
    ? value.trim()
    : fallback;
}

function clampFinite(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return roundHalf(Math.max(min, Math.min(max, n)));
}

function normalizeElement(raw: unknown): SketchElement | null {
  if (!raw || typeof raw !== "object") return null;
  const el = raw as Record<string, unknown>;
  if (
    typeof el.id !== "string" || el.id.length === 0 || el.id.length > 128 ||
    typeof el.version !== "number" || !Number.isSafeInteger(el.version) ||
    el.version < 0
  ) {
    return null;
  }

  if (el.isDeleted === true) {
    return { id: el.id, version: el.version, isDeleted: true };
  }

  // Native stroke
  if (el.type === "stroke") {
    if (!Array.isArray(el.points) || el.points.length === 0) return null;
    const pts: SketchPoint[] = [];
    for (const p of el.points.slice(0, 4000)) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const x = Number(p[0]);
      const y = Number(p[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        pts.push([roundHalf(x), roundHalf(y)]);
      }
    }
    if (pts.length === 0) return null;
    const tool = el.tool === "marker" ? "marker" : "pen";
    return {
      id: el.id,
      version: el.version,
      type: "stroke",
      tool,
      color: cleanColor(el.color, tool === "marker" ? "#fde047" : "#1f1c18"),
      size: clampFinite(el.size, 1, 48, tool === "marker" ? 18 : 3),
      points: pts,
    };
  }

  // Native sticky / dropped topic note
  if (el.type === "note") {
    const text = typeof el.text === "string"
      ? el.text.trim().slice(0, 400)
      : "";
    const emoji = typeof el.emoji === "string"
      ? el.emoji.trim().slice(0, 16)
      : undefined;
    if (!text && !emoji) return null;
    return {
      id: el.id,
      version: el.version,
      type: "note",
      x: clampFinite(el.x, -5000, 10000, 40),
      y: clampFinite(el.y, -5000, 10000, 40),
      text,
      ...(typeof el.color === "string" && SAFE_COLOR_RE.test(el.color.trim())
        ? { color: el.color.trim() }
        : {}),
      ...(emoji ? { emoji } : {}),
    };
  }

  // Legacy Excalidraw read migration (best-effort so prior canvases survive)
  const ox = Number.isFinite(Number(el.x)) ? Number(el.x) : 0;
  const oy = Number.isFinite(Number(el.y)) ? Number(el.y) : 0;
  if (
    (el.type === "freedraw" || el.type === "line" || el.type === "arrow") &&
    Array.isArray(el.points) && el.points.length > 0
  ) {
    const abs: SketchPoint[] = [];
    for (const p of el.points.slice(0, 4000)) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const dx = Number(p[0]);
      const dy = Number(p[1]);
      if (Number.isFinite(dx) && Number.isFinite(dy)) {
        abs.push([roundHalf(ox + dx), roundHalf(oy + dy)]);
      }
    }
    const pts = simplifyPoints(abs);
    if (pts.length === 0) return null;
    const sw = clampFinite(el.strokeWidth, 1, 48, 3);
    const tool = Number(el.opacity) > 0 && Number(el.opacity) < 75
      ? "marker"
      : "pen";
    const strokeColor = cleanColor(
      el.strokeColor === "#000000" ? "#1f1c18" : el.strokeColor,
      "#1f1c18",
    );
    return {
      id: el.id,
      version: el.version,
      type: "stroke",
      tool,
      color: strokeColor,
      size: tool === "marker" ? Math.max(12, sw * 4) : sw,
      points: pts,
    };
  }

  if (
    el.type === "text" || el.type === "rectangle" || el.type === "ellipse" ||
    el.type === "diamond"
  ) {
    const label = el.label && typeof el.label === "object"
      ? (el.label as { text?: unknown }).text
      : undefined;
    const rawText = typeof el.text === "string"
      ? el.text
      : typeof label === "string"
      ? label
      : "";
    const text = rawText.trim().slice(0, 400);
    if (text) {
      return {
        id: el.id,
        version: el.version,
        type: "note",
        x: clampFinite(el.x, -5000, 10000, 40),
        y: clampFinite(el.y, -5000, 10000, 40),
        text,
        ...(typeof el.strokeColor === "string" &&
            SAFE_COLOR_RE.test(el.strokeColor.trim())
          ? { color: el.strokeColor.trim() }
          : {}),
      };
    }
  }

  return null;
}

/** Parse serialized scene JSON into normalized SketchElements (supporting legacy Excalidraw). */
export function parseSketchElements(
  raw: string | null | undefined,
): SketchElement[] {
  if (!raw || typeof raw !== "string" || raw.length > MAX_SCENE_BYTES) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.elements)) return [];
    const byId = new Map<string, SketchElement>();
    for (const item of parsed.elements.slice(0, MAX_SCENE_ELEMENTS)) {
      const normalized = normalizeElement(item);
      if (!normalized) continue;
      const prev = byId.get(normalized.id);
      if (!prev || normalized.version > prev.version) {
        byId.set(normalized.id, normalized);
      }
    }
    return [...byId.values()];
  } catch {
    return [];
  }
}

/** Sanitize a whiteboardScene payload for sharing or storage. Drops empty scenes. */
export function sanitizeWhiteboardScene(
  raw: unknown,
  maxBytes = 120_000,
): string | undefined {
  if (typeof raw !== "string" || !raw.trim() || raw.length > MAX_SCENE_BYTES) {
    return undefined;
  }
  const elements = parseSketchElements(raw).filter((el) => !el.isDeleted);
  if (elements.length === 0) return undefined;
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const appState = sharedWhiteboardAppState(parsed?.appState);
  const encoded = JSON.stringify({
    elements,
    appState: {
      viewBackgroundColor: appState.viewBackgroundColor || "#fffdf5",
    },
  });
  return encoded.length <= maxBytes ? encoded : undefined;
}

/** Lay out dropped Topic Map items in a tidy staggered grid on empty pad space. */
export function buildTopicNotes(
  topics: SketchTopicInput[],
  existing: SketchElement[],
  canvasWidth = 960,
): SketchNote[] {
  const byId = new Map<string, SketchElement>();
  for (const el of existing) byId.set(el.id, el);

  const activeNotes = existing.filter(isSketchNote);
  const cols = canvasWidth >= 760 ? 3 : 2;
  const colWidth = 210;
  const rowHeight = 76;
  const startX = 36;
  const startY = activeNotes.length > 0
    ? Math.max(...activeNotes.map((n) => n.y)) + rowHeight + 8
    : 36;

  const added: SketchNote[] = [];
  let slot = 0;
  for (const topic of topics) {
    const label = topic.label?.trim();
    if (!label) continue;
    const id = `topic_${topic.id}`;
    const prior = byId.get(id);
    if (prior && !prior.isDeleted) continue; // already active on pad

    const col = slot % cols;
    const row = Math.floor(slot / cols);
    added.push({
      id,
      version: prior ? prior.version + 1 : 1,
      type: "note",
      x: roundHalf(startX + col * colWidth),
      y: roundHalf(startY + row * rowHeight),
      text: label.slice(0, 120),
      ...(topic.emoji ? { emoji: topic.emoji.slice(0, 16) } : {}),
      ...(topic.color && SAFE_COLOR_RE.test(topic.color.trim())
        ? { color: topic.color.trim() }
        : {}),
    });
    slot++;
  }
  return added;
}

function parseScene(raw: string | null): {
  elements: RawSceneElement[];
  appState: Record<string, string>;
} | null {
  if (!raw) return { elements: [], appState: {} };
  if (raw.length > MAX_SCENE_BYTES) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed || !Array.isArray(parsed.elements) ||
      parsed.elements.length > MAX_SCENE_ELEMENTS
    ) return null;
    const elements = parsed.elements.filter((element: unknown) => {
      if (!element || typeof element !== "object") return false;
      const item = element as Record<string, unknown>;
      return typeof item.id === "string" && item.id.length > 0 &&
        item.id.length <= 128 && typeof item.version === "number" &&
        Number.isSafeInteger(item.version) && item.version >= 0;
    }) as RawSceneElement[];
    return {
      elements,
      appState: sharedWhiteboardAppState(parsed.appState),
    };
  } catch {
    return null;
  }
}

/** Independent strokes union by element ID. For concurrent changes to the
 * same element at the same version, the first accepted change wins. Deleted
 * tombstones carry a higher version and shrink to `{ id, version, isDeleted }`. */
export function mergeWhiteboardScenes(
  stored: string | null,
  incoming: string,
): string | null {
  const before = parseScene(stored);
  const next = parseScene(incoming);
  if (!before || !next) return null;
  const byId = new Map<string, RawSceneElement>();
  const compact = (el: RawSceneElement): RawSceneElement =>
    el.isDeleted === true
      ? { id: el.id, version: el.version, isDeleted: true }
      : el;
  for (const element of before.elements) byId.set(element.id, compact(element));
  for (const element of next.elements) {
    const prior = byId.get(element.id);
    if (!prior || element.version > prior.version) {
      byId.set(element.id, compact(element));
    }
  }
  let merged = [...byId.values()];
  // Keep tombstones intact under normal load so lagging peers cannot resurrect
  // erased strokes; only prune lowest-version tombstones above 2500 elements
  // so marathon live rooms never hit MAX_SCENE_ELEMENTS and stop syncing.
  if (merged.length > 2500) {
    const active = merged.filter((el) => el.isDeleted !== true);
    const deleted = merged
      .filter((el) => el.isDeleted === true)
      .sort((a, b) => b.version - a.version);
    const budget = Math.max(0, 2500 - active.length);
    merged = [...active, ...deleted.slice(0, budget)];
  }
  const scene = JSON.stringify({
    elements: merged,
    appState: { ...before.appState, ...next.appState },
  });
  return scene.length <= MAX_SCENE_BYTES ? scene : null;
}
