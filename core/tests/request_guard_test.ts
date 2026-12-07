/**
 * Tests for services/requestGuard.ts
 *
 * requestGuard reads its config from env at module load, so we set env BEFORE
 * the dynamic import. Run with --allow-env (deno task test already does).
 */

import { assertEquals } from "./_assert.ts";

// Configure the guard's environment before it is imported.
Deno.env.set("ALLOWED_ORIGINS", "http://localhost:8003,https://promapper.app");
Deno.env.set("API_RATE_LIMIT", "3");
Deno.env.set("API_RATE_WINDOW_MS", "60000");
Deno.env.delete("API_AUTH_TOKEN"); // auth disabled for these origin/rate tests

const {
  getClientToken,
  guardLiveRoomAccess,
  guardRequest,
  isAuthGateEnabled,
  shouldBlockUnconfiguredAuth,
} = await import(
  "../../services/requestGuard.ts"
);

function reqFrom(origin: string | null, ip = "1.1.1.1"): Request {
  const headers = new Headers({ "x-forwarded-for": ip });
  if (origin) headers.set("origin", origin);
  return new Request("https://promapper.app/api/process", {
    method: "POST",
    headers,
  });
}

Deno.test("guardRequest allows a whitelisted origin", async () => {
  const result = await guardRequest(
    reqFrom("https://promapper.app", "10.0.0.1"),
  );
  assertEquals(result, null);
});

Deno.test("guardRequest allows requests with no origin header (same-origin/server)", async () => {
  const result = await guardRequest(reqFrom(null, "10.0.0.2"));
  assertEquals(result, null);
});

Deno.test("guardRequest blocks a disallowed origin with 403", async () => {
  const result = await guardRequest(
    reqFrom("https://evil.example", "10.0.0.3"),
  );
  assertEquals(result?.status, 403);
});

Deno.test("guardRequest rate-limits after the configured max", async () => {
  const ip = "10.0.0.99";
  // limit is 3; 4th request in the window should be blocked
  assertEquals(await guardRequest(reqFrom(null, ip)), null);
  assertEquals(await guardRequest(reqFrom(null, ip)), null);
  assertEquals(await guardRequest(reqFrom(null, ip)), null);
  const blocked = await guardRequest(reqFrom(null, ip));
  assertEquals(blocked?.status, 429);
  // a different IP is independent
  assertEquals(await guardRequest(reqFrom(null, "10.0.0.100")), null);

  // sanity: blocked body carries a retry hint
  const body = await blocked?.json();
  assertEquals(typeof body.retry_after_ms, "number");
});

// ===================================================================
// Fail-closed-in-prod policy when API_AUTH_TOKEN is unset (audit #7 2.1)
// ===================================================================

Deno.test("unconfigured auth: OPEN locally, BLOCKED when deployed", () => {
  // hasToken=false, deployed=false -> open (intended dev flow)
  assertEquals(shouldBlockUnconfiguredAuth(false, false), false);
  // hasToken=false, deployed=true  -> BLOCK (don't ship an open API)
  assertEquals(shouldBlockUnconfiguredAuth(false, true), true);
  // hasToken=true is always fine regardless of environment
  assertEquals(shouldBlockUnconfiguredAuth(true, true), false);
  assertEquals(shouldBlockUnconfiguredAuth(true, false), false);
  // API_PUBLIC=true is the deliberate open door — no token, deployed, served.
  assertEquals(shouldBlockUnconfiguredAuth(false, true, true), false);
  // ...and it must stay something you SAY: absent flag still bricks.
  assertEquals(shouldBlockUnconfiguredAuth(false, true, false), true);
});

// ===================================================================
// BYO key (the Keys door) — header/cookie parsing + sanity rejection
// ===================================================================

const { getByoKey } = await import("../../services/requestGuard.ts");

function reqWithHeaders(headers: Record<string, string>): Request {
  return new Request("https://promapper.app/api/process", {
    method: "POST",
    headers: new Headers(headers),
  });
}

Deno.test("getByoKey reads the x-openrouter-key header", () => {
  const key = getByoKey(
    reqWithHeaders({ "x-openrouter-key": "sk-or-v1-abcdef123456" }),
  );
  assertEquals(key, "sk-or-v1-abcdef123456");
});

Deno.test("getByoKey reads the pm_byok cookie", () => {
  const key = getByoKey(
    reqWithHeaders({ cookie: "cm_session=zzz; pm_byok=sk-or-v1-cookiekey99" }),
  );
  assertEquals(key, "sk-or-v1-cookiekey99");
});

Deno.test("getByoKey header wins over cookie", () => {
  const key = getByoKey(
    reqWithHeaders({
      "x-openrouter-key": "sk-or-v1-header",
      cookie: "pm_byok=sk-or-v1-cookie",
    }),
  );
  assertEquals(key, "sk-or-v1-header");
});

Deno.test("getByoKey rejects garbage: too short, too long, non-printable", () => {
  assertEquals(
    getByoKey(reqWithHeaders({ "x-openrouter-key": "short" })),
    null,
  );
  assertEquals(
    getByoKey(reqWithHeaders({ "x-openrouter-key": "x".repeat(300) })),
    null,
  );
  assertEquals(
    getByoKey(reqWithHeaders({ "x-openrouter-key": "sk-or bad key\t" })),
    null,
  );
  assertEquals(getByoKey(reqWithHeaders({})), null);
});

Deno.test("a spoofed x-forwarded-for can't mint a fresh rate-limit bucket", () => {
  // Proxies APPEND to x-forwarded-for, so its FIRST entry is whatever the
  // caller sent. Trusting it let anyone rotate the header per request and walk
  // straight past the burst cap, the daily cap and the login brute-force
  // guard. Edge-set headers win; the XFF fallback reads the LAST hop.
  const spoofed = (claim: string) =>
    new Request("https://example.test/api/process", {
      headers: {
        "x-forwarded-for": `${claim}, 203.0.113.7`,
        "cf-connecting-ip": "203.0.113.7",
      },
    });

  const a = getClientToken(spoofed("1.1.1.1"));
  const b = getClientToken(spoofed("2.2.2.2"));
  assertEquals(a, b, "varying the client-supplied hop changed the bucket");
  assertEquals(a, "203.0.113.7");

  // With no edge header, fall back to the nearest proxy's entry, not the
  // caller's.
  const noEdge = new Request("https://example.test/api/process", {
    headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.7" },
  });
  assertEquals(getClientToken(noEdge), "203.0.113.7");
});

Deno.test("public demo mode stays open by default even when a legacy API_AUTH_TOKEN is set", async () => {
  const prevToken = Deno.env.get("API_AUTH_TOKEN");
  const prevPublic = Deno.env.get("API_PUBLIC");
  const prevRequire = Deno.env.get("API_REQUIRE_AUTH");
  try {
    Deno.env.set("API_AUTH_TOKEN", "legacy-secret-token");
    Deno.env.delete("API_PUBLIC");
    Deno.env.delete("API_REQUIRE_AUTH");
    assertEquals(isAuthGateEnabled(), false);

    // Free demo visitor proceeds through guardRequest without a session cookie
    assertEquals(
      await guardRequest(reqFrom("https://promapper.app", "10.0.1.1")),
      null,
    );

    // Explicit opt-in lockdown (API_REQUIRE_AUTH=true) enforces 401
    Deno.env.set("API_REQUIRE_AUTH", "true");
    assertEquals(isAuthGateEnabled(), true);
    const locked = await guardRequest(
      reqFrom("https://promapper.app", "10.0.1.2"),
    );
    assertEquals(locked?.status, 401);

    // API_PUBLIC=false also enforces 401
    Deno.env.delete("API_REQUIRE_AUTH");
    Deno.env.set("API_PUBLIC", "false");
    assertEquals(isAuthGateEnabled(), true);
    const lockedFalse = await guardRequest(
      reqFrom("https://promapper.app", "10.0.1.3"),
    );
    assertEquals(lockedFalse?.status, 401);
  } finally {
    if (prevToken === undefined) Deno.env.delete("API_AUTH_TOKEN");
    else Deno.env.set("API_AUTH_TOKEN", prevToken);
    if (prevPublic === undefined) Deno.env.delete("API_PUBLIC");
    else Deno.env.set("API_PUBLIC", prevPublic);
    if (prevRequire === undefined) Deno.env.delete("API_REQUIRE_AUTH");
    else Deno.env.set("API_REQUIRE_AUTH", prevRequire);
  }
});

Deno.test("guardLiveRoomAccess allows free demo rooms up to the daily per-IP cap", async () => {
  const prevRequire = Deno.env.get("REQUIRE_SUPPORTER_LIVE");
  const prevLimit = Deno.env.get("LIVE_ROOM_DAILY_LIMIT");
  try {
    Deno.env.delete("REQUIRE_SUPPORTER_LIVE");
    Deno.env.set("LIVE_ROOM_DAILY_LIMIT", "2");
    const ip = "198.51.100.88";
    const mk = () =>
      new Request("https://promapper.app/api/live/create", {
        method: "POST",
        headers: { "cf-connecting-ip": ip },
      });

    assertEquals(await guardLiveRoomAccess(mk()), null);
    assertEquals(await guardLiveRoomAccess(mk()), null);
    const blocked = await guardLiveRoomAccess(mk());
    assertEquals(blocked?.status, 429);
  } finally {
    if (prevRequire === undefined) Deno.env.delete("REQUIRE_SUPPORTER_LIVE");
    else Deno.env.set("REQUIRE_SUPPORTER_LIVE", prevRequire);
    if (prevLimit === undefined) Deno.env.delete("LIVE_ROOM_DAILY_LIMIT");
    else Deno.env.set("LIVE_ROOM_DAILY_LIMIT", prevLimit);
  }
});
