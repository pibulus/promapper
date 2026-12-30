/**
 * Pure presentational Topic Edge Inspector drawer.
 *
 * Lets the user re-tag relationship kind, flip direction, unlink endpoints,
 * or jump straight to either connected topic node.
 */

import { EDGE_KINDS, type EdgeKind, edgePhrase } from "@core/types/edge.ts";
import type { TopicNodeItem } from "./TopicNodeInspector.tsx";

const EDGE_KIND_ENTRIES = Object.entries(EDGE_KINDS) as [EdgeKind, string][];

export interface TopicEdgeSummary {
  id?: string;
  source_topic_id: string;
  target_topic_id: string;
  kind?: EdgeKind;
}

export interface TopicEdgeInspectorProps {
  edge: TopicEdgeSummary;
  edgeSource: TopicNodeItem | null;
  edgeTarget: TopicNodeItem | null;
  readOnly: boolean;
  onClose: () => void;
  onSetKind: (kind: EdgeKind | null) => void;
  onFlipDirection: () => void;
  onUnlink: () => void;
  onSelectEndpoint: (topicId: string) => void;
}

export default function TopicEdgeInspector({
  edge,
  edgeSource,
  edgeTarget,
  readOnly,
  onClose,
  onSetKind,
  onFlipDirection,
  onUnlink,
  onSelectEndpoint,
}: TopicEdgeInspectorProps) {
  const endpoints = [edgeSource, edgeTarget].filter(
    (t): t is TopicNodeItem => Boolean(t),
  );

  return (
    <aside class="topic-node-detail topic-edge-detail" aria-live="polite">
      <button
        type="button"
        class="topic-node-detail__close"
        onClick={onClose}
        aria-label="Close relationship details"
      >
        <i class="fa fa-xmark" aria-hidden="true"></i>
      </button>

      <div class="topic-node-detail__head">
        <div class="topic-node-detail__emoji">→</div>
        <div class="min-w-0 flex-1 pr-6">
          <h4>Connection</h4>
          <p class="topic-node-detail__sub">
            {(edgeSource || edgeTarget)
              ? `${edgeSource?.emoji || "•"} ${edgeSource?.label || "Topic"} ${
                edgePhrase(edge.kind)
              } ${edgeTarget?.emoji || "•"} ${edgeTarget?.label || "Topic"}.`
              : "Links two related topics."}
          </p>
        </div>
      </div>

      <div class="topic-node-detail__body">
        {/* Interactive 1-tap relationship kind switcher */}
        {edgeSource && edgeTarget && !readOnly && (
          <div class="topic-node-section">
            <div class="topic-node-section-label">Relationship type</div>
            <div class="topic-edge-kind-grid">
              {EDGE_KIND_ENTRIES.map(([kindKey, phrase]) => {
                const isCurrent = edge.kind === kindKey;
                return (
                  <button
                    type="button"
                    key={kindKey}
                    class={`topic-edge-kind-pill ${
                      isCurrent ? "is-active" : ""
                    }`}
                    onClick={() => onSetKind(isCurrent ? null : kindKey)}
                  >
                    {phrase}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {edgeSource && edgeTarget && !readOnly && (
          <div class="topic-node-detail__actions">
            <button
              type="button"
              class="topic-node-action"
              onClick={onFlipDirection}
            >
              <i class="fa fa-arrow-right" aria-hidden="true"></i>
              <span>Flip direction</span>
            </button>
            <button
              type="button"
              class="topic-node-action topic-node-action--recede"
              onClick={onUnlink}
            >
              <i class="fa fa-link-slash" aria-hidden="true"></i>
              <span>Unlink</span>
            </button>
          </div>
        )}

        <div class="topic-node-detail__links topic-edge-endpoints">
          {endpoints.map((topic) => (
            <button
              type="button"
              key={topic.id}
              class="topic-node-picker-chip"
              onClick={() => onSelectEndpoint(topic.id)}
            >
              <span>{topic.emoji || "•"}</span>
              <span>{topic.label}</span>
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}
