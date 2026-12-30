/**
 * Lightweight Supporter & SoftStack Passport boot sequence.
 *
 * Runs on initial page mount (from HomeIsland) WITHOUT pulling in
 * SupporterModal, softstack-passport identity/avatar bundles, or QR libraries.
 * Handles:
 * - Immediate localStorage/cookie signal sync (`refreshSupporterState`)
 * - URL `#phrase=` / `#unlock=` / `#pass=` / `?pass=` / `?passport=` bootstrap
 * - Server confirmation (`confirmStoredPass`) & remote cross-app Visa Stamps
 * - Square `?checkout=` return polling & pending checkout recovery
 */

import {
  activatePass,
  confirmStoredPass,
  isSupporterSignal,
  openSupporterModal,
  refreshSupporterState,
  syncRemoteStamps,
} from "@signals/supporterStore.ts";
import {
  clearPendingCheckout,
  getPendingCheckout,
  getPendingCheckoutClaim,
  setPendingCheckout,
} from "@utils/supporter-pass.ts";
import { showToast } from "@utils/toast.ts";
import { isSpanish } from "@utils/i18n.ts";

let bootstrapped = false;

export function stripCheckoutParam(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("checkout")) return;
  url.searchParams.delete("checkout");
  history.replaceState(null, "", url.toString());
}

export function stripPassportParams(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
  let changed = false;
  if (url.searchParams.has("passport") || url.searchParams.has("pass")) {
    url.searchParams.delete("passport");
    url.searchParams.delete("pass");
    changed = true;
  }
  if (
    hashParams.has("phrase") ||
    hashParams.has("unlock") ||
    hashParams.has("passport") ||
    hashParams.has("pass")
  ) {
    hashParams.delete("phrase");
    hashParams.delete("unlock");
    hashParams.delete("passport");
    hashParams.delete("pass");
    const nextHash = hashParams.toString();
    url.hash = nextHash ? `#${nextHash}` : "";
    changed = true;
  }
  if (changed) {
    history.replaceState(
      null,
      "",
      url.pathname + (url.search || "") + (url.hash || ""),
    );
  }
}

async function redeemFromUrlAndConfirm(): Promise<void> {
  const url = new URL(window.location.href);
  const params = url.searchParams;
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
  const phrase = (
    hashParams.get("phrase") ||
    hashParams.get("unlock") ||
    ""
  ).trim();
  const hashPass = (hashParams.get("pass") || "").trim();
  const legacyCode = params.get("passport");
  const legacyQueryPass = params.get("pass");

  try {
    // Never accept bearer tokens or codes from the URL query string; scrub immediately.
    if (legacyQueryPass) {
      stripPassportParams();
    }
    if (phrase) {
      stripPassportParams();
      const res = await fetch("/api/supporter/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
        body: JSON.stringify({ phrase }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.license === "string") {
        activatePass(data.license);
        showToast(
          isSpanish()
            ? "Pasaporte ProMapper desbloqueado 💜"
            : "ProMapper Passport unlocked 💜",
          "success",
          5000,
        );
      }
    } else if (hashPass) {
      if (activatePass(hashPass)) {
        stripPassportParams();
        showToast(
          isSpanish()
            ? "Pasaporte ProMapper desbloqueado 💜"
            : "ProMapper Passport unlocked 💜",
          "success",
          5000,
        );
      }
    } else if (legacyCode) {
      stripPassportParams();
      openSupporterModal();
    }
  } catch {
    // A dead link is not an error state; the redeem form still works.
  }

  await confirmStoredPass();
}

async function pollSquareCheckout(fromUrl: string | null): Promise<void> {
  const checkoutId = fromUrl || getPendingCheckout();

  // Explicit ?checkout= redirects from Square MUST still be polled even if
  // the user already holds an older/solo pass (e.g. Guild upgrade or renewal).
  // Only skip background localStorage retries when already unlocked.
  if (!checkoutId || (!fromUrl && isSupporterSignal.value)) {
    if (fromUrl) stripCheckoutParam();
    return;
  }

  // Square only sends people back to ?checkout= after they've paid, so a
  // poll that times out THEN means the webhook is late, not that the money
  // isn't there. Kept and asked about once per later visit until it pays out
  // or the server forgets it (404).
  const maxAttempts = fromUrl ? 15 : 1;
  const claimToken = getPendingCheckoutClaim(checkoutId);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (!fromUrl && isSupporterSignal.value) {
      return;
    }

    try {
      const headers: Record<string, string> = { "Cache-Control": "no-store" };
      if (claimToken) headers["x-promapper-claim-token"] = claimToken;
      const res = await fetch(`/api/supporter/checkout/${checkoutId}`, {
        headers,
      });
      if (res.status === 404) {
        clearPendingCheckout();
        if (fromUrl) stripCheckoutParam();
        return;
      }
      if (res.status === 403) {
        const errData = await res.json().catch(() => ({}));
        clearPendingCheckout();
        if (fromUrl) stripCheckoutParam();
        showToast(
          errData?.error ||
            (isSpanish()
              ? "Abre este enlace en el mismo navegador donde empezaste el pago o usa las 4 palabras del correo."
              : "Open this link in the same browser that started checkout, or restore with the 4 words from your email."),
          "warning",
          7000,
        );
        return;
      }
      if (res.status === 409) {
        const errData = await res.json().catch(() => ({}));
        clearPendingCheckout();
        if (fromUrl) stripCheckoutParam();
        showToast(
          errData?.error ||
            (isSpanish()
              ? "Esas 4 palabras ya pertenecen a otro Pasaporte de ProMapper."
              : "Those 4 words already belong to another ProMapper Passport."),
          "warning",
          7000,
        );
        return;
      }
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data?.status === "paid" && typeof data?.license === "string") {
          activatePass(data.license);
          clearPendingCheckout();
          stripCheckoutParam();
          void syncRemoteStamps();
          showToast(
            isSpanish()
              ? "¡Pase de Soporte activado! Gracias 💜"
              : "Supporter pass activated! Thank you 💜",
            "success",
            6000,
          );
          if (fromUrl) openSupporterModal();
          return;
        }
      }
    } catch (err) {
      console.error("Poller error:", err);
    }

    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    } else if (fromUrl) {
      setPendingCheckout(fromUrl, claimToken ?? undefined);
      stripCheckoutParam();
    }
  }
}

/**
 * Idempotent once-per-page supporter bootstrap. Safe to call from both
 * HomeIsland (on boot) and SupporterModal (as a fallback if mounted solo).
 */
export function bootstrapSupporterOnLoad(): void {
  if (typeof window === "undefined" || bootstrapped) return;
  bootstrapped = true;

  refreshSupporterState();
  const fromUrl = new URL(window.location.href).searchParams.get("checkout");

  void (async () => {
    await redeemFromUrlAndConfirm();
    if (fromUrl) {
      await pollSquareCheckout(fromUrl);
      if (isSupporterSignal.value) {
        void syncRemoteStamps();
      }
      return;
    }
    if (isSupporterSignal.value) {
      void syncRemoteStamps();
      return;
    }
    await pollSquareCheckout(null);
  })();
}
