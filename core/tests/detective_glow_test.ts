/**
 * Regression guards for the Detective Glow preview branch:
 * - Theme-derived speaker colors (AA legible on cream, zero maroon/mud)
 * - 4-color in-theme sketch & highlight palettes on every curated + shuffled theme
 * - Client-only preservation of Detective Board annotations, Snapshots & Note Tabs
 */

import { assert, assertEquals } from "./_assert.ts";
import { proMapperThemes } from "../theme/themes.ts";
import {
  contrast,
  generateThemeParts,
  hexToOklch,
  SURFACE_CREAM,
} from "../theme/randomTheme.ts";
import {
  speakerColor,
  speakerSlot,
  speakerTextColor,
} from "../theme/speakerColors.ts";
import { reconcileRoomUpdate } from "../orchestration/room-reconcile.ts";
import { reconcileAppendResult } from "../orchestration/append-reconcile.ts";
import type { ConversationData } from "../types/conversation-data.ts";

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

Deno.test("every curated theme emits 8 AA-legible zero-maroon speaker colors and 4 sketch colors", () => {
  for (const theme of proMapperThemes) {
    const vars = theme.cssVars ?? {};
    for (let i = 0; i < 8; i++) {
      const sw = vars[`--speaker-${i}`];
      const tx = vars[`--speaker-text-${i}`];
      assert(
        typeof sw === "string" && /^#[0-9a-f]{6}$/i.test(sw),
        `${theme.name} missing --speaker-${i}`,
      );
      assert(
        typeof tx === "string" && /^#[0-9a-f]{6}$/i.test(tx),
        `${theme.name} missing --speaker-text-${i}`,
      );
      const ratio = contrast(tx, SURFACE_CREAM);
      assert(
        ratio >= 4.5,
        `${theme.name} --speaker-text-${i} ${tx} contrast ${
          ratio.toFixed(2)
        }:1 on cream (need >= 4.5)`,
      );
      const [L, C, H] = hexToOklch(tx);
      const warm = H >= 345 || H <= 130;
      const maroonOrMud = warm && C > 0.06 && L < 0.62;
      assert(
        !maroonOrMud,
        `${theme.name} --speaker-text-${i} ${tx} (L=${L.toFixed(2)} C=${
          C.toFixed(3)
        } H=${H.toFixed(0)}) triggered maroon/mud veto`,
      );
    }
    for (let i = 0; i < 4; i++) {
      assert(
        /^#[0-9a-f]{6}$/i.test(vars[`--sketch-ink-${i}`] ?? ""),
        `${theme.name} missing --sketch-ink-${i}`,
      );
      assert(
        /^#[0-9a-f]{6}$/i.test(vars[`--sketch-hl-${i}`] ?? ""),
        `${theme.name} missing --sketch-hl-${i}`,
      );
    }
  }
});

Deno.test("SHUFFLE rolls emit theme-derived AA-legible zero-maroon speaker & 4-color sketch palettes", () => {
  const rand = seededRand(20261208);
  for (let r = 0; r < 100; r++) {
    const { theme } = generateThemeParts(rand);
    const vars = theme.cssVars ?? {};
    for (let i = 0; i < 8; i++) {
      const tx = vars[`--speaker-text-${i}`] as string;
      const ratio = contrast(tx, SURFACE_CREAM);
      assert(
        ratio >= 4.5,
        `roll ${r} --speaker-text-${i} ${tx} contrast ${ratio.toFixed(2)}:1`,
      );
      const [L, C, H] = hexToOklch(tx);
      const warm = H >= 345 || H <= 130;
      assert(
        !(warm && C > 0.06 && L < 0.62),
        `roll ${r} --speaker-text-${i} ${tx} hit maroon/mud`,
      );
    }
    assertEquals(vars["--sketch-ink-0"], "#1f1c18");
    assertEquals(vars["--sketch-hl-0"], "#ffe600");
  }
});

Deno.test("speakerColor & speakerTextColor return dynamic CSS vars keyed to stable speaker slots", () => {
  const speakers = ["Sarah", "John", "Dyson", "T-800"];
  assertEquals(speakerSlot("Sarah", speakers), 0);
  assertEquals(speakerSlot("T-800", speakers), 3);
  assert(speakerColor("John", speakers).startsWith("var(--speaker-1, #"));
  assert(
    speakerTextColor("John", speakers).startsWith("var(--speaker-text-1, #"),
  );
});

Deno.test("Detective annotations, Snapshots & Note Tabs survive room and append reconciliation", () => {
  const base: ConversationData = {
    conversation: {
      id: "conv-1",
      title: "Case File",
      source: "text",
      transcript: "Sarah: Check the vault.",
    },
    transcript: { text: "Sarah: Check the vault.", speakers: ["Sarah"] },
    nodes: [{ id: "n1", label: "Vault", emoji: "🏢", color: "#ff3d9a" }],
    edges: [],
    actionItems: [],
    statusUpdates: [],
  };
  const mine: ConversationData = {
    ...base,
    notes: "Primary scratch note",
    noteTabs: [
      {
        id: "note-main",
        title: "Scratch",
        content: "Primary scratch note",
        updatedAt: "2026-12-08T01:00:00Z",
      },
      {
        id: "note-clues",
        title: "Clues",
        content: "Red thread leads to 1984 chip",
        updatedAt: "2026-12-08T01:05:00Z",
      },
    ],
    mapAnnotations:
      '{"elements":[{"id":"s1","version":1,"type":"stroke","tool":"pen","color":"#ff3d9a","size":4.6,"points":[[10,10],[50,50]]}]}',
    detectiveSnapshots: [
      {
        id: "snap_1",
        name: "Case 1",
        createdAt: "2026-12-08T01:10:00Z",
        scene: '{"elements":[]}',
        nodePositions: { n1: { x: 120, y: 200 } },
      },
    ],
    activeDetectiveSnapshotId: "snap_1",
  };
  const theirs: ConversationData = {
    ...base,
    summary: "Updated summary from peer/server",
  };

  const roomMerged = reconcileRoomUpdate(base, mine, theirs);
  assertEquals(roomMerged.noteTabs?.length, 2);
  assertEquals(roomMerged.detectiveSnapshots?.length, 1);
  assertEquals(roomMerged.activeDetectiveSnapshotId, "snap_1");
  assertEquals(roomMerged.mapAnnotations, mine.mapAnnotations);

  const appendMerged = reconcileAppendResult(base, mine, theirs);
  assertEquals(appendMerged.noteTabs?.length, 2);
  assertEquals(appendMerged.detectiveSnapshots?.length, 1);
  assertEquals(appendMerged.activeDetectiveSnapshotId, "snap_1");
  assertEquals(appendMerged.mapAnnotations, mine.mapAnnotations);
});
