/**
 * Sound — Radio and Tones as one small tile. Front is whatever's playing
 * (a SomaFM/KPAB stream OR a generated WebAudio mood); the flip is the dial:
 * stations up top, moods below a divider. One play slab, one next button,
 * one tile of habitat instead of two near-identical siblings.
 *
 * Two engines, one rule: starting either side stops the other (a stream and
 * a drone at once is a haunting, not a feature).
 */

import type { ComponentChildren } from "preact";
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { soundHover, soundTick } from "@utils/sound.ts";
import { showToast } from "@utils/toast.ts";
import {
  type Channel,
  type Source,
  sourceId,
  SOURCES,
  type Teardown,
  teardownSoundscape,
} from "@utils/audio/soundscapes.ts";
import { isViewingShared } from "@signals/conversationStore.ts";
import { hideModule, isModuleEnabled } from "@signals/moduleStore.ts";
import CardHeader from "../../components/CardHeader.tsx";
import FlipCard from "../FlipCard.tsx";

const STORE_KEY = "promapper-sound";
const NOW_PLAYING_MS = 30_000;

function loadSourceIndex(): number {
  if (typeof localStorage === "undefined") return 0;
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}");
    const i = SOURCES.findIndex((s) => sourceId(s) === saved.source);
    if (i >= 0) return i;
    // Legacy keys from the separate Radio/Tones tiles — honor the old pick.
    const radio = JSON.parse(
      localStorage.getItem("promapper-radio") ?? "{}",
    );
    const j = SOURCES.findIndex((s) => sourceId(s) === radio.channel);
    return j >= 0 ? j : 0;
  } catch {
    return 0;
  }
}

export default function SoundModule(
  { sizeControl, onHide }: {
    sizeControl?: ComponentChildren;
    onHide?: () => void;
  } = {},
) {
  const playing = useSignal(false);
  const sourceIdx = useSignal(loadSourceIndex());
  const nowPlaying = useSignal("");
  // Last pick per kind, so the Radio/Moods switch returns you to where you
  // were on that side instead of always the first entry.
  const lastByKind = useRef<{ channel: number; mood: number }>({
    channel: SOURCES.findIndex((s) => s.kind === "channel"),
    mood: SOURCES.findIndex((s) => s.kind === "mood"),
  });
  lastByKind.current[SOURCES[sourceIdx.value].kind] = sourceIdx.value;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<GainNode | null>(null);
  const nodesRef = useRef<Teardown[]>([]);
  // The meter: everything audible converges on one analyser before the
  // speakers, so four little bars can ride whatever is playing.
  const analyserRef = useRef<AnalyserNode | null>(null);
  const meterElRef = useRef<HTMLSpanElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const meterLive = useSignal(false);
  // Radio through the analyser needs a CORS-clean stream. One failed
  // handshake flips this and radio plays plain (meter sways instead).
  const corsBlockedRef = useRef(false);
  const streamWiredRef = useRef(false);

  const source = SOURCES[sourceIdx.value];

  function persist(index: number) {
    try {
      localStorage.setItem(
        STORE_KEY,
        JSON.stringify({ source: sourceId(SOURCES[index]) }),
      );
    } catch {
      // fine — the tile still plays
    }
  }

  function stopPolling() {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null;
    nowPlaying.value = "";
  }

  function pollNowPlaying(ch: Channel) {
    stopPolling();
    if (!ch.nowPlayingUrl) return;
    const fetchNow = async () => {
      try {
        const res = await fetch(ch.nowPlayingUrl!, {
          signal: AbortSignal.timeout(8_000),
        });
        const data = await res.json();
        const song = data?.now_playing?.song;
        if (song?.title) {
          nowPlaying.value = song.artist
            ? `${song.artist} — ${song.title}`
            : song.title;
        }
      } catch {
        // Stream keeps playing even if now-playing is unreachable.
      }
    };
    fetchNow();
    pollRef.current = setInterval(fetchNow, NOW_PLAYING_MS);
  }

  function teardownTones() {
    teardownSoundscape(nodesRef.current);
    nodesRef.current = [];
  }

  function ensureCtx(): AudioContext {
    if (!ctxRef.current) {
      ctxRef.current = new AudioContext();
      masterRef.current = ctxRef.current.createGain();
      masterRef.current.gain.value = 0.7;
      analyserRef.current = ctxRef.current.createAnalyser();
      // 1024-point FFT so the low drones (55–220Hz) land in distinct bins
      // instead of all piling into bin zero.
      analyserRef.current.fftSize = 1024;
      analyserRef.current.smoothingTimeConstant = 0.85;
      masterRef.current.connect(analyserRef.current);
      analyserRef.current.connect(ctxRef.current.destination);
    }
    return ctxRef.current;
  }

  function stopMeter() {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    meterLive.value = false;
  }

  // Log-spaced band edges (in FFT bins, ~47Hz each): sub/low, low-mid,
  // mid, presence. Drones move the left bars, rain and radio light them all.
  function startMeter() {
    stopMeter();
    const analyser = analyserRef.current;
    const reduced = typeof matchMedia !== "undefined" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!analyser || reduced) return;
    meterLive.value = true;
    const bins = new Uint8Array(analyser.frequencyBinCount);
    const edges = [1, 3, 8, 24, 96];
    const tick = () => {
      analyser.getByteFrequencyData(bins);
      const bars = meterElRef.current?.children;
      if (bars) {
        for (let b = 0; b < 4; b++) {
          let sum = 0;
          for (let i = edges[b]; i < edges[b + 1]; i++) sum += bins[i];
          const v = sum / ((edges[b + 1] - edges[b]) * 255);
          const scale = Math.max(0.15, Math.min(1, v * 1.6));
          (bars[b] as HTMLElement).style.transform = `scaleY(${
            scale.toFixed(3)
          })`;
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  function stopStream() {
    audioRef.current?.pause();
    stopPolling();
  }

  // Explicit source arg — reading render-scope `source` here would replay a
  // stale closure's pick after a skip (same rule the old Radio tile learned).
  function start(s: Source) {
    if (s.kind === "channel") {
      teardownTones();
      stopMeter();
      if (!audioRef.current) {
        audioRef.current = new Audio();
        // crossOrigin BEFORE src — it's what lets the stream feed the
        // analyser. SomaFM allows it; a server that doesn't fails the load
        // and we fall back to a plain element below.
        if (!corsBlockedRef.current) audioRef.current.crossOrigin = "anonymous";
        audioRef.current.volume = 0.8;
      }
      const el = audioRef.current;
      el.src = s.channel.stream;
      el.play().then(() => {
        playing.value = true;
        pollNowPlaying(s.channel);
        if (!corsBlockedRef.current) {
          // Ride the real audio: element → analyser → speakers. Once a
          // media element joins the graph it only outputs through the
          // context, so keep it running (no suspend on this path).
          const ctx = ensureCtx();
          if (ctx.state === "suspended") ctx.resume();
          if (!streamWiredRef.current) {
            ctx.createMediaElementSource(el).connect(analyserRef.current!);
            streamWiredRef.current = true;
          }
          startMeter();
        } else {
          ctxRef.current?.suspend();
        }
      }).catch((err) => {
        // Rapid skips abort plays — normal.
        if (err instanceof DOMException && err.name === "AbortError") {
          playing.value = false;
          return;
        }
        // First CORS-mode failure with no prior success: assume the
        // handshake (not the station) and retry once with a plain element.
        if (!corsBlockedRef.current && !streamWiredRef.current) {
          corsBlockedRef.current = true;
          el.pause();
          audioRef.current = null;
          start(s);
          return;
        }
        playing.value = false;
        // A dead stream deserves a word instead of a silently dead button.
        showToast("That station isn't reachable right now", "warning");
      });
    } else {
      stopStream();
      const ctx = ensureCtx();
      if (ctx.state === "suspended") ctx.resume();
      teardownTones();
      nodesRef.current = s.mood.build(ctx, masterRef.current!);
      playing.value = true;
      startMeter();
    }
  }

  function stop() {
    stopStream();
    teardownTones();
    stopMeter();
    ctxRef.current?.suspend();
    playing.value = false;
  }

  function switchTo(index: number) {
    lastByKind.current[SOURCES[index].kind] = index;
    sourceIdx.value = index;
    persist(index);
    if (playing.value) start(SOURCES[index]);
  }

  const showTabletopMoods = isModuleEnabled("dice");
  function isVisibleSource(s: Source): boolean {
    return s.kind === "channel" || !s.mood.tabletop || showTabletopMoods;
  }

  // Next stays WITHIN the current kind — skipping used to march radio
  // listeners into the drone moods with no warning ("wait, what happened
  // to the music"). The Radio/Moods switch is how you change worlds.
  function next() {
    const kind = SOURCES[sourceIdx.value].kind;
    let i = sourceIdx.value;
    let guard = 0;
    do {
      i = (i + 1) % SOURCES.length;
      guard++;
    } while (
      guard <= SOURCES.length &&
      (SOURCES[i].kind !== kind || !isVisibleSource(SOURCES[i]))
    );
    switchTo(i);
  }

  function setKind(kind: "channel" | "mood") {
    if (SOURCES[sourceIdx.value].kind === kind) return;
    switchTo(lastByKind.current[kind]);
  }

  // Kill everything when the module unmounts (toggled off / page change).
  useEffect(() => {
    return () => {
      stopStream();
      teardownTones();
      stopMeter();
      ctxRef.current?.close();
      ctxRef.current = null;
    };
  }, []);

  const name = source.kind === "channel"
    ? source.channel.name
    : source.mood.name;
  const line = source.kind === "channel"
    ? (nowPlaying.value || source.channel.description)
    : source.mood.line;

  // The FLIP: front is the tile, the back is the dial — stations up top,
  // moods under the divider. Both faces close over the same signals.
  return (
    <FlipCard
      label="Sound dial"
      pillIcon={{ front: "fa-music", back: "fa-rotate-left" }}
      tipLabel={{ front: "Stations & moods dial", back: "Back to Sound" }}
      sizeControl={sizeControl}
      hideAction={!isViewingShared.value
        ? {
          onHide: () => (onHide ? onHide() : hideModule("sound")),
          label: "Hide Sound card",
        }
        : undefined}
      front={
        <div class="dashboard-card">
          <CardHeader
            icon="fa-radio"
            title="Sound"
            titleExtra={playing.value && (
              <span
                ref={meterElRef}
                class={`sound-meter${meterLive.value ? "" : " is-idle"}`}
                aria-label="Playing"
              >
                <span></span>
                <span></span>
                <span></span>
                <span></span>
              </span>
            )}
          />
          <div class="dashboard-card-body radio-body">
            {
              /* The two worlds, visible up front — radio streams vs generated
                moods. Switching returns to your last pick on that side. */
            }
            <div class="sound-kind-toggle" role="group" aria-label="Sound kind">
              <button
                type="button"
                class={source.kind === "channel" ? "is-on" : ""}
                aria-pressed={source.kind === "channel"}
                onMouseEnter={soundHover}
                onClick={() => {
                  soundTick();
                  setKind("channel");
                }}
              >
                <i class="fa fa-music" aria-hidden="true"></i> Radio
              </button>
              <button
                type="button"
                class={source.kind === "mood" ? "is-on" : ""}
                aria-pressed={source.kind === "mood"}
                onMouseEnter={soundHover}
                onClick={() => {
                  soundTick();
                  setKind("mood");
                }}
              >
                <i class="fa fa-wave-square" aria-hidden="true"></i> Moods
              </button>
            </div>
            <div class="radio-main">
              <button
                type="button"
                class="radio-play"
                onMouseEnter={soundHover}
                onClick={() => {
                  soundTick();
                  playing.value ? stop() : start(source);
                }}
                aria-label={playing.value ? "Stop sound" : "Play sound"}
              >
                <i
                  class={`fa ${playing.value ? "fa-pause" : "fa-play"}`}
                  aria-hidden="true"
                >
                </i>
              </button>
              <div class="radio-info">
                <span class="radio-station">{name}</span>
                <span class="radio-now">{line}</span>
              </div>
              <button
                type="button"
                class="radio-next"
                onMouseEnter={soundHover}
                onClick={() => {
                  soundTick();
                  next();
                }}
                data-tip={source.kind === "channel"
                  ? "Next station"
                  : "Next mood"}
                data-tip-align="right"
                aria-label={source.kind === "channel"
                  ? "Next station"
                  : "Next mood"}
              >
                <i class="fa fa-forward-step" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </div>
      }
      back={
        <div class="dashboard-card">
          <CardHeader icon="fa-music" title="Dial" />
          <div class="dashboard-card-body radio-stations">
            {SOURCES.map((s, i) => {
              if (!isVisibleSource(s) && i !== sourceIdx.value) return null;
              const current = i === sourceIdx.value;
              const label = s.kind === "channel" ? s.channel.name : s.mood.name;
              return (
                <>
                  {
                    /* Both groups labeled — one lone "moods" divider left the
                    stations block reading as an unlabeled mystery list. */
                  }
                  {i === 0 && (
                    <span class="radio-dial-divider" aria-hidden="true">
                      stations
                    </span>
                  )}
                  {s.kind === "mood" && SOURCES[i - 1]?.kind === "channel" && (
                    <span class="radio-dial-divider" aria-hidden="true">
                      moods
                    </span>
                  )}
                  <button
                    key={sourceId(s)}
                    type="button"
                    class={`radio-station-row${current ? " is-current" : ""}`}
                    onMouseEnter={soundHover}
                    onClick={() => {
                      soundTick();
                      switchTo(i);
                    }}
                    aria-pressed={current}
                  >
                    <i
                      class={`fa ${
                        current && playing.value
                          ? "fa-volume-high"
                          : s.kind === "mood"
                          ? "fa-wave-square"
                          : "fa-music"
                      }`}
                      aria-hidden="true"
                    >
                    </i>
                    <span class="radio-station-row__name">{label}</span>
                  </button>
                </>
              );
            })}
          </div>
        </div>
      }
    />
  );
}
