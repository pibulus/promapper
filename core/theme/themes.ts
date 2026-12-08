/**
 * ProMapper - Luminous Studio Themes (Detective Glow Edition)
 *
 * 6 signature high-chroma palettes — rich warm drafting grounds paired with
 * sharp, confident jewel/electric accents (never washed-out milky pastel):
 *   - DAYBREAK  ("Sunset Cobalt") — warm golden-apricot desk + electric cobalt
 *   - BUBBLEGUM ("Riso Fluoro")   — crisp riso magenta + electric citron pop
 *   - LIME      ("Botanical Ink") — sunlit botanical emerald + aperol tangerine
 *   - GOLD      ("Studio Spritz") — warm studio amber + vermilion & cobalt
 *   - SKY       ("Cobalt Pool")   — Mediterranean azure + neon coral spark
 *   - GRAPE     ("Velvet Ink")    — electric royal violet + warm amber dusk
 *
 * Every palette is AA-verified through `solveNamedThemeTokens`, carries zero
 * maroon/mud, and emits theme-derived speaker colors + 4-color sketch palettes.
 */

import type { Theme, ThemeSystemConfig } from "@core/theme/types.ts";
import { solveNamedThemeTokens } from "@core/theme/randomTheme.ts";

// ===================================================================
// THEME DEFINITIONS
// ===================================================================

/** Sunset Cobalt ambient wash — rich warm sunlit amber & dusk coral over drafting paper. */
export const WARM_BG =
  "radial-gradient(ellipse 68% 58% at 12% 4%, rgba(255, 132, 64, 0.36), transparent 62%), " +
  "radial-gradient(ellipse 70% 60% at 88% 10%, rgba(56, 128, 255, 0.24), transparent 64%), " +
  "radial-gradient(ellipse 62% 54% at 52% 96%, rgba(255, 176, 92, 0.32), transparent 66%), " +
  "linear-gradient(164deg, #f8e3ce 0%, #faf0e2 48%, #fbf6ec 100%)";

/**
 * Daybreak ("Sunset Cobalt", default) — warm golden-apricot desk with a razor-sharp
 * electric cobalt hero accent and tangerine header spark.
 */
export const daybreak: Theme = {
  name: "DAYBREAK",
  vibe: "sunset & electric cobalt",
  base: "linear-gradient(135deg, #f6c99e 0%, #b8d2ff 100%)",
  secondary: "rgba(255, 253, 245, 0.86)",
  accent: "#1e5eff",
  text: "#1d1b24",
  textSecondary: "#524e5e",
  border: "rgba(29, 27, 36, 0.14)",
  cssVars: {
    "--color-base-solid": "#f3d8be",
    "--shadow-soft": "0 8px 24px rgba(30, 94, 255, 0.16)",
    "--gradient-bg": WARM_BG,
    ...solveNamedThemeTokens(
      "#1e5eff",
      "#ff6a1a",
      "#0aa86b",
      "#2b6cff",
      "#ff8a3d",
      "#ff9d42",
    ),
  },
};

/**
 * Bubblegum ("Riso Fluoro") — crisp riso magenta + electric citron sunbeam.
 */
export const bubblegum: Theme = {
  name: "BUBBLEGUM",
  vibe: "riso magenta & citron",
  base: "linear-gradient(135deg, #f7a8ce 0%, #ffe470 100%)",
  secondary: "rgba(255, 253, 245, 0.86)",
  accent: "#e6197a",
  text: "#241928",
  textSecondary: "#5a4d60",
  border: "rgba(36, 25, 40, 0.14)",
  cssVars: {
    "--color-base-solid": "#f4cadc",
    "--shadow-soft": "0 8px 24px rgba(230, 25, 122, 0.16)",
    "--gradient-bg":
      "radial-gradient(ellipse 66% 58% at 14% 6%, rgba(238, 54, 146, 0.34), transparent 62%), " +
      "radial-gradient(ellipse 70% 60% at 86% 14%, rgba(255, 214, 52, 0.42), transparent 64%), " +
      "radial-gradient(ellipse 60% 54% at 46% 96%, rgba(240, 108, 178, 0.26), transparent 68%), " +
      "linear-gradient(166deg, #fae0ea 0%, #fbf2d9 52%, #fcf8ee 100%)",
    ...solveNamedThemeTokens(
      "#e6197a",
      "#f5b400",
      "#0088e6",
      "#f03892",
      "#ffd633",
      "#ffd036",
    ),
  },
};

/**
 * Sky ("Cobalt Pool") — crisp Mediterranean azure with warm coral-rose horizon.
 */
export const sky: Theme = {
  name: "SKY",
  vibe: "cobalt pool & coral",
  base: "linear-gradient(135deg, #8fd9ff 0%, #ffbddf 100%)",
  secondary: "rgba(255, 253, 245, 0.86)",
  accent: "#0072f5",
  text: "#182636",
  textSecondary: "#475a6e",
  border: "rgba(24, 38, 54, 0.14)",
  cssVars: {
    "--color-base-solid": "#b9e4fa",
    "--shadow-soft": "0 8px 24px rgba(0, 114, 245, 0.16)",
    "--gradient-bg":
      "radial-gradient(ellipse 70% 60% at 14% 6%, rgba(36, 184, 255, 0.38), transparent 64%), " +
      "radial-gradient(ellipse 68% 58% at 86% 12%, rgba(248, 86, 166, 0.30), transparent 64%), " +
      "radial-gradient(ellipse 62% 54% at 48% 96%, rgba(92, 212, 255, 0.30), transparent 68%), " +
      "linear-gradient(168deg, #d2eefc 0%, #eaf3fb 50%, #f9f7f2 100%)",
    ...solveNamedThemeTokens(
      "#0072f5",
      "#f02e82",
      "#0aa86b",
      "#1c92ff",
      "#ff5ca8",
      "#52c7ff",
    ),
  },
};

/**
 * Grape ("Velvet Ink") — rich electric royal violet + warm tangerine-amber dusk.
 */
export const grape: Theme = {
  name: "GRAPE",
  vibe: "velvet violet & amber",
  base: "linear-gradient(135deg, #cfa3ff 0%, #ffbe94 100%)",
  secondary: "rgba(255, 253, 245, 0.86)",
  accent: "#6e24f5",
  text: "#221b33",
  textSecondary: "#544b69",
  border: "rgba(34, 27, 51, 0.14)",
  cssVars: {
    "--color-base-solid": "#e2cdfa",
    "--shadow-soft": "0 8px 24px rgba(110, 36, 245, 0.16)",
    "--gradient-bg":
      "radial-gradient(ellipse 68% 60% at 16% 6%, rgba(142, 74, 255, 0.34), transparent 64%), " +
      "radial-gradient(ellipse 70% 58% at 86% 12%, rgba(255, 134, 78, 0.38), transparent 64%), " +
      "radial-gradient(ellipse 64% 52% at 52% 96%, rgba(232, 88, 174, 0.24), transparent 68%), " +
      "linear-gradient(168deg, #eadbf9 0%, #f7e9ef 50%, #fbf6ef 100%)",
    ...solveNamedThemeTokens(
      "#6e24f5",
      "#f55e1e",
      "#0096d6",
      "#8b45ff",
      "#ff8a47",
      "#ff9d5c",
    ),
  },
};

/**
 * Lime ("Botanical Ink") — crisp sunlit botanical emerald + aperol tangerine (zero hospital mint).
 */
export const lime: Theme = {
  name: "LIME",
  vibe: "botanical & tangerine",
  base: "linear-gradient(135deg, #a8e882 0%, #ffc87a 100%)",
  secondary: "rgba(255, 253, 245, 0.86)",
  accent: "#079950",
  text: "#182c20",
  textSecondary: "#455e4e",
  border: "rgba(24, 44, 32, 0.14)",
  cssVars: {
    "--color-base-solid": "#ccebb8",
    "--shadow-soft": "0 8px 24px rgba(7, 153, 80, 0.16)",
    "--gradient-bg":
      "radial-gradient(ellipse 70% 60% at 14% 6%, rgba(98, 212, 88, 0.36), transparent 64%), " +
      "radial-gradient(ellipse 68% 58% at 86% 12%, rgba(255, 162, 66, 0.42), transparent 64%), " +
      "radial-gradient(ellipse 64% 54% at 50% 96%, rgba(114, 214, 150, 0.24), transparent 68%), " +
      "linear-gradient(166deg, #e0f3cc 0%, #f3f1dc 50%, #faf6ea 100%)",
    ...solveNamedThemeTokens(
      "#079950",
      "#f55e16",
      "#7b3fe4",
      "#18bd68",
      "#ff9436",
      "#8be068",
    ),
  },
};

/**
 * Gold ("Studio Spritz") — vivid Aperol vermilion + electric cobalt & sunlit amber.
 */
export const gold: Theme = {
  name: "GOLD",
  vibe: "aperol spritz & cobalt",
  base: "linear-gradient(135deg, #ffb36b 0%, #ffe066 100%)",
  secondary: "rgba(255, 253, 245, 0.86)",
  accent: "#f04e14",
  text: "#261d15",
  textSecondary: "#5c4e40",
  border: "rgba(38, 29, 21, 0.14)",
  cssVars: {
    "--color-base-solid": "#f9cea0",
    "--shadow-soft": "0 8px 24px rgba(240, 78, 20, 0.16)",
    "--gradient-bg":
      "radial-gradient(ellipse 68% 60% at 14% 6%, rgba(255, 118, 42, 0.38), transparent 64%), " +
      "radial-gradient(ellipse 70% 58% at 86% 12%, rgba(255, 212, 52, 0.46), transparent 64%), " +
      "radial-gradient(ellipse 62% 54% at 48% 96%, rgba(56, 118, 255, 0.20), transparent 68%), " +
      "linear-gradient(166deg, #fae2c6 0%, #fbf0d2 50%, #fcf7eb 100%)",
    ...solveNamedThemeTokens(
      "#f04e14",
      "#235bff",
      "#e82580",
      "#ff6b2b",
      "#ffd43b",
      "#ffc93c",
    ),
  },
};

// ===================================================================
// EXPORTED COLLECTION
// ===================================================================

export const proMapperThemes: Theme[] = [
  daybreak,
  bubblegum,
  lime,
  gold,
  sky,
  grape,
];

export const proMapperThemeConfig: ThemeSystemConfig = {
  themes: proMapperThemes,
  defaultTheme: "DAYBREAK",
  storageKey: "promapper-theme",
  randomEnabled: false,
  cssPrefix: "--color",
};
