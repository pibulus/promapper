import { assert, assertEquals } from "./_assert.ts";
import {
  deterministicStickyTilt,
  nextFreshStickyColor,
  resolveStickyPalette,
  STICKY_PALETTES,
} from "../../utils/stickyPalette.ts";

Deno.test("resolveStickyPalette handles ids, peel hexes, legacy speaker vars, and topic hues", () => {
  assertEquals(resolveStickyPalette().id, "butter");
  assertEquals(resolveStickyPalette("mint").id, "mint");
  assertEquals(resolveStickyPalette("#F27FB2").id, "blush");
  assertEquals(resolveStickyPalette("#EEE4FF").id, "lilac");
  assertEquals(resolveStickyPalette("var(--speaker-0, #f03892)").id, "blush");
  assertEquals(resolveStickyPalette("var(--speaker-2, #e05614)").id, "peach");
  assertEquals(resolveStickyPalette("var(--speaker-3, #10a36e)").id, "mint");
  assertEquals(resolveStickyPalette("var(--speaker-1, #2f6bff)").id, "lilac");
  // Arbitrary topic hex maps to nearest peel color
  assertEquals(resolveStickyPalette("#22aa66").id, "mint");
  assertEquals(resolveStickyPalette("#ff8833").id, "peach");
  // All 5 swatches are valid hexes accepted by whiteboardScene SAFE_COLOR_RE
  for (const p of STICKY_PALETTES) {
    assert(/^#[0-9a-fA-F]{6}$/.test(p.paper));
    assert(/^#[0-9a-fA-F]{6}$/.test(p.header));
    assert(/^#[0-9a-fA-F]{6}$/.test(p.swatch));
  }
});

Deno.test("nextFreshStickyColor varies colors without repeating the previous sticky", () => {
  const first = nextFreshStickyColor([]);
  assertEquals(first, "butter");

  const second = nextFreshStickyColor(["butter"]);
  assert(second !== "butter");

  const afterAllFive = nextFreshStickyColor([
    "butter",
    "peach",
    "blush",
    "lilac",
    "mint",
  ]);
  assert(afterAllFive !== "mint");
});

Deno.test("deterministicStickyTilt stays stable and bounded within [-0.75, 0.75]", () => {
  const a = deterministicStickyTilt("note-main");
  const b = deterministicStickyTilt("note-main");
  assertEquals(a, b);
  for (const id of ["note-main", "n_1234abcd", "a", "sticky-99", "zzz"]) {
    const t = deterministicStickyTilt(id);
    assert(t >= -0.75 && t <= 0.75, `tilt ${t} out of range for ${id}`);
  }
});
