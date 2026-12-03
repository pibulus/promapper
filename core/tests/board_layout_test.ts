/**
 * Board layout math — order merging + the card planning walk
 * (utils/boardLayout.ts, the pure half of the modular dashboard).
 * Heights/pillars are the grid's job (1:2:3 row units) — planCells only
 * orders cards and collapses the notes+takes pair.
 */

import { assertEquals } from "./_assert.ts";
import {
  type BoardSize,
  colSpanClassForCell,
  effectiveOrder,
  hasCardContent,
  mergeVisibleOrder,
  NEXT_SIZE,
  planCells,
  reorderIds,
  resolveGridDropTarget,
  resolveVisibleBoardIds,
  sortIdsByCssOrder,
} from "../../utils/boardLayout.ts";

const MODULE_SIZES: Record<string, BoardSize> = {
  notes: "small",
  ask: "small",
  takes: "medium",
  sound: "small",
};

/** Mirrors the island's sizeOf: canvas exempt, core defaults medium. */
const sizeOf = (id: string): BoardSize | undefined => {
  if (id === "canvas") return undefined;
  if (["transcript", "summary", "actions"].includes(id)) return "medium";
  return MODULE_SIZES[id];
};

/** Compact view of a cell plan for assertions. */
const shape = (visible: string[]) =>
  planCells(visible, sizeOf).map((c) => ({
    id: c.id,
    members: c.members,
    core: c.core,
    size: c.size,
  }));

const DEFAULTS = [
  "transcript",
  "summary",
  "actions",
  "canvas",
  "notes",
  "ask",
  "takes",
  "sound",
];

Deno.test("effectiveOrder: no save → the designed order", () => {
  assertEquals(effectiveOrder(null, DEFAULTS), DEFAULTS);
});

Deno.test("effectiveOrder: saved order wins, retired and duplicate ids drop, new ids join at the end", () => {
  const saved = ["canvas", "ghost-of-old-module", "transcript", "transcript"];
  assertEquals(effectiveOrder(saved, DEFAULTS), [
    "canvas",
    "transcript",
    "summary",
    "actions",
    "notes",
    "ask",
    "takes",
    "sound",
  ]);
});

Deno.test("mergeVisibleOrder: hidden ids keep their slot", () => {
  const full = ["a", "b", "hidden", "c"];
  assertEquals(mergeVisibleOrder(full, ["c", "a", "b"]), [
    "c",
    "a",
    "hidden",
    "b",
  ]);
});

Deno.test("drag round-trip: a card reorder writes back through mergeVisibleOrder", () => {
  // notes is switched off; the user drags summary behind canvas
  const full = ["transcript", "summary", "notes", "canvas"];
  const dragged = ["summary", "canvas", "transcript"];
  assertEquals(mergeVisibleOrder(full, dragged), [
    "summary",
    "canvas",
    "notes",
    "transcript",
  ]);
});

Deno.test("planCells: core cards and modules become flat cards in order", () => {
  assertEquals(shape(["transcript", "canvas", "sound"]), [
    { id: "transcript", members: ["transcript"], core: true, size: "medium" },
    { id: "canvas", members: ["canvas"], core: true, size: undefined },
    { id: "sound", members: ["sound"], core: false, size: "small" },
  ]);
});

Deno.test("planCells: notes+takes share one card, anchored at the first of the two", () => {
  assertEquals(shape(["takes", "ask", "notes"]), [
    {
      id: "takes+notes",
      members: ["takes", "notes"],
      core: false,
      size: "medium",
    },
    { id: "ask", members: ["ask"], core: false, size: "small" },
  ]);
});

Deno.test("planCells: the later pair member joins its anchor across a core card", () => {
  assertEquals(shape(["notes", "canvas", "takes", "ask"]), [
    {
      id: "notes+takes",
      members: ["notes", "takes"],
      core: false,
      size: "small",
    },
    { id: "canvas", members: ["canvas"], core: true, size: undefined },
    { id: "ask", members: ["ask"], core: false, size: "small" },
  ]);
});

Deno.test("planCells: solo notes (takes off) renders as its own card", () => {
  assertEquals(shape(["notes"]), [
    { id: "notes", members: ["notes"], core: false, size: "small" },
  ]);
});

Deno.test("NEXT_SIZE cycles small → medium → tall → small", () => {
  assertEquals(NEXT_SIZE.small, "medium");
  assertEquals(NEXT_SIZE.medium, "tall");
  assertEquals(NEXT_SIZE.tall, "small");
});

Deno.test("hasCardContent: detects populated vs empty core and optional cards", () => {
  const empty = {
    transcript: { text: "   " },
    summary: "No summary generated",
    actionItems: [],
    nodes: [],
    whiteboardScene: '{"elements":[{"id":"1","isDeleted":true}]}',
    notes: "  ",
    magpie: [],
  };
  assertEquals(hasCardContent("transcript", empty), false);
  assertEquals(hasCardContent("summary", empty), false);
  assertEquals(hasCardContent("actions", empty), false);
  assertEquals(hasCardContent("canvas", empty), false);
  assertEquals(hasCardContent("notes", empty), false);
  assertEquals(hasCardContent("magpie", empty), false);
  assertEquals(hasCardContent("takes", empty, 0), false);

  const rich = {
    transcript: { text: "Sheriff: Morning." },
    summary: "A brief update.",
    actionItems: [{ id: "a1" }],
    nodes: [],
    whiteboardScene: '{"elements":[{"id":"1","isDeleted":false}]}',
    notes: "Check the fence",
    magpie: [{ id: "m1" }],
  };
  assertEquals(hasCardContent("transcript", rich), true);
  assertEquals(hasCardContent("summary", rich), true);
  assertEquals(hasCardContent("actions", rich), true);
  assertEquals(hasCardContent("canvas", rich), true);
  assertEquals(hasCardContent("notes", rich), true);
  assertEquals(hasCardContent("magpie", rich), true);
  assertEquals(hasCardContent("takes", rich, 2), true);
});

Deno.test("resolveVisibleBoardIds: default dashboard shows only cards with content", () => {
  const partial = {
    transcript: { text: "We talked through the sprint." },
    summary: "Sprint recap.",
    actionItems: [],
    nodes: [{ id: "n1" }],
    notes: "Pinned note",
    magpie: [],
  };
  assertEquals(
    resolveVisibleBoardIds({
      fullOrder: DEFAULTS,
      data: partial,
      enabledModules: [],
    }),
    ["transcript", "summary", "canvas", "notes"],
  );
});

Deno.test("resolveVisibleBoardIds: dismissed content module hides, revealed empty core shows, blank falls back", () => {
  const partial = {
    transcript: { text: "Hello" },
    summary: "",
    actionItems: [],
    nodes: [],
    notes: "Keep me unless dismissed",
  };
  assertEquals(
    resolveVisibleBoardIds({
      fullOrder: DEFAULTS,
      data: partial,
      enabledModules: ["ask"],
      dismissedModules: ["notes"],
      revealedCoreIds: ["actions"],
    }),
    ["transcript", "actions", "ask"],
  );

  assertEquals(
    resolveVisibleBoardIds({
      fullOrder: DEFAULTS,
      data: {},
      enabledModules: [],
    }),
    ["transcript", "notes"],
  );
});

Deno.test("colSpanClassForCell: adapts 1-card, 2-card, and 3-card runs cleanly", () => {
  const oneAndOne = planCells(["transcript", "canvas", "notes"], sizeOf);
  assertEquals(
    colSpanClassForCell(oneAndOne, 0),
    "min-w-0 md:col-span-4 lg:col-span-6",
  );
  assertEquals(colSpanClassForCell(oneAndOne, 1), "w-full board-cell--canvas");
  assertEquals(
    colSpanClassForCell(oneAndOne, 2),
    "min-w-0 md:col-span-4 lg:col-span-6",
  );

  const twoAndThree = planCells(
    ["transcript", "summary", "canvas", "notes", "ask", "sound"],
    sizeOf,
  );
  assertEquals(
    colSpanClassForCell(twoAndThree, 0),
    "min-w-0 md:col-span-2 lg:col-span-3",
  );
  assertEquals(
    colSpanClassForCell(twoAndThree, 1),
    "min-w-0 md:col-span-2 lg:col-span-3",
  );
  assertEquals(
    colSpanClassForCell(twoAndThree, 3),
    "min-w-0 md:col-span-2 lg:col-span-2",
  );
  // Trailing card in a uniform-height odd run fills tablet's 2nd row cleanly
  // (md:col-span-4) while keeping desktop's 3-column rhythm (lg:col-span-2).
  assertEquals(
    colSpanClassForCell(twoAndThree, 5),
    "min-w-0 md:col-span-4 lg:col-span-2",
  );
});

Deno.test("colSpanClassForCell: mixed-size odd run stays half-width on tablet for dense masonry", () => {
  const mixedSizes: Record<string, BoardSize> = {
    transcript: "tall",
    summary: "small",
    actions: "medium",
  };
  const cells = planCells(
    ["transcript", "summary", "actions", "canvas"],
    (id) => (id === "canvas" ? undefined : mixedSizes[id]),
  );
  assertEquals(
    colSpanClassForCell(cells, 2),
    "min-w-0 md:col-span-2 lg:col-span-2",
  );
});

Deno.test("reorderIds: symmetric forward/backward moves and clamping", () => {
  assertEquals(reorderIds(["a", "b", "c"], "a", 1), ["b", "a", "c"]);
  assertEquals(reorderIds(["a", "b", "c"], "c", 1), ["a", "c", "b"]);
  assertEquals(reorderIds(["a", "b"], "a", 1), ["b", "a"]);
  assertEquals(reorderIds(["a", "b", "c"], "a", 0), null);
  assertEquals(reorderIds(["a", "b", "c"], "missing", 1), null);
  assertEquals(reorderIds(["a", "b", "c"], "a", 99), ["b", "c", "a"]);
});

Deno.test("resolveGridDropTarget: forward adjacent, backward adjacent, 2-card, and bounds", () => {
  const three = ["transcript", "summary", "actions"];
  const boxesExcludingFirst = [
    { id: "summary", left: 400, right: 780, top: 100, bottom: 460 },
    { id: "actions", left: 800, right: 1180, top: 100, bottom: 460 },
  ];
  // Dragging index 0 onto index 1 resolves to full index 1 (NOT 0!)
  assertEquals(
    resolveGridDropTarget(three, "transcript", boxesExcludingFirst, 550, 250),
    { targetIndex: 1, targetId: "summary" },
  );
  // Dragging index 0 onto index 2 resolves to full index 2
  assertEquals(
    resolveGridDropTarget(three, "transcript", boxesExcludingFirst, 950, 250),
    { targetIndex: 2, targetId: "actions" },
  );
  // 2-card board: dragging card 0 onto card 1 swaps immediately
  assertEquals(
    resolveGridDropTarget(
      ["transcript", "summary"],
      "transcript",
      [{ id: "summary", left: 400, right: 780, top: 100, bottom: 460 }],
      550,
      250,
    ),
    { targetIndex: 1, targetId: "summary" },
  );
  // Backward swap: dragging index 2 onto index 1 resolves to 1
  assertEquals(
    resolveGridDropTarget(
      three,
      "actions",
      [
        { id: "transcript", left: 0, right: 380, top: 100, bottom: 460 },
        { id: "summary", left: 400, right: 780, top: 100, bottom: 460 },
      ],
      550,
      250,
    ),
    { targetIndex: 1, targetId: "summary" },
  );
  // Above all cards -> index 0; below all cards -> last index; gap -> null
  assertEquals(
    resolveGridDropTarget(three, "actions", boxesExcludingFirst, 550, 40),
    { targetIndex: 0, targetId: null },
  );
  assertEquals(
    resolveGridDropTarget(three, "transcript", boxesExcludingFirst, 550, 600),
    { targetIndex: 2, targetId: null },
  );
  assertEquals(
    resolveGridDropTarget(three, "transcript", boxesExcludingFirst, 790, 250),
    null,
  );
  // 1px edge graze inside outer inset stays inert (prevents premature twitch)
  assertEquals(
    resolveGridDropTarget(three, "transcript", boxesExcludingFirst, 405, 250),
    null,
  );
  // Open space past the rightmost card on a partial bottom row resolves cleanly
  assertEquals(
    resolveGridDropTarget(
      ["transcript", "summary", "actions", "notes"],
      "transcript",
      [
        { id: "summary", left: 0, right: 380, top: 100, bottom: 460 },
        { id: "actions", left: 400, right: 780, top: 100, bottom: 460 },
        { id: "notes", left: 0, right: 380, top: 480, bottom: 660 },
      ],
      620,
      560,
    ),
    { targetIndex: 3, targetId: null },
  );
});

Deno.test("sortIdsByCssOrder: resolves mobile Actions-first CSS order stably", () => {
  assertEquals(
    sortIdsByCssOrder([
      { id: "transcript", cssOrder: 3 },
      { id: "summary", cssOrder: 2 },
      { id: "actions", cssOrder: 1 },
      { id: "canvas", cssOrder: 4 },
      { id: "notes", cssOrder: 6 },
      { id: "ask", cssOrder: 6 },
    ]),
    ["actions", "summary", "transcript", "canvas", "notes", "ask"],
  );
});

Deno.test("hasCardContent: recognizes canonical text and legacy raw_text transcript fields", () => {
  assertEquals(
    hasCardContent("transcript", { transcript: { text: "Hello world" } }),
    true,
  );
  assertEquals(
    hasCardContent("transcript", { transcript: { raw_text: "Legacy hello" } }),
    true,
  );
  assertEquals(
    hasCardContent("transcript", { transcript: { text: "   " } }),
    false,
  );
});
