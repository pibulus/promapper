// Supporter & BYOK reactive signals for ProMapper UI.

import { computed, signal } from "@preact/signals";
import {
  type CheckoutRecovery,
  clearCheckoutRecovery,
  clearSupporterPass,
  type ClientSupporterTier,
  getCheckoutRecovery,
  getStoredPassport,
  getSupporterPass,
  setCheckoutRecovery,
  setSupporterPass,
  type StoredPassport,
  supporterPassExpiry,
  supporterPassStamps,
  supporterPassTier,
} from "../utils/supporter-pass.ts";
import { clearByoKey, getByoKey, setByoKey } from "../utils/byoKey.ts";
import {
  getLocalWhisperPreference,
  setLocalWhisperPreference,
} from "../utils/offlineWhisper.ts";

export const supporterModalOpen = signal(false);
export const isSupporterSignal = signal(false);
export const supporterTierSignal = signal<ClientSupporterTier | null>(null);
export const supporterExpirySignal = signal<Date | null>(null);
/** SS- code + shared name/phrase, once the token carries one. */
export const passportDetailsSignal = signal<StoredPassport | null>(null);
export const passportStampsSignal = signal<string[]>(["promapper"]);
export const byokKeySignal = signal<string | null>(null);
export const localWhisperSignal = signal(false);
/** Paid/pending purchase that could not yet be collected on this device. */
export const checkoutRecoverySignal = signal<CheckoutRecovery | null>(null);
export const checkoutRetryingSignal = signal(false);

/** Persist (best-effort) and expose the recoverable checkout state. */
export function recordCheckoutRecovery(recovery: CheckoutRecovery | null) {
  if (recovery) {
    setCheckoutRecovery(recovery);
  } else {
    clearCheckoutRecovery();
  }
  checkoutRecoverySignal.value = recovery;
}

/**
 * Sync signals with localStorage & cookies.
 */
export function refreshSupporterState() {
  if (typeof window === "undefined") return;

  const pass = getSupporterPass();
  isSupporterSignal.value = pass !== null;
  supporterTierSignal.value = supporterPassTier();
  supporterExpirySignal.value = supporterPassExpiry();
  passportDetailsSignal.value = getStoredPassport();
  passportStampsSignal.value = supporterPassStamps();
  checkoutRecoverySignal.value = getCheckoutRecovery();

  const byo = getByoKey();
  byokKeySignal.value = byo;

  localWhisperSignal.value = getLocalWhisperPreference();
}

export function toggleLocalWhisper(enabled?: boolean) {
  const next = enabled ?? !localWhisperSignal.value;
  setLocalWhisperPreference(next);
  localWhisperSignal.value = next;
}

/**
 * A stored pass is only a claim; the server is the judge. A rotated secret or
 * a dropped code otherwise leaves the badge lit while every request quietly
 * rides the free rail. Asked once per load, and forgotten only on a clear
 * "no" (400) — a network blip or a 429 proves nothing.
 */
export async function confirmStoredPass(): Promise<void> {
  const pass = getSupporterPass();
  if (!pass) return;
  try {
    const res = await fetch("/api/supporter/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pass }),
    });
    if (res.status === 400 || res.status === 401 || res.status === 410) {
      deactivatePass();
      return;
    }
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      // Legacy promapper-pass tokens are upgraded in place here. Same
      // expiry, new identity; the badge never lies about what is stored.
      if (typeof data.license === "string" && data.license !== pass) {
        setSupporterPass(data.license);
        refreshSupporterState();
      }
    }
  } catch {
    // offline — keep the pass; the next load asks again
  }
}

export function openSupporterModal() {
  supporterModalOpen.value = true;
}

export function closeSupporterModal() {
  supporterModalOpen.value = false;
}

export function activatePass(pass: string): boolean {
  const ok = setSupporterPass(pass);
  if (ok) {
    refreshSupporterState();
  }
  return ok;
}

export function deactivatePass() {
  clearSupporterPass();
  refreshSupporterState();
}

/**
 * Refresh earned cross-app Visa Stamps from the Edge Stamp Ledger and persist
 * any reissued JWT carrying updated stamps.
 */
export async function syncRemoteStamps(): Promise<string[]> {
  const pass = getSupporterPass();
  if (!pass) return ["promapper"];
  try {
    const res = await fetch("/api/supporter/stamps", {
      method: "GET",
      headers: {
        "x-promapper-supporter-token": pass,
        "Cache-Control": "no-store",
      },
    });
    if (!res.ok) return passportStampsSignal.value;
    const data = await res.json().catch(() => ({}));
    if (typeof data.license === "string" && data.license !== pass) {
      setSupporterPass(data.license);
      refreshSupporterState();
    }
    if (Array.isArray(data.stamps) && data.stamps.length > 0) {
      passportStampsSignal.value = data.stamps;
      return data.stamps;
    }
  } catch {
    // fail-open
  }
  return passportStampsSignal.value;
}

/**
 * Unify this ProMapper Passport onto another 4-word SoftStack passkey.
 */
export async function rekeyPassport(
  targetPhrase: string,
): Promise<{ ok: boolean; error?: string; stamps?: string[] }> {
  const pass = getSupporterPass();
  if (!pass) {
    return {
      ok: false,
      error: "Unlock your ProMapper Passport before unifying apps.",
    };
  }
  try {
    const res = await fetch("/api/supporter/rekey", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-promapper-supporter-token": pass,
        "Cache-Control": "no-store",
      },
      body: JSON.stringify({ targetPhrase }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.license) {
      return {
        ok: false,
        error: data?.error || "Could not unify onto those four words.",
      };
    }
    setSupporterPass(data.license);
    refreshSupporterState();
    if (Array.isArray(data.stamps) && data.stamps.length > 0) {
      passportStampsSignal.value = data.stamps;
    }
    return { ok: true, stamps: data.stamps };
  } catch {
    return { ok: false, error: "Network error unifying Passport." };
  }
}

export function saveByoKey(key: string) {
  setByoKey(key);
  refreshSupporterState();
}

export function removeByoKey() {
  clearByoKey();
  refreshSupporterState();
}

export const hasProAccess = computed(() => {
  return isSupporterSignal.value || Boolean(byokKeySignal.value);
});
