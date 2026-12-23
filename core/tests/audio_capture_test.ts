/**
 * Tests for dual-audio & concurrent mic capture, live speaker formatting,
 * parallel title generation, and fast-fail STT auth circuit breaker.
 */

import { assertEquals, assertRejects } from "./_assert.ts";
import {
  acquireMicStream,
  supportsSystemAudioCapture,
} from "../../utils/audioCapture.ts";
import {
  buildDeepgramLiveUrl,
  extractLiveTurns,
  formatLiveTurns,
} from "../../utils/deepgramLive.ts";
import { processText } from "../orchestration/conversation-flow.ts";
import type { AIService } from "../ai/types.ts";
import {
  resetSttBreakersForTest,
  transcribeWithHouseCascade,
} from "../../services/deepgram.ts";

// ===================================================================
// supportsSystemAudioCapture
// ===================================================================

Deno.test("supportsSystemAudioCapture is true on desktop with getDisplayMedia", () => {
  assertEquals(
    supportsSystemAudioCapture({
      ua:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      hasDisplayMedia: true,
    }),
    true,
  );
});

Deno.test("supportsSystemAudioCapture is false on iPhone/Android or without getDisplayMedia", () => {
  assertEquals(
    supportsSystemAudioCapture({
      ua:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
      hasDisplayMedia: true,
    }),
    false,
  );
  assertEquals(
    supportsSystemAudioCapture({
      ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0.0.0 Mobile",
      hasDisplayMedia: true,
    }),
    false,
  );
  assertEquals(
    supportsSystemAudioCapture({
      ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      hasDisplayMedia: false,
    }),
    false,
  );
});

// ===================================================================
// acquireMicStream concurrent-recording resilience
// ===================================================================

Deno.test("acquireMicStream falls back to raw audio when DSP constraints fail with NotReadableError", async () => {
  const seenConstraints: MediaStreamConstraints[] = [];
  const fakeStream = { id: "mic-fallback" } as unknown as MediaStream;

  const mockMediaDevices = {
    getUserMedia: (constraints: MediaStreamConstraints) => {
      seenConstraints.push(constraints);
      if (seenConstraints.length === 1) {
        return Promise.reject(
          new DOMException("busy with DSP", "NotReadableError"),
        );
      }
      return Promise.resolve(fakeStream);
    },
    enumerateDevices: () => Promise.resolve([]),
  };

  const result = await acquireMicStream(
    { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    mockMediaDevices,
  );

  assertEquals(result, fakeStream);
  assertEquals(seenConstraints.length, 2);
  assertEquals(
    (seenConstraints[1].audio as MediaTrackConstraints).echoCancellation,
    false,
  );
});

Deno.test("acquireMicStream falls back to an alternate audioinput device when default is locked", async () => {
  const calls: MediaStreamConstraints[] = [];
  const fakeStream = { id: "alt-mic" } as unknown as MediaStream;

  const mockMediaDevices = {
    getUserMedia: (constraints: MediaStreamConstraints) => {
      calls.push(constraints);
      const audio = constraints.audio;
      if (
        typeof audio === "object" && audio !== null &&
        "deviceId" in audio &&
        (audio.deviceId as ConstrainDOMStringParameters)?.exact === "usb-mic-2"
      ) {
        return Promise.resolve(fakeStream);
      }
      return Promise.reject(
        new DOMException("device busy", "NotReadableError"),
      );
    },
    enumerateDevices: () =>
      Promise.resolve([
        {
          deviceId: "default",
          kind: "audioinput",
          label: "Default",
          groupId: "g0",
          toJSON: () => ({}),
        },
        {
          deviceId: "usb-mic-2",
          kind: "audioinput",
          label: "Built-in Mic",
          groupId: "g1",
          toJSON: () => ({}),
        },
      ] as MediaDeviceInfo[]),
  };

  const result = await acquireMicStream(undefined, mockMediaDevices);
  assertEquals(result, fakeStream);
  assertEquals(calls.length, 4); // preferred, dsp-off, bare true, alt device
});

Deno.test("acquireMicStream fails immediately on NotAllowedError without retrying", async () => {
  let attempts = 0;
  const mockMediaDevices = {
    getUserMedia: () => {
      attempts++;
      return Promise.reject(new DOMException("denied", "NotAllowedError"));
    },
    enumerateDevices: () => Promise.resolve([]),
  };

  await assertRejects(
    () => acquireMicStream(undefined, mockMediaDevices),
    Error,
    "denied",
  );
  assertEquals(attempts, 1);
});

// ===================================================================
// Deepgram live diarisation formatting
// ===================================================================

Deno.test("buildDeepgramLiveUrl enables diarisation for multi-voice calls", () => {
  const url = buildDeepgramLiveUrl();
  assertEquals(url.includes("diarize=true"), true);
  assertEquals(url.includes("model=nova-3"), true);
});

Deno.test("formatLiveTurns stays plain for one speaker and labels Speaker1/Speaker2 for calls", () => {
  const solo = extractLiveTurns({
    transcript: "Just a quick solo note.",
    words: [
      { punctuated_word: "Just", speaker: 0 },
      { punctuated_word: "a", speaker: 0 },
      { punctuated_word: "quick", speaker: 0 },
      { punctuated_word: "solo", speaker: 0 },
      { punctuated_word: "note.", speaker: 0 },
    ],
  });
  assertEquals(formatLiveTurns(solo), "Just a quick solo note.");

  const call = [
    ...extractLiveTurns({
      words: [
        { punctuated_word: "Hey", speaker: 0 },
        { punctuated_word: "mate,", speaker: 0 },
        { punctuated_word: "can", speaker: 0 },
        { punctuated_word: "you", speaker: 0 },
        { punctuated_word: "hear", speaker: 0 },
        { punctuated_word: "me?", speaker: 0 },
      ],
    }),
    ...extractLiveTurns({
      words: [
        { punctuated_word: "Loud", speaker: 1 },
        { punctuated_word: "and", speaker: 1 },
        { punctuated_word: "clear!", speaker: 1 },
      ],
    }),
  ];
  assertEquals(
    formatLiveTurns(call),
    "Speaker1: Hey mate, can you hear me?\nSpeaker2: Loud and clear!",
  );
});

// ===================================================================
// Parallel title generation in conversation-flow
// ===================================================================

Deno.test("processText starts generateTitle in parallel with extractTopics instead of sequentially", async () => {
  const events: string[] = [];
  let releaseTopics!: () => void;
  const topicsGate = new Promise<void>((r) => {
    releaseTopics = r;
  });

  const service: AIService = {
    transcribeAudio: () => Promise.resolve({ text: "", speakers: [] }),
    generateTitle: () => {
      events.push("title:start");
      // Release topics ONLY once title has already started — proves concurrency!
      releaseTopics();
      return Promise.resolve("Parallel Title");
    },
    extractTopics: async () => {
      events.push("topics:start");
      await topicsGate;
      events.push("topics:end");
      return { nodes: [], edges: [] };
    },
    extractActionItems: () => Promise.resolve([]),
    checkActionItemStatus: () => Promise.resolve([]),
    generateSummary: () => Promise.resolve("Brief summary."),
    generateMarkdown: () => Promise.resolve(""),
    chatText: () => Promise.resolve(""),
    chatMessages: () => Promise.resolve(""),
    async *chatStream() {
      yield "";
    },
  };

  const result = await processText(service, "Testing parallel flow.", "c-par");
  assertEquals(result.conversation.title, "Parallel Title");
  assertEquals(
    events.indexOf("title:start") < events.indexOf("topics:end"),
    true,
  );
});

// ===================================================================
// Groq 401 fast-fail circuit breaker
// ===================================================================

Deno.test("transcribeWithHouseCascade trips Groq breaker immediately on HTTP 401", async () => {
  resetSttBreakersForTest();
  const prevGroq = Deno.env.get("GROQ_API_KEY");
  const prevDg = Deno.env.get("DEEPGRAM_API_KEY");
  const prevFetch = globalThis.fetch;

  let groqHits = 0;
  const fakeAi = {
    transcribeAudio: () =>
      Promise.resolve({ text: "openrouter fallback", speakers: [] }),
  } as unknown as AIService;

  try {
    Deno.env.set("GROQ_API_KEY", "bad_key");
    Deno.env.set("DEEPGRAM_API_KEY", "dg_good_key");
    globalThis.fetch = ((input: string | URL | Request) => {
      const u = typeof input === "string"
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
      if (u.includes("api.groq.com")) {
        groqHits++;
        return Promise.resolve(new Response("Unauthorized", { status: 401 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            results: {
              utterances: [{
                transcript: "Clean Deepgram fallback",
                speaker: 0,
              }],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }) as typeof fetch;

    const audio = new File([new Uint8Array([1, 2, 3, 4])], "take.webm", {
      type: "audio/webm",
    });
    const r1 = await transcribeWithHouseCascade(audio, fakeAi);
    const r2 = await transcribeWithHouseCascade(audio, fakeAi);

    assertEquals(r1.text, "Clean Deepgram fallback");
    assertEquals(r2.text, "Clean Deepgram fallback");
    // Second call must skip Groq completely because 401 tripped breaker on hit 1.
    assertEquals(groqHits, 1);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevGroq === undefined) Deno.env.delete("GROQ_API_KEY");
    else Deno.env.set("GROQ_API_KEY", prevGroq);
    if (prevDg === undefined) Deno.env.delete("DEEPGRAM_API_KEY");
    else Deno.env.set("DEEPGRAM_API_KEY", prevDg);
    resetSttBreakersForTest();
  }
});
