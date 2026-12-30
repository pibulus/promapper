/**
 * Home Island - Main Layout with Conditional Visibility
 *
 * Shows upload panel + sidebar when NO data
 * Shows only dashboard when data exists
 */

import { IS_BROWSER } from "$fresh/runtime.ts";
import type { ComponentType } from "preact";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import {
  canUndo,
  type ConversationData,
  conversationData,
  historyDrawerOpen,
  openStoredConversation,
  undoLastMutation,
} from "@signals/conversationStore.ts";
import {
  deleteConversation,
  flushPendingSave,
  getActiveConversationId,
  getAllConversations,
  saveConversation,
} from "../core/storage/localStorage.ts";
import { sweepOrphanSnapshots } from "@core/storage/exportSnapshots.ts";
import { sweepOrphans } from "@core/storage/recordingsDB.ts";
import { recoverUnfinishedTake } from "@utils/takeRecovery.ts";
import { saveAudioBackup } from "@utils/downloadBackup.ts";
import {
  listLiveSegments,
  type LiveSegment,
  removeLiveSegment,
  saveLiveSegment,
} from "@core/storage/liveSegmentJournal.ts";
import {
  clearTake,
  liveTakeIds,
  readJournal,
  startJournal,
  type TakeJournal,
} from "@core/storage/takeJournal.ts";
import { sweepOrphanTints } from "@utils/actionTags.ts";
import { showActionToast, showToast } from "@utils/toast.ts";
import {
  liveSession,
  startLiveMode,
  stopLiveMode,
} from "@signals/liveSessionStore.ts";
import {
  chatMessages,
  connectedRoomId,
  liveSyncStatus,
  partyConnected,
  unreadChatCount,
} from "@signals/partyConnectionStore.ts";
import { getLocalIdentity, remoteUsers } from "@signals/presenceStore.ts";
import TactileLoader from "../components/TactileLoader.tsx";
import {
  flushLiveAnalysis,
  noteLiveChunk,
  resetLiveAnalysis,
} from "@signals/liveAnalysis.ts";
import { processingConversation } from "@signals/conversationStore.ts";
import { ensureApiSession } from "@utils/apiAuth.ts";
import {
  soundBloom,
  soundChime,
  soundPortal,
  soundTick,
} from "@utils/sound.ts";
import { formatTime, useRecorder } from "@utils/useRecorder.ts";
import { audioExtForMime } from "@utils/download.ts";
import {
  captureModeSignal,
  expectedSpeakersSignal,
  shouldPreferDiarization,
} from "@signals/recorderSettingsStore.ts";
import UploadIsland from "./UploadIsland.tsx";
import ThemeSwitcher from "./ThemeSwitcher.tsx";
import SoundToggle from "./SoundToggle.tsx";
import PorchTable from "../components/PorchTable.tsx";
import PorchHistoryPanel from "../components/PorchHistoryPanel.tsx";
import {
  isSupporterSignal,
  openSupporterModal,
  supporterModalOpen,
} from "@signals/supporterStore.ts";
import { bootstrapSupporterOnLoad } from "@utils/supporterBootstrap.ts";
import AuthModalIsland from "./AuthModalIsland.tsx";
import { isSpanish, type Locale, t } from "@utils/i18n.ts";

type LiveSyncModule = typeof import("@signals/liveSync.ts");
type PartyServiceModule = typeof import("@signals/partyService.ts");

// Module-level caches for lazy islands & live-room transport so reopening a
// drawer/modal or switching rooms is instantaneous with zero flash. Never
// populated during SSR (IS_BROWSER-gated).
const lazyComponentCache = new Map<string, ComponentType<any>>();
const lazyComponentPending = new Map<string, Promise<ComponentType<any>>>();

function useLazyComponent<C extends ComponentType<any>>(
  cacheKey: string,
  shouldLoad: boolean,
  loader: () => Promise<{ default: C }>,
): C | null {
  const comp = useSignal<C | null>(
    IS_BROWSER
      ? ((lazyComponentCache.get(cacheKey) as C | undefined) ?? null)
      : null,
  );

  useEffect(() => {
    if (!IS_BROWSER || !shouldLoad) return;
    const cached = lazyComponentCache.get(cacheKey) as C | undefined;
    if (cached) {
      if (comp.value !== cached) comp.value = cached;
      return;
    }

    let cancelled = false;
    let pending = lazyComponentPending.get(cacheKey);
    if (!pending) {
      pending = loader()
        .then((mod) => {
          lazyComponentCache.set(cacheKey, mod.default);
          lazyComponentPending.delete(cacheKey);
          return mod.default;
        })
        .catch((err) => {
          lazyComponentPending.delete(cacheKey);
          throw err;
        });
      lazyComponentPending.set(cacheKey, pending);
    }

    pending
      .then((resolved) => {
        if (!cancelled) {
          comp.value = resolved as C;
        }
      })
      .catch((err) => {
        console.error(`Failed to lazy-load ${cacheKey}:`, err);
      });

    return () => {
      cancelled = true;
    };
  }, [cacheKey, shouldLoad]);

  return comp.value;
}

let cachedLiveSync: LiveSyncModule | null = null;
function loadLiveSync(): Promise<LiveSyncModule> {
  if (cachedLiveSync) return Promise.resolve(cachedLiveSync);
  return import("../signals/liveSync.ts").then((mod) => {
    cachedLiveSync = mod;
    return mod;
  });
}

let cachedPartyService: PartyServiceModule | null = null;
function loadPartyService(): Promise<PartyServiceModule> {
  if (cachedPartyService) return Promise.resolve(cachedPartyService);
  return import("../signals/partyService.ts").then((mod) => {
    cachedPartyService = mod;
    return mod;
  });
}

const SILENCE_FLUSH_MS = 1_800;
const MIN_CHUNK_MS = 10_200;
const MAX_CHUNK_MS = 16_000;
/** When more than this many segments wait, pause recording and let the person
 * save a backup. Never discard speech to keep a meeting running. */
const MAX_PENDING_CHUNKS = 20;
/** RMS amplitude threshold — values below this are treated as silence.
 *  Typical speech lands between 0.02–0.20 at comfortable mic distance.
 *  0.008 is generous to catch quiet/soft speakers. */
const SPEAKING_THRESHOLD = 0.008;

export interface HomeIslandProps {
  lang?: Locale;
}

export default function HomeIsland({ lang }: HomeIslandProps = {}) {
  // Per-instance UI state. These MUST be useSignal (not module-level signal())
  // — module scope is shared across concurrent SSR requests, so one visitor's
  // in-flight state would render into another visitor's HTML.
  const drawerOpen = useSignal(false);
  const voiceDrawerOpen = useSignal(false);
  const shortcutsOpen = useSignal(false);
  const brewNoteIndex = useSignal(0);
  // Front-page tab ("new" = capture studio, "history" = saved maps inline)
  const porchTab = useSignal<"new" | "history">("new");
  // Saved map count for porch badge + history discoverability
  const savedCount = useSignal(0);
  const hasHistory = useSignal(false);

  // Plain consts for hook dependency arrays — ternaries/optional chains
  // inside a deps array trip deno lint's react-rules-of-hooks CFG and mark
  // every later hook "conditional".
  const liveRoomId = liveSession.value?.roomId;
  const livePartyHost = liveSession.value?.partyHost;
  const hasConversation = Boolean(conversationData.value);
  const isProcessingConversation = Boolean(processingConversation.value);
  const shouldLoadDashboard = hasConversation || isProcessingConversation;
  const isLiveRoom = Boolean(liveRoomId);
  const isDrawerOpen = drawerOpen.value;
  const isSupporterOpen = supporterModalOpen.value;
  const isHistoryOpen = historyDrawerOpen.value;
  const isShortcutsOpen = shortcutsOpen.value;

  // Lazy-load heavy child islands only when their UI is actually needed,
  // keeping empty `/` Porch first-paint JS slim and fast.
  const DashboardIsland = useLazyComponent(
    "DashboardIsland",
    shouldLoadDashboard,
    () => import("./DashboardIsland.tsx"),
  );
  const MarkdownMakerDrawer = useLazyComponent(
    "MarkdownMakerDrawer",
    isDrawerOpen,
    () => import("./MarkdownMakerDrawer.tsx"),
  );
  const SupporterModal = useLazyComponent(
    "SupporterModal",
    isSupporterOpen,
    () => import("./SupporterModal.tsx"),
  );
  const MobileHistoryMenu = useLazyComponent(
    "MobileHistoryMenu",
    isHistoryOpen,
    () => import("./MobileHistoryMenu.tsx"),
  );
  const ShareButton = useLazyComponent(
    "ShareButton",
    hasConversation,
    () => import("./ShareButton.tsx"),
  );
  const AudioRecorder = useLazyComponent(
    "AudioRecorder",
    hasConversation,
    () => import("./AudioRecorder.tsx"),
  );
  const VoicePanel = useLazyComponent(
    "VoicePanel",
    isLiveRoom,
    () => import("./VoicePanel.tsx"),
  );
  const ShortcutsModal = useLazyComponent(
    "ShortcutsModal",
    isShortcutsOpen,
    () => import("../components/ShortcutsModal.tsx"),
  );
  const ChatPanel = useLazyComponent(
    "ChatPanel",
    isLiveRoom,
    () => import("../components/ChatPanel.tsx"),
  );

  // Run supporter/passport boot (local state, #phrase=/?pass=/?passport=
  // redemption, remote stamps, Square ?checkout= polling) without importing
  // SupporterModal or softstack-passport on initial Porch load.
  useEffect(() => {
    if (!IS_BROWSER) return;
    bootstrapSupporterOnLoad();
  }, []);

  // Auto-start live mode if arriving via /live/:roomId link
  useEffect(() => {
    if (!IS_BROWSER) return;
    const preset = (globalThis as unknown as {
      __LIVE_ROOM__?: { roomId: string; partyHost: string };
    })
      .__LIVE_ROOM__;
    if (preset?.roomId && preset?.partyHost && !liveSession.value) {
      // Arrived via a /live/:roomId link — a guest, not the host.
      startLiveMode(preset.roomId, preset.partyHost, false);
      // Load the shared conversation from the PartyKit room
      conversationData.value = null; // will be set by live sync onInit
    }
  }, []);

  // Page-load housekeeping. "/" never auto-restores — it always starts on the
  // porch — so a board opens only when asked for by name: /?open=<id> is how
  // the example door (/example → DemoSeedIsland) lands on its board.
  useEffect(() => {
    const conversationIds = Object.keys(getAllConversations());
    savedCount.value = conversationIds.length;
    hasHistory.value = conversationIds.length > 0;

    const url = new URL(window.location.href);
    const openId = url.searchParams.get("open");
    const freshOpen = url.searchParams.get("fresh") === "1";
    if (openId) {
      url.searchParams.delete("open");
      url.searchParams.delete("fresh");
      window.history.replaceState(
        window.history.state,
        "",
        url.pathname + url.search + url.hash,
      );
      if (!liveSession.value) {
        openStoredConversation(openId, { resetOptionalModules: freshOpen });
      }
    }

    // Import link handling: #import= or ?import= (e.g. from StageType thermal receipt)
    const importParam = url.searchParams.get("import") ||
      (window.location.hash.startsWith("#import=")
        ? window.location.hash.slice(8)
        : null);
    if (importParam && !liveSession.value) {
      try {
        const rawJson = decodeURIComponent(escape(atob(importParam)));
        const imported = JSON.parse(rawJson);
        if (imported?.transcript) {
          const id = crypto.randomUUID();
          const title = imported.title || "StageType Session";
          const newConv: ConversationData = {
            conversation: {
              id,
              title,
              source: "import",
              transcript: imported.transcript,
              created_at: imported.timestamp || new Date().toISOString(),
            },
            transcript: {
              text: imported.transcript,
              speakers: Array.isArray(imported.speakers)
                ? imported.speakers
                : [],
            },
            nodes: [],
            edges: [],
            actionItems: [],
            statusUpdates: [],
            summary: "",
          };
          conversationData.value = newConv;
          saveConversation(newConv);
          showToast(`Imported "${title}" into ProMapper!`, "success", 4000);
        }
      } catch (e) {
        console.warn("Failed to parse import payload:", e);
      }
      url.searchParams.delete("import");
      const cleanHash = window.location.hash.startsWith("#import=")
        ? ""
        : window.location.hash;
      window.history.replaceState(
        window.history.state,
        "",
        url.pathname + (url.search ? url.search : "") + cleanHash,
      );
    }

    // Orphan sweeps, once per page load. Both were strays: the takes sweep
    // lived in AudioRecorder, which only mounts once a conversation is OPEN —
    // so deleting from the drawer and closing the tab never swept anything —
    // and the snapshot sweep had no production caller at all, a garbage
    // collector that was written, tested and never wired up. Tints joined
    // them. Each refuses an empty live set, so a corrupt store sweeps nothing.
    const liveIds = new Set(conversationIds);
    sweepOrphans(conversationIds).catch(() => {/* best-effort */});
    sweepOrphanSnapshots(liveIds);
    sweepOrphanTints(liveIds);
    // A take cut short last time comes back — unless this load is a guest
    // arriving in a live room, where the home table isn't in reach.
    if (!liveSession.value) void recoverUnfinishedTake();
  }, []);

  // Keep saved-map count fresh whenever returning to the Porch from a board
  useEffect(() => {
    if (!IS_BROWSER) return;
    if (!conversationData.value) {
      const count = Object.keys(getAllConversations()).length;
      savedCount.value = count;
      hasHistory.value = count > 0;
    }
  }, [conversationData.value]);

  // Cmd/Ctrl+Z → undo the last destructive map/action-item mutation. Skipped
  // while typing in a field so native text-undo still works there.
  useEffect(() => {
    function onKeydown(e: KeyboardEvent) {
      const isUndo = (e.metaKey || e.ctrlKey) && !e.shiftKey &&
        e.key.toLowerCase() === "z";
      if (!isUndo) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) {
        return;
      }
      if (!canUndo()) return;
      e.preventDefault();
      if (undoLastMutation()) showToast("Undone", "info");
    }
    globalThis.addEventListener("keydown", onKeydown);
    return () => globalThis.removeEventListener("keydown", onKeydown);
  }, []);

  // ? → keyboard shortcuts cheat sheet
  useEffect(() => {
    function onKeydown(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) {
        return;
      }
      if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        shortcutsOpen.value = !shortcutsOpen.value;
      } else if (e.key === "Escape" && voiceDrawerOpen.value) {
        // Escape closes the voice drawer (parity with backdrop tap).
        voiceDrawerOpen.value = false;
      }
    }
    globalThis.addEventListener("keydown", onKeydown);
    return () => globalThis.removeEventListener("keydown", onKeydown);
  }, []);

  // Hero heading entrance is CSS-only (.mapper-hero-line / mapperLineIn in
  // styles.css) — full text is server-rendered immediately, no JS retype.
  // Dashboard card entrance is also CSS-only (.dashboard-grid.is-entering in
  // DashboardIsland.tsx + styles.css) — zero FOUC, honors prefers-reduced-motion,
  // and leaves no permanent inline transform on .board-cell (which broke WebKit
  // 3D FlipCards on iPad/iPhone).

  // ═══════════════════════════════════════════════════════════════
  // LIVE MODE — activates on the current dashboard
  // ═══════════════════════════════════════════════════════════════

  const session = liveSession.value;
  const connected = session
    ? (partyConnected.value && connectedRoomId.value === session.roomId)
    : false;
  const users = remoteUsers.value;
  const seenUsers = useRef<typeof users | null>(null);
  const chatOpen = useSignal(false);

  const connectionFailed = useSignal(false);

  useEffect(() => {
    if (!session) {
      connectionFailed.value = false;
      return;
    }
    if (connected) {
      connectionFailed.value = false;
      return;
    }
    const timer = setTimeout(() => {
      if (!connected) {
        connectionFailed.value = true;
        showToast(
          "Connection is taking longer than expected. Still retrying...",
          "warning",
        );
      }
    }, 10000);
    return () => clearTimeout(timer);
  }, [liveRoomId, connected]);

  // Live recording — shared hook handles MediaRecorder lifecycle.
  const liveTranscript = useSignal<
    Array<{ id: string; text: string; speakers?: string[] }>
  >([]);
  const pendingLiveCount = useSignal(0);
  const liveJournalUnsafe = useSignal(false);

  const {
    isRecording,
    recordingTime,
    isProcessing,
    hasSystemAudio,
    streamRef,
    chunksRef,
    startRecording: _startRecording,
    stopRecording: _stopRecording,
    rotateRecording,
    cleanup: _cleanupRecorder,
  } = useRecorder({
    captureMode: captureModeSignal.value,
    audioBitsPerSecond: 40_000,
    // No sampleRate/channelCount — iOS rejects those constraints with
    // OverconstrainedError on some devices. The transcription model handles
    // whatever rate the browser gives us.
    audioConstraints: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    timesliceMs: 500,
    // "" trailing fallback = let the browser pick if neither type is supported.
    mimeTypes: ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", ""],
    onBeforeStart: ensureApiSession,
    onTakeStart: (recorder) => {
      if (rawJournalRef.current) {
        closedRawJournalsRef.current.push(rawJournalRef.current);
      }
      const owner = recordingRoomRef.current;
      rawJournalRef.current = owner
        ? startJournal(recorder, {
          roomId: owner.roomId,
          conversationId: owner.conversationId,
        }, () => {
          liveJournalUnsafe.value = true;
          showToast(
            "Live audio isn't backed up on this device. Keep this tab open or stop and save it.",
            "warning",
            7000,
          );
        })
        : null;
    },
    onStop: async (blob) => {
      const journal = rawJournalRef.current;
      rawJournalRef.current = null;
      await queueLiveBlob(blob, journal);
      await drainPending();
    },
    // Let the hook surface mic failures — silentMicError:true left the live
    // record button doing nothing on failure, with no explanation at all.
    silentMicError: false,
  });

  // Silence-aware refs (HomeIsland-specific)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const silenceMonitorRef = useRef<number | null>(null);
  const lastSpeechRef = useRef<number>(0);
  const chunkStartRef = useRef<number>(0);
  // The in-flight chunk request, or null. Serialises sends — see sendChunk.
  const chunkInFlightRef = useRef<Promise<void> | null>(null);
  // Complete recordings awaiting upload (oldest first) — the retry queue.
  const pendingChunksRef = useRef<LiveSegment[]>([]);
  const recordingRoomRef = useRef<
    { roomId: string; conversationId: string } | null
  >(null);
  const rawJournalRef = useRef<TakeJournal | null>(null);
  const closedRawJournalsRef = useRef<TakeJournal[]>([]);
  // "We already said the allowance is out" — one toast per session, not one
  // per rejected chunk.
  const chunkLimitNotified = useRef(false);

  // Belt: recording is live-session-gated today, and the session effect's
  // cleanup stops it on unmount — but if a record path ever appears outside
  // a session, don't strand the silence monitor + its AudioContext.
  useEffect(() => () => {
    if (silenceMonitorRef.current) clearInterval(silenceMonitorRef.current);
    audioCtxRef.current?.close().catch(() => {});
  }, []);

  // Start/stop PartyKit live sync when liveSession changes
  useEffect(() => {
    if (!session) {
      cachedLiveSync?.stopLiveSync();
      return;
    }
    let cancelled = false;
    let started = false;
    // A live room never sets isViewingShared. That flag means one thing now —
    // a read-only /shared/<id> snapshot — and SharedConversationLoader owns it.
    // Everyone in a room keeps their own copy of the map, host and guest alike:
    // you were IN the meeting, so it's yours, and it saves as you go rather
    // than only if you leave by the right door. (It cost the host their
    // autosave and board layout for the whole session, and handed guests a
    // copy or not depending on how they closed the tab.)
    void loadLiveSync().then((liveSync) => {
      if (cancelled) return;
      started = true;
      liveSync.startLiveSync({
        host: session.partyHost,
        roomId: session.roomId,
        avatar: getLocalIdentity(),
      }, {
        onInit: () => {
          const recover = async () => {
            if (liveSession.value?.roomId !== session.roomId) return;
            const [segments, raw, activeIds] = await Promise.all([
              listLiveSegments(session.roomId),
              readJournal(),
              liveTakeIds(),
            ]);
            for (const take of raw.ready) {
              if (
                take.meta.roomId !== session.roomId ||
                activeIds.has(take.meta.takeId)
              ) continue;
              const segment: LiveSegment = {
                id: take.meta.takeId,
                roomId: session.roomId,
                conversationId: take.meta.conversationId ?? "",
                createdAt: Date.parse(take.meta.startedAt) || Date.now(),
                audio: take.blob,
              };
              if (!segments.some((item) => item.id === segment.id)) {
                segments.push(segment);
              }
              if (await saveLiveSegment(segment)) {
                await clearTake(take.meta.takeId);
              }
            }
            const known = new Set(pendingChunksRef.current.map((s) => s.id));
            pendingChunksRef.current.push(
              ...segments.filter((s) => !known.has(s.id)),
            );
            pendingChunksRef.current.sort((a, b) => a.createdAt - b.createdAt);
            pendingLiveCount.value = pendingChunksRef.current.length;
            if (pendingChunksRef.current.length) void sendChunk();
          };
          void recover();
          // A tab just closed can still appear in Web Locks for a beat. Check
          // once more after the browser releases it, without needing a reload.
          setTimeout(() => void recover(), 1500);
        },
        onRoomExpired: () => {
          // Without this the socket retried forever against a dead room and the
          // header sat on "Reconnecting…" until the tab closed.
          showToast(
            "This live room has expired — you're back to solo editing",
            "warning",
          );
          stopLiveMode();
        },
        onChat: () => {
          // liveSync already appended the message; we just track unread while
          // the panel is closed (own echoes land with it open, so they don't
          // inflate the badge).
          if (!chatOpen.value) unreadChatCount.value++;
        },
        onTranscriptChunk: (chunk) => {
          liveTranscript.value = [
            ...liveTranscript.value,
            {
              id: chunk.chunkId,
              text: chunk.text,
              speakers: chunk.speakers,
            },
          ].slice(-20);
        },
      });
      soundPortal();
    }).catch((err) => {
      console.error("Failed to load live sync:", err);
    });
    return () => {
      cancelled = true;
      if (started) cachedLiveSync?.stopLiveSync();
      // A guest's copy saves as they go (see the note above — saving only on a
      // clean exit handed people a copy or not depending on how they closed the
      // tab). But "saved reliably" and "wanted" are different things: this is
      // somebody else's meeting landing in your drawer next to your own
      // projects, unasked for, on your storage.
      //
      // So keep the reliable default and make the exit ACTIONABLE. Doing
      // nothing keeps the map — the safe direction for something you sat
      // through and may have contributed to — and one tap removes it for the
      // guest who never wanted it. The earlier design had this backwards:
      // its default was "evaporate", so closing the tab silently binned a
      // meeting you attended.
      if (!session.isHost && conversationData.value) {
        const guestCopyId = getActiveConversationId();
        showActionToast(
          "That map is yours too — it's in your history",
          "Remove",
          () => {
            if (!guestCopyId) return;
            const { ok } = deleteConversation(guestCopyId);
            if (!ok) {
              showToast(
                "Couldn't remove that one — try the history drawer",
                "warning",
              );
              return;
            }
            // Leaving a deleted record on screen is worse than an empty desk.
            conversationData.value = null;
            showToast("Removed from your history", "info");
          },
        );
      }
      if (isRecording.value) stopRecording();
      // Drop the analysis buffer with the session (an already in-flight
      // round still lands — it's the host's own conversation).
      resetLiveAnalysis();
    };
  }, [liveRoomId, livePartyHost]);

  // Join/leave toasts. Keep the previous roster (not just ids) so leavers get
  // named too — "Someone left" while everyone's avatar is right there read
  // like the app wasn't paying attention.
  useEffect(() => {
    if (!session) return;
    const current = new Set(users.map((u) => u.id));
    if (seenUsers.current === null) {
      seenUsers.current = users;
      return;
    }
    const previousIds = new Set(seenUsers.current.map((u) => u.id));
    for (const u of users) {
      if (!previousIds.has(u.id)) {
        showToast(`${u.alias || u.avatar} joined`, "info");
        soundChime();
      }
    }
    for (const u of seenUsers.current) {
      if (!current.has(u.id)) {
        showToast(`${u.alias || u.avatar} left`, "info");
      }
    }
    seenUsers.current = users;
  }, [users]);

  // Wrapped startRecording — hooks silence detection onto the shared stream.
  async function startRecording() {
    // Undelivered audio belongs to the room it was spoken in. The ref outlives
    // a session (Go Live → leave → Go Live again never remounts this island),
    // so a failing endpoint could hand the NEXT room the previous meeting's
    // words. Cost of clearing here: a stop/start inside one meeting drops
    // chunks that were already failing to send.
    pendingChunksRef.current = pendingChunksRef.current.filter((segment) =>
      segment.roomId === liveSession.value?.roomId
    );
    pendingLiveCount.value = pendingChunksRef.current.length;
    recordingRoomRef.current = liveSession.value && conversationData.value
      ? {
        roomId: liveSession.value.roomId,
        conversationId: conversationData.value.conversation.id,
      }
      : null;
    await _startRecording(captureModeSignal.value);
    // If recording didn't actually start (cancelled, permission denied), bail.
    if (!isRecording.value || !streamRef.current) {
      recordingRoomRef.current = null;
      return;
    }

    // Set up silence detection on the hook's stream. If any of this throws
    // (context cap reached, stream already ended), fall back to a plain
    // max-interval flush — without SOME monitor, chunks would never leave the
    // buffer until the user hits stop.
    chunkStartRef.current = Date.now();
    lastSpeechRef.current = Date.now();
    try {
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      if (audioCtx.state === "suspended") {
        await audioCtx.resume();
      }
      if (!isRecording.value) {
        audioCtx.close().catch(() => {});
        audioCtxRef.current = null;
        return;
      }
      const source = audioCtx.createMediaStreamSource(streamRef.current);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      analyserRef.current = analyser;

      // Poll audio levels — time-domain RMS for speech energy detection
      silenceMonitorRef.current = setInterval(() => {
        if (!analyserRef.current) return;
        const bufferLength = analyserRef.current.fftSize;
        const data = new Uint8Array(bufferLength);
        analyserRef.current.getByteTimeDomainData(data);

        let sumSquares = 0;
        for (let i = 0; i < bufferLength; i++) {
          const normalized = (data[i] - 128) / 128;
          sumSquares += normalized * normalized;
        }
        const rms = Math.sqrt(sumSquares / bufferLength);
        const now = Date.now();
        const chunkAge = now - chunkStartRef.current;

        if (rms > SPEAKING_THRESHOLD) lastSpeechRef.current = now;
        const silenceDuration = now - lastSpeechRef.current;

        if (
          chunksRef.current.length > 0 &&
          ((chunkAge >= MIN_CHUNK_MS && silenceDuration > SILENCE_FLUSH_MS) ||
            chunkAge >= MAX_CHUNK_MS)
        ) {
          sendChunk();
          chunkStartRef.current = now;
          // Latch the silence too. Without this, silenceDuration keeps
          // growing through a quiet room: each new 500ms blob re-satisfies
          // the condition on the very next 200ms tick, so a pause billed a
          // transcription request roughly twice a second. Thirty seconds of
          // quiet was enough to hit the 60/min rate limit on its own.
          lastSpeechRef.current = now;
        }
      }, 200) as unknown as number;
    } catch (err) {
      console.error("Silence detection unavailable, using timed flush:", err);
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      analyserRef.current = null;
      // Degraded mode: flush on a fixed cadence instead of on silence.
      silenceMonitorRef.current = setInterval(() => {
        if (chunksRef.current.length > 0) {
          sendChunk();
          chunkStartRef.current = Date.now();
        }
      }, MAX_CHUNK_MS) as unknown as number;
    }

    showToast("Recording — live transcript starting…", "info");
  }

  /**
   * Flush the live audio to the transcription endpoint.
   *
   * ONE request at a time. The silence monitor ticks every 200ms, so without
   * a latch a single slow transcription turn had a dozen more requests piling
   * up behind it — and since each response was applied on arrival, a slow
   * chunk could land its text AFTER a later, faster one and scramble the
   * transcript. Serialising fixes the storm and the ordering together.
   *
   * Returns the in-flight promise when one exists, so stopRecording can wait
   * it out instead of silently no-oping on the meeting's last words.
   */
  function sendChunk(): Promise<void> {
    if (chunkInFlightRef.current) return chunkInFlightRef.current;
    const p = flushPending().finally(() => {
      chunkInFlightRef.current = null;
    });
    chunkInFlightRef.current = p;
    return p;
  }

  /**
   * Rotate the recorder into a complete file, then drain the queue oldest
   * first — stopping at the first failure so nothing jumps the line and
   * nothing is dropped.
   *
   * Retry used to mean splicing raw chunks back into the recorder's shared
   * buffer, which was both fragile (useRecorder swaps that array on
   * start/stop, so a late failure could bleed one session's audio into the
   * next) and pointless (the fragments were undecodable anyway). A rotation
   * hands back a self-contained file, so a retry is just: POST it again.
   */
  async function flushPending() {
    const blob = await rotateRecording();
    const rawJournal = closedRawJournalsRef.current.shift();
    await queueLiveBlob(blob, rawJournal);
    await drainPending();
  }

  async function queueLiveBlob(
    blob: Blob | null,
    rawJournal?: TakeJournal | null,
  ) {
    const owner = recordingRoomRef.current;
    if (blob && blob.size > 0 && owner) {
      await rawJournal?.whenFlushed();
      const segment: LiveSegment = {
        id: rawJournal?.takeId ?? crypto.randomUUID(),
        roomId: owner.roomId,
        conversationId: owner.conversationId,
        createdAt: Date.now(),
        audio: blob,
      };
      pendingChunksRef.current.push(segment);
      pendingLiveCount.value = pendingChunksRef.current.length;
      if (!await saveLiveSegment(segment)) {
        liveJournalUnsafe.value = true;
        showToast(
          "Live audio isn't backed up on this device. Keep this tab open or stop and save it.",
          "warning",
          7000,
        );
      } else if (rawJournal) {
        await clearTake(rawJournal.takeId);
      }
    } else if (rawJournal) {
      await rawJournal.whenFlushed();
      await clearTake(rawJournal.takeId);
    }
  }

  async function drainPending() {
    while (pendingChunksRef.current.length > 0) {
      const ok = await deliverChunk(pendingChunksRef.current[0]);
      if (!ok) break;
      pendingChunksRef.current.shift();
      pendingLiveCount.value = pendingChunksRef.current.length;
      if (pendingChunksRef.current.length === 0) {
        liveJournalUnsafe.value = false;
      }
    }

    // Pause one slot before MAX_PENDING_CHUNKS while recording so the final
    // stopRecording() tail lands cleanly at <= MAX_PENDING_CHUNKS instead of
    // overshooting to MAX_PENDING_CHUNKS + 1. Clear the silence monitor
    // immediately so no extra rotation queues before stopRecording() runs.
    if (
      pendingChunksRef.current.length >= MAX_PENDING_CHUNKS - 1 &&
      isRecording.value
    ) {
      if (silenceMonitorRef.current) {
        clearInterval(silenceMonitorRef.current);
        silenceMonitorRef.current = null;
      }
      showToast(
        "The room isn't saving speech right now. Recording has paused; your audio is kept here for retry.",
        "warning",
        7000,
      );
      setTimeout(() => void stopRecording(), 0);
    }
  }

  /** POST one complete recording. Returns false if it should be retried. */
  async function deliverChunk(segment: LiveSegment): Promise<boolean> {
    if (liveSession.value?.roomId !== segment.roomId) return false;
    isProcessing.value = true;
    try {
      let text = segment.text ?? "";
      let speakers = segment.speakers ?? [];
      if (!text) {
        const blob = segment.audio;
        // Name the file to match the actual codec. iOS records audio/mp4, not
        // webm — a mismatched extension makes the server's format inference
        // fragile if the Content-Type is ever lost in transit.
        const ext = audioExtForMime(blob.type);
        const form = new FormData();
        form.append("audio", blob, `chunk.${ext}`);
        const speakerCount = expectedSpeakersSignal.value;
        form.append("speakerCount", speakerCount);
        const hadSystemAudio = isRecording.value
          ? hasSystemAudio.value
          : captureModeSignal.value === "mic+system";
        const wantsDiarize = shouldPreferDiarization(
          hadSystemAudio,
          speakerCount,
        );
        const chunkUrl = wantsDiarize
          ? "/api/live/chunk?diarize=1"
          : "/api/live/chunk";
        const res = await fetch(chunkUrl, {
          method: "POST",
          body: form,
        });
        if (!res.ok) {
          // A non-OK response is a lost chunk too — this branch didn't exist,
          // so a 429 or a 500 dropped the audio as quietly as a thrown error.
          console.error("Chunk send rejected:", res.status);
          // A rail closing mid-meeting used to be console-only: the transcript
          // simply stopped growing and nothing said why. Say it once (the chunk
          // loop fires every few seconds — a toast per chunk would be a siren),
          // in the server's own warm words.
          if (res.status === 429 && !chunkLimitNotified.current) {
            chunkLimitNotified.current = true;
            const said = await res.json().catch(() => null);
            showToast(
              typeof said?.error === "string" && said.error.trim()
                ? said.error
                : "That's a lot of listening for one day — the map keeps everything so far.",
              "warning",
              7000,
            );
          }
          return false;
        }
        // Re-arm the notice: the ref meant "once per page" rather than "once
        // per limit", so a long meeting that tripped a rail, recovered, and
        // tripped again hours later went silent the second time.
        chunkLimitNotified.current = false;
        const payload = await res.json().catch(() => null);
        text = typeof payload?.text === "string" ? payload.text : "";
        speakers = Array.isArray(payload?.speakers)
          ? payload.speakers.filter((s: unknown): s is string =>
            typeof s === "string"
          )
          : [];
        if (!text.trim()) {
          await removeLiveSegment(segment.id); // silence has no words to save
          return true;
        }
        segment.text = text;
        segment.speakers = speakers;
        if (!await saveLiveSegment(segment)) liveJournalUnsafe.value = true;
      }
      if (!liveTranscript.value.some((chunk) => chunk.id === segment.id)) {
        liveTranscript.value = [...liveTranscript.value, {
          id: segment.id,
          text,
          speakers,
        }].slice(-20);
      }
      const { sendTranscriptChunk } = await loadPartyService();
      const ack = await sendTranscriptChunk(text, speakers, segment.id);
      if (!ack.ok) {
        if (ack.reason === "transcript_limit") {
          showToast(
            "This room's transcript is full. Your latest audio is kept for recovery.",
            "warning",
            7000,
          );
        }
        return false;
      }
      await removeLiveSegment(segment.id);
      if (!ack.duplicate && liveSession.value?.roomId === segment.roomId) {
        noteLiveChunk(text, speakers);
      }
      return true;
    } catch (err) {
      console.error("Chunk send failed:", err);
      return false;
    } finally {
      isProcessing.value = false;
    }
  }

  // Wrapped stopRecording — tears down silence detection, then delegates to hook.
  async function stopRecording() {
    if (silenceMonitorRef.current) {
      clearInterval(silenceMonitorRef.current);
      silenceMonitorRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
      analyserRef.current = null;
    }
    // Wait out any in-flight chunk FIRST, then flush the tail. Without this
    // the new one-at-a-time latch would hand this call the in-flight promise
    // and return, leaving the meeting's last words sitting in the buffer.
    if (chunkInFlightRef.current) {
      await chunkInFlightRef.current.catch(() => {});
    }
    await _stopRecording();
    recordingRoomRef.current = null;
    // Analyze the meaningful tail without delaying the stop UX — the result
    // lands in the dashboard (and the room) when it's ready.
    void flushLiveAnalysis();
    if (liveTranscript.value.length > 0) soundBloom();
  }

  const transcript = conversationData.value?.transcript?.text || "";

  const spanish = lang ? lang === "es" : isSpanish();
  const i18n = t(spanish ? "es" : "en");
  const heroLines = i18n.heroLines;
  const homeUrl = spanish ? "/es" : "/";

  // While the first process brews, loading lives where the result will land:
  // the dashboard skeleton plus a LEDGER of stages. One rotating line read as
  // "blank screen, is anything happening?" (Pablo, 2026-08-13) — done stages
  // now stay on screen with a tick, so progress visibly ACCUMULATES. The
  // pacing is time-based (like the rotating line always was); the last stage
  // holds its pulse until the real result lands.
  const brewNotes = spanish
    ? [
      "Leyendo el texto…",
      "Buscando pendientes…",
      "Trazando el mapa de temas…",
      "Entintando lo que conecta…",
      "Acomodando la mesa…",
    ]
    : [
      "Reading it through…",
      "Pulling out the actions…",
      "Sketching the topic map…",
      "Inking what connects…",
      "Setting the table…",
    ];

  // Appending to a live map is a different story than the first brew.
  const appendNotes = spanish
    ? [
      "Escuchando de nuevo…",
      "Sumándolo al mapa…",
      "Actualizando pendientes…",
    ]
    : [
      "Listening back…",
      "Weaving it into the map…",
      "Checking off what got done…",
    ];
  const isBrewing = processingConversation.value && !conversationData.value
    ? 1
    : 0;
  const isAppending = processingConversation.value && conversationData.value
    ? 1
    : 0;
  useEffect(() => {
    if (!isBrewing && !isAppending) return;
    soundPortal();
    const notes = isBrewing ? brewNotes : appendNotes;
    brewNoteIndex.value = 0;
    const timer = setInterval(() => {
      // Hold on the final stage instead of looping back — a loop reads as
      // "stuck starting over"; a held last stage reads as "almost there".
      const nextIndex = Math.min(
        brewNoteIndex.value + 1,
        notes.length - 1,
      );
      if (brewNoteIndex.value !== nextIndex) {
        brewNoteIndex.value = nextIndex;
        soundTick();
      }
    }, 2200);
    return () => clearInterval(timer);
  }, [isBrewing, isAppending]);

  return (
    <div class="mapper-scene flex min-h-screen flex-col">
      {/* Top Bar - Brand presence */}
      <header class="app-header-glass">
        <div class="max-w-7xl mx-auto px-4 sm:px-6 w-full app-header__container">
          {conversationData.value
            ? (
              // Conversation header — wordmark (= home) · project title · actions.
              // On mobile the lockup unwraps (display:contents): wordmark +
              // icons share row one, the conversation title gets row two.
              <>
                <div class="app-header__lockup flex items-center gap-2 flex-1 min-w-0">
                  {/* ProMapper stays for branding; clicking it returns home. */}
                  <a
                    href={homeUrl}
                    class="app-header__brand"
                    data-tip={isSpanish() ? "Volver al inicio" : "Back to home"}
                    aria-label="ProMapper — back to home"
                    onClick={(e) => {
                      e.preventDefault();
                      // Leaving for home nulls the signal, which makes the
                      // autosave effect cancel the pending write — land it first.
                      flushPendingSave();
                      conversationData.value = null;
                      stopLiveMode();
                      window.history.pushState({}, "", homeUrl);
                    }}
                  >
                    ProMapper<span class="app-header__brand-dot">.</span>
                  </a>
                  <span class="app-header__divider" aria-hidden="true"></span>
                  <h1 class="app-header__title">
                    {conversationData.value.conversation.title}
                  </h1>
                </div>
                <div class="app-header__actions">
                  {
                    /* THE LOOP, IN ORDER: Add (say more) → Share (bring people
                      in) → Export (take it away). These three ARE the product,
                      so they read as one family of labelled plates — Export
                      solid because it's the payoff, the other two outlined.
                      Two of the three used to be bare ghost icons, which made
                      "you can keep adding to this" the quietest thing in the
                      bar. History stays a ghost: it's navigation, not an
                      action on the thing in front of you. */
                  }
                  {conversationData.value && AudioRecorder && (
                    <AudioRecorder
                      conversationId={conversationData.value.conversation.id ??
                        ""}
                    />
                  )}
                  {ShareButton && <ShareButton />}

                  <button
                    onClick={() => {
                      // One drawer at a time — the header stays tappable
                      // above both, so without this Export + History could
                      // stack into an inescapable sandwich on a phone.
                      if (!drawerOpen.value) historyDrawerOpen.value = false;
                      drawerOpen.value = !drawerOpen.value;
                    }}
                    class="header-export-btn"
                    data-tip={isSpanish()
                      ? "Exporta esto a un documento"
                      : "Turn this into a document"}
                    data-tip-align="right"
                    aria-label={isSpanish()
                      ? "Exportar conversación"
                      : "Export conversation"}
                  >
                    <i class="fa fa-file-export" aria-hidden="true"></i>
                    <span>{isSpanish() ? "Exportar" : "Export"}</span>
                  </button>

                  {
                    /* History moved to the FOOTER dials (Sept 15). It is
                      navigation, not an action on the thing in front of you —
                      the same reasoning that made it a ghost — and the header
                      is now exactly the loop: Add · Invite · Export. This also
                      bought the room a 320px screen needed: with History here,
                      Export was clipped 6px off the right edge of an iPhone SE
                      and History sat 34px past it entirely.
                      The PORCH header keeps its own History button: the footer
                      dials only render once a conversation exists, so on an
                      empty porch this would be the one way back to past work
                      and it must not disappear. */
                  }

                  {/* Live session controls — shown when a meeting is active */}
                  {session && (
                    <>
                      {connected
                        ? (
                          <span
                            class={`live-badge ${
                              liveSyncStatus.value === "syncing"
                                ? "live-badge--syncing"
                                : ""
                            }`}
                            title={liveSyncStatus.value === "syncing"
                              ? "Syncing edits to room…"
                              : liveSyncStatus.value === "conflict"
                              ? "Sync conflict resolved"
                              : "Map synced with room"}
                          >
                            <span aria-hidden="true" class="live-badge__dot" />
                            Live · {users.length} here
                            {liveSyncStatus.value === "syncing"
                              ? (
                                <span class="live-badge__sync-indicator">
                                  {" "}· Saving…
                                </span>
                              )
                              : null}
                          </span>
                        )
                        : connectionFailed.value
                        ? (
                          <span
                            class="live-badge--offline"
                            title="Connection is taking longer than expected. Still retrying..."
                          >
                            <span
                              aria-hidden="true"
                              class="live-badge__dot--offline"
                            />
                            Offline (Reconnecting…)
                          </span>
                        )
                        : (
                          <span class="live-status-connecting">
                            Connecting…
                          </span>
                        )}

                      {
                        /* Recording — HOST ONLY (one room, one mic: guests'
                          voices come through the room; a second open mic
                          would double-transcribe). Guests simply don't see
                          it — show, don't say. */
                      }
                      {session.isHost && (
                        <button
                          onClick={isRecording.value
                            ? stopRecording
                            : startRecording}
                          // Guard STARTING while busy, never STOPPING. This
                          // was `isProcessing && isRecording` — the exact case
                          // where the button says "Stop", so the one control
                          // that ends a meeting went dead during every chunk
                          // upload. Stop must always be reachable.
                          disabled={isProcessing.value && !isRecording.value}
                          class={`header-icon-btn${
                            isRecording.value ? " is-recording" : ""
                          }`}
                          aria-label={isRecording.value
                            ? "Stop recording"
                            : "Record meeting"}
                          data-tip={isRecording.value ? "Stop" : "Record"}
                          data-tip-align="right"
                        >
                          <i
                            class={`fa ${
                              isRecording.value ? "fa-stop" : "fa-microphone"
                            }`}
                            aria-hidden="true"
                          />
                          {isRecording.value && (
                            <span class="recording-timer">
                              {formatTime(recordingTime.value)}
                            </span>
                          )}
                        </button>
                      )}

                      {/* Voice drawer toggle */}
                      <button
                        onClick={() =>
                          voiceDrawerOpen.value = !voiceDrawerOpen.value}
                        class="header-icon-btn"
                        data-tip="Voice"
                        data-tip-align="right"
                        aria-label="Toggle voice panel"
                      >
                        <i class="fa fa-headphones" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </>
            )
            : (
              // Default porch header — wordmark only; the Porch stage owns the
              // single [New map | Saved maps] switcher so there is never a
              // duplicate button mirrored 40px below.
              <>
                <a
                  href={homeUrl}
                  class="app-header__brand"
                  onClick={(e) => {
                    if (porchTab.value === "history") {
                      e.preventDefault();
                      porchTab.value = "new";
                    }
                  }}
                >
                  ProMapper<span class="app-header__brand-dot">.</span>
                </a>
                <div class="app-header__actions" />
              </>
            )}
        </div>
      </header>

      {/* MarkdownMaker Drawer */}
      {conversationData.value && MarkdownMakerDrawer && (
        <MarkdownMakerDrawer
          isOpen={drawerOpen.value}
          onClose={() => drawerOpen.value = false}
          transcript={transcript}
          conversationId={conversationData.value.conversation.id}
        />
      )}

      {/* Voice Drawer — slide-out when live session is active */}
      {session && (
        <>
          {/* Backdrop — tap to close so the drawer is never a thumb-trap. */}
          <div
            class={`voice-drawer-backdrop${
              voiceDrawerOpen.value ? " is-open" : ""
            }`}
            aria-hidden="true"
            onClick={() => voiceDrawerOpen.value = false}
          />
          <div
            class={`voice-drawer${voiceDrawerOpen.value ? " is-open" : ""}`}
            role="dialog"
            aria-label="Voice panel"
            aria-hidden={!voiceDrawerOpen.value}
            // @ts-ignore inert is valid HTML; Preact's types lag behind
            inert={!voiceDrawerOpen.value ? true : undefined}
          >
            <button
              type="button"
              class="voice-drawer-close"
              aria-label="Close voice panel"
              onClick={() => voiceDrawerOpen.value = false}
            >
              <i class="fa fa-times" aria-hidden="true" />
            </button>
            {VoicePanel && (
              <VoicePanel
                roomId={session.roomId}
                displayName={getLocalIdentity()}
                peerDisplayNames={users
                  .filter((u) => u.avatar !== getLocalIdentity())
                  .map((u) => u.alias || u.avatar)
                  .filter(Boolean)}
              />
            )}
          </div>
        </>
      )}

      {/* Live transcript stream — appears during recording */}
      {session &&
        (liveTranscript.value.length > 0 || pendingLiveCount.value > 0 ||
          liveJournalUnsafe.value) &&
        (
          <div
            aria-live="polite"
            aria-atomic="false"
            class="live-transcript-stream"
          >
            <p class="live-transcript-title">
              ● Live transcript
            </p>
            {pendingLiveCount.value > 0 && (
              <div class="live-transcript-rescue">
                <button type="button" onClick={() => void sendChunk()}>
                  {pendingLiveCount.value}{" "}
                  segment{pendingLiveCount.value === 1 ? "" : "s"}{" "}
                  waiting · Retry
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const first = pendingChunksRef.current[0];
                    if (first) {
                      saveAudioBackup(first.audio, first.conversationId);
                    }
                  }}
                >
                  Save waiting audio
                </button>
              </div>
            )}
            {liveJournalUnsafe.value && (
              <p role="status">
                Some live audio isn't backed up on this device. Keep this tab
                open until it lands.
              </p>
            )}
            {liveTranscript.value.map((chunk, i) => (
              <p
                key={chunk.id}
                class="live-transcript-item"
                style={{
                  opacity: i < liveTranscript.value.length - 1 ? 0.6 : 1,
                }}
              >
                {chunk.text}
              </p>
            ))}
          </div>
        )}

      {
        /* Main Layout - No sidebar, centered content. flex-1 fills the space
          between the sticky header and the locked footer chrome. */
      }
      <div class="flex flex-1">
        {/* Mobile History Menu - Lazy-loaded on first open */}
        {MobileHistoryMenu && <MobileHistoryMenu />}

        {/* Content Area - Full width, centered */}
        {
          /* Dock protection (pb-36) lives on the CONTENT grid, not <main> —
            padding under the footer read as a giant dead band at page end. */
        }
        {
          /* Horizontal gutter matches header/footer exactly (px-4 sm:px-6,
            no extra lg:px-8) — .mapper-stage used to stack its OWN padding
            on top of this, so the card's edge gutter drifted to ~96px
            while header/footer chrome sat at ~24px. */
        }
        <main
          id="main-content"
          class={`app-scroll flex-1 overflow-y-auto pt-3 sm:px-6 sm:pt-4 ${
            !conversationData.value && !processingConversation.value
              ? "px-4"
              : "px-2.5"
          }`}
        >
          {
            /* THE PORCH — two screens with a membrane between them (scroll
              snap, styles.css). Screen one is hit-record-and-go on the desk;
              screen two is one finished board laid out under an aqua sky. It
              lives OUTSIDE the centred grid so the second screen's sky can
              bleed edge to edge (negative margins into <main>'s gutter — no
              100vw, so no stray horizontal scrollbar). The stage's lip is the
              second screen's own edge peeking up, so it announces itself
              without a word. Only while there's no data and nothing brewing. */
          }
          {!conversationData.value && !processingConversation.value && (
            <div class="porch">
              <section class="mapper-stage" id="porch">
                <div class="mapper-hero">
                  <div class="porch-mode-bar">
                    <div
                      class="porch-mode-tabs"
                      role="tablist"
                      aria-label={spanish ? "Modo de inicio" : "Start view"}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={porchTab.value === "new"}
                        class={`porch-mode-tab${
                          porchTab.value === "new" ? " is-active" : ""
                        }`}
                        onClick={() => {
                          porchTab.value = "new";
                        }}
                      >
                        <i class="fa fa-microphone" aria-hidden="true"></i>
                        <span>{i18n.porchTabNew}</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={porchTab.value === "history"}
                        class={`porch-mode-tab${
                          porchTab.value === "history" ? " is-active" : ""
                        }`}
                        onClick={() => {
                          porchTab.value = "history";
                        }}
                      >
                        <i class="fa fa-history" aria-hidden="true"></i>
                        <span>{i18n.porchTabHistory}</span>
                        {savedCount.value > 0 && (
                          <span class="porch-mode-tab__badge">
                            {savedCount.value}
                          </span>
                        )}
                      </button>
                    </div>
                  </div>

                  {porchTab.value === "new"
                    ? (
                      <>
                        <h1 class="mapper-hero-title">
                          {heroLines.map((line, lineIndex) => (
                            <span
                              class="mapper-hero-line"
                              key={line}
                              style={{
                                animationDelay: `${lineIndex * 140}ms`,
                              }}
                            >
                              {line}
                            </span>
                          ))}
                        </h1>
                        {
                          /* The two subtitle lines ride INTO the capture row, so
                            the mic sits on their right, level with them. */
                        }
                        <UploadIsland>
                          <p class="mapper-hero-desc">
                            {i18n.heroDesc}
                          </p>
                          <p class="mapper-hero-caption">
                            {i18n.heroCaption}
                          </p>
                        </UploadIsland>
                      </>
                    )
                    : (
                      <PorchHistoryPanel
                        spanish={spanish}
                        onStartNew={() => {
                          porchTab.value = "new";
                        }}
                        onCountChange={(count) => {
                          savedCount.value = count;
                          hasHistory.value = count > 0;
                        }}
                      />
                    )}
                </div>
                {porchTab.value === "new" && (
                  <a href="#table" class="porch-cue">
                    {i18n.porchCue}
                    <i class="fa fa-chevron-down" aria-hidden="true"></i>
                  </a>
                )}
              </section>
              {porchTab.value === "new" && (
                <PorchTable lang={spanish ? "es" : "en"} />
              )}
            </div>
          )}
          <div
            class={`max-w-7xl mx-auto grid gap-4 sm:gap-6 ${
              conversationData.value
                ? "pb-28"
                : processingConversation.value
                ? "pb-8"
                : ""
            }`}
          >
            {
              /* Dashboard — also rendered while the first process brews:
              DashboardIsland's no-data branch is the skeleton, so loading
              happens on the table where the result will land. */
            }
            {(conversationData.value || processingConversation.value) && (
              <section class="dashboard-section">
                {(isBrewing === 1 || isAppending === 1) && (
                  <div class="brew-ledger" aria-live="polite">
                    {(isBrewing ? brewNotes : appendNotes).map((note, i) =>
                      i < brewNoteIndex.value
                        ? (
                          <p key={note} class="brew-ledger__done">
                            <i class="fa fa-check" aria-hidden="true"></i>
                            {note.replace(/…$/, "")}
                          </p>
                        )
                        : i === brewNoteIndex.value
                        ? (
                          <p key={note} class="dashboard-brew-note">
                            {note}
                          </p>
                        )
                        : null
                    )}
                  </div>
                )}
                {DashboardIsland && <DashboardIsland />}
              </section>
            )}
          </div>
        </main>
      </div>

      {
        /* Locked footer chrome — a slim always-visible bar at the viewport
          bottom (sticky), full-bleed, holding the dials. */
      }
      <footer class="app-footer">
        <div class="max-w-7xl mx-auto px-4 sm:px-6 w-full app-footer__container">
          {
            /* The footer's left slot carries the PROJECT, not a copyright
              (Sept 15, Pablo's call). One element at every width: this used to
              be a phones-only title strip stacked ABOVE a separate copyright
              line, which cost the bar a whole second row on the screen with
              the least room. On the porch there is no project yet, so the
              brand line takes the slot instead.
              The h1 stays in the a11y tree (visually hidden on phones), so
              this stays aria-hidden — it is a duplicate, not the heading. */
          }
          {conversationData.value?.conversation.title
            ? (
              <button
                type="button"
                class="app-footer__brand app-footer__brand--project app-footer__switcher flex items-center gap-2 min-w-0"
                onClick={() => {
                  if (!historyDrawerOpen.value) drawerOpen.value = false;
                  historyDrawerOpen.value = !historyDrawerOpen.value;
                }}
                aria-label={isSpanish()
                  ? "Abrir mapas guardados"
                  : "Open saved maps"}
                data-tip={isSpanish()
                  ? "Cambiar de mapa (Historial)"
                  : "Switch map (History)"}
              >
                <span class="soft-kicker-pill app-footer__switcher-pill max-w-[220px] sm:max-w-[340px]">
                  <span
                    class="w-2 h-2 rounded-full shrink-0"
                    style={{ background: "var(--color-accent)" }}
                  />
                  <span class="truncate">
                    {conversationData.value.conversation.title}
                  </span>
                  <i
                    class="fa fa-chevron-down app-footer__switcher-chevron"
                    aria-hidden="true"
                  >
                  </i>
                </span>
              </button>
            )
            : (
              <span class="app-footer__brand app-footer__brand--porch flex items-center gap-2">
                <span>© 2026 ProMapper</span>
                <i class="fa fa-heart" aria-hidden="true"></i>
                <span class="app-footer__tagline">
                  {spanish ? "hecho en Melbourne" : "made in Melbourne"}
                </span>
              </span>
            )}
          {
            /* The dials are workshop tools — they appear with the dashboard.
            On the porch (no conversation yet) three mystery icons read as
            intimidation, not invitation. */
          }
          {conversationData.value && (
            <span class="app-footer__controls">
              <button
                type="button"
                class="header-icon-btn footer-history-pill"
                onClick={() => {
                  if (!historyDrawerOpen.value) drawerOpen.value = false;
                  historyDrawerOpen.value = !historyDrawerOpen.value;
                }}
                aria-label="View saved maps"
                data-tip={isSpanish() ? "Mapas guardados" : "Saved maps"}
                data-tip-align="right"
              >
                <i class="fa fa-history" aria-hidden="true"></i>
                <span class="footer-history-pill__label">
                  {isSpanish() ? "Historial" : "History"}
                </span>
              </button>
              <ThemeSwitcher />
              <SoundToggle />
              <button
                type="button"
                class={`header-icon-btn footer-supporter-btn ${
                  isSupporterSignal.value ? "is-active" : ""
                }`}
                onClick={openSupporterModal}
                aria-label="Supporter Pass"
                data-tip={isSupporterSignal.value
                  ? (isSpanish()
                    ? "Pase de soporte activo"
                    : "Supporter Pass active")
                  : (isSpanish() ? "Apoya a ProMapper" : "Support ProMapper")}
                data-tip-align="right"
              >
                <i class="fa fa-heart" aria-hidden="true"></i>
              </button>
              {
                /* The Keys dial is GONE (Sept 16). It opened a second door
                  onto a room that already exists: the Supporter modal's
                  `byok` tab saves the same OpenRouter key to the same
                  `pm_byok` cookie via the same utils/byoKey.ts. Two icons,
                  one feature.
                  It also had to go for a measured reason — five dials with
                  44px tap boxes at a 0.35rem gap overlapped by 11.5px on
                  EVERY adjacent pair, and the worst pair was Support next to
                  Keys: a paywall and a key form, a fat thumb apart. Clearing
                  that needs 16px gaps, which five dials cannot afford without
                  eating the project title. Four can. */
              }
              <button
                type="button"
                class="header-icon-btn footer-shortcuts-btn"
                onClick={() => shortcutsOpen.value = true}
                aria-label="Keyboard shortcuts"
                data-tip={isSpanish() ? "Atajos" : "Shortcuts"}
                data-tip-align="right"
              >
                <i class="fa fa-keyboard" aria-hidden="true"></i>
              </button>
            </span>
          )}
        </div>
        {/* Subtle secret bottom-right corner door to the tabletop studio */}
        <a
          href={spanish ? "/es/rol" : "/for/dnd"}
          class="secret-dnd-door"
          aria-label="Tabletop studio"
          tabIndex={-1}
        >
          <i class="fa fa-dice-five" aria-hidden="true"></i>
        </a>
      </footer>

      {/* Auth modal — triggered by requestAuthToken() from anywhere */}
      {/* In-session chat — FAB bottom-right, only while live */}
      {session && ChatPanel && (
        <ChatPanel
          open={chatOpen.value}
          messages={chatMessages.value}
          unread={unreadChatCount.value}
          onToggle={() => {
            chatOpen.value = !chatOpen.value;
            if (chatOpen.value) unreadChatCount.value = 0;
          }}
          onSend={(text) => {
            void loadLiveSync().then((m) => m.sendChatMessage(text));
          }}
        />
      )}

      <AuthModalIsland />

      {/* Keyboard shortcuts cheat sheet */}
      {ShortcutsModal && (
        <ShortcutsModal
          open={shortcutsOpen.value}
          onClose={() => shortcutsOpen.value = false}
        />
      )}

      {/* The Keys door — BYO OpenRouter key */}

      {/* Supporter & Pricing Modal */}
      {SupporterModal && <SupporterModal />}

      {/* Tactile In-Between Loader for subsequent takes */}
      <TactileLoader
        isOpen={processingConversation.value && !!conversationData.value}
      />
    </div>
  );
}
