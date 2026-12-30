/**
 * Full conversation payload shared between storage, sharing, and UI state.
 *
 * This type intentionally stays framework-neutral. Runtime Preact signals live
 * in signals/conversationStore.ts; core code should import this file instead.
 */

import type { ActionItem, ActionItemStatusUpdate } from "./action-item.ts";
import type { EdgeKind } from "./edge.ts";

export interface DetectiveSnapshot {
  id: string;
  name: string;
  createdAt: string;
  /** Serialized SketchPad elements drawn directly over the Topic Map. */
  scene: string;
  /** Optional captured node positions so switching snapshots restores layout too. */
  nodePositions?: Record<string, { x: number; y: number }>;
}

export interface NoteTab {
  id: string;
  title: string;
  content: string;
  tint?: string;
  folded?: boolean;
  updatedAt: string;
}

export interface ConversationData {
  conversation: {
    id: string;
    title?: string;
    source: string;
    transcript: string;
    created_at?: string;
  };
  transcript: {
    text: string;
    speakers: string[];
  };
  nodes: Array<{
    id: string;
    label: string;
    emoji: string;
    color: string;
    position?: { x: number; y: number };
    /** Labels this topic absorbed via merge — the map's synonym memory.
     * Appends route these names back to this node instead of resurrecting
     * the merged-away topic. */
    aliases?: string[];
  }>;
  edges: Array<{
    id?: string;
    source_topic_id: string;
    target_topic_id: string;
    color: string;
    kind?: EdgeKind;
  }>;
  actionItems: ActionItem[];
  statusUpdates: ActionItemStatusUpdate[];
  summary?: string;
  /** Active topic-map framing lens label (e.g. "Decisions & Tensions" or custom focus). */
  mapLens?: string;
  /** Transient: non-empty when an AI step degraded — shown once, not persisted. */
  warnings?: string[];
  /** The Sketch Pad scene (serialised JSON). Survives browser restarts. */
  whiteboardScene?: string;
  /** Live Detective Board overlay markup drawn directly on top of Topic Map. */
  mapAnnotations?: string;
  /** Saved Detective Board investigation snapshots (markup + layout). */
  detectiveSnapshots?: DetectiveSnapshot[];
  /** Currently active Detective Board snapshot id (null = Live layer). */
  activeDetectiveSnapshotId?: string | null;
  /** Human scratch space (Notes module). Rides saves, shares, and backups. */
  notes?: string;
  /** Multi-note tabs inside the Notes module (tab 0 mirrors `notes` for parity). */
  noteTabs?: NoteTab[];
  /** The Magpie shelf — collected POINTERS (links, image URLs, text
   * scraps), never file payloads. Same citizenship as notes: rides saves,
   * backups, and undo via the stored object.
   *
   * `kind: "file"` is still a pointer: `value` is an id into the local Blob
   * store (core/storage/magpieFilesDB.ts), never the bytes. The bytes are
   * device-local — they do not travel in a backup or a share, exactly like
   * recorded takes. */
  magpie?: Array<{
    id: string;
    kind: "link" | "image" | "text" | "file";
    value: string;
    addedAt: string;
    /** file only — display name, byte size, and mime, so the shelf can be
     * drawn without waking IndexedDB. */
    name?: string;
    size?: number;
    mime?: string;
  }>;
  /** Delete memory — the delete twin of merge aliases. Normalized labels /
   * descriptions of things the user removed, so a later append can't
   * resurrect them under a fresh id. An entry clears when the user manually
   * re-adds (or renames a topic to) that name. Capped; oldest fall off. */
  deletedTopicLabels?: string[];
  deletedActionDescriptions?: string[];
}
