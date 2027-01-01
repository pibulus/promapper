import { assertEquals } from "./_assert.ts";
import type { ConversationData } from "../types/conversation-data.ts";

class MemoryStorage {
  map = new Map<string, string>();
  failWrites = false;
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, "localStorage", {
  value: storage,
  configurable: true,
});
if (typeof (globalThis as { window?: unknown }).window === "undefined") {
  Object.defineProperty(globalThis, "window", {
    value: globalThis,
    configurable: true,
  });
}

const localStorageModule = await import("../storage/localStorage.ts");
const {
  CONVERSATIONS_KEY,
  debouncedSave,
  deleteConversation,
  flushPendingSave,
  loadConversation,
  saveConversation,
} = localStorageModule;

function makeConversation(id: string, nodeLabel: string): ConversationData {
  return {
    conversation: { id, source: "text", transcript: "" },
    transcript: { text: "", speakers: [] },
    nodes: [{
      id: "n1",
      label: nodeLabel,
      emoji: "🧵",
      color: "#000",
    }],
    edges: [],
    actionItems: [],
    statusUpdates: [],
  } as ConversationData;
}

Deno.test("stale tab save forks a draft instead of overwriting newer work", () => {
  storage.clear();
  const id = "board-1";
  assertEquals(saveConversation(makeConversation(id, "original")), true);
  const opened = loadConversation(id)!;
  assertEquals(opened.nodes[0].label, "original");

  // Another tab writes newer content directly to the shared store.
  const map = JSON.parse(storage.getItem(CONVERSATIONS_KEY)!);
  map[id].nodes = [{ id: "n1", label: "newer", emoji: "🧵", color: "#000" }];
  map[id].updatedAt = "2099-01-01T00:00:00.000Z";
  storage.setItem(CONVERSATIONS_KEY, JSON.stringify(map));

  // Stale tab saves its old in-memory board -> becomes a fork copy.
  const stale = makeConversation(id, "stale edit");
  assertEquals(saveConversation(stale), true);
  const after = JSON.parse(storage.getItem(CONVERSATIONS_KEY)!);
  assertEquals(after[id].nodes[0].label, "newer");
  assertEquals(after[`${id}-draft`]?.nodes[0].label, "stale edit");

  // Later autosaves from that tab keep writing the fork, not the newer map.
  const stale2 = makeConversation(id, "stale edit 2");
  assertEquals(saveConversation(stale2), true);
  const after2 = JSON.parse(storage.getItem(CONVERSATIONS_KEY)!);
  assertEquals(after2[id].nodes[0].label, "newer");
  assertEquals(after2[`${id}-draft`].nodes[0].label, "stale edit 2");
});

Deno.test("stale tab save respects a deletion tombstone and forks", () => {
  storage.clear();
  const id = "board-2";
  saveConversation(makeConversation(id, "original"));
  loadConversation(id);
  deleteConversation(id);
  assertEquals(JSON.parse(storage.getItem(CONVERSATIONS_KEY)!)[id], undefined);

  saveConversation(makeConversation(id, "resurrect attempt"));
  const after = JSON.parse(storage.getItem(CONVERSATIONS_KEY)!);
  assertEquals(after[id], undefined);
  assertEquals(after[`${id}-draft`]?.nodes[0].label, "resurrect attempt");
});

Deno.test("failed pending save is retained for retry and flush reports false", () => {
  storage.clear();
  const id = "board-3";
  saveConversation(makeConversation(id, "ok"));
  loadConversation(id);
  storage.failWrites = true;
  debouncedSave(makeConversation(id, "unsaved"), 5000);
  assertEquals(flushPendingSave(), false);
  // Still pending, so once storage frees up a retry writes it.
  storage.failWrites = false;
  assertEquals(flushPendingSave(), true);
  const after = JSON.parse(storage.getItem(CONVERSATIONS_KEY)!);
  assertEquals(after[id].nodes[0].label, "unsaved");
});
