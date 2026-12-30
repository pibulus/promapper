/**
 * Shared Sketch Pad — lean native Preact canvas replacing Excalidraw.
 *
 * Tactile warm-paper drafting pad (#fffdf5 + 24px dot grid) with:
 * - Velocity-sensitive ink pen, multiply pastel highlighter, draggable sticky notes,
 *   stroke/card eraser, undo history, Topic Map card stamping, and 2x PNG export.
 * - Direct pointer coalescing + rAF drawing (0 Preact re-renders per pointer move).
 * - External camera viewport sync (`syncViewport`) for 60fps zoom-locked overlay mode.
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
import {
  nextFreshStickyColor,
  resolveStickyPalette,
  STICKY_PALETTES,
  type StickyColorId,
} from "@utils/stickyPalette.ts";
import {
  activeElementsCount,
  clamp,
  exportSceneToPng,
  findNoteAtPoint,
  measureNoteBox,
  renderElements,
  screenPointToWorld,
  serializeScene,
  strokeHitByPoint,
  type ViewportTransform,
  WARM_INK,
  worldPointToScreen,
} from "../utils/sketch/canvasRenderer.ts";
import SketchToolbar, {
  type SketchTool,
} from "../components/SketchToolbar.tsx";
import { showToast, showUndoToast } from "../utils/toast.ts";
import { soundBloom, soundTick, soundToggle } from "@utils/sound.ts";

export type { SketchTool };

export interface SketchPadHandle {
  exportPng: () => Promise<Blob | null>;
  dropTopics: () => number;
  flush: () => void;
  clear: () => void;
  getScene: () => string;
  loadScene: (scene: string | undefined) => void;
  getCanvas: () => HTMLCanvasElement | null;
  /** Sync external camera transform (e.g. D3 node map) without Preact re-renders. */
  syncViewport: (t: ViewportTransform) => void;
}

export interface SharedWhiteboardProps {
  roomId: string;
  initialScene?: string;
  readOnly?: boolean;
  /** Transparent overlay mode for drawing directly on top of the locked Topic Map. */
  overlayMode?: boolean;
  /** In overlayMode, false renders marks passively with pointer-events disabled. */
  interactive?: boolean;
  /** Initial external camera transform when synced to an underlying D3 map. */
  initialViewport?: ViewportTransform;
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
  color: StickyColorId;
}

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
const MAX_UNDO = 50;

export default function SharedWhiteboard({
  initialScene,
  readOnly = false,
  overlayMode = false,
  interactive = true,
  initialViewport,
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
  const externalViewportRef = useRef<ViewportTransform | null>(
    overlayMode && initialViewport ? { ...initialViewport } : null,
  );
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
    overlayMode,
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
    overlayMode,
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

  function hasExternalViewport(): boolean {
    return callbacksRef.current.overlayMode &&
      externalViewportRef.current !== null;
  }

  function getActiveViewport(): ViewportTransform {
    const ext = externalViewportRef.current;
    if (callbacksRef.current.overlayMode && ext) {
      return { x: ext.x, y: ext.y, k: Math.max(0.1, ext.k) };
    }
    return { x: panRef.current.x, y: panRef.current.y, k: getScale() };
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

    const vp = getActiveViewport();
    ctx.setTransform(
      dpr * vp.k,
      0,
      0,
      dpr * vp.k,
      dpr * vp.x,
      dpr * vp.y,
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

  function syncViewport(t: ViewportTransform) {
    externalViewportRef.current = { x: t.x, y: t.y, k: t.k };
    scheduleRedraw();

    // Reposition open note textarea only if a note editor happens to be open
    // while zooming (zero Preact state updates during normal 60fps zoom/pan!).
    const editing = callbacksRef.current.editingNote;
    if (editing) {
      const vp = getActiveViewport();
      const { w, h } = sizeRef.current;
      const [rawSx, rawSy] = worldPointToScreen(
        editing.worldX,
        editing.worldY,
        vp,
      );
      const nextSx = Math.round(clamp(rawSx, 10, Math.max(10, w - 196)));
      const nextSy = Math.round(clamp(rawSy, 10, Math.max(10, h - 92)));
      if (nextSx !== editing.screenX || nextSy !== editing.screenY) {
        setEditingNote((prev) =>
          prev ? { ...prev, screenX: nextSx, screenY: nextSy } : null
        );
      }
    }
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
    return screenPointToWorld(sx, sy, getActiveViewport());
  }

  function hitNoteAt(wx: number, wy: number): SketchNote | null {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return null;
    return findNoteAtPoint(ctx, elementsRef.current, wx, wy);
  }

  function openNoteEditorAt(
    wx: number,
    wy: number,
    existing?: SketchNote | null,
  ) {
    if (callbacksRef.current.readOnly) return;
    const vp = getActiveViewport();
    const { w, h } = sizeRef.current;
    const targetWX = existing ? existing.x : wx;
    const targetWY = existing ? existing.y : wy;
    const [rawSx, rawSy] = worldPointToScreen(targetWX, targetWY, vp);
    const sx = clamp(rawSx, 10, Math.max(10, w - 206));
    const sy = clamp(rawSy, 10, Math.max(10, h - 112));
    const existingColors = elementsRef.current
      .filter(isSketchNote)
      .map((n) => n.color);
    const initialColor: StickyColorId = existing
      ? resolveStickyPalette(existing.color).id
      : nextFreshStickyColor(existingColors);
    setEditingNote({
      mode: existing ? "edit" : "create",
      id: existing?.id,
      worldX: Math.round(targetWX * 2) / 2,
      worldY: Math.round(targetWY * 2) / 2,
      screenX: Math.round(sx),
      screenY: Math.round(sy),
      initialText: existing?.text ?? "",
      color: initialColor,
    });
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function commitNoteEdit(textValue: string) {
    const editing = callbacksRef.current.editingNote;
    if (!editing) return;
    callbacksRef.current.editingNote = null;
    setEditingNote(null);
    const trimmed = textValue.trim().slice(0, 400);
    const chosenSwatch = resolveStickyPalette(editing.color).swatch;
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
        } else if (trimmed !== prev.text || chosenSwatch !== prev.color) {
          els[idx] = {
            ...prev,
            text: trimmed,
            color: chosenSwatch,
            version: prev.version + 1,
          };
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
    const note: SketchNote = {
      id,
      version: 1,
      type: "note",
      x: editing.worldX,
      y: editing.worldY,
      text: trimmed,
      color: chosenSwatch,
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
    const logicalWidth = sizeRef.current.w / getActiveViewport().k;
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
    const vp = getActiveViewport();
    const logicalW = Math.max(320, Math.round(sizeRef.current.w / vp.k));
    const logicalH = Math.max(240, Math.round(sizeRef.current.h / vp.k));
    return await exportSceneToPng(elementsRef.current, logicalW, logicalH);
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
      syncViewport,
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
        if (hasExternalViewport()) return;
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
    const ctx = canvasRef.current?.getContext("2d");
    const els = elementsRef.current;
    const vp = getActiveViewport();
    const notePad = 4 / Math.max(0.25, vp.k);
    let changed = false;
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i];
      if (el.isDeleted) continue;
      let hit = false;
      if (isSketchStroke(el)) {
        hit = strokeHitByPoint(el, [wx, wy], vp.k);
      } else if (isSketchNote(el) && ctx) {
        const box = measureNoteBox(ctx, el);
        hit = wx >= box.x - notePad && wx <= box.x + box.w + notePad &&
          wy >= box.y - notePad && wy <= box.y + box.h + notePad;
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

    const externalCam = hasExternalViewport();

    // Two-finger touch pans standalone canvas cleanly without dropping an ink dot.
    // Under external camera (D3 map), ignore internal pan so overlay never drifts.
    if (e.pointerType === "touch") {
      touchPointsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointsRef.current.size >= 2) {
        activeStrokeRef.current = null;
        if (externalCam) {
          modeRef.current = { kind: "idle", pointerId: -1, eraseBatch: [] };
          scheduleRedraw();
          return;
        }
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

    // Space + drag or middle-mouse pans standalone canvas (including readOnly snapshots)
    if (e.button === 1 || spaceDownRef.current || readOnly) {
      if (externalCam) return;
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
    const baseSize = activeTool === "marker" ? MARKER_SIZE : penSize;
    const vp = getActiveViewport();
    // In external-camera overlay mode, store nib thickness in world units so
    // strokes match the chosen nib right now AND scale lockstep with nodes.
    const strokeSize = externalCam ? clamp(baseSize / vp.k, 1, 64) : baseSize;
    const stroke: SketchStroke = {
      id: `s_${crypto.randomUUID().slice(0, 8)}`,
      version: 1,
      type: "stroke",
      tool: activeTool,
      color: activeTool === "marker" ? markerColor : penColor,
      size: strokeSize,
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
      const minStep = Math.max(0.5, 2 / Math.max(0.25, getActiveViewport().k));
      for (const pe of list) {
        const [wx, wy] = screenToWorld(pe.clientX, pe.clientY);
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(wx - last[0], wy - last[1]) >= minStep) {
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

    const tapThreshWorld = 8 / Math.max(0.25, getActiveViewport().k);

    if (mode.kind === "draw" && activeStrokeRef.current) {
      const done = activeStrokeRef.current;
      activeStrokeRef.current = null;
      const isTinyTap = done.points.length <= 2 &&
        (done.points.length < 2 ||
          Math.hypot(
              done.points[1][0] - done.points[0][0],
              done.points[1][1] - done.points[0][1],
            ) < tapThreshWorld);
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
        Math.hypot(wx - mode.dragStartWorld[0], wy - mode.dragStartWorld[1]) <
          tapThreshWorld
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

      {editingNote && (() => {
        const editPalette = resolveStickyPalette(editingNote.color);
        return (
          <div
            class="sketch-pad__editor"
            style={{
              left: `${editingNote.screenX}px`,
              top: `${editingNote.screenY}px`,
              "--sticky-paper": editPalette.paper,
              "--sticky-header": editPalette.header,
            }}
          >
            <div
              class="sketch-pad__editor-bar"
              onMouseDown={(e) => e.preventDefault()}
            >
              {STICKY_PALETTES.map((sw) => {
                const active = sw.id === editingNote.color;
                return (
                  <button
                    key={sw.id}
                    type="button"
                    class={`pm-sticky__dot${active ? " is-active" : ""}`}
                    style={{ "--dot-color": sw.swatch }}
                    aria-label={`${sw.label} paper`}
                    aria-pressed={active}
                    title={sw.label}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      soundTick();
                      setEditingNote((prev) =>
                        prev ? { ...prev, color: sw.id } : prev
                      );
                    }}
                  />
                );
              })}
            </div>
            <textarea
              ref={textareaRef}
              autoFocus
              class="sketch-pad__editor-input"
              defaultValue={editingNote.initialText}
              placeholder="Write something down…"
              rows={2}
              maxLength={400}
              aria-label="Sticky note text"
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
          </div>
        );
      })()}

      {isPassiveOverlay ? null : readOnly
        ? (
          <div class="sketch-pad__readonly">
            <span>View only</span>
          </div>
        )
        : (
          <SketchToolbar
            tool={tool}
            swatches={swatches}
            swatchLabels={swatchLabels}
            activeSlot={activeSlot}
            isBoldNib={penSize === PEN_BOLD}
            canUndo={undoDepth > 0}
            canClear={activeCount > 0}
            onSelectTool={(nextTool) => {
              soundTick();
              setTool(nextTool);
            }}
            onSelectSwatch={(idx) => {
              soundTick();
              if (tool === "marker") setMarkerSlot(idx);
              else setPenSlot(idx);
            }}
            onToggleNib={() => {
              soundToggle(penSize !== PEN_BOLD);
              setPenSize((prev) => (prev === PEN_THIN ? PEN_BOLD : PEN_THIN));
            }}
            onUndo={handleUndo}
            onClear={handleClear}
          />
        )}
    </div>
  );
}
