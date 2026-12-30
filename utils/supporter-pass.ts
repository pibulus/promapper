// Client-side Passport token storage and parsing for ProMapper.
//
// New passes are HS256 JWTs from services/supporterPass.ts and carry the SS-
// code plus the shared name/phrase. Legacy promapper-pass-v1 tokens still read
// here; the next redeem upgrades them in place.

const STORAGE_KEY = "pm_supporter_pass";
const PENDING_CHECKOUT_KEY = "pm_pending_checkout";
const PENDING_CHECKOUT_CLAIM_KEY = "pm_pending_checkout_claim";

export type ClientSupporterTier = "supporter" | "guild" | "lifetime";

export interface ParsedPass {
  tier: ClientSupporterTier;
  exp: number; // seconds
  code?: string;
  name?: string;
  phrase?: string;
  stamps?: string[];
}

export interface StoredPassport {
  code: string;
  name: string;
  phrase: string;
}

function decodeBase64Url(value: string): string | null {
  try {
    let base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4) base64 += "=";
    return atob(base64);
  } catch {
    return null;
  }
}

function parseJson(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export function parsePass(pass: string): ParsedPass | null {
  const trimmed = pass.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(".");
  if (parts.length !== 3) return null;

  // Both legacy promapper-pass-v1.<payload>.<sig> and HS256 JWTs carry the
  // base64url JSON payload in parts[1]; the server is the signature judge.
  const json = parseJson(decodeBase64Url(parts[1]));
  if (!json) return null;

  const rawTier = json.plan ?? json.tier;
  if (
    rawTier !== "supporter" &&
    rawTier !== "guild" &&
    rawTier !== "lifetime"
  ) {
    return null;
  }
  if (!Number.isFinite(json.exp)) return null;

  return {
    tier: rawTier as ClientSupporterTier,
    exp: Number(json.exp),
    ...(typeof json.code === "string" ? { code: json.code } : {}),
    ...(typeof json.name === "string" ? { name: json.name } : {}),
    ...(typeof json.phrase === "string" ? { phrase: json.phrase } : {}),
    ...(Array.isArray(json.stamps)
      ? {
        stamps: json.stamps.filter((s): s is string =>
          typeof s === "string" && s.trim().length > 0
        ),
      }
      : {}),
  };
}

/**
 * Get stored Passport token, or null if missing or expired.
 */
export function getSupporterPass(): string | null {
  if (typeof localStorage === "undefined") return null;
  let pass: string | null = null;
  try {
    pass = localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!pass) return null;

  const parsed = parsePass(pass);
  if (!parsed || parsed.exp < Math.floor(Date.now() / 1000)) {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore blocked storage
    }
    if (typeof document !== "undefined") {
      document.cookie = "pm_supporter_pass=; path=/; max-age=0";
    }
    return null;
  }

  return pass;
}

/** The identity carried by the current token, if it has one. */
export function getStoredPassport(): StoredPassport | null {
  const pass = getSupporterPass();
  if (!pass) return null;
  const parsed = parsePass(pass);
  if (!parsed?.code || !parsed.name || !parsed.phrase) return null;
  return { code: parsed.code, name: parsed.name, phrase: parsed.phrase };
}

/**
 * Store a Passport token and sync with the cookie for server auth.
 */
export function setSupporterPass(pass: string): boolean {
  if (typeof localStorage === "undefined") return false;
  const trimmed = pass.trim();
  const parsed = parsePass(trimmed);
  if (!parsed) return false;

  try {
    localStorage.setItem(STORAGE_KEY, trimmed);
  } catch {
    // Storage blocked or full — still attempt cookie sync for server auth.
  }
  if (typeof document !== "undefined") {
    const maxAge = Math.max(0, parsed.exp - Math.floor(Date.now() / 1000));
    document.cookie = `pm_supporter_pass=${
      encodeURIComponent(trimmed)
    }; path=/; max-age=${maxAge}; SameSite=Lax`;
  }
  return true;
}

/**
 * Remove stored pass.
 */
export function clearSupporterPass() {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore blocked storage
  }
  if (typeof document !== "undefined") {
    document.cookie = "pm_supporter_pass=; path=/; max-age=0";
  }
}

/**
 * Get pass expiry Date object.
 */
export function supporterPassExpiry(): Date | null {
  const pass = getSupporterPass();
  if (!pass) return null;
  const parsed = parsePass(pass);
  return parsed ? new Date(parsed.exp * 1000) : null;
}

/**
 * Get the commercial plan ("supporter" | "guild" | "lifetime") or null.
 */
export function supporterPassTier(): ClientSupporterTier | null {
  const pass = getSupporterPass();
  if (!pass) return null;
  const parsed = parsePass(pass);
  return parsed ? parsed.tier : null;
}

const SHORT_MONTHS = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
];

/** Read earned app stamps from the stored supporter pass JWT. */
export function supporterPassStamps(): string[] {
  const pass = getSupporterPass();
  if (!pass) return ["promapper"];
  const parsed = parsePass(pass);
  if (parsed?.stamps && parsed.stamps.length > 0) return parsed.stamps;
  return ["promapper"];
}

/** Format minted-on-card term stamp from the active supporter pass. */
export function supporterPassTermLabel(
  expiry?: Date | null,
  tier?: ClientSupporterTier | null,
): string {
  const activeTier = tier ?? supporterPassTier();
  if (activeTier === "lifetime") return "FOREVER";
  const exp = expiry ?? supporterPassExpiry();
  if (!exp) return "";
  const label = `${SHORT_MONTHS[exp.getUTCMonth()]} ${exp.getUTCFullYear()}`;
  return exp.getTime() > Date.now() ? `GOOD TIL ${label}` : `LAPSED ${label}`;
}

export function setPendingCheckout(checkoutId: string, claimToken?: string) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PENDING_CHECKOUT_KEY, checkoutId);
    if (claimToken) {
      localStorage.setItem(
        PENDING_CHECKOUT_CLAIM_KEY,
        JSON.stringify({ checkoutId, claimToken }),
      );
    }
  } catch {
    // Ignore blocked or full storage
  }
}

export function getPendingCheckout(): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(PENDING_CHECKOUT_KEY);
  } catch {
    return null;
  }
}

export function getPendingCheckoutClaim(checkoutId: string): string | null {
  if (typeof localStorage === "undefined" || !checkoutId) return null;
  try {
    const raw = localStorage.getItem(PENDING_CHECKOUT_CLAIM_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      checkoutId?: string;
      claimToken?: string;
    };
    if (parsed?.checkoutId === checkoutId && typeof parsed.claimToken === "string") {
      return parsed.claimToken;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearPendingCheckout() {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(PENDING_CHECKOUT_KEY);
    localStorage.removeItem(PENDING_CHECKOUT_CLAIM_KEY);
  } catch {
    // Ignore blocked storage
  }
}
