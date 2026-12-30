// Supporter & Pricing Modal Island for ProMapper.
// Handles Square checkout redirect, return poller, code redemption, and BYO API Key setup.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  activatePass,
  byokKeySignal,
  closeSupporterModal,
  confirmStoredPass,
  isSupporterSignal,
  localWhisperSignal,
  passportDetailsSignal,
  passportStampsSignal,
  refreshSupporterState,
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
  clearPendingCheckout,
  getPendingCheckout,
  getSupporterPass,
  setPendingCheckout,
  supporterPassStamps,
  supporterPassTermLabel,
} from "../utils/supporter-pass.ts";
import BodyPortal from "../components/BodyPortal.tsx";
import { PassportMembershipCard } from "../components/MembershipCard.tsx";
import { isSpanish, t } from "../utils/i18n.ts";
import { useBodyScrollLock } from "../utils/useOverlay.ts";

function stripCheckoutParam() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("checkout")) return;
  url.searchParams.delete("checkout");
  history.replaceState(null, "", url.toString());
}

function stripPassportParams() {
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
    hashParams.has("passport")
  ) {
    hashParams.delete("phrase");
    hashParams.delete("unlock");
    hashParams.delete("passport");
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
  const spanish = isSpanish();

  const [tab, setTab] = useState<"pass" | "byok" | "faq">("pass");
  const [selectedPlan, setSelectedPlan] = useState<"solo" | "guild">("solo");
  const [soloPriceLabel, setSoloPriceLabel] = useState("$49 AUD");
  const [guildPriceLabel, setGuildPriceLabel] = useState("$99 AUD");
  const [isStartingCheckout, setIsStartingCheckout] = useState(false);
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
      ? avatarModRef.current.buildPassportAvatar(seed, identity.avatarStyle)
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

  // Arrive with #phrase=<4-words> (card QR or recovery email) or ?pass=token,
  // then confirm whatever is stored. Bare ?passport=SS-... codes never restore
  // a token and are scrubbed cleanly.
  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      if (typeof window === "undefined") return;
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
          if (cancelled) return;
          if (res.ok && typeof data.license === "string") {
            activatePass(data.license);
          }
        } else if (hashPass) {
          if (activatePass(hashPass)) stripPassportParams();
        } else if (legacyCode) {
          stripPassportParams();
          supporterModalOpen.value = true;
        }
      } catch {
        // A dead link is not an error state; the redeem form still works.
      }
      if (!cancelled) await confirmStoredPass();
    };
    void bootstrap();
    return () => {
      cancelled = true;
    };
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

  // Initial sync on mount
  useEffect(() => {
    refreshSupporterState();

    // Check if coming back from Square (?checkout=CHECKOUT_ID)
    if (typeof window === "undefined") return;
    const fromUrl = new URL(window.location.href).searchParams.get("checkout");
    const checkoutId = fromUrl || getPendingCheckout();

    if (!checkoutId || isSupporter) {
      if (fromUrl) stripCheckoutParam();
      return;
    }

    let cancelled = false;
    let attempts = 0;
    // Square only sends people back to ?checkout= after they've paid, so a
    // poll that times out THEN means the webhook is late, not that the money
    // isn't there. This used to clear the pending checkout after ~37s either
    // way — a slow webhook meant money taken and no pass, with no email to
    // fall back on. Now it's kept and asked about once per later visit until
    // it pays out or the server forgets it (404).
    const maxAttempts = fromUrl ? 15 : 1;

    const poll = async () => {
      if (cancelled) return;
      attempts++;
      try {
        const res = await fetch(`/api/supporter/checkout/${checkoutId}`);
        if (res.status === 404) {
          clearPendingCheckout();
          if (fromUrl) stripCheckoutParam();
          return;
        }
        if (res.status === 409) {
          const errData = await res.json().catch(() => ({}));
          clearPendingCheckout();
          if (fromUrl) stripCheckoutParam();
          setRedeemStatus(
            errData?.error ||
              "Those 4 words already belong to another ProMapper Passport.",
          );
          return;
        }
        if (res.ok) {
          const data = await res.json();
          if (data.status === "paid" && data.license) {
            activatePass(data.license);
            clearPendingCheckout();
            stripCheckoutParam();
            setRedeemStatus("Supporter pass activated! Thank you 💜");
            return;
          }
        }
      } catch (err) {
        console.error("Poller error:", err);
      }

      if (attempts < maxAttempts) {
        setTimeout(poll, 2500);
      } else if (fromUrl) {
        setPendingCheckout(fromUrl);
        stripCheckoutParam();
      }
    };

    void poll();
    return () => {
      cancelled = true;
    };
  }, [isSupporter]);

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
        setPendingCheckout(data.checkoutId);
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
        activatePass(data.license);
        setPastedCode("");
        setRedeemStatus("✓ Supporter pass unlocked! Welcome to the crew 💜");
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
                            {unifyBusy
                              ? "…"
                              : (spanish ? "Unificar" : "Unify")}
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
                      onInput={(e) =>
                        setPastedCode(applyPasskeyInputEvent(e))}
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
              <div class="space-y-4">
                <div class="p-4 bg-[var(--surface-cream-hover)] border-3 border-[var(--line-ink)] rounded-xl shadow-[3px_3px_0px_var(--line-ink)]">
                  <h4 class="font-black text-sm text-[var(--soft-black)]">
                    {i18n.byokTitle}
                  </h4>
                  <p class="text-xs text-[var(--color-text-secondary)] mt-1 leading-relaxed">
                    {i18n.byokDesc}
                  </p>
                </div>

                <div class="space-y-2">
                  <label class="block text-xs font-bold text-[var(--soft-black)]">
                    {i18n.byokLabel}
                  </label>
                  <input
                    type="password"
                    value={byoInput}
                    onInput={(e) =>
                      setByoInput((e.target as HTMLInputElement).value)}
                    placeholder="sk-or-v1-..."
                    class="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs font-mono bg-[var(--surface-white-warm)] border-2 border-[var(--line-ink)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                  />
                </div>

                <div class="flex gap-3">
                  <button
                    type="button"
                    onClick={handleSaveByoKey}
                    disabled={isTestingByo}
                    class="flex-1 min-h-[44px] py-2.5 px-4 bg-[var(--soft-black)] hover:bg-[var(--accent-strong)] text-[var(--surface-white-warm)] font-black text-xs rounded-xl border-2 border-[var(--line-ink)] shadow-[3px_3px_0px_var(--line-ink)] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer disabled:opacity-50"
                  >
                    {isTestingByo ? i18n.byokVerifying : i18n.byokSave}
                  </button>
                  {activeByoKey && (
                    <button
                      type="button"
                      onClick={() => {
                        removeByoKey();
                        setByoInput("");
                        setByoTestStatus(i18n.byokRemoved);
                      }}
                      class="min-h-[44px] py-2.5 px-4 bg-[var(--surface-white-warm)] hover:bg-[var(--surface-cream-hover)] text-[var(--color-text-secondary)] font-black text-xs rounded-xl border-2 border-[var(--line-ink)] shadow-[3px_3px_0px_var(--line-ink)] hover:-translate-y-0.5 active:translate-y-0 transition-[transform,box-shadow,background-color,border-color,color] cursor-pointer"
                    >
                      {i18n.byokClear}
                    </button>
                  )}
                </div>

                {byoTestStatus && (
                  <p class="text-xs font-bold text-[var(--accent-ink)]">
                    {byoTestStatus}
                  </p>
                )}

                <div class="text-[11px] text-[var(--color-text-secondary)] space-y-1 pt-2">
                  <p>
                    🔒 <strong>Privacy:</strong> {i18n.byokPrivacy}
                  </p>
                </div>
              </div>
            )}

            {tab === "faq" && (
              <div class="space-y-3 text-xs text-[var(--color-text)]">
                {isSpanish()
                  ? (
                    <>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          ¿Es una suscripción recurrente?
                        </strong>
                        No. Es un pago único de $49 AUD por 365 días. Cero
                        tarjetas guardadas, cero cobros automáticos.
                      </div>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          ¿Pago desde fuera de Australia?
                        </strong>
                        Sin problema: el precio está en dólares australianos
                        (AUD), que suele quedar más accesible al convertir. El
                        banco aplica el tipo de cambio del día.
                      </div>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          ¿Cómo funciona en otro celular o computadora?
                        </strong>
                        Usa Enviar Pasaporte o escribe las cuatro palabras de la
                        tarjeta en el recuadro de desbloqueo de cualquier otro
                        dispositivo.
                      </div>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          ¿Qué incluye la mesa gratuita?
                        </strong>
                        Mapas locales ilimitados en el navegador, tomas de audio
                        diarias, los 8 formatos de exportación y conexión
                        gratuita para llave propia (BYOK). El Pase de Soporte
                        amplía el margen diario de audio y abre salas
                        colaborativas en vivo.
                      </div>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          ¿Política de reembolso?
                        </strong>
                        30 días sin preguntas ni trabas en hello@promapper.app.
                      </div>
                    </>
                  )
                  : (
                    <>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          Is this a recurring subscription?
                        </strong>
                        No. It is a single $49 AUD flat payment for 365 days. No
                        cards stored, no auto-renewals.
                      </div>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          Paying from outside Australia?
                        </strong>
                        Fine — the price is in Australian dollars, which lands
                        lower than it reads almost everywhere else. Card issuers
                        handle the conversion at their own rate.
                      </div>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          How does a pass move to another laptop or phone?
                        </strong>
                        Use Email Passport or enter the 4-word passkey from the
                        card into the redeem box on any other browser or device.
                      </div>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          What is included on the free table?
                        </strong>
                        Unlimited local maps in the browser, daily audio takes,
                        all 8 Markdown export decks, and free BYOK key routing.
                        The Supporter Pass expands daily audio allowances and
                        unlocks full collaborative live rooms.
                      </div>
                      <div class="p-3 bg-[var(--surface-card)] border-2 border-[var(--line-ink)] rounded-lg">
                        <strong class="text-[var(--soft-black)] block mb-1">
                          Refund policy?
                        </strong>
                        30 days, no questions asked via hello@promapper.app.
                      </div>
                    </>
                  )}
              </div>
            )}
          </div>
        </div>
      </div>
    </BodyPortal>
  );
}
