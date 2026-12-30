/**
 * ProMapper's Passport v2 card wrapper.
 *
 * Everything visual & interactive — markup, CSS, skins, palette, stamps,
 * 3D flip, pointer holofoil, in-place DOM patching — comes from
 * `utils/softstack-passport`. Avatar generation is lazy-imported client-side
 * so ProMapper's no-build JIT never eagerly loads `@dicebear/*`.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import QRCode from "npm:qrcode@1.5.4";
import {
  cardSeedFor,
  generateMemberIdentity,
  mountPassportCard,
  parseFourWordPasskey,
  PREVIEW_PHRASE,
  PREVIEW_SEED,
  renderMembershipCard,
  selectNamedSkin,
  selectSkin,
} from "../utils/softstack-passport/index.js";
import { hapticTap } from "../utils/haptics.ts";
import { showToast } from "../utils/toast.ts";

const AVATAR_KEY = "promapper:passport_avatar";

export interface PassportDetails {
  code: string;
  name: string;
  phrase: string;
}

export interface PassportMembershipCardProps {
  passport: PassportDetails | null;
  appName?: string;
  isPreview?: boolean;
  /** Fragment `#phrase=<4-words>` link encoded in the back-face pairing QR. */
  restoreUrl?: string;
  skinName?: string;
  termLabel?: string;
  statusLabel?: string;
  stamps?: string[];
}

type AvatarModule = typeof import("../utils/softstack-passport/avatar.js");

export function PassportMembershipCard({
  passport,
  appName = "ProMapper",
  isPreview = false,
  restoreUrl = "",
  skinName = "",
  termLabel = "",
  statusLabel = "",
  stamps = ["promapper"],
}: PassportMembershipCardProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<ReturnType<typeof mountPassportCard> | null>(
    null,
  );
  const avatarModRef = useRef<AvatarModule | null>(null);
  const [customAvatarUri, setCustomAvatarUri] = useState("");
  const [avatarReady, setAvatarReady] = useState(false);
  const [qrImageUrl, setQrImageUrl] = useState("");
  const customAvatarRef = useRef("");
  const previewRef = useRef(isPreview);

  const effectivePhrase = useMemo(() => {
    if (isPreview) return PREVIEW_PHRASE;
    return parseFourWordPasskey(passport?.phrase || "")?.phrase || "";
  }, [isPreview, passport?.phrase]);

  const effectivePreview = isPreview || !effectivePhrase;

  const cardSeed = useMemo(
    () => (effectivePreview ? PREVIEW_SEED : cardSeedFor(effectivePhrase)),
    [effectivePreview, effectivePhrase],
  );

  const identity = useMemo(
    () =>
      effectivePreview
        ? generateMemberIdentity("", "", { phrase: PREVIEW_PHRASE })
        : generateMemberIdentity("", passport?.code || "", {
          phrase: effectivePhrase,
        }),
    [effectivePreview, passport?.code, effectivePhrase],
  );

  // Preview cards carry ZERO QR. Unlocked cards encode `#phrase=<4-words>` locally.
  const qrTargetUrl = !effectivePreview && restoreUrl ? restoreUrl : "";

  useEffect(() => {
    let alive = true;
    if (!qrTargetUrl) {
      setQrImageUrl("");
      return () => {
        alive = false;
      };
    }
    QRCode.toDataURL(qrTargetUrl, {
      margin: 1,
      width: 256,
      color: { dark: "#1e1714", light: "#fffef7" },
    })
      .then((url: string) => {
        if (alive) setQrImageUrl(url);
      })
      .catch((error: unknown) => {
        console.warn("[PassportCard] QR render failed:", error);
        if (alive) setQrImageUrl("");
      });
    return () => {
      alive = false;
    };
  }, [qrTargetUrl]);

  customAvatarRef.current = customAvatarUri;
  previewRef.current = effectivePreview;

  const initialMarkupRef = useRef<string | null>(null);
  if (initialMarkupRef.current === null) {
    const initSkin = skinName
      ? selectNamedSkin(skinName, cardSeed)
      : selectSkin(cardSeed);
    initialMarkupRef.current = renderMembershipCard({
      identity,
      skin: initSkin,
      appName,
      appSlug: "promapper",
      isPreview: effectivePreview,
      avatarUri: "",
      customAvatar: false,
      qrImageUrl: "",
      termLabel: effectivePreview ? "" : termLabel,
      statusLabel: effectivePreview ? "" : statusLabel,
      stamps,
    });
  }

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;

    const controller = mountPassportCard(
      host,
      {
        identity,
        cardSeed,
        skinName,
        appName,
        appSlug: "promapper",
        isPreview: effectivePreview,
        avatarUri: !effectivePreview && customAvatarRef.current
          ? customAvatarRef.current
          : "",
        customAvatar: Boolean(!effectivePreview && customAvatarRef.current),
        qrImageUrl: effectivePreview ? "" : qrImageUrl,
        termLabel: effectivePreview ? "" : termLabel,
        statusLabel: effectivePreview ? "" : statusLabel,
        stamps,
      },
      {
        disableStampBook: true,
        resolveAvatar(seed: string, style: string) {
          if (!previewRef.current && customAvatarRef.current) {
            return customAvatarRef.current;
          }
          const mod = avatarModRef.current;
          return mod ? mod.buildPassportAvatar(seed || "promapper", style) : "";
        },
        async onCopy(phrase: string) {
          try {
            await navigator.clipboard.writeText(phrase);
            hapticTap();
            showToast("4-word passkey copied", "success");
            return true;
          } catch (err) {
            console.warn("[PassportCard] Copy failed:", err);
            showToast("Copy unavailable — select the passkey", "warning");
            return false;
          }
        },
        onShuffle() {
          hapticTap();
        },
        onFlip() {
          hapticTap();
        },
        async onAvatarFile(file: File) {
          try {
            const mod = avatarModRef.current ||
              (await import("../utils/softstack-passport/avatar.js"));
            avatarModRef.current = mod;
            const dataUri = await mod.compressAvatarImageFile(file, 128);
            const saved = mod.saveCustomPassportAvatar(
              dataUri,
              undefined,
              AVATAR_KEY,
            );
            customAvatarRef.current = saved;
            setCustomAvatarUri(saved);
            hapticTap();
          } catch (err) {
            console.warn("[PassportCard] Custom avatar upload failed:", err);
          }
        },
        onAvatarReset() {
          avatarModRef.current?.clearCustomPassportAvatar(
            undefined,
            AVATAR_KEY,
          );
          customAvatarRef.current = "";
          setCustomAvatarUri("");
          hapticTap();
        },
      } as Parameters<typeof mountPassportCard>[2] & {
        disableStampBook?: boolean;
      },
    );
    controllerRef.current = controller;

    import("../utils/softstack-passport/avatar.js")
      .then((mod) => {
        if (!alive) return;
        avatarModRef.current = mod;
        const saved = mod.readCustomPassportAvatar(undefined, AVATAR_KEY);
        if (saved) {
          customAvatarRef.current = saved;
          setCustomAvatarUri(saved);
        }
        setAvatarReady(true);
      })
      .catch(() => {});

    return () => {
      alive = false;
      controller.destroy();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.update({
      identity,
      cardSeed,
      skinName,
      appName,
      appSlug: "promapper",
      isPreview: effectivePreview,
      avatarUri: !effectivePreview && customAvatarUri ? customAvatarUri : "",
      customAvatar: Boolean(!effectivePreview && customAvatarUri),
      qrImageUrl: effectivePreview ? "" : qrImageUrl,
      termLabel: effectivePreview ? "" : termLabel,
      statusLabel: effectivePreview ? "" : statusLabel,
      stamps,
    });
  }, [
    identity,
    cardSeed,
    skinName,
    appName,
    effectivePreview,
    customAvatarUri,
    avatarReady,
    qrImageUrl,
    termLabel,
    statusLabel,
    stamps,
  ]);

  return (
    <div
      ref={hostRef}
      style={{ display: "contents" }}
      // deno-lint-ignore react-no-danger
      dangerouslySetInnerHTML={{ __html: initialMarkupRef.current || "" }}
    />
  );
}
