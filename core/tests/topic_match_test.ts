import { assertEquals } from "./_assert.ts";
import {
  extractTopicTerms,
  matchTopicEvidence,
  parseTranscriptTurns,
} from "../../utils/topicMatch.ts";
import { DEMO_DUSTY } from "../../utils/demoPresets.ts";

Deno.test("extractTopicTerms strips stopwords and derives stems", () => {
  const { phrases, words } = extractTopicTerms({
    label: "The Biting Incident",
    aliases: ["Prize Pigs"],
  });
  assertEquals(phrases.includes("the biting incident"), true);
  assertEquals(words.includes("biting"), true);
  assertEquals(words.includes("bit"), true);
  assertEquals(words.includes("pig"), true);
  assertEquals(words.includes("the"), false);
});

Deno.test("parseTranscriptTurns splits speaker turns with stable indices", () => {
  const turns = parseTranscriptTurns(
    DEMO_DUSTY.transcript.text,
    DEMO_DUSTY.transcript.speakers,
  );
  assertEquals(turns.length >= 4, true);
  assertEquals(turns[0].speaker, "Sheriff Buck");
  assertEquals(turns[1].speaker, "Mabel");
});

Deno.test("matchTopicEvidence finds voices, mentions, and actions on Dusty preset", () => {
  const pig = DEMO_DUSTY.nodes.find((n) => n.id === "dusty_n1")!;
  const ev = matchTopicEvidence(pig, DEMO_DUSTY);
  assertEquals(ev.mentions.length >= 2, true);
  assertEquals(ev.voices.includes("Mabel"), true);
  assertEquals(ev.relatedActions.length >= 1, true);
  assertEquals(ev.matchingActionIds.size, ev.relatedActions.length);
});
