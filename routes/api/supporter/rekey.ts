// POST /api/supporter/rekey
// Atomically unifies an active ProMapper Passport onto another 4-word SoftStack passkey
// and moves its Visa Stamp on the shared Edge Stamp Ledger.

import { Handlers } from "$fresh/server.ts";
import { guardPublicRequest } from "@services/requestGuard.ts";
import {
  hashPassportCode,
  mintSupporterPassport,
  passportFromPayload,
} from "@services/supporterPass.ts";
import {
  rekeyPassportRecord,
  savePassportRecord,
  verifyActiveSupporterPass,
} from "@services/passportStore.ts";
import { movePassportStampDetailed } from "@services/stampLedger.ts";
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

function extractToken(req: Request, body: Record<string, unknown>): string {
  const fromHeader = req.headers.get("x-promapper-supporter-token")?.trim();
  if (fromHeader) return fromHeader;
  const auth = req.headers.get("authorization")?.trim() || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const cookie = req.headers.get("cookie") || "";
  const match = cookie.match(/(?:^|;\s*)pm_supporter_pass=([^;]+)/);
  if (match) {
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }
  if (typeof body.token === "string") return body.token.trim();
  return "";
}

export const handler: Handlers = {
  async POST(req) {
    const limited = guardPublicRequest(req);
    if (limited) return limited;

    let body: Record<string, unknown> = {};
    try {
      body = await req.json();
    } catch {
      return new Response(
        JSON.stringify({ valid: false, error: "Invalid JSON body." }),
        { status: 400, headers: NO_STORE },
      );
    }

    const token = extractToken(req, body);
    const verified = await verifyActiveSupporterPass(token);
    if (!verified) {
      return new Response(
        JSON.stringify({
          valid: false,
          error: "Passport session could not be verified. Unlock again first.",
        }),
        { status: 401, headers: NO_STORE },
      );
    }

    const current = await passportFromPayload(verified);
    if (!current) {
      return new Response(
        JSON.stringify({
          valid: false,
          error: "Current Passport identity unavailable. Re-redeem first.",
        }),
        { status: 400, headers: NO_STORE },
      );
    }

    const rawTarget = typeof body.targetPhrase === "string"
      ? body.targetPhrase.trim()
      : typeof body.phrase === "string"
      ? body.phrase.trim()
      : "";

    if (!rawTarget || isCode(rawTarget)) {
      return new Response(
        JSON.stringify({
          valid: false,
          error:
            "Enter the 4-word passkey from your other SoftStack app, not the SS- number.",
        }),
        { status: 400, headers: NO_STORE },
      );
    }

    const parsedTarget = parseFourWordPasskey(rawTarget);
    if (!parsedTarget) {
      return new Response(
        JSON.stringify({
          valid: false,
          error: "Enter a valid 4-word SoftStack passkey.",
        }),
        { status: 400, headers: NO_STORE },
      );
    }

    const res = await rekeyPassportRecord({
      currentPayload: verified,
      currentCode: current.code,
      currentPhrase: current.phrase,
      targetPhrase: parsedTarget.phrase,
    });

    if (!res.ok) {
      const fail = res as { ok: false; code: string; error: string };
      const status = fail.code === "PASSPORT_CONFLICT" ? 409 : 400;
      return new Response(
        JSON.stringify({ valid: false, code: fail.code, error: fail.error }),
        { status, headers: NO_STORE },
      );
    }

    // Move ProMapper stamp on the shared Edge Stamp Ledger and embed all merged cross-app stamps.
    const oldCodeHash = await hashPassportCode(res.oldCode);
    const newCodeHash = await hashPassportCode(res.newCode);
    const existingStamps = normalizeStamps(verified.stamps || ["promapper"]);
    const moveResult = await movePassportStampDetailed({
      fromCodeHash: oldCodeHash,
      toCodeHash: newCodeHash,
      fallbackStamps: existingStamps,
    });
    const movedStamps = moveResult.stamps;
    const mergedStamps = normalizeStamps([
      ...existingStamps,
      ...movedStamps,
      "promapper",
    ]);

    let finalToken = res.record.licenseToken;
    if (
      JSON.stringify(mergedStamps) !==
        JSON.stringify(normalizeStamps(verified.stamps || ["promapper"]))
    ) {
      const reissued = await mintSupporterPassport({
        phrase: res.record.phrase,
        tier: verified.tier,
        exp: res.record.exp,
        checkoutId: res.record.checkoutId,
        email: res.record.email,
        stamps: mergedStamps,
      });
      finalToken = reissued.token;
      await savePassportRecord({
        ...res.record,
        licenseToken: finalToken,
      });
    }

    return new Response(
      JSON.stringify({
        valid: true,
        ok: true,
        license: finalToken,
        expires: new Date(res.record.exp * 1000).toISOString(),
        stamps: mergedStamps,
        stampMovePending: moveResult.pending,
        stampMoveCompleted: moveResult.completed,
        passport: {
          code: res.record.code,
          name: res.record.name,
          phrase: res.record.phrase,
        },
      }),
      { status: 200, headers: NO_STORE },
    );
  },
};
