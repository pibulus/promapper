/**
 * Deepgram Live Transcription Client
 *
 * Realtime browser WebSocket streaming to Deepgram Nova-3.
 * Connects via short-lived ephemeral tokens from /api/deepgram/token.
 */

import { signal } from "@preact/signals";
import {
  cleanTranscriptText,
  consolidateSpeakerTurns,
  expectedSpeakerCap,
  type ExpectedSpeakers,
} from "@core/ai/helpers.ts";

const DEEPGRAM_LIVE_URL = "wss://api.deepgram.com/v1/listen";
export const DEEPGRAM_TOKEN_PROTOCOL = "bearer";
const DEFAULT_FINISH_GRACE_MS = 1800;
const IDLE_SILENCE_HIBERNATE_MS = 45_000;
const MAX_BUFFERED_CHUNKS = 60;

export function buildDeepgramLiveUrl(
  expectedSpeakers: ExpectedSpeakers = "auto",
): string {
  const params = new URLSearchParams({
    model: "nova-3",
    language: "multi",
    smart_format: "true",
    interim_results: "true",
    punctuate: "true",
    diarize: expectedSpeakers === "1" ? "false" : "true",
    endpointing: "400",
    utterance_end_ms: "1000",
    vad_events: "true",
    numerals: "true",
    filler_words: "false",
  });
  return `${DEEPGRAM_LIVE_URL}?${params.toString()}`;
}

export interface LiveSpeakerTurn {
  speaker: number | null;
  text: string;
}

interface DeepgramWordLike {
  word?: string;
  punctuated_word?: string;
  speaker?: number;
}

/**
 * Group a finalized Deepgram result's words into speaker turns when diarisation
 * metadata is present, falling back to plain cleaned text when absent.
 */
export function extractLiveTurns(
  alt: { transcript?: string; words?: DeepgramWordLike[] } | undefined,
): LiveSpeakerTurn[] {
  const words = Array.isArray(alt?.words) ? alt.words : [];
  const hasSpeakers = words.some((w) => typeof w?.speaker === "number");
  if (hasSpeakers) {
    const turns: LiveSpeakerTurn[] = [];
    for (const w of words) {
      const piece = (w.punctuated_word ?? w.word ?? "").trim();
      if (!piece) continue;
      const spk = typeof w.speaker === "number" ? w.speaker : null;
      const last = turns[turns.length - 1];
      if (last && last.speaker === spk) {
        last.text = `${last.text} ${piece}`;
      } else {
        turns.push({ speaker: spk, text: piece });
      }
    }
    return turns
      .map((t) => ({ speaker: t.speaker, text: cleanTranscriptText(t.text) }))
      .filter((t) => t.text.length > 0);
  }
  const plain = cleanTranscriptText(alt?.transcript ?? "");
  return plain ? [{ speaker: null, text: plain }] : [];
}

/**
 * Render accumulated turns: plain text for a solo speaker, "Speaker1:" /
 * "Speaker2:" lines once two or more distinct speakers appear. When the user
 * declared an expected speaker cap (1, 2, or 3), noisy phantom voices are
 * consolidated cleanly into the primary speakers.
 */
export function formatLiveTurns(
  turns: LiveSpeakerTurn[],
  expectedSpeakers: ExpectedSpeakers = "auto",
): string {
  if (turns.length === 0) return "";
  if (expectedSpeakers === "1") {
    return turns.map((t) => t.text.trim()).filter(Boolean).join(" ").trim();
  }
  const cap = expectedSpeakerCap(expectedSpeakers);
  const workingTurns = cap ? consolidateSpeakerTurns(turns, cap) : turns;

  const distinct = new Set<number>();
  for (const t of workingTurns) {
    if (typeof t.speaker === "number") distinct.add(t.speaker);
  }
  if (distinct.size <= 1) {
    return workingTurns.map((t) => t.text.trim()).filter(Boolean).join(" ")
      .trim();
  }
  // Map raw Deepgram speaker indices in order of first appearance -> Speaker1, Speaker2...
  const labelMap = new Map<number, string>();
  const lines: Array<{ label: string | null; text: string }> = [];
  for (const t of workingTurns) {
    const text = t.text.trim();
    if (!text) continue;
    let label: string | null = null;
    if (typeof t.speaker === "number") {
      if (!labelMap.has(t.speaker)) {
        labelMap.set(t.speaker, `Speaker${labelMap.size + 1}`);
      }
      label = labelMap.get(t.speaker)!;
    }
    const prev = lines[lines.length - 1];
    if (prev && prev.label === label) {
      prev.text = `${prev.text} ${text}`;
    } else {
      lines.push({ label, text });
    }
  }
  return lines.map((l) => (l.label ? `${l.label}: ${l.text}` : l.text)).join(
    "\n",
  );
}

export function appendTranscript(current: string, next: string): string {
  const cleanNext = next.trim();
  if (!cleanNext) return current || "";
  if (!current) return cleanNext;
  return `${current} ${cleanNext}`;
}

export interface DeepgramLiveState {
  connected: boolean;
  connecting: boolean;
  hibernated: boolean;
  error: string | null;
  transcript: string;
  interim: string;
}

export interface DeepgramLiveClient {
  state: {
    connected: ReturnType<typeof signal<boolean>>;
    connecting: ReturnType<typeof signal<boolean>>;
    hibernated: ReturnType<typeof signal<boolean>>;
    error: ReturnType<typeof signal<string | null>>;
    transcript: ReturnType<typeof signal<string>>;
    interim: ReturnType<typeof signal<string>>;
  };
  connect: () => Promise<boolean>;
  send: (data: Blob | ArrayBuffer) => void;
  finish: (graceMs?: number) => Promise<string>;
  disconnect: () => void;
  reset: () => void;
}

export function createDeepgramLiveClient(
  expectedSpeakers: ExpectedSpeakers = "auto",
): DeepgramLiveClient {
  const connected = signal(false);
  const connecting = signal(false);
  const hibernated = signal(false);
  const error = signal<string | null>(null);
  const transcript = signal("");
  const interim = signal("");

  let socket: WebSocket | null = null;
  let audioBuffer: (Blob | ArrayBuffer)[] = [];
  let finalizedTurns: LiveSpeakerTurn[] = [];
  let isConnectionOpen = false;
  let isConnecting = false;
  let keepAliveInterval: number | null = null;
  let lastSpeechActivityAt = 0;
  let pendingFinalizeResolve: ((value: string) => void) | null = null;
  let finalizeTimeout: number | null = null;

  function clearKeepAlive() {
    if (keepAliveInterval) {
      clearInterval(keepAliveInterval);
      keepAliveInterval = null;
    }
  }

  function resolveFinalize() {
    if (finalizeTimeout) {
      clearTimeout(finalizeTimeout);
      finalizeTimeout = null;
    }
    if (pendingFinalizeResolve) {
      const fullText = [transcript.value.trim(), interim.value.trim()]
        .filter(Boolean)
        .join(" ")
        .trim();
      const cleaned = cleanTranscriptText(fullText);
      const resolve = pendingFinalizeResolve;
      pendingFinalizeResolve = null;
      resolve(cleaned);
    }
  }

  function closeSocket(reason = "Normal closure") {
    clearKeepAlive();
    isConnectionOpen = false;
    isConnecting = false;
    connected.value = false;
    connecting.value = false;

    if (socket) {
      const s = socket;
      socket = null;
      s.onopen = null;
      s.onmessage = null;
      s.onerror = null;
      s.onclose = null;
      if (
        s.readyState === WebSocket.OPEN || s.readyState === WebSocket.CONNECTING
      ) {
        try {
          s.close(1000, reason);
        } catch {
          // Ignore close errors
        }
      }
    }
    resolveFinalize();
  }

  async function connect(): Promise<boolean> {
    closeSocket("Reconnecting");
    connecting.value = true;
    isConnecting = true;
    hibernated.value = false;
    error.value = null;

    try {
      // 1. Obtain ephemeral token from server
      const tokenRes = await fetch("/api/deepgram/token");
      if (!tokenRes.ok) {
        throw new Error("Live transcription not available");
      }
      const data = await tokenRes.json();
      const token = data.token;
      if (!token) {
        throw new Error("No token returned");
      }

      if (!isConnecting) return false;

      // 2. Open WebSocket
      const wsUrl = buildDeepgramLiveUrl(expectedSpeakers);
      const ws = new WebSocket(wsUrl, [DEEPGRAM_TOKEN_PROTOCOL, token]);
      socket = ws;

      return new Promise<boolean>((resolve) => {
        const timeout = setTimeout(() => {
          if (isConnecting) {
            console.warn("[DeepgramLive] Connection timeout");
            closeSocket("Timeout");
            error.value = "Connection timeout";
            resolve(false);
          }
        }, 5000);

        ws.onopen = () => {
          clearTimeout(timeout);
          if (socket !== ws) {
            ws.close();
            return;
          }
          isConnectionOpen = true;
          isConnecting = false;
          connected.value = true;
          connecting.value = false;
          error.value = null;

          // Flush buffer
          while (audioBuffer.length > 0) {
            const chunk = audioBuffer.shift();
            if (chunk) {
              try {
                ws.send(chunk);
              } catch (e) {
                console.warn("[DeepgramLive] Buffer send failed:", e);
              }
            }
          }

          // Guard against Deepgram's open-socket billing trap: hibernate idle
          // sockets after 12s of dead silence instead of sending KeepAlive
          // forever; UploadIsland settles the full MediaRecorder blob via Groq.
          lastSpeechActivityAt = Date.now();
          clearKeepAlive();
          keepAliveInterval = setInterval(() => {
            if (socket === ws && ws.readyState === WebSocket.OPEN) {
              if (
                Date.now() - lastSpeechActivityAt >= IDLE_SILENCE_HIBERNATE_MS
              ) {
                hibernated.value = true;
                closeSocket("Idle silence hibernate");
                return;
              }
              try {
                ws.send(JSON.stringify({ type: "KeepAlive" }));
              } catch {
                // Ignore
              }
            }
          }, 6000) as unknown as number;

          resolve(true);
        };

        ws.onmessage = (event) => {
          if (socket !== ws) return;
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === "SpeechStarted") {
              lastSpeechActivityAt = Date.now();
            }
            if (msg.type === "Results") {
              const alt = msg.channel?.alternatives?.[0];
              const text = alt?.transcript ?? "";
              if (text && text.trim()) {
                lastSpeechActivityAt = Date.now();
              }
              if (text && msg.is_final) {
                const newTurns = extractLiveTurns(alt);
                if (newTurns.length > 0) {
                  finalizedTurns.push(...newTurns);
                  transcript.value = formatLiveTurns(
                    finalizedTurns,
                    expectedSpeakers,
                  );
                }
                interim.value = "";
              } else if (text) {
                interim.value = text;
              }
            }
            if (msg.from_finalize === true) {
              resolveFinalize();
            }
          } catch (err) {
            console.warn("[DeepgramLive] Message parse error:", err);
          }
        };

        ws.onerror = (evt) => {
          clearTimeout(timeout);
          console.warn("[DeepgramLive] Socket error:", evt);
          if (isConnecting) {
            isConnecting = false;
            connecting.value = false;
            error.value = "Live connection failed";
            resolve(false);
          }
        };

        ws.onclose = () => {
          clearTimeout(timeout);
          clearKeepAlive();
          isConnectionOpen = false;
          isConnecting = false;
          connected.value = false;
          connecting.value = false;
          resolveFinalize();
        };
      });
    } catch (err) {
      console.warn("[DeepgramLive] Connect error:", err);
      isConnecting = false;
      connecting.value = false;
      error.value = (err as Error)?.message || "Live connection error";
      return false;
    }
  }

  function send(data: Blob | ArrayBuffer) {
    if (isConnectionOpen && socket && socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(data);
      } catch (err) {
        console.warn("[DeepgramLive] Send failed:", err);
      }
    } else if (isConnecting) {
      audioBuffer.push(data);
      if (audioBuffer.length > MAX_BUFFERED_CHUNKS) {
        audioBuffer.shift();
      }
    }
  }

  function finish(graceMs = DEFAULT_FINISH_GRACE_MS): Promise<string> {
    return new Promise<string>((resolve) => {
      const fullCurrentText = [transcript.value.trim(), interim.value.trim()]
        .filter(Boolean)
        .join(" ")
        .trim();
      const fallbackCleaned = cleanTranscriptText(fullCurrentText);

      if (!socket || socket.readyState !== WebSocket.OPEN) {
        closeSocket("Finished (not open)");
        resolve(fallbackCleaned);
        return;
      }

      pendingFinalizeResolve = resolve;
      finalizeTimeout = setTimeout(() => {
        resolveFinalize();
        closeSocket("Finalize timeout");
      }, graceMs) as unknown as number;

      try {
        socket.send(JSON.stringify({ type: "Finalize" }));
      } catch (err) {
        console.warn("[DeepgramLive] Finalize send error:", err);
        resolveFinalize();
        closeSocket("Finalize send error");
      }
    });
  }

  function disconnect() {
    audioBuffer = [];
    closeSocket("Disconnect called");
  }

  function reset() {
    disconnect();
    finalizedTurns = [];
    hibernated.value = false;
    transcript.value = "";
    interim.value = "";
    error.value = null;
  }

  return {
    state: {
      connected,
      connecting,
      hibernated,
      error,
      transcript,
      interim,
    },
    connect,
    send,
    finish,
    disconnect,
    reset,
  };
}
