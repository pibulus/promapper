/**
 * Shared Sketch Pad — lean native Preact canvas replacing Excalidraw.
 *
 * Tactile warm-paper drafting pad (#fffdf5 + 24px dot grid) with:
 * - Velocity-sensitive ink pen, multiply pastel highlighter, draggable sticky notes,
 *   stroke/card eraser, undo history, Topic Map card stamping, and 2x PNG export.
 * - Direct pointer coalescing + rAF drawing (0 Preact re-renders per pointer move).
 * - CRDT-friendly `{ elements, appState }` wire format synced via PartyKit/DO.
 */

import { useEffect, useRef, useState } from "preact/hooks";
import { IS_BROWSER } from "$fresh/runtime.ts";
import { remoteWhiteboardUpdate } from "@signals/partyConnectionStore.ts";
import {
  buildTopicNotes,
  isSketchNote,
  isSketchStroke,
  mergeWhiteboardScenes,
  parseSketchElements,
  simplifyPoints,
  type SketchElement,
  type SketchNote,
  type SketchPoint,
  type SketchStroke,
  type SketchTopicInput,
} from "@core/realtime/whiteboardScene.ts";
import { showToast, showUndoToast } from "../utils/toast.ts";
import { soundBloom, soundTick, soundToggle } from "@utils/sound.ts";

export type SketchTool = "pen" | "marker" | "note" | "eraser";

export interface SketchPadHandle {
  exportPng: () => Promise<Blob | null>;
  dropTopics: () => number;
  flush: () => void;
  clear: () => void;
  getScene: () => string;
  loadScene: (scene: string | undefined) => void;
  getCanvas: () => HTMLCanvasElement | null;
}

interface SharedWhiteboardProps {
  roomId: string;
  initialScene?: string;
  readOnly?: boolean;
  /** Transparent overlay mode for drawing directly on top of the locked Topic Map. */
  overlayMode?: boolean;
  /** In overlayMode, false renders marks passively with pointer-events disabled. */
  interactive?: boolean;
  topics?: SketchTopicInput[];
  onSceneChange?: (scene: string) => void;
  onCountChange?: (count: number) => void;
  padRef?: { current: SketchPadHandle | null };
}

interface UndoDiff {
  id: string;
  before: SketchElement | null;
}

interface EditingNoteState {
  mode: "create" | "edit";
  id?: string;
  worldX: number;
  worldY: number;
  screenX: number;
  screenY: number;
  initialText: string;
}

const WARM_PAPER = "#fffdf5";
const WARM_INK = "#1f1c18";
const DEFAULT_PEN_COLORS = ["#1f1c18", "#ff3d9a", "#ff6a1a", "#2f6bff"];
const DEFAULT_MARKER_COLORS = ["#ffe600", "#ff99cc", "#ffbe7a", "#8ce6ff"];
const PEN_LABELS = ["Charcoal ink", "Hero ink", "Companion ink", "Spark ink"];
const MARKER_LABELS = [
  "Fluoro sun",
  "Hero highlight",
  "Companion highlight",
  "Spark highlight",
];

function readThemePalette(
  prefix: "--sketch-ink-" | "--sketch-hl-",
  fallbacks: readonly string[],
): string[] {
  if (!IS_BROWSER || typeof document === "undefined") return [...fallbacks];
  const cs = getComputedStyle(document.documentElement);
  return fallbacks.map((fb, idx) => {
    const val = cs.getPropertyValue(`${prefix}${idx}`).trim();
    return /^#[0-9a-f]{3,8}$/i.test(val) ? val : fb;
  });
}

const PEN_THIN = 4.6;
const PEN_BOLD = 8.8;
const MARKER_SIZE = 22;
const NOTE_WIDTH = 186;
const NOTE_PAD_X = 12;
const NOTE_PAD_Y = 10;
const NOTE_LINE_H = 17;
const NOTE_FONT = '600 13px "Inter", system-ui, sans-serif';
const MAX_UNDO = 50;

function activeElementsCount(elements: SketchElement[]): number {
  let n = 0;
  for (const el of elements) {
    if (!el.isDeleted) n++;
  }
  return n;
}

function serializeScene(elements: SketchElement[]): string {
  return JSON.stringify({
    elements,
    appState: { viewBackgroundColor: WARM_PAPER },
  });
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function wrapNoteLines(
  ctx: CanvasRenderingContext2D,
  note: SketchNote,
): string[] {
  const full = note.emoji ? `${note.emoji} ${note.text}`.trim() : note.text;
  if (!full) return [""];
  const maxWidth = NOTE_WIDTH - NOTE_PAD_X * 2;
  ctx.save();
  ctx.font = NOTE_FONT;
  const lines: string[] = [];
  for (const paragraph of full.split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        lines.push(current);
        current = word;
      } else {
        // Long unbroken word: slice by character width cleanly.
        let chunk = "";
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
    }
    if (current) lines.push(current);
  }
  ctx.restore();
  return lines.length > 0 ? lines : [""];
}

function measureNoteBox(
  ctx: CanvasRenderingContext2D,
  note: SketchNote,
): { x: number; y: number; w: number; h: number; lines: string[] } {
  const lines = wrapNoteLines(ctx, note);
  const h = Math.max(46, NOTE_PAD_Y * 2 + lines.length * NOTE_LINE_H);
  return { x: note.x, y: note.y, w: NOTE_WIDTH, h, lines };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawMarkerStroke(
  ctx: CanvasRenderingContext2D,
  pts: SketchPoint[],
  color: string,
  size: number,
): void {
  if (pts.length === 0) return;
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.globalAlpha = 0.42;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0], last[1]);
  ctx.stroke();
  ctx.restore();
}

function drawPenStroke(
  ctx: CanvasRenderingContext2D,
  pts: SketchPoint[],
  color: string,
  size: number,
): void {
  if (pts.length === 0) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], Math.max(1.2, size * 0.55), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  if (pts.length === 2) {
    ctx.lineWidth = size;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.stroke();
    ctx.restore();
    return;
  }
  let prevX = pts[0][0];
  let prevY = pts[0][1];
  let smoothW = size;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    const dist = Math.hypot(mx - prevX, my - prevY);
    const targetW = size * clamp(1.14 - dist * 0.012, 0.78, 1.14);
    smoothW = smoothW * 0.6 + targetW * 0.4;
    ctx.lineWidth = smoothW;
    ctx.beginPath();
    ctx.moveTo(prevX, prevY);
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    ctx.stroke();
    prevX = mx;
    prevY = my;
  }
  const last = pts[pts.length - 1];
  ctx.lineWidth = smoothW * 0.92;
  ctx.beginPath();
  ctx.moveTo(prevX, prevY);
  ctx.lineTo(last[0], last[1]);
  ctx.stroke();
  ctx.restore();
}

function drawNoteCard(
  ctx: CanvasRenderingContext2D,
  note: SketchNote,
): void {
  const box = measureNoteBox(ctx, note);
  ctx.save();
  // Soft warm-ink edge
  drawRoundedRectPath(ctx, box.x + 2, box.y + 2, box.w, box.h, 10);
  ctx.fillStyle = "rgba(31, 28, 24, 0.14)";
  ctx.fill();

  // Cream card base + subtle 18% topic wash if colored
  drawRoundedRectPath(ctx, box.x, box.y, box.w, box.h, 10);
  ctx.fillStyle = WARM_PAPER;
  ctx.fill();
  if (note.color) {
    ctx.save();
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = note.color;
    ctx.fill();
    ctx.restore();
  }
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = WARM_INK;
  ctx.stroke();

  // Warm charcoal text lines
  ctx.font = NOTE_FONT;
  ctx.fillStyle = WARM_INK;
  ctx.textBaseline = "top";
  for (let i = 0; i < box.lines.length; i++) {
    ctx.fillText(
      box.lines[i],
      box.x + NOTE_PAD_X,
      box.y + NOTE_PAD_Y + i * NOTE_LINE_H,
      box.w - NOTE_PAD_X * 2,
    );
  }
  ctx.restore();
}

function renderElements(
  ctx: CanvasRenderingContext2D,
  elements: SketchElement[],
  activeStroke: SketchStroke | null,
  editingId?: string,
): void {
  const all = activeStroke ? [...elements, activeStroke] : elements;
  for (const el of all) {
    if (isSketchStroke(el) && el.tool === "marker") {
      drawMarkerStroke(ctx, el.points, el.color, el.size);
    }
  }
  for (const el of all) {
    if (isSketchNote(el) && el.id !== editingId) {
      drawNoteCard(ctx, el);
    }
  }
  for (const el of all) {
    if (isSketchStroke(el) && el.tool === "pen") {
      drawPenStroke(ctx, el.points, el.color, el.size);
    }
  }
}

function pointToSegmentDistance(
  p: SketchPoint,
  a: SketchPoint,
  b: SketchPoint,
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function strokeHitByPoint(stroke: SketchStroke, p: SketchPoint): boolean {
  const thresh = Math.max(12, stroke.size * 0.7 + 8);
  const pts = stroke.points;
  if (pts.length === 1) {
    return Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) <= thresh;
  }
  for (let i = 1; i < pts.length; i++) {
    if (pointToSegmentDistance(p, pts[i - 1], pts[i]) <= thresh) return true;
  }
  return false;
}

export default function SharedWhiteboard({
  initialScene,
  readOnly = false,
  overlayMode = false,
  interactive = true,
  topics = [],
  onSceneChange,
  onCountChange,
  padRef,
}: SharedWhiteboardProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const elementsRef = useRef<SketchElement[]>(
    parseSketchElements(initialScene),
  );
  const lastSerializedRef = useRef<string>(initialScene ?? "");
  const activeStrokeRef = useRef<SketchStroke | null>(null);
  const undoStackRef = useRef<UndoDiff[][]>([]);
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const sizeRef = useRef<{ w: number; h: number }>({ w: 800, h: 480 });
  const spaceDownRef = useRef(false);
  const touchPointsRef = useRef<Map<number, { x: number; y: number }>>(
    new Map(),
  );
  const lastTapRef = useRef<
    { noteId: string; time: number; strokeId?: string } | null
  >(null);
  const rafRef = useRef<number | null>(null);
  const pendingEmitRef = useRef<string | null>(null);
  const emitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modeRef = useRef<{
    kind: "idle" | "draw" | "erase" | "drag-note" | "new-note" | "pan";
    pointerId: number;
    eraseBatch: UndoDiff[];
    dragId?: string;
    dragStartWorld?: SketchPoint;
    dragOrig?: { x: number; y: number };
    dragBefore?: SketchNote;
    panStart?: { cx: number; cy: number; px: number; py: number };
  }>({ kind: "idle", pointerId: -1, eraseBatch: [] });

  const [tool, setTool] = useState<SketchTool>("pen");
  const [penPalette, setPenPalette] = useState<string[]>(() =>
    readThemePalette("--sketch-ink-", DEFAULT_PEN_COLORS)
  );
  const [markerPalette, setMarkerPalette] = useState<string[]>(() =>
    readThemePalette("--sketch-hl-", DEFAULT_MARKER_COLORS)
  );
  const [penSlot, setPenSlot] = useState<number>(1);
  const [markerSlot, setMarkerSlot] = useState<number>(0);
  const penColor = penPalette[penSlot] ?? penPalette[0] ?? WARM_INK;
  const markerColor = markerPalette[markerSlot] ?? markerPalette[0] ??
    "#ffe600";
  const [penSize, setPenSize] = useState<number>(PEN_THIN);

  // Keep the 4 vibrant canvas swatches dynamically synced with the active theme.
  useEffect(() => {
    if (!IS_BROWSER) return;
    const syncPalette = () => {
      setPenPalette(readThemePalette("--sketch-ink-", DEFAULT_PEN_COLORS));
      setMarkerPalette(readThemePalette("--sketch-hl-", DEFAULT_MARKER_COLORS));
    };
    syncPalette();
    globalThis.addEventListener("promapper:theme-change", syncPalette);
    return () => {
      globalThis.removeEventListener("promapper:theme-change", syncPalette);
    };
  }, []);
  const [activeCount, setActiveCount] = useState<number>(() =>
    activeElementsCount(elementsRef.current)
  );
  const [undoDepth, setUndoDepth] = useState<number>(0);
  const [editingNote, setEditingNote] = useState<EditingNoteState | null>(null);

  // Mirror latest callbacks & props cleanly in refs so listeners never close over stale state.
  const callbacksRef = useRef({
    onSceneChange,
    onCountChange,
    topics,
    readOnly,
    tool,
    penColor,
    markerColor,
    penSize,
    editingNote,
  });
  callbacksRef.current = {
    onSceneChange,
    onCountChange,
    topics,
    readOnly,
    tool,
    penColor,
    markerColor,
    penSize,
    editingNote,
  };

  function getScale(): number {
    const w = sizeRef.current.w;
    return w < 720 ? Math.max(0.58, w / 720) : 1;
  }

  function scheduleRedraw() {
    if (!IS_BROWSER) return;
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      drawCanvas();
    });
  }

  function drawCanvas() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    const { w, h } = sizeRef.current;
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const scale = getScale();
    const pan = panRef.current;
    ctx.setTransform(
      dpr * scale,
      0,
      0,
      dpr * scale,
      dpr * pan.x,
      dpr * pan.y,
    );
    renderElements(
      ctx,
      elementsRef.current,
      activeStrokeRef.current,
      callbacksRef.current.editingNote?.mode === "edit"
        ? callbacksRef.current.editingNote.id
        : undefined,
    );
  }

  function syncCounts() {
    const count = activeElementsCount(elementsRef.current);
    setActiveCount(count);
    callbacksRef.current.onCountChange?.(count);
  }

  function pushUndo(batch: UndoDiff[]) {
    if (batch.length === 0) return;
    const stack = [...undoStackRef.current, batch].slice(-MAX_UNDO);
    undoStackRef.current = stack;
    setUndoDepth(stack.length);
  }

  function flushEmit() {
    if (emitTimerRef.current) {
      clearTimeout(emitTimerRef.current);
      emitTimerRef.current = null;
    }
    const next = pendingEmitRef.current;
    pendingEmitRef.current = null;
    if (next !== null) {
      lastSerializedRef.current = next;
      callbacksRef.current.onSceneChange?.(next);
    }
  }

  function emitChange(immediate = true) {
    const json = serializeScene(elementsRef.current);
    pendingEmitRef.current = json;
    if (immediate) {
      flushEmit();
      return;
    }
    if (!emitTimerRef.current) {
      emitTimerRef.current = setTimeout(flushEmit, 120);
    }
  }

  function screenToWorld(clientX: number, clientY: number): SketchPoint {
    const canvas = canvasRef.current;
    if (!canvas) return [0, 0];
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? sizeRef.current.w / rect.width : 1;
    const scaleY = rect.height > 0 ? sizeRef.current.h / rect.height : 1;
    const sx = (clientX - rect.left) * scaleX;
    const sy = (clientY - rect.top) * scaleY;
    const scale = getScale();
    return [
      (sx - panRef.current.x) / scale,
      (sy - panRef.current.y) / scale,
    ];
  }

  function hitNoteAt(wx: number, wy: number): SketchNote | null {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return null;
    const els = elementsRef.current;
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i];
      if (!isSketchNote(el)) continue;
      const box = measureNoteBox(ctx, el);
      if (
        wx >= box.x && wx <= box.x + box.w && wy >= box.y && wy <= box.y + box.h
      ) {
        return el;
      }
    }
    return null;
  }

  function openNoteEditorAt(
    wx: number,
    wy: number,
    existing?: SketchNote | null,
  ) {
    if (callbacksRef.current.readOnly) return;
    const scale = getScale();
    const { w, h } = sizeRef.current;
    const targetWX = existing ? existing.x : wx;
    const targetWY = existing ? existing.y : wy;
    const sx = clamp(
      targetWX * scale + panRef.current.x,
      10,
      Math.max(10, w - 196),
    );
    const sy = clamp(
      targetWY * scale + panRef.current.y,
      10,
      Math.max(10, h - 92),
    );
    setEditingNote({
      mode: existing ? "edit" : "create",
      id: existing?.id,
      worldX: Math.round(targetWX * 2) / 2,
      worldY: Math.round(targetWY * 2) / 2,
      screenX: Math.round(sx),
      screenY: Math.round(sy),
      initialText: existing?.text ?? "",
    });
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function commitNoteEdit(textValue: string) {
    const editing = callbacksRef.current.editingNote;
    if (!editing) return;
    callbacksRef.current.editingNote = null;
    setEditingNote(null);
    const trimmed = textValue.trim().slice(0, 400);
    const els = [...elementsRef.current];

    if (editing.mode === "edit" && editing.id) {
      const idx = els.findIndex((e) => e.id === editing.id);
      if (idx >= 0) {
        const prev = els[idx];
        if (!isSketchNote(prev)) return;
        let changed = false;
        if (!trimmed) {
          els[idx] = {
            id: prev.id,
            version: prev.version + 1,
            isDeleted: true,
          };
          elementsRef.current = els;
          pushUndo([{ id: prev.id, before: prev }]);
          changed = true;
        } else if (trimmed !== prev.text) {
          els[idx] = { ...prev, text: trimmed, version: prev.version + 1 };
          elementsRef.current = els;
          pushUndo([{ id: prev.id, before: prev }]);
          changed = true;
        }
        drawCanvas();
        if (changed) {
          syncCounts();
          emitChange(true);
        }
      }
      return;
    }

    if (!trimmed) {
      drawCanvas();
      return;
    }
    const id = `n_${crypto.randomUUID().slice(0, 8)}`;
    const noteTint = callbacksRef.current.penColor === WARM_INK
      ? callbacksRef.current.markerColor
      : callbacksRef.current.penColor;
    const note: SketchNote = {
      id,
      version: 1,
      type: "note",
      x: editing.worldX,
      y: editing.worldY,
      text: trimmed,
      color: noteTint,
    };
    els.push(note);
    elementsRef.current = els;
    pushUndo([{ id, before: null }]);
    soundTick();
    syncCounts();
    drawCanvas();
    emitChange(true);
  }

  function handleUndo() {
    if (callbacksRef.current.readOnly) return;
    const stack = [...undoStackRef.current];
    const batch = stack.pop();
    if (!batch) return;
    undoStackRef.current = stack;
    setUndoDepth(stack.length);

    const els = [...elementsRef.current];
    for (const diff of batch) {
      const idx = els.findIndex((e) => e.id === diff.id);
      const curVer = idx >= 0 ? els[idx].version : 0;
      const nextVer = curVer + 1;
      const reverted: SketchElement = diff.before === null
        ? { id: diff.id, version: nextVer, isDeleted: true }
        : diff.before.isDeleted
        ? { id: diff.id, version: nextVer, isDeleted: true }
        : { ...diff.before, version: nextVer, isDeleted: undefined };
      if (idx >= 0) els[idx] = reverted;
      else els.push(reverted);
    }
    elementsRef.current = els;
    soundTick();
    syncCounts();
    drawCanvas();
    emitChange(true);
  }

  function handleClear() {
    if (callbacksRef.current.readOnly) return;
    const els = [...elementsRef.current];
    const batch: UndoDiff[] = [];
    for (let i = 0; i < els.length; i++) {
      const cur = els[i];
      if (cur.isDeleted) continue;
      batch.push({ id: cur.id, before: cur });
      els[i] = { id: cur.id, version: cur.version + 1, isDeleted: true };
    }
    if (batch.length === 0) return;
    elementsRef.current = els;
    pushUndo(batch);
    soundTick();
    syncCounts();
    drawCanvas();
    emitChange(true);
    showUndoToast("Canvas cleared", () => handleUndo());
  }

  function handleDropTopics(): number {
    if (callbacksRef.current.readOnly) return 0;
    const list = callbacksRef.current.topics;
    if (!list.length) {
      showToast("Map some topics first to drop them here", "warning");
      return 0;
    }
    const logicalWidth = sizeRef.current.w / getScale();
    const added = buildTopicNotes(list, elementsRef.current, logicalWidth);
    if (added.length === 0) {
      showToast("All topics are already on the pad", "info");
      return 0;
    }
    const els = [...elementsRef.current];
    const batch: UndoDiff[] = [];
    for (const note of added) {
      const idx = els.findIndex((e) => e.id === note.id);
      batch.push({ id: note.id, before: idx >= 0 ? els[idx] : null });
      if (idx >= 0) els[idx] = note;
      else els.push(note);
    }
    elementsRef.current = els;
    pushUndo(batch);
    soundBloom();
    syncCounts();
    drawCanvas();
    emitChange(true);
    showToast(
      added.length === 1
        ? "Dropped 1 topic onto pad"
        : `Dropped ${added.length} topics onto pad`,
      "success",
    );
    return added.length;
  }

  async function handleExportPng(): Promise<Blob | null> {
    if (!IS_BROWSER) return null;
    const active = elementsRef.current.filter((e) => !e.isDeleted);
    const exportScale = 2;
    const logicalW = Math.max(320, Math.round(sizeRef.current.w / getScale()));
    const logicalH = Math.max(240, Math.round(sizeRef.current.h / getScale()));

    const off = document.createElement("canvas");
    const ctx = off.getContext("2d");
    if (!ctx) return null;

    let minX = 0;
    let minY = 0;
    let maxX = logicalW;
    let maxY = logicalH;

    if (active.length > 0) {
      minX = Infinity;
      minY = Infinity;
      maxX = -Infinity;
      maxY = -Infinity;
      for (const el of active) {
        if (isSketchStroke(el)) {
          const pad = el.size / 2 + 12;
          for (const [px, py] of el.points) {
            minX = Math.min(minX, px - pad);
            minY = Math.min(minY, py - pad);
            maxX = Math.max(maxX, px + pad);
            maxY = Math.max(maxY, py + pad);
          }
        } else if (isSketchNote(el)) {
          const box = measureNoteBox(ctx, el);
          minX = Math.min(minX, box.x - 16);
          minY = Math.min(minY, box.y - 16);
          maxX = Math.max(maxX, box.x + box.w + 16);
          maxY = Math.max(maxY, box.y + box.h + 16);
        }
      }
      minX = Math.min(0, Math.floor(minX));
      minY = Math.min(0, Math.floor(minY));
      maxX = Math.max(logicalW, Math.ceil(maxX));
      maxY = Math.max(logicalH, Math.ceil(maxY));
    }

    const outW = Math.min(3200, Math.max(320, Math.round(maxX - minX)));
    const outH = Math.min(2400, Math.max(240, Math.round(maxY - minY)));
    off.width = outW * exportScale;
    off.height = outH * exportScale;

    ctx.setTransform(exportScale, 0, 0, exportScale, 0, 0);
    ctx.fillStyle = WARM_PAPER;
    ctx.fillRect(0, 0, outW, outH);

    // Subtle 24px drafting paper dot grid matching canvas
    ctx.fillStyle = "rgba(31, 28, 24, 0.12)";
    for (let x = 12; x < outW; x += 24) {
      for (let y = 12; y < outH; y += 24) {
        ctx.beginPath();
        ctx.arc(x, y, 1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.translate(-minX, -minY);
    renderElements(ctx, elementsRef.current, null);

    return await new Promise<Blob | null>((resolve) => {
      off.toBlob((blob) => resolve(blob), "image/png");
    });
  }

  // Expose imperative handle cleanly to DashboardIsland & ForceDirectedGraph
  useEffect(() => {
    if (!padRef) return;
    const handle: SketchPadHandle = {
      exportPng: handleExportPng,
      dropTopics: handleDropTopics,
      flush: flushEmit,
      clear: handleClear,
      getScene: () => serializeScene(elementsRef.current),
      loadScene: (scene: string | undefined) => {
        lastSerializedRef.current = scene ?? "";
        elementsRef.current = parseSketchElements(scene);
        undoStackRef.current = [];
        setUndoDepth(0);
        syncCounts();
        drawCanvas();
      },
      getCanvas: () => canvasRef.current,
    };
    padRef.current = handle;
    return () => {
      if (padRef.current === handle) padRef.current = null;
    };
  }, [padRef]);

  // Sync external initialScene changes (e.g., conversation switch or portal expand/collapse)
  useEffect(() => {
    if (!IS_BROWSER) return;
    if ((initialScene ?? "") === lastSerializedRef.current) return;
    lastSerializedRef.current = initialScene ?? "";
    elementsRef.current = parseSketchElements(initialScene);
    undoStackRef.current = [];
    setUndoDepth(0);
    syncCounts();
    drawCanvas();
  }, [initialScene]);

  // Initial sync + ResizeObserver + unmount flush
  useEffect(() => {
    if (!IS_BROWSER) return;
    const wrap = wrapRef.current;
    if (!wrap) return;

    const updateSize = () => {
      const rect = wrap.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        sizeRef.current = { w: rect.width, h: rect.height };
        drawCanvas();
      }
    };
    updateSize();
    syncCounts();

    const ro = new ResizeObserver(updateSize);
    ro.observe(wrap);

    return () => {
      ro.disconnect();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      flushEmit();
    };
  }, []);

  // Subscribe to remote room updates cleanly without emitting echoes
  useEffect(() => {
    if (!IS_BROWSER || overlayMode) return;
    const unsubscribe = remoteWhiteboardUpdate.subscribe((scene) => {
      if (!scene) return;
      const localScene = serializeScene(elementsRef.current);
      const merged = mergeWhiteboardScenes(scene, localScene) ?? scene;
      if (merged === lastSerializedRef.current) return;
      lastSerializedRef.current = merged;
      elementsRef.current = parseSketchElements(merged);
      syncCounts();
      scheduleRedraw();
    });
    return unsubscribe;
  }, []);

  // Keyboard shortcuts when canvas container has focus (never while typing)
  useEffect(() => {
    if (!IS_BROWSER) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && callbacksRef.current.editingNote) {
        e.preventDefault();
        e.stopPropagation();
        callbacksRef.current.editingNote = null;
        setEditingNote(null);
        drawCanvas();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "TEXTAREA" || target.tagName === "INPUT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!wrapRef.current?.contains(target ?? document.activeElement)) return;

      if (e.code === "Space") {
        e.preventDefault();
        spaceDownRef.current = true;
        return;
      }
      if (callbacksRef.current.readOnly) return;

      if (
        (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey
      ) {
        e.preventDefault();
        handleUndo();
        return;
      }
      const k = e.key.toLowerCase();
      if (k === "1" || k === "p") setTool("pen");
      else if (k === "2" || k === "h") setTool("marker");
      else if (k === "3" || k === "n") setTool("note");
      else if (k === "4" || k === "e") setTool("eraser");
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") spaceDownRef.current = false;
    };
    const onBlur = () => {
      spaceDownRef.current = false;
    };
    globalThis.addEventListener("keydown", onKeyDown);
    globalThis.addEventListener("keyup", onKeyUp);
    globalThis.addEventListener("blur", onBlur);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown);
      globalThis.removeEventListener("keyup", onKeyUp);
      globalThis.removeEventListener("blur", onBlur);
    };
  }, []);

  function eraseAtWorld(wx: number, wy: number) {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const els = elementsRef.current;
    let changed = false;
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i];
      if (el.isDeleted) continue;
      let hit = false;
      if (isSketchStroke(el)) {
        hit = strokeHitByPoint(el, [wx, wy]);
      } else if (isSketchNote(el) && ctx) {
        const box = measureNoteBox(ctx, el);
        hit = wx >= box.x - 4 && wx <= box.x + box.w + 4 &&
          wy >= box.y - 4 && wy <= box.y + box.h + 4;
      }
      if (hit) {
        modeRef.current.eraseBatch.push({ id: el.id, before: el });
        els[i] = { id: el.id, version: el.version + 1, isDeleted: true };
        changed = true;
      }
    }
    if (changed) {
      soundTick();
      syncCounts();
      scheduleRedraw();
    }
  }

  function onPointerDown(e: PointerEvent) {
    if (editingNote) {
      commitNoteEdit(textareaRef.current?.value ?? editingNote.initialText);
      return;
    }
    wrapRef.current?.focus({ preventScroll: true });
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch {
      // Non-active or synthetic pointer IDs cannot be captured
    }

    // Two-finger touch pans cleanly without dropping an accidental ink dot
    if (e.pointerType === "touch") {
      touchPointsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointsRef.current.size >= 2) {
        activeStrokeRef.current = null;
        const pts = [...touchPointsRef.current.values()];
        const cx = (pts[0].x + pts[1].x) / 2;
        const cy = (pts[0].y + pts[1].y) / 2;
        modeRef.current = {
          kind: "pan",
          pointerId: e.pointerId,
          eraseBatch: [],
          panStart: { cx, cy, px: panRef.current.x, py: panRef.current.y },
        };
        scheduleRedraw();
        return;
      }
    }

    // Space + drag or middle-mouse pans in any mode (including readOnly snapshots!)
    if (e.button === 1 || spaceDownRef.current || readOnly) {
      modeRef.current = {
        kind: "pan",
        pointerId: e.pointerId,
        eraseBatch: [],
        panStart: {
          cx: e.clientX,
          cy: e.clientY,
          px: panRef.current.x,
          py: panRef.current.y,
        },
      };
      return;
    }
    if (e.button !== 0) return;

    const [wx, wy] = screenToWorld(e.clientX, e.clientY);

    if (tool === "note") {
      const hit = hitNoteAt(wx, wy);
      if (hit) {
        modeRef.current = {
          kind: "drag-note",
          pointerId: e.pointerId,
          eraseBatch: [],
          dragId: hit.id,
          dragStartWorld: [wx, wy],
          dragOrig: { x: hit.x, y: hit.y },
          dragBefore: hit,
        };
      } else {
        modeRef.current = {
          kind: "new-note",
          pointerId: e.pointerId,
          eraseBatch: [],
          dragStartWorld: [wx, wy],
        };
      }
      return;
    }

    if (tool === "eraser") {
      modeRef.current = {
        kind: "erase",
        pointerId: e.pointerId,
        eraseBatch: [],
      };
      eraseAtWorld(wx, wy);
      return;
    }

    const activeTool = tool === "marker" ? "marker" : "pen";
    const stroke: SketchStroke = {
      id: `s_${crypto.randomUUID().slice(0, 8)}`,
      version: 1,
      type: "stroke",
      tool: activeTool,
      color: activeTool === "marker" ? markerColor : penColor,
      size: activeTool === "marker" ? MARKER_SIZE : penSize,
      points: [[Math.round(wx * 2) / 2, Math.round(wy * 2) / 2]],
    };
    activeStrokeRef.current = stroke;
    modeRef.current = {
      kind: "draw",
      pointerId: e.pointerId,
      eraseBatch: [],
    };
    scheduleRedraw();
  }

  function onPointerMove(e: PointerEvent) {
    const mode = modeRef.current;
    if (e.pointerType === "touch" && touchPointsRef.current.has(e.pointerId)) {
      touchPointsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (
        touchPointsRef.current.size >= 2 && mode.kind === "pan" && mode.panStart
      ) {
        const pts = [...touchPointsRef.current.values()];
        const cx = (pts[0].x + pts[1].x) / 2;
        const cy = (pts[0].y + pts[1].y) / 2;
        panRef.current = {
          x: mode.panStart.px + (cx - mode.panStart.cx),
          y: mode.panStart.py + (cy - mode.panStart.cy),
        };
        scheduleRedraw();
        return;
      }
    }
    if (mode.pointerId !== e.pointerId) return;

    if (mode.kind === "pan" && mode.panStart) {
      panRef.current = {
        x: mode.panStart.px + (e.clientX - mode.panStart.cx),
        y: mode.panStart.py + (e.clientY - mode.panStart.cy),
      };
      scheduleRedraw();
      return;
    }

    if (
      mode.kind === "drag-note" && mode.dragId && mode.dragStartWorld &&
      mode.dragOrig
    ) {
      const [wx, wy] = screenToWorld(e.clientX, e.clientY);
      const dx = wx - mode.dragStartWorld[0];
      const dy = wy - mode.dragStartWorld[1];
      const idx = elementsRef.current.findIndex((el) => el.id === mode.dragId);
      if (idx >= 0) {
        const cur = elementsRef.current[idx];
        if (isSketchNote(cur)) {
          elementsRef.current[idx] = {
            ...cur,
            x: Math.round((mode.dragOrig.x + dx) * 2) / 2,
            y: Math.round((mode.dragOrig.y + dy) * 2) / 2,
          };
          scheduleRedraw();
        }
      }
      return;
    }

    if (mode.kind === "erase") {
      const [wx, wy] = screenToWorld(e.clientX, e.clientY);
      eraseAtWorld(wx, wy);
      return;
    }

    if (mode.kind === "draw" && activeStrokeRef.current) {
      const events = typeof e.getCoalescedEvents === "function"
        ? e.getCoalescedEvents()
        : [e];
      const list = events.length > 0 ? events : [e];
      const pts = activeStrokeRef.current.points;
      for (const pe of list) {
        const [wx, wy] = screenToWorld(pe.clientX, pe.clientY);
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(wx - last[0], wy - last[1]) >= 2) {
          pts.push([Math.round(wx * 2) / 2, Math.round(wy * 2) / 2]);
        }
      }
      scheduleRedraw();
    }
  }

  function onPointerUp(e: PointerEvent) {
    const mode = modeRef.current;
    if (e.pointerType === "touch") {
      touchPointsRef.current.delete(e.pointerId);
      if (mode.kind === "pan") {
        try {
          canvasRef.current?.releasePointerCapture?.(e.pointerId);
        } catch {
          // Ignore already-released pointer
        }
        if (touchPointsRef.current.size === 0) {
          modeRef.current = { kind: "idle", pointerId: -1, eraseBatch: [] };
        }
        return;
      }
    }
    if (mode.pointerId !== e.pointerId) return;
    try {
      canvasRef.current?.releasePointerCapture?.(e.pointerId);
    } catch {
      // Ignore already-released pointer
    }

    if (mode.kind === "draw" && activeStrokeRef.current) {
      const done = activeStrokeRef.current;
      activeStrokeRef.current = null;
      const isTinyTap = done.points.length <= 2 &&
        (done.points.length < 2 ||
          Math.hypot(
              done.points[1][0] - done.points[0][0],
              done.points[1][1] - done.points[0][1],
            ) < 8);
      if (e.pointerType !== "mouse" && isTinyTap) {
        const hit = hitNoteAt(done.points[0][0], done.points[0][1]);
        const prevTap = lastTapRef.current;
        if (
          hit && prevTap?.noteId === hit.id && Date.now() - prevTap.time < 420
        ) {
          lastTapRef.current = null;
          if (prevTap.strokeId) {
            const cleaned = elementsRef.current.filter((el) =>
              el.id !== prevTap.strokeId
            );
            if (cleaned.length !== elementsRef.current.length) {
              elementsRef.current = cleaned;
              const stack = undoStackRef.current;
              const top = stack[stack.length - 1];
              if (
                top && top.length === 1 && top[0].id === prevTap.strokeId &&
                top[0].before === null
              ) {
                undoStackRef.current = stack.slice(0, -1);
                setUndoDepth(undoStackRef.current.length);
              }
              syncCounts();
              emitChange(true);
            }
          }
          drawCanvas();
          openNoteEditorAt(hit.x, hit.y, hit);
          modeRef.current = { kind: "idle", pointerId: -1, eraseBatch: [] };
          return;
        }
        const simplified: SketchStroke = {
          ...done,
          points: simplifyPoints(done.points),
        };
        elementsRef.current = [...elementsRef.current, simplified];
        pushUndo([{ id: simplified.id, before: null }]);
        syncCounts();
        drawCanvas();
        emitChange(true);
        lastTapRef.current = hit
          ? { noteId: hit.id, time: Date.now(), strokeId: simplified.id }
          : null;
        modeRef.current = { kind: "idle", pointerId: -1, eraseBatch: [] };
        return;
      }
      lastTapRef.current = null;
      const simplified: SketchStroke = {
        ...done,
        points: simplifyPoints(done.points),
      };
      elementsRef.current = [...elementsRef.current, simplified];
      pushUndo([{ id: simplified.id, before: null }]);
      syncCounts();
      drawCanvas();
      emitChange(true);
    } else if (mode.kind === "erase" && mode.eraseBatch.length > 0) {
      pushUndo(mode.eraseBatch);
      drawCanvas();
      emitChange(true);
    } else if (mode.kind === "drag-note" && mode.dragId && mode.dragBefore) {
      const idx = elementsRef.current.findIndex((el) => el.id === mode.dragId);
      if (idx >= 0) {
        const cur = elementsRef.current[idx];
        if (isSketchNote(cur)) {
          if (cur.x !== mode.dragBefore.x || cur.y !== mode.dragBefore.y) {
            lastTapRef.current = null;
            elementsRef.current[idx] = {
              ...cur,
              version: mode.dragBefore.version + 1,
            };
            pushUndo([{ id: mode.dragId, before: mode.dragBefore }]);
            emitChange(true);
          } else if (e.pointerType !== "mouse") {
            const prevTap = lastTapRef.current;
            if (prevTap?.noteId === cur.id && Date.now() - prevTap.time < 420) {
              lastTapRef.current = null;
              openNoteEditorAt(cur.x, cur.y, cur);
            } else {
              lastTapRef.current = { noteId: cur.id, time: Date.now() };
            }
          }
        }
      }
    } else if (mode.kind === "new-note" && mode.dragStartWorld) {
      const [wx, wy] = screenToWorld(e.clientX, e.clientY);
      if (
        Math.hypot(wx - mode.dragStartWorld[0], wy - mode.dragStartWorld[1]) < 8
      ) {
        openNoteEditorAt(wx, wy, null);
      }
    }

    modeRef.current = { kind: "idle", pointerId: -1, eraseBatch: [] };
  }

  function onDoubleClick(e: MouseEvent) {
    if (readOnly) return;
    const [wx, wy] = screenToWorld(e.clientX, e.clientY);
    const hit = hitNoteAt(wx, wy);
    openNoteEditorAt(wx, wy, hit);
  }

  const swatches = tool === "marker" ? markerPalette : penPalette;
  const swatchLabels = tool === "marker" ? MARKER_LABELS : PEN_LABELS;
  const activeSlot = tool === "marker" ? markerSlot : penSlot;
  const showEmptyCue = !overlayMode && activeCount === 0 && !editingNote;
  const isPassiveOverlay = overlayMode && !interactive;

  return (
    <div
      class={`shared-whiteboard sketch-pad${readOnly ? " is-readonly" : ""}${
        overlayMode ? " sketch-pad--overlay" : ""
      }${isPassiveOverlay ? " is-passive" : ""}`}
      ref={wrapRef}
      tabIndex={isPassiveOverlay ? -1 : 0}
      aria-label={overlayMode ? "Detective map annotations" : "Sketch canvas"}
      data-tool={tool}
    >
      <canvas
        ref={canvasRef}
        class="sketch-pad__canvas"
        onPointerDown={isPassiveOverlay ? undefined : onPointerDown}
        onPointerMove={isPassiveOverlay ? undefined : onPointerMove}
        onPointerUp={isPassiveOverlay ? undefined : onPointerUp}
        onPointerCancel={isPassiveOverlay ? undefined : onPointerUp}
        onDblClick={isPassiveOverlay ? undefined : onDoubleClick}
      />

      {showEmptyCue && (
        <div class="sketch-pad__empty" aria-hidden="true">
          <span>
            {readOnly
              ? "No sketches on this snapshot"
              : "Sketch ink, highlights, or drop topics"}
          </span>
        </div>
      )}

      {editingNote && (
        <textarea
          ref={textareaRef}
          autoFocus
          class="sketch-pad__editor"
          style={{
            left: `${editingNote.screenX}px`,
            top: `${editingNote.screenY}px`,
          }}
          defaultValue={editingNote.initialText}
          placeholder="Jot a note…"
          rows={2}
          maxLength={400}
          aria-label="Note text"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              callbacksRef.current.editingNote = null;
              setEditingNote(null);
              drawCanvas();
            } else if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.stopPropagation();
              commitNoteEdit((e.target as HTMLTextAreaElement).value);
            }
          }}
          onBlur={(e) =>
            commitNoteEdit((e.target as HTMLTextAreaElement).value)}
        />
      )}

      {isPassiveOverlay ? null : readOnly
        ? (
          <div class="sketch-pad__readonly">
            <span>View only</span>
          </div>
        )
        : (
          <div
            class="sketch-dock"
            role="toolbar"
            aria-label="Sketch tools"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div class="sketch-dock__group">
              <button
                type="button"
                class={`sketch-tool-btn${tool === "pen" ? " is-active" : ""}`}
                onClick={() => {
                  soundTick();
                  setTool("pen");
                }}
                aria-pressed={tool === "pen"}
                aria-label="Ink pen"
                data-tip="Pen (P)"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 19l7-7 3 3-7 7-3-3z" />
                  <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
                  <path d="M2 2l7.586 7.586" />
                </svg>
              </button>

              <button
                type="button"
                class={`sketch-tool-btn${
                  tool === "marker" ? " is-active" : ""
                }`}
                onClick={() => {
                  soundTick();
                  setTool("marker");
                }}
                aria-pressed={tool === "marker"}
                aria-label="Highlighter"
                data-tip="Highlight (H)"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M9 11l-6 6v3h9l3-3" />
                  <path d="M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
                </svg>
              </button>

              <button
                type="button"
                class={`sketch-tool-btn${tool === "note" ? " is-active" : ""}`}
                onClick={() => {
                  soundTick();
                  setTool("note");
                }}
                aria-pressed={tool === "note"}
                aria-label="Sticky note"
                data-tip="Note (N)"
              >
                <i class="fa fa-note-sticky" aria-hidden="true"></i>
              </button>

              <button
                type="button"
                class={`sketch-tool-btn${
                  tool === "eraser" ? " is-active" : ""
                }`}
                onClick={() => {
                  soundTick();
                  setTool("eraser");
                }}
                aria-pressed={tool === "eraser"}
                aria-label="Eraser"
                data-tip="Erase (E)"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M20 20H7L3 16c-.6-.6-.6-1.5 0-2.1l10-10c.6-.6 1.5-.6 2.1 0l6 6c.6.6.6 1.5 0 2.1L13 20" />
                  <path d="M6 11l7 7" />
                </svg>
              </button>
            </div>

            {(tool === "pen" || tool === "marker") && (
              <>
                <span class="sketch-dock__sep" aria-hidden="true" />
                <div
                  class="sketch-dock__group"
                  role="group"
                  aria-label="Ink colour"
                >
                  {swatches.map((hex, idx) => {
                    const selected = activeSlot === idx;
                    return (
                      <button
                        key={`${tool}-${idx}`}
                        type="button"
                        class={`sketch-swatch${selected ? " is-selected" : ""}`}
                        style={{ backgroundColor: hex }}
                        aria-label={swatchLabels[idx] ?? hex}
                        aria-pressed={selected}
                        onClick={() => {
                          soundTick();
                          if (tool === "marker") setMarkerSlot(idx);
                          else setPenSlot(idx);
                        }}
                      />
                    );
                  })}
                  {tool === "pen" && (
                    <button
                      type="button"
                      class={`sketch-nib-btn${
                        penSize === PEN_BOLD ? " is-bold" : ""
                      }`}
                      onClick={() => {
                        soundToggle(penSize !== PEN_BOLD);
                        setPenSize((prev) =>
                          prev === PEN_THIN ? PEN_BOLD : PEN_THIN
                        );
                      }}
                      aria-label={penSize === PEN_BOLD
                        ? "Bold nib active — switch to fine"
                        : "Fine nib active — switch to bold"}
                      aria-pressed={penSize === PEN_BOLD}
                      data-tip={penSize === PEN_BOLD ? "Fine nib" : "Bold nib"}
                    >
                      <span class="sketch-nib-btn__dot" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </>
            )}

            <span class="sketch-dock__sep" aria-hidden="true" />

            <div class="sketch-dock__group">
              <button
                type="button"
                class="sketch-util-btn"
                onClick={handleUndo}
                disabled={undoDepth === 0}
                aria-label="Undo sketch step"
                data-tip="Undo"
              >
                <i class="fa fa-rotate-left" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                class="sketch-util-btn sketch-util-btn--quiet"
                onClick={handleClear}
                disabled={activeCount === 0}
                aria-label="Clear canvas"
                data-tip="Clear"
                data-tip-align="right"
              >
                <i class="fa fa-trash-can" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        )}
    </div>
  );
}
