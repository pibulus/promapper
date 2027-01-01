import { getCookies } from "$std/http/cookie.ts";
import { verifyActiveSupporterPass } from "./passportStore.ts";
import { validateSession } from "@services/authSessions.ts";
import {
  consumeByteBudget,
  consumeCallBudgets,
} from "@services/durableBudget.ts";
import { isProductionRuntime, jsonResponse } from "@services/http.ts";

/**
 * Request guard: auth + origin allow-list + rate limiting + spend budgets.
 *
 * TWO KINDS OF LIMIT LIVE HERE, and the difference is deliberate.
 *
 * The DAILY and GLOBAL budgets are the money brake, and they are DURABLE —
 * backed by Deno KV in durableBudget.ts, so they hold across isolates. These
 * are the ones that decide whether a bad day can cost real money.
 *
 * The 60/min BURST limiter below is still a module-scoped Map, and on Deno
 * Deploy that means per-isolate. Kept in memory on purpose: it sits on the
 * latency-critical path of every request, its job is blunting a hot loop
 * rather than capping spend, and even per-isolate it does that. The spend
 * ceiling underneath it is durable, so the weak link is no longer the one
 * holding the wallet. Move it to KV only if burst abuse turns out to matter
 * on its own — it costs a KV write per request to do so.
 */

// Origins and limits are read PER CALL, not captured at module load. Env never
// changes under a running deploy, so this costs nothing in production — but it
// means a test can configure env without the whole module's config being
// decided by whichever test file happened to import it first.
const getAllowedOrigins = (): string[] =>
  (Deno.env.get("ALLOWED_ORIGINS") ?? "http://localhost:8003")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

const numEnv = (name: string, fallback: number): number => {
  const raw = Deno.env.get(name);
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const rateLimitWindowMs = () => numEnv("API_RATE_WINDOW_MS", 60_000);
const rateLimitMax = () => numEnv("API_RATE_LIMIT", 60);

const rateMap = new Map<string, { count: number; windowStart: number }>();

// ─── Daily budgets — the slow-abuse backstop ───
// The 60/min burst limit alone lets a patient scraper ride 59/min forever;
// these cap the DAY. Generous by design: one live meeting-hour is roughly
// 300 calls (chunks + analysis rounds), so 1000/day never touches honest
// use. Audio is metered in BYTES — exact, no codec guessing (~12KB/s opus
// means 10 minutes ≈ 7MB). AUDIO_BYTES_PER_DAY stays 0 (disabled) until
// tiers launch.
//
// These are now KV-backed (durableBudget.ts), so unlike the burst limiter
// above they hold across Deno Deploy's per-request isolates. The window is a
// UTC calendar day rather than a rolling 24h — see durableBudget.ts.
const apiDailyLimit = () => numEnv("API_DAILY_LIMIT", 1000);
const audioBytesPerDay = () => numEnv("AUDIO_BYTES_PER_DAY", 0);
const supporterAudioBytesPerDay = () =>
  numEnv("SUPPORTER_AUDIO_BYTES_PER_DAY", 0);
// Global circuit-breaker: per-IP daily budgets multiply across a botnet's
// IPs, so ONE absolute ceiling caps the worst possible day on the house
// key. 20k calls ≈ 60+ live meeting-hours — far above honest indie use.
// Counts only house-key requests: BYO-key traffic isn't on the bill.
const apiGlobalDailyLimit = () => numEnv("API_GLOBAL_DAILY_LIMIT", 20000);
// Lazy for the same reason the limits are — see numEnv above.
const getAuthToken = (): string | null =>
  Deno.env.get("API_AUTH_TOKEN")?.trim() || null;
const isDeclaredPublic = (): boolean =>
  (Deno.env.get("API_PUBLIC") ?? "").trim().toLowerCase() === "true";

/**
 * Private password-lock mode (demanding API_AUTH_TOKEN from every visitor via
 * the Auth modal) is opt-in via `API_REQUIRE_AUTH=true` or `API_PUBLIC=false`.
 *
 * ProMapper is a public workshop table by default: free demo visitors ride the
 * origin allowlist, burst rate limiter, and KV-backed daily/global budgets
 * without hitting a dead-end "API auth token is required" wall when a legacy
 * API_AUTH_TOKEN happens to remain in the server environment.
 */
export function isAuthGateEnabled(): boolean {
  const requireAuth = (Deno.env.get("API_REQUIRE_AUTH") ?? "").trim()
    .toLowerCase();
  if (requireAuth === "true" || requireAuth === "1") return true;
  const pub = (Deno.env.get("API_PUBLIC") ?? "").trim().toLowerCase();
  if (pub === "false" || pub === "0") return true;
  return false;
}
const SESSION_COOKIE_NAME = "cm_session";

const MAX_RATE_MAP = 10_000;

interface MemoryDailyBucket {
  perKey: Map<string, { day: string; count: number }>;
  global: { day: string; count: number };
  lastPrunedDay: string;
}

function createMemoryDailyBucket(): MemoryDailyBucket {
  return {
    perKey: new Map(),
    global: { day: "", count: 0 },
    lastPrunedDay: "",
  };
}

/**
 * Shared daily in-memory quota counter (per-client + global) with bounded Map
 * size and O(1) steady-state eviction on same-day floods.
 */
function consumeMemoryDailyBucket(
  bucket: MemoryDailyBucket,
  key: string,
  perKeyLimit: number,
  globalLimit: number,
  messages: { global: string; perKey: string },
): Response | null {
  if (perKeyLimit <= 0 && globalLimit <= 0) return null;

  const day = new Date().toISOString().slice(0, 10);
  if (bucket.global.day !== day) bucket.global = { day, count: 0 };
  if (globalLimit > 0 && bucket.global.count >= globalLimit) {
    return jsonResponse({ error: messages.global }, 429);
  }

  if (bucket.perKey.size >= MAX_RATE_MAP) {
    // Prune stale days at most once per day so a same-day flood never turns
    // every request into an O(N) scan of MAX_RATE_MAP entries.
    if (bucket.lastPrunedDay !== day) {
      for (const [k, v] of bucket.perKey) {
        if (v.day !== day) bucket.perKey.delete(k);
      }
      bucket.lastPrunedDay = day;
    }
    if (bucket.perKey.size >= MAX_RATE_MAP && !bucket.perKey.has(key)) {
      const oldest = bucket.perKey.keys().next().value;
      if (oldest !== undefined) bucket.perKey.delete(oldest);
    }
  }

  const cur = bucket.perKey.get(key);
  const next = cur && cur.day === day ? cur.count + 1 : 1;
  if (perKeyLimit > 0 && next > perKeyLimit) {
    return jsonResponse({ error: messages.perKey }, 429);
  }
  bucket.perKey.set(key, { day, count: next });
  bucket.global.count += 1;
  return null;
}

/**
 * Dedicated daily ceiling for Deepgram live WS token minting so a single IP
 * cannot spend the full 1000/day general budget minting live streaming tokens.
 */
const deepgramTokenBucket = createMemoryDailyBucket();

export function guardDeepgramToken(req: Request): Response | null {
  return consumeMemoryDailyBucket(
    deepgramTokenBucket,
    getClientToken(req),
    numEnv("DEEPGRAM_TOKEN_DAILY_LIMIT", 30),
    numEnv("DEEPGRAM_TOKEN_GLOBAL_DAILY_LIMIT", 400),
    {
      global: "Live preview quota reached for today — recording still works!",
      perKey: "Daily live preview allowance reached — recording still works!",
    },
  );
}

/** Reject oversized requests BEFORE buffering JSON or multipart bodies into RAM. */
export function rejectOversizedBody(
  req: Request,
  maxBytes: number,
  message = "Request payload too large.",
): Response | null {
  const cl = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(cl) && cl > maxBytes) {
    return jsonResponse({ error: message }, 413);
  }
  return null;
}

// Warn on first deploy if ALLOWED_ORIGINS is still the default — without this,
// every request from a non-localhost origin is blocked with 403.
if (isProductionRuntime() && Deno.env.get("ALLOWED_ORIGINS") == null) {
  console.warn(
    "[requestGuard] ALLOWED_ORIGINS is not set in production — all cross-origin requests will be blocked. Set it to your deployed domain.",
  );
}

/**
 * Pure policy for the "no auth token configured" case. Open locally (the
 * intended dev flow), but FAIL CLOSED when deployed — a deployer who forgets to
 * set API_AUTH_TOKEN must not silently ship every /api/* route (and the AI bill)
 * open to the internet. Returns true if the request must be BLOCKED.
 *
 * API_PUBLIC=true is the deliberate way out: promapper.app is meant to be a
 * door anyone can walk through, and the house key pays. The flag exists so
 * "public" is something a deployer SAYS, never something they forget — an
 * absent token still bricks, a declared-public deploy serves. The money rails
 * (burst, per-client daily, global ceiling) are what hold the bill down here.
 */
export function shouldBlockUnconfiguredAuth(
  hasToken: boolean,
  deployed: boolean,
  declaredPublic = false,
): boolean {
  return !hasToken && deployed && !declaredPublic;
}

/**
 * BYO OpenRouter key ("the Keys door"): read from the x-openrouter-key
 * header or the pm_byok cookie the client sets. When present, AI costs are
 * the user's, so the house-bill budgets (daily, audio, global) step aside —
 * the burst rate limit stays for everyone. Never logged, never stored.
 */
export function getByoKey(req: Request): string | null {
  const raw = req.headers.get("x-openrouter-key") ??
    getCookies(req.headers)["pm_byok"] ?? null;
  if (!raw) return null;
  const key = raw.trim();
  // Sanity only — a wrong key fails at OpenRouter with the user's name on
  // it. Falling back to the house key would silently move costs to us.
  if (key.length < 8 || key.length > 256 || !/^[\x21-\x7e]+$/.test(key)) {
    return null;
  }
  return key;
}

// First sighting of a BYO key costs one free metadata call to OpenRouter;
// after that it's a cache hit. Fail OPEN on network trouble — the real AI
// call will speak for itself; only an explicit 401/403 blocks.
const BYO_VERIFY_TTL_MS = 3_600_000;
// Keyed by SHA-256 of the key, not the key itself — a heap inspection must
// never surface a live OpenRouter key verbatim. Capped so a botnet cycling
// plausible-shaped garbage can't grow it without bound inside the TTL hour.
const BYO_VERIFY_CACHE_MAX = 1000;
const byoVerifyCache = new Map<string, { ok: boolean; expires: number }>();

async function sha256Hex(value: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(
    new Uint8Array(buf),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

async function verifyByoKey(key: string): Promise<Response | null> {
  const now = Date.now();
  const cacheKey = await sha256Hex(key);
  const cached = byoVerifyCache.get(cacheKey);
  if (cached && cached.expires > now) {
    return cached.ok ? null : byoRefusedResponse();
  }
  try {
    const base = Deno.env.get("OPENROUTER_BASE_URL") ??
      "https://openrouter.ai/api/v1";
    const res = await fetch(`${base}/key`, {
      headers: { Authorization: `Bearer ${key}` },
      // A slow OpenRouter must not stack open connections or stretch the
      // fail-open window (cryptkeeper audit) — 5s then fail open once.
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel();
    const ok = res.status !== 401 && res.status !== 403;
    for (const [k, v] of byoVerifyCache) {
      if (v.expires <= now) byoVerifyCache.delete(k);
    }
    // Insertion-ordered Map: evicting the first key drops the oldest entry.
    if (byoVerifyCache.size >= BYO_VERIFY_CACHE_MAX) {
      const oldest = byoVerifyCache.keys().next().value;
      if (oldest !== undefined) byoVerifyCache.delete(oldest);
    }
    byoVerifyCache.set(cacheKey, { ok, expires: now + BYO_VERIFY_TTL_MS });
    return ok ? null : byoRefusedResponse();
  } catch {
    return null;
  }
}

function byoRefusedResponse(): Response {
  return jsonResponse(
    { error: "OpenRouter refused that key — check it under the key icon." },
    401,
  );
}

/**
 * Get Supporter pass token from request headers or cookie.
 */
export function getSupporterToken(req: Request): string | null {
  const header = req.headers.get("x-promapper-pass") ??
    req.headers.get("x-supporter-pass");
  if (header?.trim()) return header.trim();

  const cookies = getCookies(req.headers);
  const cookie = cookies["pm_supporter_pass"] ?? cookies["qrb_supporter_pass"];
  if (cookie?.trim()) return cookie.trim();

  return null;
}

/**
 * Get verified supporter payload (or null if free/expired/invalid).
 */
export async function getSupporterPayload(req: Request) {
  const token = getSupporterToken(req);
  if (!token) return null;
  return await verifyActiveSupporterPass(token);
}

/**
 * Check if the request is from an active, verified supporter.
 */
export async function isSupporterRequest(req: Request): Promise<boolean> {
  const verified = await getSupporterPayload(req);
  return verified !== null;
}

export async function guardRequest(req: Request): Promise<Response | null> {
  const authBlock = await enforceAuth(req);
  if (authBlock) return authBlock;

  const originBlock = enforceOrigin(req);
  if (originBlock) return originBlock;

  const rateBlock = enforceRateLimit(req);
  if (rateBlock) return rateBlock;

  // Their key, their costs — no bill rails. But verify the key once: without
  // this, a wrong key 401s inside every AI stage, graceful degradation
  // swallows it all, and the user gets a hollow map that looks broken.
  const byoKey = getByoKey(req);
  if (byoKey) return await verifyByoKey(byoKey);

  // Supporter pass: a taller daily rail on the house key, never NO rail. It
  // used to waive both budgets — and a pass is a bearer token (and, until
  // Sept 25, anyone could mint one from the master codes in this public
  // repo), so the house wallet had no floor at all. The global ceiling still
  // counts supporter traffic.
  const limit = apiDailyLimit();
  const supporter = await getSupporterPayload(req);
  const multiplier = supporter?.tier === "guild" ||
      supporter?.tier === "lifetime"
    ? 6
    : supporter
    ? 3
    : 1;
  return await enforceDailyBudgets(req, limit * multiplier);
}

/**
 * The per-client daily budget and the global daily ceiling, charged together in
 * one KV commit. Previously two separate in-memory checks and two Maps.
 */
async function enforceDailyBudgets(
  req: Request,
  clientLimit: number,
): Promise<Response | null> {
  const verdict = await consumeCallBudgets(
    getClientToken(req),
    clientLimit,
    apiGlobalDailyLimit(),
    Date.now(),
  );

  if (verdict.ok) return null;

  return verdict.blew === "global"
    ? jsonResponse(
      { error: "The workshop is unusually busy today — back tomorrow." },
      429,
    )
    : jsonResponse(
      { error: "That's a lot for one day — things reset tomorrow." },
      429,
    );
}

/**
 * Audio budget for the recording routes (/api/process, /api/append,
 * /api/live/chunk). Call AFTER size validation with the actual blob bytes.
 * Disabled until AUDIO_BYTES_PER_DAY is set — flipping tiers on is config,
 * not code.
 *
 * Supporter passes and BYO keys waive the recording budget.
 */
export async function guardAudioBudget(
  req: Request,
  bytes: number,
  housePaysAudio = false,
): Promise<Response | null> {
  // Their key, their audio bill — when their key is what pays.
  if (!housePaysAudio && getByoKey(req)) return null;

  const supporter = await getSupporterPayload(req);
  if (supporter) {
    // Master-code lifetime passes waive cloud audio caps; Solo ($49) and Guild
    // ($99) passes get a daily high-speed cloud audio budget when
    // SUPPORTER_AUDIO_BYTES_PER_DAY is configured, and overflow to On-Device
    // Whisper so unlimited takes remain 100% true without unbounded cloud spend.
    if (supporter.tier === "lifetime") return null;
    const supLimit = supporterAudioBytesPerDay();
    if (supLimit <= 0) return null;
    const tierLimit = supporter.tier === "guild" ? supLimit * 4 : supLimit;
    const tokenKey = `sup:${
      supporter.checkoutId || getSupporterToken(req)?.slice(-24) ||
      getClientToken(req)
    }`;
    const supVerdict = await consumeByteBudget(
      tokenKey,
      bytes,
      tierLimit,
      Date.now(),
    );
    if (supVerdict.ok) return null;
    return jsonResponse(
      {
        error:
          "Daily high-speed cloud audio allowance reached — switching to On-Device Whisper for unlimited local takes.",
        use_local_whisper: true,
      },
      429,
    );
  }

  const byteLimit = audioBytesPerDay();
  if (byteLimit <= 0) return null;

  const verdict = await consumeByteBudget(
    getClientToken(req),
    bytes,
    byteLimit,
    Date.now(),
  );
  if (verdict.ok) return null;

  return jsonResponse(
    {
      error:
        "Today's free cloud audio allowance is used up — local On-Device Whisper transcription is available on this device. You can also unlock with a Supporter Pass or plug in an OpenRouter API key under the key icon.",
      use_local_whisper: true,
    },
    429,
  );
}

/**
 * Dedicated daily ceiling for free-tier live room creation so public demos work
 * smoothly out of the box without unbounded room-creation abuse. Supporters
 * and BYO-key users bypass this cap; `REQUIRE_SUPPORTER_LIVE=true` locks live
 * room creation strictly behind a Supporter Pass or BYOK.
 */
const liveRoomBucket = createMemoryDailyBucket();

/**
 * Guard for live multiplayer collab room creation (/api/live/create).
 * Supporters & BYO Key users always pass. When REQUIRE_SUPPORTER_LIVE=true,
 * free visitors receive 402; otherwise they get a rate-limited free demo path.
 */
export async function guardLiveRoomAccess(
  req: Request,
): Promise<Response | null> {
  const isSupporter = await isSupporterRequest(req);
  if (isSupporter) return null;

  const byoKey = getByoKey(req);
  if (byoKey) return null;

  const requireSupporterLive =
    (Deno.env.get("REQUIRE_SUPPORTER_LIVE") ?? "").trim().toLowerCase() ===
      "true";
  if (requireSupporterLive) {
    return jsonResponse(
      {
        error:
          "Live multiplayer collaboration requires a Supporter Pass or BYO API key.",
        needs_supporter: true,
      },
      402,
    );
  }

  return consumeMemoryDailyBucket(
    liveRoomBucket,
    getClientToken(req),
    numEnv("LIVE_ROOM_DAILY_LIMIT", 10),
    numEnv("LIVE_ROOM_GLOBAL_DAILY_LIMIT", 200),
    {
      global: "Live rooms are full for today — try again tomorrow.",
      perKey:
        "Today's free live room allowance is used up — it refills tomorrow.",
    },
  );
}

/**
 * Guard for intentionally PUBLIC endpoints (e.g. share lookup): rate-limit only,
 * NO auth or origin check, so anyone with the link can still read the share —
 * but a single known shareId can't be hammered without bound.
 */
export function guardPublicRequest(req: Request): Response | null {
  return enforceRateLimit(req);
}

function enforceOrigin(req: Request): Response | null {
  const allowedOrigins = getAllowedOrigins();
  if (allowedOrigins.length === 0) {
    return null;
  }

  const origin = req.headers.get("origin")?.trim() || "";
  if (origin) {
    if (allowedOrigins.includes(origin)) return null;
    // If ALLOWED_ORIGINS wasn't explicitly set in the host env, still allow
    // genuine same-origin browser requests to this server's own Host so a
    // default localhost-only fallback never breaks same-origin demos in prod.
    if (Deno.env.get("ALLOWED_ORIGINS") == null) {
      const host = (req.headers.get("host") ?? "").trim().toLowerCase();
      if (
        host &&
        (origin.toLowerCase() === `https://${host}` ||
          origin.toLowerCase() === `http://${host}`)
      ) {
        return null;
      }
    }
    return jsonResponse({ error: "Origin not allowed" }, 403);
  }

  // No Origin header: reject cross-site fetches everywhere, and in deployed
  // production require Sec-Fetch-Site: same-origin, an allowed Referer, or an
  // explicit bearer/API token so plain scripts cannot drain house AI keys.
  const fetchSite = (req.headers.get("sec-fetch-site") ?? "").toLowerCase();
  if (fetchSite === "cross-site") {
    return jsonResponse({ error: "Origin not allowed" }, 403);
  }
  if (!isProductionRuntime()) return null;
  if (fetchSite === "same-origin") return null;

  const referer = req.headers.get("referer")?.trim() || "";
  if (referer) {
    try {
      if (allowedOrigins.includes(new URL(referer).origin)) return null;
    } catch {
      return jsonResponse({ error: "Origin not allowed" }, 403);
    }
  }
  if (req.headers.get("authorization") || req.headers.get("x-api-token")) {
    return null;
  }
  return jsonResponse({ error: "Origin not allowed" }, 403);
}

function enforceRateLimit(req: Request): Response | null {
  const max = rateLimitMax();
  const windowMs = rateLimitWindowMs();
  if (max <= 0 || windowMs <= 0) {
    return null;
  }

  const key = getClientToken(req);
  const now = Date.now();

  for (const [k, e] of rateMap) {
    if (now - e.windowStart >= windowMs) rateMap.delete(k);
  }
  if (rateMap.size >= MAX_RATE_MAP && !rateMap.has(key)) {
    const oldest = rateMap.keys().next().value;
    if (oldest !== undefined) rateMap.delete(oldest);
  }

  const entry = rateMap.get(key) ?? { count: 0, windowStart: now };

  entry.count += 1;
  rateMap.set(key, entry);

  if (entry.count > max) {
    return jsonResponse(
      {
        error: "Too many requests. Slow down a little.",
        retry_after_ms: windowMs - (now - entry.windowStart),
      },
      429,
    );
  }

  return null;
}

async function enforceAuth(req: Request): Promise<Response | null> {
  const authToken = getAuthToken();
  const deployed = isProductionRuntime();
  if (!isAuthGateEnabled()) {
    if (
      shouldBlockUnconfiguredAuth(
        Boolean(authToken),
        deployed,
        isDeclaredPublic(),
      )
    ) {
      return jsonResponse(
        { error: "Service unavailable: server auth is not configured." },
        503,
      );
    }
    return null;
  }

  if (!authToken) {
    if (
      shouldBlockUnconfiguredAuth(
        false,
        deployed,
        isDeclaredPublic(),
      )
    ) {
      return jsonResponse(
        { error: "Service unavailable: server auth is not configured." },
        503,
      );
    }
    return null;
  }

  const cookies = getCookies(req.headers);
  if (await validateSession(cookies[SESSION_COOKIE_NAME])) {
    return null;
  }

  const rawHeader = req.headers.get("authorization") ??
    req.headers.get("x-api-token");

  if (!rawHeader) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  const token = rawHeader.startsWith("Bearer ")
    ? rawHeader.slice(7).trim()
    : rawHeader.trim();

  if (!token || !timingSafeEqual(token, authToken)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  return null;
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

/** The rate-limit bucket key for a request. Exported for its guard test. */
export function getClientToken(req: Request) {
  // Edge-set headers FIRST. `cf-connecting-ip` and `x-real-ip` are written by
  // the proxy itself and a client cannot forge them through it; the FIRST
  // entry of `x-forwarded-for` is whatever the caller sent, because proxies
  // APPEND. Trusting that first entry meant anyone could mint a brand-new
  // rate-limit bucket per request just by varying the header — bypassing the
  // 60/min burst, the daily cap, and the login brute-force guard with it.
  const edge = req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-real-ip");
  if (edge) return edge.trim() || "unknown";

  // Then the LAST x-forwarded-for entry — the one the nearest proxy appended,
  // and therefore the only one the caller couldn't write. Correct for every
  // topology this app actually runs in: with ONE hop (Deno Deploy) the last
  // entry is what the platform added, and with TWO (Cloudflare in front) the
  // check above already won on cf-connecting-ip. Deno's own remoteAddr is no
  // help here — behind a hosted edge it's the proxy's address, which would
  // collapse every user into a single bucket.
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded.split(",").map((h) => h.trim()).filter(Boolean);
    return hops[hops.length - 1] || "unknown";
  }

  return "unknown";
}
