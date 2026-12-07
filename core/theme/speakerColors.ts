/**
 * Theme-derived Speaker & Sketch Colors
 *
 * Every voice in a conversation gets one stable slot (0..7). Its visual hue
 * rides CSS custom properties (`--speaker-N` and `--speaker-text-N`) derived
 * dynamically from the active theme's OKLCH harmony — zero corporate office blue,
 * bank green, or maroon mud.
 *
 * Pure + framework-neutral. Color slot is by position in the speakers list
 * (stable for a conversation); ad-hoc assignees fall back to a deterministic
 * name hash.
 */

import { hexToOklch, maxChroma, oklchToHex } from "@core/theme/oklch.ts";

/**
 * Default luminous speaker palette (Neon Dusk anchor) — used as CSS var
 * fallbacks and SSR defaults before theme hydration. Every color clears WCAG
 * AA for chip text and @ glyphs on warm cream without turning muddy/maroon.
 */
export const SPEAKER_PALETTE = [
  "#F03892", // fluoro pink
  "#2F6BFF", // electric cobalt
  "#E05614", // bright tangerine
  "#10A36E", // succulent emerald
  "#8C46F5", // velvet orchid
  "#0089C9", // electric pool
  "#D96B16", // warm citrus
  "#DE3574", // neon berry
] as const;

/** Default AA-solved legible speaker text inks on warm cream (zero maroon). */
export const SPEAKER_TEXT_FALLBACKS = [
  "#B51465",
  "#1B48B8",
  "#2E221D",
  "#0A754E",
  "#6622C9",
  "#066690",
  "#2D2419",
  "#A91657",
] as const;

const SURFACE_CREAM = "#fbf1e4";

function wrapHue(h: number): number {
  return ((h % 360) + 360) % 360;
}

function hexToRgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function relLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Solve an AA-legible speaker label color on warm cream that NEVER drifts into
 * brown/maroon mud. Warm hues (5°..130°) pivot gently to electric magenta or
 * fresh botanical emerald / crisp warm-ink instead of darkening into brick.
 */
function solveSpeakerTextHex(hue: number, chroma: number): string {
  const h = wrapHue(hue);
  let targetHue = h;
  let maxC = Math.min(Math.max(chroma, 0.14), 0.22);

  if (h >= 344 || h <= 22) {
    // Hot coral/pink: pivot cleanly into vivid magenta-berry (336°..342°), never maroon
    targetHue = 338;
  } else if (h > 22 && h < 130) {
    // Orange/amber/gold/olive: darken into rich warm-tinted charcoal or shift
    // amber-lime near 115°..130° toward crisp botanical emerald — zero brown mud
    if (h >= 112) {
      targetHue = 148;
    } else {
      maxC = 0.034;
    }
  } else if (h >= 130 && h < 146) {
    targetHue = 148;
  }

  for (let L = 0.54; L >= 0.22; L -= 0.01) {
    const c = Math.min(maxChroma(L, targetHue) * 0.92, maxC);
    const hex = oklchToHex(L, c, targetHue);
    if (contrastRatio(hex, SURFACE_CREAM) >= 4.75) {
      return hex;
    }
  }
  return "#26201c";
}

/**
 * Build a vivid speaker swatch color (used for borders, dots, bars, chip fills)
 * at a bright, luminous register so adjacent speakers always sing together.
 */
function vividSpeakerHex(hue: number, lightness = 0.63): string {
  const h = wrapHue(hue);
  // Nudge yellow-chartreuse slightly brighter so it never looks olive/dingy
  const targetL = (h >= 75 && h <= 125) ? Math.max(lightness, 0.72) : lightness;
  const c = Math.min(maxChroma(targetL, h) * 0.92, 0.215);
  return oklchToHex(targetL, c, h);
}

export interface ThemeSpeakerTokens {
  swatches: string[];
  textColors: string[];
  cssVars: Record<string, string>;
}

/**
 * Derive 8 harmonious, vibrant, theme-anchored speaker colors from the active
 * theme's accent + optional companion hues. Alternates warm/cool leaps around
 * the wheel so the first 4 speakers in any conversation look unmistakably
 * distinct AND belong to the active theme's atmosphere.
 */
export function deriveThemeSpeakerPalette(
  accentHex: string,
  secondaryHex?: string,
  tertiaryHex?: string,
): ThemeSpeakerTokens {
  const [, , h0] = hexToOklch(accentHex);
  const h1 = secondaryHex ? hexToOklch(secondaryHex)[2] : wrapHue(h0 + 138);
  const h2 = tertiaryHex ? hexToOklch(tertiaryHex)[2] : wrapHue(h0 + 225);

  const hues = [
    wrapHue(h0), // slot 0: active theme hero
    wrapHue(h1), // slot 1: theme companion
    wrapHue(h2), // slot 2: theme spark
    wrapHue(h0 + 68), // slot 3: warm/cool bright lift
    wrapHue(h1 + 72), // slot 4: second-tier contrast
    wrapHue(h0 + 185), // slot 5: crisp complement
    wrapHue(h2 + 64), // slot 6: luminous fifth
    wrapHue(h0 + 305), // slot 7: velvet closure
  ];

  // Ensure no two early speakers collide within 26° on the wheel.
  for (let i = 1; i < hues.length; i++) {
    let candidate = hues[i];
    for (let step = 0; step < 8; step++) {
      const tooClose = hues.slice(0, i).some((prev) => {
        const d = Math.abs(wrapHue(candidate) - wrapHue(prev));
        return Math.min(d, 360 - d) < 26;
      });
      if (!tooClose) break;
      candidate = wrapHue(candidate + 34);
    }
    hues[i] = candidate;
  }

  const swatches: string[] = [];
  const textColors: string[] = [];
  const cssVars: Record<string, string> = {};

  for (let i = 0; i < 8; i++) {
    const sw = vividSpeakerHex(hues[i], i % 2 === 0 ? 0.62 : 0.60);
    const [, swC, swH] = hexToOklch(sw);
    const tx = solveSpeakerTextHex(swH, swC);
    swatches.push(sw);
    textColors.push(tx);
    cssVars[`--speaker-${i}`] = sw;
    cssVars[`--speaker-text-${i}`] = tx;
  }

  return { swatches, textColors, cssVars };
}

/**
 * Derive 4 vibrant in-theme pen colors + 4 luminous highlight colors for the
 * Canvas & Lockable Detective Map overlay.
 */
export function deriveThemeSketchPalette(
  accentHex: string,
  secondaryHex?: string,
  tertiaryHex?: string,
): Record<string, string> {
  const [, , h0] = hexToOklch(accentHex);
  const h1 = secondaryHex ? hexToOklch(secondaryHex)[2] : wrapHue(h0 + 140);
  const h2 = tertiaryHex ? hexToOklch(tertiaryHex)[2] : wrapHue(h0 + 235);

  const pen1 = vividSpeakerHex(h0, 0.60);
  const pen2 = vividSpeakerHex(h1, 0.59);
  const pen3 = vividSpeakerHex(h2, 0.62);

  const hlAt = (hue: number, L = 0.86) => {
    const h = wrapHue(hue);
    const c = Math.min(maxChroma(L, h) * 0.9, 0.17);
    return oklchToHex(L, c, h);
  };

  return {
    "--sketch-ink-0": "#1f1c18", // warm charcoal anchor
    "--sketch-ink-1": pen1, // theme hero ink
    "--sketch-ink-2": pen2, // theme companion ink
    "--sketch-ink-3": pen3, // theme spark ink
    "--sketch-hl-0": "#ffe600", // classic fluoro yellow highlighter
    "--sketch-hl-1": hlAt(h0, 0.82), // theme hero wash
    "--sketch-hl-2": hlAt(h1, 0.84), // theme companion wash
    "--sketch-hl-3": hlAt(h2, 0.84), // theme spark wash
  };
}

function nameHash(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return h;
}

/** Stable 0..7 slot for a speaker within a conversation. */
export function speakerSlot(
  name: string,
  speakers: readonly string[],
): number {
  const trimmed = name.trim();
  const index = speakers.findIndex((s) => s.trim() === trimmed);
  const i = index >= 0 ? index : nameHash(trimmed);
  return i % SPEAKER_PALETTE.length;
}

/** Dynamic theme-derived speaker accent color (CSS var with luminous fallback). */
export function speakerColor(
  name: string,
  speakers: readonly string[],
): string {
  const slot = speakerSlot(name, speakers);
  return `var(--speaker-${slot}, ${SPEAKER_PALETTE[slot]})`;
}

/** Dynamic AA-legible speaker label color on warm cream (zero maroon). */
export function speakerTextColor(
  name: string,
  speakers: readonly string[],
): string {
  const slot = speakerSlot(name, speakers);
  return `var(--speaker-text-${slot}, ${SPEAKER_TEXT_FALLBACKS[slot]})`;
}
