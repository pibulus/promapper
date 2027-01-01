// Supporter & Pricing Modal Island for ProMapper.
// Handles Square checkout redirect, return poller, code redemption, and BYO API Key setup.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  activatePass,
  byokKeySignal,
  checkoutRecoverySignal,
  checkoutRetryingSignal,
  closeSupporterModal,
  isSupporterSignal,
  localWhisperSignal,
  passportDetailsSignal,
  passportStampsSignal,
  rekeyPassport,
  removeByoKey,
  saveByoKey,
  supporterExpirySignal,
  supporterModalOpen,
  supporterTierSignal,
  syncRemoteStamps,
  toggleLocalWhisper,
} from "@signals/supporterStore.ts";
import {
  applyPasskeyInputEvent,
  cardSeedFor,
  generateMemberIdentity,
  normalizePasskeySubmit,
  parseFourWordPasskey,
  renderPassportChip,
  selectSkin,
} from "../utils/softstack-passport/index.js";
import {
  getLocalWhisperModel,
  hasCachedOfflineWhisper,
  preloadOfflineWhisper,
} from "../utils/offlineWhisper.ts";
import {
  checkoutSupportReference,
  getSupporterPass,
  setPendingCheckout,
  supporterPassStamps,
  supporterPassTermLabel,
} from "../utils/supporter-pass.ts";
import {
  bootstrapSupporterOnLoad,
  retryPendingCheckout,
} from "../utils/supporterBootstrap.ts";
import BodyPortal from "../components/BodyPortal.tsx";
import { PassportMembershipCard } from "../components/MembershipCard.tsx";
import ByokTab from "../components/supporter/ByokTab.tsx";
import SupporterFaqTab from "../components/supporter/SupporterFaqTab.tsx";
import { isSpanish, t } from "../utils/i18n.ts";
import { useBodyScrollLock } from "../utils/useOverlay.ts";

export default function SupporterModal() {
  const i18n = t();
  const isOpen = supporterModalOpen.value;
  const isSupporter = isSupporterSignal.value;
  const activeTier = supporterTierSignal.value;
  const expiry = supporterExpirySignal.value;
  const storedPassport = passportDetailsSignal.value;
  const passportRestoreUrl = storedPassport?.phrase
    ? `${globalThis.location?.origin ?? ""}/#phrase=${
      encodeURIComponent(storedPassport.phrase)
    }`
    : "";
  const activeByoKey = byokKeySignal.value;
  const localWhisperEnabled = localWhisperSignal.value;
  const checkoutRecovery = checkoutRecoverySignal.value;
  const checkoutRetrying = checkoutRetryingSignal.value;
  const spanish = isSpanish();

  const [tab, setTab] = useState<"pass" | "byok" | "faq">("pass");
  const [selectedPlan, setSelectedPlan] = useState<"solo" | "guild">("solo");
  const [soloPriceLabel, setSoloPriceLabel] = useState("$49 AUD");
  const [guildPriceLabel, setGuildPriceLabel] = useState("$99 AUD");
  const [isStartingCheckout, setIsStartingCheckout] = useState(false);
  const [checkoutStorageRef, setCheckoutStorageRef] = useState<string | null>(
    null,
  );
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [pastedCode, setPastedCode] = useState("");
  const [redeemStatus, setRedeemStatus] = useState<string | null>(null);
  const [isRedeeming, setIsRedeeming] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailValue, setEmailValue] = useState("");
  const [emailStatus, setEmailStatus] = useState<
    "idle" | "sending" | "sent" | "error"
  >("idle");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [unifyOpen, setUnifyOpen] = useState(false);
  const [unifyInput, setUnifyInput] = useState("");
  const [unifyBusy, setUnifyBusy] = useState(false);
  const [unifyError, setUnifyError] = useState<string | null>(null);
  const [unifySuccess, setUnifySuccess] = useState<string | null>(null);
  const [bringOpen, setBringOpen] = useState(false);
  const [bringInput, setBringInput] = useState("");
  const avatarModRef = useRef<
    typeof import("../utils/softstack-passport/avatar.js") | null
  >(null);
  const [avatarModReady, setAvatarModReady] = useState(false);
  const [whisperPreloading, setWhisperPreloading] = useState(false);
  const [whisperProgress, setWhisperProgress] = useState<number | null>(null);
  const [whisperCached, setWhisperCached] = useState(false);

  const ensureAvatarMod = () => {
    if (avatarModRef.current) return;
    import("../utils/softstack-passport/avatar.js")
      .then((mod) => {
        avatarModRef.current = mod;
        setAvatarModReady(true);
      })
      .catch(() => {});
  };

  const buildChipPreview = (
    rawValue: string,
    { currentPhrase = "", caption = "Matching Passport" } = {},
  ) => {
    const parsed = parseFourWordPasskey(rawValue);
    if (!parsed) return { html: "", sameAsCurrent: false, valid: false };
    if (currentPhrase && parsed.phrase === currentPhrase) {
      return { html: "", sameAsCurrent: true, valid: true };
    }
    ensureAvatarMod();
    const seed = cardSeedFor(parsed.phrase);
    const identity = generateMemberIdentity(seed, "", {
      phrase: parsed.phrase,
    });
    const skin = selectSkin(seed);
    const avatarUri = avatarModRef.current
      ? avatarModRef.current.buildPassportAvatar(seed, skin.avatarStyle)
      : "";
    return {
      html: (renderPassportChip as (opts: Record<string, unknown>) => string)({
        identity,
        skin,
        avatarUri,
        caption,
      }),
      sameAsCurrent: false,
      valid: true,
    };
  };

  const unifyPreview = useMemo(
    () =>
      buildChipPreview(unifyInput, {
        currentPhrase: storedPassport?.phrase || "",
        caption: spanish
          ? "Se unifica con este Pasaporte"
          : "Unifies onto this Passport",
      }),
    [unifyInput, storedPassport?.phrase, avatarModReady, spanish],
  );

  const bringPreview = useMemo(
    () =>
      buildChipPreview(bringInput, {
        caption: spanish
          ? "Se añadirá el sello de ProMapper"
          : "Adds ProMapper stamp to this Passport",
      }),
    [bringInput, avatarModReady, spanish],
  );

  const redeemPreview = useMemo(
    () =>
      buildChipPreview(pastedCode, {
        caption: spanish ? "Pasaporte reconocido" : "Matching Passport",
      }),
    [pastedCode, avatarModReady, spanish],
  );

  // BYOK state
  const [byoInput, setByoInput] = useState(activeByoKey || "");
  const [byoTestStatus, setByoTestStatus] = useState<string | null>(null);
  const [isTestingByo, setIsTestingByo] = useState(false);

  // Idempotent boot fallback if SupporterModal is mounted outside HomeIsland.
  useEffect(() => {
    bootstrapSupporterOnLoad();
  }, []);

  // Fetch server prices + remote cross-app stamps when the modal opens.
  useEffect(() => {
    if (!isOpen || typeof window === "undefined") return;
    let cancelled = false;
    if (isSupporter) {
      void syncRemoteStamps();
    }
    void hasCachedOfflineWhisper().then((ok) => {
      if (!cancelled && ok) setWhisperCached(true);
    });
    (async () => {
      try {
        const res = await fetch("/api/supporter/checkout", {
          headers: { "Cache-Control": "no-store" },
        });
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        const solo = data?.plans?.solo?.label;
        const guild = data?.plans?.guild?.label;
        if (typeof solo === "string" && solo) setSoloPriceLabel(solo);
        if (typeof guild === "string" && guild) setGuildPriceLabel(guild);
      } catch {
        // Fallback labels remain in place.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useBodyScrollLock(isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeSupporterModal();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen]);

  if (!isOpen) return null;

  async function handleStartCheckout(plan: "solo" | "guild" = selectedPlan) {
    const cleanedBring = bringOpen ? normalizePasskeySubmit(bringInput) : "";
    if (cleanedBring && !parseFourWordPasskey(cleanedBring)) {
      setRedeemStatus(
        spanish
          ? "Escribe las 4 palabras válidas de tu Pasaporte o deja el campo vacío."
          : "Enter 4 valid SoftStack Passport words, or clear the box to mint a new one.",
      );
      return;
    }
    setIsStartingCheckout(true);
    setRedeemStatus(null);
    try {
      const res = await fetch("/api/supporter/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan,
          ...(cleanedBring ? { targetPhrase: cleanedBring } : {}),
        }),
      });
      const data = await res.json();
      if (res.ok && data.checkoutUrl) {
        const stored = setPendingCheckout(data.checkoutId, data.claimToken);
        if (!stored) {
          // Do not leave for Square without a durable return path. Keep a
          // nonsecret reference so support can find the unpaid checkout.
          setCheckoutStorageRef(
            checkoutSupportReference(String(data.checkoutId || "")),
          );
          setIsStartingCheckout(false);
          return;
        }
        setCheckoutStorageRef(null);
        window.location.href = data.checkoutUrl;
      } else {
        setRedeemStatus(data.error || "Could not start Square checkout");
        setIsStartingCheckout(false);
      }
    } catch {
      setRedeemStatus("Network error starting checkout. Please try again.");
      setIsStartingCheckout(false);
    }
  }

  async function handleRetryPendingCheckout() {
    setRecoveryMessage(null);
    const collected = await retryPendingCheckout();
    if (!collected) {
      const stillPaid = checkoutRecoverySignal.value?.status ===
        "paid_card_pending";
      setRecoveryMessage(
        stillPaid
          ? (spanish
            ? "La tarjeta aún no se guarda en este dispositivo. Libera espacio del navegador e inténtalo de nuevo, o escribe a hello@promapper.app."
            : "The card still is not saved on this device. Free up browser storage and try again, or email hello@promapper.app.")
          : (spanish
            ? "Todavía no aparece el pago. Inténtalo de nuevo en un momento o escribe a hello@promapper.app."
            : "The payment has not appeared yet. Try again in a moment or email hello@promapper.app."),
      );
    }
  }

  async function handleUnifySubmit() {
    if (unifyBusy) return;
    const cleaned = normalizePasskeySubmit(unifyInput);
    if (!parseFourWordPasskey(cleaned)) {
      setUnifyError(
        spanish
          ? "Escribe las 4 palabras de tu otro Pasaporte SoftStack."
          : "Enter the 4-word passkey from your other SoftStack app.",
      );
      return;
    }
    setUnifyBusy(true);
    setUnifyError(null);
    setUnifySuccess(null);
    try {
      const res = await rekeyPassport(cleaned);
      if (res.ok) {
        setUnifyInput("");
        setUnifyOpen(false);
        setUnifySuccess(
          spanish
            ? "Pasaporte unificado. Tus apps ahora comparten estas 4 palabras."
            : "Passport unified. Your apps now share these 4 words.",
        );
      } else {
        setUnifyError(res.error || "Could not unify Passport.");
      }
    } finally {
      setUnifyBusy(false);
    }
  }

  async function handleRedeemCode() {
    const cleaned = normalizePasskeySubmit(pastedCode);
    if (!cleaned) return;
    setIsRedeeming(true);
    setRedeemStatus(null);
    try {
      const res = await fetch("/api/supporter/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: cleaned }),
      });
      const data = await res.json();
      if (res.ok && data.license) {
        if (activatePass(data.license)) {
          setPastedCode("");
          setRedeemStatus("✓ Supporter pass unlocked! Welcome to the crew 💜");
        } else {
          setRedeemStatus(
            spanish
              ? "Pase válido, pero no se pudo guardar en este navegador. Libera espacio e inténtalo de nuevo."
              : "Valid pass, but it could not be saved in this browser. Free up storage and try again.",
          );
        }
      } else {
        setRedeemStatus(data.error || "Invalid supporter code");
      }
    } catch {
      setRedeemStatus("Network error redeeming code.");
    } finally {
      setIsRedeeming(false);
    }
  }

  async function handleSaveByoKey() {
    const key = byoInput.trim();
    if (!key) {
      removeByoKey();
      setByoTestStatus("BYO Key cleared");
      return;
    }

    setIsTestingByo(true);
    setByoTestStatus("Verifying key with OpenRouter...");

    try {
      // Test key via OpenRouter endpoint
      const res = await fetch("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (res.ok) {
        saveByoKey(key);
        setByoTestStatus("✓ Key verified & saved! All house limits bypassed.");
      } else {
        setByoTestStatus("OpenRouter refused that key. Check for typos.");
      }
    } catch {
      // If network blocked, still save locally
      saveByoKey(key);
      setByoTestStatus("✓ Key saved locally.");
    } finally {
      setIsTestingByo(false);
    }
  }

  async function handleEmailPass() {
    const pass = getSupporterPass();
    if (!pass || !emailValue.trim()) return;
    setEmailStatus("sending");
    setEmailError(null);
    try {
      const res = await fetch("/api/supporter/email-pass", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-promapper-supporter-token": pass,
        },
        body: JSON.stringify({
          email: emailValue.trim(),
          token: pass,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.sent) {
        setEmailStatus("sent");
        setEmailOpen(false);
      } else {
        setEmailStatus("error");
        setEmailError(
          data?.error ||
            (spanish
              ? "No se pudo enviar el correo."
              : "Could not send the email."),
        );
      }
    } catch {
      setEmailStatus("error");
      setEmailError(
        spanish ? "Error de red al enviar." : "Network error sending email.",
      );
    }
  }

  async function handlePreloadWhisper() {
    if (whisperPreloading) return;
    const tier = getLocalWhisperModel();
    setWhisperPreloading(true);
    setWhisperProgress(0);
    try {
      await preloadOfflineWhisper(tier, (pct) => {
        setWhisperProgress(pct);
      });
      setWhisperCached(true);
    } catch {
      // Model will lazy-load on next recording take if offline or blocked
    } finally {
      setWhisperPreloading(false);
      setWhisperProgress(null);
    }
  }

  const mintedTermLabel = isSupporter
    ? supporterPassTermLabel(expiry, activeTier)
    : "";
  const mintedStatusLabel = isSupporter
    ? (activeTier === "guild" ? "GUILD PASS" : "PRO PASS")
    : "";
  const earnedStamps = isSupporter
    ? (passportStampsSignal.value.length > 0
      ? passportStampsSignal.value
      : supporterPassStamps())
    : ["promapper"];
  const supportRef = checkoutStorageRef ||
    (checkoutRecovery
      ? checkoutSupportReference(checkoutRecovery.checkoutId)
      : "");
  const paidCardPending = checkoutRecovery?.status === "paid_card_pending";

  return (
    <BodyPortal>
      <div
        class="fixed inset-0 flex items-center justify-center z-50 p-2.5 sm:p-4"
        style={{
          background: "rgba(24, 20, 17, 0.65)",
          backdropFilter: "blur(4px)",
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeSupporterModal();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="supporter-modal-title"
          class="w-full max-w-xl bg-[var(--surface-card)] border-4 border-[var(--line-ink)] rounded-2xl shadow-[6px_6px_0px_var(--line-ink)] overflow-hidden flex flex-col max-h-[92vh]"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header Bar */}
          <div class="px-4 py-3.5 sm:px-6 sm:py-4 bg-gradient-to-r from-[var(--accent-rose-wash)] via-[var(--accent-rose-wash-soft)] to-[var(--surface-card)] border-b-3 border-[var(--line-ink)] flex items-center justify-between">
            <div class="flex items-center gap-2">
              <img
                src="/icon-192.png"
                alt=""
                class="h-10 w-10 rounded-xl border-2 border-[var(--line-ink)] shadow-[2px_2px_0px_var(--line-ink)]"
              />
              <div>
                <h2
                  id="supporter-modal-title"
                  class="text-xl font-black text-[var(--soft-black)] leading-none"
                >
                  {i18n.supporterTitle}
                </h2>
                <p class="text-xs font-bold text-[var(--color-text-secondary)] mt-0.5">
                  {i18n.supporterSubtitle}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={closeSupporterModal}
              class="w-11 h-11 rounded-lg border-2 border-[var(--line-ink)] bg-[var(--surface-white-warm)] text-[var(--soft-black)] font-black text-sm hover:bg-[var(--accent-strong)] hover:text-[var(--surface-white-warm)] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] flex items-center justify-center shadow-[2px_2px_0px_var(--line-ink)] cursor-pointer"
              aria-label="Close"
            >
              ✕
            </button>
          </div>

          {/* Tab Navigation */}
          <div class="flex border-b-3 border-[var(--line-ink)] bg-[var(--surface-cream-hover)]">
            <button
              type="button"
              onClick={() => setTab("pass")}
              class={`flex-1 min-h-[44px] py-2.5 text-xs sm:text-sm font-black border-r-2 border-[var(--line-ink)] transition-colors cursor-pointer ${
                tab === "pass"
                  ? "bg-[var(--surface-card)] text-[var(--soft-black)]"
                  : "bg-transparent text-[var(--color-text-secondary)] hover:bg-[var(--surface-cream-hover)]"
              }`}
            >
              {i18n.tabPass}
            </button>
            <button
              type="button"
              onClick={() => setTab("byok")}
              class={`flex-1 min-h-[44px] py-2.5 text-xs sm:text-sm font-black border-r-2 border-[var(--line-ink)] transition-colors cursor-pointer ${
                tab === "byok"
                  ? "bg-[var(--surface-card)] text-[var(--soft-black)]"
                  : "bg-transparent text-[var(--color-text-secondary)] hover:bg-[var(--surface-cream-hover)]"
              }`}
            >
              {i18n.tabByok}
            </button>
            <button
              type="button"
              onClick={() => setTab("faq")}
              class={`min-h-[44px] py-2.5 px-4 text-xs sm:text-sm font-black transition-colors cursor-pointer ${
                tab === "faq"
                  ? "bg-[var(--surface-card)] text-[var(--soft-black)]"
                  : "bg-transparent text-[var(--color-text-secondary)] hover:bg-[var(--surface-cream-hover)]"
              }`}
            >
              {i18n.tabFaq}
            </button>
          </div>

          {/* Modal Body */}
          <div class="p-3.5 sm:p-5 overflow-y-auto space-y-3.5 sm:space-y-4">
            {tab === "pass" && (
              <div class="space-y-3.5 sm:space-y-4">
                {(checkoutStorageRef || checkoutRecovery) && (
                  <div
                    class="p-3.5 bg-[var(--accent-rose-wash-soft)] border-3 border-[var(--line-ink)] rounded-xl shadow-[3px_3px_0px_var(--line-ink)] space-y-2"
                    role="status"
                    aria-live="polite"
                  >
                    <div class="font-black text-xs text-[var(--soft-black)]">
                      {checkoutStorageRef
                        ? (spanish
                          ? "Se necesita almacenamiento del navegador"
                          : "Browser storage needed to collect this pass")
                        : paidCardPending
                        ? (spanish
                          ? "Pago recibido — tarjeta pendiente en este dispositivo"
                          : "Payment received — card pending on this device")
                        : (spanish
                          ? "Compra aún sin recopilar"
                          : "Purchase not collected yet")}
                    </div>
                    <p class="text-[11px] font-bold text-[var(--color-text-secondary)] leading-relaxed">
                      {checkoutStorageRef
                        ? (spanish
                          ? "Este navegador no pudo guardar el comprobante de regreso, así que el pago no se abrió y no se cobró nada. Libera espacio del sitio o prueba otro navegador y vuelve a empezar."
                          : "This browser could not save the return ticket, so checkout did not open and nothing was charged. Free up site storage or try another browser, then start again.")
                        : paidCardPending
                        ? (spanish
                          ? "El pago quedó registrado, pero la tarjeta del Pasaporte no se pudo guardar en este navegador. Libera espacio (o sal del modo privado) y reintenta. Si aún no se guarda, escribe a hello@promapper.app con la referencia."
                          : "The payment is recorded, but the Passport card could not be saved in this browser. Free up browser storage (or leave private mode) and retry. If it still will not save, email hello@promapper.app with the reference.")
                        : (spanish
                          ? "Todavía no aparece la confirmación del pago. Reintenta para revisar de nuevo. Si ya se cobró, escribe a hello@promapper.app con la referencia."
                          : "The payment confirmation has not arrived yet. Retry to check again. If you were charged, email hello@promapper.app with the reference.")}
                    </p>
                    {checkoutRecovery?.sessionApplied && paidCardPending && (
                      <p class="text-[11px] font-bold text-[var(--soft-black)]">
                        {spanish
                          ? "Activo solo en esta sesión — puede desaparecer al recargar."
                          : "Active for this session only — it may disappear after reload."}
                      </p>
                    )}
                    {supportRef && (
                      <p class="text-[11px] font-bold text-[var(--soft-black)] break-all">
                        {spanish
                          ? "Referencia de soporte"
                          : "Support reference"}
                        : <span class="font-mono">{supportRef}</span>
                      </p>
                    )}
                    {checkoutRecovery && (
                      <button
                        type="button"
                        onClick={() => void handleRetryPendingCheckout()}
                        disabled={checkoutRetrying}
                        class="min-h-[44px] px-4 py-2 bg-[var(--surface-white-warm)] hover:bg-[var(--surface-cream-hover)] text-[#1e1714] border-2 border-[#1e1714] rounded-xl text-xs font-black shadow-[3px_3px_0px_#1e1714] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer disabled:opacity-50"
                      >
                        {checkoutRetrying
                          ? "…"
                          : paidCardPending
                          ? (spanish
                            ? "Reintentar guardar tarjeta"
                            : "Retry saving card")
                          : (spanish
                            ? "Reintentar recoger pase"
                            : "Retry collecting pass")}
                      </button>
                    )}
                    {recoveryMessage && (
                      <p class="text-[11px] font-bold text-[var(--accent-ink)]">
                        {recoveryMessage}
                      </p>
                    )}
                  </div>
                )}

                {
                  /* Canonical SoftStack Passport v2 card. Active holders see their
                  flippable card with minted term & tier; everyone else sees the
                  zero-QR holo specimen preview. */
                }
                <div class="mx-auto w-full max-w-[342px]">
                  {isSupporter && storedPassport
                    ? (
                      <PassportMembershipCard
                        passport={storedPassport}
                        restoreUrl={passportRestoreUrl}
                        termLabel={mintedTermLabel}
                        statusLabel={mintedStatusLabel}
                        stamps={earnedStamps}
                      />
                    )
                    : <PassportMembershipCard passport={null} isPreview />}
                </div>

                {/* Active Passport actions: Email Passport + Unify apps */}
                {isSupporter && (
                  <div class="space-y-2">
                    <div class="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEmailOpen((v) => !v);
                          setUnifyOpen(false);
                          setEmailStatus("idle");
                          setEmailError(null);
                        }}
                        class="min-h-[44px] px-3 py-2 bg-[#ffbe0b] hover:bg-[#ffd04a] text-[#1e1714] border-2 border-[#1e1714] rounded-xl text-xs font-black shadow-[3px_3px_0px_#1e1714] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer"
                      >
                        {emailStatus === "sent"
                          ? (spanish ? "Pasaporte enviado" : "Passport emailed")
                          : (spanish ? "Enviar Pasaporte" : "Email Passport")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUnifyOpen((v) => !v);
                          setEmailOpen(false);
                          setUnifyError(null);
                          setUnifySuccess(null);
                        }}
                        class="min-h-[44px] px-3 py-2 bg-[var(--surface-white-warm)] hover:bg-[var(--surface-cream-hover)] text-[#1e1714] border-2 border-[#1e1714] rounded-xl text-xs font-black shadow-[3px_3px_0px_#1e1714] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer"
                      >
                        {unifyOpen
                          ? (spanish ? "Cerrar" : "Cancel unify")
                          : (spanish ? "Unificar apps" : "Unify apps")}
                      </button>
                    </div>
                    {unifySuccess && (
                      <p
                        class="text-xs font-bold text-center text-[var(--soft-black)]"
                        role="status"
                      >
                        {unifySuccess}
                      </p>
                    )}
                    {unifyOpen && (
                      <div class="p-3 bg-[var(--surface-white-warm)] border-2 border-[var(--line-ink)] rounded-xl space-y-2">
                        <p class="text-[11px] font-bold text-[var(--color-text-secondary)] leading-snug">
                          {spanish
                            ? "Mueve este pase de ProMapper a las 4 palabras de otra app SoftStack. Tus sellos y vigencia se transfieren juntos."
                            : "Move this ProMapper pass onto a 4-word Passport from another SoftStack app. Stamps and expiry move over together."}
                        </p>
                        <div class="flex gap-2">
                          <input
                            type="text"
                            value={unifyInput}
                            onInput={(e) => {
                              setUnifyInput(applyPasskeyInputEvent(e));
                              if (unifyError) setUnifyError(null);
                            }}
                            placeholder="word-word-word-word"
                            autocomplete="off"
                            autocapitalize="none"
                            spellcheck={false}
                            aria-label={spanish
                              ? "Clave de 4 palabras destino"
                              : "Target 4-word passkey"}
                            class="min-w-0 flex-1 min-h-[44px] px-3 border-2 border-[var(--line-ink)] rounded-xl bg-[var(--surface-card)] text-sm sm:text-xs font-mono font-bold focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={handleUnifySubmit}
                            disabled={unifyBusy || !unifyPreview.valid ||
                              unifyPreview.sameAsCurrent}
                            class="shrink-0 min-h-[44px] px-4 rounded-xl border-2 border-[#1e1714] bg-[#ffbe0b] text-[#1e1714] text-xs font-black disabled:opacity-50 cursor-pointer"
                          >
                            {unifyBusy ? "…" : (spanish ? "Unificar" : "Unify")}
                          </button>
                        </div>
                        {unifyPreview.sameAsCurrent && (
                          <p class="text-xs font-bold text-[var(--color-text-secondary)]">
                            {spanish
                              ? "Ya estás usando este Pasaporte."
                              : "Already using this Passport."}
                          </p>
                        )}
                        {unifyPreview.html && (
                          <div
                            // deno-lint-ignore react-no-danger
                            dangerouslySetInnerHTML={{
                              __html: unifyPreview.html,
                            }}
                          />
                        )}
                        {unifyError && (
                          <p class="text-xs font-bold text-[var(--accent-ink)]">
                            {unifyError}
                          </p>
                        )}
                      </div>
                    )}
                    {emailStatus === "sent" && (
                      <p
                        class="text-xs font-bold text-center text-[var(--soft-black)]"
                        role="status"
                      >
                        {spanish
                          ? "Pasaporte enviado. Revisa la bandeja."
                          : "Passport sent. Check the inbox."}
                      </p>
                    )}
                    {emailOpen && emailStatus !== "sent" && (
                      <div class="space-y-1.5 pt-0.5">
                        <div class="flex gap-2">
                          <input
                            type="email"
                            value={emailValue}
                            onInput={(e) =>
                              setEmailValue(
                                (e.target as HTMLInputElement).value,
                              )}
                            placeholder={spanish
                              ? "correo@ejemplo.com"
                              : "name@example.com"}
                            aria-label={spanish
                              ? "Correo para el Pasaporte"
                              : "Email for the Passport"}
                            class="min-w-0 flex-1 min-h-[44px] px-3 border-2 border-[var(--line-ink)] rounded-xl bg-[var(--surface-white-warm)] text-sm font-bold focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={handleEmailPass}
                            disabled={emailStatus === "sending" ||
                              !emailValue.includes("@")}
                            class="shrink-0 min-h-[44px] px-4 rounded-xl border-2 border-[#1e1714] bg-[#ffbe0b] text-[#1e1714] text-xs font-black disabled:opacity-50 cursor-pointer"
                          >
                            {emailStatus === "sending"
                              ? "…"
                              : (spanish ? "Enviar" : "Send")}
                          </button>
                        </div>
                        {emailError && (
                          <p class="text-xs font-bold text-[var(--accent-ink)]">
                            {emailError}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Tier Selector: Solo Pass vs Guild, Lab & Practice Pass (2 columns on mobile too so CTA fits in 390×844) */}
                <div class="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setSelectedPlan("solo")}
                    class={`min-h-[44px] p-2.5 sm:p-3.5 rounded-xl border-3 border-[var(--line-ink)] text-left transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer ${
                      selectedPlan === "solo"
                        ? "bg-[var(--accent-rose-wash-soft)] shadow-[3px_3px_0px_var(--line-ink)] -translate-y-0.5"
                        : "bg-[var(--surface-white-warm)] opacity-80 hover:opacity-100"
                    }`}
                  >
                    <div class="flex items-center justify-between">
                      <span class="text-[10px] sm:text-[11px] font-mono font-black uppercase tracking-wider text-[var(--soft-black)]">
                        {spanish ? "Individual · 1 Año" : "Solo · 1 Yr"}
                      </span>
                    </div>
                    <div class="text-base sm:text-lg font-black text-[var(--soft-black)] mt-0.5">
                      {soloPriceLabel}
                    </div>
                    <div class="text-[10px] sm:text-[11px] text-[var(--color-text-secondary)] font-bold leading-tight">
                      {spanish
                        ? "1 lugar · 60m/día + Whisper"
                        : "1 seat · 60m/day + Whisper"}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedPlan("guild")}
                    class={`min-h-[44px] p-2.5 sm:p-3.5 rounded-xl border-3 border-[var(--line-ink)] text-left transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer ${
                      selectedPlan === "guild"
                        ? "bg-[var(--accent-rose-wash-soft)] shadow-[3px_3px_0px_var(--line-ink)] -translate-y-0.5"
                        : "bg-[var(--surface-white-warm)] opacity-80 hover:opacity-100"
                    }`}
                  >
                    <div class="flex items-center justify-between">
                      <span class="text-[10px] sm:text-[11px] font-mono font-black uppercase tracking-wider text-[var(--soft-black)]">
                        {spanish ? "Gremio · 5 Lugares" : "Guild · 5 Seats"}
                      </span>
                    </div>
                    <div class="text-base sm:text-lg font-black text-[var(--soft-black)] mt-0.5">
                      {guildPriceLabel}
                    </div>
                    <div class="text-[10px] sm:text-[11px] text-[var(--color-text-secondary)] font-bold leading-tight">
                      {spanish
                        ? "Maratones 4h · equipos y labs"
                        : "4h marathons · teams & labs"}
                    </div>
                  </button>
                </div>

                {/* Pitch & Primary CTA (no duplicate price block above the list) */}
                <div class="p-3.5 sm:p-4 bg-gradient-to-br from-[var(--accent-rose-wash-soft)] to-[var(--surface-card)] border-3 border-[var(--line-ink)] rounded-xl shadow-[4px_4px_0px_var(--line-ink)] relative">
                  <ul class="space-y-1.5 text-xs sm:text-sm font-medium text-[var(--color-text)]">
                    <li class="flex items-center gap-2">
                      <span class="text-[var(--accent-ink)] font-black">✓</span>
                      <strong>
                        {selectedPlan === "guild"
                          ? (spanish
                            ? "Sesiones Maratónicas de 4 Horas"
                            : "4-Hour Marathon Sessions")
                          : i18n.featTakes}
                      </strong>{" "}
                      {selectedPlan === "guild"
                        ? (spanish
                          ? "(auto-guardado cada 15 min + 5 lugares)"
                          : "(rolling 15-min auto-appends + up to 5 seats)")
                        : i18n.featTakesDesc}
                    </li>
                    <li class="flex items-center gap-2">
                      <span class="text-[var(--accent-ink)] font-black">✓</span>
                      <strong>
                        {spanish
                          ? "Nube Rápida + Whisper Local Ilimitado"
                          : "High-Speed Cloud + Unlimited On-Device Whisper"}
                      </strong>
                    </li>
                    <li class="flex items-center gap-2">
                      <span class="text-[var(--accent-ink)] font-black">✓</span>
                      <strong>{i18n.featRooms}</strong> {i18n.featRoomsDesc}
                    </li>
                    <li class="flex items-center gap-2">
                      <span class="text-[var(--accent-ink)] font-black">✓</span>
                      <strong>{i18n.featDecks}</strong> {spanish
                        ? "(PDF, Presentación Slide-O-Matic y 8 formatos)"
                        : "(1-Click PDF, Slide-O-Matic Deck & 8 formats)"}
                    </li>
                    <li class="flex items-center gap-2">
                      <span class="text-[var(--accent-ink)] font-black">✓</span>
                      <strong>{i18n.featShare}</strong>
                    </li>
                  </ul>

                  {/* Bring Your 4 Words — attach ProMapper stamp to an existing SoftStack Passport */}
                  {!isSupporter && (
                    <div class="mt-3 pt-2.5 border-t-2 border-[var(--line-ink)]/15 space-y-2">
                      <button
                        type="button"
                        onClick={() => setBringOpen((v) => !v)}
                        class="text-xs font-black underline text-[var(--soft-black)] hover:text-[var(--accent-ink)] cursor-pointer"
                      >
                        {bringOpen
                          ? (spanish
                            ? "Ocultar clave de otra app"
                            : "Hide existing Passport key")
                          : (spanish
                            ? "¿Ya tienes un Pasaporte de otra app SoftStack?"
                            : "Already have a Passport from another SoftStack app?")}
                      </button>
                      {bringOpen && (
                        <div class="space-y-2">
                          <input
                            type="text"
                            value={bringInput}
                            onInput={(e) => {
                              setBringInput(applyPasskeyInputEvent(e));
                            }}
                            placeholder="word-word-word-word"
                            autocomplete="off"
                            autocapitalize="none"
                            spellcheck={false}
                            aria-label={spanish
                              ? "Tus 4 palabras existentes"
                              : "Existing 4-word SoftStack passkey"}
                            class="w-full min-h-[44px] px-3 py-2 text-sm sm:text-xs font-mono font-bold bg-[var(--surface-white-warm)] border-2 border-[var(--line-ink)] rounded-lg focus:outline-none"
                          />
                          {bringPreview.html && (
                            <div
                              // deno-lint-ignore react-no-danger
                              dangerouslySetInnerHTML={{
                                __html: bringPreview.html,
                              }}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => handleStartCheckout(selectedPlan)}
                    disabled={isStartingCheckout}
                    class="w-full mt-3.5 py-3 px-5 bg-[var(--cta-plate)] hover:bg-[var(--cta-plate-hover)] text-[var(--soft-black)] font-black text-sm sm:text-base border-3 border-[var(--line-ink)] rounded-xl shadow-[4px_4px_0px_var(--line-ink)] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer disabled:opacity-50"
                  >
                    {isStartingCheckout
                      ? i18n.ctaSquareBusy
                      : isSupporter
                      ? i18n.extendPass(
                        selectedPlan === "guild"
                          ? guildPriceLabel
                          : soloPriceLabel,
                      )
                      : selectedPlan === "guild"
                      ? (spanish
                        ? `Desbloquear Pase de Gremio y Lab · ${guildPriceLabel}`
                        : `Unlock Guild, Lab & Practice Pass · ${guildPriceLabel}`)
                      : `${
                        i18n.ctaSquare.replace(/\s*[—·-]\s*\$49 AUD/i, "")
                      } · ${soloPriceLabel}`}
                  </button>
                  <p class="text-[11px] text-center text-[var(--color-text-secondary)] mt-1.5 font-bold">
                    {i18n.squareNotice}
                  </p>
                </div>

                {/* Strict Local Audio Mode (Zero-Knob Auto-Tuned On-Device Engine) */}
                <div class="p-4 bg-[var(--surface-card)] border-3 border-[var(--line-ink)] rounded-xl shadow-[3px_3px_0px_var(--line-ink)] space-y-3">
                  <div class="flex items-center justify-between gap-3">
                    <div>
                      <div class="font-black text-xs text-[var(--soft-black)] flex items-center gap-1.5">
                        <span>🔒</span>
                        <span>
                          {spanish ? "Audio 100% Local" : "Strict Local Audio"}
                        </span>
                      </div>
                      <p class="text-[11px] text-[var(--color-text-secondary)] mt-0.5 leading-relaxed">
                        {spanish
                          ? "Transcribe en este dispositivo sin subir audio crudo. El motor óptimo se ajusta solo según tu equipo."
                          : "Transcribes directly on this device so raw voice audio never uploads. Automatically tunes to your hardware."}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const next = !localWhisperEnabled;
                        toggleLocalWhisper(next);
                        if (next && !whisperCached) {
                          void handlePreloadWhisper();
                        }
                      }}
                      class={`min-h-[44px] px-3.5 py-2 rounded-xl border-2 border-[var(--line-ink)] text-xs font-mono font-black shadow-[2px_2px_0px_var(--line-ink)] transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer shrink-0 ${
                        localWhisperEnabled
                          ? "bg-[var(--cta-plate)] text-[var(--soft-black)]"
                          : "bg-[var(--surface-white-warm)] text-[var(--color-text-secondary)]"
                      }`}
                      aria-pressed={localWhisperEnabled}
                    >
                      {localWhisperEnabled
                        ? (spanish ? "ACTIVO" : "ON")
                        : (spanish ? "APAGADO" : "OFF")}
                    </button>
                  </div>

                  <div class="pt-2 border-t-2 border-[var(--line-ink)]/10 flex items-center justify-between gap-2 text-[11px] font-mono font-bold text-[var(--color-text-secondary)]">
                    <span>
                      {whisperPreloading
                        ? (spanish
                          ? `Preparando motor local ${
                            whisperProgress !== null
                              ? `${whisperProgress}%`
                              : "…"
                          }`
                          : `Preparing on-device voice ${
                            whisperProgress !== null
                              ? `${whisperProgress}%`
                              : "…"
                          }`)
                        : whisperCached
                        ? (spanish
                          ? "✓ Listo en caché para respaldo local"
                          : "✓ Cached & ready for instant local rescue")
                        : (spanish
                          ? "Opcional: guarda el motor en caché antes de una sesión"
                          : "Optional: cache on-device voice ahead of a session")}
                    </span>
                    {!whisperCached && !whisperPreloading && (
                      <button
                        type="button"
                        onClick={() => void handlePreloadWhisper()}
                        class="px-2.5 py-1 rounded-lg bg-[var(--surface-white-warm)] border-2 border-[var(--line-ink)] text-[10px] font-mono font-black text-[var(--soft-black)] hover:bg-[var(--accent-rose-wash-soft)] transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer shrink-0"
                      >
                        {spanish ? "Guardar" : "Cache"}
                      </button>
                    )}
                  </div>
                </div>

                {/* Restore / Redeem Section */}
                <div class="p-4 bg-[var(--surface-card)] border-3 border-[var(--line-ink)] rounded-xl shadow-[3px_3px_0px_var(--line-ink)] space-y-3">
                  <div class="font-bold text-xs text-[var(--soft-black)]">
                    {i18n.haveCode}
                  </div>
                  <div class="flex gap-2">
                    <input
                      type="text"
                      value={pastedCode}
                      onInput={(e) => setPastedCode(applyPasskeyInputEvent(e))}
                      placeholder={i18n.codePlaceholder}
                      class="flex-1 min-h-[44px] px-3 py-2 text-base sm:text-xs font-mono bg-[var(--surface-white-warm)] border-2 border-[var(--line-ink)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                    />
                    <button
                      type="button"
                      onClick={handleRedeemCode}
                      disabled={isRedeeming || !pastedCode.trim()}
                      class="min-h-[44px] px-4 py-2 bg-[var(--soft-black)] text-[var(--surface-white-warm)] text-xs font-black rounded-lg border-2 border-[var(--line-ink)] hover:bg-[var(--accent-strong)] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer disabled:opacity-50"
                    >
                      {isRedeeming ? "..." : i18n.redeemBtn}
                    </button>
                  </div>
                  {redeemPreview.html && (
                    <div
                      // deno-lint-ignore react-no-danger
                      dangerouslySetInnerHTML={{ __html: redeemPreview.html }}
                    />
                  )}
                  {redeemStatus && (
                    <p class="text-xs font-bold text-[var(--accent-ink)]">
                      {redeemStatus}
                    </p>
                  )}
                </div>
              </div>
            )}

            {tab === "byok" && (
              <ByokTab
                byoInput={byoInput}
                activeByoKey={activeByoKey}
                isTestingByo={isTestingByo}
                byoTestStatus={byoTestStatus}
                onInputChange={setByoInput}
                onSave={handleSaveByoKey}
                onClear={() => {
                  removeByoKey();
                  setByoInput("");
                  setByoTestStatus(i18n.byokRemoved);
                }}
              />
            )}

            {tab === "faq" && (
              <SupporterFaqTab
                spanish={spanish}
                soloPriceLabel={soloPriceLabel}
                guildPriceLabel={guildPriceLabel}
              />
            )}
          </div>
        </div>
      </div>
    </BodyPortal>
  );
}
