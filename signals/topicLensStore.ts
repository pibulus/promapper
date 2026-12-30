/**
 * Topic Lens Store — lightweight cross-board signals ("Board Magnetism").
 *
 * Connects the Topic Map (and Threads lens) to Transcript, Action Items, and
 * Ask without coupling those cards directly. Zero AI calls: pure local signals
 * so tapping a node on the map lights up its mentions, matching actions, and
 * 1-tap Ask bridge across the board.
 */

import { effect, signal } from "@preact/signals";
import { conversationData } from "@signals/conversationStore.ts";
import { showModule } from "@signals/moduleStore.ts";

/** Currently inspected/focused topic node id across the board (or null). */
export const activeTopicId = signal<string | null>(null);

/** Active speaker filter selected from TranscriptBack Voices view (or null). */
export const activeSpeakerFilter = signal<string | null>(null);

/** Nonce bumped when picking a speaker on Voices flips Transcript back to front. */
export const transcriptFlipFrontNonce = signal<number>(0);

/** Active visualization lens in the Topic Map card ("map" | "threads"). */
export const activeMapViz = signal<string>("map");

/** When true, Topic Map nodes lock in place and Detective Board drawing activates on top. */
export const mapAnnotateLocked = signal<boolean>(false);

/** Controls passive visibility of detective annotations when map is unlocked. */
export const mapAnnotationsVisible = signal<boolean>(true);

/** One-shot request to focus/select a topic on the interactive Map canvas. */
export const focusMapTopicRequest = signal<
  { topicId: string; nonce: number } | null
>(null);

/** One-shot request to scroll TranscriptCard to a specific speaker utterance. */
export const jumpToTranscriptTurn = signal<
  { turnIndex: number; label: string; nonce: number } | null
>(null);

/** One-shot request to reveal AskModule and pre-fill a topic question. */
export const pendingAskPrompt = signal<
  { question: string; nonce: number } | null
>(null);

let lastConversationId: string | null = null;

// Automatically clear active lens when switching to a different conversation
// (keeps selection alive during in-place edits/appends on the SAME board).
if (typeof window !== "undefined") {
  effect(() => {
    const nextId = conversationData.value?.conversation.id ?? null;
    if (nextId !== lastConversationId) {
      lastConversationId = nextId;
      activeTopicId.value = null;
      activeSpeakerFilter.value = null;
      jumpToTranscriptTurn.value = null;
      pendingAskPrompt.value = null;
      mapAnnotateLocked.value = false;
      mapAnnotationsVisible.value = true;
    }
  });
}

export function setActiveTopic(topicId: string | null): void {
  activeTopicId.value = topicId;
}

export function clearActiveTopic(): void {
  activeTopicId.value = null;
}

export function openTopicOnMap(topicId: string): void {
  activeMapViz.value = "map";
  activeTopicId.value = topicId;
  focusMapTopicRequest.value = {
    topicId,
    nonce: Date.now() + Math.random(),
  };
}

export function jumpToTranscript(turnIndex: number, label: string): void {
  activeSpeakerFilter.value = null;
  jumpToTranscriptTurn.value = {
    turnIndex,
    label,
    nonce: Date.now() + Math.random(),
  };
}

export function filterTranscriptBySpeaker(speaker: string | null): void {
  activeSpeakerFilter.value = speaker;
  if (speaker) {
    transcriptFlipFrontNonce.value = Date.now() + Math.random();
  }
}

/** Reveal the Ask module on the board and hand it a pre-filled question. */
export function askAboutTopic(topicLabel: string): void {
  const clean = topicLabel.trim();
  if (!clean) return;
  showModule("ask");
  pendingAskPrompt.value = {
    question: `What was said or decided about ${clean}?`,
    nonce: Date.now() + Math.random(),
  };
}
