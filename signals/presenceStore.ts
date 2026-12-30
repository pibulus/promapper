/**
 * Presence Store
 *
 * Who else is in the live room: their avatar name, optional alias, and a
 * deterministic per-user color. Driven by the partyService; read by the
 * collaborators UI.
 */

import { signal } from "@preact/signals";

export interface RemoteUser {
  id: string;
  avatar: string;
  alias?: string;
  joinedAt: number;
}

/** Everyone currently in the room (including self, as the server sees us). */
export const remoteUsers = signal<RemoteUser[]>([]);

/** Display name for a user: their chosen alias, else the avatar name. */
export function remoteUserName(user: RemoteUser): string {
  return user.alias?.trim() || user.avatar || "Guest";
}

// ===================================================================
// LOCAL IDENTITY (this client's name)
// ===================================================================

const ADJECTIVES = [
  "Happy",
  "Calm",
  "Swift",
  "Cosmic",
  "Mellow",
  "Brave",
  "Sunny",
  "Lucky",
];
const ANIMALS = [
  "Dolphin",
  "Otter",
  "Fox",
  "Koala",
  "Badger",
  "Heron",
  "Lynx",
  "Wombat",
];

const IDENTITY_KEY = "promapper-live-identity";

/** A friendly auto-name like "MellowOtter", persisted per browser session. */
export function getLocalIdentity(): string {
  if (typeof localStorage === "undefined") return "Guest";
  try {
    const saved = localStorage.getItem(IDENTITY_KEY);
    if (saved) return saved;
  } catch {
    // Storage blocked — fall through to ephemeral auto-name
  }
  // Deterministic-ish without Math.random ban worries on client: time-seeded.
  const seed = Date.now();
  const name = `${ADJECTIVES[seed % ADJECTIVES.length]}${
    ANIMALS[Math.floor(seed / 7) % ANIMALS.length]
  }`;
  try {
    localStorage.setItem(IDENTITY_KEY, name);
  } catch {
    // Storage blocked or full — keep in-memory auto-name
  }
  return name;
}
