import { assertEquals } from "./_assert.ts";
import {
  addActionItem,
  addEdge,
  addTopic,
  clearCompletedActionItems,
  completeAllActionItems,
  deleteEdge,
  deleteTopic,
  MAX_LABEL_LENGTH,
  mergeTopics,
  persistTopicPositions,
  renameSpeaker,
  renameTopic,
  toggleActionItemStatus,
  updateActionItems,
  updateEdge,
  updateTopicEmoji,
} from "../orchestration/conversation-ops.ts";
import type { ConversationData } from "../types/conversation-data.ts";

function graphData(): ConversationData {
  return {
    conversation: { id: "c1", source: "text", transcript: "" },
    transcript: { text: "", speakers: [] },
    nodes: [
      { id: "budget", label: "Budget", emoji: "💰", color: "#aaaaaa" },
      { id: "timeline", label: "Timeline", emoji: "📅", color: "#bbbbbb" },
      { id: "risk", label: "Risk", emoji: "⚠️", color: "#cccccc" },
    ],
    edges: [
      {
        id: "e1",
        source_topic_id: "budget",
        target_topic_id: "timeline",
        color: "#888888",
      },
      {
        id: "e2",
        source_topic_id: "timeline",
        target_topic_id: "risk",
        color: "#999999",
      },
    ],
    actionItems: [],
    statusUpdates: [],
  };
}

function baseData(): ConversationData {
  return {
    conversation: {
      id: "c1",
      source: "text",
      transcript: "Alice: hi\nBob: hello\nAlice: bye",
    },
    transcript: {
      text: "Alice: hi\nBob: hello\nAlice: bye",
      speakers: ["Alice", "Bob"],
    },
    nodes: [],
    edges: [],
    actionItems: [
      {
        id: "a1",
        conversation_id: "c1",
        description: "Ship it",
        assignee: null,
        due_date: null,
        status: "pending",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
    ],
    statusUpdates: [],
  };
}

Deno.test("updateActionItems replaces the list immutably", () => {
  const data = baseData();
  const next = updateActionItems(data, []);
  assertEquals(next.actionItems.length, 0);
  assertEquals(data.actionItems.length, 1); // original untouched
  assertEquals(next.conversation, data.conversation); // other fields preserved
});

Deno.test("toggleActionItemStatus flips status and stamps updated_at", () => {
  const data = baseData();
  const now = "2026-06-21T12:00:00.000Z";
  const next = toggleActionItemStatus(data, "a1", now);
  assertEquals(next.actionItems[0].status, "completed");
  assertEquals(next.actionItems[0].updated_at, now);
  assertEquals(data.actionItems[0].status, "pending"); // original untouched
  // toggling again returns to pending
  assertEquals(
    toggleActionItemStatus(next, "a1", now).actionItems[0].status,
    "pending",
  );
});

Deno.test("toggleActionItemStatus clears ai_checked/checked_reason on manual toggle", () => {
  const data = baseData();
  // Simulate an item the AI auto-completed in a prior append.
  data.actionItems[0] = {
    ...data.actionItems[0],
    status: "completed",
    ai_checked: true,
    checked_reason: "The recording said it was shipped.",
  } as typeof data.actionItems[0];

  const next = toggleActionItemStatus(data, "a1", "2026-06-21T12:00:00.000Z");
  const item = next.actionItems[0] as typeof next.actionItems[0] & {
    ai_checked?: boolean;
    checked_reason?: string;
  };
  // Manual override flips status AND strips the AI markers so a later append's
  // status reconciliation can't re-flip it back to completed.
  assertEquals(item.status, "pending");
  assertEquals(item.ai_checked, undefined);
  assertEquals(item.checked_reason, undefined);
});

Deno.test("completeAllActionItems completes pending only, stamps + strips AI flags", () => {
  type Flagged = ConversationData["actionItems"][number] & {
    ai_checked?: boolean;
    checked_reason?: string;
  };
  const now = "2026-07-09T00:00:00.000Z";
  const items: Flagged[] = [
    { ...baseData().actionItems[0], id: "p1" },
    {
      ...baseData().actionItems[0],
      id: "p2",
      ai_checked: true,
      checked_reason: "heard it was underway",
    },
    {
      ...baseData().actionItems[0],
      id: "d1",
      status: "completed",
      ai_checked: true,
      checked_reason: "the frogs confirmed",
      updated_at: "2026-01-05T00:00:00.000Z",
    },
  ];
  const next = completeAllActionItems(items, now) as Flagged[];
  // Pending items: completed, stamped, AI flags stripped (a human bulk-complete
  // must not wear the "AI checked this off" chip).
  assertEquals(next[0].status, "completed");
  assertEquals(next[0].updated_at, now);
  assertEquals(next[1].ai_checked, undefined);
  assertEquals(next[1].checked_reason, undefined);
  // Already-completed item untouched — its AI attribution survives.
  assertEquals(next[2].ai_checked, true);
  assertEquals(next[2].updated_at, "2026-01-05T00:00:00.000Z");
  assertEquals(items[0].status, "pending"); // input untouched
});

Deno.test("clearCompletedActionItems drops completed, keeps pending", () => {
  const items = [
    { ...baseData().actionItems[0], id: "p1" },
    { ...baseData().actionItems[0], id: "d1", status: "completed" as const },
  ];
  const next = clearCompletedActionItems(items);
  assertEquals(next.map((i) => i.id), ["p1"]);
  assertEquals(items.length, 2); // input untouched
});

Deno.test("toggleActionItemStatus ignores unknown ids", () => {
  const data = baseData();
  const next = toggleActionItemStatus(data, "ghost", "now");
  assertEquals(next.actionItems[0].status, "pending");
});

Deno.test("renameSpeaker rewrites transcript, conversation copy, and speakers", () => {
  const data = baseData();
  const next = renameSpeaker(data, "Alice", "Alicia");
  assertEquals(next.transcript.text, "Alicia: hi\nBob: hello\nAlicia: bye");
  assertEquals(
    next.conversation.transcript,
    "Alicia: hi\nBob: hello\nAlicia: bye",
  );
  assertEquals(next.transcript.speakers, ["Alicia", "Bob"]);
  // original untouched
  assertEquals(data.transcript.speakers, ["Alice", "Bob"]);
});

Deno.test("renameSpeaker is a no-op for empty/identical names", () => {
  const data = baseData();
  assertEquals(renameSpeaker(data, "Alice", "Alice"), data);
  assertEquals(renameSpeaker(data, "Alice", "  "), data);
  assertEquals(renameSpeaker(data, "", "X"), data);
});

Deno.test("renameSpeaker dedupes when renaming onto an existing speaker", () => {
  const data = baseData();
  const next = renameSpeaker(data, "Bob", "Alice");
  assertEquals(next.transcript.speakers, ["Alice"]);
});

Deno.test("renameSpeaker escapes regex-special characters in the old name", () => {
  const data = baseData();
  data.transcript.text = "A.B: hi\nAXB: no";
  data.conversation.transcript = "A.B: hi\nAXB: no";
  data.transcript.speakers = ["A.B", "AXB"];
  const next = renameSpeaker(data, "A.B", "Friend");
  // only the literal "A.B:" prefix is rewritten, not "AXB:" (proves escaping)
  assertEquals(next.transcript.text, "Friend: hi\nAXB: no");
});

Deno.test("renameSpeaker syncs action item assignees and summary mentions", () => {
  const data = baseData();
  data.actionItems = [
    {
      ...data.actionItems[0],
      id: "a1",
      assignee: "Alice",
      description: "Review docs",
    },
    {
      ...data.actionItems[0],
      id: "a2",
      assignee: "Bob",
      description: "Ship it",
    },
    {
      ...data.actionItems[0],
      id: "a3",
      assignee: null,
      description: "Test",
    },
  ];
  data.summary =
    "Alice proposed the timeline. Bob suggested Alice review the budget first.";

  const next = renameSpeaker(data, "Alice", "Alicia");

  // Transcript synced (already tested above)
  assertEquals(next.transcript.speakers, ["Alicia", "Bob"]);

  // Action items: assignee "Alice" → "Alicia", others untouched
  assertEquals(next.actionItems[0].assignee, "Alicia");
  assertEquals(next.actionItems[1].assignee, "Bob");
  assertEquals(next.actionItems[2].assignee, null);

  // Summary: "Alice" → "Alicia" at word boundaries (twice)
  assertEquals(
    next.summary,
    "Alicia proposed the timeline. Bob suggested Alicia review the budget first.",
  );

  // Original untouched
  assertEquals(data.actionItems[0].assignee, "Alice");
  assertEquals(data.summary?.includes("Alice"), true);
});

Deno.test("renameSpeaker uses word boundaries for summary (no partial matches)", () => {
  const data = baseData();
  data.summary = "Bob and Bobby discussed the timeline.";
  const next = renameSpeaker(data, "Bob", "Robert");
  // "Bob" → "Robert", "Bobby" stays "Bobby" (word boundary)
  assertEquals(next.summary, "Robert and Bobby discussed the timeline.");
});

// ===================================================================
// topic graph ops
// ===================================================================

Deno.test("mergeTopics removes source, rewires edges, preserves edge fields", () => {
  const data = graphData();
  // merge budget -> timeline; edge budget->timeline becomes a self-loop (dropped)
  const next = mergeTopics(data, "budget", "timeline");
  assertEquals(next.nodes.map((n) => n.id), ["timeline", "risk"]);
  // only timeline->risk survives (budget->timeline self-looped after rewire)
  assertEquals(next.edges.length, 1);
  assertEquals(next.edges[0].id, "e2"); // original edge field preserved
  assertEquals(next.edges[0].source_topic_id, "timeline");
});

Deno.test("mergeTopics rewires a far edge onto the target without dupes", () => {
  const data = graphData();
  // merge risk -> budget: edge timeline->risk becomes timeline->budget
  const next = mergeTopics(data, "risk", "budget");
  assertEquals(next.nodes.map((n) => n.id).sort(), ["budget", "timeline"]);
  const keys = next.edges.map((e) =>
    `${e.source_topic_id}->${e.target_topic_id}`
  ).sort();
  assertEquals(keys, ["budget->timeline", "timeline->budget"]);
});

Deno.test("mergeTopics is a no-op for same/unknown ids", () => {
  const data = graphData();
  assertEquals(mergeTopics(data, "budget", "budget"), data);
  assertEquals(mergeTopics(data, "budget", "ghost"), data);
});

Deno.test("renameTopic updates label by id, no-op when unchanged/empty", () => {
  const data = graphData();
  const next = renameTopic(data, "budget", "Q4 Budget");
  assertEquals(next.nodes.find((n) => n.id === "budget")?.label, "Q4 Budget");
  assertEquals(renameTopic(data, "budget", "  "), data);
  assertEquals(renameTopic(data, "budget", "Budget"), data);
});

Deno.test("renameTopic clamps a runaway label to MAX_LABEL_LENGTH", () => {
  const data = graphData();
  // A whole rambling sentence pasted as a label would otherwise spill off the
  // canvas and break fit-to-view.
  const rant =
    "the snails have unionised and are demanding better lettuce by friday or else";
  const next = renameTopic(data, "budget", rant);
  const label = next.nodes.find((n) => n.id === "budget")?.label ?? "";
  assertEquals(label.length, MAX_LABEL_LENGTH);
  assertEquals(label, rant.slice(0, MAX_LABEL_LENGTH));
});

Deno.test("deleteTopic removes node and its edges", () => {
  const data = graphData();
  const next = deleteTopic(data, "timeline");
  assertEquals(next.nodes.map((n) => n.id), ["budget", "risk"]);
  // both edges touched timeline -> both gone
  assertEquals(next.edges.length, 0);
});

Deno.test("deleteEdge severs one connection, keeps both topics", () => {
  const data = graphData();
  // Remove the budget<->timeline link; both nodes stay, only that edge goes.
  const next = deleteEdge(data, "budget", "timeline");
  assertEquals(next.nodes.length, data.nodes.length); // topics untouched
  assertEquals(next.edges.map((e) => e.id), ["e2"]); // only timeline<->risk left
});

Deno.test("deleteEdge is order-independent and a no-op for unknown pairs", () => {
  const data = graphData();
  // Reversed order still matches the same edge.
  assertEquals(deleteEdge(data, "timeline", "budget").edges.length, 1);
  // A pair with no edge between them leaves the graph unchanged.
  assertEquals(deleteEdge(data, "budget", "risk"), data);
});

Deno.test("persistTopicPositions writes finite positions, ignores bad ones", () => {
  const data = graphData();
  const next = persistTopicPositions(data, {
    budget: { x: 10, y: 20 },
    risk: { x: NaN, y: 5 }, // ignored
  });
  assertEquals(next.nodes.find((n) => n.id === "budget")?.position, {
    x: 10,
    y: 20,
  });
  assertEquals(next.nodes.find((n) => n.id === "risk")?.position, undefined);
});

Deno.test("addTopic appends a node with a stable id and defaults", () => {
  const { data, id } = addTopic(graphData(), { label: "Moths" });
  assertEquals(typeof id, "string");
  assertEquals(data.nodes.length, 4);
  const added = data.nodes.find((n) => n.id === id);
  assertEquals(added?.label, "Moths");
  assertEquals(added?.emoji, "✨"); // default
  assertEquals(added?.color, "#E8839C"); // default
});

Deno.test("addTopic caps the label at MAX_LABEL_LENGTH", () => {
  const long = "G".repeat(MAX_LABEL_LENGTH + 50);
  const { data, id } = addTopic(graphData(), { label: long });
  const added = data.nodes.find((n) => n.id === id);
  assertEquals(added?.label.length, MAX_LABEL_LENGTH);
});

Deno.test("addTopic no-ops on an empty label (same ref, null id)", () => {
  const input = graphData();
  const { data, id } = addTopic(input, { label: "   " });
  assertEquals(id, null);
  assertEquals(data, input); // unchanged reference
});

Deno.test("addTopic honors a provided emoji and color", () => {
  const { data, id } = addTopic(graphData(), {
    label: "Gerald",
    emoji: "🦇",
    color: "#123456",
  });
  const added = data.nodes.find((n) => n.id === id);
  assertEquals(added?.emoji, "🦇");
  assertEquals(added?.color, "#123456");
});

// ===================================================================
// MERGE MEMORY — the survivor remembers what it absorbed (aliases)
// ===================================================================

Deno.test("mergeTopics: survivor absorbs the source label as an alias", () => {
  const data = graphData();
  const next = mergeTopics(data, "risk", "budget");
  const survivor = next.nodes.find((n) => n.id === "budget");
  assertEquals(survivor?.aliases, ["Risk"]);
  // Source is gone; survivor keeps its own label.
  assertEquals(next.nodes.some((n) => n.id === "risk"), false);
  assertEquals(survivor?.label, "Budget");
});

Deno.test("mergeTopics: chained merges carry aliases forward, deduped case-insensitively", () => {
  const data = graphData();
  // budget absorbs risk, then timeline absorbs budget — timeline should
  // hold both dead names, once each, and never alias its own label.
  const step1 = mergeTopics(data, "risk", "budget");
  const withDupe = {
    ...step1,
    nodes: step1.nodes.map((n) =>
      n.id === "budget" ? { ...n, aliases: ["risk", "Risk", "Timeline"] } : n
    ),
  };
  const step2 = mergeTopics(withDupe, "budget", "timeline");
  const survivor = step2.nodes.find((n) => n.id === "timeline");
  // "Timeline" (its own label) filtered; "risk"/"Risk" collapsed to one.
  assertEquals(survivor?.aliases, ["Budget", "risk"]);
});

Deno.test("addEdge creates a typed edge and guards against self-loops & dupes", () => {
  const data = graphData();
  // Self-loop is a no-op
  const selfLoop = addEdge(data, { sourceId: "budget", targetId: "budget" });
  assertEquals(selfLoop.id, null);
  assertEquals(selfLoop.data, data);

  // New connection between budget and risk
  const added = addEdge(data, {
    sourceId: "budget",
    targetId: "risk",
    kind: "risks",
  });
  assertEquals(added.data.edges.length, 3);
  const edge = added.data.edges.find((e) => e.id === added.id);
  assertEquals(edge?.source_topic_id, "budget");
  assertEquals(edge?.target_topic_id, "risk");
  assertEquals(edge?.kind, "risks");

  // Connecting an already-linked pair updates direction & kind without duping
  const updated = addEdge(added.data, {
    sourceId: "risk",
    targetId: "budget",
    kind: "depends_on",
  });
  assertEquals(updated.data.edges.length, 3);
  const rewritten = updated.data.edges.find((e) => e.id === added.id);
  assertEquals(rewritten?.source_topic_id, "risk");
  assertEquals(rewritten?.target_topic_id, "budget");
  assertEquals(rewritten?.kind, "depends_on");
});

Deno.test("updateEdge updates kind and reverses direction", () => {
  const data = graphData();
  const next = updateEdge(data, "budget", "timeline", {
    kind: "leads_to",
    reverse: true,
  });
  assertEquals(next.edges[0].source_topic_id, "timeline");
  assertEquals(next.edges[0].target_topic_id, "budget");
  assertEquals(next.edges[0].kind, "leads_to");
});

Deno.test("updateTopicEmoji updates emoji immutably and ignores empty values", () => {
  const data = graphData();
  const next = updateTopicEmoji(data, "budget", "🪙");
  assertEquals(next.nodes[0].emoji, "🪙");
  assertEquals(data.nodes[0].emoji, "💰");
  assertEquals(updateTopicEmoji(data, "budget", "   "), data);
});

Deno.test("addActionItem prepends pending item and clears delete tombstone", () => {
  const data = {
    ...baseData(),
    deletedActionDescriptions: ["follow up on budget"],
  };
  const { data: next, id } = addActionItem(data, {
    description: "Follow up on Budget",
    assignee: "Alice",
    now: "2026-07-01T00:00:00.000Z",
  });
  assertEquals(Boolean(id), true);
  assertEquals(next.actionItems.length, 2);
  assertEquals(next.actionItems[0].description, "Follow up on Budget");
  assertEquals(next.actionItems[0].assignee, "Alice");
  assertEquals(next.deletedActionDescriptions, []);
});
