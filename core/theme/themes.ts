/**
 * ProMapper - Luminous Pastel-Punk Themes (Detective Glow Edition)
 *
 * 6 signature luminous palettes — inspired by Spellbreak's warm breathing
 * ambient glow paired with bold fluorescent accents:
 *   - DAYBREAK  ("Neon Dusk")     — soft neon pink + dusky sunlit amber
 *   - BUBBLEGUM ("Fluoro Pop")    — fluoro pink + fluoro yellow sunbeam
 *   - LIME      ("Succulent")     — warm sunlit succulent glow + citrus amber
 *   - GOLD      ("Tangerine")     — bright fresh orange + electric yellow halo
 *   - SKY       ("Electric Pool") — airy poolside cyan + warm neon rose horizon
 *   - GRAPE     ("Velvet Glow")   — luminous orchid violet + sunset peach-pink
 *
 * Every palette is AA-verified through `solveNamedThemeTokens`, carries zero
 * maroon/mud, and emits theme-derived speaker colors + 4-color sketch palettes.
 */

import type { Theme, ThemeSystemConfig } from "@core/theme/types.ts";
import { solveNamedThemeTokens } from "@core/theme/randomTheme.ts";

// ===================================================================
// THEME DEFINITIONS
// ===================================================================

/** Neon Dusk ambient wash — soft neon pink + dusky sunlit amber breathing over warm paper. */
export const WARM_BG =
  "radial-gradient(ellipse 68% 58% at 14% 6%, rgba(255, 118, 186, 0.42), transparent 64%), " +
  "radial-gradient(ellipse 72% 62% at 86% 12%, rgba(255, 186, 108, 0.52), transparent 66%), " +
  "radial-gradient(ellipse 64% 55% at 54% 96%, rgba(255, 152, 198, 0.30), transparent 68%), " +
  "linear-gradient(164deg, #ffece2 0%, #fff4ec 46%, #fffaf2 100%)";

/**
 * Daybreak ("Neon Dusk", default) — soft neon glowing pink + dusky amber glow.
 */
export const daybreak: Theme = {
  name: "DAYBREAK",
  vibe: "neon dusk & amber",
  base: "linear-gradient(135deg, #ffd4e6 0%, #ffd5a8 100%)",
  secondary: "rgba(255, 253, 245, 0.78)",
  accent: "#ff3d9a",
  text: "#231c24",
  textSecondary: "#615663",
  border: "rgba(35, 28, 36, 0.12)",
  cssVars: {
    "--color-base-solid": "#ffd6c8",
    "--shadow-soft": "0 8px 24px rgba(255, 61, 154, 0.14)",
    "--gradient-bg": WARM_BG,
    ...solveNamedThemeTokens(
      "#ff3d9a",
      "#ff8a2b",
      "#2f6bff",
      "#ff64b4",
      "#ffc966",
    ),
  },
};

/**
 * Bubblegum ("Fluoro Pop") — electric fluoro pink + glowing fluoro yellow sunbeam.
 */
export const bubblegum: Theme = {
  name: "BUBBLEGUM",
  vibe: "fluoro pink & gold",
  base: "linear-gradient(135deg, #ffcce4 0%, #fff099 100%)",
  secondary: "rgba(255, 253, 245, 0.78)",
  accent: "#ff2e88",
  text: "#271e2b",
  textSecondary: "#65586b",
  border: "rgba(39, 30, 43, 0.12)",
  cssVars: {
    "--color-base-solid": "#ffd6e6",
    "--shadow-soft": "0 8px 24px rgba(255, 46, 136, 0.15)",
    "--gradient-bg":
      "radial-gradient(ellipse 66% 58% at 16% 8%, rgba(255, 92, 168, 0.42), transparent 62%), " +
      "radial-gradient(ellipse 70% 60% at 84% 16%, rgba(255, 232, 92, 0.50), transparent 64%), " +
      "radial-gradient(ellipse 60% 54% at 45% 96%, rgba(255, 162, 212, 0.30), transparent 68%), " +
      "linear-gradient(166deg, #ffe7f1 0%, #fff6e0 52%, #fffcf4 100%)",
    ...solveNamedThemeTokens(
      "#ff2e88",
      "#f5b400",
      "#0099e6",
      "#ff56a8",
      "#ffe64d",
    ),
  },
};

/**
 * Sky ("Electric Pool") — airy luminous poolside cyan with a warm neon rose horizon.
 */
export const sky: Theme = {
  name: "SKY",
  vibe: "luminous & airy",
  base: "linear-gradient(135deg, #b8f1ff 0%, #ffd8ef 100%)",
  secondary: "rgba(255, 253, 245, 0.80)",
  accent: "#008cff",
  text: "#1d2c3b",
  textSecondary: "#526578",
  border: "rgba(29, 44, 59, 0.12)",
  cssVars: {
    "--color-base-solid": "#c4effc",
    "--shadow-soft": "0 8px 24px rgba(0, 140, 255, 0.14)",
    "--gradient-bg":
      "radial-gradient(ellipse 70% 60% at 16% 6%, rgba(86, 224, 255, 0.44), transparent 64%), " +
      "radial-gradient(ellipse 68% 58% at 86% 14%, rgba(255, 142, 206, 0.38), transparent 64%), " +
      "radial-gradient(ellipse 62% 54% at 48% 96%, rgba(140, 236, 255, 0.32), transparent 68%), " +
      "linear-gradient(168deg, #ddf6ff 0%, #f1f6ff 48%, #fffaf6 100%)",
    ...solveNamedThemeTokens(
      "#008cff",
      "#ff4fa3",
      "#0fb87a",
      "#38bdf8",
      "#ff82c4",
    ),
  },
};

/**
 * Grape ("Velvet Glow") — luminous electric orchid + warm peach-rose dusk glow.
 */
export const grape: Theme = {
  name: "GRAPE",
  vibe: "velvet neon",
  base: "linear-gradient(135deg, #ecc9ff 0%, #ffd9c7 100%)",
  secondary: "rgba(255, 253, 245, 0.80)",
  accent: "#8335ff",
  text: "#29213a",
  textSecondary: "#615875",
  border: "rgba(41, 33, 58, 0.12)",
  cssVars: {
    "--color-base-solid": "#eed2fc",
    "--shadow-soft": "0 8px 24px rgba(131, 53, 255, 0.14)",
    "--gradient-bg":
      "radial-gradient(ellipse 68% 60% at 18% 8%, rgba(182, 122, 255, 0.44), transparent 64%), " +
      "radial-gradient(ellipse 70% 58% at 86% 14%, rgba(255, 166, 134, 0.46), transparent 64%), " +
      "radial-gradient(ellipse 64% 52% at 52% 96%, rgba(255, 140, 204, 0.28), transparent 68%), " +
      "linear-gradient(168deg, #f3e4ff 0%, #fceef6 50%, #fffaf4 100%)",
    ...solveNamedThemeTokens(
      "#8335ff",
      "#ff4d9e",
      "#ff8c24",
      "#a855f7",
      "#ffb27a",
    ),
  },
};

/**
 * Lime ("Succulent") — sunlit botanical succulent glow + warm citrus apricot (zero hospital mint!).
 */
export const lime: Theme = {
  name: "LIME",
  vibe: "succulent glow",
  base: "linear-gradient(135deg, #d7f5b4 0%, #ffe0b5 100%)",
  secondary: "rgba(255, 253, 245, 0.80)",
  accent: "#0fb255",
  text: "#1e3325",
  textSecondary: "#506958",
  border: "rgba(30, 51, 37, 0.12)",
  cssVars: {
    "--color-base-solid": "#dcf2c2",
    "--shadow-soft": "0 8px 24px rgba(15, 178, 85, 0.14)",
    "--gradient-bg":
      "radial-gradient(ellipse 70% 60% at 16% 8%, rgba(152, 236, 122, 0.44), transparent 64%), " +
      "radial-gradient(ellipse 68% 58% at 86% 12%, rgba(255, 194, 118, 0.48), transparent 64%), " +
      "radial-gradient(ellipse 64% 54% at 50% 96%, rgba(255, 152, 198, 0.24), transparent 68%), " +
      "linear-gradient(166deg, #ecf9d8 0%, #f8f7e6 50%, #fffbf2 100%)",
    ...solveNamedThemeTokens(
      "#0fb255",
      "#ff6b2b",
      "#9b4dff",
      "#4ade80",
      "#ffbe5c",
    ),
  },
};

/**
 * Gold ("Tangerine") — bright fresh orange + fluoro yellow sunbeam glow.
 */
export const gold: Theme = {
  name: "GOLD",
  vibe: "bright tangerine",
  base: "linear-gradient(135deg, #ffd2a3 0%, #fff099 100%)",
  secondary: "rgba(255, 253, 245, 0.80)",
  accent: "#ff6a1a",
  text: "#2c2219",
  textSecondary: "#665848",
  border: "rgba(44, 34, 25, 0.12)",
  cssVars: {
    "--color-base-solid": "#ffd8b2",
    "--shadow-soft": "0 8px 24px rgba(255, 106, 26, 0.15)",
    "--gradient-bg":
      "radial-gradient(ellipse 68% 60% at 16% 6%, rgba(255, 146, 68, 0.46), transparent 64%), " +
      "radial-gradient(ellipse 70% 58% at 84% 12%, rgba(255, 234, 92, 0.54), transparent 64%), " +
      "radial-gradient(ellipse 62% 54% at 48% 96%, rgba(255, 122, 178, 0.30), transparent 68%), " +
      "linear-gradient(166deg, #ffebd6 0%, #fff5dc 50%, #fffcf4 100%)",
    ...solveNamedThemeTokens(
      "#ff6a1a",
      "#ff3d9a",
      "#2f6bff",
      "#ff8a3d",
      "#ffe64d",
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
