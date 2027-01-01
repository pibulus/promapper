// GET /api/supporter/checkout/[checkoutId]
// Polls checkout status when redirected back from Square.

import { Handlers } from "$fresh/server.ts";
import { getCheckout, verifyClaimToken } from "@services/checkoutStore.ts";

const NO_STORE = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

export const handler: Handlers = {
  async GET(req, ctx) {
    const checkoutId = ctx.params.checkoutId;
    if (!checkoutId) {
      return new Response(
        JSON.stringify({ error: "Missing checkout ID" }),
        { status: 400, headers: NO_STORE },
      );
    }

    const checkout = await getCheckout(checkoutId);
    if (!checkout) {
      return new Response(
        JSON.stringify({ error: "Checkout not found", status: "not_found" }),
        { status: 404, headers: NO_STORE },
      );
    }

    if (checkout.status === "conflict") {
      return new Response(
        JSON.stringify({
          checkoutId: checkout.checkoutId,
          status: "conflict",
          code: "PASSPORT_CONFLICT",
          error: checkout.conflictError ||
            "Those 4 words already belong to another ProMapper Passport.",
        }),
        { status: 409, headers: NO_STORE },
      );
    }

    if (checkout.status === "paid" && checkout.claimTokenHash) {
      const providedClaim =
        req.headers.get("x-promapper-claim-token")?.trim() ||
        "";
      const ok = await verifyClaimToken(checkout.claimTokenHash, providedClaim);
      if (!ok) {
        return new Response(
          JSON.stringify({
            checkoutId: checkout.checkoutId,
            status: "paid",
            license: null,
            claimRequired: true,
            error:
              "Open this link in the same browser that started checkout, or restore using the 4-word passkey from your receipt email.",
          }),
          { status: 403, headers: NO_STORE },
        );
      }
    }

    return new Response(
      JSON.stringify({
        checkoutId: checkout.checkoutId,
        status: checkout.status,
        license: checkout.status === "paid" ? checkout.licenseToken : null,
      }),
      { headers: NO_STORE },
    );
  },
};
