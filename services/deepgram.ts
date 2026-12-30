/**
 * Fast Cloud Speech-to-Text Cascade (Groq Whisper-v3-Turbo → Deepgram Nova-3 → OpenRouter)
 *
 * - Primary house engine: Groq `whisper-large-v3-turbo` (US$0.04/hr, ~320ms from AU,
 *   bilingual EN/ES + proper nouns).
 * - Secondary / diarisation engine: Deepgram `nova-3` (`language=multi`, `diarize=true`).
 * - Final safety net (and sole path for BYO OpenRouter keys): `aiService.transcribeAudio`.
 */

import {
  cleanTranscriptText,
  consolidateSpeakerTurns,
  expectedSpeakerCap,
  type ExpectedSpeakers,
  extractSpeakers,
} from "@core/ai/helpers.ts";
import type { AIService } from "@core/ai/types.ts";
import {
  inferOpenRouterAudioFormat,
  uploadAudioFile,
  validateAudioMimeType,
} from "@services/audio.ts";

interface DeepgramUtterance {
  transcript: string;
  speaker?: number;
}

interface DeepgramResponse {
  results?: {
    utterances?: DeepgramUtterance[];
    channels?: Array<{
      alternatives?: Array<{ transcript?: string }>;
    }>;
  };
}

export interface GroqSegment {
  start?: number;
  end?: number;
  text?: string;
}

export interface GroqVerboseResponse {
  text?: string;
  duration?: number;
  segments?: GroqSegment[];
}

export function deepgramKey(): string | undefined {
  return Deno.env.get("DEEPGRAM_API_KEY")?.trim() ||
    Deno.env.get("PROMAPPER_DEEPGRAM_KEY")?.trim() || undefined;
}

export function groqKey(): string | undefined {
  return Deno.env.get("GROQ_API_KEY")?.trim() ||
    Deno.env.get("PROMAPPER_GROQ_KEY")?.trim() || undefined;
}

export function houseFastSttConfigured(): boolean {
  return Boolean(groqKey() || deepgramKey());
}

const DEEPGRAM_GRANT_URL = "https://api.deepgram.com/v1/auth/grant";
const DEFAULT_GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_CALL_TIMEOUT_MS = 20_000;

/**
 * Mint a short-lived browser token for WebSocket live dictation.
 */
export async function mintDeepgramToken(
  ttlSeconds = 60,
): Promise<{ token: string; expiresIn: number } | null> {
  const key = deepgramKey();
  if (!key) return null;

  const res = await fetch(DEEPGRAM_GRANT_URL, {
    method: "POST",
    headers: {
      Authorization: `Token ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ttl_seconds: ttlSeconds }),
  });

  if (!res.ok) {
    const errorBody = await res.text().catch(() => "");
    console.error(
      `[Deepgram] Token minting failed (${res.status}):`,
      errorBody,
    );
    return null;
  }

  const payload = await res.json();
  if (!payload.access_token) return null;

  return {
    token: payload.access_token,
    expiresIn: payload.expires_in ?? ttlSeconds,
  };
}

/**
 * Shape a Deepgram response into the pipeline's transcript contract:
 * "Speaker1:"-prefixed lines when diarisation found multiple voices,
 * plain text when it's one voice (a solo line needs no prefix — and the
 * label would just be noise in the live stream).
 */
export function formatDeepgramResult(
  data: DeepgramResponse,
  expectedSpeakers: ExpectedSpeakers = "auto",
): { text: string; speakers: string[] } {
  const utterances = (data.results?.utterances ?? [])
    .map((u) => ({
      ...u,
      transcript: cleanTranscriptText(u.transcript ?? ""),
    }))
    .filter((u) => u.transcript.length > 0);

  if (expectedSpeakers === "1") {
    const plain = utterances.length
      ? utterances.map((u) => u.transcript.trim()).join(" ")
      : cleanTranscriptText(
        data.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "",
      );
    return { text: plain, speakers: [] };
  }

  const cap = expectedSpeakerCap(expectedSpeakers);
  const normalizedTurns = cap
    ? consolidateSpeakerTurns(
      utterances.map((u) => ({
        speaker: u.speaker ?? null,
        text: u.transcript,
      })),
      cap,
    )
    : utterances.map((u) => ({
      speaker: u.speaker ?? null,
      text: u.transcript,
    }));

  const distinct = new Set(
    normalizedTurns.map((u) => u.speaker).filter((s): s is number =>
      typeof s === "number"
    ),
  );

  if (normalizedTurns.length && distinct.size > 1) {
    const labelMap = new Map<number, string>();
    const speakers: string[] = [];
    const mergedLines: Array<{ label: string; text: string }> = [];
    for (const u of normalizedTurns) {
      const key = typeof u.speaker === "number" ? u.speaker : 0;
      if (!labelMap.has(key)) {
        const label = `Speaker${labelMap.size + 1}`;
        labelMap.set(key, label);
        speakers.push(label);
      }
      const label = labelMap.get(key)!;
      const prev = mergedLines[mergedLines.length - 1];
      if (prev && prev.label === label) {
        prev.text = `${prev.text} ${u.text.trim()}`;
      } else {
        mergedLines.push({ label, text: u.text.trim() });
      }
    }
    return {
      text: mergedLines.map((l) => `${l.label}: ${l.text}`).join("\n"),
      speakers,
    };
  }

  const plain = normalizedTurns.length
    ? normalizedTurns.map((u) => u.text.trim()).join(" ")
    : cleanTranscriptText(
      data.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "",
    );
  return { text: plain, speakers: [] };
}

/**
 * Shape a Groq Whisper verbose_json response into clean paragraphs, preserving
 * natural pauses >= 1.2s and stripping Whisper silence hallucinations.
 */
export function formatGroqResult(
  data: GroqVerboseResponse,
): { text: string; speakers: string[] } {
  const segments = Array.isArray(data?.segments) ? data.segments : [];
  let raw = "";

  if (segments.length > 0) {
    const parts: string[] = [];
    let prevEnd = 0;
    for (const seg of segments) {
      const segText = cleanTranscriptText(seg?.text ?? "");
      if (!segText) continue;
      const gap = typeof seg.start === "number" ? seg.start - prevEnd : 0;
      if (parts.length > 0 && gap >= 1.2) {
        parts.push(`\n\n${segText}`);
      } else if (parts.length > 0) {
        parts.push(` ${segText}`);
      } else {
        parts.push(segText);
      }
      if (typeof seg.end === "number") prevEnd = seg.end;
    }
    raw = parts.join("").trim();
  } else {
    raw = cleanTranscriptText(data?.text ?? "");
  }

  return {
    text: raw,
    speakers: raw ? extractSpeakers(raw) : [],
  };
}

/**
 * Normalize upload filename extension from MIME type first so iOS Safari's
 * `audio/mp4` recordings (often sent by MediaRecorder callers as `recording.webm`)
 * never trip Groq's container-extension demuxer check.
 */
export function normalizeGroqFilename(file: File): string {
  const fmt = inferOpenRouterAudioFormat(file.type || "audio/webm", file.name);
  const groqExtMap: Record<string, string> = {
    wav: "wav",
    mp3: "mp3",
    aiff: "wav",
    aac: "m4a",
    ogg: "ogg",
    flac: "flac",
    m4a: "m4a",
    webm: "webm",
  };
  const ext = groqExtMap[fmt] || "webm";
  const stem = (file.name || "audio").replace(/\.[^/.]+$/, "") || "audio";
  return `${stem}.${ext}`;
}

// Breakers: a systematically-failing upstream (dead key, quota, outage) closes
// the door for 5 minutes so every live chunk doesn't pay a doomed timeout first.
// Aborts don't count — that's the caller hanging up, not the provider failing.
const BREAKER_TRIP = 3;
const BREAKER_COOLDOWN_MS = 5 * 60 * 1000;
let dgConsecutiveFailures = 0;
let dgBreakerOpenUntil = 0;
let groqConsecutiveFailures = 0;
let groqBreakerOpenUntil = 0;

export function resetSttBreakersForTest(): void {
  dgConsecutiveFailures = 0;
  dgBreakerOpenUntil = 0;
  groqConsecutiveFailures = 0;
  groqBreakerOpenUntil = 0;
}

function isAbortError(err: unknown, callerSignal?: AbortSignal): boolean {
  if (callerSignal?.aborted) return true;
  return err instanceof DOMException && err.name === "AbortError";
}

function withTimeoutSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const ctrl = new AbortController();
  const onCallerAbort = () => ctrl.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      ctrl.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

export async function transcribeAudioGroq(
  file: File,
  signal?: AbortSignal,
): Promise<{ text: string; speakers: string[] }> {
  const key = groqKey();
  if (!key) throw new Error("Groq key not configured");
  if (Date.now() < groqBreakerOpenUntil) {
    throw new Error("Groq breaker open — falling back");
  }

  const model = Deno.env.get("GROQ_MODEL") || "whisper-large-v3-turbo";
  const endpoint = Deno.env.get("GROQ_TRANSCRIBE_URL") || DEFAULT_GROQ_URL;
  const filename = normalizeGroqFilename(file);

  const form = new FormData();
  form.append("file", file, filename);
  form.append("model", model);
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");

  const { signal: callSignal, cleanup } = withTimeoutSignal(
    signal,
    GROQ_CALL_TIMEOUT_MS,
  );

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
      },
      body: form,
      signal: callSignal,
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 401 || res.status === 403) {
        groqBreakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
        groqConsecutiveFailures = 0;
        console.warn(
          `[groq] auth rejected (${res.status}) — tripping breaker immediately for 5 minutes`,
        );
      }
      throw new Error(`Groq transcription failed: ${res.status}`);
    }
    const result = formatGroqResult(await res.json());
    groqConsecutiveFailures = 0;
    return result;
  } catch (err) {
    if (!isAbortError(err, signal)) {
      groqConsecutiveFailures++;
      if (groqConsecutiveFailures >= BREAKER_TRIP) {
        groqBreakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
        groqConsecutiveFailures = 0;
        console.warn(
          "[groq] breaker tripped after repeated failures — falling back for 5 minutes",
        );
      }
    }
    throw err;
  } finally {
    cleanup();
  }
}

export async function transcribeChunkDeepgram(
  file: File,
  signal?: AbortSignal,
  expectedSpeakers: ExpectedSpeakers = "auto",
): Promise<{ text: string; speakers: string[] }> {
  const key = deepgramKey();
  if (!key) throw new Error("Deepgram key not configured");
  if (Date.now() < dgBreakerOpenUntil) {
    throw new Error("Deepgram breaker open — skipping straight to fallback");
  }

  const model = Deno.env.get("DEEPGRAM_MODEL") || "nova-3";
  const baseUrl = Deno.env.get("DEEPGRAM_LISTEN_URL") ||
    "https://api.deepgram.com/v1/listen";
  const diarizeFlag = expectedSpeakers === "1" ? "false" : "true";
  const url = `${baseUrl}?model=${model}` +
    `&language=multi&smart_format=true&diarize=${diarizeFlag}&utterances=true`;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Token ${key}`,
        "Content-Type": file.type || "audio/webm",
      },
      body: await file.arrayBuffer(),
      signal,
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 401 || res.status === 403) {
        dgBreakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
        dgConsecutiveFailures = 0;
        console.warn(
          `[deepgram] auth rejected (${res.status}) — tripping breaker immediately for 5 minutes`,
        );
      }
      throw new Error(`Deepgram transcription failed: ${res.status}`);
    }
    const result = formatDeepgramResult(await res.json(), expectedSpeakers);
    dgConsecutiveFailures = 0;
    return result;
  } catch (err) {
    if (!isAbortError(err, signal)) {
      dgConsecutiveFailures++;
      if (dgConsecutiveFailures >= BREAKER_TRIP) {
        dgBreakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
        dgConsecutiveFailures = 0;
        console.warn(
          "[deepgram] breaker tripped after repeated failures — fallback path only for 5 minutes",
        );
      }
    }
    throw err;
  }
}

export interface HouseCascadeOptions {
  byoKey?: string | null;
  preferDiarization?: boolean;
  expectedSpeakers?: ExpectedSpeakers;
  signal?: AbortSignal;
}

/**
 * Multi-provider server STT cascade:
 * - When `byoKey` is supplied, strictly uses the caller's OpenRouter key (`aiService.transcribeAudio`).
 * - Otherwise cascades Groq `whisper-large-v3-turbo` (US$0.04/hr) → Deepgram `nova-3`
 *   (`language=multi&diarize=true`) → OpenRouter `aiService.transcribeAudio`.
 */
export async function transcribeWithHouseCascade(
  file: File,
  aiService: AIService,
  options: HouseCascadeOptions = {},
): Promise<{ text: string; speakers: string[] }> {
  validateAudioMimeType(file);
  const {
    byoKey,
    preferDiarization = false,
    expectedSpeakers = "auto",
    signal,
  } = options;

  if (byoKey?.trim()) {
    const { part } = await uploadAudioFile(file);
    return await aiService.transcribeAudio(part, signal, expectedSpeakers);
  }

  const wantsDiarize = expectedSpeakers === "1"
    ? false
    : preferDiarization || expectedSpeakers === "2" ||
      expectedSpeakers === "3" || expectedSpeakers === "4+";

  const providers: Array<
    () => Promise<{ text: string; speakers: string[] }>
  > = [];

  if (wantsDiarize) {
    if (deepgramKey()) {
      providers.push(() =>
        transcribeChunkDeepgram(file, signal, expectedSpeakers)
      );
    }
    if (groqKey()) {
      providers.push(() => transcribeAudioGroq(file, signal));
    }
  } else {
    if (groqKey()) {
      providers.push(() => transcribeAudioGroq(file, signal));
    }
    if (deepgramKey()) {
      providers.push(() =>
        transcribeChunkDeepgram(file, signal, expectedSpeakers)
      );
    }
  }

  for (const runProvider of providers) {
    try {
      return await runProvider();
    } catch (err) {
      if (signal?.aborted) throw err;
      console.warn("[stt-cascade] fast provider failed, failing over:", err);
    }
  }

  const { part } = await uploadAudioFile(file);
  return await aiService.transcribeAudio(part, signal, expectedSpeakers);
}

/**
 * Wrap an AIService so `processAudio()` automatically uses `transcribeWithHouseCascade`
 * without allocating base64 audio buffers unless OpenRouter fallback is needed.
 */
export function withHouseCascadeTranscription(
  file: File,
  aiService: AIService,
  options: Omit<HouseCascadeOptions, "signal"> = {},
): AIService {
  return {
    ...aiService,
    transcribeAudio: (_audioInput, signal) =>
      transcribeWithHouseCascade(file, aiService, { ...options, signal }),
  };
}
