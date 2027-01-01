// Passport index for ProMapper: PBKDF2(phrase) → SS- code → the token/identity.
//
// The 4-word passphrase is the root credential; the SS- code is the public
// handle. The token is re-verified before it leaves.

import {
  getPassportSecret,
  hashPasskeyPhrase,
  mintSupporterPassport,
  passportForSeed,
  type SupporterPayload,
  verifySupporterPass,
} from "./supporterPass.ts";
import { getSharedKv } from "@services/kv.ts";
import { parseFourWordPasskey } from "../utils/softstack-passport/index.js";

export interface PassportRecord {
  code: string;
  name: string;
  phrase: string;
  licenseToken: string;
  exp: number;
  /** Stable lineage ID across Unify apps rekeys so own unify-back is allowed. */
  passportId?: string;
  checkoutId?: string;
  email?: string;
  aliases?: string[];
  retired?: boolean;
  replacedByCode?: string;
  /** Filled by savePassportRecord. */
  updatedAt?: number;
}

interface RetiredPhraseEntry {
  retiredById: string;
  replacedByCode: string;
  retiredAt: number;
}

interface LockoutState {
  misses: number;
  windowStart: number;
}

const KEY_PREFIX = "promapper_passports";
const KEY_PREFIX_PHRASE = "promapper_passkey_index";
const KEY_PREFIX_RETIRED = "promapper_passkey_retired";
const KEY_PREFIX_LOCKOUT = "promapper_passkey_lockout";
const LOCKOUT_MAX_MISSES = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const RECORD_TTL_MS = 400 * 24 * 60 * 60 * 1000;

function getKv(): Promise<Deno.Kv | null> {
  return getSharedKv({ required: true, tag: "PassportStore" });
}

const memStore = new Map<string, PassportRecord>();
const memPhraseIndex = new Map<string, string>();
const memRetiredPhrases = new Map<string, RetiredPhraseEntry>();
const memLockouts = new Map<string, LockoutState>();

export async function savePassportRecord(
  record: PassportRecord,
): Promise<void> {
  const value: PassportRecord = {
    ...record,
    passportId: record.passportId || record.checkoutId || record.code,
    updatedAt: Date.now(),
  };
  const phraseHash = record.phrase
    ? await hashPasskeyPhrase(record.phrase)
    : "";
  const kv = await getKv();
  if (kv) {
    await kv.set([KEY_PREFIX, record.code], value, {
      expireIn: RECORD_TTL_MS,
    });
    if (phraseHash && !record.retired) {
      await kv.set([KEY_PREFIX_PHRASE, phraseHash], record.code, {
        expireIn: RECORD_TTL_MS,
      });
    }
  } else {
    memStore.set(record.code, value);
    if (phraseHash && !record.retired) {
      memPhraseIndex.set(phraseHash, record.code);
    }
  }
}

export async function getPassportRecord(
  code: string,
): Promise<PassportRecord | null> {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return null;
  const kv = await getKv();
  if (kv) {
    const res = await kv.get<PassportRecord>([KEY_PREFIX, normalized]);
    return res.value;
  }
  return memStore.get(normalized) ?? null;
}

/**
 * Verify a supporter JWT AND confirm its Passport has not been retired via rekey.
 * Use this for all paid gates, email-pass, rekey, stamps, and redeem checks.
 */
export async function verifyActiveSupporterPass(
  token: string | null | undefined,
  secret?: string,
): Promise<SupporterPayload | null> {
  const verified = await verifySupporterPass(token, secret);
  if (!verified) return null;
  if (verified.code) {
    const stored = await getPassportRecord(verified.code);
    if (stored?.retired) return null;
  }
  if (verified.phrase && await isRetiredPasskey(verified.phrase)) {
    return null;
  }
  return verified;
}

export async function getPassportRecordByPhrase(
  phrase: string,
): Promise<PassportRecord | null> {
  const parsed = parseFourWordPasskey(phrase);
  if (!parsed) return null;
  const phraseHash = await hashPasskeyPhrase(parsed.phrase);
  if (!phraseHash) return null;

  const kv = await getKv();
  if (kv) {
    const indexed = await kv.get<string>([KEY_PREFIX_PHRASE, phraseHash]);
    if (indexed.value) {
      const record = await getPassportRecord(indexed.value);
      if (record && !record.retired) return record;
    }
  } else {
    const indexedCode = memPhraseIndex.get(phraseHash);
    if (indexedCode) {
      const record = memStore.get(indexedCode);
      if (record && !record.retired) return record;
    }
  }

  // Fallback for deterministic phrase -> code derivation
  const derived = await passportForSeed(parsed.phrase, getPassportSecret());
  const record = await getPassportRecord(derived.code);
  if (record && !record.retired && record.phrase === parsed.phrase) {
    return record;
  }
  return null;
}

export async function isRetiredPasskey(
  phrase: string,
  { allowOwnerId = "" } = {},
): Promise<boolean> {
  const parsed = parseFourWordPasskey(phrase);
  if (!parsed) return false;
  const phraseHash = await hashPasskeyPhrase(parsed.phrase);
  if (!phraseHash) return false;

  const kv = await getKv();
  const entry = kv
    ? (await kv.get<RetiredPhraseEntry>([KEY_PREFIX_RETIRED, phraseHash])).value
    : (memRetiredPhrases.get(phraseHash) ?? null);
  if (!entry) return false;
  if (allowOwnerId && entry.retiredById === allowOwnerId) return false;
  return true;
}

export async function isPasskeyTakenByOther(
  phrase: string,
  { allowCode = "", allowOwnerId = "" } = {},
): Promise<boolean> {
  const parsed = parseFourWordPasskey(phrase);
  if (!parsed) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  const existing = await getPassportRecordByPhrase(parsed.phrase);
  if (
    existing &&
    !existing.retired &&
    existing.exp >= nowSec &&
    existing.code !== allowCode
  ) {
    const ownerId = existing.passportId || existing.checkoutId || existing.code;
    if (!allowOwnerId || ownerId !== allowOwnerId) {
      return true;
    }
  }
  return await isRetiredPasskey(parsed.phrase, { allowOwnerId });
}

export type RekeyResult =
  | {
    ok: true;
    record: PassportRecord;
    oldCode: string;
    newCode: string;
    stamps: string[];
  }
  | {
    ok: false;
    code: "INVALID_PHRASE" | "SAME_PHRASE" | "PASSPORT_CONFLICT" | "NOT_FOUND";
    error: string;
  };

/**
 * Atomically unify an active ProMapper Passport onto another 4-word passkey.
 * Preserves tier, expiry, checkout lineage, and retires the previous phrase
 * so old codes cannot double-unlock while allowing own unify-back.
 */
export async function rekeyPassportRecord(options: {
  currentPayload: SupporterPayload;
  currentCode: string;
  currentPhrase: string;
  targetPhrase: string;
}): Promise<RekeyResult> {
  const parsedTarget = parseFourWordPasskey(options.targetPhrase);
  if (!parsedTarget) {
    return {
      ok: false,
      code: "INVALID_PHRASE",
      error: "Enter four valid SoftStack words.",
    };
  }
  const parsedCurrent = parseFourWordPasskey(options.currentPhrase);
  if (parsedCurrent && parsedCurrent.phrase === parsedTarget.phrase) {
    return {
      ok: false,
      code: "SAME_PHRASE",
      error: "Already using those four words.",
    };
  }

  const currentRecord = await getPassportRecord(options.currentCode);
  if (currentRecord?.retired) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error:
        "Those four words were already replaced. Unlock with your newer four words.",
    };
  }

  const ownerId = currentRecord?.passportId ||
    options.currentPayload.checkoutId ||
    options.currentCode;

  if (
    await isPasskeyTakenByOther(parsedTarget.phrase, {
      allowCode: options.currentCode,
      allowOwnerId: ownerId,
    })
  ) {
    return {
      ok: false,
      code: "PASSPORT_CONFLICT",
      error:
        "Those 4 words already belong to another ProMapper Passport. Switch to it instead, or pick different words.",
    };
  }

  const minted = await mintSupporterPassport({
    phrase: parsedTarget.phrase,
    tier: options.currentPayload.tier,
    exp: options.currentPayload.exp,
    checkoutId: options.currentPayload.checkoutId ?? currentRecord?.checkoutId,
    email: options.currentPayload.email ?? currentRecord?.email,
    stamps: options.currentPayload.stamps,
  });

  const nextRecord: PassportRecord = {
    code: minted.code,
    name: minted.name,
    phrase: minted.phrase,
    licenseToken: minted.token,
    exp: minted.exp,
    passportId: ownerId,
    checkoutId: options.currentPayload.checkoutId ?? currentRecord?.checkoutId,
    email: options.currentPayload.email ?? currentRecord?.email,
    aliases: Array.from(
      new Set([
        ...(currentRecord?.aliases || []),
        options.currentCode,
      ]),
    ),
    updatedAt: Date.now(),
  };

  const oldPhraseHash = parsedCurrent
    ? await hashPasskeyPhrase(parsedCurrent.phrase)
    : "";
  const newPhraseHash = await hashPasskeyPhrase(parsedTarget.phrase);
  const retiredEntry: RetiredPhraseEntry = {
    retiredById: ownerId,
    replacedByCode: minted.code,
    retiredAt: Date.now(),
  };

  const kv = await getKv();
  if (kv) {
    const oldKv = await kv.get<PassportRecord>([
      KEY_PREFIX,
      options.currentCode,
    ]);
    if (oldKv.value?.retired) {
      return {
        ok: false,
        code: "NOT_FOUND",
        error:
          "Those four words were already replaced. Unlock with your newer four words.",
      };
    }
    const targetPhraseKv = await kv.get<string>([
      KEY_PREFIX_PHRASE,
      newPhraseHash,
    ]);
    if (
      targetPhraseKv.value &&
      targetPhraseKv.value !== options.currentCode &&
      targetPhraseKv.value !== minted.code
    ) {
      return {
        ok: false,
        code: "PASSPORT_CONFLICT",
        error: "Those 4 words already belong to another ProMapper Passport.",
      };
    }

    const atomic = kv.atomic();
    // Always include oldKv in CAS even when versionstamp is null (absence check)
    // so two concurrent rekeys for an unstored/expired record cannot both commit.
    atomic.check(oldKv);
    atomic.check(targetPhraseKv);
    atomic.set([KEY_PREFIX, minted.code], nextRecord, {
      expireIn: RECORD_TTL_MS,
    });
    atomic.set([KEY_PREFIX_PHRASE, newPhraseHash], minted.code, {
      expireIn: RECORD_TTL_MS,
    });
    atomic.delete([KEY_PREFIX_RETIRED, newPhraseHash]);

    if (options.currentCode !== minted.code) {
      const retiredOld: PassportRecord = {
        ...(oldKv.value ?? {
          code: options.currentCode,
          name: options.currentPayload.name || "",
          phrase: parsedCurrent?.phrase || options.currentPhrase,
          licenseToken: "",
          exp: options.currentPayload.exp,
        }),
        passportId: ownerId,
        retired: true,
        replacedByCode: minted.code,
        updatedAt: Date.now(),
      };
      atomic.set([KEY_PREFIX, options.currentCode], retiredOld, {
        expireIn: RECORD_TTL_MS,
      });
    }
    if (oldPhraseHash && oldPhraseHash !== newPhraseHash) {
      atomic.delete([KEY_PREFIX_PHRASE, oldPhraseHash]);
      atomic.set([KEY_PREFIX_RETIRED, oldPhraseHash], retiredEntry, {
        expireIn: RECORD_TTL_MS,
      });
    }

    const commit = await atomic.commit();
    if (!commit.ok) {
      return {
        ok: false,
        code: "PASSPORT_CONFLICT",
        error: "Passport changed concurrently — please try once more.",
      };
    }
  } else {
    memStore.set(minted.code, nextRecord);
    memPhraseIndex.set(newPhraseHash, minted.code);
    memRetiredPhrases.delete(newPhraseHash);
    if (options.currentCode !== minted.code) {
      const prev = memStore.get(options.currentCode);
      memStore.set(options.currentCode, {
        ...(prev ?? {
          code: options.currentCode,
          name: options.currentPayload.name || "",
          phrase: parsedCurrent?.phrase || options.currentPhrase,
          licenseToken: "",
          exp: options.currentPayload.exp,
        }),
        passportId: ownerId,
        retired: true,
        replacedByCode: minted.code,
        updatedAt: Date.now(),
      });
    }
    if (oldPhraseHash && oldPhraseHash !== newPhraseHash) {
      memPhraseIndex.delete(oldPhraseHash);
      memRetiredPhrases.set(oldPhraseHash, retiredEntry);
    }
  }

  return {
    ok: true,
    record: nextRecord,
    oldCode: options.currentCode,
    newCode: minted.code,
    stamps: options.currentPayload.stamps || ["promapper"],
  };
}

export async function isPhraseLockedOut(phrase: string): Promise<boolean> {
  const parsed = parseFourWordPasskey(phrase);
  if (!parsed) return false;
  const phraseHash = await hashPasskeyPhrase(parsed.phrase);
  if (!phraseHash) return false;

  const now = Date.now();
  const kv = await getKv();
  if (kv) {
    const res = await kv.get<LockoutState>([KEY_PREFIX_LOCKOUT, phraseHash]);
    const state = res.value;
    if (!state) return false;
    if (now - state.windowStart > LOCKOUT_WINDOW_MS) return false;
    return state.misses >= LOCKOUT_MAX_MISSES;
  }

  const state = memLockouts.get(phraseHash);
  if (!state) return false;
  if (now - state.windowStart > LOCKOUT_WINDOW_MS) {
    memLockouts.delete(phraseHash);
    return false;
  }
  return state.misses >= LOCKOUT_MAX_MISSES;
}

export async function recordPhraseFailure(phrase: string): Promise<void> {
  const parsed = parseFourWordPasskey(phrase);
  if (!parsed) return;
  const phraseHash = await hashPasskeyPhrase(parsed.phrase);
  if (!phraseHash) return;

  const now = Date.now();
  const kv = await getKv();
  if (kv) {
    const res = await kv.get<LockoutState>([KEY_PREFIX_LOCKOUT, phraseHash]);
    const prev = res.value;
    const next: LockoutState =
      prev && now - prev.windowStart <= LOCKOUT_WINDOW_MS
        ? { misses: prev.misses + 1, windowStart: prev.windowStart }
        : { misses: 1, windowStart: now };
    await kv.set([KEY_PREFIX_LOCKOUT, phraseHash], next, {
      expireIn: LOCKOUT_WINDOW_MS,
    });
    return;
  }

  const prev = memLockouts.get(phraseHash);
  const next: LockoutState = prev && now - prev.windowStart <= LOCKOUT_WINDOW_MS
    ? { misses: prev.misses + 1, windowStart: prev.windowStart }
    : { misses: 1, windowStart: now };
  memLockouts.set(phraseHash, next);
}

export async function clearPhraseFailures(phrase: string): Promise<void> {
  const parsed = parseFourWordPasskey(phrase);
  if (!parsed) return;
  const phraseHash = await hashPasskeyPhrase(parsed.phrase);
  if (!phraseHash) return;

  const kv = await getKv();
  if (kv) {
    await kv.delete([KEY_PREFIX_LOCKOUT, phraseHash]);
  } else {
    memLockouts.delete(phraseHash);
  }
}
