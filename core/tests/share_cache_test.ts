/**
 * Share result cache identity + audience/lifetime labels (audit #10, #16).
 */

import { assert, assertEquals } from "./_assert.ts";
import {
  describeShareResult,
  isReusableShareResult,
  shareCacheKey,
  type ShareCreationResult,
} from "../storage/shareService.ts";
import type { ConversationData } from "../types/conversation-data.ts";

const data = {
  conversation: {
    id: "c1",
    title: "Board",
    source: "text",
    transcript: "hello",
    created_at: "2027-01-01T00:00:00.000Z",
  },
  transcript: { text: "hello", speakers: [] },
  nodes: [{ id: "n1", label: "Topic" }],
  edges: [],
  actionItems: [],
  summary: "Summary",
} as unknown as ConversationData;

Deno.test("share cache key includes live room and filter context", () => {
  const base = shareCacheKey(data);
  assertEquals(base, shareCacheKey(data));
  const roomA = shareCacheKey(data, { live: { roomId: "room-a" } });
  const roomB = shareCacheKey(data, { live: { roomId: "room-b" } });
  assert(roomA !== base);
  assert(roomA !== roomB);
  const filtered = shareCacheKey(data, { filter: { assignee: "Mabel" } });
  assert(filtered !== base);
  assert(filtered !== shareCacheKey(data, { filter: { assignee: "Other" } }));
});

Deno.test("failed local-only and expired results are not reusable", () => {
  const now = Date.parse("2027-01-02T00:00:00.000Z");
  const failedLocal: ShareCreationResult = {
    shareId: "local-x",
    url: "https://promapper.app/shared/local-x",
    mode: "local-only",
    serverFailed: true,
  };
  assertEquals(isReusableShareResult(failedLocal, now), false);

  const localOnlyNoFailure: ShareCreationResult = {
    shareId: "local-y",
    url: "https://promapper.app/shared/local-y",
    mode: "local-only",
  };
  assertEquals(isReusableShareResult(localOnlyNoFailure, now), true);

  const expired: ShareCreationResult = {
    shareId: "abc12345",
    url: "https://promapper.app/shared/abc12345",
    mode: "server-share",
    expiresAt: "2027-01-01T23:59:59.000Z",
  };
  assertEquals(isReusableShareResult(expired, now), false);

  const exactNow: ShareCreationResult = {
    ...expired,
    expiresAt: new Date(now).toISOString(),
  };
  assertEquals(isReusableShareResult(exactNow, now), false);

  const live: ShareCreationResult = {
    shareId: "abc12345",
    url: "https://promapper.app/shared/abc12345",
    mode: "server-share",
    expiresAt: "2027-01-20T00:00:00.000Z",
  };
  assertEquals(isReusableShareResult(live, now), true);

  const publicUrl: ShareCreationResult = {
    shareId: "url:abc",
    url: "https://promapper.app/shared?data=abc",
    mode: "public-url",
  };
  assertEquals(isReusableShareResult(publicUrl, now), true);
  assertEquals(isReusableShareResult(null, now), false);
});

Deno.test("share labels state audience and lifetime in EN and ES", () => {
  const now = Date.parse("2027-01-02T12:00:00.000Z");
  const publicUrl: ShareCreationResult = {
    shareId: "url:abc",
    url: "https://promapper.app/shared?data=abc",
    mode: "public-url",
  };
  for (const lang of ["en", "es"] as const) {
    const label = describeShareResult(publicUrl, lang, now);
    assert(/self-contained|copia autocontenida/i.test(label.label));
    assert(/no server copy|sin copia en servidor/i.test(label.detail));
    assert(/no expiry|sin caducidad/i.test(label.detail));
    assertEquals(label.expiresOn, undefined);
  }

  const hosted: ShareCreationResult = {
    shareId: "abc12345",
    url: "https://promapper.app/shared/abc12345",
    mode: "server-share",
    expiresAt: "2027-01-12T12:00:00.000Z",
  };
  const enHosted = describeShareResult(hosted, "en", now);
  assert(/hosted/i.test(enHosted.label));
  assert(/expires in 10 days/i.test(enHosted.detail));
  assert(/2027-01-12/.test(enHosted.detail));
  assertEquals(enHosted.daysRemaining, 10);
  assertEquals(enHosted.expiresOn, "2027-01-12");

  const esHosted = describeShareResult(hosted, "es", now);
  assert(/alojado/i.test(esHosted.label));
  assert(/vence en 10 días/i.test(esHosted.detail));
  assert(/2027-01-12/.test(esHosted.detail));

  const expiredHosted = describeShareResult(
    { ...hosted, expiresAt: "2027-01-01T00:00:00.000Z" },
    "en",
    now,
  );
  assert(/expired/i.test(expiredHosted.label));
  assert(/expired on 2027-01-01/.test(expiredHosted.detail));
  assertEquals(expiredHosted.daysRemaining, 0);

  const local: ShareCreationResult = {
    shareId: "local-z",
    url: "https://promapper.app/shared/local-z",
    mode: "local-only",
    serverFailed: true,
  };
  const enLocal = describeShareResult(local, "en", now);
  assert(/this browser only/i.test(enLocal.label));
  assert(/works only in this browser/i.test(enLocal.detail));
  const esLocal = describeShareResult(local, "es", now);
  assert(/solo en este navegador/i.test(esLocal.label));
  assert(/solo funciona en este navegador/i.test(esLocal.detail));
});
