// GET /api/supporter/stamps
// Reads earned cross-app Visa Stamps from the shared SoftStack Edge Stamp Ledger,
// backfilling "promapper" for pre-ledger holders and refreshing the JWT on stamp drift.

import { Handlers } from "$fresh/server.ts";
import { guardPublicRequest } from "@services/requestGuard.ts";
import {
  hashPassportCode,
  mintSupporterPassport,
  passportFromPayload,
} from "@services/supporterPass.ts";
import {
  getPassportRecord,
  savePassportRecord,
  verifyActiveSupporterPass,
} from "@services/passportStore.ts";
import { readPassportStamps } from "@services/stampLedger.ts";
import { normalizeStamps } from "../../../utils/softstack-passport/index.js";

const NO_STORE = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "CDN-Cache-Control": "no-store",
};

function extractToken(req: Request): string {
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
  return "";
}

export const handler: Handlers = {
  async GET(req) {
    const limited = guardPublicRequest(req);
    if (limited) return limited;

    const token = extractToken(req);
    const verified = await verifyActiveSupporterPass(token);
    if (!verified) {
      return new Response(JSON.stringify({ stamps: [] }), {
        status: 401,
        headers: NO_STORE,
      });
    }

    const details = await passportFromPayload(verified);
    if (!details) {
      return new Response(
        JSON.stringify({
          stamps: normalizeStamps(verified.stamps || ["promapper"]),
        }),
        { status: 200, headers: NO_STORE },
      );
    }

    // Refuse retired passkeys so stale JWTs can't re-backfill an old code on the ledger.
    const stored = await getPassportRecord(details.code);
    if (stored?.retired) {
      return new Response(JSON.stringify({ stamps: [], retired: true }), {
        status: 401,
        headers: NO_STORE,
      });
    }

    const codeHash = await hashPassportCode(details.code);
    const ledgerStamps = await readPassportStamps({ codeHash });

    const tokenStamps = normalizeStamps(verified.stamps || ["promapper"]);
    const merged = normalizeStamps([
      ...tokenStamps,
      ...ledgerStamps,
      "promapper",
    ]);

    let refreshedLicense: string | undefined;
    if (JSON.stringify(merged) !== JSON.stringify(tokenStamps)) {
      const reissued = await mintSupporterPassport({
        phrase: details.phrase,
        tier: verified.tier,
        exp: verified.exp,
        checkoutId: verified.checkoutId ?? stored?.checkoutId,
        email: verified.email ?? stored?.email,
        stamps: merged,
      });
      refreshedLicense = reissued.token;
      if (stored && !stored.retired) {
        await savePassportRecord({
          ...stored,
          licenseToken: refreshedLicense,
        });
      }
    }

    return new Response(
      JSON.stringify({
        stamps: merged,
        ...(refreshedLicense ? { license: refreshedLicense } : {}),
      }),
      { status: 200, headers: NO_STORE },
    );
  },
};
