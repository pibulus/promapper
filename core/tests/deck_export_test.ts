/**
 * Deck export — parseDeckJson validation + the gz. encoding roundtrip
 * (decoded here exactly the way slideomatic's deck-persistence.js does).
 */

import { assertEquals } from "./_assert.ts";
import {
  buildDeckUrl,
  encodeDeckParam,
  parseDeckJson,
} from "../../utils/deckExport.ts";

const deck = [
  { type: "title", title: "Garden Plan", subtitle: "Spring session" },
  {
    type: "standard",
    badge: "Next steps",
    headline: "Who does what",
    body: ["Pablo waters the beds", "Sam orders seeds"],
  },
];

Deno.test("parseDeckJson accepts a bare slides array", () => {
  assertEquals(parseDeckJson(JSON.stringify(deck))?.length, 2);
});

Deno.test("parseDeckJson accepts a {slides} wrapper and strips fences", () => {
  const fenced = "```json\n" + JSON.stringify({ slides: deck }) + "\n```";
  assertEquals(parseDeckJson(fenced)?.length, 2);
});

Deno.test("parseDeckJson rejects non-deck output", () => {
  assertEquals(parseDeckJson("Here are your slides!"), null);
  assertEquals(parseDeckJson("[]"), null);
  assertEquals(
    parseDeckJson(JSON.stringify([{ type: "discussion", headline: "nope" }])),
    null,
  );
  assertEquals(parseDeckJson(JSON.stringify([{ headline: "typeless" }])), null);
});

Deno.test("encodeDeckParam roundtrips through slideomatic's decode", async () => {
  const param = await encodeDeckParam(deck);
  assertEquals(param.startsWith("gz."), true);
  // Slideomatic's decodeDataParam, verbatim logic:
  const b64 = param.slice(3).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const stream = new Blob([bytes]).stream()
    .pipeThrough(new DecompressionStream("gzip"));
  const json = await new Response(stream).text();
  assertEquals(JSON.parse(json), deck);
});

Deno.test("buildDeckUrl targets slideomatic's deck page", async () => {
  const url = await buildDeckUrl(deck);
  assertEquals(
    url.startsWith("https://slideomatic.app/deck.html?data=gz."),
    true,
  );
});

Deno.test("parseDeckJson survives surrounding prose, normalizes string body, and guards empty pillars", () => {
  const noisy = "Sure! Here is your deck:\n```json\n" +
    JSON.stringify([
      { type: "title", title: "Lab Sync", subtitle: "Week 4" },
      {
        type: "pillars",
        badge: "Tracks",
        headline: "Empty pillars",
        pillars: [],
      },
      { type: "standard", headline: "Next", body: "Line one\nLine two" },
    ]) +
    "\n```\nLet me know if you want edits.";
  const parsed = parseDeckJson(noisy);
  assertEquals(parsed?.length, 3);
  assertEquals(parsed?.[1].type, "standard");
  assertEquals(parsed?.[2].body, ["Line one", "Line two"]);
});

Deno.test("encodeDeckParam wraps meta.name when title is supplied", async () => {
  const param = await encodeDeckParam(deck, "Garden Plan");
  const b64 = param.slice(3).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const stream = new Blob([bytes]).stream()
    .pipeThrough(new DecompressionStream("gzip"));
  const decoded = JSON.parse(await new Response(stream).text());
  assertEquals(decoded.meta.name, "Garden Plan");
  assertEquals(decoded.slides, deck);
});

Deno.test("parseDeckJson sanitizes image URLs to empty-src slots and preserves Slide-o-Matic visual representers", () => {
  const raw = JSON.stringify([
    {
      type: "title",
      eyebrow: "Lab Sync",
      title: "STT Cascade",
      subtitle: "91% cost drop",
      notes: ["Open with Groq numbers", "Mention fallback"],
    },
    {
      type: "standard",
      badge: "Metrics",
      headline: "Cost per audio hour",
      image: {
        src: "https://images.unsplash.com/photo-fake-dead-url",
        alt: "retro studio microphone",
      },
      body: [
        "- Groq leads primary batch path",
        {
          chart: "hbar",
          title: "Hourly STT Rate",
          prefix: "$",
          items: [
            { label: "Deepgram", value: "$0.46" },
            { label: "Groq Turbo", value: 0.04 },
          ],
        },
        {
          table: {
            headers: ["Lane", "Provider"],
            rows: [["Batch", "Groq"], ["Live WS", "Deepgram"]],
          },
        },
        {
          callout: "warning",
          title: "BYO Key Isolation",
          body: "Never consume house keys on BYO traffic.",
        },
      ],
    },
    {
      type: "split",
      badge: "Tradeoffs",
      headline: "Batch vs Streaming",
      left: {
        badge: "Groq",
        headline: "Batch chunks",
        body: "- $0.04/hr\n- Sub-second turnaround",
        image: "sound wave oscilloscope",
      },
      right: {
        badge: "Deepgram",
        headline: "Live WebSocket",
        body: ["- Interim partials", "- Speaker diarization"],
      },
    },
  ]);

  const parsed = parseDeckJson(raw);
  assertEquals(parsed?.length, 3);

  // Array notes joined cleanly for Slide-o-Matic presenter view
  assertEquals(parsed?.[0].notes, "Open with Groq numbers\nMention fallback");

  // Hallucinated Unsplash URL stripped while keeping stock-findable alt
  assertEquals(parsed?.[1].image, { src: "", alt: "retro studio microphone" });

  // Body keeps bullet string + normalized chart (with string "$0.46" parsed to 0.46) + table + callout
  const body = parsed?.[1].body as unknown[];
  assertEquals(body.length, 4);
  assertEquals(
    (body[1] as { items: Array<{ label: string; value: number }> }).items[0]
      .value,
    0.46,
  );

  // Split slide normalizes string body + bare string image on left column
  const left = parsed?.[2].left as Record<string, unknown>;
  assertEquals(left.body, ["- $0.04/hr", "- Sub-second turnaround"]);
  assertEquals(left.image, { src: "", alt: "sound wave oscilloscope" });
});
