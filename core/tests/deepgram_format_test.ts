/**
 * Tests for services/deepgram.ts — the response formatter that shapes
 * Deepgram's diarised utterances into the pipeline's "Speaker1:" contract.
 */

import { assertEquals } from "./_assert.ts";
import {
  formatDeepgramResult,
  formatGroqResult,
  normalizeGroqFilename,
  resetSttBreakersForTest,
  transcribeWithHouseCascade,
} from "../../services/deepgram.ts";
import type { AIService } from "../ai/types.ts";

Deno.test("multi-speaker utterances get Speaker-prefixed lines", () => {
  const result = formatDeepgramResult({
    results: {
      utterances: [
        { transcript: "the mural needs more octopus", speaker: 0 },
        { transcript: "way more octopus", speaker: 1 },
        { transcript: "and glitter", speaker: 0 },
      ],
    },
  });
  assertEquals(
    result.text,
    "Speaker1: the mural needs more octopus\nSpeaker2: way more octopus\nSpeaker1: and glitter",
  );
  assertEquals(result.speakers, ["Speaker1", "Speaker2"]);
});

Deno.test("single speaker stays plain — no label noise", () => {
  const result = formatDeepgramResult({
    results: {
      utterances: [
        { transcript: "note to self:", speaker: 0 },
        { transcript: "feed the sourdough", speaker: 0 },
      ],
    },
  });
  assertEquals(result.text, "note to self: feed the sourdough");
  assertEquals(result.speakers, []);
});

Deno.test("no utterances falls back to channel transcript", () => {
  const result = formatDeepgramResult({
    results: {
      channels: [{ alternatives: [{ transcript: "  hola hola  " }] }],
    },
  });
  assertEquals(result.text, "hola hola");
  assertEquals(result.speakers, []);
});

Deno.test("empty response yields empty text, not a crash", () => {
  const result = formatDeepgramResult({});
  assertEquals(result.text, "");
  assertEquals(result.speakers, []);
});

Deno.test("blank utterances are dropped before speaker counting", () => {
  const result = formatDeepgramResult({
    results: {
      utterances: [
        { transcript: "   ", speaker: 1 },
        { transcript: "solo voice", speaker: 0 },
      ],
    },
  });
  assertEquals(result.text, "solo voice");
  assertEquals(result.speakers, []);
});

Deno.test("formatGroqResult joins segments with paragraph breaks on >=1.2s pauses", () => {
  const result = formatGroqResult({
    segments: [
      { start: 0.0, end: 2.0, text: "Hola equipo desde Melbourne." },
      { start: 2.2, end: 4.1, text: "Vamos a mapear StageType." },
      { start: 5.8, end: 8.0, text: "Nuevo bloque después de pausa." },
    ],
  });
  assertEquals(
    result.text,
    "Hola equipo desde Melbourne. Vamos a mapear StageType.\n\nNuevo bloque después de pausa.",
  );
  assertEquals(result.speakers, []);
});

Deno.test("normalizeGroqFilename maps iOS audio/mp4 named recording.webm to recording.m4a", () => {
  const iosFile = new File([new Uint8Array([1, 2, 3])], "recording.webm", {
    type: "audio/mp4;codecs=mp4a.40.2",
  });
  assertEquals(normalizeGroqFilename(iosFile), "recording.m4a");
});

Deno.test("transcribeWithHouseCascade tries Groq first, fails over to Deepgram with language=multi, and isolates BYO keys", async () => {
  resetSttBreakersForTest();
  const prevGroq = Deno.env.get("GROQ_API_KEY");
  const prevDg = Deno.env.get("DEEPGRAM_API_KEY");
  const prevFetch = globalThis.fetch;

  const calls: string[] = [];
  const fakeAi = {
    transcribeAudio: () => {
      calls.push("openrouter");
      return Promise.resolve({ text: "from openrouter", speakers: [] });
    },
  } as unknown as AIService;

  try {
    Deno.env.set("GROQ_API_KEY", "gsk_test_123");
    Deno.env.set("DEEPGRAM_API_KEY", "dg_test_456");

    // 1. Groq primary succeeds
    globalThis.fetch = ((input: string | URL | Request) => {
      const u = typeof input === "string"
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
      calls.push(u);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            segments: [{ start: 0, end: 1.5, text: "Primary Groq wins." }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }) as typeof fetch;

    const audio = new File([new Uint8Array([1, 2, 3, 4])], "take.webm", {
      type: "audio/webm",
    });
    const res1 = await transcribeWithHouseCascade(audio, fakeAi);
    assertEquals(res1.text, "Primary Groq wins.");
    assertEquals(calls.length, 1);
    assertEquals(calls[0].includes("api.groq.com"), true);

    // 2. Groq 503 fails over to Deepgram with language=multi
    calls.length = 0;
    globalThis.fetch = ((input: string | URL | Request) => {
      const u = typeof input === "string"
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
      calls.push(u);
      if (u.includes("api.groq.com")) {
        return Promise.resolve(new Response("upstream 503", { status: 503 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            results: {
              utterances: [{ transcript: "Hola desde Deepgram", speaker: 0 }],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }) as typeof fetch;

    const res2 = await transcribeWithHouseCascade(audio, fakeAi);
    assertEquals(res2.text, "Hola desde Deepgram");
    assertEquals(calls.length, 2);
    assertEquals(calls[1].includes("language=multi"), true);

    // 3. BYO key strictly skips house Groq + Deepgram and uses OpenRouter
    calls.length = 0;
    const res3 = await transcribeWithHouseCascade(audio, fakeAi, {
      byoKey: "sk-or-v1-userkey12345",
    });
    assertEquals(res3.text, "from openrouter");
    assertEquals(calls, ["openrouter"]);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevGroq === undefined) Deno.env.delete("GROQ_API_KEY");
    else Deno.env.set("GROQ_API_KEY", prevGroq);
    if (prevDg === undefined) Deno.env.delete("DEEPGRAM_API_KEY");
    else Deno.env.set("DEEPGRAM_API_KEY", prevDg);
    resetSttBreakersForTest();
  }
});
