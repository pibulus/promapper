// Checkout Store KV persistence and payment transition test suite.

import { assertEquals, assertNotEquals } from "./_assert.ts";
import {
  findCheckoutIdByOrderId,
  generateClaimToken,
  getCheckout,
  hashClaimToken,
  markCheckoutPaid,
  savePendingCheckout,
  sendSupporterReceiptEmail,
  verifyClaimToken,
} from "../../services/checkoutStore.ts";
import {
  getPassportRecordByPhrase,
  rekeyPassportRecord,
  verifyActiveSupporterPass,
} from "../../services/passportStore.ts";
import {
  getPassportSecret,
  hashPassportCode,
  verifySupporterPass,
} from "../../services/supporterPass.ts";
import { handler as redeemHandler } from "../../routes/api/supporter/redeem.ts";
import { generatePassphrase } from "../../utils/softstack-passport/index.js";
import { hashCodeAsync } from "../../utils/softstack-passport/server-crypto.js";

Deno.test("savePendingCheckout and getCheckout manage checkout records", async () => {
  const checkoutId = `test-chk-${Date.now()}`;
  const orderId = `order-${Date.now()}`;

  const saved = await savePendingCheckout({
    checkoutId,
    amount: 4900,
    currency: "AUD",
    providerOrderId: orderId,
    email: "pablo@promapper.app",
  });

  assertEquals(saved.status, "pending");
  assertEquals(saved.checkoutId, checkoutId);

  const retrieved = await getCheckout(checkoutId);
  assertNotEquals(retrieved, null);
  assertEquals(retrieved?.status, "pending");
  assertEquals(retrieved?.amount, 4900);

  const foundId = await findCheckoutIdByOrderId(orderId);
  assertEquals(foundId, checkoutId);
});

Deno.test("markCheckoutPaid generates signed license token and transitions status", async () => {
  const checkoutId = `paid-chk-${Date.now()}`;

  await savePendingCheckout({
    checkoutId,
    amount: 4900,
    currency: "AUD",
    email: "crew@promapper.app",
  });

  const paid = await markCheckoutPaid({
    checkoutId,
    paymentId: "sq-pay-999",
  });

  assertNotEquals(paid, null);
  assertEquals(paid?.status, "paid");
  assertNotEquals(paid?.licenseToken, undefined);

  // Verify the attached license token
  const verified = await verifySupporterPass(paid?.licenseToken);
  assertNotEquals(verified, null);
  assertEquals(verified?.tier, "supporter");
  assertEquals(verified?.checkoutId, checkoutId);
});

Deno.test("a repeated COMPLETED webhook keeps the first pass", async () => {
  const checkoutId = `twice-chk-${Date.now()}`;
  await savePendingCheckout({ checkoutId, amount: 4900, currency: "AUD" });
  const first = await markCheckoutPaid({ checkoutId, paymentId: "sq-1" });
  const again = await markCheckoutPaid({ checkoutId, paymentId: "sq-1" });
  assertEquals(again?.licenseToken, first?.licenseToken);
  assertEquals(again?.paidAt, first?.paidAt);
});

Deno.test("sendSupporterReceiptEmail validates email before checking RESEND_API_KEY", async () => {
  const res = await sendSupporterReceiptEmail({
    email: "not-an-email",
    code: "SS-FA39-DE19-4608",
    name: "Quiet Tapir",
    phrase: "umbra-scanner-amplify-cosmos",
  });
  assertEquals(res.sent, false);
  assertEquals(res.error, "That email address looks off.");
});

Deno.test("Bring Your 4 Words seals targetPhrase on checkout and mints on it when paid", async () => {
  const checkoutId = `by4w-chk-${Date.now()}`;
  const targetPhrase = generatePassphrase();

  const saved = await savePendingCheckout({
    checkoutId,
    amount: 4900,
    currency: "AUD",
    targetPhrase,
  });
  assertNotEquals(saved.targetPhraseSealed, undefined);
  assertEquals(saved.phrase, undefined);

  const paid = await markCheckoutPaid({ checkoutId, paymentId: "sq-by4w-1" });
  assertEquals(paid?.status, "paid");
  assertEquals(paid?.phrase, targetPhrase);

  // A second checkout targeting the same 4 words must conflict instead of overwriting.
  const dupId = `by4w-dup-${Date.now()}`;
  await savePendingCheckout({
    checkoutId: dupId,
    amount: 4900,
    currency: "AUD",
    targetPhrase,
  });
  const dupPaid = await markCheckoutPaid({
    checkoutId: dupId,
    paymentId: "sq-by4w-2",
  });
  assertEquals(dupPaid?.status, "conflict");
});

Deno.test("rekeyPassportRecord retires old phrase, blocks hijacking, and allows own unify-back", async () => {
  const checkoutId = `rekey-chk-${Date.now()}`;
  await savePendingCheckout({
    checkoutId,
    amount: 9900,
    currency: "AUD",
    plan: "guild",
  });
  const paid = await markCheckoutPaid({ checkoutId, paymentId: "sq-rekey-1" });
  assertNotEquals(paid?.licenseToken, undefined);

  const payload = await verifySupporterPass(paid!.licenseToken!);
  assertNotEquals(payload, null);
  const oldPhrase = paid!.phrase!;
  const newPhrase = generatePassphrase();

  const moved = await rekeyPassportRecord({
    currentPayload: payload!,
    currentCode: paid!.code!,
    currentPhrase: oldPhrase,
    targetPhrase: newPhrase,
  });
  assertEquals(moved.ok, true);
  if (!moved.ok) return;

  assertEquals(moved.record.phrase, newPhrase);
  assertEquals(moved.record.exp, payload!.exp);
  assertEquals(await getPassportRecordByPhrase(oldPhrase), null);
  assertNotEquals(await getPassportRecordByPhrase(newPhrase), null);

  // Another holder cannot hijack the retired phrase.
  const otherId = `other-chk-${Date.now()}`;
  await savePendingCheckout({
    checkoutId: otherId,
    amount: 4900,
    currency: "AUD",
  });
  const otherPaid = await markCheckoutPaid({
    checkoutId: otherId,
    paymentId: "sq-rekey-2",
  });
  const otherPayload = await verifySupporterPass(otherPaid!.licenseToken!);
  const hijack = await rekeyPassportRecord({
    currentPayload: otherPayload!,
    currentCode: otherPaid!.code!,
    currentPhrase: otherPaid!.phrase!,
    targetPhrase: oldPhrase,
  });
  assertEquals(hijack.ok, false);

  // Original holder CAN unify back to their own retired phrase.
  const movedPayload = await verifySupporterPass(moved.record.licenseToken);
  assertNotEquals(movedPayload, null);
  const back = await rekeyPassportRecord({
    currentPayload: movedPayload!,
    currentCode: moved.record.code,
    currentPhrase: moved.record.phrase,
    targetPhrase: oldPhrase,
  });
  assertEquals(back.ok, true);
});

Deno.test("C1/M5: retired JWT cannot resurrect via /api/supporter/redeem or pass verifyActiveSupporterPass", async () => {
  const checkoutId = `c1-chk-${Date.now()}`;
  await savePendingCheckout({
    checkoutId,
    amount: 4900,
    currency: "AUD",
    plan: "solo",
  });
  const paid = await markCheckoutPaid({ checkoutId, paymentId: "sq-c1-1" });
  const oldToken = paid!.licenseToken!;
  const oldPhrase = paid!.phrase!;
  const oldPayload = await verifySupporterPass(oldToken);
  const newPhrase = generatePassphrase();

  const moved = await rekeyPassportRecord({
    currentPayload: oldPayload!,
    currentCode: paid!.code!,
    currentPhrase: oldPhrase,
    targetPhrase: newPhrase,
  });
  assertEquals(moved.ok, true);

  // Old JWT is rejected by verifyActiveSupporterPass (paid gates + email-pass).
  assertEquals(await verifyActiveSupporterPass(oldToken), null);

  // Old JWT posted to /api/supporter/redeem returns 410 and does NOT resurrect oldPhrase!
  const res = await redeemHandler.POST!(
    new Request("https://promapper.app/api/supporter/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: oldToken }),
    }),
    {} as never,
  );
  assertEquals(res.status, 410);
  assertEquals(await getPassportRecordByPhrase(oldPhrase), null);
});

Deno.test("H1/H2/codeHash: unknown checkouts refuse minting, claim tokens verify, and hashPassportCode matches HMAC-SHA256", async () => {
  // H2: unknown/foreign checkout ID must return null, never mint a pass.
  const foreign = await markCheckoutPaid({
    checkoutId: `unknown-foreign-${Date.now()}`,
    paymentId: "sq-foreign-1",
  });
  assertEquals(foreign, null);

  // H1: claimToken round-trip
  const tok = generateClaimToken();
  const hash = await hashClaimToken(tok);
  assertEquals(await verifyClaimToken(hash, tok), true);
  assertEquals(await verifyClaimToken(hash, `${tok}x`), false);

  // Cross-fleet codeHash parity: must match canonical hashCodeAsync (HMAC-SHA256).
  const canonical = await hashCodeAsync(
    "SS-FA39-DE19-4608",
    getPassportSecret(),
  );
  assertEquals(await hashPassportCode("SS-FA39-DE19-4608"), canonical);
});
