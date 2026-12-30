import { assert, assertEquals } from "./_assert.ts";
import {
  CLIENT_ONLY_CONVERSATION_KEYS,
  reconcileRoomUpdate,
  stripClientFields,
} from "../orchestration/room-reconcile.ts";
import { reconcileAppendResult } from "../orchestration/append-reconcile.ts";
import {
  processLiveText,
  processText,
} from "../orchestration/conversation-flow.ts";
import { sanitizeShareConversation } from "../realtime/shareProtocol.ts";
import { sanitizeConversationData } from "../../workers/collab/src/conversationProtocol.ts";
import {
  deleteConversation,
  getConversationList,
  loadConversation,
  normalizeStored,
  restoreConversation,
  saveConversation,
  toggleConversationStarred,
} from "../storage/localStorage.ts";
import { isProductionRuntime } from "../../services/http.ts";
import type { AIService } from "../ai/types.ts";
import type { ConversationData } from "../types/conversation-data.ts";

function makeConversation(
  overrides: Partial<ConversationData> = {},
): ConversationData {
  return {
    conversation: {
      id: "conv-1",
      title: "Studio Sync",
      source: "text",
      transcript: "Speaker1: Hello\nSpeaker2: Hi",
      created_at: "2026-12-30T00:00:00.000Z",
    },
    transcript: {
      text: "Speaker1: Hello\nSpeaker2: Hi",
      speakers: ["Speaker1", "Speaker2"],
    },
    nodes: [{ id: "n1", emoji: "🎸", label: "Rig", color: "#ff6b9d" }],
    edges: [],
    actionItems: [],
    statusUpdates: [],
    summary: "Short summary",
    ...overrides,
  };
}

Deno.test("stripClientFields omits all 8 client-only keys to prevent liveSync storms", () => {
  const full = makeConversation({
    whiteboardScene: '{"version":1,"elements":[]}',
    notes: "local note",
    noteTabs: [
      {
        id: "t1",
        title: "Scratch",
        content: "hi",
        updatedAt: "2026-12-30",
      },
    ],
    magpie: [
      {
        id: "m1",
        kind: "link",
        value: "https://example.com",
        name: "Ref",
        addedAt: "2026-12-30",
      },
    ],
    mapAnnotations: '{"version":1,"elements":[]}',
    detectiveSnapshots: [
      {
        id: "s1",
        name: "Case 1",
        scene: "{}",
        createdAt: "2026-12-30",
      },
    ],
    activeDetectiveSnapshotId: "s1",
    warnings: ["heads up"],
    mapLens: "decisions",
  });

  const stripped = stripClientFields(full) as unknown as Record<
    string,
    unknown
  >;
  for (const key of CLIENT_ONLY_CONVERSATION_KEYS) {
    assertEquals(stripped[key], undefined, `expected ${key} to be stripped`);
  }
  assertEquals(stripped.mapLens, "decisions");
});

Deno.test("mapLens survives share/worker sanitization, room reconcile, and append reconcile", () => {
  const lens = "decisions & owners";
  const conv = makeConversation({ mapLens: lens });

  const shareSanitized = sanitizeShareConversation(conv);
  const workerSanitized = sanitizeConversationData(conv);
  assertEquals(shareSanitized?.mapLens, lens);
  assertEquals(workerSanitized?.mapLens, lens);

  // Oversized mapLens gets clamped cleanly to 80 chars in both copies
  const longLens = "x".repeat(120);
  assertEquals(
    sanitizeShareConversation(makeConversation({ mapLens: longLens }))?.mapLens
      ?.length,
    80,
  );
  assertEquals(
    sanitizeConversationData(makeConversation({ mapLens: longLens }))?.mapLens
      ?.length,
    80,
  );

  // Room reconcile keeps mapLens without ping-ponging on noteTabs/Detective fields
  const base = makeConversation({ mapLens: lens });
  const mine = makeConversation({
    mapLens: lens,
    noteTabs: [
      { id: "t1", title: "Tab", content: "local", updatedAt: "2026-12-30" },
    ],
    mapAnnotations: '{"elements":[]}',
  });
  const theirs = makeConversation({
    summary: "Updated summary",
    mapLens: lens,
  });
  const mergedRoom = reconcileRoomUpdate(base, mine, theirs);
  assertEquals(mergedRoom.mapLens, lens);
  assertEquals(
    JSON.stringify(stripClientFields(mergedRoom)),
    JSON.stringify(stripClientFields(theirs)),
  );

  // Append reconcile preserves mapLens even when server append omits it
  const serverAppend = makeConversation({ summary: "Appended summary" });
  const mergedAppend = reconcileAppendResult(base, mine, serverAppend);
  assertEquals(mergedAppend.mapLens, lens);
});

Deno.test("processText and processLiveText derive speakers when input speakers is empty", async () => {
  let seenTextSpeakers: string[] = [];
  const fakeAi: AIService = {
    transcribeAudio: () => Promise.resolve({ text: "", speakers: [] }),
    extractTopics: () => Promise.resolve({ nodes: [], edges: [] }),
    extractActionItems: (_text, speakers) => {
      seenTextSpeakers = speakers;
      return Promise.resolve([]);
    },
    checkActionItemStatus: () => Promise.resolve([]),
    generateSummary: () => Promise.resolve("Summary"),
    generateTitle: () => Promise.resolve("Title"),
    generateMarkdown: () => Promise.resolve("# Doc"),
    chatText: () => Promise.resolve(""),
    chatMessages: () => Promise.resolve(""),
    chatStream: async function* () {},
  };

  const dialogue =
    "Speaker1: Let's ship the porch map.\nSpeaker2: Sounds good.";
  const textResult = await processText(fakeAi, dialogue, "conv-text", []);
  assertEquals(textResult.transcript.speakers, ["Speaker1", "Speaker2"]);
  assertEquals(seenTextSpeakers, ["Speaker1", "Speaker2"]);

  seenTextSpeakers = [];
  const liveResult = await processLiveText(
    fakeAi,
    dialogue,
    "conv-live",
    [],
    "Live Title",
  );
  assertEquals(liveResult.transcript.speakers, ["Speaker1", "Speaker2"]);
  assertEquals(seenTextSpeakers, ["Speaker1", "Speaker2"]);
});

Deno.test("localStorage cold-boot guards reject non-object JSON and never overwrite corrupt quarantine", () => {
  const store = new Map<string, string>();
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  Object.defineProperty(globalThis, "window", {
    value: globalThis,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    configurable: true,
    writable: true,
  });

  try {
    for (const badRaw of ["null", "[]", '"hello"', "42"]) {
      store.clear();
      store.set("project_mapper_conversations", badRaw);
      assertEquals(getConversationList(), []);
      // Quarantine holds: mutations refuse to clobber corrupt raw payload
      assertEquals(saveConversation(makeConversation()), false);
      assertEquals(toggleConversationStarred("conv-1").ok, false);
      assertEquals(deleteConversation("conv-1").ok, false);
      assertEquals(
        restoreConversation(normalizeStored({ id: "conv-1" } as never), []),
        false,
      );
      assertEquals(store.get("project_mapper_conversations"), badRaw);
    }

    // Object containing null / primitive record shapes never throws
    store.clear();
    store.set(
      "project_mapper_conversations",
      JSON.stringify({
        brokenNull: null,
        brokenPrim: { id: "brokenPrim", conversation: "oops", transcript: 42 },
      }),
    );
    const list = getConversationList();
    assertEquals(list.length, 1);
    assertEquals(list[0].id, "brokenPrim");
    const loaded = loadConversation("brokenPrim");
    assert(loaded !== null);
    assertEquals(loaded!.transcript.speakers, []);

    // Blocked storage (SecurityError) degrades cleanly instead of crashing boot
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: () => {
          throw new DOMException("Storage disabled", "SecurityError");
        },
        setItem: () => {
          throw new DOMException("Storage disabled", "SecurityError");
        },
        removeItem: () => {
          throw new DOMException("Storage disabled", "SecurityError");
        },
      },
      configurable: true,
      writable: true,
    });
    assertEquals(getConversationList(), []);
    assertEquals(loadConversation("conv-1"), null);
    assertEquals(saveConversation(makeConversation()), false);
  } finally {
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else delete (globalThis as Record<string, unknown>).window;
    if (prevLS) Object.defineProperty(globalThis, "localStorage", prevLS);
    else delete (globalThis as Record<string, unknown>).localStorage;
  }
});

Deno.test("isProductionRuntime honors both DENO_DEPLOYMENT_ID and DENO_ENV=production", () => {
  const prevDeploy = Deno.env.get("DENO_DEPLOYMENT_ID");
  const prevEnv = Deno.env.get("DENO_ENV");
  try {
    Deno.env.delete("DENO_DEPLOYMENT_ID");
    Deno.env.delete("DENO_ENV");
    assertEquals(isProductionRuntime(), false);

    Deno.env.set("DENO_ENV", "production");
    assertEquals(isProductionRuntime(), true);

    Deno.env.delete("DENO_ENV");
    Deno.env.set("DENO_DEPLOYMENT_ID", "dep-123");
    assertEquals(isProductionRuntime(), true);
  } finally {
    if (prevDeploy === undefined) Deno.env.delete("DENO_DEPLOYMENT_ID");
    else Deno.env.set("DENO_DEPLOYMENT_ID", prevDeploy);
    if (prevEnv === undefined) Deno.env.delete("DENO_ENV");
    else Deno.env.set("DENO_ENV", prevEnv);
  }
});
