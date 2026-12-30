// Checkout Store KV persistence and payment transition test suite.

import { assertEquals, assertNotEquals } from "./_assert.ts";
import {
  findCheckoutIdByOrderId,
  getCheckout,
  markCheckoutPaid,
  savePendingCheckout,
  sendSupporterReceiptEmail,
} from "../../services/checkoutStore.ts";
import {
  getPassportRecordByPhrase,
  rekeyPassportRecord,
} from "../../services/passportStore.ts";
import { verifySupporterPass } from "../../services/supporterPass.ts";
import { generatePassphrase } from "../../utils/softstack-passport/index.js";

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
