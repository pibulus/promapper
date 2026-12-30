// POST /api/supporter/redeem
// Validates and redeems a 4-word passkey, master code, or restores an existing pass token.

import { Handlers } from "$fresh/server.ts";
import {
  hashPassportCode,
  mintSupporterPassport,
  redeemSupporterCode,
  verifySupporterPass,
} from "@services/supporterPass.ts";
import {
  clearPhraseFailures,
  getPassportRecord,
  getPassportRecordByPhrase,
  isPasskeyTakenByOther,
  isPhraseLockedOut,
  isRetiredPasskey,
  recordPhraseFailure,
  savePassportRecord,
} from "@services/passportStore.ts";
import { grantPassportStamp } from "@services/stampLedger.ts";
import { guardPublicRequest } from "@services/requestGuard.ts";
import {
  isCode,
  normalizeStamps,
  parseFourWordPasskey,
} from "../../../utils/softstack-passport/index.js";

const NO_STORE = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "CDN-Cache-Control": "no-store",
};

export const handler: Handlers = {
  async POST(req) {
    // Master codes and passkeys must cost something to guess.
    const limited = guardPublicRequest(req);
    if (limited) return limited;
    try {
      const body = await req.json().catch(() => ({}));
      const code = typeof body.code === "string"
        ? body.code.trim()
        : typeof body.phrase === "string"
        ? body.phrase.trim()
        : "";

      if (!code) {
        return new Response(
          JSON.stringify({ error: "Enter a 4-word passkey or token." }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      if (isCode(code)) {
        return new Response(
          JSON.stringify({
            valid: false,
            error:
              "4-word passkey required to restore this Passport. The SS- code is a public handle.",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      const parsedPhrase = parseFourWordPasskey(code);
      if (parsedPhrase) {
        if (await isPhraseLockedOut(parsedPhrase.phrase)) {
          return new Response(
            JSON.stringify({
              error:
                "Too many attempts for this passkey. Wait 15 minutes and try again.",
            }),
            { status: 429, headers: { "Content-Type": "application/json" } },
          );
        }

        const record = await getPassportRecordByPhrase(parsedPhrase.phrase);
        const verified = record
          ? await verifySupporterPass(record.licenseToken)
          : null;
        if (!record || !verified) {
          await recordPhraseFailure(parsedPhrase.phrase);
          return new Response(
            JSON.stringify({
              error: "Invalid or expired supporter passkey. Check for typos.",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }

        await clearPhraseFailures(parsedPhrase.phrase);
        const codeHash = await hashPassportCode(record.code);
        const ledgerStamps = await grantPassportStamp({ codeHash });
        const mergedStamps = normalizeStamps([
          ...(verified.stamps || []),
          ...ledgerStamps,
          "promapper",
        ]);
        let finalLicense = record.licenseToken;
        if (
          JSON.stringify(mergedStamps) !==
            JSON.stringify(normalizeStamps(verified.stamps || ["promapper"]))
        ) {
          const reissued = await mintSupporterPassport({
            phrase: record.phrase,
            tier: verified.tier,
            exp: verified.exp,
            checkoutId: record.checkoutId,
            email: record.email,
            stamps: mergedStamps,
          });
          finalLicense = reissued.token;
          await savePassportRecord({ ...record, licenseToken: finalLicense });
        }
        return new Response(
          JSON.stringify({
            valid: true,
            license: finalLicense,
            expires: new Date(verified.exp * 1000).toISOString(),
            stamps: mergedStamps,
            passport: {
              code: record.code,
              name: record.name,
              phrase: record.phrase,
            },
          }),
          { headers: NO_STORE },
        );
      }

      const rawTarget = typeof body.targetPhrase === "string"
        ? body.targetPhrase.trim()
        : "";
      let targetPhrase = "";
      if (rawTarget) {
        const parsedTarget = parseFourWordPasskey(rawTarget);
        if (!parsedTarget) {
          return new Response(
            JSON.stringify({
              error: "Enter a valid 4-word SoftStack passkey.",
            }),
            { status: 400, headers: NO_STORE },
          );
        }
        if (await isPasskeyTakenByOther(parsedTarget.phrase)) {
          return new Response(
            JSON.stringify({
              code: "PASSPORT_CONFLICT",
              error:
                "Those 4 words already belong to another ProMapper Passport.",
            }),
            { status: 409, headers: NO_STORE },
          );
        }
        targetPhrase = parsedTarget.phrase;
      }

      const result = await redeemSupporterCode(code, {
        ...(targetPhrase ? { targetPhrase } : {}),
      });
      if (!result.valid || !result.license) {
        return new Response(
          JSON.stringify({
            error: "Invalid or expired supporter code. Check for typos.",
          }),
          { status: 400, headers: NO_STORE },
        );
      }

      let finalLicense = result.license;
      let mergedStamps = ["promapper"];
      if (result.passport) {
        const existingRecord = await getPassportRecord(result.passport.code);
        const phraseRetired = result.passport.phrase
          ? await isRetiredPasskey(result.passport.phrase)
          : false;
        if (existingRecord?.retired || phraseRetired) {
          return new Response(
            JSON.stringify({
              valid: false,
              retired: true,
              error:
                "This passkey was already replaced. Unlock with your newer 4 words.",
            }),
            { status: 410, headers: NO_STORE },
          );
        }

        const codeHash = await hashPassportCode(result.passport.code);
        const ledgerStamps = await grantPassportStamp({ codeHash });
        const verifiedFinal = await verifySupporterPass(finalLicense);
        mergedStamps = normalizeStamps([
          ...(verifiedFinal?.stamps || []),
          ...ledgerStamps,
          "promapper",
        ]);
        if (
          verifiedFinal &&
          JSON.stringify(mergedStamps) !==
            JSON.stringify(
              normalizeStamps(verifiedFinal.stamps || ["promapper"]),
            )
        ) {
          const reissued = await mintSupporterPassport({
            phrase: result.passport.phrase,
            tier: verifiedFinal.tier,
            exp: verifiedFinal.exp,
            checkoutId: verifiedFinal.checkoutId ?? existingRecord?.checkoutId,
            email: verifiedFinal.email ?? existingRecord?.email,
            stamps: mergedStamps,
          });
          finalLicense = reissued.token;
        }
        await savePassportRecord({
          ...(existingRecord ?? {}),
          ...result.passport,
          licenseToken: finalLicense,
          exp: existingRecord?.exp ??
            result.exp ??
            Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60,
          passportId: existingRecord?.passportId ??
            verifiedFinal?.checkoutId ??
            result.passport.code,
          checkoutId: existingRecord?.checkoutId ?? verifiedFinal?.checkoutId,
          email: existingRecord?.email ?? verifiedFinal?.email,
          aliases: existingRecord?.aliases,
        });
      }

      return new Response(
        JSON.stringify({
          valid: true,
          license: finalLicense,
          expires: result.exp
            ? new Date(result.exp * 1000).toISOString()
            : null,
          stamps: mergedStamps,
          passport: result.passport ?? null,
        }),
        { headers: NO_STORE },
      );
    } catch (err) {
      console.error("[SupporterRedeem] Error:", err);
      return new Response(
        JSON.stringify({ error: "Redeem failed. Please try again." }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  },
};
