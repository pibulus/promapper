/**
 * Sound — Pocket Pebble procedural Web Audio synth (Sus2 / Quartal).
 *
 * 0kb assets. Tactile rubber-pad sub-thump + warm rounded stone bodies, tuned
 * to a calm Sus2 / Quartal scale (C4 · D4 · G4 · A4 · C5 · D5). Every gesture
 * has its own physical contour: buoyant upward peel on Lift, tiered scale roll
 * on drag swaps, grounded socket lock on Settle, L↔R magnetic tile catch on
 * FlipCard, and a 4-tier streak climb when checking off action items.
 *
 * On by default with persisted mute (`promapper-sound-muted`) and silent under
 * `prefers-reduced-motion`. AudioContext initializes lazily on the first real
 * gesture so early calls are safe no-ops.
 *
 * Pairs with utils/haptics.ts — together they're the app's feedback layer.
 */

const MUTE_KEY = "promapper-sound-muted";
const MIN_GAIN = 0.0001;
const MASTER_GAIN = 0.42;

// Calm Sus2 / Quartal harmonic room (C4, D4, G4, A4, C5, D5)
const SCALE = {
  drag: [261.63, 293.66, 392.0, 440.0, 523.25, 587.33] as const,
  check: [
    [261.63, 392.0],
    [293.66, 440.0],
    [392.0, 523.25],
    [392.0, 523.25, 587.33],
  ] as const,
  bloom: [261.63, 392.0, 440.0, 587.33] as const,
  root: 261.63,
  fifth: 392.0,
  lowRoot: 196.0,
} as const;

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia !== "undefined" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

let muted = false;
if (typeof localStorage !== "undefined") {
  try {
    muted = localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    muted = false;
  }
}
if (prefersReducedMotion()) muted = true;

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;

const lastCueAt = new Map<string, number>();
let dragTier = 0;
let lastDragAt = 0;
let checkStreak = 0;
let lastCheckAt = 0;
let tickStep = 0;
let flipSeq = 0;
let cancelFlipTail: (() => void) | null = null;

function canPlay(): boolean {
  return typeof window !== "undefined" && !muted;
}

function passCooldown(key: string, cooldownMs: number): boolean {
  const now = Date.now();
  const prev = lastCueAt.get(key) ?? 0;
  if (now - prev < cooldownMs) return false;
  lastCueAt.set(key, now);
  return true;
}

function getAudioContext(): Promise<AudioContext | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!audioCtx || audioCtx.state === "closed") {
    const AudioCtx = globalThis.AudioContext ||
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return Promise.resolve(null);
    audioCtx = new AudioCtx();
    masterGain = null;
  }
  if (audioCtx.state === "suspended") {
    return audioCtx.resume().then(() => audioCtx).catch(() => null);
  }
  return Promise.resolve(audioCtx);
}

function ensureMaster(ctx: AudioContext): GainNode {
  if (masterGain && audioCtx === ctx) return masterGain;

  const gain = ctx.createGain();
  gain.gain.value = MASTER_GAIN;

  // Soft 5kHz master warmth keeps every transient velvety, never brittle.
  const warm = ctx.createBiquadFilter();
  warm.type = "lowpass";
  warm.frequency.value = 5000;
  warm.Q.value = 0.5;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.setValueAtTime(-16, ctx.currentTime);
  comp.knee.setValueAtTime(20, ctx.currentTime);
  comp.ratio.setValueAtTime(3.5, ctx.currentTime);
  comp.attack.setValueAtTime(0.005, ctx.currentTime);
  comp.release.setValueAtTime(0.1, ctx.currentTime);

  gain.connect(warm);
  warm.connect(comp);
  comp.connect(ctx.destination);

  masterGain = gain;
  audioCtx = ctx;
  return gain;
}

function withAudio(
  render: (ctx: AudioContext, master: GainNode) => void,
): void {
  if (!canPlay()) return;
  getAudioContext().then((ctx) => {
    if (!ctx || !canPlay()) return;
    render(ctx, ensureMaster(ctx));
  }).catch(() => {});
}

interface VoiceOpts {
  offset?: number;
  fStart: number;
  fPeak?: number;
  fEnd: number;
  peakAt?: number;
  dur: number;
  attack?: number;
  gain: number;
  type?: OscillatorType;
  lpStart?: number;
  lpPeak?: number;
  lpEnd?: number;
  lpQ?: number;
  partialRatio?: number;
  partialGain?: number;
  partialDurScale?: number;
  pan?: number;
}

function playVoice(
  ctx: AudioContext,
  master: GainNode,
  opts: VoiceOpts,
): () => void {
  const d = Math.max(0.035, opts.dur);
  const t0 = Math.max(ctx.currentTime, ctx.currentTime + (opts.offset ?? 0));
  const atk = Math.min(opts.attack ?? 0.009, d * 0.38);

  const env = ctx.createGain();
  env.gain.setValueAtTime(MIN_GAIN, t0);
  env.gain.linearRampToValueAtTime(Math.max(MIN_GAIN * 2, opts.gain), t0 + atk);
  env.gain.exponentialRampToValueAtTime(
    Math.max(MIN_GAIN * 2, opts.gain * 0.44),
    t0 + atk + (d - atk) * 0.44,
  );
  env.gain.exponentialRampToValueAtTime(MIN_GAIN, t0 + d);

  const filt = ctx.createBiquadFilter();
  filt.type = "lowpass";
  filt.Q.setValueAtTime(opts.lpQ ?? 1.05, t0);
  filt.frequency.setValueAtTime(opts.lpStart ?? 760, t0);
  filt.frequency.exponentialRampToValueAtTime(
    Math.max(100, opts.lpPeak ?? 1350),
    t0 + Math.max(atk, d * 0.28),
  );
  filt.frequency.exponentialRampToValueAtTime(
    Math.max(100, opts.lpEnd ?? 560),
    t0 + d,
  );

  env.connect(filt);
  let tail: AudioNode = filt;
  if (typeof ctx.createStereoPanner === "function" && opts.pan !== undefined) {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(opts.pan, t0);
    filt.connect(panner);
    tail = panner;
  }
  tail.connect(master);

  const oscs: OscillatorNode[] = [];
  let remaining = 0;

  const cleanupChain = () => {
    try {
      env.disconnect();
      filt.disconnect();
      tail.disconnect();
    } catch {
      // already disconnected
    }
  };

  const addOsc = (
    mult: number,
    gAmt: number,
    oType: OscillatorType,
    durMult: number,
  ) => {
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = oType;
    osc.frequency.setValueAtTime(opts.fStart * mult, t0);
    if (opts.fPeak !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(
        opts.fPeak * mult,
        t0 + d * (opts.peakAt ?? 0.34),
      );
      osc.frequency.exponentialRampToValueAtTime(
        opts.fEnd * mult,
        t0 + d * durMult,
      );
    } else {
      osc.frequency.exponentialRampToValueAtTime(
        opts.fEnd * mult,
        t0 + Math.min(d * 0.6, 0.12),
      );
    }
    og.gain.setValueAtTime(gAmt, t0);
    if (durMult < 1) {
      og.gain.exponentialRampToValueAtTime(MIN_GAIN, t0 + d * durMult);
    }
    osc.connect(og);
    og.connect(env);

    remaining++;
    osc.onended = () => {
      try {
        osc.disconnect();
        og.disconnect();
      } catch {
        // already disconnected
      }
      remaining--;
      if (remaining <= 0) cleanupChain();
    };

    osc.start(t0);
    osc.stop(t0 + d + 0.04);
    oscs.push(osc);
  };

  addOsc(1, 1, opts.type ?? "sine", 1);
  if (opts.partialRatio) {
    addOsc(
      opts.partialRatio,
      opts.partialGain ?? 0.1,
      "sine",
      opts.partialDurScale ?? 0.45,
    );
  }

  return () => {
    for (const o of oscs) {
      try {
        o.stop();
      } catch {
        // already stopped
      }
    }
  };
}

/** Velvety rubber-pad sub-thump (or upward peel impulse when fEnd > fStart). */
function padThump(
  ctx: AudioContext,
  master: GainNode,
  offset = 0,
  gain = 0.16,
  fStart = 128,
  fEnd = 68,
  dur = 0.056,
  lp = 300,
): () => void {
  return playVoice(ctx, master, {
    offset,
    fStart,
    fEnd,
    dur,
    attack: 0.005,
    gain,
    lpStart: lp,
    lpPeak: lp,
    lpEnd: 150,
    lpQ: 0.8,
  });
}

// ===================================================================
// SEMANTIC API — Pocket Pebble vocabulary
// ===================================================================

/** Barely-there stone brush for mouse enter / focus. */
export function soundHover(): void {
  if (!canPlay() || !passCooldown("hover", 85)) return;
  withAudio((ctx, master) => {
    playVoice(ctx, master, {
      fStart: 310,
      fEnd: 335,
      dur: 0.048,
      attack: 0.01,
      gain: 0.055,
      lpStart: 620,
      lpPeak: 920,
      lpEnd: 500,
      lpQ: 0.8,
    });
  });
}

/** Soft pebble tap with subtle 3-note organic micro-wander (buttons, tabs, typing). */
export function soundTick(): void {
  if (!canPlay() || !passCooldown("tick", 32)) return;
  const cluster = [SCALE.root * 0.98, SCALE.root, SCALE.drag[1] * 0.94];
  const freq = cluster[tickStep % cluster.length] *
    (0.992 + Math.random() * 0.016);
  tickStep++;
  withAudio((ctx, master) => {
    padThump(ctx, master, 0, 0.12, 132, 74, 0.032, 300);
    playVoice(ctx, master, {
      offset: 0.003,
      fStart: freq * 0.96,
      fEnd: freq,
      dur: 0.068,
      attack: 0.006,
      gain: 0.095,
      lpStart: 700,
      lpPeak: 1120,
      lpEnd: 540,
      lpQ: 0.95,
    });
  });
}

/** Picking up a draggable card or list item — buoyant upward peel that hovers open. */
export function soundLift(): void {
  if (!canPlay() || !passCooldown("lift", 60)) return;
  dragTier = 0;
  lastDragAt = Date.now();
  const base = SCALE.root * 0.78;
  const top = SCALE.root * 1.218; // ~105% lift buoyancy
  withAudio((ctx, master) => {
    // Upward-peeling pad impulse rather than a downward thud
    padThump(ctx, master, 0, 0.13, 102, 134, 0.052, 340);
    playVoice(ctx, master, {
      offset: 0.006,
      fStart: base,
      fPeak: top * 1.045,
      fEnd: top,
      peakAt: 0.44,
      dur: 0.165,
      attack: 0.011,
      gain: 0.175,
      lpStart: 560,
      lpPeak: 1660,
      lpEnd: 880,
      lpQ: 1.45,
      partialRatio: 2,
      partialGain: 0.085,
      partialDurScale: 0.55,
    });
  });
}

/** Drag neighbour swap — climbs the Sus2/Quartal pebble scale and rolls L→R. */
export function soundSlide(): void {
  if (!canPlay() || !passCooldown("slide", 45)) return;
  const now = Date.now();
  if (now - lastDragAt > 1800) dragTier = 0;
  const i = Math.min(dragTier, SCALE.drag.length - 1);
  dragTier = Math.min(dragTier + 1, SCALE.drag.length - 1);
  lastDragAt = now;
  const freq = SCALE.drag[i];
  withAudio((ctx, master) => {
    padThump(ctx, master, 0, 0.13, 118 + i * 7, 72, 0.042, 300);
    playVoice(ctx, master, {
      offset: 0.004,
      fStart: freq * 0.92,
      fPeak: freq * 1.015,
      fEnd: freq,
      peakAt: 0.28,
      dur: 0.12,
      attack: 0.007,
      gain: 0.145,
      lpStart: 720,
      lpPeak: 1260 + i * 135,
      lpEnd: 580,
      lpQ: 1.1,
      partialRatio: 1.5,
      partialGain: 0.06 + i * 0.012,
      partialDurScale: 0.35,
      pan: -0.18 + i * 0.072,
    });
  });
}

/** Turning a 3D FlipCard (560ms arc) — stone turn glide L↔R + magnetic catch at 200ms. */
export function soundFlip(toBack: boolean): void {
  if (!canPlay() || !passCooldown("flip", 110)) return;
  const gen = ++flipSeq;
  if (cancelFlipTail) {
    cancelFlipTail();
    cancelFlipTail = null;
  }
  withAudio((ctx, master) => {
    if (gen !== flipSeq) return;
    const pan = toBack ? 0.16 : -0.16;
    padThump(
      ctx,
      master,
      0,
      0.14,
      toBack ? 112 : 126,
      toBack ? 132 : 74,
      0.05,
      310,
    );
    playVoice(ctx, master, {
      offset: 0.006,
      fStart: toBack ? SCALE.root * 0.82 : SCALE.fifth * 0.84,
      fPeak: toBack ? SCALE.fifth * 0.86 : SCALE.root * 0.84,
      fEnd: toBack ? SCALE.fifth * 0.8 : SCALE.root * 0.8,
      peakAt: 0.5,
      dur: 0.17,
      attack: 0.012,
      gain: 0.135,
      lpStart: 620,
      lpPeak: 1320,
      lpEnd: 580,
      lpQ: 1.25,
      pan: -pan,
    });
    const landRoot = toBack ? SCALE.drag[2] : SCALE.root;
    const stopPad = padThump(ctx, master, 0.195, 0.21, 140, 62, 0.072, 300);
    const stopBody = playVoice(ctx, master, {
      offset: 0.2,
      fStart: landRoot * (toBack ? 0.96 : 1.03),
      fEnd: landRoot,
      dur: 0.195,
      attack: 0.01,
      gain: 0.14,
      lpStart: 820,
      lpPeak: toBack ? 1520 : 1220,
      lpEnd: 580,
      lpQ: 1.05,
      partialRatio: 1.5,
      partialGain: toBack ? 0.11 : 0.07,
      partialDurScale: 0.5,
      pan,
    });
    cancelFlipTail = () => {
      stopPad();
      stopBody();
    };
  });
}

/** Toggle a control on/off — brisk two-position matte rocker switch. */
export function soundToggle(on: boolean): void {
  if (!canPlay() || !passCooldown("toggle", 40)) return;
  withAudio((ctx, master) => {
    padThump(ctx, master, 0, 0.15, on ? 120 : 134, on ? 84 : 66, 0.04, 300);
    playVoice(ctx, master, {
      offset: 0.004,
      fStart: on ? SCALE.root * 0.9 : SCALE.drag[1] * 1.02,
      fEnd: on ? SCALE.drag[1] : SCALE.root * 0.88,
      dur: 0.1,
      attack: 0.007,
      gain: 0.13,
      lpStart: 740,
      lpPeak: on ? 1320 : 1020,
      lpEnd: 540,
      lpQ: 1.0,
    });
  });
}

/** Completing an action item — climbs 4 calm harmonic tiers on rapid streaks. */
export function soundCheckoff(): void {
  if (!canPlay() || !passCooldown("checkoff", 90)) return;
  const now = Date.now();
  checkStreak = now - lastCheckAt < 3800 ? Math.min(checkStreak + 1, 3) : 0;
  lastCheckAt = now;
  const tier = checkStreak;
  const notes = SCALE.check[tier];
  withAudio((ctx, master) => {
    padThump(ctx, master, 0, 0.16, 134 + tier * 8, 68, 0.052, 300);
    notes.forEach((freq, i) => {
      playVoice(ctx, master, {
        offset: 0.006 + i * 0.058,
        fStart: freq * 0.94,
        fPeak: freq * 1.015,
        fEnd: freq,
        peakAt: 0.3,
        dur: 0.24 + i * 0.05,
        attack: 0.011,
        gain: 0.14 - i * 0.018,
        lpStart: 820,
        lpPeak: 1650 + tier * 180,
        lpEnd: 660,
        lpQ: 1.1,
        partialRatio: 1.5,
        partialGain: 0.08 + tier * 0.02,
        partialDurScale: 0.5,
        pan: -0.1 + i * 0.1,
      });
    });
  });
}

/** A drag-reorder landed in its slot — deep grounded socket lock + warm root resolve. */
export function soundSettle(): void {
  if (!canPlay() || !passCooldown("settle", 80)) return;
  dragTier = 0;
  withAudio((ctx, master) => {
    padThump(ctx, master, 0, 0.28, 146, 56, 0.09, 290);
    playVoice(ctx, master, {
      offset: 0.005,
      fStart: SCALE.lowRoot * 1.15,
      fPeak: SCALE.lowRoot * 0.96,
      fEnd: SCALE.lowRoot,
      peakAt: 0.28,
      dur: 0.19,
      attack: 0.008,
      gain: 0.185,
      lpStart: 800,
      lpPeak: 720,
      lpEnd: 380,
      lpQ: 1.0,
    });
    playVoice(ctx, master, {
      offset: 0.044,
      fStart: SCALE.root * 0.97,
      fEnd: SCALE.root,
      dur: 0.18,
      attack: 0.012,
      gain: 0.105,
      lpStart: 780,
      lpPeak: 1320,
      lpEnd: 580,
      lpQ: 0.9,
    });
  });
}

/** A topic map or summary arrived — slow 4-stone zen water-garden ripple. */
export function soundBloom(): void {
  if (!canPlay() || !passCooldown("bloom", 400)) return;
  withAudio((ctx, master) => {
    SCALE.bloom.forEach((freq, i) => {
      playVoice(ctx, master, {
        offset: i * 0.095,
        fStart: freq * 0.95,
        fPeak: freq * 1.01,
        fEnd: freq,
        peakAt: 0.35,
        dur: 0.38 + i * 0.05,
        attack: 0.018,
        gain: 0.12 - i * 0.012,
        lpStart: 700,
        lpPeak: 1600 + i * 160,
        lpEnd: 620,
        lpQ: 1.05,
        partialRatio: 1.5,
        partialGain: 0.09,
        partialDurScale: 0.6,
        pan: -0.18 + i * 0.12,
      });
    });
  });
}

/** Sent a chat message / a collaborator joined — single luminous stone droplet. */
export function soundChime(): void {
  if (!canPlay() || !passCooldown("chime", 70)) return;
  withAudio((ctx, master) => {
    playVoice(ctx, master, {
      fStart: SCALE.fifth * 0.96,
      fPeak: SCALE.fifth * 1.01,
      fEnd: SCALE.fifth,
      peakAt: 0.28,
      dur: 0.26,
      attack: 0.01,
      gain: 0.135,
      lpStart: 900,
      lpPeak: 1850,
      lpEnd: 680,
      lpQ: 1.15,
      partialRatio: 1.5,
      partialGain: 0.12,
      partialDurScale: 0.65,
    });
  });
}

/** Connected to a live room — warm resonant open-5th doorway hum. */
export function soundPortal(): void {
  if (!canPlay() || !passCooldown("portal", 500)) return;
  withAudio((ctx, master) => {
    padThump(ctx, master, 0, 0.15, 110, 92, 0.11, 260);
    playVoice(ctx, master, {
      offset: 0.01,
      fStart: SCALE.root * 0.96,
      fEnd: SCALE.root,
      dur: 0.36,
      attack: 0.032,
      gain: 0.135,
      lpStart: 620,
      lpPeak: 1300,
      lpEnd: 560,
      lpQ: 0.95,
      pan: -0.1,
    });
    playVoice(ctx, master, {
      offset: 0.095,
      fStart: SCALE.fifth * 0.96,
      fEnd: SCALE.fifth,
      dur: 0.42,
      attack: 0.036,
      gain: 0.115,
      lpStart: 700,
      lpPeak: 1650,
      lpEnd: 640,
      lpQ: 1.0,
      partialRatio: 1.5,
      partialGain: 0.09,
      partialDurScale: 0.6,
      pan: 0.1,
    });
  });
}

/** Something went wrong — calm low muted double-wood tap (never alarm-harsh). */
export function soundError(): void {
  if (!canPlay() || !passCooldown("error", 160)) return;
  withAudio((ctx, master) => {
    padThump(ctx, master, 0, 0.18, 120, 74, 0.06, 250);
    playVoice(ctx, master, {
      fStart: 220,
      fEnd: 196,
      dur: 0.11,
      attack: 0.008,
      gain: 0.13,
      lpStart: 520,
      lpPeak: 520,
      lpEnd: 300,
      lpQ: 0.85,
    });
    padThump(ctx, master, 0.105, 0.16, 108, 66, 0.07, 240);
    playVoice(ctx, master, {
      offset: 0.105,
      fStart: 185,
      fEnd: 164,
      dur: 0.14,
      attack: 0.008,
      gain: 0.12,
      lpStart: 460,
      lpPeak: 460,
      lpEnd: 260,
      lpQ: 0.85,
    });
  });
}

// ===================================================================
// MUTE CONTROL (persisted)
// ===================================================================

export function isSoundMuted(): boolean {
  return muted;
}

/** Toggle mute, persist, and give immediate audible confirmation when enabling. */
export function setSoundMuted(next: boolean): void {
  muted = next;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(MUTE_KEY, next ? "1" : "0");
    } catch {
      // Blocked or full storage — keep in-memory mute toggle working.
    }
  }
  if (next && audioCtx && audioCtx.state === "running") {
    audioCtx.suspend().catch(() => {});
  }
  if (!next) soundToggle(true);
}
