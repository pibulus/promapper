/**
 * Pure Canvas2D geometry, rendering, hit-testing, and 2× PNG export
 * for the Shared Sketch Pad & Zoom-Locked Detective Board overlay.
 */

import {
  isSketchNote,
  isSketchStroke,
  type SketchElement,
  type SketchNote,
  type SketchPoint,
  type SketchStroke,
} from "@core/realtime/whiteboardScene.ts";
import {
  deterministicStickyTilt,
  resolveStickyPalette,
} from "@utils/stickyPalette.ts";

export interface ViewportTransform {
  x: number;
  y: number;
  k: number;
}

export const WARM_PAPER = "#fffdf5";
export const WARM_INK = "#1e1714";

const NOTE_WIDTH = 196;
const NOTE_HEADER_H = 18;
const NOTE_PAD_X = 11;
const NOTE_PAD_Y = 9;
const NOTE_LINE_H = 17;
const NOTE_DOGEAR = 11;
const NOTE_FONT = '500 12.5px "IBM Plex Mono", ui-monospace, monospace';
const MAX_EXPORT_W = 3200;
const MAX_EXPORT_H = 2400;

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function activeElementsCount(elements: SketchElement[]): number {
  let n = 0;
  for (const el of elements) {
    if (!el.isDeleted) n++;
  }
  return n;
}

export function serializeScene(elements: SketchElement[]): string {
  return JSON.stringify({
    elements,
    appState: { viewBackgroundColor: WARM_PAPER },
  });
}

/** Map canvas CSS pixel coordinates into world coordinates under `vp`. */
export function screenPointToWorld(
  sx: number,
  sy: number,
  vp: ViewportTransform,
): SketchPoint {
  const k = Math.max(0.1, vp.k);
  return [(sx - vp.x) / k, (sy - vp.y) / k];
}

/** Map world coordinates into canvas CSS pixel coordinates under `vp`. */
export function worldPointToScreen(
  wx: number,
  wy: number,
  vp: ViewportTransform,
): SketchPoint {
  const k = Math.max(0.1, vp.k);
  return [wx * k + vp.x, wy * k + vp.y];
}

export function wrapNoteLines(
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

export function measureNoteBox(
  ctx: CanvasRenderingContext2D,
  note: SketchNote,
): { x: number; y: number; w: number; h: number; lines: string[] } {
  const lines = wrapNoteLines(ctx, note);
  const h = Math.max(
    64,
    NOTE_HEADER_H + NOTE_PAD_Y * 2 + lines.length * NOTE_LINE_H,
  );
  return { x: note.x, y: note.y, w: NOTE_WIDTH, h, lines };
}

export function drawRoundedRectPath(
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

export function drawMarkerStroke(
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

export function drawPenStroke(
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

export function drawNoteCard(
  ctx: CanvasRenderingContext2D,
  note: SketchNote,
): void {
  const box = measureNoteBox(ctx, note);
  const palette = resolveStickyPalette(note.color);
  const tiltRad = (deterministicStickyTilt(note.id) * Math.PI) / 180;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tiltRad);
  ctx.translate(-cx, -cy);

  // Softened Toybrut altitude shadow
  drawRoundedRectPath(ctx, box.x + 2.5, box.y + 3.5, box.w, box.h, 12);
  ctx.fillStyle = "rgba(30, 23, 20, 0.22)";
  ctx.fill();

  // Clipped pastel peel paper + colored header strip
  ctx.save();
  drawRoundedRectPath(ctx, box.x, box.y, box.w, box.h, 12);
  ctx.clip();

  ctx.fillStyle = palette.paper;
  ctx.fillRect(box.x, box.y, box.w, box.h);

  ctx.fillStyle = palette.header;
  ctx.fillRect(box.x, box.y, box.w, NOTE_HEADER_H);

  // Subtle hairline under strip
  ctx.fillStyle = "rgba(30, 23, 20, 0.12)";
  ctx.fillRect(box.x, box.y + NOTE_HEADER_H, box.w, 1);
  ctx.restore();

  // Crisp warm-ink card border
  drawRoundedRectPath(ctx, box.x, box.y, box.w, box.h, 12);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(30, 23, 20, 0.78)";
  ctx.stroke();

  // Tactile bottom-right dog-ear triangle
  const dx = box.x + box.w - NOTE_DOGEAR - 6;
  const dy = box.y + box.h - NOTE_DOGEAR - 6;
  ctx.beginPath();
  ctx.moveTo(dx, dy + NOTE_DOGEAR);
  ctx.lineTo(dx + NOTE_DOGEAR, dy);
  ctx.lineTo(dx, dy);
  ctx.closePath();
  ctx.fillStyle = palette.header;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(30, 23, 20, 0.28)";
  ctx.stroke();

  // Warm charcoal monospace lines
  ctx.font = NOTE_FONT;
  ctx.fillStyle = WARM_INK;
  ctx.textBaseline = "top";
  for (let i = 0; i < box.lines.length; i++) {
    ctx.fillText(
      box.lines[i],
      box.x + NOTE_PAD_X,
      box.y + NOTE_HEADER_H + NOTE_PAD_Y + i * NOTE_LINE_H,
      box.w - NOTE_PAD_X * 2,
    );
  }
  ctx.restore();
}

export function renderElements(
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

export function pointToSegmentDistance(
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

/**
 * Hit-test a stroke in world coordinates. Scales screen-pixel slop inversely
 * by `zoomK` so erasing feels identical at any zoom level.
 */
export function strokeHitByPoint(
  stroke: SketchStroke,
  p: SketchPoint,
  zoomK = 1,
): boolean {
  const invZoom = 1 / Math.max(0.25, zoomK);
  const thresh = Math.max(12 * invZoom, stroke.size * 0.7 + 8 * invZoom);
  const pts = stroke.points;
  if (pts.length === 1) {
    return Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) <= thresh;
  }
  for (let i = 1; i < pts.length; i++) {
    if (pointToSegmentDistance(p, pts[i - 1], pts[i]) <= thresh) return true;
  }
  return false;
}

/** Find the topmost sticky note whose box covers world point `(wx, wy)`. */
export function findNoteAtPoint(
  ctx: CanvasRenderingContext2D,
  elements: SketchElement[],
  wx: number,
  wy: number,
): SketchNote | null {
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i];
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

/**
 * Export the full scene onto a 2× Retina PNG over the warm drafting paper
 * dot grid. Content larger than 3200×2400 scales down cleanly instead of
 * silently clipping.
 */
export async function exportSceneToPng(
  elements: SketchElement[],
  logicalW: number,
  logicalH: number,
): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  const active = elements.filter((e) => !e.isDeleted);
  const exportScale = 2;
  const baseW = Math.max(320, Math.round(logicalW));
  const baseH = Math.max(240, Math.round(logicalH));

  const off = document.createElement("canvas");
  const ctx = off.getContext("2d");
  if (!ctx) return null;

  let minX = 0;
  let minY = 0;
  let maxX = baseW;
  let maxY = baseH;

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
    maxX = Math.max(baseW, Math.ceil(maxX));
    maxY = Math.max(baseH, Math.ceil(maxY));
  }

  const contentW = Math.max(320, Math.round(maxX - minX));
  const contentH = Math.max(240, Math.round(maxY - minY));
  const fitScale = Math.min(
    1,
    MAX_EXPORT_W / contentW,
    MAX_EXPORT_H / contentH,
  );
  const outW = Math.max(320, Math.round(contentW * fitScale));
  const outH = Math.max(240, Math.round(contentH * fitScale));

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

  ctx.scale(fitScale, fitScale);
  ctx.translate(-minX, -minY);
  renderElements(ctx, elements, null);

  return await new Promise<Blob | null>((resolve) => {
    off.toBlob((blob) => resolve(blob), "image/png");
  });
}
