/**
 * Export Context Builder
 *
 * Turns the full ConversationData into a rich, structured context block for the
 * AI export prompts — title, summary, open + completed action items (with
 * assignee/due/AI-checkoff reason), the topic map + its connections, and the
 * transcript. Without this, every export re-derives everything from raw
 * transcript; with it, a "Meeting Minutes" or "Action Plan" already knows the
 * project's shape. Pure + framework-agnostic.
 */

import type { ConversationData } from "../types/conversation-data.ts";
import { edgePhrase } from "../types/edge.ts";

type ActionItem = ConversationData["actionItems"][number] & {
  checked_reason?: string;
};
type TopicNode = ConversationData["nodes"][number];
type TopicEdge = ConversationData["edges"][number];

function formatActionItemList(items: ActionItem[]): string {
  return items
    .map((item) => {
      const meta = [
        item.assignee ? `assignee: ${item.assignee}` : "",
        item.due_date ? `due: ${item.due_date}` : "",
        item.checked_reason ? `reason: ${item.checked_reason}` : "",
      ]
        .filter(Boolean)
        .join("; ");
      return `- ${item.description}${meta ? ` (${meta})` : ""}`;
    })
    .join("\n");
}

function formatActionItems(items: ActionItem[]): string {
  const open = items.filter((i) => i.status !== "completed");
  const completed = items.filter((i) => i.status === "completed");
  return [
    open.length ? `OPEN ACTION ITEMS:\n${formatActionItemList(open)}` : "",
    completed.length
      ? `COMPLETED ACTION ITEMS:\n${formatActionItemList(completed)}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function formatTopics(nodes: TopicNode[], edges: TopicEdge[]): string {
  const labelById = new Map(nodes.map((n) => [n.id, n.label]));
  const topicList = nodes
    .map((n) => `- ${n.emoji ? `${n.emoji} ` : ""}${n.label}`)
    .join("\n");
  const edgeList = edges
    .map((e) => {
      const source = labelById.get(e.source_topic_id);
      const target = labelById.get(e.target_topic_id);
      return source && target
        ? `- ${source} ${edgePhrase(e.kind, "->")} ${target}`
        : "";
    })
    .filter(Boolean)
    .join("\n");
  return [
    `TOPICS:\n${topicList}`,
    edgeList ? `TOPIC CONNECTIONS:\n${edgeList}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Build the rich export context. Falls back to `fallbackText` when there's no
 * usable conversation (keeps the simple text-only path working).
 */
export function buildExportContext(
  data: ConversationData | null | undefined,
  fallbackText = "",
): string {
  if (!data) return fallbackText;

  const title = data.conversation?.title?.trim() ?? "";
  const summary = data.summary?.trim() ?? "";
  const transcript = (data.transcript?.text || data.conversation?.transcript ||
    fallbackText || "").trim();
  const actionItems = Array.isArray(data.actionItems) ? data.actionItems : [];
  const nodes = Array.isArray(data.nodes) ? data.nodes : [];
  const edges = Array.isArray(data.edges) ? data.edges : [];
  const notes = data.notes?.trim() ?? "";
  const magpieItems = Array.isArray(data.magpie) ? data.magpie : [];
  const magpieBlock = magpieItems
    .map((m) => {
      if (m.kind === "file") {
        return m.name ? `- [Attached file] ${m.name}` : "";
      }
      const val = (m.value || "").trim();
      return val ? `- (${m.kind}) ${val}` : "";
    })
    .filter(Boolean)
    .join("\n");

  const block = [
    title ? `PROJECT TITLE:\n${title}` : "",
    summary ? `CURRENT SUMMARY:\n${summary}` : "",
    actionItems.length ? formatActionItems(actionItems as ActionItem[]) : "",
    nodes.length ? formatTopics(nodes, edges) : "",
    notes ? `USER NOTES:\n${notes}` : "",
    magpieBlock ? `SAVED REFERENCES & LINKS:\n${magpieBlock}` : "",
    transcript ? `TRANSCRIPT:\n${transcript}` : "",
  ]
    .filter(Boolean)
    .join("\n\n---\n\n");

  return block || fallbackText;
}

/**
 * Zero-latency ($0, offline-ready) structured Markdown export directly from the
 * live board state — with GitHub checkboxes, @assignees, topics, notes, and transcript.
 */
export function buildInstantBoardMarkdown(
  data: ConversationData | null | undefined,
  fallbackText = "",
): string {
  if (!data) return fallbackText.trim();

  const title = data.conversation?.title?.trim() || "Project Map";
  const summary = data.summary?.trim() ?? "";
  const actionItems = Array.isArray(data.actionItems) ? data.actionItems : [];
  const open = actionItems.filter((i) => i.status !== "completed");
  const done = actionItems.filter((i) => i.status === "completed");
  const nodes = Array.isArray(data.nodes) ? data.nodes : [];
  const edges = Array.isArray(data.edges) ? data.edges : [];
  const notes = data.notes?.trim() ?? "";
  const magpie = Array.isArray(data.magpie) ? data.magpie : [];
  const transcript = (data.transcript?.text || data.conversation?.transcript ||
    fallbackText || "").trim();

  const sections: string[] = [`# ${title}`];

  if (summary) {
    sections.push(`## Summary\n\n${summary}`);
  }

  if (open.length > 0 || done.length > 0) {
    const lines: string[] = ["## Action Items"];
    const fmt = (item: ActionItem, checked: boolean) => {
      const tags = [
        item.assignee ? `@${item.assignee}` : "",
        item.due_date ? `due ${item.due_date}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return `- [${checked ? "x" : " "}] ${item.description}${
        tags ? ` *(${tags})*` : ""
      }`;
    };
    if (open.length > 0) {
      lines.push("", ...open.map((i) => fmt(i as ActionItem, false)));
    }
    if (done.length > 0) {
      lines.push(
        "",
        "### Completed",
        ...done.map((i) => fmt(i as ActionItem, true)),
      );
    }
    sections.push(lines.join("\n"));
  }

  if (nodes.length > 0) {
    const labelById = new Map(nodes.map((n) => [n.id, n.label]));
    const topicLines = [
      "## Topics",
      "",
      ...nodes.map((n) => `- ${n.emoji ? `${n.emoji} ` : ""}**${n.label}**`),
    ];
    const connLines = edges
      .map((e) => {
        const src = labelById.get(e.source_topic_id);
        const tgt = labelById.get(e.target_topic_id);
        return src && tgt ? `- ${src} *${edgePhrase(e.kind, "→")}* ${tgt}` : "";
      })
      .filter(Boolean);
    if (connLines.length > 0) {
      topicLines.push("", "### Connections", ...connLines);
    }
    sections.push(topicLines.join("\n"));
  }

  if (notes) {
    sections.push(`## Notes\n\n${notes}`);
  }

  const refLines = magpie
    .filter((m) => m.kind !== "file" && m.value?.trim())
    .map((m) => `- ${m.value.trim()}`);
  if (refLines.length > 0) {
    sections.push(`## References\n\n${refLines.join("\n")}`);
  }

  if (transcript) {
    sections.push(`## Transcript\n\n${transcript}`);
  }

  return sections.join("\n\n");
}
