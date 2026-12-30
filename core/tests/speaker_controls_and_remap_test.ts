import { assertEquals, assertStringIncludes } from "./_assert.ts";
import {
  consolidateSpeakerTurns,
  expectedSpeakerCap,
  normalizeExpectedSpeakers,
} from "../ai/helpers.ts";
import {
  buildTopicExtractionPrompt,
  buildTranscriptionPrompt,
  normalizeTopicMapLens,
} from "../ai/prompts.ts";
import {
  mergeSpeakers,
  reassignTurnSpeaker,
  replaceTopicMap,
} from "../orchestration/conversation-ops.ts";
import { formatDeepgramResult } from "../../services/deepgram.ts";
import {
  buildDeepgramLiveUrl,
  formatLiveTurns,
} from "../../utils/deepgramLive.ts";
import type { ConversationData } from "../types/conversation-data.ts";

function makeConversation(): ConversationData {
  const transcript = [
    "Speaker1: We need to fix the pricing.",
    "Speaker3: Yeah totally agree.",
    "Speaker2: What about tax deductions?",
    "Speaker4: Good point on deductions.",
    "--- New Recording ---",
    "Speaker1: Wrapping up now.",
  ].join("\n");

  return {
    conversation: {
      id: "conv-1",
      title: "Pricing Sync",
      source: "audio",
      transcript,
    },
    transcript: {
      text: transcript,
      speakers: ["Speaker1", "Speaker3", "Speaker2", "Speaker4"],
    },
    nodes: [
      { id: "n1", label: "Pricing", emoji: "💰", color: "#5B8DEF" },
      { id: "n2", label: "Speaker3 Notes", emoji: "📝", color: "#52A37F" },
    ],
    edges: [
      {
        id: "e1",
        source_topic_id: "n1",
        target_topic_id: "n2",
        color: "#1e1714",
        kind: "leads_to",
      },
    ],
    actionItems: [
      {
        id: "a1",
        conversation_id: "conv-1",
        description: "Send updated quote from Speaker3",
        assignee: "Speaker3",
        due_date: null,
        status: "pending",
        created_at: "2026-12-29T00:00:00.000Z",
        updated_at: "2026-12-29T00:00:00.000Z",
      },
    ],
    statusUpdates: [],
    summary: "Speaker1 and Speaker3 agreed on pricing with Speaker2.",
  };
}

Deno.test("normalizeExpectedSpeakers and expectedSpeakerCap validate all tiers", () => {
  assertEquals(normalizeExpectedSpeakers("1"), "1");
  assertEquals(normalizeExpectedSpeakers("solo"), "1");
  assertEquals(normalizeExpectedSpeakers("2"), "2");
  assertEquals(normalizeExpectedSpeakers("3"), "3");
  assertEquals(normalizeExpectedSpeakers("4+"), "4+");
  assertEquals(normalizeExpectedSpeakers("5"), "4+");
  assertEquals(normalizeExpectedSpeakers("bogus"), "auto");
  assertEquals(normalizeExpectedSpeakers(null), "auto");

  assertEquals(expectedSpeakerCap("1"), 1);
  assertEquals(expectedSpeakerCap("2"), 2);
  assertEquals(expectedSpeakerCap("3"), 3);
  assertEquals(expectedSpeakerCap("4+"), null);
  assertEquals(expectedSpeakerCap("auto"), null);
});

Deno.test("consolidateSpeakerTurns folds phantom voices into nearest kept speaker", () => {
  const turns = [
    {
      speaker: 0,
      text: "Hello everyone let us talk about the gig budget today.",
    },
    { speaker: 2, text: "Haha yeah." }, // phantom speaker 2 next to speaker 0
    {
      speaker: 1,
      text: "I think five thousand is way too low for that festival.",
    },
    { speaker: 3, text: "Right." }, // phantom speaker 3 next to speaker 1
    { speaker: 0, text: "Agreed, ten thousand makes much more sense." },
  ];

  const consolidated = consolidateSpeakerTurns(turns, 2);
  assertEquals(
    consolidated.map((t) => t.speaker),
    [0, 0, 1, 1, 0],
  );

  const solo = consolidateSpeakerTurns(turns, 1);
  assertEquals(
    solo.map((t) => t.speaker),
    [null, null, null, null, null],
  );
});

Deno.test("formatDeepgramResult honors expectedSpeakers cap and solo mode", () => {
  const dgPayload = {
    results: {
      utterances: [
        { speaker: 0, transcript: "Let us talk about how bands price shows." },
        { speaker: 2, transcript: "Yep." },
        { speaker: 1, transcript: "Tax deductions prove real business value." },
        { speaker: 3, transcript: "Exactly." },
      ],
    },
  };

  const solo = formatDeepgramResult(dgPayload, "1");
  assertEquals(solo.speakers, []);
  assertEquals(
    solo.text,
    "Let us talk about how bands price shows. Yep. Tax deductions prove real business value. Exactly.",
  );

  const two = formatDeepgramResult(dgPayload, "2");
  assertEquals(two.speakers, ["Speaker1", "Speaker2"]);
  assertEquals(
    two.text,
    "Speaker1: Let us talk about how bands price shows. Yep.\nSpeaker2: Tax deductions prove real business value. Exactly.",
  );
});

Deno.test("Deepgram live URL and formatLiveTurns respect expectedSpeakers", () => {
  const soloUrl = new URL(buildDeepgramLiveUrl("1"));
  assertEquals(soloUrl.searchParams.get("diarize"), "false");

  const multiUrl = new URL(buildDeepgramLiveUrl("2"));
  assertEquals(multiUrl.searchParams.get("diarize"), "true");

  const formatted = formatLiveTurns(
    [
      { speaker: 0, text: "First person talks for a bit here." },
      { speaker: 4, text: "Uh huh." },
      { speaker: 1, text: "Second person replies with a full sentence." },
    ],
    "2",
  );
  assertEquals(
    formatted,
    "Speaker1: First person talks for a bit here. Uh huh.\nSpeaker2: Second person replies with a full sentence.",
  );
});

Deno.test("mergeSpeakers folds multiple voices and collapses adjacent lines without crossing dividers", () => {
  const data = makeConversation();
  const merged = mergeSpeakers(data, ["Speaker3", "Speaker4"], "Speaker1");

  assertEquals(merged.transcript.speakers, ["Speaker1", "Speaker2"]);
  assertEquals(
    merged.transcript.text,
    [
      "Speaker1: We need to fix the pricing. Yeah totally agree.",
      "Speaker2: What about tax deductions?",
      "Speaker1: Good point on deductions.",
      "--- New Recording ---",
      "Speaker1: Wrapping up now.",
    ].join("\n"),
  );
  assertEquals(merged.actionItems[0].assignee, "Speaker1");
  assertStringIncludes(merged.actionItems[0].description, "Speaker1");
  assertStringIncludes(merged.summary ?? "", "Speaker1 and Speaker1");
});

Deno.test("reassignTurnSpeaker updates only the targeted line and refreshes speaker list", () => {
  const data = makeConversation();
  // Line 1 is "Speaker3: Yeah totally agree." — reassign just that line to Speaker2
  const updated = reassignTurnSpeaker(data, 1, "Speaker2");

  const lines = updated.transcript.text.split("\n");
  assertEquals(lines[0], "Speaker1: We need to fix the pricing.");
  assertEquals(lines[1], "Speaker2: Yeah totally agree.");
  assertEquals(lines[3], "Speaker4: Good point on deductions.");
  // Speaker3 had only that 1 line, so Speaker3 cleanly drops out of speakers[]
  assertEquals(updated.transcript.speakers, [
    "Speaker1",
    "Speaker2",
    "Speaker4",
  ]);
});

Deno.test("replaceTopicMap swaps graph and stores active mapLens", () => {
  const data = makeConversation();
  const remapped = replaceTopicMap(
    data,
    [{
      id: "risk-1",
      label: "Underpricing Risk",
      emoji: "⚠️",
      color: "#D66B8F",
    }],
    [],
    "Decisions & Tensions",
  );

  assertEquals(remapped.nodes.length, 1);
  assertEquals(remapped.nodes[0].id, "risk-1");
  assertEquals(remapped.edges.length, 0);
  assertEquals(remapped.mapLens, "Decisions & Tensions");
});

Deno.test("prompt builders include speaker count hints and topic map lens directives", () => {
  const soloPrompt = buildTranscriptionPrompt("1");
  assertStringIncludes(soloPrompt, "1 speaker");

  const twoPrompt = buildTranscriptionPrompt("2");
  assertStringIncludes(twoPrompt, "Do NOT invent more than 2 speakers");

  assertEquals(normalizeTopicMapLens("decisions"), "decisions");
  assertEquals(normalizeTopicMapLens("unknown"), "concepts");

  const lensPrompt = buildTopicExtractionPrompt(
    "Alice: Should we ship Friday or fix auth first?",
    [{ id: "old", label: "Old Node", emoji: "📦", color: "#5B8DEF" }],
    [],
    undefined,
    { lens: "decisions", customFocus: "shipping risks", fresh: true },
  );
  assertStringIncludes(lensPrompt, "Decisions & Tensions");
  assertStringIncludes(lensPrompt, "shipping risks");
  // Fresh remap intentionally omits EXISTING TOPICS reuse lock-in
  assertEquals(lensPrompt.includes("EXISTING TOPICS"), false);
});
