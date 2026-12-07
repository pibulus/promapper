/**
 * Share Button Island - Generate Shareable Links
 *
 * Creates share links for conversations with copy-to-clipboard,
 * animated copy confirmation, and expiry countdown.
 *
 * Also the home of "Start a live room" (absorbed from GoLiveButton, July 23
 * icon audit): share-a-snapshot and bring-people-in-live are one intent —
 * ONE header entry point, the popover offers both.
 */

import { useComputed, useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { conversationData } from "@signals/conversationStore.ts";
import {
  liveSession,
  startLiveMode,
  stopLiveMode,
} from "@signals/liveSessionStore.ts";
import {
  createBestShareLink,
  createServerShareLink,
  type ShareCreationResult,
} from "../core/storage/shareService.ts";
import { ensureApiSession } from "../utils/apiAuth.ts";
import { showToast } from "../utils/toast.ts";
import { isSpanish } from "../utils/i18n.ts";
import ChonkyQrModal from "../components/ChonkyQrModal.tsx";

export default function ShareButton() {
  const share = useSignal<ShareCreationResult | null>(null);
  const isGenerating = useSignal(false);
  const qrGenerating = useSignal(false);
  const liveStarting = useSignal(false);
  const popoverOpen = useSignal(false);
  const qrModalOpen = useSignal(false);
  const qrTargetUrl = useSignal("");
  const qrModalTitle = useSignal("");
  const qrModalSubtitle = useSignal("");
  const qrModalBadge = useSignal("");
  // What the current share.value was minted from — lets a re-click reopen the
  // existing link instead of minting a fresh server row every time.
  const lastSharedJSON = useSignal("");
  const containerRef = useRef<HTMLDivElement>(null);

  const canShare = useComputed(() => conversationData.value !== null);

  // We pushState to /live/<roomId> when a meeting starts; honor the browser
  // back button by actually leaving the session (before this, back showed "/"
  // while the session silently stayed live).
  useEffect(() => {
    const onPopState = () => {
      if (
        liveSession.value &&
        !globalThis.location.pathname.startsWith("/live/")
      ) {
        stopLiveMode();
        showToast("Left the live session", "info");
      }
    };
    globalThis.addEventListener("popstate", onPopState);
    return () => globalThis.removeEventListener("popstate", onPopState);
  }, []);

  async function startMeeting() {
    if (liveStarting.value) return;
    liveStarting.value = true;
    try {
      await ensureApiSession();
      const res = await fetch("/api/live/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // ConversationData IS the snapshot envelope the room sanitizes
        // ({conversation:{id,title}, transcript, nodes, edges, actionItems,
        // summary}). Wrapping it in another {conversation:…} double-nested
        // it: the sanitizer read input.nodes/edges/actionItems/summary off
        // the top level and found nothing, and input.conversation.id came
        // back undefined — so the room was seeded with transcript only under
        // a synthetic id, and the host's INIT then applied that stripped
        // snapshot back over their own map. Starting a room wiped the board.
        body: JSON.stringify(conversationData.value),
      });
      if (!res.ok) {
        const errPayload = await res.json().catch(() => ({}));
        const serverErr = typeof errPayload?.error === "string"
          ? errPayload.error.trim()
          : "";
        if (res.status === 503) {
          showToast("Live collaboration isn't set up yet.", "warning");
        } else if (res.status === 429 || res.status === 402) {
          showToast(
            serverErr || "Live rooms are temporarily unavailable.",
            "warning",
            5000,
          );
        } else {
          showToast(serverErr || "Couldn't start a meeting room.", "error");
        }
        return;
      }
      const { roomId, host } = await res.json();
      startLiveMode(roomId, host);
      // Update URL without navigation so the room is shareable. The popover
      // stays open — liveSession flips and the live-room link row appears
      // right where the button was.
      globalThis.history.pushState({}, "", `/live/${roomId}`);
      showToast("Meeting room started", "info");
    } catch (_e) {
      showToast("Couldn't start a meeting room.", "error");
    } finally {
      liveStarting.value = false;
    }
  }

  // Dismissable popover: Esc or clicking anywhere outside closes it.
  useEffect(() => {
    if (!popoverOpen.value) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") popoverOpen.value = false;
    };
    const onClick = (e: PointerEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        popoverOpen.value = false;
      }
    };
    globalThis.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onClick);
    return () => {
      globalThis.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onClick);
    };
  }, [popoverOpen.value]);

  async function handleShare() {
    if (!conversationData.value) return;
    // Second click = toggle the popover closed.
    if (popoverOpen.value) {
      popoverOpen.value = false;
      return;
    }
    // Same content as the last share → reopen the existing link, don't mint
    // another server row.
    const json = JSON.stringify(conversationData.value);
    if (share.value && lastSharedJSON.value === json) {
      popoverOpen.value = true;
      return;
    }
    isGenerating.value = true;
    try {
      // Shared from a live session → the snapshot carries a pointer to the
      // room, so the shared page can offer "join live".
      const extras = liveSession.value
        ? { live: { roomId: liveSession.value.roomId } }
        : undefined;
      const result = await createBestShareLink(
        conversationData.value,
        30,
        extras,
      );
      share.value = result;
      lastSharedJSON.value = json;
      popoverOpen.value = true;
      if (result.serverFailed && result.warning) {
        showToast(result.warning, "warning");
      }
      if (result.mode !== "local-only") {
        // Mobile → open the OS share sheet so it's one tap to a friend.
        // Desktop (no native share) → fall back to copying the link.
        const shared = await tryNativeShare(
          result.url,
          "Here's a project map I put together — take a look.",
        );
        if (!shared) copyToClipboard(result.url);
      }
    } catch (error) {
      console.error("Failed to create share:", error);
      showToast("That didn't take — give it another try in a sec", "error");
    } finally {
      isGenerating.value = false;
    }
  }

  /**
   * QR the map via QRBuddy's prefill deep link. Only the short server-share
   * `/shared/<id>` links scan well — never the long `?data=` form — so if the
   * current share isn't one, mint a server share first.
   */
  async function handleQr() {
    const data = conversationData.value;
    if (!data || qrGenerating.value) return;
    qrGenerating.value = true;
    try {
      const json = JSON.stringify(data);
      let url =
        share.value?.mode === "server-share" && lastSharedJSON.value === json
          ? share.value.url
          : null;
      if (!url) {
        const extras = liveSession.value
          ? { live: { roomId: liveSession.value.roomId } }
          : undefined;
        const result = await createServerShareLink(data, 30, extras);
        share.value = result;
        lastSharedJSON.value = json;
        url = result.url;
      }
      qrTargetUrl.value = url;
      qrModalBadge.value = "MAP SNAPSHOT";
      qrModalTitle.value = "Scan to Open Map";
      qrModalSubtitle.value =
        "Point phone camera at screen to explore this map instantly.";
      qrModalOpen.value = true;
      popoverOpen.value = false;
    } catch (error) {
      console.error("Failed to QR the map:", error);
      showToast("Couldn't mint a link to QR — try again in a sec", "error");
    } finally {
      qrGenerating.value = false;
    }
  }

  function liveRoomUrl(): string {
    if (!liveSession.value || typeof window === "undefined") return "";
    return `${window.location.origin}/live/${liveSession.value.roomId}`;
  }

  async function handleCopyUrl() {
    if (!share.value?.url) return;
    copyToClipboard(share.value.url);
  }

  // Native share sheet on mobile (falls back to clipboard). Returns true if the
  // OS sheet handled it, so callers can skip the copy toast.
  async function tryNativeShare(
    url: string,
    message: string,
  ): Promise<boolean> {
    const nav = navigator as Navigator & {
      share?: (data: ShareData) => Promise<void>;
    };
    if (typeof nav.share !== "function") return false;
    try {
      await nav.share({
        title: "A ProMapper project map",
        text: message,
        url,
      });
      return true;
    } catch (error) {
      // AbortError = user dismissed the sheet on purpose; not a failure, and
      // we shouldn't then noisily copy behind their back.
      if (error instanceof Error && error.name === "AbortError") return true;
      return false;
    }
  }

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast("Link copied — send it to someone lovely", "success");
    } catch (error) {
      // Clipboard API can be unavailable (non-HTTPS, older Safari) — the link
      // is still visible in the panel, so point the user at it rather than
      // failing silently.
      console.error("Failed to copy share link:", error);
      showToast("Grab the link below and pop it wherever you like", "warning");
    }
  }

  // Compute days remaining for server shares (30-day TTL).
  function daysRemaining(): number | null {
    if (!share.value || !share.value.expiresAt) return null;
    const remaining = Math.max(
      0,
      Math.ceil(
        (new Date(share.value.expiresAt).getTime() - Date.now()) / 86400000,
      ),
    );
    return remaining;
  }

  const remaining = daysRemaining();
  const isLocalOnly = share.value?.mode === "local-only";

  return (
    <div class="relative" ref={containerRef}>
      <button
        onClick={handleShare}
        disabled={!canShare.value || isGenerating.value}
        class="header-action-btn"
        data-tip={isGenerating.value
          ? (isSpanish() ? "Generando…" : "Generating…")
          : (isSpanish()
            ? "Manda un enlace, o abre una sala para platicar juntos"
            : "Send a link, or open a room and talk it through together")}
        data-tip-align="right"
        aria-label={isSpanish()
          ? "Invitar personas a esta conversación"
          : "Invite people to this conversation"}
        aria-expanded={popoverOpen.value}
      >
        {
          /* "Invite", not "Share": share reads as sending a COPY (the iOS
            meaning), which names only the weaker half of what's behind this
            button. The live room is the thing nobody guesses from a link
            glyph, so the label points at people arriving, not a file leaving.
            The glyph follows the word — fa-link said "copy" too. */
        }
        <i
          class={`fa ${
            isGenerating.value ? "fa-spinner fa-spin" : "fa-user-plus"
          }`}
          aria-hidden="true"
        >
        </i>
        <span>{isSpanish() ? "Invitar" : "Invite"}</span>
      </button>

      {share.value && popoverOpen.value && (
        <div
          class={`absolute right-0 top-full z-50 mt-2 w-[min(22rem,calc(100vw-2rem))] space-y-2 p-3 share-popover${
            isLocalOnly ? " is-local" : ""
          }`}
        >
          <button
            type="button"
            class="share-popover-close"
            onClick={() => popoverOpen.value = false}
            aria-label="Close share panel"
            data-tip="Close"
            data-tip-align="right"
          >
            <i class="fa fa-times" aria-hidden="true"></i>
          </button>
          {liveSession.value && (
            <div class="share-live-row">
              <p
                class="text-xs font-bold"
                style={{ color: "var(--color-text)" }}
              >
                <span class="live-badge__dot" aria-hidden="true" />{" "}
                Live room link
              </p>
              <p
                class="text-xs"
                style={{ color: "var(--color-text-secondary)" }}
              >
                Real-time — anyone with it joins this session (open ~24h after
                the last activity).
              </p>
              <div class="flex gap-2">
                <input
                  type="text"
                  value={liveRoomUrl()}
                  readonly
                  class="min-w-0 flex-1 px-2 py-1 font-mono text-xs share-url-input"
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                />
                <button
                  type="button"
                  onClick={async () => {
                    const url = liveRoomUrl();
                    const shared = await tryNativeShare(
                      url,
                      "Come join my live ProMapper room — we'll map it out together.",
                    );
                    if (!shared) copyToClipboard(url);
                  }}
                  class="min-h-9 px-3 py-1 text-xs font-bold share-copy-btn"
                  data-tip="Copy live link"
                >
                  <i class="fa fa-copy" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    qrTargetUrl.value = liveRoomUrl();
                    qrModalBadge.value = "SPECTATOR PASS";
                    qrModalTitle.value = "Scan to Join Live Session";
                    qrModalSubtitle.value =
                      "Audience & non-contributors can watch the live map and transcript on their phones.";
                    qrModalOpen.value = true;
                    popoverOpen.value = false;
                  }}
                  class="min-h-9 px-3 py-1 text-xs font-bold share-copy-btn"
                  data-tip="Show Spectator QR for projector or screen"
                  aria-label="Show Spectator QR"
                >
                  <i class="fa fa-qrcode" aria-hidden="true"></i>
                </button>
              </div>
            </div>
          )}

          {
            /* The live room goes FIRST when you're not already in one. It's
              the half of this button nobody can guess, and it used to sit
              under the link plumbing where it read as an afterthought. */
          }
          {!liveSession.value && (
            <div class="share-golive-row">
              <button
                type="button"
                class="share-golive-btn"
                onClick={startMeeting}
                disabled={liveStarting.value}
              >
                <i
                  class={`fa ${
                    liveStarting.value
                      ? "fa-spinner fa-spin"
                      : "fa-tower-broadcast"
                  }`}
                  aria-hidden="true"
                >
                </i>
                <span>
                  {liveStarting.value ? "Starting…" : "Start a live room"}
                </span>
              </button>
              <p
                class="text-xs"
                style={{ color: "var(--color-text-secondary)" }}
              >
                Everyone talks, edits, and watches the map fill in together.
              </p>
            </div>
          )}

          <p class="text-xs font-bold" style={{ color: "var(--color-text)" }}>
            {share.value.mode === "public-url"
              ? "Or send a link"
              : share.value.mode === "server-share"
              ? "Or send a link"
              : "Saved on this device"}
            {liveSession.value ? " (snapshot)" : ""}
          </p>

          {isLocalOnly && (
            <p class="text-xs" style={{ color: "var(--color-text-secondary)" }}>
              Couldn't reach the share server — this link only works in this
              browser for now. Try again later for a portable one.
            </p>
          )}

          {!isLocalOnly && (
            <div class="flex gap-2">
              <input
                type="text"
                value={share.value.url}
                readonly
                class="min-w-0 flex-1 px-2 py-1 font-mono text-xs share-url-input"
                onClick={(e) => (e.target as HTMLInputElement).select()}
              />
              <button
                onClick={handleCopyUrl}
                class="min-h-9 px-3 py-1 text-xs font-bold share-copy-btn"
                data-tip="Copy link"
              >
                <i class="fa fa-copy" aria-hidden="true"></i>
              </button>
            </div>
          )}

          {!isLocalOnly && (
            <button
              type="button"
              onClick={handleQr}
              disabled={qrGenerating.value}
              class="min-h-9 w-full px-3 py-1 text-xs font-bold share-copy-btn"
              data-tip="Put it on a screen — phones scan straight to the map"
            >
              <i
                class={`fa ${
                  qrGenerating.value ? "fa-spinner fa-spin" : "fa-qrcode"
                }`}
                aria-hidden="true"
              >
              </i>{" "}
              QR this map
            </button>
          )}

          {remaining !== null && remaining > 0 && (
            <p
              class="text-xs font-semibold"
              style={{ color: "var(--accent-ink)" }}
            >
              Expires in {remaining} day{remaining !== 1 ? "s" : ""}
            </p>
          )}
        </div>
      )}

      {!canShare.value && (
        <p
          class="text-xs text-center"
          style={{ color: "var(--color-text-secondary)" }}
        >
          Add a conversation to enable sharing
        </p>
      )}

      <ChonkyQrModal
        open={qrModalOpen.value}
        onClose={() => qrModalOpen.value = false}
        url={qrTargetUrl.value}
        title={qrModalTitle.value || "Scan to Open"}
        subtitle={qrModalSubtitle.value}
        badge={qrModalBadge.value}
        roomCode={liveSession.value?.roomId}
      />
    </div>
  );
}
