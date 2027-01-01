import { assertEquals } from "$std/assert/mod.ts";
import { planEviction } from "../storage/recordingsDB.ts";

const MB = 1024 * 1024;

function meta(id: string, bytes: number, day: number, mapped = true) {
  return {
    id,
    bytes,
    createdAt: `2026-07-${String(day).padStart(2, "0")}`,
    mapped,
  };
}

Deno.test("under both caps evicts nothing", () => {
  const metas = [meta("a", 1 * MB, 1), meta("b", 2 * MB, 2)];
  assertEquals(planEviction(metas, { maxBytes: 10 * MB, maxCount: 10 }), []);
});

Deno.test("over count drops the oldest first", () => {
  const metas = [meta("new", 1, 3), meta("oldest", 1, 1), meta("mid", 1, 2)];
  assertEquals(
    planEviction(metas, { maxBytes: 100 * MB, maxCount: 2 }),
    ["oldest"],
  );
});

Deno.test("over bytes drops oldest until under budget", () => {
  const metas = [
    meta("a", 5 * MB, 1),
    meta("b", 5 * MB, 2),
    meta("c", 5 * MB, 3),
  ];
  // Budget 9MB: must drop a (10 left → still over? 10 > 9 → drop b too → 5 ok)
  assertEquals(
    planEviction(metas, { maxBytes: 9 * MB, maxCount: 10 }),
    ["a", "b"],
  );
});

Deno.test("both caps interact — keeps newest survivors", () => {
  const metas = [
    meta("d", 1 * MB, 4),
    meta("a", 8 * MB, 1),
    meta("c", 1 * MB, 3),
    meta("b", 8 * MB, 2),
  ];
  // maxCount 3 forces dropping a; bytes then 10MB ≤ 12MB budget → done.
  assertEquals(
    planEviction(metas, { maxBytes: 12 * MB, maxCount: 3 }),
    ["a"],
  );
});

Deno.test("empty input is a no-op", () => {
  assertEquals(planEviction([], { maxBytes: 1, maxCount: 0 }), []);
});

Deno.test("mapped takes are evicted before unmapped ones, even when newer", () => {
  // "stray" is the OLDEST but has no receipt: it's audio the map never
  // absorbed, and the unmapped-takes nudge is the only way back to it.
  const metas = [
    { ...meta("stray", 1 * MB, 1, false) },
    { ...meta("mapped-old", 1 * MB, 2, true) },
    { ...meta("mapped-new", 1 * MB, 3, true) },
  ];
  assertEquals(
    planEviction(metas, { maxBytes: 100 * MB, maxCount: 1 }),
    ["mapped-old", "mapped-new"],
  );
});

Deno.test("all-unmapped never evicts automatically — over capacity instead", async () => {
  const { planEvictionDetailed } = await import("../storage/recordingsDB.ts");
  const metas = [
    meta("a", 1 * MB, 1, false),
    meta("b", 1 * MB, 2, false),
  ];
  const caps = { maxBytes: 100 * MB, maxCount: 1 };
  assertEquals(planEviction(metas, caps), []);
  assertEquals(planEvictionDetailed(metas, caps).overCapacity, true);
});

Deno.test("101 unmapped takes under the count cap drop nothing", async () => {
  const { planEvictionDetailed } = await import("../storage/recordingsDB.ts");
  const metas = Array.from(
    { length: 101 },
    (_, i) => meta(String(i), 5000, 1, false),
  );
  // oldest should be row 0 if it ever dropped
  const plan = planEvictionDetailed(metas, {
    maxBytes: 200 * MB,
    maxCount: 100,
  });
  assertEquals(plan.drop, []);
  assertEquals(plan.overCapacity, true);
});
