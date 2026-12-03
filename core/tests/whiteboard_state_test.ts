import { assert, assertEquals } from "./_assert.ts";
import { sharedWhiteboardAppState } from "../realtime/whiteboardState.ts";
import {
  buildTopicNotes,
  mergeWhiteboardScenes,
  parseSketchElements,
  sanitizeWhiteboardScene,
  simplifyPoints,
} from "../realtime/whiteboardScene.ts";
import { sanitizeShareConversation } from "../realtime/shareProtocol.ts";

Deno.test("whiteboard JSON carries paper colour without collaborator or viewport state", () => {
  const local = {
    viewBackgroundColor: "#ffffff",
    collaborators: new Map([["peer", { name: "Mae" }]]),
    scrollX: 20,
    zoom: { value: 2 },
  };
  const wire = JSON.parse(JSON.stringify(sharedWhiteboardAppState(local)));
  assertEquals(wire, { viewBackgroundColor: "#ffffff" });
  assertEquals(sharedWhiteboardAppState({ ...wire, collaborators: {} }), wire);
});

Deno.test("two canvases keep independent strokes and deletion tombstones", () => {
  const original = JSON.stringify({
    elements: [{ id: "a", version: 1, type: "rectangle" }],
    appState: { collaborators: {}, viewBackgroundColor: "#ffffff" },
  });
  const fromA = JSON.stringify({
    elements: [
      { id: "a", version: 1, type: "rectangle" },
      { id: "b", version: 1, type: "ellipse" },
    ],
    appState: { collaborators: {}, scrollX: 100 },
  });
  const fromB = JSON.stringify({
    elements: [
      { id: "a", version: 1, type: "rectangle" },
      { id: "c", version: 1, type: "arrow" },
    ],
    appState: { collaborators: {}, scrollX: -100 },
  });
  const afterA = mergeWhiteboardScenes(original, fromA)!;
  const both = JSON.parse(mergeWhiteboardScenes(afterA, fromB)!);
  assertEquals(both.elements.map((element: { id: string }) => element.id), [
    "a",
    "b",
    "c",
  ]);
  assertEquals(both.appState, { viewBackgroundColor: "#ffffff" });

  const deleted = JSON.stringify({
    elements: [{ id: "a", version: 2, isDeleted: true }],
  });
  const afterDelete = JSON.parse(
    mergeWhiteboardScenes(JSON.stringify(both), deleted)!,
  );
  assertEquals(afterDelete.elements[0].isDeleted, true);
});

Deno.test("simplifyPoints drops collinear samples and quantizes to 0.5px", () => {
  const line: Array<[number, number]> = [
    [10.12, 20.11],
    [20.04, 20.09],
    [30.22, 20.12],
    [40.26, 20.14],
  ];
  assertEquals(simplifyPoints(line), [[10, 20], [40.5, 20]]);
  assertEquals(simplifyPoints([[12.34, 44.78]]), [[12.5, 45]]);
});

Deno.test("sanitizeWhiteboardScene validates elements, drops empty, and strips junk", () => {
  assertEquals(
    sanitizeWhiteboardScene(
      JSON.stringify({ elements: [{ id: "1", version: 2, isDeleted: true }] }),
    ),
    undefined,
  );
  const valid = sanitizeWhiteboardScene(JSON.stringify({
    elements: [
      {
        id: "s1",
        version: 1,
        type: "stroke",
        tool: "pen",
        color: "#1f1c18",
        size: 3,
        points: [[10, 20], [30, 40]],
        evil: "<script>",
      },
    ],
    appState: { viewBackgroundColor: "#fffdf5", scrollX: 99 },
  }));
  assert(
    typeof valid === "string" && !valid.includes("evil") &&
      !valid.includes("scrollX"),
  );
});

Deno.test("parseSketchElements converts legacy Excalidraw shapes cleanly", () => {
  const legacy = JSON.stringify({
    elements: [
      {
        id: "old1",
        version: 1,
        type: "freedraw",
        x: 100,
        y: 50,
        strokeColor: "#000000",
        strokeWidth: 2,
        points: [[0, 0], [10, 15]],
      },
      {
        id: "old2",
        version: 1,
        type: "rectangle",
        x: 20,
        y: 30,
        strokeColor: "#5b8def",
        label: { text: "Legacy Box" },
      },
    ],
  });
  const parsed = parseSketchElements(legacy);
  assertEquals(parsed.length, 2);
  assertEquals(parsed[0], {
    id: "old1",
    version: 1,
    type: "stroke",
    tool: "pen",
    color: "#1f1c18",
    size: 2,
    points: [[100, 50], [110, 65]],
  });
  assertEquals(parsed[1], {
    id: "old2",
    version: 1,
    type: "note",
    x: 20,
    y: 30,
    text: "Legacy Box",
    color: "#5b8def",
  });
});

Deno.test("buildTopicNotes avoids active duplicates and bumps versions past tombstones", () => {
  const existing = [
    {
      id: "topic_t1",
      version: 1,
      type: "note" as const,
      x: 36,
      y: 36,
      text: "Audio",
    },
    { id: "topic_t2", version: 3, isDeleted: true as const },
  ];
  const added = buildTopicNotes([
    { id: "t1", label: "Audio", emoji: "🎙️" },
    { id: "t2", label: "Budget", emoji: "💰", color: "#5b8def" },
  ], existing);
  assertEquals(added.length, 1);
  assertEquals(added[0].id, "topic_t2");
  assertEquals(added[0].version, 4);
  assertEquals(added[0].emoji, "💰");
});

Deno.test("sanitizeShareConversation carries non-empty sketch and omits empty sketch", () => {
  const base = {
    conversation: {
      id: "c1",
      title: "Demo",
      source: "text",
      transcript: "hello",
    },
    transcript: { text: "hello", speakers: [] },
    nodes: [],
    edges: [],
    actionItems: [],
    statusUpdates: [],
  };
  const withoutSketch = sanitizeShareConversation({
    ...base,
    whiteboardScene: JSON.stringify({ elements: [] }),
  });
  assertEquals("whiteboardScene" in (withoutSketch as object), false);

  const withSketch = sanitizeShareConversation({
    ...base,
    whiteboardScene: JSON.stringify({
      elements: [{
        id: "n1",
        version: 1,
        type: "note",
        x: 40,
        y: 40,
        text: "Sketch note",
      }],
    }),
  });
  assert(
    typeof withSketch?.whiteboardScene === "string" &&
      withSketch.whiteboardScene.includes("Sketch note"),
  );
});

Deno.test("sanitizeWhiteboardScene strips deleted tombstones from read-only snapshots", () => {
  const raw = JSON.stringify({
    elements: [
      {
        id: "s1",
        version: 1,
        type: "stroke",
        tool: "pen",
        color: "#1f1c18",
        size: 2.5,
        points: [[10, 10], [40, 20]],
      },
      { id: "d1", version: 2, isDeleted: true },
      { id: "d2", version: 3, isDeleted: true },
    ],
    appState: { viewBackgroundColor: "#fffdf5" },
  });
  const sanitized = sanitizeWhiteboardScene(raw);
  assert(typeof sanitized === "string");
  const parsed = JSON.parse(sanitized);
  assertEquals(parsed.elements.length, 1);
  assertEquals(parsed.elements[0].id, "s1");
});

Deno.test("mergeWhiteboardScenes caps tombstones cleanly above 2500 elements", () => {
  const active = {
    id: "live1",
    version: 1,
    type: "stroke",
    tool: "pen",
    color: "#1f1c18",
    size: 2.5,
    points: [[0, 0], [10, 10]],
  };
  const tombstones = Array.from({ length: 2550 }, (_, i) => ({
    id: `t_${i}`,
    version: i + 1,
    isDeleted: true,
  }));
  const merged = mergeWhiteboardScenes(
    null,
    JSON.stringify({ elements: [active, ...tombstones] }),
  );
  assert(typeof merged === "string");
  const parsed = JSON.parse(merged);
  assertEquals(parsed.elements.length, 2500);
  assert(parsed.elements.some((el: { id: string }) => el.id === "live1"));
});
