/**
 * Append Reconcile — protect in-flight user edits from the append round-trip.
 *
 * THE PROBLEM (audit Findings 2/3/5). An append API call takes 5-10s. The client
 * sends a request-time snapshot (existingNodes/edges/actionItems/summary) and the
 * server merges the new AI extraction against THAT snapshot. But the user can keep
 * editing during the round-trip — toggle an action item, delete a topic, drag a
 * node, rename a speaker. Those edits land on the live signal but NOT in the
 * snapshot the server saw, so a raw `conversationData.value = result` clobbers
 * them. This reconciles the user's in-flight delta back on top of the server
 * result instead.
 *
 * THE SHAPE — entity-keyed three-way merge (like git):
 *   BASE   = the request-time snapshot the server merged against
 *   THEIRS = the server result (authoritative for AI growth + status checkoffs)
 *   MINE   = the current signal (BASE + the user's in-flight edits)
 * For each entity we ask "who changed it relative to BASE" and apply a
 * deterministic rule. Server wins for AI-derived growth; user wins for their
 * manual in-flight edits to entities that already existed.
 *
 * WHY A DATA DIFF, NOT AN OP-LOG: every action-item mutation in the UI funnels
 * through a whole-list `setActionItems` replace (ActionItemsCard.publishItems ->
 * onUpdateItems -> setActionItems), so there is no granular op stream to replay.
 * We diff the data instead.
 *
 * DETERMINISTIC BY DESIGN: this function calls no `new Date()` / no random. It
 * copies values that already carry their own `updated_at` (the toggle/rename ops
 * stamped MINE before the request resolved). That makes it idempotent, which is
 * what keeps the live-collab path safe (see S4 note at the call site): applying
 * it twice yields byte-identical output.
 *
 * REUSES audited logic rather than reinventing merges: `normalizeDescription` +
 * `mergeAppendEdges` from ./append-merge.ts, `renameSpeaker` from
 * ./conversation-ops.ts.
 */

import type { ConversationData } from "../types/conversation-data.ts";
import { mergeAppendEdges, normalizeDescription } from "./append-merge.ts";
import { renameSpeaker } from "./conversation-ops.ts";

type Node = ConversationData["nodes"][number];
type Edge = ConversationData["edges"][number];
type ActionItem = ConversationData["actionItems"][number];

function edgeKey(edge: Edge): string {
  return `${edge.source_topic_id}->${edge.target_topic_id}`;
}

// The delete control intentionally severs both directions of a pair. Use this
// only to recognize that explicit pair deletion, never for edge identity.
function edgePairKey(edge: Edge): string {
  return [edge.source_topic_id, edge.target_topic_id].sort().join("::");
}

function byId<T extends { id: string }>(items: T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    if (item?.id) map.set(item.id, item);
  }
  return map;
}

function positionsDiffer(
  a: { x: number; y: number } | undefined,
  b: { x: number; y: number } | undefined,
): boolean {
  if (!a && !b) return false;
  if (!a || !b) return true;
  return a.x !== b.x || a.y !== b.y;
}

// ===================================================================
// NODES
// ===================================================================

function reconcileNodes(
  base: Node[],
  mine: Node[],
  theirs: Node[],
  deletedLabels: Set<string>,
): Node[] {
  const baseById = byId(base);

  const result: Node[] = [];
  // Walk MINE's order first so survivors keep the user's current arrangement.
  for (const mineNode of mine) {
    const theirsNode = theirs.find((n) => n.id === mineNode.id);
    const baseNode = baseById.get(mineNode.id);

    // A node only in MINE (user added in-flight, server never saw it) — keep it.
    if (!theirsNode) {
      result.push(mineNode);
      continue;
    }

    // Present on both sides. Decide each field three-way against BASE.
    // Position: the server ALWAYS carries the request-time position over
    // (mergeAppendNodes does position: prior.position ?? node.position), so
    // theirs.position == base.position for an existing node. A user drag is the
    // only thing that moves it off base — so the user's position simply wins.
    const userDragged = baseNode &&
      positionsDiffer(mineNode.position, baseNode.position);
    const position = userDragged ? mineNode.position : theirsNode.position;

    // Content (label/emoji/color): user's in-flight rename wins for a field they
    // touched; otherwise take THEIRS (the latest AI understanding). [DEFAULT:
    // user-edit-wins per touched field — flip to `theirs` for content-wins.]
    const pick = <K extends keyof Node>(key: K): Node[K] => {
      if (baseNode && mineNode[key] !== baseNode[key]) return mineNode[key];
      return theirsNode[key];
    };

    // Aliases only grow (either side may have absorbed a merge while the
    // request was in flight) — union both, order: mine first.
    const aliases = [
      ...new Set([
        ...(mineNode.aliases ?? []),
        ...(theirsNode.aliases ?? []),
      ]),
    ];
    result.push({
      ...theirsNode,
      label: pick("label"),
      emoji: pick("emoji"),
      color: pick("color"),
      position,
      ...(aliases.length ? { aliases } : {}),
    });
  }

  // Server-new topics (in THEIRS, never in BASE, not already emitted) appended.
  // A node in BASE but not in MINE was deleted by the user in-flight — it is
  // simply absent from MINE so it never gets re-added here (no resurrection).
  // PERSISTED delete memory (deletedTopicLabels) blocks the long-game twin:
  // a topic deleted in an earlier session that a fresh extraction re-mentions.
  const emitted = new Set(result.map((n) => n.id));
  for (const theirsNode of theirs) {
    if (emitted.has(theirsNode.id)) continue;
    if (baseById.has(theirsNode.id)) continue; // existed at request time
    if (deletedLabels.has(normalizeDescription(theirsNode.label))) continue;
    result.push(theirsNode);
  }

  return result;
}

// ===================================================================
// EDGES
// ===================================================================

function reconcileEdges(
  base: Edge[],
  mine: Edge[],
  theirs: Edge[],
  survivingNodeIds: Set<string>,
): Edge[] {
  const baseKeys = new Set(base.map(edgeKey));
  const mineKeys = new Set(mine.map(edgeKey));
  const basePairs = new Set(base.map(edgePairKey));
  const minePairs = new Set(mine.map(edgePairKey));

  const kept: Edge[] = [];
  const keptKeys = new Set<string>();
  const consider = (edge: Edge) => {
    const key = edgeKey(edge);
    if (keptKeys.has(key)) return;
    keptKeys.add(key);
    kept.push(edge);
  };

  // A deleted direction stays deleted. When the UI removed the entire pair,
  // also block a reverse edge newly emitted by the server during the append.
  for (const edge of theirs) {
    const key = edgeKey(edge);
    const pair = edgePairKey(edge);
    const userSevered = (baseKeys.has(key) && !mineKeys.has(key)) ||
      (basePairs.has(pair) && !minePairs.has(pair));
    if (userSevered) continue;
    consider(edge);
  }
  // User-added edges (in MINE, never in BASE) union in.
  for (const edge of mine) {
    if (!baseKeys.has(edgeKey(edge))) consider(edge);
  }

  // Final pass through the audited merge for free dangling/self-loop/dup pruning
  // and to cascade-drop edges whose endpoints were deleted in-flight.
  return mergeAppendEdges(kept, [], survivingNodeIds);
}

// ===================================================================
// ACTION ITEMS
// ===================================================================

function statusChanged(a: ActionItem, b: ActionItem): boolean {
  return a.status !== b.status;
}

function reconcileActionItems(
  base: ActionItem[],
  mine: ActionItem[],
  theirs: ActionItem[],
  deletedDescriptions: Set<string>,
): ActionItem[] {
  const baseById = byId(base);
  const mineById = byId(mine);

  // Items the user DELETED in-flight (in BASE, gone from MINE). Record their
  // normalized descriptions as tombstones so the server's fresh extraction can't
  // resurrect the same task under a NEW id. Seeded with the PERSISTED delete
  // memory (deletedActionDescriptions) so tasks rejected in earlier sessions
  // stay rejected too.
  const tombstones = new Set<string>(deletedDescriptions);
  for (const baseItem of base) {
    if (!mineById.has(baseItem.id)) {
      tombstones.add(normalizeDescription(baseItem.description));
    }
  }

  const result: ActionItem[] = [];
  const emitted = new Set<string>();

  // Survivors, in MINE's order.
  for (const mineItem of mine) {
    const theirsItem = theirs.find((i) => i.id === mineItem.id);
    const baseItem = baseById.get(mineItem.id);

    // User-added in-flight (not in BASE, not in THEIRS) — keep as-is.
    if (!theirsItem) {
      result.push(mineItem);
      emitted.add(mineItem.id);
      continue;
    }

    // Present both sides. Status three-way — only "did the USER move it?"
    // matters: if they did, they win outright; if they didn't, THEIRS owns the
    // status whether it changed or not (an unchanged THEIRS status equals BASE's
    // anyway, so the two cases collapse into one branch).
    const userToggled = baseItem ? statusChanged(mineItem, baseItem) : false;

    let merged: ActionItem;
    if (userToggled) {
      // User touched the status in-flight. USER WINS even if the AI also checked
      // it off — a manual toggle deliberately strips ai_checked/checked_reason
      // (toggleActionItemStatus) precisely to override the AI, and honoring a
      // just-tapped toggle is consistent with that intent. Take MINE wholesale:
      // it already carries the toggled status, the stripped flags, and the
      // user's updated_at. Spreading theirs underneath would re-introduce the
      // ai_checked/checked_reason the strip removed. [DEFAULT: user-wins on the
      // both-changed conflict — flip to take `theirsItem` for AI-wins.]
      merged = mineItem;
    } else {
      // The user did NOT touch the status, so THEIRS owns it — that covers
      // `serverChecked` (the headline self-checkoff, which must survive with
      // its ai_checked/checked_reason) and the neither-changed case (where
      // THEIRS's status equals BASE's anyway).
      //
      // Content (description/assignee/due_date) is a SEPARATE axis: THEIRS
      // carries the request-time snapshot of those fields (mergeAppendActionItems
      // only rewrites status/updated_at/ai_checked/checked_reason on an existing
      // item), so an in-flight inline edit must be layered back on regardless of
      // what the status did. This was branch-split before, and the checkoff
      // branch's wholesale THEIRS-over-MINE spread silently ate the edit: rename
      // a task, record a take, the AI ticks it off, your new wording is gone.
      merged = { ...mineItem, ...theirsItem };
      if (baseItem) {
        if (mineItem.description !== baseItem.description) {
          merged.description = mineItem.description;
        }
        if (mineItem.assignee !== baseItem.assignee) {
          merged.assignee = mineItem.assignee;
        }
        if (mineItem.due_date !== baseItem.due_date) {
          merged.due_date = mineItem.due_date;
        }
        if (mineItem.color !== baseItem.color) {
          merged.color = mineItem.color;
        }
      }
    }
    result.push(merged);
    emitted.add(mineItem.id);
  }

  // Server-new items (in THEIRS, never in BASE), unless tombstoned or a
  // semantic duplicate of something already kept.
  const seenDesc = new Set(
    result.map((i) => normalizeDescription(i.description)),
  );
  for (const theirsItem of theirs) {
    if (emitted.has(theirsItem.id)) continue;
    if (baseById.has(theirsItem.id)) continue; // existed at request time
    const desc = normalizeDescription(theirsItem.description);
    if (desc.length > 0 && (tombstones.has(desc) || seenDesc.has(desc))) {
      continue;
    }
    seenDesc.add(desc);
    result.push(theirsItem);
  }

  return result;
}

// ===================================================================
// SPEAKERS (in-flight rename reapplied onto the server's fresh transcript)
// ===================================================================

function applySpeakerRenames(
  base: ConversationData,
  mine: ConversationData,
  theirs: ConversationData,
): ConversationData {
  const baseSpeakers = base.transcript?.speakers ?? [];
  const mineSpeakers = mine.transcript?.speakers ?? [];
  if (baseSpeakers.length !== mineSpeakers.length) return theirs;

  // A rename shows up as a same-position swap base->mine. Reapply each renamed
  // pair onto THEIRS so it survives the server's freshly-concatenated transcript.
  let out = theirs;
  for (let i = 0; i < baseSpeakers.length; i++) {
    const oldName = baseSpeakers[i];
    const newName = mineSpeakers[i];
    if (oldName !== newName) {
      out = renameSpeaker(out, oldName, newName);
    }
  }
  return out;
}

// ===================================================================
// ENTRY POINT
// ===================================================================

/**
 * Layer the user's in-flight manual edits (delete/toggle/drag/rename made AFTER
 * the append request was sent) back on top of the server's authoritative
 * AI-growth result.
 *
 * @param base   request-time snapshot the server merged against (null for a
 *               brand-new conversation with no prior state — then `theirs` is
 *               returned unchanged).
 * @param mine   the current signal (base + in-flight edits).
 * @param theirs the server append result.
 *
 * Deterministic / globals-free → idempotent: reconcile(base, reconcile(...),
 * theirs) deep-equals reconcile(base, mine, theirs).
 */
export function reconcileAppendResult(
  base: ConversationData | null,
  mine: ConversationData | null,
  theirs: ConversationData,
): ConversationData {
  // Passthrough fast path. Today both callers (AudioRecorder append,
  // liveAnalysis round) snapshot base from a live conversation, so base and
  // mine are null only together — when there is no conversation, there is no
  // delete memory either. If a caller ever passes base=null with a real
  // MINE, route it through the full path instead: this shortcut skips
  // tombstone enforcement. (The old `mine === base` shortcut is gone on
  // purpose: even with zero in-flight edits, persisted tombstones must
  // filter THEIRS, and the tombstone fields must survive onto the result —
  // the server never echoes client-only fields.)
  if (!base || !mine) return theirs;

  const deletedLabels = new Set(mine.deletedTopicLabels ?? []);
  const deletedDescriptions = new Set(mine.deletedActionDescriptions ?? []);

  const nodes = reconcileNodes(
    base.nodes,
    mine.nodes,
    theirs.nodes,
    deletedLabels,
  );
  const survivingNodeIds = new Set(nodes.map((n) => n.id));
  const edges = reconcileEdges(
    base.edges,
    mine.edges,
    theirs.edges,
    survivingNodeIds,
  );
  const actionItems = reconcileActionItems(
    base.actionItems,
    mine.actionItems,
    theirs.actionItems,
    deletedDescriptions,
  );

  // Server owns summary/transcript/title/statusUpdates/warnings — start from
  // THEIRS and only reapply in-flight speaker renames over the fresh transcript.
  const withSpeakers = applySpeakerRenames(base, mine, theirs);

  // THEIRS heard ONE take (an append) or one round of chunks (live), so its
  // roster is only that slice's speakers — extractSpeakers scans the clip it
  // was handed and nothing else. Taking it whole drops everyone who happened
  // to be quiet this round, and with them their stable colour (speakerColor
  // hashes on index), their rename-in-place, and an honest talk share.
  //
  // MINE first is load-bearing: it preserves each existing person's index, so
  // nobody's colour shifts when a new voice joins the roster.
  const speakers = [
    ...new Set([
      ...(mine.transcript?.speakers ?? []),
      ...(withSpeakers.transcript?.speakers ?? []),
    ]),
  ];

  const mapLens = mine.mapLens !== base.mapLens
    ? mine.mapLens
    : (withSpeakers.mapLens ?? mine.mapLens);
  const { mapLens: _withSpeakersMapLens, ...withSpeakersBase } = withSpeakers;

  return {
    ...withSpeakersBase,
    transcript: { ...withSpeakers.transcript, speakers },
    nodes,
    edges,
    actionItems,
    ...(mapLens !== undefined ? { mapLens } : {}),
    // Delete memory rides MINE (the server never saw it) — carry it forward
    // or every append would amnesia the tombstones.
    ...(mine.deletedTopicLabels?.length
      ? { deletedTopicLabels: mine.deletedTopicLabels }
      : {}),
    ...(mine.deletedActionDescriptions?.length
      ? { deletedActionDescriptions: mine.deletedActionDescriptions }
      : {}),
    // Same story for every other CLIENT-ONLY field. THEIRS is built by the
    // server flow, which has never heard of notes, the magpie shelf or the
    // whiteboard scene — so spreading it dropped all three on every append
    // and every live-analysis round, and the autosave effect then wrote the
    // loss to storage. Write a note, record one more take, note gone.
    ...(mine.notes !== undefined ? { notes: mine.notes } : {}),
    ...(mine.noteTabs !== undefined ? { noteTabs: mine.noteTabs } : {}),
    ...(mine.magpie !== undefined ? { magpie: mine.magpie } : {}),
    ...(mine.whiteboardScene !== undefined
      ? { whiteboardScene: mine.whiteboardScene }
      : {}),
    ...(mine.mapAnnotations !== undefined
      ? { mapAnnotations: mine.mapAnnotations }
      : {}),
    ...(mine.detectiveSnapshots !== undefined
      ? { detectiveSnapshots: mine.detectiveSnapshots }
      : {}),
    ...(mine.activeDetectiveSnapshotId !== undefined
      ? { activeDetectiveSnapshotId: mine.activeDetectiveSnapshotId }
      : {}),
  };
}
