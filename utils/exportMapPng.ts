/**
 * Export Topic Map as a crisp 2× Retina PNG.
 *
 * Replaces html-to-image (which failed to resolve CSS custom properties on SVG
 * elements — turning every node disc & label pill into a solid #000000 blob —
 * and threw Google Fonts CORS SecurityErrors).
 *
 * Instead we clone the live <svg>, stamp concrete computed RGB/font styles
 * inline onto every SVG element and marker, serialize to a blob URL, draw onto
 * a 2× HiDPI canvas over the active drafting-mat surface + dot grid, and stamp
 * a crisp Tokyo-stationery title badge.
 */

const SVG_STYLE_PROPS = [
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "visibility",
  "display",
  "font-family",
  "font-size",
  "font-weight",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
] as const;

function inlineSvgStyles(origRoot: Element, cloneRoot: Element): void {
  const origEls = [origRoot, ...Array.from(origRoot.querySelectorAll("*"))];
  const cloneEls = [cloneRoot, ...Array.from(cloneRoot.querySelectorAll("*"))];

  const count = Math.min(origEls.length, cloneEls.length);
  for (let i = 0; i < count; i++) {
    const orig = origEls[i];
    const clone = cloneEls[i] as SVGElement;
    const cs = getComputedStyle(orig);

    // Hide interactive transparent hit paths from export so they don't bloat bounds
    if (orig.classList.contains("edge-hit")) {
      clone.setAttribute("display", "none");
      continue;
    }

    const parts: string[] = [];
    for (const prop of SVG_STYLE_PROPS) {
      const val = cs.getPropertyValue(prop);
      if (val && val !== "none" && prop !== "fill" && prop !== "stroke") {
        parts.push(`${prop}:${val}`);
      } else if (prop === "fill" || prop === "stroke") {
        if (val) parts.push(`${prop}:${val}`);
      }
    }
    if (parts.length > 0) {
      clone.setAttribute("style", parts.join(";"));
    }
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export async function exportTopicMapAsPng(
  container: HTMLElement,
  title: string,
  overlayCanvas?: HTMLCanvasElement | null,
): Promise<void> {
  const svg = container.querySelector<SVGSVGElement>("svg");
  if (!svg) throw new Error("No topic map SVG found");

  const rect = container.getBoundingClientRect();
  const width = Math.max(320, Math.round(rect.width || container.offsetWidth));
  const height = Math.max(
    240,
    Math.round(rect.height || container.offsetHeight),
  );
  const scale = 2;

  const containerStyle = getComputedStyle(container);
  const matBg = containerStyle.backgroundColor || "#fffdf5";

  // Clone and stamp all concrete computed colors/fonts onto SVG nodes
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  inlineSvgStyles(svg, clone);

  const serializer = new XMLSerializer();
  const svgString = serializer.serializeToString(clone);
  const svgBlob = new Blob([svgString], {
    type: "image/svg+xml;charset=utf-8",
  });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = (err) => reject(err);
      image.src = svgUrl;
    });

    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not initialize 2D canvas context");

    ctx.scale(scale, scale);

    // 1. Paint active drafting-mat ground
    ctx.fillStyle = matBg;
    ctx.fillRect(0, 0, width, height);

    // 2. Paint subtle architectural dot grid
    ctx.fillStyle = "rgba(31, 28, 24, 0.12)";
    const step = 24;
    for (let y = step / 2; y < height; y += step) {
      for (let x = step / 2; x < width; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. Composite the serialized SVG cleanly
    ctx.drawImage(img, 0, 0, width, height);

    // 3b. Composite Detective Board annotation overlay when visible
    if (overlayCanvas && overlayCanvas.width > 0 && overlayCanvas.height > 0) {
      ctx.drawImage(overlayCanvas, 0, 0, width, height);
    }

    // 4. Stamp crisp title card in top-left
    const safeTitle = (title || "Topic Map").trim();
    const timestamp = new Date().toLocaleString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });

    const fontStack =
      'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.font = `700 15px ${fontStack}`;
    const titleWidth = ctx.measureText(safeTitle).width;
    ctx.font = `500 11px ${fontStack}`;
    const stampWidth = ctx.measureText(timestamp).width;

    const cardW = Math.min(
      width - 36,
      Math.max(titleWidth, stampWidth) + 32,
    );
    const cardH = 52;
    const cardX = 18;
    const cardY = 18;

    // Hard offset stationery shadow
    drawRoundedRect(ctx, cardX + 3, cardY + 3, cardW, cardH, 11);
    ctx.fillStyle = "rgba(31, 28, 24, 0.85)";
    ctx.fill();

    // Paper stamp plate
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 11);
    ctx.fillStyle = "#fffdf5";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(31, 28, 24, 0.85)";
    ctx.stroke();

    // Title & timestamp ink
    ctx.save();
    drawRoundedRect(ctx, cardX, cardY, cardW - 10, cardH, 11);
    ctx.clip();
    ctx.fillStyle = "#1f1c18";
    ctx.font = `700 15px ${fontStack}`;
    ctx.textBaseline = "top";
    ctx.fillText(safeTitle, cardX + 14, cardY + 11);
    ctx.fillStyle = "#57514a";
    ctx.font = `500 11px ${fontStack}`;
    ctx.fillText(timestamp, cardX + 14, cardY + 31);
    ctx.restore();

    // Quiet ProMapper watermark bottom-right
    ctx.font = `600 11px ${fontStack}`;
    ctx.fillStyle = "rgba(31, 28, 24, 0.42)";
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText("ProMapper", width - 16, height - 12);

    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    if (!pngBlob) throw new Error("PNG encoding failed");

    const pngUrl = URL.createObjectURL(pngBlob);
    try {
      const link = document.createElement("a");
      link.href = pngUrl;
      const slug = safeTitle
        .replace(/[^a-z0-9]+/gi, "_")
        .replace(/^_|_$/g, "") || "topic_map";
      const dateSlug = timestamp.replace(/[\s,:]+/g, "_");
      link.download = `${slug}_${dateSlug}.png`;
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(pngUrl), 2000);
    }
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
