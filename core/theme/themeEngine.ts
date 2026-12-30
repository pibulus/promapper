/**
 * ProMapper - Theme Engine
 *
 * Provider-agnostic: load/save/applyTheme/applyCustomTheme/init. Zero
 * Preact/Fresh imports — safe to use in core/ (server or client).
 * document/localStorage access is guarded with typeof checks.
 *
 * Ported from the canonical CMF ThemeSystem (theme-system/mod.ts). The port
 * carried a getThemes/getCurrentTheme/setTheme/subscribe surface that nothing
 * here ever called — the observer's listener array was permanently empty —
 * so it's gone. The app rolls a theme (applyCustomTheme) or restores the
 * saved one (init); that's the whole story. Add back what a caller needs.
 */

import type { Theme, ThemeSystemConfig } from "./types.ts";
export type { Theme, ThemeSystemConfig };

/** Persisted theme caches (both SHUFFLE rolls and curated named-theme FOUC
 * var maps) carry this schema version. Bump whenever tokens or generator taste
 * change materially — stale saved payloads are discarded on first paint instead
 * of replaying frozen old vars forever. Mirror the literal in _app.tsx. */
export const SHUFFLE_SCHEMA_VERSION = 18;

/** All theme-managed extra CSS vars that any named theme, SHUFFLE roll, or
 * legacy FOUC cache might paint on :root — cleared when a new theme omits them
 * so stale inline properties never linger across switches or schema upgrades. */
const MANAGED_CSS_VAR_KEYS = [
  "--color-base-solid",
  "--shadow-soft",
  "--gradient-bg",
  "--accent-strong",
  "--accent-ink",
  "--accent-fill",
  "--header-band",
  "--header-band-ink",
  "--header-band-sub",
  "--cta-plate",
  "--cta-plate-hover",
  "--accent-2",
  "--accent-3",
  "--glow-primary",
  "--glow-secondary",
  "--speaker-0",
  "--speaker-1",
  "--speaker-2",
  "--speaker-3",
  "--speaker-4",
  "--speaker-5",
  "--speaker-6",
  "--speaker-7",
  "--speaker-text-0",
  "--speaker-text-1",
  "--speaker-text-2",
  "--speaker-text-3",
  "--speaker-text-4",
  "--speaker-text-5",
  "--speaker-text-6",
  "--speaker-text-7",
  "--sketch-ink-0",
  "--sketch-ink-1",
  "--sketch-ink-2",
  "--sketch-ink-3",
  "--sketch-hl-0",
  "--sketch-hl-1",
  "--sketch-hl-2",
  "--sketch-hl-3",
];

// ===================================================================
// THEME SYSTEM CLASS
// ===================================================================

export class ThemeSystem {
  private config: ThemeSystemConfig;
  private currentTheme: Theme;
  // Keys set by the PREVIOUS theme's `cssVars` block. A theme-specific var (e.g.
  // GOLD's --accent-strong) would otherwise persist as an inline :root style
  // after switching to a theme that doesn't define it, overriding the static-CSS
  // default. We clear last theme's extras that the new theme doesn't redefine.
  private appliedCssVarKeys: string[] = [];

  constructor(config: ThemeSystemConfig) {
    this.config = {
      storageKey: "app-theme",
      cssPrefix: "--color",
      randomEnabled: false,
      ...config,
    };

    const defaultTheme = config.defaultTheme
      ? config.themes.find((t) => t.name === config.defaultTheme)
      : config.themes[0];

    this.currentTheme = defaultTheme || config.themes[0];
  }

  // ===================================================================
  // PUBLIC API
  // ===================================================================

  /** Return all curated named themes in the configuration. */
  getThemes(): Theme[] {
    return this.config.themes;
  }

  /** Return the currently active theme (named or SHUFFLE). */
  getCurrentTheme(): Theme {
    return this.currentTheme;
  }

  /** Select and apply one of the curated named themes by name. */
  setThemeByName(name: string): Theme | null {
    const found = this.config.themes.find((t) => t.name === name);
    if (!found) return null;
    this.currentTheme = found;
    this.applyTheme(found);
    return found;
  }

  /**
   * Apply a theme object to the document root via CSS custom properties.
   * No-ops on the server (typeof document guard).
   */
  applyTheme(theme: Theme): void {
    if (typeof document === "undefined") return;

    const root = document.documentElement;
    const prefix = this.config.cssPrefix;

    // Silence transitions for this swap (see .is-theming in styles.css) —
    // otherwise `transition: all/background/color` rules animate the var
    // change and the blend reads as a phantom in-between theme. Two rAFs:
    // the first fires before the next paint, the second after it.
    root.classList.add("is-theming");
    if (typeof requestAnimationFrame !== "undefined") {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => root.classList.remove("is-theming"))
      );
    } else {
      root.classList.remove("is-theming");
    }

    // Apply base, secondary, accent, text, border
    this.setCSSVar(root, `${prefix}-secondary`, theme.secondary);
    this.setCSSVar(root, `${prefix}-accent`, theme.accent);
    this.setCSSVar(root, `${prefix}-text`, theme.text);
    this.setCSSVar(root, `${prefix}-border`, theme.border);

    // Handle base — detect gradient vs solid.
    // (--color-base-gradient used to be set here too, in both branches, and
    // in themeToVars, and six times in the _app.tsx FOUC map. Nothing in any
    // stylesheet ever read it. Dropped: it was pure write.)
    this.setCSSVar(root, `${prefix}-base`, theme.base);
    if (theme.base.includes("gradient")) {
      const fallback = this.extractColorFromGradient(theme.base) || "#FFEBD4";
      this.setCSSVar(root, `${prefix}-base-solid`, fallback);
    } else {
      this.setCSSVar(root, `${prefix}-base-solid`, theme.base);
    }

    // Optional fields — clear when omitted so previous themes don't bleed through
    if (theme.textSecondary) {
      this.setCSSVar(root, `${prefix}-text-secondary`, theme.textSecondary);
    } else {
      root.style.removeProperty(`${prefix}-text-secondary`);
    }
    if (theme.shadow) {
      this.setCSSVar(root, `${prefix}-shadow`, theme.shadow);
    } else {
      root.style.removeProperty(`${prefix}-shadow`);
    }

    // Extra cssVars overrides. Clear both previously tracked keys AND any known
    // theme-managed keys left by an older FOUC paint before hydration.
    const nextKeys = theme.cssVars ? Object.keys(theme.cssVars) : [];
    const nextKeySet = new Set(nextKeys);
    for (
      const stale of new Set([
        ...this.appliedCssVarKeys,
        ...MANAGED_CSS_VAR_KEYS,
      ])
    ) {
      if (!nextKeySet.has(stale)) root.style.removeProperty(stale);
    }
    if (theme.cssVars) {
      for (const [key, value] of Object.entries(theme.cssVars)) {
        root.style.setProperty(key, value);
      }
    }
    this.appliedCssVarKeys = nextKeys;

    // Persist selection
    this.saveTheme(theme);

    // Notify islands (e.g. SharedWhiteboard 4-color in-theme palette) to refresh.
    if (
      typeof globalThis.dispatchEvent === "function" &&
      typeof CustomEvent !== "undefined"
    ) {
      globalThis.dispatchEvent(
        new CustomEvent("promapper:theme-change", {
          detail: { name: theme.name },
        }),
      );
    }
  }

  /**
   * Load the saved theme from localStorage.
   * Falls back to the current/default theme if nothing is saved or the name
   * no longer exists in the theme list.
   * No-ops on the server (typeof window guard).
   */
  loadTheme(): Theme {
    if (typeof window === "undefined") return this.currentTheme;

    const storageKey = this.config.storageKey || "app-theme";
    try {
      const saved = localStorage.getItem(storageKey);
      if (!saved) return this.currentTheme;
      const parsed = JSON.parse(saved);
      if (!parsed || typeof parsed !== "object") return this.currentTheme;
      // A shuffled theme isn't in the named list — rebuild it from storage.
      // Rolls from an older generator schema or missing required theme tokens
      // are dropped (default applies).
      const customTheme = parsed.custom?.theme;
      if (
        parsed.name === "SHUFFLE" &&
        parsed.v === SHUFFLE_SCHEMA_VERSION &&
        typeof customTheme?.base === "string" &&
        typeof customTheme?.accent === "string"
      ) {
        this.currentTheme = customTheme as Theme;
        return this.currentTheme;
      }
      const theme = this.config.themes.find((t) => t.name === parsed.name);
      if (theme) {
        this.currentTheme = theme;
        return theme;
      }
    } catch {
      // Blocked storage or corrupt JSON — fall through to default
    }

    return this.currentTheme;
  }

  /**
   * Initialise on client mount: load saved theme from localStorage, apply it
   * to the document, and return the resolved theme.
   */
  init(): Theme {
    const theme = this.loadTheme();
    this.applyTheme(theme);
    return theme;
  }

  // ===================================================================
  // PRIVATE HELPERS
  // ===================================================================

  private setCSSVar(root: HTMLElement, property: string, value: string): void {
    root.style.setProperty(property, value);
  }

  /** Extract the first hex colour from a gradient string, or return null. */
  private extractColorFromGradient(gradient: string): string | null {
    const match = gradient.match(/#[0-9A-Fa-f]{6}/);
    return match ? match[0] : null;
  }

  /** Apply a theme OBJECT (e.g. a shuffle roll) — not limited to the named
   * list. Applies, notifies, persists. */
  applyCustomTheme(theme: Theme): Theme {
    this.currentTheme = theme;
    // applyTheme() already persists on its way out — the extra saveTheme()
    // that used to sit below meant every dice roll serialised the whole
    // theme plus its flat var map and wrote localStorage TWICE.
    this.applyTheme(theme);
    return theme;
  }

  /** Flat CSS-var map for a theme — mirrors applyTheme's assignments so the
   * FOUC script can set them verbatim before first paint. */
  private themeToVars(theme: Theme): Record<string, string> {
    const prefix = this.config.cssPrefix;
    const solidFallback = (theme.cssVars?.["--color-base-solid"] as string) ??
      (theme.base.includes("gradient")
        ? (this.extractColorFromGradient(theme.base) || "#FFEBD4")
        : theme.base);
    const vars: Record<string, string> = {
      [`${prefix}-secondary`]: theme.secondary,
      [`${prefix}-accent`]: theme.accent,
      [`${prefix}-text`]: theme.text,
      [`${prefix}-border`]: theme.border,
      [`${prefix}-base`]: theme.base,
      [`${prefix}-base-solid`]: solidFallback,
    };
    if (theme.textSecondary) {
      vars[`${prefix}-text-secondary`] = theme.textSecondary;
    }
    if (theme.shadow) {
      vars[`${prefix}-shadow`] = theme.shadow;
    }
    for (const [k, v] of Object.entries(theme.cssVars ?? {})) {
      vars[k] = String(v);
    }
    return vars;
  }

  private saveTheme(theme: Theme): void {
    if (typeof window !== "undefined") {
      const storageKey = this.config.storageKey || "app-theme";
      try {
        const flatVars = this.themeToVars(theme);
        // Persist a schema-versioned flat CSS-var map for both curated themes
        // and SHUFFLE rolls so the FOUC script in _app.tsx paints saved
        // preferences before hydration and cleanly drops stale caches on bump.
        const payload: Record<string, unknown> = {
          name: theme.name,
          v: SHUFFLE_SCHEMA_VERSION,
          timestamp: Date.now(),
          vars: flatVars,
        };
        if (theme.name === "SHUFFLE") {
          payload.custom = { theme, vars: flatVars };
        }
        localStorage.setItem(storageKey, JSON.stringify(payload));
      } catch (err) {
        console.error("Failed to save theme to localStorage:", err);
      }
    }
  }
}

// ===================================================================
// CONVENIENCE FACTORY
// ===================================================================

export function createThemeSystem(config: ThemeSystemConfig): ThemeSystem {
  return new ThemeSystem(config);
}
