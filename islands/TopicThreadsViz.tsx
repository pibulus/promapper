/**
 * Topic Threads View — structured scannable lens over the topic graph.
 *
 * Registered alongside the interactive Map in utils/vizRegistry.ts. Ideal for
 * dense 12+ topic conversations and small mobile screens: shows hubs first,
 * typed directional relationships, voices, matching transcript excerpts,
 * related actions, and 1-tap bridges to Map / Actions / Ask.
 */

import { useSignal } from "@preact/signals";
import {
  canUndo,
  conversationData,
  isViewingShared,
  undoLastMutation,
} from "@signals/conversationStore.ts";
import {
  activeTopicId,
  askAboutTopic,
  jumpToTranscript,
  openTopicOnMap,
  setActiveTopic,
} from "@signals/topicLensStore.ts";
import { addActionItemFromTopic } from "@signals/actionItemsStore.ts";
import { edgePhrase } from "@core/types/edge.ts";
import { speakerColor } from "@core/theme/speakerColors.ts";
import { matchTopicEvidence } from "@utils/topicMatch.ts";
import { showToast, showUndoToast } from "@utils/toast.ts";

export default function TopicThreadsViz() {
  const query = useSignal("");
  const sortBy = useSignal<"hubs" | "az">("hubs");

  const data = conversationData.value;
  const nodes = data?.nodes ?? [];
  const edges = data?.edges ?? [];
  const speakers = data?.transcript?.speakers ?? [];

  if (nodes.length === 0) {
    return (
      <div class="topic-threads-shell">
        <div class="empty-state" style="min-height: 360px;">
          <div class="empty-state-icon">🌱</div>
          <div class="empty-state-text">
            No topics mapped yet. Add or record a few thoughts to grow the map.
          </div>
        </div>
      </div>
    );
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  const rows = nodes.map((node) => {
    const outgoing = edges
      .filter((e) => e.source_topic_id === node.id)
      .map((e) => ({
        edge: e,
        peer: nodeById.get(e.target_topic_id),
        direction: "out" as const,
      }))
      .filter((x) => Boolean(x.peer));

    const incoming = edges
      .filter((e) => e.target_topic_id === node.id)
      .map((e) => ({
        edge: e,
        peer: nodeById.get(e.source_topic_id),
        direction: "in" as const,
      }))
      .filter((x) => Boolean(x.peer));

    const evidence = matchTopicEvidence(node, data);
    const degree = outgoing.length + incoming.length;

    return { node, outgoing, incoming, degree, evidence };
  });

  const q = query.value.trim().toLowerCase();
  const filtered = rows
    .filter((row) => {
      if (!q) return true;
      if (row.node.label.toLowerCase().includes(q)) return true;
      if (row.node.aliases?.some((a) => a.toLowerCase().includes(q))) {
        return true;
      }
      if (row.evidence.voices.some((v) => v.toLowerCase().includes(q))) {
        return true;
      }
      if (
        row.evidence.mentions.some((m) => m.excerpt.toLowerCase().includes(q))
      ) {
        return true;
      }
      return false;
    })
    .sort((a, b) =>
      sortBy.value === "hubs"
        ? b.degree - a.degree || a.node.label.localeCompare(b.node.label)
        : a.node.label.localeCompare(b.node.label)
    );

  function createActionFor(label: string, primaryVoice?: string) {
    const id = addActionItemFromTopic({
      description: `Follow up on ${label}`,
      assignee: primaryVoice ?? null,
    });
    if (!id) return;
    if (canUndo()) {
      showUndoToast(`Added action for "${label}"`, undoLastMutation);
    } else {
      showToast(`Added action for "${label}"`, "success");
    }
  }

  return (
    <div class="topic-threads-shell">
      <div class="topic-threads-toolbar">
        <div class="topic-threads-search">
          <i class="fa fa-magnifying-glass" aria-hidden="true"></i>
          <input
            type="search"
            value={query.value}
            onInput={(e) => query.value = (e.target as HTMLInputElement).value}
            placeholder="Filter topics, voices, quotes…"
            aria-label="Filter topics"
          />
          {query.value && (
            <button
              type="button"
              class="topic-threads-search-clear"
              onClick={() => (query.value = "")}
              aria-label="Clear filter"
            >
              <i class="fa fa-xmark" aria-hidden="true"></i>
            </button>
          )}
        </div>
        <div
          class="topic-threads-sort"
          role="group"
          aria-label="Sort topics"
        >
          <button
            type="button"
            class={sortBy.value === "hubs" ? "is-active" : ""}
            onClick={() => (sortBy.value = "hubs")}
          >
            Hubs
          </button>
          <button
            type="button"
            class={sortBy.value === "az" ? "is-active" : ""}
            onClick={() => (sortBy.value = "az")}
          >
            A–Z
          </button>
        </div>
      </div>

      {filtered.length === 0
        ? (
          <div class="topic-threads-empty">
            No topics match "{query.value}".
          </div>
        )
        : (
          <div class="topic-threads-grid">
            {filtered.map(({ node, outgoing, incoming, degree, evidence }) => {
              const isSelected = activeTopicId.value === node.id;
              const topMention = evidence.mentions[0];
              return (
                <article
                  key={node.id}
                  class={`topic-thread-card ${isSelected ? "is-active" : ""}`}
                  onClick={() => setActiveTopic(isSelected ? null : node.id)}
                >
                  <header class="topic-thread-card__head">
                    <span
                      class="topic-thread-card__emoji"
                      style={node.color
                        ? { borderColor: node.color }
                        : undefined}
                    >
                      {node.emoji || "✨"}
                    </span>
                    <div class="min-w-0 flex-1">
                      <h4>{node.label}</h4>
                      <span class="topic-thread-card__meta">
                        {degree} {degree === 1 ? "link" : "links"}
                        {evidence.mentions.length > 0 &&
                          ` · ${evidence.mentions.length} ${
                            evidence.mentions.length === 1
                              ? "mention"
                              : "mentions"
                          }`}
                        {evidence.relatedActions.length > 0 &&
                          ` · ${evidence.relatedActions.length} ${
                            evidence.relatedActions.length === 1
                              ? "action"
                              : "actions"
                          }`}
                      </span>
                    </div>
                  </header>

                  {evidence.voices.length > 0 && (
                    <div class="topic-thread-card__voices">
                      {evidence.voices.slice(0, 4).map((voice) => (
                        <span key={voice} class="topic-voice-pill">
                          <span
                            class="topic-voice-pill__dot"
                            style={{
                              backgroundColor: speakerColor(voice, speakers),
                            }}
                          />
                          {voice}
                        </span>
                      ))}
                    </div>
                  )}

                  {topMention && (
                    <button
                      type="button"
                      class="topic-thread-card__quote"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveTopic(node.id);
                        jumpToTranscript(topMention.turnIndex, node.label);
                      }}
                    >
                      {topMention.speaker && (
                        <strong>{topMention.speaker}:</strong>
                      )}
                      <span>“{topMention.excerpt}”</span>
                    </button>
                  )}

                  {(outgoing.length > 0 || incoming.length > 0) && (
                    <div class="topic-thread-card__edges">
                      {outgoing.map(({ edge, peer }) => (
                        <button
                          type="button"
                          key={edge.id || `out-${peer!.id}`}
                          class="topic-thread-edge-chip"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveTopic(peer!.id);
                          }}
                        >
                          <span class="topic-thread-edge-chip__verb">
                            → {edgePhrase(edge.kind)}
                          </span>
                          <span>
                            {peer!.emoji || "•"} {peer!.label}
                          </span>
                        </button>
                      ))}
                      {incoming.map(({ edge, peer }) => (
                        <button
                          type="button"
                          key={edge.id || `in-${peer!.id}`}
                          class="topic-thread-edge-chip"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveTopic(peer!.id);
                          }}
                        >
                          <span class="topic-thread-edge-chip__verb">
                            ← {peer!.emoji || "•"} {peer!.label}{" "}
                            {edgePhrase(edge.kind)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  <footer class="topic-thread-card__foot">
                    <button
                      type="button"
                      class="topic-thread-foot-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        openTopicOnMap(node.id);
                      }}
                    >
                      <i class="fa fa-diagram-project" aria-hidden="true"></i>
                      <span>On map</span>
                    </button>
                    {!isViewingShared.value && (
                      <button
                        type="button"
                        class="topic-thread-foot-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          createActionFor(node.label, evidence.voices[0]);
                        }}
                      >
                        <i class="fa fa-list-check" aria-hidden="true"></i>
                        <span>+ Action</span>
                      </button>
                    )}
                    <button
                      type="button"
                      class="topic-thread-foot-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        askAboutTopic(node.label);
                      }}
                    >
                      <i class="fa fa-comment" aria-hidden="true"></i>
                      <span>Ask</span>
                    </button>
                  </footer>
                </article>
              );
            })}
          </div>
        )}
    </div>
  );
}
