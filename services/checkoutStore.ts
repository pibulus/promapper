// Checkout Store for ProMapper Supporter Passes using Deno KV.
// Tracks pending checkouts, marks paid transactions, and stores signed passes.

import {
  getPassportSecret,
  hashPasskeyPhrase,
  hashPassportCode,
  mintSupporterPassport,
} from "./supporterPass.ts";
import {
  getPassportRecord,
  isPasskeyTakenByOther,
  type PassportRecord,
  savePassportRecord,
} from "./passportStore.ts";
import { grantPassportStamp } from "./stampLedger.ts";
import { getSharedKv } from "@services/kv.ts";
import { escapeHtml } from "@utils/sanitize.ts";
import {
  hashCodeAsync,
  openCheckoutPhraseAsync,
  sealCheckoutPhraseAsync,
} from "../utils/softstack-passport/server-crypto.js";
import {
  normalizeStamps,
  parseFourWordPasskey,
} from "../utils/softstack-passport/index.js";

export interface CheckoutRecord {
  checkoutId: string;
  status: "pending" | "paid" | "failed" | "conflict";
  plan?: "solo" | "guild";
  amount: number;
  currency: string;
  providerOrderId?: string;
  paymentId?: string;
  email?: string;
  claimTokenHash?: string;
  targetPhraseSealed?: unknown;
  conflictError?: string;
  licenseToken?: string;
  code?: string;
  name?: string;
  phrase?: string;
  createdAt: number;
  paidAt?: number;
}

export function generateClaimToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/,
    "",
  );
}

export async function hashClaimToken(token: string): Promise<string> {
  const clean = token.trim();
  if (!clean) return "";
  return await hashCodeAsync(`claim:${clean}`, getPassportSecret());
}

export async function verifyClaimToken(
  expectedHash: string,
  providedToken: string,
): Promise<boolean> {
  if (!expectedHash || !providedToken) return false;
  const actualHash = await hashClaimToken(providedToken);
  if (!actualHash || actualHash.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < expectedHash.length; i++) {
    diff |= expectedHash.charCodeAt(i) ^ actualHash.charCodeAt(i);
  }
  return diff === 0;
}

function getKv(): Promise<Deno.Kv | null> {
  return getSharedKv({ required: true, tag: "CheckoutStore" });
}

// In-memory fallback for local dev / tests when KV is not available
const memStore = new Map<string, CheckoutRecord>();

/**
 * Save a newly created pending checkout.
 */
export async function savePendingCheckout(data: {
  checkoutId: string;
  plan?: "solo" | "guild";
  amount: number;
  currency: string;
  providerOrderId?: string;
  email?: string;
  claimTokenHash?: string;
  targetPhrase?: string;
}): Promise<CheckoutRecord> {
  let targetPhraseSealed: unknown;
  if (data.targetPhrase) {
    const parsed = parseFourWordPasskey(data.targetPhrase);
    if (parsed) {
      targetPhraseSealed = await sealCheckoutPhraseAsync(
        parsed.phrase,
        getPassportSecret(),
      );
      if (!targetPhraseSealed) {
        throw new Error(
          "Could not seal the chosen 4-word passkey (server secret misconfigured).",
        );
      }
    }
  }

  const record: CheckoutRecord = {
    checkoutId: data.checkoutId,
    status: "pending",
    plan: data.plan,
    amount: data.amount,
    currency: data.currency,
    providerOrderId: data.providerOrderId,
    email: data.email,
    ...(data.claimTokenHash ? { claimTokenHash: data.claimTokenHash } : {}),
    ...(targetPhraseSealed ? { targetPhraseSealed } : {}),
    createdAt: Date.now(),
  };

  const kv = await getKv();
  if (kv) {
    await kv.set(["promapper_checkouts", data.checkoutId], record, {
      expireIn: 30 * 24 * 60 * 60 * 1000, // 30 days
    });
    if (data.providerOrderId) {
      await kv.set(
        ["promapper_orders", data.providerOrderId],
        data.checkoutId,
        { expireIn: 30 * 24 * 60 * 60 * 1000 },
      );
    }
  } else {
    memStore.set(data.checkoutId, record);
    if (data.providerOrderId) {
      memStore.set(`order:${data.providerOrderId}`, record);
    }
  }

  return record;
}

/**
 * Attach Square's providerOrderId to an already-persisted pending checkout.
 */
export async function attachOrderToCheckout(
  checkoutId: string,
  providerOrderId: string,
): Promise<CheckoutRecord | null> {
  if (!checkoutId || !providerOrderId) return null;
  const existing = await getCheckout(checkoutId);
  if (!existing) return null;
  const updated: CheckoutRecord = { ...existing, providerOrderId };
  const kv = await getKv();
  if (kv) {
    await kv.set(["promapper_checkouts", checkoutId], updated, {
      expireIn: 30 * 24 * 60 * 60 * 1000,
    });
    await kv.set(["promapper_orders", providerOrderId], checkoutId, {
      expireIn: 30 * 24 * 60 * 60 * 1000,
    });
  } else {
    memStore.set(checkoutId, updated);
    memStore.set(`order:${providerOrderId}`, updated);
  }
  return updated;
}

/**
 * Get checkout by ID.
 */
export async function getCheckout(
  checkoutId: string,
): Promise<CheckoutRecord | null> {
  const kv = await getKv();
  if (kv) {
    const res = await kv.get<CheckoutRecord>([
      "promapper_checkouts",
      checkoutId,
    ]);
    return res.value;
  }
  return memStore.get(checkoutId) ?? null;
}

/**
 * Find checkout ID from Square order ID.
 */
export async function findCheckoutIdByOrderId(
  orderId: string,
): Promise<string | null> {
  if (!orderId) return null;
  const kv = await getKv();
  if (kv) {
    const res = await kv.get<string>(["promapper_orders", orderId]);
    return res.value;
  }
  const record = memStore.get(`order:${orderId}`);
  return record ? record.checkoutId : null;
}

/**
 * Mark a checkout as paid, mint a signed supporter pass token, and save it.
 */
export async function markCheckoutPaid(options: {
  checkoutId: string;
  providerOrderId?: string;
  paymentId?: string;
  email?: string;
}): Promise<CheckoutRecord | null> {
  const kv = await getKv();
  const existingKv = kv
    ? await kv.get<CheckoutRecord>(["promapper_checkouts", options.checkoutId])
    : null;
  const existing = kv
    ? existingKv!.value
    : (memStore.get(options.checkoutId) ?? null);

  // Never mint a ProMapper pass for an unknown / foreign checkout ID.
  if (!existing) return null;

  // Square sends payment.created AND payment.updated, and retries anything
  // that hiccups. The second COMPLETED must not mint a second pass or send a
  // second receipt — the first one already did the job.
  if (existing.status === "paid" && existing.licenseToken) {
    // Self-heal passport record if an older non-atomic write missed it.
    if (
      existing.code && existing.phrase &&
      !(await getPassportRecord(existing.code))
    ) {
      await savePassportRecord({
        code: existing.code,
        name: existing.name || "",
        phrase: existing.phrase,
        licenseToken: existing.licenseToken,
        exp: Math.floor((existing.paidAt ?? Date.now()) / 1000) +
          365 * 24 * 60 * 60,
        checkoutId: existing.checkoutId,
        email: existing.email,
      });
    }
    return existing;
  }
  if (existing.status !== "pending") return existing;
  const now = Date.now();

  const existingAmount = existing.amount;
  const plan = existing.plan ?? (existingAmount >= 9000 ? "guild" : "solo");
  const tier = plan === "guild" ? "guild" : "supporter";

  let targetPhrase = "";
  if (existing.targetPhraseSealed) {
    let opened = "";
    try {
      opened = await openCheckoutPhraseAsync(
        existing.targetPhraseSealed as {
          v: number;
          iv: string;
          tag: string;
          ct: string;
        },
        getPassportSecret(),
      );
    } catch {
      opened = "";
    }
    targetPhrase = parseFourWordPasskey(opened)?.phrase || "";
    if (!targetPhrase) {
      const conflicted: CheckoutRecord = {
        ...existing,
        status: "conflict",
        providerOrderId: options.providerOrderId ?? existing.providerOrderId,
        paymentId: options.paymentId ?? existing.paymentId,
        email: options.email ?? existing.email,
        conflictError:
          "Could not decrypt the chosen 4-word passkey for this checkout. Contact hello@promapper.app with your checkout receipt so we can link it right away.",
        paidAt: now,
      };
      if (kv) {
        await kv.set(["promapper_checkouts", options.checkoutId], conflicted, {
          expireIn: 30 * 24 * 60 * 60 * 1000,
        });
      } else {
        memStore.set(options.checkoutId, conflicted);
      }
      const err = new Error(
        "SEAL_DECRYPT_FAILED: targetPhraseSealed could not be decrypted",
      );
      (err as Error & { code?: string }).code = "SEAL_DECRYPT_FAILED";
      throw err;
    }
  }

  if (targetPhrase && await isPasskeyTakenByOther(targetPhrase)) {
    const conflicted: CheckoutRecord = {
      ...existing,
      status: "conflict",
      plan,
      providerOrderId: options.providerOrderId ?? existing.providerOrderId,
      paymentId: options.paymentId ?? existing.paymentId,
      email: options.email ?? existing.email,
      conflictError:
        "Those 4 words already belong to another ProMapper Passport. Contact hello@promapper.app with your checkout receipt so we can settle it right away.",
      paidAt: now,
    };
    if (kv) {
      await kv.set(["promapper_checkouts", options.checkoutId], conflicted, {
        expireIn: 30 * 24 * 60 * 60 * 1000,
      });
    } else {
      memStore.set(options.checkoutId, conflicted);
    }
    return conflicted;
  }

  let minted = await mintSupporterPassport({
    seed: `checkout:${options.checkoutId}`,
    ...(targetPhrase ? { phrase: targetPhrase } : {}),
    checkoutId: options.checkoutId,
    email: options.email ?? existing.email,
    durationDays: 365,
    tier,
  });

  // Grant ProMapper stamp on the shared Edge Stamp Ledger and embed any
  // pre-existing cross-app stamps into the minted JWT immediately.
  const codeHash = await hashPassportCode(minted.code);
  const ledgerStamps = await grantPassportStamp({ codeHash });
  const mergedStamps = normalizeStamps([...ledgerStamps, "promapper"]);
  if (mergedStamps.length > 1) {
    minted = await mintSupporterPassport({
      phrase: minted.phrase,
      checkoutId: options.checkoutId,
      email: options.email ?? existing.email,
      exp: minted.exp,
      tier,
      stamps: mergedStamps,
    });
  }

  const updated: CheckoutRecord = {
    ...existing,
    status: "paid",
    plan,
    amount: existingAmount,
    currency: existing.currency,
    providerOrderId: options.providerOrderId ?? existing.providerOrderId,
    paymentId: options.paymentId ?? existing.paymentId,
    email: options.email ?? existing.email,
    licenseToken: minted.token,
    code: minted.code,
    name: minted.name,
    phrase: minted.phrase,
    paidAt: now,
  };

  const passportRecord: PassportRecord = {
    code: updated.code!,
    name: updated.name!,
    phrase: updated.phrase!,
    licenseToken: updated.licenseToken!,
    exp: minted.exp,
    passportId: updated.checkoutId,
    checkoutId: updated.checkoutId,
    email: updated.email,
    updatedAt: now,
  };

  const ttlMs = 400 * 24 * 60 * 60 * 1000;
  if (kv) {
    const phraseHash = await hashPasskeyPhrase(passportRecord.phrase);
    const atomic = kv.atomic().check(existingKv!);
    atomic.set(["promapper_checkouts", options.checkoutId], updated, {
      expireIn: ttlMs,
    });
    if (updated.providerOrderId) {
      atomic.set(
        ["promapper_orders", updated.providerOrderId],
        options.checkoutId,
        { expireIn: ttlMs },
      );
    }
    atomic.set(["promapper_passports", passportRecord.code], passportRecord, {
      expireIn: ttlMs,
    });
    if (phraseHash) {
      atomic.set(
        ["promapper_passkey_index", phraseHash],
        passportRecord.code,
        { expireIn: ttlMs },
      );
    }
    const commit = await atomic.commit();
    if (!commit.ok) {
      // A concurrent webhook delivery won the pending -> paid transition.
      const winner = await getCheckout(options.checkoutId);
      return winner ?? updated;
    }
  } else {
    memStore.set(options.checkoutId, updated);
    await savePassportRecord(passportRecord);
  }

  // Only the atomic winner sends the receipt email.
  if (updated.email) {
    await sendSupporterReceiptEmail({
      email: updated.email,
      code: updated.code!,
      name: updated.name!,
      phrase: updated.phrase!,
      checkoutId: options.checkoutId,
    }).catch(() => {});
  }

  return updated;
}

export function isSupporterEmailConfigured(): boolean {
  return Boolean(Deno.env.get("RESEND_API_KEY")?.trim());
}

/**
 * Send a receipt / recovery email with the 1-click unlock link via Resend.
 */
export async function sendSupporterReceiptEmail(options: {
  email: string;
  code: string;
  name: string;
  phrase: string;
  checkoutId?: string;
  appOrigin?: string;
}): Promise<{ sent: boolean; error?: string }> {
  if (!options.email || !options.email.includes("@")) {
    return {
      sent: false,
      error: "That email address looks off.",
    };
  }
  const resendApiKey = Deno.env.get("RESEND_API_KEY")?.trim();
  if (!resendApiKey) {
    return {
      sent: false,
      error: "Passport email needs server setup first.",
    };
  }

  const appUrl = (
    options.appOrigin?.trim() ||
    Deno.env.get("APP_URL")?.trim() ||
    "https://promapper.app"
  ).replace(/\/+$/, "");
  // Fragment link carrying the 4-word passkey, never in server query logs.
  const unlockLink = `${appUrl}/#phrase=${encodeURIComponent(options.phrase)}`;
  const from = Deno.env.get("RESEND_FROM_EMAIL")?.trim() ||
    "ProMapper <hello@promapper.app>";
  const safeName = escapeHtml(options.name || "SoftStack Passport");
  const safePhrase = escapeHtml(options.phrase);

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [options.email],
        subject: "ProMapper Passport is ready",
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 540px; margin: 0 auto; padding: 24px; background: #fffef7; border: 3px solid #1e1714; border-radius: 20px; box-shadow: 0 4px 0 #1e1714;">
            <div style="background: linear-gradient(135deg, #fff0f6 0%, #fef3c7 52%, #e0f2fe 100%); border: 2px solid #1e1714; border-radius: 16px; padding: 18px 20px; margin: 0 0 18px; box-shadow: 0 3px 0 #1e1714;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
                <tr>
                  <td style="vertical-align: middle;">
                    <span style="display: inline-block; width: 28px; height: 20px; border-radius: 5px; background: linear-gradient(135deg, #f7e08a, #cfae3d, #fdf3bd); border: 1px solid #8a6a18; vertical-align: middle; margin-right: 8px;"></span>
                    <span style="font-size: 11px; font-weight: 900; letter-spacing: .14em; text-transform: uppercase; color: #1e1714; vertical-align: middle;">ProMapper Passport</span>
                  </td>
                  <td align="right" style="font-size: 10px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: #57524b;">SoftStack</td>
                </tr>
              </table>
              <h1 style="font-size: 22px; font-weight: 900; color: #1e1714; margin: 12px 0 8px;">${safeName}</h1>
              <div style="margin-top: 10px; padding: 10px 12px; background: #fffef7; border: 1.5px solid #1e1714; border-radius: 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; font-weight: 800; letter-spacing: .03em; color: #1e1714;">${safePhrase}</div>
            </div>
            <p style="font-size: 15px; line-height: 1.5; color: #3a322c; margin: 0 0 20px;">
              One 4-word Passport across every SoftStack app. Open the link below or enter the 4-word passkey under <strong>Redeem</strong>.
            </p>
            <div style="margin: 24px 0; text-align: center;">
              <a href="${unlockLink}" style="display: inline-block; padding: 14px 28px; background: #ffbe0b; color: #1e1714; text-decoration: none; font-weight: 900; font-size: 16px; border: 3px solid #1e1714; border-radius: 12px; box-shadow: 4px 4px 0px #1e1714;">
                Open ProMapper Passport
              </a>
            </div>
            <p style="font-size: 12px; color: #8e8072; margin-top: 24px; border-top: 1px solid #e2d9cd; padding-top: 12px;">
              ProMapper by Pablo Alvarado · Zero tracking, zero surveillance.
            </p>
          </div>
        `,
        text:
          `${options.name}\n4-word passkey: ${options.phrase}\n\nOpen ProMapper: ${unlockLink}\n`,
      }),
    });
    if (!res.ok) {
      console.error("[CheckoutStore] Resend rejected email:", res.status);
      return { sent: false, error: "The email did not send. Try again." };
    }
    return { sent: true };
  } catch (err) {
    console.error("[CheckoutStore] Resend email error (non-fatal):", err);
    return { sent: false, error: "The email did not send. Try again." };
  }
}
