/**
 * SoftStack Peel Sticky Palette — shared by ProMapper's Notes Stickies Pack
 * and Canvas / Detective Board stickies.
 *
 * Adapted from PibStickies.swift (5 original warm peel-paper colors +
 * deterministic micro-tilt) without extra audio weight so stickies across the
 * dashboard and canvas share one snappy, consistent paper aesthetic.
 */

export type StickyColorId = "butter" | "peach" | "blush" | "lilac" | "mint";

export interface StickyPalette {
  id: StickyColorId;
  label: string;
  /** Main sticky paper fill. */
  paper: string;
  /** Slightly deeper top strip & dog-ear fold color. */
  header: string;
  /** Saturated swatch dot color (also stored as hex in SketchNote.color). */
  swatch: string;
}

export const STICKY_PALETTES: readonly StickyPalette[] = [
  {
    id: "butter",
    label: "Butter",
    paper: "#FFF3B8",
    header: "#FADF7D",
    swatch: "#F6C938",
  },
  {
    id: "peach",
    label: "Peach",
    paper: "#FFE4D0",
    header: "#FCC7A2",
    swatch: "#F5915E",
  },
  {
    id: "blush",
    label: "Blush",
    paper: "#FFDEEC",
    header: "#FBBCD7",
    swatch: "#F27FB2",
  },
  {
    id: "lilac",
    label: "Lilac",
    paper: "#EEE4FF",
    header: "#DAC3FE",
    swatch: "#AD86F5",
  },
  {
    id: "mint",
    label: "Mint",
    paper: "#D8F6E6",
    header: "#B1E7CB",
    swatch: "#50C893",
  },
] as const;

const PALETTE_BY_ID: Record<StickyColorId, StickyPalette> = {
  butter: STICKY_PALETTES[0],
  peach: STICKY_PALETTES[1],
  blush: STICKY_PALETTES[2],
  lilac: STICKY_PALETTES[3],
  mint: STICKY_PALETTES[4],
};

function hexToHue(hex: string): number | null {
  const clean = hex.trim().replace(/^#/, "");
  const full = clean.length === 3
    ? clean.split("").map((c) => c + c).join("")
    : clean.slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 0.06) return null; // near-gray -> default butter
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/**
 * Resolve any sticky color id, Peel hex, legacy ProMapper `--speaker-*` tint,
 * or topic hex into one of the 5 harmonious Peel Paper palettes.
 */
export function resolveStickyPalette(raw?: string | null): StickyPalette {
  const key = (raw ?? "").trim().toLowerCase();
  if (!key) return PALETTE_BY_ID.butter;

  // Direct id match
  if (key in PALETTE_BY_ID) return PALETTE_BY_ID[key as StickyColorId];

  // Exact hex match against our 5 palettes (paper, header, or swatch)
  for (const p of STICKY_PALETTES) {
    if (
      key === p.paper.toLowerCase() ||
      key === p.header.toLowerCase() ||
      key === p.swatch.toLowerCase()
    ) {
      return p;
    }
  }

  // Legacy ProMapper NoteTab CSS var tints
  if (key.includes("--speaker-0")) return PALETTE_BY_ID.blush;
  if (key.includes("--speaker-2")) return PALETTE_BY_ID.peach;
  if (key.includes("--speaker-3")) return PALETTE_BY_ID.mint;
  if (key.includes("--speaker-1")) return PALETTE_BY_ID.lilac;

  // Friendly aliases
  if (/yellow|gold|sunny|cream|warm|butter/.test(key)) {
    return PALETTE_BY_ID.butter;
  }
  if (/peach|orange|apricot|coral|amber/.test(key)) return PALETTE_BY_ID.peach;
  if (/blush|pink|rose|magenta/.test(key)) return PALETTE_BY_ID.blush;
  if (/lilac|purple|lavender|violet|indigo/.test(key)) {
    return PALETTE_BY_ID.lilac;
  }
  if (/mint|green|sage|teal|aqua|cyan|blue|sky/.test(key)) {
    return PALETTE_BY_ID.mint;
  }

  // Map arbitrary topic hex colors to their nearest Peel hue
  const hexMatch = key.match(/#[0-9a-f]{3,8}/i);
  if (hexMatch) {
    const hue = hexToHue(hexMatch[0]);
    if (hue !== null) {
      if (hue < 36) return PALETTE_BY_ID.peach;
      if (hue < 75) return PALETTE_BY_ID.butter;
      if (hue < 195) return PALETTE_BY_ID.mint;
      if (hue < 290) return PALETTE_BY_ID.lilac;
      if (hue < 348) return PALETTE_BY_ID.blush;
      return PALETTE_BY_ID.peach;
    }
  }

  return PALETTE_BY_ID.butter;
}

/** Pick the next Peel color so adjacent new stickies feel varied without repeating the last. */
export function nextFreshStickyColor(
  existing: readonly (string | undefined | null)[],
): StickyColorId {
  const used = existing.map((c) => resolveStickyPalette(c).id);
  const last = used[used.length - 1];
  const counts = new Map<StickyColorId, number>();
  for (const p of STICKY_PALETTES) counts.set(p.id, 0);
  for (const id of used) counts.set(id, (counts.get(id) ?? 0) + 1);

  let best: StickyColorId = "butter";
  let bestCount = Infinity;
  for (const p of STICKY_PALETTES) {
    if (p.id === last && STICKY_PALETTES.length > 1) continue;
    const c = counts.get(p.id) ?? 0;
    if (c < bestCount) {
      bestCount = c;
      best = p.id;
    }
  }
  return best;
}

/**
 * Deterministic micro-tilt (-0.75deg .. +0.75deg) from FNV-1a hash of the note
 * id. Subtle enough to read as hand-placed paper without feeling crooked.
 */
export function deterministicStickyTilt(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const unit = (hash % 1000) / 1000;
  return Math.round(((unit * 1.5) - 0.75) * 100) / 100;
}
