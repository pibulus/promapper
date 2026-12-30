// Checkout Store for ProMapper Supporter Passes using Deno KV.
// Tracks pending checkouts, marks paid transactions, and stores signed passes.

import {
  getPassportSecret,
  hashPassportCode,
  mintSupporterPassport,
} from "./supporterPass.ts";
import { isPasskeyTakenByOther, savePassportRecord } from "./passportStore.ts";
import { grantPassportStamp } from "./stampLedger.ts";
import { getSharedKv } from "@services/kv.ts";
import { escapeHtml } from "@utils/sanitize.ts";
import {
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
  targetPhraseSealed?: unknown;
  conflictError?: string;
  licenseToken?: string;
  code?: string;
  name?: string;
  phrase?: string;
  createdAt: number;
  paidAt?: number;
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
  const existing = await getCheckout(options.checkoutId);
  // Square sends payment.created AND payment.updated, and retries anything
  // that hiccups. The second COMPLETED must not mint a second pass or send a
  // second receipt — the first one already did the job.
  if (existing?.status === "paid" && existing.licenseToken) return existing;
  if (existing?.status === "conflict") return existing;
  const now = Date.now();

  const existingAmount = existing?.amount ?? 4900;
  const plan = existing?.plan ?? (existingAmount >= 9000 ? "guild" : "solo");
  const tier = plan === "guild" ? "guild" : "supporter";

  let targetPhrase = "";
  if (existing?.targetPhraseSealed) {
    const opened = await openCheckoutPhraseAsync(
      existing.targetPhraseSealed as {
        v: number;
        iv: string;
        tag: string;
        ct: string;
      },
      getPassportSecret(),
    ).catch(() => "");
    targetPhrase = parseFourWordPasskey(opened)?.phrase || "";
  }

  if (targetPhrase && await isPasskeyTakenByOther(targetPhrase)) {
    const conflicted: CheckoutRecord = {
      checkoutId: options.checkoutId,
      status: "conflict",
      plan,
      amount: existingAmount,
      currency: existing?.currency ?? "AUD",
      providerOrderId: options.providerOrderId ?? existing?.providerOrderId,
      paymentId: options.paymentId ?? existing?.paymentId,
      email: options.email ?? existing?.email,
      conflictError:
        "Those 4 words already belong to another ProMapper Passport. Contact hello@promapper.app with your checkout receipt so we can settle it right away.",
      createdAt: existing?.createdAt ?? now,
      paidAt: now,
    };
    const kv = await getKv();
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
    email: options.email ?? existing?.email,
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
      email: options.email ?? existing?.email,
      exp: minted.exp,
      tier,
      stamps: mergedStamps,
    });
  }

  const updated: CheckoutRecord = {
    checkoutId: options.checkoutId,
    status: "paid",
    plan,
    amount: existingAmount,
    currency: existing?.currency ?? "AUD",
    providerOrderId: options.providerOrderId ?? existing?.providerOrderId,
    paymentId: options.paymentId ?? existing?.paymentId,
    email: options.email ?? existing?.email,
    licenseToken: minted.token,
    code: minted.code,
    name: minted.name,
    phrase: minted.phrase,
    createdAt: existing?.createdAt ?? now,
    paidAt: now,
  };

  const kv = await getKv();
  if (kv) {
    await kv.set(["promapper_checkouts", options.checkoutId], updated, {
      expireIn: 400 * 24 * 60 * 60 * 1000, // 400 days (1 year pass + grace)
    });
    if (updated.providerOrderId) {
      await kv.set(
        ["promapper_orders", updated.providerOrderId],
        options.checkoutId,
        { expireIn: 400 * 24 * 60 * 60 * 1000 },
      );
    }
  } else {
    memStore.set(options.checkoutId, updated);
  }

  await savePassportRecord({
    code: updated.code!,
    name: updated.name!,
    phrase: updated.phrase!,
    licenseToken: updated.licenseToken!,
    exp: minted.exp,
    checkoutId: updated.checkoutId,
    email: updated.email,
  });

  // Attempt to send magic email if Resend key is configured
  if (updated.email) {
    void sendSupporterReceiptEmail({
      email: updated.email,
      code: updated.code!,
      name: updated.name!,
      phrase: updated.phrase!,
      checkoutId: options.checkoutId,
    });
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
