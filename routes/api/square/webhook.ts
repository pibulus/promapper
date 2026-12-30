// POST /api/square/webhook
// Square webhook handler for payment updates.
// Verifies HMAC signature, marks checkout paid, and generates signed supporter pass.

import { Handlers } from "$fresh/server.ts";
import {
  extractSquarePayment,
  getSquareConfig,
  verifySquareWebhookSignature,
} from "@services/square.ts";
import {
  findCheckoutIdByOrderId,
  getCheckout,
  markCheckoutPaid,
} from "@services/checkoutStore.ts";

export const handler: Handlers = {
  async POST(req) {
    const signature = req.headers.get("x-square-hmacsha256-signature") || "";
    const rawBody = await req.text();

    const config = getSquareConfig();
    const notificationUrl = Deno.env.get("SQUARE_WEBHOOK_NOTIFICATION_URL") ||
      `${new URL(req.url).origin}/api/square/webhook`;

    // FAIL CLOSED. This used to read "only verify signature if webhook key is
    // configured", which meant an UNSET key skipped verification entirely —
    // so any anonymous POST of a forged `payment.created` with
    // status:"COMPLETED" would mint a supporter pass. An unconfigured
    // verifier must refuse to verify, never wave traffic through.
    if (!config.webhookSignatureKey) {
      console.error(
        "[SquareWebhook] SQUARE_WEBHOOK_SIGNATURE_KEY is not set — refusing " +
          "the webhook rather than trusting an unsigned payload.",
      );
      return new Response(
        JSON.stringify({ error: "Webhook verification is not configured" }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }

    const isValid = await verifySquareWebhookSignature({
      rawBody,
      signature,
      notificationUrl,
    });

    if (!isValid) {
      console.warn("[SquareWebhook] Invalid signature received");
      return new Response(JSON.stringify({ error: "Invalid signature" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    try {
      const event = JSON.parse(rawBody);
      const eventType = event?.type;

      if (eventType === "payment.updated" || eventType === "payment.created") {
        const payment = extractSquarePayment(event);
        if (payment && payment.status === "COMPLETED") {
          let checkoutId = "";
          let existing = null;

          // 1. Primary lookup: ProMapper's own order index
          if (payment.orderId) {
            const foundId = await findCheckoutIdByOrderId(payment.orderId);
            if (foundId) {
              checkoutId = foundId;
              existing = await getCheckout(foundId);
            }
          }

          // 2. Fallback: UUID in note ONLY if an existing ProMapper pending/paid
          // checkout record already exists AND belongs to this order (never mint
          // a pass from another SoftStack app's Square payment!).
          if (!existing) {
            const note = (event?.data?.object?.payment?.note as string) ||
              (event?.data?.object?.payment?.reference_id as string) ||
              "";
            const match = note.match(
              /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/,
            );
            if (match) {
              const candidate = await getCheckout(match[0]);
              if (
                candidate &&
                (!candidate.providerOrderId ||
                  !payment.orderId ||
                  candidate.providerOrderId === payment.orderId)
              ) {
                checkoutId = candidate.checkoutId;
                existing = candidate;
              }
            }
          }

          if (!existing || !checkoutId) {
            console.warn(
              "[SquareWebhook] Ignored completed payment not belonging to a ProMapper checkout:",
              payment.id,
            );
            return new Response(
              JSON.stringify({ received: true, ignored: true }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            );
          }

          // Verify amount, currency, and location match the pending ProMapper checkout.
          const amountOk = payment.amountMoney?.amount === existing.amount;
          const currencyOk =
            (payment.amountMoney?.currency || "").toUpperCase() ===
              existing.currency.toUpperCase();
          const locationOk = !config.locationId ||
            !payment.locationId ||
            payment.locationId === config.locationId;
          if (!amountOk || !currencyOk || !locationOk) {
            console.warn(
              "[SquareWebhook] Payment amount/currency/location mismatch — refusing to mint:",
              {
                checkoutId,
                expectedAmount: existing.amount,
                actualAmount: payment.amountMoney?.amount,
                expectedCurrency: existing.currency,
                actualCurrency: payment.amountMoney?.currency,
              },
            );
            return new Response(
              JSON.stringify({ received: true, ignored: true }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            );
          }

          console.log(
            `[SquareWebhook] Payment COMPLETED for checkout: ${checkoutId}`,
          );
          await markCheckoutPaid({
            checkoutId,
            providerOrderId: payment.orderId,
            paymentId: payment.id,
            email: payment.buyerEmail,
          });
        }
      }

      return new Response(JSON.stringify({ received: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    } catch (err) {
      console.error("[SquareWebhook] Processing error:", err);
      return new Response(JSON.stringify({ error: "Processing error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
  },
};
