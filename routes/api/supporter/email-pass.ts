// POST /api/supporter/email-pass
// Emails a verified Passport holder their code, 4-word passkey, and restore link.
// Never logs or stores the email address.

import { Handlers } from "$fresh/server.ts";
import {
  getClientToken,
  guardPublicRequest,
  rejectOversizedBody,
} from "@services/requestGuard.ts";
import { consumeCallBudgets } from "@services/durableBudget.ts";
import {
  isSupporterEmailConfigured,
  sendSupporterReceiptEmail,
} from "@services/checkoutStore.ts";
import {
  passportFromPayload,
  verifySupporterPass,
} from "@services/supporterPass.ts";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_EMAIL_LEN = 254;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_TOKEN_LEN = 4096;
const CANONICAL_APP_ORIGIN = "https://promapper.app";

function resolveAppOrigin(): string {
  const configured = Deno.env.get("APP_URL")?.trim() || "";
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (
        parsed.protocol === "https:" &&
        (parsed.hostname === "promapper.app" ||
          parsed.hostname.endsWith(".promapper.app"))
      ) {
        return parsed.origin;
      }
    } catch {
      // Fall back to canonical origin
    }
  }
  return CANONICAL_APP_ORIGIN;
}

interface BoundedBody {
  ok: boolean;
  text?: string;
  status?: number;
}

async function readBoundedText(
  req: Request,
  maxBytes: number,
): Promise<BoundedBody> {
  const reader = req.body?.getReader();
  if (!reader) return { ok: false, status: 400 };
  let total = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false, status: 413 };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

async function tokenBudgetKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`email-pass:${token}`),
  );
  return Array.from(
    new Uint8Array(digest).slice(0, 12),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export const handler: Handlers = {
  async POST(req) {
    const limited = guardPublicRequest(req);
    if (limited) return limited;

    const oversized = rejectOversizedBody(req, MAX_BODY_BYTES);
    if (oversized) return oversized;

    const rawBody = await readBoundedText(req, MAX_BODY_BYTES);
    if (!rawBody.ok) {
      return json(
        {
          sent: false,
          error: rawBody.status === 413
            ? "Request payload too large."
            : "Invalid JSON body",
        },
        rawBody.status,
      );
    }

    let body: { email?: unknown; token?: unknown; pass?: unknown } = {};
    try {
      body = JSON.parse(rawBody.text);
    } catch {
      return json({ sent: false, error: "Invalid JSON body" }, 400);
    }

    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (
      !email ||
      email.length > MAX_EMAIL_LEN ||
      /[\r\n]/.test(email) ||
      !EMAIL_RE.test(email)
    ) {
      return json(
        { sent: false, error: "That email address looks off." },
        400,
      );
    }

    const rawToken = req.headers.get("x-promapper-supporter-token")?.trim() ||
      (typeof body.token === "string" ? body.token.trim() : "") ||
      (typeof body.pass === "string" ? body.pass.trim() : "");

    if (!rawToken || rawToken.length > MAX_TOKEN_LEN) {
      return json(
        { sent: false, error: "Active Passport required." },
        401,
      );
    }

    const verified = await verifySupporterPass(rawToken);
    if (!verified) {
      return json(
        { sent: false, error: "That Passport could not be verified." },
        401,
      );
    }

    if (!isSupporterEmailConfigured()) {
      return json(
        {
          sent: false,
          error: "Passport email needs server setup first.",
        },
        503,
      );
    }

    const details = await passportFromPayload(verified);
    if (!details) {
      return json(
        { sent: false, error: "Passport details unavailable." },
        400,
      );
    }

    // Durable daily email budgets (per-IP + per-token + global ceiling) to protect Resend quota.
    const now = Date.now();
    const ipVerdict = await consumeCallBudgets(
      `email-pass:ip:${getClientToken(req)}`,
      5,
      100,
      now,
    );
    if (!ipVerdict.ok) {
      return json(
        {
          sent: false,
          error: "Too many Passport emails today — try again tomorrow.",
        },
        429,
      );
    }
    const tokVerdict = await consumeCallBudgets(
      `email-pass:tok:${await tokenBudgetKey(rawToken)}`,
      5,
      100,
      now,
    );
    if (!tokVerdict.ok) {
      return json(
        { sent: false, error: "Too many Passport emails for this pass today." },
        429,
      );
    }

    const result = await sendSupporterReceiptEmail({
      email,
      code: details.code,
      name: details.name,
      phrase: details.phrase,
      checkoutId: verified.checkoutId,
      appOrigin: resolveAppOrigin(),
    });

    if (!result.sent) {
      return json(
        {
          sent: false,
          error: result.error || "The email did not send. Try again.",
        },
        502,
      );
    }

    return json({ ok: true, sent: true });
  },
};
