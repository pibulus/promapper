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
  checkoutRecoverySignal,
  checkoutRetryingSignal,
  confirmStoredPass,
  isSupporterSignal,
  openSupporterModal,
  recordCheckoutRecovery,
  refreshSupporterState,
  syncRemoteStamps,
} from "@signals/supporterStore.ts";
import {
  clearPendingCheckout,
  getPendingCheckout,
  getPendingCheckoutClaim,
  getSessionSupporterPass,
  getSupporterPass,
  setPendingCheckout,
} from "@utils/supporter-pass.ts";
import { showToast } from "@utils/toast.ts";
import { isSpanish } from "@utils/i18n.ts";

let bootstrapped = false;
let pollInFlight: Promise<boolean> | null = null;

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
        if (activatePass(data.license)) {
          showToast(
            isSpanish()
              ? "Pasaporte ProMapper desbloqueado 💜"
              : "ProMapper Passport unlocked 💜",
            "success",
            5000,
          );
        } else {
          showToast(
            isSpanish()
              ? "Pase listo, pero no se pudo guardar en este navegador — abre Soporte para reintentar o escribe a hello@promapper.app."
              : "Pass ready, but it could not be saved in this browser — open Support to retry or email hello@promapper.app.",
            "warning",
            8000,
          );
          openSupporterModal();
        }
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

async function pollSquareCheckout(
  fromUrl: string | null,
  options: { manual?: boolean } = {},
): Promise<boolean> {
  const manual = options.manual === true;
  let checkoutId = fromUrl || getPendingCheckout();
  if (!checkoutId) {
    const recovery = checkoutRecoverySignal.value;
    if (recovery?.checkoutId) checkoutId = recovery.checkoutId;
  }
  if (!checkoutId) {
    if (fromUrl) stripCheckoutParam();
    return false;
  }

  // Explicit ?checkout= redirects and manual retries try longer. Background
  // retries run independently of isSupporterSignal so delayed Guild upgrades or
  // renewals still collect while an older pass is active.
  const maxAttempts = fromUrl || manual ? 15 : 1;
  const claimToken = getPendingCheckoutClaim(checkoutId);
  const recoveryAtStart = checkoutRecoverySignal.value;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const headers: Record<string, string> = { "Cache-Control": "no-store" };
      if (claimToken) headers["x-promapper-claim-token"] = claimToken;
      const res = await fetch(`/api/supporter/checkout/${checkoutId}`, {
        headers,
      });
      if (res.status === 404) {
        clearPendingCheckout();
        if (recoveryAtStart?.status === "paid_card_pending") {
          // Keep the support reference visible even if the server forgot the
          // checkout; the buyer still needs a human path to their paid order.
          recordCheckoutRecovery(recoveryAtStart);
        } else {
          recordCheckoutRecovery(null);
        }
        if (fromUrl) stripCheckoutParam();
        return false;
      }
      if (res.status === 403) {
        const errData = await res.json().catch(() => ({}));
        // A paid-but-unsaved state keeps its nonsecret reference for support.
        if (recoveryAtStart?.status !== "paid_card_pending") {
          clearPendingCheckout();
          recordCheckoutRecovery(null);
        }
        if (fromUrl) stripCheckoutParam();
        showToast(
          errData?.error ||
            (isSpanish()
              ? "Abre este enlace en el mismo navegador donde empezaste el pago o usa tus 4 palabras del Pasaporte. Si necesitas ayuda, escribe a hello@promapper.app."
              : "Open this link in the same browser that started checkout, or restore with your 4-word Passport passkey. If you need help, email hello@promapper.app."),
          "warning",
          7000,
        );
        return false;
      }
      if (res.status === 409) {
        const errData = await res.json().catch(() => ({}));
        clearPendingCheckout();
        recordCheckoutRecovery(null);
        if (fromUrl) stripCheckoutParam();
        showToast(
          errData?.error ||
            (isSpanish()
              ? "Esas 4 palabras ya pertenecen a otro Pasaporte de ProMapper."
              : "Those 4 words already belong to another ProMapper Passport."),
          "warning",
          7000,
        );
        return false;
      }
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data?.status === "paid" && typeof data?.license === "string") {
          const license = data.license;
          const activated = activatePass(license);

          // Confirm the expected card through the same read path startup uses
          // before clearing any pending state or announcing success.
          const durable = activated && getSupporterPass() === license.trim();
          if (durable) {
            clearPendingCheckout();
            recordCheckoutRecovery(null);
            stripCheckoutParam();
            void syncRemoteStamps();
            showToast(
              isSpanish()
                ? "¡Pase de Soporte activado! Gracias 💜"
                : "Supporter pass activated! Thank you 💜",
              "success",
              6000,
            );
            if (fromUrl || manual) openSupporterModal();
            return true;
          }

          // Paid, but the card could not be stored on this device. The old
          // pass (if any) stays active; keep pending state and offer recovery.
          const sessionApplied = getSessionSupporterPass() === license.trim();
          if (getPendingCheckout() !== checkoutId) {
            setPendingCheckout(checkoutId, claimToken ?? undefined);
          }
          recordCheckoutRecovery({
            checkoutId,
            status: "paid_card_pending",
            ...(sessionApplied ? { sessionApplied: true } : {}),
          });
          stripCheckoutParam();
          showToast(
            isSpanish()
              ? "Pago recibido — la tarjeta aún no se guarda en este dispositivo. Abre Soporte para reintentar o escribe a hello@promapper.app."
              : "Payment received — card pending on this device. Open Support to retry or email hello@promapper.app.",
            "warning",
            8000,
          );
          openSupporterModal();
          return false;
        }
      }
    } catch (err) {
      console.error("Poller error:", err);
    }

    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
  }

  if (fromUrl || manual) {
    setPendingCheckout(checkoutId, claimToken ?? undefined);
    recordCheckoutRecovery({ checkoutId, status: "pending" });
  }
  if (fromUrl) stripCheckoutParam();
  return false;
}

/**
 * Manual retry for the persistent recovery panel. Reuses the same poller so a
 * delayed payment can still land after a reload without a second purchase.
 */
export function retryPendingCheckout(): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (pollInFlight) return pollInFlight;

  const recovery = checkoutRecoverySignal.value;
  const checkoutId = getPendingCheckout() || recovery?.checkoutId || "";
  if (!checkoutId) {
    recordCheckoutRecovery(null);
    return Promise.resolve(false);
  }

  checkoutRetryingSignal.value = true;
  const run = pollSquareCheckout(checkoutId, { manual: true }).finally(() => {
    checkoutRetryingSignal.value = false;
    pollInFlight = null;
  });
  pollInFlight = run;
  return run;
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
    // Always resume unresolved pending purchases, even when an older pass is
    // active — an upgrade/renewal may have been fulfilled after checkout.
    const collected = fromUrl
      ? await pollSquareCheckout(fromUrl)
      : await pollSquareCheckout(null);
    if (collected || isSupporterSignal.value) {
      void syncRemoteStamps();
    }
  })();
}
