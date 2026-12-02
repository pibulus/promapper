/**
 * Shuffle-theme guards for the NEON OFFICE generator (docs/COLOR-SYSTEM.md).
 *
 * The contract, since July 26 2026: the ground is always PAPER, the accent
 * comes from harmony math off any hue on the wheel and rides that hue's own
 * chroma ceiling, headers stay MONO while two companion hues ride along for
 * nodes and modules, and contrast holds BY CONSTRUCTION — dark ink over the
 * SOLVED band, white over the solved --accent-strong and the candy CTA plate,
 * the deep companion readable as ink on cream, and the paper light enough
 * that body ink stays readable everywhere.
 *
 * Note the inversion in the first test: it used to assert that accents stayed
 * inside eleven curated arcs. That constraint is what flattened the deck (8
 * of 11 pairs in the purple→pink arc, because little else was legal), so the
 * guard now asserts the wheel is COVERED instead.
 *
 * The 300-roll seeded sweep is the guard that caught real failures — keep it.
 */

import { assert } from "./_assert.ts";
import {
  contrast,
  deriveStrong,
  generateThemeParts,
  HARMONIES,
  harmonyHues,
  hexToOklch,
  maxChroma,
  mixHex,
  NEON_CHROMA_CEILING,
  oklchToHex,
  SOFT_BLACK,
  SURFACE_CREAM,
  WARM_WHITE,
} from "../theme/randomTheme.ts";
import { SPEAKER_PALETTE } from "../theme/speakerColors.ts";

/** Deterministic LCG so the sweep is reproducible. */
function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const wrap = (h: number) => ((h % 360) + 360) % 360;

/** Circular hue distance in degrees. */
function hueDist(a: number, b: number): number {
  const d = Math.abs(wrap(a) - wrap(b));
  return Math.min(d, 360 - d);
}

Deno.test("the accent wheel is OPEN — rolls reach every hue family", () => {
  // July 26: green-family accents reopened. The old ban (yellow→teal, hues
  // 60–244) is what flattened the deck: 8 of 11 curated pairs landed in the
  // purple→pink arc because nothing else was legal. The guard now asserts the
  // OPPOSITE — that the wheel is genuinely covered — so a future narrowing
  // trips a test instead of quietly re-flattening the shuffle.
  const rand = seededRand(28);
  const buckets = new Set<number>();
  for (let i = 0; i < 300; i++) {
    const { hue } = generateThemeParts(rand);
    buckets.add(Math.floor(wrap(hue) / 30)); // twelve 30° buckets
  }
  assert(
    buckets.size >= 11,
    `accent hues only covered ${buckets.size}/12 of the wheel`,
  );
});

Deno.test("accents are NEON — every roll rides near its hue's chroma ceiling", () => {
  const rand = seededRand(505);
  for (let i = 0; i < 300; i++) {
    const { chroma, lightness, hue } = generateThemeParts(rand);
    // The usable band: below 0.67 an accent reads mid-tone/officey, above 0.90
    // it washes out. 0.67–0.90 stays airy and modern while giving cobalt and
    // violet real saturation & pop.
    assert(
      lightness >= 0.67 && lightness <= 0.90,
      `outside the usable band: L${lightness}`,
    );
    // Neon means riding the ceiling. maxChroma varies ~3x between hues, so
    // this is a RATIO test, not the old flat C >= 0.12 (which is what made
    // cobalt sulk while coral screamed).
    // Rides its hue's ceiling — UNLESS the global neon cap bites first. The
    // wheel is lopsided (magenta 0.315, cobalt ~0.19), so riding every hue's
    // own ceiling let fuchsia scream at 0.296 while the rest sat at 0.15-0.20.
    // The cap is what keeps every hue in one register.
    const ceiling = Math.min(
      maxChroma(lightness, wrap(hue)),
      NEON_CHROMA_CEILING,
    );
    assert(
      chroma >= ceiling * 0.85,
      `accent left its ceiling: C${chroma.toFixed(3)} vs ${
        ceiling.toFixed(3)
      } at h${wrap(hue).toFixed(0)}`,
    );
    assert(
      chroma <= NEON_CHROMA_CEILING + 0.005,
      `accent broke the neon cap: C${chroma.toFixed(3)}`,
    );
  }
});

Deno.test("the ground is LUSH PAPER — tinted, light, airy, never competing", () => {
  // Three proven ground families (peach, aqua, lavender) at very high L and
  // low C. The dice picks a family; the accent/band ride harmony math on top.
  const rand = seededRand(6161);
  for (let i = 0; i < 300; i++) {
    const { bgBase, theme } = generateThemeParts(rand);
    const [L, C] = hexToOklch(bgBase[0]);
    // Lush paper: tinted enough to have life, never enough to compete.
    // 🚨 These bounds are the anti-dimness guard, so they assert DELIVERED
    // chroma (post sRGB clamp), not what the generator asked for. The old
    // `C >= 0.005` passed on a ground with no visible colour at all and is
    // exactly why the "everything looks washed out" regression shipped twice.
    // Measured range at the current register: C 0.034-0.063, L 0.915-0.931.
    assert(C >= 0.03, `ground went dead: C${C.toFixed(3)}`);
    assert(C <= 0.09, `ground too saturated — it competes: C${C.toFixed(3)}`);
    // Upper L bound matters as much as the lower one: drift back toward
    // near-white silently strangles chroma through the gamut clamp.
    assert(L >= 0.89, `ground too dark: L${L.toFixed(3)}`);
    assert(L <= 0.95, `ground drifted back to near-white: L${L.toFixed(3)}`);
    // The floor is AIRY, not white, and it stays in the ground's own family.
    // It used to be a hardcoded #fff4e8, which bleached every roll to
    // near-white by mid-page and put a warm cream under cool families
    // (Aug 20 — this is the assertion that was holding the dimness in).
    const [floorL, floorC, floorH] = hexToOklch(bgBase[2]);
    const [skyL, , skyH] = hexToOklch(bgBase[0]);
    assert(floorL > skyL, `floor no longer lifts off the sky: L${floorL}`);
    assert(floorL <= 0.985, `floor washed out to white: L${floorL}`);
    assert(floorC >= 0.015, `floor went colourless: C${floorC.toFixed(3)}`);
    assert(
      hueDist(floorH, skyH) <= 30,
      `floor left the ground family: h${floorH} vs sky h${skyH}`,
    );
    assert(!!theme.cssVars?.["--gradient-bg"], "roll missing its gradient");
  }
});

Deno.test("the band stays VIVID — it never dilutes the offset into a pastel", () => {
  // THE bug this guards, and the reason the whole approach changed: pinning
  // every band to one lightness meant diluting deep hues with cream to reach
  // it. The band now keeps the OFFSET hue (not the accent) at its chroma
  // ceiling — the offset is what gives the palette tension.
  const rand = seededRand(8888);
  for (let i = 0; i < 300; i++) {
    const { theme, bandHue } = generateThemeParts(rand);
    const band = theme.cssVars?.["--header-band"] as string;
    assert(!!band?.startsWith("#"), "roll missing --header-band");
    const [bL, bC, bH] = hexToOklch(band);
    // Riding its own ceiling at its own lightness — the only honest measure of
    // "vivid", since maxChroma varies ~3x across the wheel.
    const ceiling = Math.min(maxChroma(bL, wrap(bandHue)), NEON_CHROMA_CEILING);
    assert(
      bC >= ceiling * 0.85,
      `band went pastel: C${bC.toFixed(3)} vs ceiling ${
        ceiling.toFixed(3)
      } (accent ${theme.accent})`,
    );
    // And it stayed the offset's own colour rather than drifting toward cream.
    assert(
      hueDist(bH, bandHue) < 12,
      `band drifted off-hue: ${bH.toFixed(0)} vs offset ${
        wrap(bandHue).toFixed(0)
      }`,
    );
  }
});

Deno.test("the solved band ink clears AA on every roll", () => {
  const rand = seededRand(31337);
  for (let i = 0; i < 300; i++) {
    const { theme } = generateThemeParts(rand);
    const band = theme.cssVars?.["--header-band"] as string;
    const ink = theme.cssVars?.["--header-band-ink"] as string;
    assert(!!ink?.startsWith("#"), "roll missing a solved --header-band-ink");
    const ratio = contrast(ink, band);
    assert(ratio >= 4.5, `band ink ${ratio.toFixed(2)} — ${ink} on ${band}`);
  }
});

Deno.test("the module header wash keeps dark ink above AA across every roll", () => {
  // Guard: the 32% header-band wash over --paper-cream (#fffdf5) must keep
  // both primary ink (#1f1c18) and secondary ink (#57514a) readable across every roll.
  const PAPER_CREAM = "#fffdf5";
  const PRIMARY_INK = "#1f1c18";
  const SECONDARY_INK = "#57514a";
  const rand = seededRand(31337);
  let worstPrimary = Infinity;
  let worstSecondary = Infinity;
  for (let i = 0; i < 300; i++) {
    const { theme } = generateThemeParts(rand);
    const band = theme.cssVars?.["--header-band"] as string;
    const wash = mixHex(band, PAPER_CREAM, 0.32);
    const cPrimary = contrast(PRIMARY_INK, wash);
    const cSecondary = contrast(SECONDARY_INK, wash);
    worstPrimary = Math.min(worstPrimary, cPrimary);
    worstSecondary = Math.min(worstSecondary, cSecondary);
    assert(
      cPrimary >= 4.5,
      `primary ink ${cPrimary.toFixed(2)}:1 on wash ${wash} (band ${band})`,
    );
    assert(
      cSecondary >= 4.5,
      `secondary ink ${cSecondary.toFixed(2)}:1 on wash ${wash} (band ${band})`,
    );
  }
  assert(
    worstPrimary >= 7.0,
    `worst primary ink contrast was ${
      worstPrimary.toFixed(2)
    }:1 (need AAA 7.0)`,
  );
  assert(
    worstSecondary >= 4.5,
    `worst secondary ink contrast was ${
      worstSecondary.toFixed(2)
    }:1 (need AA 4.5)`,
  );
});

Deno.test("every roll carries two companion hues for nodes and modules", () => {
  const rand = seededRand(1234);
  for (let i = 0; i < 300; i++) {
    const { theme, secondary, tertiary } = generateThemeParts(rand);
    assert(secondary.startsWith("#"), "roll missing a secondary hue");
    assert(tertiary.startsWith("#"), "roll missing a tertiary hue");
    assert(theme.cssVars?.["--accent-2"] === secondary, "--accent-2 mismatch");
    assert(theme.cssVars?.["--accent-3"] === tertiary, "--accent-3 mismatch");
  }
});

Deno.test("headers are MONO — rolls emit no supporting band hues", () => {
  const rand = seededRand(719);
  for (let i = 0; i < 300; i++) {
    const { theme } = generateThemeParts(rand);
    assert(
      theme.cssVars?.["--band-hue-b"] === undefined,
      "--band-hue-b has returned — headers are mono (July 20 ruling)",
    );
    assert(
      theme.cssVars?.["--band-hue-c"] === undefined,
      "--band-hue-c has returned — the carnival stays dead",
    );
  }
});

Deno.test("warm-black ink passes AA on the candy CTA plate for every roll", () => {
  // The candy plate (v3): bright accent fill, dark label. Dark plates with
  // light ink kept reading murky/garish; this pins the bright direction so no
  // roll's accent can dip the ink below AA.
  const rand = seededRand(4242);
  for (let i = 0; i < 300; i++) {
    const { theme } = generateThemeParts(rand);
    const plate = theme.cssVars?.["--cta-plate"] as string;
    const ratio = contrast(SOFT_BLACK, plate);
    assert(ratio >= 4.5, `ink/candy ${ratio.toFixed(2)} for ${plate}`);
  }
});

Deno.test("white on the solved --accent-strong passes AA for every roll", () => {
  const rand = seededRand(777);
  for (let i = 0; i < 300; i++) {
    const { theme } = generateThemeParts(rand);
    const strong = theme.cssVars?.["--accent-strong"] as string;
    assert(!!strong && strong.startsWith("#"), "roll missing --accent-strong");
    const ratio = contrast("#fffdf5", strong);
    assert(ratio >= 4.5, `warmwhite/strong ${ratio.toFixed(2)} for ${strong}`);
    // Ink and fill route through the same solved companion.
    assert(theme.cssVars?.["--accent-ink"] === strong, "ink != strong");
    assert(theme.cssVars?.["--accent-fill"] === strong, "fill != strong");
  }
});

Deno.test("NO MAROON: no roll ever produces a mid-dark warm ink", () => {
  // Maroon/brick/rust is a dark WARM hue that kept enough chroma to read as
  // a colour. Pablo's standing veto (Aug 17 2026). Deep warm inks are fine
  // when they are quiet enough to read as near-black ink instead.
  const rand = seededRand(31337);
  for (let i = 0; i < 400; i++) {
    const { theme } = generateThemeParts(rand);
    const strong = theme.cssVars?.["--accent-strong"] as string;
    const [L, C, H] = hexToOklch(strong);
    // The veto arc is red → rust → olive-mud (345°..130°). Vivid magenta
    // (<= 344°) and crisp emerald (>= 131°) stay allowed and vibrant.
    const warm = H >= 345 || H <= 130;
    const maroon = warm && C > 0.06 && L < 0.62;
    assert(
      !maroon,
      `maroon/mud ${strong} (L ${L.toFixed(2)} C ${C.toFixed(2)} H ${
        H.toFixed(0)
      })`,
    );
  }
});

Deno.test("the deep companion reads as ink on cream for every roll", () => {
  const rand = seededRand(41);
  for (let i = 0; i < 300; i++) {
    const { theme } = generateThemeParts(rand);
    const strong = theme.cssVars?.["--accent-strong"] as string;
    const ratio = contrast(strong, SURFACE_CREAM);
    assert(ratio >= 4.5, `strong/cream ${ratio.toFixed(2)} for ${strong}`);
  }
});

Deno.test("background family stays light — body ink readable everywhere", () => {
  const rand = seededRand(90210);
  for (let i = 0; i < 300; i++) {
    const { theme, bgWashes, bgBase } = generateThemeParts(rand);
    const baseSolid = theme.cssVars?.["--color-base-solid"] as string;
    // 5.5 floor: only footer/empty-state text sits directly on the bg, and
    // AA is 4.5 — this keeps a wide margin while letting the saturated
    // dusk/violet washes (lowest luminance per lightness) stay lush.
    for (const layer of [...bgWashes, ...bgBase, baseSolid]) {
      const ratio = contrast(theme.text, layer);
      assert(
        ratio >= 5.5,
        `ink/bg ${ratio.toFixed(2)} on ${layer} (accent ${theme.accent})`,
      );
    }
  }
});

Deno.test("the ground hue is never the accent's own hue", () => {
  // The paper still belongs to a different part of the wheel than the neon —
  // the harmony hands the base hue to the ground and a companion to the
  // accent, so the room and the pop never collapse into one note.
  const rand = seededRand(333);
  let collisions = 0;
  for (let i = 0; i < 300; i++) {
    const { bgHue, hue } = generateThemeParts(rand);
    if (hueDist(bgHue, hue) < 12) collisions++;
  }
  // Analogous rolls legitimately sit close; anything more is a bug.
  assert(
    collisions < 30,
    `${collisions}/300 rolls collapsed ground into accent`,
  );
});

Deno.test("every roll re-tints the app background gradient", () => {
  const a = generateThemeParts(seededRand(1));
  const b = generateThemeParts(seededRand(2));
  const ga = a.theme.cssVars?.["--gradient-bg"] as string;
  const gb = b.theme.cssVars?.["--gradient-bg"] as string;
  assert(!!ga && ga.includes("radial-gradient"), "roll missing bg mesh");
  assert(ga !== gb, "two different rolls produced the same background");
});

Deno.test("oklch round-trip sanity", () => {
  // Known anchor: DAYBREAK cobalt #4a7bc9 ≈ oklch(0.586 0.132 259.3)
  const [L, C, H] = hexToOklch("#4a7bc9");
  assert(Math.abs(L - 0.586) < 0.01, `L ${L}`);
  assert(Math.abs(C - 0.132) < 0.01, `C ${C}`);
  assert(Math.abs(H - 259.3) < 1, `H ${H}`);
  // Round trip lands on the same hex.
  assert(oklchToHex(L, C, H) === "#4a7bc9", oklchToHex(L, C, H));
  // Gamut clamp: an impossible chroma request degrades to a valid color at
  // the same hue/lightness instead of skewing.
  const clamped = oklchToHex(0.9, 0.4, 260);
  const [cl, , ch] = hexToOklch(clamped);
  assert(Math.abs(cl - 0.9) < 0.02, `clamped L drifted: ${cl}`);
  assert(Math.abs(ch - 260) < 3, `clamped hue drifted: ${ch}`);
});

// ===================================================================
// Sept 12, 2026 — three guards for bugs found by measuring, not reading.
// Each asserts a RELATIONSHIP, never a pinned hex (see the #fff4e8 lesson).
// ===================================================================

Deno.test("CTA plate hover deepens cleanly and clears AA on every roll", () => {
  // Rolls used to omit --cta-plate-hover, falling back to CSS's 80% mix with
  // pale cream — which washed buttons LIGHTER on hover on 75% of rolls.
  const rand = seededRand(9112);
  let worst = Infinity;
  for (let i = 0; i < 300; i++) {
    const { theme } = generateThemeParts(rand);
    const plate = theme.cssVars?.["--cta-plate"] as string;
    const hover = theme.cssVars?.["--cta-plate-hover"] as string;
    assert(!!hover?.startsWith("#"), "roll missing --cta-plate-hover");
    const [pL] = hexToOklch(plate);
    const [hL] = hexToOklch(hover);
    assert(
      hL <= pL + 0.005,
      `hover washed lighter than rest plate: ${plate} (L${
        pL.toFixed(2)
      }) -> ${hover} (L${hL.toFixed(2)})`,
    );
    const c = contrast(SOFT_BLACK, hover);
    worst = Math.min(worst, c);
    assert(
      c >= 4.5,
      `CTA hover ${hover} vs soft-black is ${c.toFixed(2)}:1 (need 4.5)`,
    );
  }
  assert(worst >= 4.5, `worst CTA hover contrast was ${worst.toFixed(2)}:1`);
});

Deno.test("fresh greens and hot pinks keep vibrant deep ink instead of espresso", () => {
  // Hot pink (Bubblegum H=2°, fuchsia H=348°) pivots into vibrant candy
  // magenta; lush emerald (H=150°) stays vibrant emerald — never mud/espresso.
  for (const hue of [342, 355, 2, 145, 155]) {
    const strong = deriveStrong(hue, 0.21);
    const [, C, H] = hexToOklch(strong);
    assert(
      C >= 0.11,
      `hue ${hue}° lost chroma to espresso: ${strong} (C=${C.toFixed(3)} H=${
        H.toFixed(0)
      })`,
    );
  }
});

Deno.test("no harmony collapses the accent and the band onto one hue", () => {
  // `complementary` returned [base, base+180, base+j(150,210)] while the
  // accent is H[1] and the band is H[2] — so the band was mathematically
  // GUARANTEED within 30 degrees of the accent, 100% of the time. The band is
  // supposed to be the offset; two near-identical hues on one card is a
  // stutter, not a duo.
  const rand = seededRand(4242);
  for (const [harmony] of HARMONIES) {
    let tightest = 360;
    for (let i = 0; i < 400; i++) {
      const base = rand() * 360;
      const H = harmonyHues(base, harmony, rand);
      const accent = wrap(H[1 % H.length]);
      const band = wrap(H[2 % H.length]);
      let d = Math.abs(accent - band);
      if (d > 180) d = 360 - d;
      tightest = Math.min(tightest, d);
    }
    assert(
      tightest >= 35,
      `harmony "${harmony}" put accent and band ${
        tightest.toFixed(1)
      }deg apart (need >= 35)`,
    );
  }
});

Deno.test("every speaker colour is legible as chip text and as a glyph", () => {
  // The palette is theme-independent, so these fail on EVERY roll or none.
  // At the old 80% mix all eight failed (3.42-4.36:1) at 12px/700, which is
  // under the large-text exemption. Mirrors static/styles.css
  // .action-person-chip and the @ sigil in ActionItemsCard.
  const CHIP_TEXT_MIX = 0.62;
  const CHIP_BG_MIX = 0.14;
  const GLYPH_MIX = 0.70;
  for (const person of SPEAKER_PALETTE) {
    const chipBg = mixHex(person, SURFACE_CREAM, CHIP_BG_MIX);
    const chipText = mixHex(person, SOFT_BLACK, CHIP_TEXT_MIX);
    const chipC = contrast(chipText, chipBg);
    assert(
      chipC >= 4.5,
      `chip text for ${person} is ${
        chipC.toFixed(2)
      }:1 on its own chip (need 4.5)`,
    );
    const glyphC = contrast(
      mixHex(person, SOFT_BLACK, GLYPH_MIX),
      SURFACE_CREAM,
    );
    assert(
      glyphC >= 4.5,
      `@ glyph for ${person} is ${glyphC.toFixed(2)}:1 on cream (need 4.5)`,
    );
  }
});

Deno.test("3-role color randomizer lock keeps warm constants, confident desk mat & distinct hues", () => {
  assert(
    SOFT_BLACK === "#1f1c18",
    `expected SOFT_BLACK #1f1c18, got ${SOFT_BLACK}`,
  );
  assert(
    WARM_WHITE === "#fffdf5",
    `expected WARM_WHITE #fffdf5, got ${WARM_WHITE}`,
  );
  const rand = seededRand(202612);
  for (let i = 0; i < 300; i++) {
    const { theme, bgHue, hue, bandHue } = generateThemeParts(rand);
    const baseSolid = theme.cssVars?.["--color-base-solid"] as string;
    assert(!!baseSolid?.startsWith("#"), "roll missing --color-base-solid");
    const [bL, bC] = hexToOklch(baseSolid);
    assert(
      bC >= 0.038,
      `desk mat baseSolid washed out: ${baseSolid} (C=${bC.toFixed(3)})`,
    );
    assert(
      bL <= 0.92,
      `desk mat baseSolid drifted near-white: ${baseSolid} (L=${
        bL.toFixed(3)
      })`,
    );
    assert(
      hueDist(bgHue, hue) >= 25,
      `desk hue ${bgHue.toFixed(0)} collapsed onto accent hue ${
        hue.toFixed(0)
      }`,
    );
    assert(
      hueDist(bgHue, bandHue) >= 25,
      `desk hue ${bgHue.toFixed(0)} collapsed onto header band hue ${
        bandHue.toFixed(0)
      }`,
    );
  }
});
