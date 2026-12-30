// POST /api/supporter/checkout
// Creates a new Square Online Checkout payment link and records the pending checkout.

import { Handlers } from "$fresh/server.ts";
import {
  createSquareCheckout,
  getSupporterPrice,
  isSquareConfigured,
} from "@services/square.ts";
import {
  attachOrderToCheckout,
  generateClaimToken,
  hashClaimToken,
  savePendingCheckout,
} from "@services/checkoutStore.ts";
import { isPasskeyTakenByOther } from "@services/passportStore.ts";
import { guardPublicRequest } from "@services/requestGuard.ts";
import { parseFourWordPasskey } from "../../../utils/softstack-passport/index.js";

export const handler: Handlers = {
  async POST(req) {
    // Every call mints a real Square payment link and two KV rows.
    const limited = guardPublicRequest(req);
    if (limited) return limited;
    if (!isSquareConfigured()) {
      return new Response(
        JSON.stringify({
          error:
            "Square checkout is not configured yet. Supporter codes still work.",
        }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }

    try {
      let body: {
        email?: string;
        plan?: "solo" | "guild";
        targetPhrase?: string;
      } = {};
      try {
        body = await req.json();
      } catch {
        // empty body is fine
      }

      let targetPhrase = "";
      if (typeof body.targetPhrase === "string" && body.targetPhrase.trim()) {
        const parsed = parseFourWordPasskey(body.targetPhrase.trim());
        if (!parsed) {
          return new Response(
            JSON.stringify({
              error: "Enter a valid 4-word SoftStack passkey to attach.",
            }),
            {
              status: 400,
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              },
            },
          );
        }
        if (await isPasskeyTakenByOther(parsed.phrase)) {
          return new Response(
            JSON.stringify({
              code: "PASSPORT_CONFLICT",
              error:
                "Those 4 words already have a ProMapper Passport. Redeem them instead of buying a duplicate.",
            }),
            {
              status: 409,
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              },
            },
          );
        }
        targetPhrase = parsed.phrase;
      }

      const plan = body.plan === "guild" ? "guild" : "solo";
      const price = getSupporterPrice(plan);
      const checkoutId = crypto.randomUUID();
      const claimToken = generateClaimToken();
      const claimTokenHash = await hashClaimToken(claimToken);
      const origin = new URL(req.url).origin;
      const redirectUrl = `${origin}/?checkout=${checkoutId}`;

      // Persist pending checkout + sealed targetPhrase BEFORE creating the Square link
      // so fast webhooks or process restarts never orphan a paid order.
      await savePendingCheckout({
        checkoutId,
        plan,
        amount: price.amount,
        currency: price.currency,
        email: body.email,
        claimTokenHash,
        ...(targetPhrase ? { targetPhrase } : {}),
      });

      const checkout = await createSquareCheckout({
        checkoutId,
        redirectUrl,
        userEmail: body.email,
        plan,
      });

      if (checkout.providerOrderId) {
        await attachOrderToCheckout(checkoutId, checkout.providerOrderId);
      }

      return new Response(
        JSON.stringify({
          checkoutId,
          claimToken,
          checkoutUrl: checkout.checkoutUrl,
          amount: checkout.amount,
          currency: checkout.currency,
        }),
        {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        },
      );
    } catch (err) {
      console.error("[SupporterCheckout] Failed to start checkout:", err);
      const msg = err instanceof Error
        ? err.message
        : "Could not start checkout";
      return new Response(
        JSON.stringify({ error: msg }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  },

  GET() {
    const solo = getSupporterPrice("solo");
    const guild = getSupporterPrice("guild");
    return new Response(
      JSON.stringify({
        enabled: isSquareConfigured(),
        price: solo.amount / 100,
        currency: solo.currency,
        displayPrice: solo.displayPrice,
        plans: {
          solo: {
            amount: solo.amount,
            price: solo.amount / 100,
            currency: solo.currency,
            displayPrice: solo.displayPrice,
            label: `${solo.displayPrice} ${solo.currency}`,
          },
          guild: {
            amount: guild.amount,
            price: guild.amount / 100,
            currency: guild.currency,
            displayPrice: guild.displayPrice,
            label: `${guild.displayPrice} ${guild.currency}`,
          },
        },
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  },
};
