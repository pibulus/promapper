/**
 * ProMapper - Curated Pastel-Punk Themes
 *
 * 6 curated palettes (Daybreak, Bubblegum, Sky, Grape, Lime, Gold): fresh,
 * airy, warm-paper friendly, zero maroon/mud, and AA-verified through the same
 * OKLCH solver pipeline (`solveNamedThemeTokens`) that backs the randomiser.
 *
 * CSS variable contract (set by ThemeSystem.applyTheme):
 *   --color-base          gradient or solid background
 *   --color-base-solid    solid fallback extracted from gradient
 *   --color-secondary     cards / sections (translucent warm cream)
 *   --color-accent        vivid brand accent
 *   --color-text          primary text
 *   --color-text-secondary muted / helper text
 *   --color-border        border colour
 *   --accent-strong       AA-solved deep companion (icons, fills, focus)
 *   --accent-ink          AA-solved accent ink on cards & cream
 *   --accent-fill         AA-solved accent fill carrying warm-white text
 *   --header-band         mono header band tint
 *   --header-band-ink     solved ink over --header-band
 *   --cta-plate           candy CTA plate (bright fill + warm-black ink)
 *   --cta-plate-hover     deeper/punchier hover state (AA-checked)
 *   --gradient-bg         decorative sky mesh (used by /dev/colors lab)
 *   --shadow-soft         standard card shadow
 */

import type { Theme, ThemeSystemConfig } from "@core/theme/types.ts";
import { solveNamedThemeTokens } from "@core/theme/randomTheme.ts";

// ===================================================================
// THEME DEFINITIONS
// ===================================================================

/**
 * Bubblegum (default)
 * Neo-pastel fluoro-pop: a bright candy-pink accent used as a POP (pale-tint
 * header bands + dots + active states), never as a text background. Soft
 * pink→cream→lilac wash behind. Light, lush, playful.
 * Header band uses a pale tint with dark ink (set via --header-band* below).
 */
// DAYBREAK's sunrise wash — since July 20 each named theme carries its OWN
// ground family (the trio law, docs/COLOR-SYSTEM.md: ground ↔ band ↔ pop are
// designed together, so the sky changes with the theme). The ground is
// genuinely COLORED (a two-hue family journey, not a tinted white) and ALWAYS
// fades to the cream floor where components live — cards get their freshness
// from figure/ground separation. Mirror any change into the _app.tsx FOUC map.
export const WARM_BG =
  "radial-gradient(circle at 18% 0%, rgba(255,148,92,0.92), transparent 54%), radial-gradient(circle at 82% 6%, rgba(255,120,86,0.75), transparent 54%), linear-gradient(168deg, #ff9a5c 0%, #ffc296 38%, #ffe8d0 78%)";

/**
 * Daybreak (default) — electric cobalt on a richer coral sky. The old
 * denim-cobalt (#4a7bc9) on the washed #ffe2cf ground read faint ("getting
 * a little bit too faint"); Aug 19 sharpened both — a more saturated coral
 * ground that holds its colour longer, and a vivid cobalt accent.
 */
export const daybreak: Theme = {
  name: "DAYBREAK",
  vibe: "fresh & steady",
  base: "linear-gradient(135deg, #ffc79a 0%, #ffab80 100%)",
  secondary: "rgba(255, 250, 243, 0.62)",
  accent: "#2f6bff",
  text: "#232a3a",
  textSecondary: "#656d80",
  border: "rgba(35, 42, 58, 0.1)",
  cssVars: {
    "--color-base-solid": "#ffb98a",
    "--shadow-soft": "0 4px 12px rgba(47, 107, 255, 0.16)",
    "--gradient-bg": WARM_BG,
    ...solveNamedThemeTokens("#2f6bff"),
  },
};

export const bubblegum: Theme = {
  name: "BUBBLEGUM",
  vibe: "warm & playful",
  base: "linear-gradient(135deg, #ffd9e5 0%, #ffcbd7 100%)",
  secondary: "rgba(255, 250, 243, 0.62)",
  accent: "#ff2e88",
  text: "#2b2430",
  textSecondary: "#756a73",
  border: "rgba(43, 36, 48, 0.1)",
  cssVars: {
    "--color-base-solid": "#ffd9e5",
    "--shadow-soft": "0 4px 12px rgba(255, 77, 151, 0.12)",
    "--gradient-bg":
      "radial-gradient(circle at 18% 0%, rgba(255,185,184,0.85), transparent 52%), radial-gradient(circle at 82% 6%, rgba(255,186,215,0.7), transparent 52%), linear-gradient(168deg, #ffbcc7 0%, #ffddeb 38%, #fff4e8 78%)",
    ...solveNamedThemeTokens("#ff2e88"),
  },
};

/**
 * Sky — vivid deep-sky-blue pop. Fresh, hip, electric.
 */
export const sky: Theme = {
  name: "SKY",
  vibe: "fresh & electric",
  base: "linear-gradient(135deg, #c2f2f9 0%, #adeaf9 100%)",
  secondary: "rgba(255, 250, 243, 0.65)",
  accent: "#0095ff",
  text: "#1f3344",
  textSecondary: "#5b7082",
  border: "rgba(31, 51, 68, 0.1)",
  cssVars: {
    "--color-base-solid": "#c2f2f9",
    "--shadow-soft": "0 4px 12px rgba(10, 166, 255, 0.12)",
    "--gradient-bg":
      "radial-gradient(circle at 18% 0%, rgba(157,238,247,0.85), transparent 52%), radial-gradient(circle at 82% 6%, rgba(176,227,255,0.7), transparent 52%), linear-gradient(168deg, #a0edfb 0%, #cff2ff 38%, #fff4e8 78%)",
    ...solveNamedThemeTokens("#0095ff"),
  },
};

/**
 * Grape — electric purple pop. Bold, creative, confident.
 */
export const grape: Theme = {
  name: "GRAPE",
  vibe: "bold & creative",
  base: "linear-gradient(135deg, #fdd7f3 0%, #f1ccf7 100%)",
  secondary: "rgba(255, 250, 243, 0.65)",
  accent: "#8335ff",
  text: "#312a45",
  textSecondary: "#6f6984",
  border: "rgba(49, 42, 69, 0.1)",
  cssVars: {
    "--color-base-solid": "#fdd7f3",
    "--shadow-soft": "0 4px 12px rgba(131, 53, 255, 0.12)",
    "--gradient-bg":
      "radial-gradient(circle at 18% 0%, rgba(251,181,220,0.85), transparent 52%), radial-gradient(circle at 82% 6%, rgba(225,190,247,0.7), transparent 52%), linear-gradient(168deg, #f3bced 0%, #f5deff 38%, #fff4e8 78%)",
    ...solveNamedThemeTokens("#8335ff"),
  },
};

/**
 * Lime — vivid fresh green pop. Zingy, optimistic, alive.
 */
export const lime: Theme = {
  name: "LIME",
  vibe: "zingy & alive",
  base: "linear-gradient(135deg, #c3f3ec 0%, #acece9 100%)",
  secondary: "rgba(255, 250, 243, 0.65)",
  accent: "#0fb255",
  text: "#1f3a2b",
  textSecondary: "#577363",
  border: "rgba(31, 58, 43, 0.1)",
  cssVars: {
    "--color-base-solid": "#c3f3ec",
    "--shadow-soft": "0 4px 12px rgba(16, 181, 80, 0.12)",
    "--gradient-bg":
      "radial-gradient(circle at 18% 0%, rgba(162,240,224,0.85), transparent 52%), radial-gradient(circle at 82% 6%, rgba(162,237,244,0.7), transparent 52%), linear-gradient(168deg, #a0efe9 0%, #ccf5f4 38%, #fff4e8 78%)",
    ...solveNamedThemeTokens("#0fb255"),
  },
};

/**
 * Gold — bright confident gold pop (the GOOD yellow, never olive/mustard).
 */
export const gold: Theme = {
  name: "GOLD",
  vibe: "sunny & confident",
  base: "linear-gradient(135deg, #ffdec2 0%, #fdd2a6 100%)",
  secondary: "rgba(255, 250, 243, 0.65)",
  accent: "#f5a300",
  text: "#3a3016",
  textSecondary: "#7b6c46",
  border: "rgba(58, 48, 22, 0.1)",
  cssVars: {
    "--color-base-solid": "#ffdec2",
    "--shadow-soft": "0 4px 12px rgba(245, 179, 0, 0.14)",
    "--gradient-bg":
      "radial-gradient(circle at 18% 0%, rgba(255,195,149,0.85), transparent 52%), radial-gradient(circle at 82% 6%, rgba(250,203,141,0.7), transparent 52%), linear-gradient(168deg, #ffc895 0%, #fee3c5 38%, #fff4e8 78%)",
    ...solveNamedThemeTokens("#f5a300"),
  },
};

// ===================================================================
// EXPORTED COLLECTION
// ===================================================================

export const proMapperThemes: Theme[] = [
  daybreak,
  bubblegum,
  sky,
  grape,
  lime,
  gold,
];

export const proMapperThemeConfig: ThemeSystemConfig = {
  themes: proMapperThemes,
  defaultTheme: "DAYBREAK",
  storageKey: "promapper-theme",
  randomEnabled: false,
  cssPrefix: "--color",
};
