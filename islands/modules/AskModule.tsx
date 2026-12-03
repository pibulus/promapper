/**
 * Ask — questions in, answers out. Ask the conversation a question; the
 * answer comes from the record through the same guarded AI seam as
 * everything else. Q&A history is session-ephemeral on purpose (the
 * conversation is the record; Ask is just a lens on it).
 */

import type { ComponentChildren } from "preact";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import {
  conversationData,
  isViewingShared,
} from "@signals/conversationStore.ts";
import { hideModule } from "@signals/moduleStore.ts";
import { pendingAskPrompt } from "@signals/topicLensStore.ts";
import { ensureApiSession } from "@utils/apiAuth.ts";
import { enqueueApiRequest } from "@utils/requestQueue.ts";
import { formatMarkdownSafe } from "@utils/sanitize.ts";
import { showToast } from "@utils/toast.ts";

interface Exchange {
  question: string;
  answer: string;
}

export default function AskModule(
  { sizeControl, onHide }: {
    sizeControl?: ComponentChildren;
    onHide?: () => void;
  } = {},
) {
  const exchanges = useSignal<Exchange[]>([]);
  const asking = useSignal(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const primed = useSignal(false);
  // The in-flight answer, rendered live as chunks arrive. null = not asking.
  const draft = useSignal<Exchange | null>(null);
  // While the answer is on its way, one of these shows with slow dots —
  // picked fresh per ask so every fire is a little different.
  const THINKING_LINES = [
    "consulting the record",
    "turning the pages back",
    "weighing what was said",
    "reading between the lines",
    "thinking it over, properly",
    "finding where that thread went",
  ];
  const thinkingLine = useSignal(THINKING_LINES[0]);

  // Keep the log pinned to the newest exchange (effect, not a timing hack).
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [exchanges.value.length, draft.value?.answer.length]);

  // Accept "Ask about this topic" handoffs from the Topic Map / Threads lens.
  useEffect(() => {
    const req = pendingAskPrompt.value;
    if (!req) return;
    pendingAskPrompt.value = null;
    if (inputRef.current) {
      inputRef.current.value = req.question;
    }
    primed.value = true;
    const t1 = setTimeout(() => {
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 100);
    const t2 = setTimeout(() => {
      primed.value = false;
    }, 1400);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [pendingAskPrompt.value?.nonce]);

  async function ask() {
    const question = inputRef.current?.value.trim() ?? "";
    const data = conversationData.value;
    if (!question || !data || asking.value) return;
    const askedId = data.conversation.id;

    asking.value = true;
    thinkingLine.value =
      THINKING_LINES[Math.floor(Math.random() * THINKING_LINES.length)];
    draft.value = { question, answer: "" };
    try {
      await ensureApiSession();
      // Follow-ups keep their thread: recent exchanges ride along.
      const history = exchanges.value.slice(-6);
      const body = {
        question,
        text: data.transcript?.text ?? "",
        conversation: data,
        history,
      };

      const answer = await enqueueApiRequest(async ({ signal }) => {
        // Streaming first — the answer appears as it's written. If the
        // stream won't START (proxy, 502), fall back to the JSON path.
        try {
          const response = await fetch("/api/ask", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, stream: true }),
            signal,
          });
          if (response.ok && response.body) {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let text = "";
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              text += decoder.decode(value, { stream: true });
              if (draft.value) draft.value = { question, answer: text };
            }
            if (text.trim()) return text;
            // Empty stream = upstream died before a word — fall through.
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            throw err;
          }
          // Stream path failed — try the JSON path below.
        }

        const response = await fetch("/api/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        });
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(err.error || "Couldn't get an answer");
        }
        const json = await response.json();
        return String(json.answer ?? "");
      });

      // The conversation switched while the answer was coming — an answer
      // about A must not appear on B's board (Bumblefuzz #4). The remount
      // key usually destroys us first; this is the belt to that braces.
      if (conversationData.value?.conversation.id !== askedId) return;

      exchanges.value = [...exchanges.value, { question, answer }];
      if (inputRef.current) inputRef.current.value = "";
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Couldn't get an answer",
        "error",
      );
    } finally {
      draft.value = null;
      asking.value = false;
    }
  }

  return (
    <div class="w-full h-full" ref={cardRef}>
      <div class="dashboard-card">
        <div class="dashboard-card-header">
          <div
            class="card-header-title"
            data-tip="Ask anything — answers come strictly from this conversation"
          >
            <span class="card-header-icon" aria-hidden="true">
              <i class="fa fa-comment"></i>
            </span>
            <h3 class="card-header-heading">Ask</h3>
            {exchanges.value.length > 0 && (
              <span class="card-header-count">
                {exchanges.value.length}
              </span>
            )}
          </div>
          <div class="card-header-actions">
            {exchanges.value.length > 0 && (
              <button
                type="button"
                onClick={() => exchanges.value = []}
                class="cursor-pointer"
                data-tip="Clear exchanges"
                aria-label="Clear exchanges"
              >
                <i class="fa fa-broom" aria-hidden="true"></i>
              </button>
            )}
            {sizeControl}
            {!isViewingShared.value && (
              <button
                type="button"
                onClick={() => (onHide ? onHide() : hideModule("ask"))}
                class="card-header-btn--ghost"
                data-tip="Hide card"
                data-tip-align="right"
                aria-label="Hide Ask card"
              >
                <i class="fa fa-xmark" aria-hidden="true"></i>
              </button>
            )}
          </div>
        </div>
        <div class="dashboard-card-body ask-body" ref={logRef}>
          <div class="ask-log">
            {exchanges.value.length === 0 && (
              <p class="ask-empty" aria-hidden="true">
                <span class="empty-state-face">( ˙ ᵕ ˙ )</span>
              </p>
            )}
            {exchanges.value.map((ex, i) => (
              <div key={i} class="ask-exchange">
                <p class="ask-question">{ex.question}</p>
                <div
                  class="ask-answer"
                  dangerouslySetInnerHTML={{
                    __html: formatMarkdownSafe(ex.answer),
                  }}
                />
              </div>
            ))}
            {draft.value && (
              <div class="ask-exchange">
                <p class="ask-question">{draft.value.question}</p>
                {draft.value.answer
                  ? (
                    <div
                      class="ask-answer"
                      dangerouslySetInnerHTML={{
                        __html: formatMarkdownSafe(draft.value.answer),
                      }}
                    />
                  )
                  : (
                    <p class="ask-answer ask-thinking">
                      <span>{thinkingLine.value}</span>
                      <span class="ask-dot" aria-hidden="true" />
                      <span class="ask-dot" aria-hidden="true" />
                      <span class="ask-dot" aria-hidden="true" />
                    </p>
                  )}
              </div>
            )}
          </div>
          <form
            class="ask-ask-row"
            onSubmit={(e) => {
              e.preventDefault();
              ask();
            }}
          >
            <input
              ref={inputRef}
              type="text"
              class={`ask-input ${primed.value ? "is-primed" : ""}`}
              placeholder="Ask about this conversation…"
              aria-label="Ask a question about this conversation"
              maxLength={1000}
              disabled={asking.value}
            />
            <button
              type="submit"
              class="ask-send"
              disabled={asking.value}
              aria-label="Ask"
              data-tip="Ask"
              data-tip-align="right"
            >
              <i
                class={`fa ${
                  asking.value ? "fa-spinner fa-spin" : "fa-paper-plane"
                }`}
                aria-hidden="true"
              >
              </i>
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
