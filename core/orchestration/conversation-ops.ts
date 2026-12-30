/**
 * Conversation Operations
 *
 * Pure, framework-neutral transforms over ConversationData. These return a NEW
 * ConversationData (never mutate the input) so signal/state layers can assign
 * the result directly. Keeping them here makes the domain logic unit-testable
 * and gives islands/stores a single source of truth for these mutations.
 */

import type { ConversationData } from "../types/conversation-data.ts";
import { type EdgeKind, normalizeEdgeKind } from "../types/edge.ts";
import { normalizeDescription } from "./append-merge.ts";
import { extractSpeakers } from "../ai/helpers.ts";

// ===================================================================
// DELETE MEMORY (tombstones)
// Merge got alias memory so appends stop resurrecting merged-away topics;
// deletes get the same courtesy. Stored pre-normalized (via the SAME
// normalizeDescription the append remap uses) so storage and matching can
// never drift apart.
// ===================================================================

const TOMBSTONE_CAP = 200;

function addTombstones(
  list: string[] | undefined,
  labels: string[],
): string[] {
  const seen = new Set(list ?? []);
  const next = [...(list ?? [])];
  for (const raw of labels) {
    const key = normalizeDescription(raw);
    if (key && !seen.has(key)) {
      seen.add(key);
      next.push(key);
    }
  }
  return next.slice(-TOMBSTONE_CAP);
}

/** Returns the SAME reference when nothing matched, so callers can cheaply
 * skip the spread. A manual re-add of a deleted name is the user changing
 * their mind — the tombstone must go, or the new topic/action would be
 * silently dropped on the next append. */
function clearTombstone(
  list: string[] | undefined,
  label: string,
): string[] | undefined {
  if (!list?.length) return list;
  const key = normalizeDescription(label);
  const next = list.filter((t) => t !== key);
  return next.length === list.length ? list : next;
}

type ActionItem = ConversationData["actionItems"][number];
type TopicNode = ConversationData["nodes"][number];
type TopicEdge = ConversationData["edges"][number];

/**
 * Replace the action item list (e.g. after reorder/edit/delete in the UI).
 */
export function updateActionItems(
  data: ConversationData,
  actionItems: ActionItem[],
): ConversationData {
  // Every UI mutation is a whole-list replace, so deletes have no op of their
  // own — diff here instead. Removing a PENDING item is the user rejecting the
  // task — tombstone it so a later append can't resurrect it. Removing a
  // COMPLETED item (clear-done) is just decluttering: no tombstone, so a
  // genuinely recurring task can be extracted fresh next time it comes up.
  // Newly-added items clear any matching tombstone (the user changed their mind).
  const nextIds = new Set(actionItems.map((i) => i.id));
  const prevIds = new Set(data.actionItems.map((i) => i.id));
  const removed = data.actionItems.filter(
    (i) => !nextIds.has(i.id) && i.status !== "completed",
  );
  const added = actionItems.filter((i) => !prevIds.has(i.id));
  let tombs = data.deletedActionDescriptions;
  if (removed.length) {
    tombs = addTombstones(tombs, removed.map((i) => i.description));
  }
  for (const item of added) tombs = clearTombstone(tombs, item.description);
  return {
    ...data,
    actionItems,
    ...(tombs !== data.deletedActionDescriptions
      ? { deletedActionDescriptions: tombs }
      : {}),
  };
}

/**
 * Rebuild an item without ai_checked/checked_reason and with a new status +
 * updated_at stamp. A manual status change is the user overriding the AI, so
 * the item must no longer count as AI-decided — otherwise a later append's
 * status reconciliation could silently re-flip it. Every manual status
 * mutation (single toggle, bulk complete) funnels through here so the guard
 * can't drift between call sites.
 */
function withManualStatus(
  item: ActionItem,
  status: ActionItem["status"],
  now: string,
): ActionItem {
  const { ai_checked: _ai, checked_reason: _reason, ...rest } = item as
    & ActionItem
    & { ai_checked?: boolean; checked_reason?: string };
  return { ...rest, status, updated_at: now };
}

/**
 * Toggle one action item's completed/pending status within a plain item list.
 * List-level twin of toggleActionItemStatus for callers that hold items
 * without the surrounding ConversationData (the card's local state).
 */
export function toggleActionItemInList(
  items: ActionItem[],
  id: string,
  now: string,
): ActionItem[] {
  return items.map((item) =>
    item.id === id
      ? withManualStatus(
        item,
        item.status === "completed" ? "pending" : "completed",
        now,
      )
      : item
  );
}

/**
 * Toggle a single action item's completed/pending status by id, stamping
 * updated_at and clearing the AI-attribution flags (see withManualStatus).
 */
export function toggleActionItemStatus(
  data: ConversationData,
  id: string,
  now: string,
): ConversationData {
  return {
    ...data,
    actionItems: toggleActionItemInList(data.actionItems, id, now),
  };
}

/**
 * Complete every pending item (bulk "Complete all" / "Mark all done").
 * Already-completed items are untouched — their AI attribution survives.
 */
export function completeAllActionItems(
  items: ActionItem[],
  now: string,
): ActionItem[] {
  return items.map((item) =>
    item.status === "pending" ? withManualStatus(item, "completed", now) : item
  );
}

/**
 * Drop every completed item (bulk "Clear done").
 */
export function clearCompletedActionItems(items: ActionItem[]): ActionItem[] {
  return items.filter((item) => item.status !== "completed");
}

/**
 * Rename a speaker everywhere it appears: transcript text, conversation
 * transcript copy, speakers list, action item assignees, and summary mentions.
 * No-op for empty/identical rename. Returns same object reference when nothing changes.
 */
export function renameSpeaker(
  data: ConversationData,
  oldName: string,
  newName: string,
): ConversationData {
  const trimmedNew = newName.trim();
  if (!oldName || !trimmedNew || oldName === trimmedNew) return data;

  const escapedOldName = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const speakerPrefix = new RegExp(`(^|\\n)${escapedOldName}:`, "g");

  const updatedText = data.transcript.text.replace(
    speakerPrefix,
    `$1${trimmedNew}:`,
  );
  const updatedConversationTranscript = data.conversation.transcript.replace(
    speakerPrefix,
    `$1${trimmedNew}:`,
  );
  const nextSpeakers = data.transcript.speakers.map((speaker) =>
    speaker === oldName ? trimmedNew : speaker
  );

  // Update action item assignees — exact match only (case-sensitive).
  const nextActionItems = data.actionItems.map((item) => {
    let nextItem = item;
    if (item.assignee === oldName) {
      nextItem = { ...nextItem, assignee: trimmedNew };
    }
    // Also replace inside description
    if (nextItem.description.includes(oldName)) {
      nextItem = {
        ...nextItem,
        description: nextItem.description.replaceAll(oldName, trimmedNew),
      };
    }
    return nextItem;
  });

  // Cascade to nodes (labels and aliases)
  const nextNodes = data.nodes.map((node) => {
    let nextNode = node;
    if (node.label.includes(oldName)) {
      nextNode = {
        ...nextNode,
        label: node.label.replaceAll(oldName, trimmedNew),
      };
    }
    if (node.aliases?.some((a) => a.includes(oldName))) {
      nextNode = {
        ...nextNode,
        aliases: node.aliases.map((a) => a.replaceAll(oldName, trimmedNew)),
      };
    }
    return nextNode;
  });

  // Update summary if it mentions the speaker by name. Uses word boundaries
  // so "Bob" doesn't match "Bobby" but does match "Bob's" or "Bob,".
  const speakerMention = new RegExp(
    `\\b${escapedOldName}\\b`,
    "g",
  );
  const nextSummary = data.summary
    ? data.summary.replace(speakerMention, trimmedNew)
    : data.summary;

  return {
    ...data,
    conversation: {
      ...data.conversation,
      transcript: updatedConversationTranscript,
    },
    transcript: {
      ...data.transcript,
      text: updatedText,
      speakers: Array.from(new Set(nextSpeakers)),
    },
    nodes: nextNodes,
    actionItems: nextActionItems,
    summary: nextSummary,
  };
}

/**
 * Collapse back-to-back lines attributed to the exact same `targetSpeaker` into
 * a single utterance turn, without crossing blank lines or `--- New Recording ---`
 * section dividers. Keeps merged transcripts tidy instead of repeating
 * "Speaker1: ..." on every sentence after folding noisy diarization splits.
 */
function collapseAdjacentSpeakerLines(
  text: string,
  targetSpeaker: string,
): string {
  const escaped = targetSpeaker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const targetPrefix = new RegExp(`^${escaped}:\\s*(.*)$`);
  const lines = text.split("\n");
  const out: string[] = [];
  let prevWasTarget = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^---\s*New Recording\s*---$/i.test(trimmed)) {
      out.push(line);
      prevWasTarget = false;
      continue;
    }
    const match = targetPrefix.exec(line);
    if (match) {
      const spoken = match[1].trim();
      if (prevWasTarget && out.length > 0 && spoken) {
        out[out.length - 1] = `${out[out.length - 1].trimEnd()} ${spoken}`;
      } else {
        out.push(line);
      }
      prevWasTarget = true;
    } else {
      out.push(line);
      prevWasTarget = false;
    }
  }
  return out.join("\n");
}

/**
 * Merge one or more speakers into `targetSpeaker` across transcript, speakers
 * list, action items, nodes, and summary — then collapse newly adjacent turns
 * by `targetSpeaker` so fractured diarization reads cleanly again.
 */
export function mergeSpeakers(
  data: ConversationData,
  sourceSpeakers: readonly string[],
  targetSpeaker: string,
): ConversationData {
  const trimmedTarget = targetSpeaker.trim();
  if (!trimmedTarget) return data;
  const sources = Array.from(
    new Set(
      sourceSpeakers
        .map((s) => s.trim())
        .filter((s) => Boolean(s) && s !== trimmedTarget),
    ),
  );
  if (sources.length === 0) return data;

  let next = data;
  for (const source of sources) {
    next = renameSpeaker(next, source, trimmedTarget);
  }
  if (next === data) return data;

  const collapsedText = collapseAdjacentSpeakerLines(
    next.transcript.text,
    trimmedTarget,
  );
  const collapsedConvText = collapseAdjacentSpeakerLines(
    next.conversation.transcript,
    trimmedTarget,
  );
  return {
    ...next,
    conversation: {
      ...next.conversation,
      transcript: collapsedConvText,
    },
    transcript: {
      ...next.transcript,
      text: collapsedText,
    },
  };
}

/**
 * Reassign a single transcript line (by 0-based line index in transcript.text)
 * to `newSpeaker`. Useful when diarization misattributed just one line without
 * merging two entire voices. Updates speakers list cleanly.
 */
export function reassignTurnSpeaker(
  data: ConversationData,
  lineIndex: number,
  newSpeaker: string,
): ConversationData {
  const trimmedNew = newSpeaker.trim();
  if (!trimmedNew || !Number.isInteger(lineIndex) || lineIndex < 0) return data;

  const lines = data.transcript.text.split("\n");
  if (lineIndex >= lines.length) return data;

  const original = lines[lineIndex];
  const knownPattern = data.transcript.speakers
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const knownRe = knownPattern
    ? new RegExp(`^(${knownPattern}):\\s*(.*)$`)
    : null;
  const fallbackRe = /^([\p{L}\p{N}\s\-'()]+):\s*(.*)$/u;

  let rest = original;
  let oldSpeaker: string | null = null;
  const km = knownRe?.exec(original);
  if (km) {
    oldSpeaker = km[1];
    rest = km[2];
  } else {
    const fm = fallbackRe.exec(original);
    if (fm) {
      oldSpeaker = fm[1].trim();
      rest = fm[2];
    }
  }

  if (oldSpeaker === trimmedNew) return data;

  const updatedLines = [...lines];
  updatedLines[lineIndex] = rest ? `${trimmedNew}: ${rest}` : `${trimmedNew}:`;
  const updatedText = updatedLines.join("\n");

  // Recompute speakers while preserving order of surviving speakers
  const presentInText = new Set(extractSpeakers(updatedText));
  const nextSpeakers = data.transcript.speakers.filter((s) =>
    presentInText.has(s)
  );
  if (!nextSpeakers.includes(trimmedNew)) {
    nextSpeakers.push(trimmedNew);
  }
  for (const s of presentInText) {
    if (!nextSpeakers.includes(s)) nextSpeakers.push(s);
  }

  return {
    ...data,
    conversation: {
      ...data.conversation,
      transcript: updatedText,
    },
    transcript: {
      ...data.transcript,
      text: updatedText,
      speakers: nextSpeakers,
    },
  };
}

/**
 * Replace the topic graph (nodes + edges) with a freshly generated remap/lens,
 * clearing stale node positions so the new constellation lays out cleanly.
 */
export function replaceTopicMap(
  data: ConversationData,
  nodes: TopicNode[],
  edges: TopicEdge[],
  mapLens?: string,
): ConversationData {
  return {
    ...data,
    nodes,
    edges,
    ...(mapLens !== undefined ? { mapLens } : {}),
  };
}

// ===================================================================
// TOPIC GRAPH
// ===================================================================

/**
 * Drop self-loops and duplicate edges (same source->target) from an edge list,
 * keeping the first occurrence. Used after a merge rewires endpoints.
 */
function dedupeEdges(edges: TopicEdge[]): TopicEdge[] {
  const seen = new Set<string>();
  const out: TopicEdge[] = [];
  for (const edge of edges) {
    if (edge.source_topic_id === edge.target_topic_id) continue; // self loop
    const key = `${edge.source_topic_id}->${edge.target_topic_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(edge);
  }
  return out;
}

/**
 * Merge the source topic into the target topic (drag-to-merge). The source node
 * is removed; every edge touching source is rewired to target; resulting
 * self-loops and duplicate edges are dropped. promapper edge fields (id,
 * conversation_id, created_at) are preserved on the surviving edges. No-op if
 * either id is missing/unknown or both are the same.
 */
export function mergeTopics(
  data: ConversationData,
  sourceId: string,
  targetId: string,
): ConversationData {
  if (!sourceId || !targetId || sourceId === targetId) return data;
  const ids = new Set(data.nodes.map((n) => n.id));
  if (!ids.has(sourceId) || !ids.has(targetId)) return data;

  // The survivor remembers what it absorbed: the merged-away label (and any
  // aliases IT had already absorbed) become aliases, so the next append
  // routes those names back here instead of resurrecting the dead topic.
  // Merge = "these words mean the same thing in this project."
  const source = data.nodes.find((n) => n.id === sourceId)!;
  const target = data.nodes.find((n) => n.id === targetId)!;
  const norm = (s: string) => s.trim().toLowerCase();
  const seen = new Set([norm(target.label)]);
  const aliases = [
    ...(target.aliases ?? []),
    source.label,
    ...(source.aliases ?? []),
  ].filter((alias) => {
    const key = norm(alias);
    if (!alias.trim() || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const nodes = data.nodes
    .filter((n) => n.id !== sourceId)
    .map((n) => n.id === targetId && aliases.length ? { ...n, aliases } : n);
  const rewired = data.edges.map((edge) => ({
    ...edge,
    source_topic_id: edge.source_topic_id === sourceId
      ? targetId
      : edge.source_topic_id,
    target_topic_id: edge.target_topic_id === sourceId
      ? targetId
      : edge.target_topic_id,
  }));

  return { ...data, nodes, edges: dedupeEdges(rewired) };
}

/**
 * Longest a topic label may be. A node label is rendered as centered SVG text
 * with no wrapping/clipping, so an unbounded label (a pasted paragraph, a
 * fat-fingered rename) spills off the canvas and breaks the fit-to-view math.
 * Cap it at the data layer so every caller (rename prompt, add-form, AI) is safe.
 */
export const MAX_LABEL_LENGTH = 60;

/**
 * Rename a topic node's label by id. No-op for empty/identical labels.
 * Clamps to MAX_LABEL_LENGTH so a runaway label can't overflow the graph.
 */
export function renameTopic(
  data: ConversationData,
  id: string,
  label: string,
): ConversationData {
  const trimmed = label.trim().slice(0, MAX_LABEL_LENGTH);
  if (!id || !trimmed) return data;
  let changed = false;
  const nodes = data.nodes.map((node) => {
    if (node.id === id && node.label !== trimmed) {
      changed = true;
      return { ...node, label: trimmed };
    }
    return node;
  });
  if (!changed) return data;
  // Renaming TO a tombstoned name is the user bringing it back on purpose.
  const cleared = clearTombstone(data.deletedTopicLabels, trimmed);
  return {
    ...data,
    nodes,
    ...(cleared !== data.deletedTopicLabels
      ? { deletedTopicLabels: cleared }
      : {}),
  };
}

/**
 * Add a topic node. Pure sibling to renameTopic/deleteTopic so a manual add goes
 * through the same audited, undoable path as every other graph mutation instead
 * of a hand-rolled spread in the island. Caps the label, defaults emoji/color,
 * and mints a stable id. No-op (returns same ref) on an empty label.
 */
export function addTopic(
  data: ConversationData,
  input: { label: string; emoji?: string; color?: string },
): { data: ConversationData; id: string | null } {
  const label = input.label.trim().slice(0, MAX_LABEL_LENGTH);
  if (!label) return { data, id: null };
  const id = `manual_${crypto.randomUUID()}`;
  const node = {
    id,
    label,
    emoji: (input.emoji?.trim() || "✨").slice(0, 16),
    color: input.color?.trim() || "#E8839C",
  };
  const cleared = clearTombstone(data.deletedTopicLabels, label);
  return {
    data: {
      ...data,
      nodes: [...data.nodes, node],
      ...(cleared !== data.deletedTopicLabels
        ? { deletedTopicLabels: cleared }
        : {}),
    },
    id,
  };
}

/**
 * Delete a topic node by id and any edges touching it.
 */
export function deleteTopic(
  data: ConversationData,
  id: string,
): ConversationData {
  const gone = data.nodes.find((n) => n.id === id);
  if (!id || !gone) return data;
  const nodes = data.nodes.filter((n) => n.id !== id);
  const edges = data.edges.filter(
    (e) => e.source_topic_id !== id && e.target_topic_id !== id,
  );
  // Tombstone the label AND everything it had absorbed — deleting a survivor
  // means every name it answered to should stay gone.
  const deletedTopicLabels = addTombstones(data.deletedTopicLabels, [
    gone.label,
    ...(gone.aliases ?? []),
  ]);
  return { ...data, nodes, edges, deletedTopicLabels };
}

/**
 * Remove a single connection (edge) between two topics, leaving both topics in
 * place. Matches the edge by its source/target pair (order-independent), so it
 * works whether or not the edge carries an explicit id — and because mapEdges
 * dedupes pairs, a pair identifies at most one edge. Used to sever a spurious
 * link the AI drew. No-op if no such edge exists.
 */
export function deleteEdge(
  data: ConversationData,
  sourceId: string,
  targetId: string,
): ConversationData {
  if (!sourceId || !targetId) return data;
  const matches = (e: ConversationData["edges"][number]) =>
    (e.source_topic_id === sourceId && e.target_topic_id === targetId) ||
    (e.source_topic_id === targetId && e.target_topic_id === sourceId);
  if (!data.edges.some(matches)) return data;
  return { ...data, edges: data.edges.filter((e) => !matches(e)) };
}

/**
 * Connect two existing topics with an optional semantic edge kind.
 * Prevents self-loops and duplicate pairs: if an edge between the two topics
 * already exists (in either direction), updates its direction/kind in place.
 * No-op if either node id is unknown or equal.
 */
export function addEdge(
  data: ConversationData,
  input: {
    sourceId: string;
    targetId: string;
    kind?: EdgeKind | null;
    color?: string;
  },
): { data: ConversationData; id: string | null } {
  const { sourceId, targetId } = input;
  if (!sourceId || !targetId || sourceId === targetId) {
    return { data, id: null };
  }
  const nodeIds = new Set(data.nodes.map((n) => n.id));
  if (!nodeIds.has(sourceId) || !nodeIds.has(targetId)) {
    return { data, id: null };
  }
  const normalizedKind = normalizeEdgeKind(input.kind);
  const existingIdx = data.edges.findIndex(
    (e) =>
      (e.source_topic_id === sourceId && e.target_topic_id === targetId) ||
      (e.source_topic_id === targetId && e.target_topic_id === sourceId),
  );
  if (existingIdx >= 0) {
    const existing = data.edges[existingIdx];
    const updated: TopicEdge = {
      ...existing,
      source_topic_id: sourceId,
      target_topic_id: targetId,
    };
    if (input.kind !== undefined) {
      if (normalizedKind) updated.kind = normalizedKind;
      else delete updated.kind;
    }
    const edges = data.edges.map((e, i) => (i === existingIdx ? updated : e));
    return { data: { ...data, edges }, id: updated.id ?? null };
  }
  const id = `edge_${crypto.randomUUID()}`;
  const edge: TopicEdge = {
    id,
    source_topic_id: sourceId,
    target_topic_id: targetId,
    color: input.color?.trim() || "#1e1714",
    ...(normalizedKind ? { kind: normalizedKind } : {}),
  };
  return {
    data: { ...data, edges: [...data.edges, edge] },
    id,
  };
}

/**
 * Update an existing edge's relationship kind and/or reverse its direction
 * (source_topic_id <-> target_topic_id). Matches pair order-independently.
 */
export function updateEdge(
  data: ConversationData,
  sourceId: string,
  targetId: string,
  patch: { kind?: EdgeKind | null; reverse?: boolean },
): ConversationData {
  if (!sourceId || !targetId) return data;
  let changed = false;
  const edges = data.edges.map((e) => {
    const matches =
      (e.source_topic_id === sourceId && e.target_topic_id === targetId) ||
      (e.source_topic_id === targetId && e.target_topic_id === sourceId);
    if (!matches) return e;
    const next: TopicEdge = { ...e };
    if (patch.reverse) {
      next.source_topic_id = e.target_topic_id;
      next.target_topic_id = e.source_topic_id;
      changed = true;
    }
    if (patch.kind !== undefined) {
      const normalized = normalizeEdgeKind(patch.kind);
      if (normalized && next.kind !== normalized) {
        next.kind = normalized;
        changed = true;
      } else if (!normalized && next.kind !== undefined) {
        delete next.kind;
        changed = true;
      }
    }
    return next;
  });
  return changed ? { ...data, edges } : data;
}

/**
 * Update a topic node's emoji glyph. No-op for empty/unchanged emoji.
 */
export function updateTopicEmoji(
  data: ConversationData,
  id: string,
  emoji: string,
): ConversationData {
  const trimmed = emoji.trim().slice(0, 16);
  if (!id || !trimmed) return data;
  let changed = false;
  const nodes = data.nodes.map((node) => {
    if (node.id === id && node.emoji !== trimmed) {
      changed = true;
      return { ...node, emoji: trimmed };
    }
    return node;
  });
  return changed ? { ...data, nodes } : data;
}

/**
 * Append a single pending action item (used when spinning off an action
 * straight from a Topic Map node). Clears any matching delete tombstone.
 */
export function addActionItem(
  data: ConversationData,
  input: {
    description: string;
    assignee?: string | null;
    due_date?: string | null;
    color?: string | null;
    now?: string;
  },
): { data: ConversationData; id: string | null } {
  const description = input.description.trim();
  if (!description) return { data, id: null };
  const stamp = input.now ?? new Date().toISOString();
  const id = `action_${crypto.randomUUID()}`;
  const item: ConversationData["actionItems"][number] = {
    id,
    conversation_id: data.conversation.id ?? "",
    description,
    assignee: input.assignee?.trim() || null,
    due_date: input.due_date?.trim() || null,
    ...(input.color ? { color: input.color } : {}),
    status: "pending",
    created_at: stamp,
    updated_at: stamp,
  };
  const cleared = clearTombstone(data.deletedActionDescriptions, description);
  return {
    data: {
      ...data,
      actionItems: [item, ...data.actionItems],
      ...(cleared !== data.deletedActionDescriptions
        ? { deletedActionDescriptions: cleared }
        : {}),
    },
    id,
  };
}

/**
 * Persist node positions from the graph layout back onto the nodes, so the graph
 * does not re-scramble on reload. Positions arrive as an id -> {x,y} map.
 */
export function persistTopicPositions(
  data: ConversationData,
  positions: Record<string, { x: number; y: number }>,
): ConversationData {
  let changed = false;
  const nodes = data.nodes.map((node) => {
    const pos = positions[node.id];
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      changed = true;
      return { ...node, position: { x: pos.x, y: pos.y } } as TopicNode;
    }
    return node;
  });
  return changed ? { ...data, nodes } : data;
}
