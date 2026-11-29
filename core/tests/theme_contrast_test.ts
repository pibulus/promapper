/**
 * Guard: the candy header band is a PALE TINT of the accent over the card
 * surface, with DARK ink (the theme's text color) — so the band+ink must pass
 * WCAG AA. (We deliberately do NOT put white/dark text directly on the vivid
 * accent anymore; bright fluoro accents are used as pops/tints, never as a text
 * background. That's why the old "accent vs white" rule is gone — it forced
 * muddy accents.) Catches a future "prettier but unreadable header" regression.
 */

import { assertEquals } from "./_assert.ts";
import { proMapperThemes } from "../theme/themes.ts";
import { hexToOklch } from "../theme/oklch.ts";

function relLuminance(hex: string): number {
  const h = hex.replace("#", "");
  const channels = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  );
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrast(a: string, b: string): number {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** Mix two hex colors by weight (mirrors CSS color-mix in srgb). */
function mix(a: string, b: string, aWeight: number): string {
  const pa = a.replace("#", "");
  const pb = b.replace("#", "");
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  const out = [0, 2, 4].map((i) => {
    const v = Math.round(ch(pa, i) * aWeight + ch(pb, i) * (1 - aWeight));
    return v.toString(16).padStart(2, "0");
  });
  return "#" + out.join("");
}

// Card paper (#FDFBF7) and warm cream (#fbf1e4). Solving against cream is the
// stricter check — passing it guarantees card paper and warm-white too.
const CARD_SURFACE = "#fbf1e4";
const CARD_PAPER = "#FDFBF7";
const BAND_CREAM = "#ffefdc"; // mirror of randomTheme.BAND_CREAM / styles.css
const DEEPEN = "#1b1020"; // legacy fallback if a theme omits --accent-strong
const SOFT_BLACK = "#1e1714";
const WARM_WHITE = "#fffef7";

Deno.test("every theme's --accent-strong, --accent-ink & --accent-fill pass AA with NO MAROON/MUD", () => {
  for (const theme of proMapperThemes) {
    const strong = theme.cssVars?.["--accent-strong"] ??
      mix(theme.accent, DEEPEN, 0.72);
    const ink = theme.cssVars?.["--accent-ink"] ?? theme.accent;
    const fill = theme.cssVars?.["--accent-fill"] ?? theme.accent;

    const whiteOnStrong = contrast(WARM_WHITE, strong);
    const whiteOnFill = contrast(WARM_WHITE, fill);
    const inkOnCream = contrast(ink, CARD_SURFACE);
    const inkOnCard = contrast(ink, CARD_PAPER);

    assertEquals(
      whiteOnStrong >= 4.5,
      true,
      `Theme "${theme.name}" --accent-strong ${strong} vs warm-white is ${
        whiteOnStrong.toFixed(2)
      }:1 — below AA`,
    );
    assertEquals(
      whiteOnFill >= 4.5,
      true,
      `Theme "${theme.name}" --accent-fill ${fill} vs warm-white is ${
        whiteOnFill.toFixed(2)
      }:1 — below AA`,
    );
    assertEquals(
      inkOnCream >= 4.5,
      true,
      `Theme "${theme.name}" --accent-ink ${ink} on cream is ${
        inkOnCream.toFixed(2)
      }:1 — below AA`,
    );
    assertEquals(
      inkOnCard >= 4.5,
      true,
      `Theme "${theme.name}" --accent-ink ${ink} on card paper is ${
        inkOnCard.toFixed(2)
      }:1 — below AA`,
    );

    const [L, C, H] = hexToOklch(strong);
    const warm = H >= 345 || H <= 130;
    const maroonOrMud = warm && C > 0.06 && L < 0.62;
    assertEquals(
      maroonOrMud,
      false,
      `Theme "${theme.name}" --accent-strong ${strong} (L=${L.toFixed(2)} C=${
        C.toFixed(3)
      } H=${H.toFixed(0)}) triggers NO MAROON / NO MUD veto`,
    );
  }
});

Deno.test("every theme's header band ink passes AA on --header-band", () => {
  for (const theme of proMapperThemes) {
    const band = theme.cssVars?.["--header-band"] ??
      mix(theme.accent, BAND_CREAM, 0.62);
    const bandInk = theme.cssVars?.["--header-band-ink"] ?? theme.text;
    const ratio = contrast(bandInk, band);
    assertEquals(
      ratio >= 4.5,
      true,
      `Theme "${theme.name}" band ink ${bandInk} on band ${band} is ${
        ratio.toFixed(2)
      }:1 — below AA`,
    );
  }
});

Deno.test("headers are MONO and CTA plate + hover carry warm-black ink on every theme", () => {
  for (const theme of proMapperThemes) {
    assertEquals(
      theme.cssVars?.["--band-hue-b"],
      undefined,
      `Theme "${theme.name}" defines --band-hue-b — headers are mono`,
    );
    assertEquals(
      theme.cssVars?.["--band-hue-c"],
      undefined,
      `Theme "${theme.name}" defines --band-hue-c — the carnival is banned`,
    );
    const plate = theme.cssVars?.["--cta-plate"] ??
      mix(theme.accent, BAND_CREAM, 0.7);
    const hover = theme.cssVars?.["--cta-plate-hover"] ??
      mix(theme.accent, BAND_CREAM, 0.8);
    const ratio = contrast(SOFT_BLACK, plate);
    const hoverRatio = contrast(SOFT_BLACK, hover);
    assertEquals(
      ratio >= 4.5,
      true,
      `Theme "${theme.name}" CTA plate ${plate} vs soft-black is ${
        ratio.toFixed(2)
      }:1 — below AA`,
    );
    assertEquals(
      hoverRatio >= 4.5,
      true,
      `Theme "${theme.name}" CTA hover ${hover} vs soft-black is ${
        hoverRatio.toFixed(2)
      }:1 — below AA`,
    );
  }
});

Deno.test("every theme body text passes AA on the card surface", () => {
  for (const theme of proMapperThemes) {
    const ratio = contrast(theme.text, CARD_SURFACE);
    assertEquals(
      ratio >= 4.5,
      true,
      `Theme "${theme.name}" text ${theme.text} is ${
        ratio.toFixed(2)
      }:1 on the card surface — below AA`,
    );
  }
});

Deno.test("every theme's SECONDARY ink passes AA on the card surface", () => {
  // The one ink pair no sweep covered, and the app's most common non-primary
  // text: --color-text-secondary is a text colour at ~81 sites in styles.css
  // and is the source of --footer-text. All six named themes shipped it below
  // AA on cream (3.29–4.25) while every other pair in the system was pinned to
  // 4.5 — helper lines, footers, timestamps and placeholders on the DEFAULT
  // theme included. The shuffle path was always clear (oklch(0.52 0.03 h)
  // happens to land above the floor); this was the hand-written side drifting.
  for (const theme of proMapperThemes) {
    if (!theme.textSecondary) continue;
    const ratio = contrast(theme.textSecondary, CARD_SURFACE);
    assertEquals(
      ratio >= 4.5,
      true,
      `Theme "${theme.name}" textSecondary ${theme.textSecondary} is ${
        ratio.toFixed(2)
      }:1 on the card surface — below AA`,
    );
  }
});

Deno.test("every named theme's module header wash passes AA with dark ink", () => {
  // Module header wash is 30% band over --surface-header (#f0eae1).
  // Both primary ink (--ink-primary #18181b) and secondary ink
  // (--ink-secondary #52525b) must pass WCAG AA.
  const SURFACE_HEADER = "#f0eae1";
  const PRIMARY_INK = "#18181b";
  const SECONDARY_INK = "#52525b";
  for (const theme of proMapperThemes) {
    const band = theme.cssVars?.["--header-band"] ??
      mix(theme.accent, BAND_CREAM, 0.62);
    const wash = mix(band, SURFACE_HEADER, 0.30);
    const cPrimary = contrast(PRIMARY_INK, wash);
    const cSecondary = contrast(SECONDARY_INK, wash);
    assertEquals(
      cPrimary >= 4.5,
      true,
      `Theme "${theme.name}" primary ink on wash ${wash} is ${
        cPrimary.toFixed(2)
      }:1 — below AA`,
    );
    assertEquals(
      cSecondary >= 4.5,
      true,
      `Theme "${theme.name}" secondary ink on wash ${wash} is ${
        cSecondary.toFixed(2)
      }:1 — below AA`,
    );
  }
});
