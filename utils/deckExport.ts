/**
 * Deck export — Slideomatic handoff.
 *
 * The "Deck" export preset asks the model for Slideomatic deck JSON (an array
 * of typed slides — schema documented in slideomatic/modules/voice-modes.js and
 * slideomatic/modules/slide-rendering.js).
 * This validates + normalizes the output (including inline visual representers,
 * split columns, pillars, and stock-findable empty-src image slots) and builds
 * the deck URL in slideomatic's share encoding: `?data=gz.<base64url(gzip(json))>`.
 */

export const SLIDEOMATIC_DECK_URL = "https://slideomatic.app/deck.html";

// Slideomatic's full slide-type set — anything else fails validation rather
// than rendering a broken deck.
const VALID_SLIDE_TYPES = new Set([
  "title",
  "standard",
  "scroll",
  "quote",
  "split",
  "grid",
  "pillars",
  "gallery",
  "image",
  "graph",
  "typeface",
]);

const VALID_CHART_KINDS = new Set(["bar", "hbar", "donut"]);
const VALID_CALLOUT_KINDS = new Set([
  "info",
  "didyouknow",
  "warning",
  "question",
  "pull",
]);

function extractJsonSlice(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced && fenced[1]) return fenced[1].trim();

  const firstBracket = trimmed.indexOf("[");
  const firstBrace = trimmed.indexOf("{");
  if (firstBracket === -1 && firstBrace === -1) return trimmed;

  if (
    firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)
  ) {
    const lastBracket = trimmed.lastIndexOf("]");
    if (lastBracket > firstBracket) {
      return trimmed.slice(firstBracket, lastBracket + 1);
    }
  } else if (firstBrace !== -1) {
    const lastBrace = trimmed.lastIndexOf("}");
    if (lastBrace > firstBrace) {
      return trimmed.slice(firstBrace, lastBrace + 1);
    }
  }
  return trimmed;
}

function parseNumericMetric(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const cleaned = raw.replace(/[^0-9.-]/g, "");
    if (!cleaned) return null;
    const parsed = Number.parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Mirrors slideomatic/modules/voice-modes.js `normalizeGeneratedSlide`:
 * - Coerce bare string `image` -> `{ src: "", alt }`
 * - Strip hallucinated `http(s)://` URLs to `""` while keeping findable `alt`
 *   so Slide-o-Matic's placeholder search / ✨ image generator fills the slot
 * - Drop malformed or completely empty image objects so slides stay clean
 */
function sanitizeImageSlot(
  target: Record<string, unknown>,
  keepEmptyObject = false,
): void {
  const rawImg = target.image;
  if (rawImg === undefined) return;

  if (typeof rawImg === "string") {
    const alt = rawImg.trim();
    if (alt) {
      target.image = { src: "", alt };
    } else if (keepEmptyObject) {
      target.image = { src: "", alt: "" };
    } else {
      delete target.image;
    }
    return;
  }

  if (rawImg && typeof rawImg === "object" && !Array.isArray(rawImg)) {
    const img = rawImg as Record<string, unknown>;
    const alt = typeof img.alt === "string" ? img.alt.trim() : "";
    const rawSrc = typeof img.src === "string" ? img.src.trim() : "";
    // Preserve explicit data: URIs if hand-edited; strip hallucinated web URLs.
    const safeSrc = rawSrc.startsWith("data:image/") ? rawSrc : "";
    if (!safeSrc && !alt && !keepEmptyObject) {
      delete target.image;
    } else {
      target.image = { src: safeSrc, alt };
    }
    return;
  }

  delete target.image;
}

function normalizeBodyEntry(entry: unknown): unknown | null {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    return trimmed ? trimmed : null;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return null;
  }

  const obj = entry as Record<string, unknown>;

  // Inline callout box: { callout: "info"|"warning"|"question"|"pull", title?, body }
  if (typeof obj.callout === "string" && typeof obj.body === "string") {
    const body = obj.body.trim();
    if (!body) return null;
    const kind = VALID_CALLOUT_KINDS.has(obj.callout.trim())
      ? obj.callout.trim()
      : "info";
    return {
      callout: kind,
      ...(typeof obj.title === "string" && obj.title.trim()
        ? { title: obj.title.trim() }
        : {}),
      ...(typeof obj.label === "string" && obj.label.trim()
        ? { label: obj.label.trim() }
        : {}),
      body,
    };
  }

  // Inline code card: { code: "...", lang?: "...", title?: "..." }
  if (typeof obj.code === "string") {
    const code = obj.code.trim();
    if (!code) return null;
    return {
      code,
      ...(typeof obj.lang === "string" && obj.lang.trim()
        ? { lang: obj.lang.trim() }
        : {}),
      ...(typeof obj.title === "string" && obj.title.trim()
        ? { title: obj.title.trim() }
        : {}),
    };
  }

  // Inline vector chart: { chart: "bar"|"hbar"|"donut", title?, unit?, items: [{label, value}] }
  if (obj.chart) {
    const rawKind = String(obj.chart).trim().toLowerCase();
    const chartKind = VALID_CHART_KINDS.has(rawKind) ? rawKind : "bar";
    const items: Array<{ label: string; value: number }> = [];

    if (Array.isArray(obj.items)) {
      for (const rawItem of obj.items) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const rec = rawItem as Record<string, unknown>;
        const label = String(rec.label ?? rec.name ?? "").trim();
        const val = parseNumericMetric(rec.value);
        if (label && val !== null) {
          items.push({ label, value: val });
        }
      }
    } else if (Array.isArray(obj.labels) && Array.isArray(obj.values)) {
      obj.labels.forEach((rawLabel, idx) => {
        const label = String(rawLabel ?? "").trim();
        const val = parseNumericMetric((obj.values as unknown[])[idx]);
        if (label && val !== null) {
          items.push({ label, value: val });
        }
      });
    }

    if (items.length === 0) return null;
    return {
      chart: chartKind,
      ...(typeof obj.title === "string" && obj.title.trim()
        ? { title: obj.title.trim() }
        : {}),
      ...(typeof obj.unit === "string" ? { unit: obj.unit } : {}),
      ...(typeof obj.prefix === "string" ? { prefix: obj.prefix } : {}),
      items,
    };
  }

  // Inline ruled data table: { table: { title?, headers, rows } } or { headers, rows }
  const rawTable = (
    obj.table && typeof obj.table === "object" && !Array.isArray(obj.table)
      ? obj.table
      : Array.isArray(obj.rows)
      ? obj
      : null
  ) as Record<string, unknown> | null;

  if (rawTable) {
    const headers = Array.isArray(rawTable.headers)
      ? rawTable.headers.map((h) => String(h ?? "").trim())
      : [];
    const rows = Array.isArray(rawTable.rows)
      ? rawTable.rows
        .filter((r): r is unknown[] => Array.isArray(r))
        .map((r) => r.map((c) => String(c ?? "").trim()))
        .filter((r) => r.some(Boolean))
      : [];
    if (rows.length === 0) return null;
    return {
      table: {
        ...(typeof rawTable.title === "string" && rawTable.title.trim()
          ? { title: rawTable.title.trim() }
          : {}),
        headers,
        rows,
      },
    };
  }

  return null;
}

function normalizeBodyField(rawBody: unknown): unknown[] | undefined {
  if (typeof rawBody === "string") {
    return rawBody
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  }
  if (Array.isArray(rawBody)) {
    return rawBody
      .map(normalizeBodyEntry)
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }
  return undefined;
}

function normalizeSplitColumn(col: unknown): Record<string, unknown> | null {
  if (!col) return null;
  if (typeof col === "string" || Array.isArray(col)) {
    const body = normalizeBodyField(col) ?? [];
    return body.length > 0 ? { body } : null;
  }
  if (typeof col === "object") {
    const copy: Record<string, unknown> = {
      ...(col as Record<string, unknown>),
    };
    if (copy.body !== undefined) {
      copy.body = normalizeBodyField(copy.body) ?? [];
    }
    sanitizeImageSlot(copy);
    return copy;
  }
  return null;
}

function normalizeSlideForSlideomatic(
  slide: Record<string, unknown>,
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...slide };
  const t = String(copy.type || "").trim();
  copy.type = t;

  if (copy.body !== undefined) {
    copy.body = normalizeBodyField(copy.body) ?? [];
  }

  if (Array.isArray(copy.notes)) {
    copy.notes = copy.notes
      .map((n) => String(n ?? "").trim())
      .filter(Boolean)
      .join("\n");
  } else if (typeof copy.notes === "string") {
    copy.notes = copy.notes.trim();
    if (!copy.notes) delete copy.notes;
  }

  sanitizeImageSlot(copy, t === "image");

  if (Array.isArray(copy.pillars)) {
    copy.pillars = copy.pillars
      .filter((p): p is Record<string, unknown> =>
        Boolean(p && typeof p === "object" && !Array.isArray(p))
      )
      .map((p) => {
        const pil = { ...p };
        sanitizeImageSlot(pil);
        return pil;
      });
  }

  if (Array.isArray(copy.items)) {
    copy.items = copy.items
      .filter((it): it is Record<string, unknown> =>
        Boolean(it && typeof it === "object" && !Array.isArray(it))
      )
      .map((it) => {
        const itemCopy = { ...it };
        sanitizeImageSlot(itemCopy);
        return itemCopy;
      });
  }

  if (t === "split") {
    const left = normalizeSplitColumn(copy.left);
    const right = normalizeSplitColumn(copy.right);
    if (left && right) {
      copy.left = left;
      copy.right = right;
    } else {
      copy.type = "standard";
      delete copy.left;
      delete copy.right;
      if (!Array.isArray(copy.body)) copy.body = [];
    }
  } else if (
    t === "pillars" &&
    (!Array.isArray(copy.pillars) || copy.pillars.length === 0)
  ) {
    copy.type = "standard";
    if (!Array.isArray(copy.body)) copy.body = [];
  } else if (
    t === "gallery" &&
    (!Array.isArray(copy.items) || copy.items.length === 0)
  ) {
    copy.type = "standard";
    if (!Array.isArray(copy.body)) copy.body = [];
  }

  return copy;
}

/**
 * Parse model output into a slides array, or null when it isn't a valid deck.
 * Tolerates surrounding prose, markdown fences, and `{slides: [...]}` wrappers.
 */
export function parseDeckJson(raw: string): Record<string, unknown>[] | null {
  const candidate = extractJsonSlice(raw);
  let data: unknown;
  try {
    data = JSON.parse(candidate);
  } catch {
    return null;
  }
  const slides = Array.isArray(data)
    ? data
    : data && typeof data === "object" &&
        Array.isArray((data as { slides?: unknown[] }).slides)
    ? (data as { slides: unknown[] }).slides
    : null;
  if (!slides || slides.length === 0) return null;
  const allValid = slides.every(
    (s) =>
      s !== null &&
      typeof s === "object" &&
      !Array.isArray(s) &&
      typeof (s as { type?: unknown }).type === "string" &&
      VALID_SLIDE_TYPES.has((s as { type: string }).type.trim()),
  );
  if (!allValid) return null;
  return (slides as Record<string, unknown>[]).map(
    normalizeSlideForSlideomatic,
  );
}

/** gzip + base64url with slideomatic's `gz.` prefix. */
export async function encodeDeckParam(
  slides: unknown[],
  metaTitle?: string,
): Promise<string> {
  const cleanTitle = metaTitle?.trim();
  const payload = cleanTitle
    ? { meta: { name: cleanTitle, title: cleanTitle }, slides }
    : slides;
  const json = JSON.stringify(payload);
  if (typeof CompressionStream === "undefined") {
    // Legacy plain-base64 form — slideomatic's decoder accepts it too.
    return btoa(unescape(encodeURIComponent(json)));
  }
  const stream = new Blob([json])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i = 0; i < compressed.length; i++) {
    binary += String.fromCharCode(compressed[i]);
  }
  return "gz." +
    btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Full Slideomatic URL that opens the deck (carries project title in meta when provided). */
export async function buildDeckUrl(
  slides: unknown[],
  metaTitle?: string,
): Promise<string> {
  return `${SLIDEOMATIC_DECK_URL}?data=${await encodeDeckParam(
    slides,
    metaTitle,
  )}`;
}
