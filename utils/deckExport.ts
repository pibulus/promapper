/**
 * Deck export — Slideomatic handoff.
 *
 * The "Deck" export preset asks the model for Slideomatic deck JSON (an array
 * of typed slides — schema documented in slideomatic/modules/voice-modes.js).
 * This validates + normalizes the output and builds the deck URL in
 * slideomatic's own share encoding: `?data=gz.<base64url(gzip(json))>` (its
 * decoder at modules/deck-persistence.js handles both bare arrays and
 * `{ meta, slides }` envelopes).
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

function normalizeSlideForSlideomatic(
  slide: Record<string, unknown>,
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...slide };
  const t = String(copy.type || "").trim();
  copy.type = t;

  if (typeof copy.body === "string") {
    copy.body = copy.body
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  }

  // Guard Slideomatic's strict structural invariants in modules/validation.js
  // so an empty pillars/gallery/split slide degrades cleanly to "standard"
  // instead of aborting the entire deck import on arrival.
  if (
    t === "pillars" &&
    (!Array.isArray(copy.pillars) || copy.pillars.length === 0)
  ) {
    copy.type = "standard";
    if (!Array.isArray(copy.body)) copy.body = [];
  } else if (t === "split" && (!copy.left || !copy.right)) {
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
