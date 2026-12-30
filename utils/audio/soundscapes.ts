/**
 * Procedural WebAudio ambient soundscapes & radio stream catalog for SoundModule.
 *
 * Pure WebAudio + data (zero Preact/JSX). Every mood builder returns `Teardown`
 * items — `AudioNode`s to stop/disconnect plus cleanup callbacks (droplet,
 * hearth crackle, thunder, and cricket timers) — torn down uniformly by
 * `teardownSoundscape()`.
 */

export interface Channel {
  id: string;
  name: string;
  description: string;
  stream: string;
  nowPlayingUrl?: string;
}

// KPAB.fm is parked while the Pi stream is down (restore it to the top of
// this list, with its nowplaying URL, when the pirate signal returns).
// ponytail: when restoring, the Pi icecast MUST send
// Access-Control-Allow-Origin: * — one CORS-less load failure flips the
// session-wide corsBlocked flag and every station's meter drops to the
// idle sway (upgrade path: per-channel flag if mixed-CORS stations happen).
export const CHANNELS: Channel[] = [
  {
    id: "groovesalad",
    name: "Groove Salad",
    description: "Ambient and downtempo beats.",
    stream: "https://ice2.somafm.com/groovesalad-128-mp3",
  },
  {
    id: "fluid",
    name: "Fluid",
    description: "Instrumental hip-hop and future soul.",
    stream: "https://ice2.somafm.com/fluid-128-mp3",
  },
  {
    id: "beatblender",
    name: "Beat Blender",
    description: "Late-night deep house and chill.",
    stream: "https://ice2.somafm.com/beatblender-128-mp3",
  },
  {
    id: "lush",
    name: "Lush",
    description: "Mellow vocals with an electronic lean.",
    stream: "https://ice2.somafm.com/lush-128-mp3",
  },
  {
    id: "dronezone",
    name: "Drone Zone",
    description: "Atmospheric textures, minimal beats.",
    stream: "https://ice2.somafm.com/dronezone-128-mp3",
  },
];

/** Builders return nodes to stop/disconnect plus plain cleanup functions
 * (droplet/crackle/thunder/cricket timers). `teardownSoundscape` handles both. */
export type Teardown = AudioNode | (() => void);

export interface Mood {
  id: string;
  name: string;
  line: string;
  /** True for tabletop-studio moods; surfaced when Dice module is active. */
  tabletop?: boolean;
  build: (ctx: AudioContext, out: GainNode) => Teardown[];
}

/** One flat list for the dial + next-cycling: stations first, moods after. */
export type Source =
  | { kind: "channel"; channel: Channel }
  | { kind: "mood"; mood: Mood };

/** Per-play roll — every start sounds slightly different. */
function rand(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
}

/** Slow sine wired into an AudioParam — the "alive" ingredient. */
export function slowLfo(
  ctx: AudioContext,
  param: AudioParam,
  rate: number,
  depth: number,
): AudioNode[] {
  const lfo = ctx.createOscillator();
  lfo.frequency.value = rate;
  const g = ctx.createGain();
  g.gain.value = depth;
  lfo.connect(g).connect(param);
  lfo.start();
  return [lfo, g];
}

/** 2s looped noise buffer with decorrelated channels (true stereo width);
 * brown = integrated white (deeper, softer). */
export function noiseSource(
  ctx: AudioContext,
  brown: boolean,
): AudioBufferSourceNode {
  const len = ctx.sampleRate * 2;
  const buffer = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      if (brown) {
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.5;
      } else {
        data[i] = white;
      }
    }
  }
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  return src;
}

export function drone(
  ctx: AudioContext,
  out: GainNode,
  freqs: number[],
  type: OscillatorType,
  cutoff: number,
): Teardown[] {
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = cutoff;
  filter.connect(out);
  // A slow breath on the filter keeps the drone alive instead of static.
  const nodes: Teardown[] = [filter];
  nodes.push(
    ...slowLfo(ctx, filter.frequency, rand(0.05, 0.11), cutoff * 0.25),
  );
  for (const [i, f] of freqs.entries()) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = f;
    osc.detune.value = i * 3; // gentle chorus between voices
    const g = ctx.createGain();
    g.gain.value = 0.22 / freqs.length;
    // Voices spread alternately left/right, and each one wanders a few
    // cents on its own slow clock — the chord never freezes solid.
    const pan = ctx.createStereoPanner();
    pan.pan.value = (i % 2 ? 1 : -1) * rand(0.15, 0.45);
    osc.connect(g).connect(pan).connect(filter);
    nodes.push(...slowLfo(ctx, osc.detune, rand(0.03, 0.08), rand(2, 5)));
    osc.start();
    nodes.push(osc, g, pan);
  }
  return nodes;
}

/** An extra voice that swells in and out on a very slow cycle — heard as a
 * visitor, not a member of the chord. */
export function breathVoice(
  ctx: AudioContext,
  out: GainNode,
  freq: number,
  type: OscillatorType,
  level: number,
  cycleSec: number,
): Teardown[] {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = freq * 2;
  const g = ctx.createGain();
  g.gain.value = level / 2; // offset so the LFO swings 0..level, never negative
  osc.connect(lp).connect(g).connect(out);
  osc.start();
  return [osc, lp, g, ...slowLfo(ctx, g.gain, 1 / cycleSec, level / 2)];
}

export function noiseBed(
  ctx: AudioContext,
  out: GainNode,
  brown: boolean,
  low: number,
  high: number,
  level: number,
): Teardown[] {
  const src = noiseSource(ctx, brown);
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = low;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = high;
  const g = ctx.createGain();
  g.gain.value = level;
  src.connect(hp).connect(lp).connect(g).connect(out);
  src.start();
  // The weather: a slow swell on the level and a drift on the top filter,
  // rates rolled per play so no two sits sound the same.
  return [
    src,
    hp,
    lp,
    g,
    ...slowLfo(ctx, g.gain, rand(0.03, 0.09), level * 0.3),
    ...slowLfo(ctx, lp.frequency, rand(0.04, 0.1), high * 0.2),
  ];
}

/** Random little blips over the rain bed — the difference between hiss and
 * weather. A short noise burst through a narrow bandpass, panned wherever. */
export function droplets(ctx: AudioContext, out: GainNode): Teardown[] {
  const len = Math.floor(ctx.sampleRate * 0.06);
  const burst = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = burst.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  let timer: ReturnType<typeof setTimeout>;
  const drip = () => {
    const src = ctx.createBufferSource();
    src.buffer = burst;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = rand(900, 3800);
    bp.Q.value = 8;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(rand(0.015, 0.05), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    const pan = ctx.createStereoPanner();
    pan.pan.value = rand(-0.7, 0.7);
    src.connect(bp).connect(g).connect(pan).connect(out);
    src.start();
    src.stop(t + 0.08);
    src.onended = () => pan.disconnect();
    timer = setTimeout(drip, rand(90, 600));
  };
  timer = setTimeout(drip, 400);
  return [() => clearTimeout(timer)];
}

/** Crackling campfire / tavern hearth — micro-noise bursts at Poisson intervals. */
export function crackles(ctx: AudioContext, out: GainNode): Teardown[] {
  const len = Math.floor(ctx.sampleRate * 0.03);
  const burst = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = burst.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  let timer: ReturnType<typeof setTimeout>;
  const pop = () => {
    const src = ctx.createBufferSource();
    src.buffer = burst;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = rand(1200, 4200);
    bp.Q.value = rand(5, 12);
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(rand(0.02, 0.08), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + rand(0.015, 0.035));
    const pan = ctx.createStereoPanner();
    pan.pan.value = rand(-0.8, 0.8);
    src.connect(bp).connect(g).connect(pan).connect(out);
    src.start();
    src.stop(t + 0.04);
    src.onended = () => pan.disconnect();
    timer = setTimeout(pop, rand(35, 240));
  };
  timer = setTimeout(pop, 150);
  return [() => clearTimeout(timer)];
}

/** Resonant dungeon/cavern wind with wandering resonant bandpass filter. */
export function cavernWind(
  ctx: AudioContext,
  out: GainNode,
  level: number,
): Teardown[] {
  const src = noiseSource(ctx, true);
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = 240;
  bp.Q.value = 4.5;
  const g = ctx.createGain();
  g.gain.value = level;
  src.connect(bp).connect(g).connect(out);
  src.start();
  return [
    src,
    bp,
    g,
    ...slowLfo(ctx, bp.frequency, rand(0.04, 0.08), 160),
    ...slowLfo(ctx, g.gain, rand(0.05, 0.12), level * 0.4),
  ];
}

/** Distant rolling thunder — intermittent sub-bass swells. */
export function thunderSwells(ctx: AudioContext, out: GainNode): Teardown[] {
  const src = noiseSource(ctx, true);
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 110;
  const g = ctx.createGain();
  g.gain.value = 0.0001;
  src.connect(lp).connect(g).connect(out);
  src.start();

  let timer: ReturnType<typeof setTimeout>;
  const rumble = () => {
    const t = ctx.currentTime;
    const dur = rand(3.5, 7.0);
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(rand(0.25, 0.45), t + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    timer = setTimeout(rumble, rand(9000, 22000));
  };
  timer = setTimeout(rumble, 4000);

  return [src, lp, g, () => clearTimeout(timer)];
}

/** Subtle nocturnal forest crickets — intermittent high-frequency trills. */
export function crickets(ctx: AudioContext, out: GainNode): Teardown[] {
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  osc1.frequency.value = 4600;
  osc2.frequency.value = 4850;
  const g = ctx.createGain();
  g.gain.value = 0.0001;
  const pan = ctx.createStereoPanner();
  pan.pan.value = 0.3;

  osc1.connect(g);
  osc2.connect(g);
  g.connect(pan).connect(out);
  osc1.start();
  osc2.start();

  let timer: ReturnType<typeof setTimeout>;
  const chirp = () => {
    const t = ctx.currentTime;
    const pulseCount = Math.floor(rand(3, 7));
    for (let i = 0; i < pulseCount; i++) {
      const pt = t + i * 0.055;
      g.gain.setValueAtTime(0.012, pt);
      g.gain.exponentialRampToValueAtTime(0.0001, pt + 0.04);
    }
    timer = setTimeout(chirp, rand(1200, 4500));
  };
  timer = setTimeout(chirp, 800);

  return [osc1, osc2, g, pan, () => clearTimeout(timer)];
}

export const MOODS: Mood[] = [
  {
    id: "focus",
    name: "Focus",
    line: "A soft brown hush that holds the room still.",
    build: (ctx, out) => noiseBed(ctx, out, true, 30, 500, 0.5),
  },
  {
    id: "rain",
    name: "Rain",
    line: "Patter without the wet.",
    build: (ctx, out) => [
      ...noiseBed(ctx, out, false, 500, 4200, 0.12),
      ...droplets(ctx, out),
    ],
  },
  {
    id: "warm",
    name: "Warm",
    line: "A slow triangle chord, breathing.",
    build: (ctx, out) => [
      ...drone(ctx, out, [110, 165, 220], "triangle", 700),
      // An E4 that visits every so often, then leaves.
      ...breathVoice(ctx, out, 329.63, "sine", 0.04, rand(18, 30)),
    ],
  },
  {
    id: "deep",
    name: "Deep",
    line: "Low sines for the bottom of the night.",
    // The near-unison pair (55 vs 55.22) beats at ~0.2Hz — a sub throb
    // you feel more than hear.
    build: (ctx, out) => drone(ctx, out, [55, 55.22, 82.5], "sine", 280),
  },
  {
    id: "airlock",
    name: "Airlock",
    line: "The quiet hum of a ship in transit.",
    build: (ctx, out) => [
      ...noiseBed(ctx, out, true, 20, 150, 0.4),
      ...drone(ctx, out, [130.81, 196.00], "sine", 250),
      ...breathVoice(ctx, out, 523.25, "sine", 0.015, rand(20, 40)),
    ],
  },
  {
    id: "glass",
    name: "Glass",
    line: "High, delicate frequencies shimmering.",
    build: (ctx, out) => [
      ...noiseBed(ctx, out, false, 2000, 8000, 0.03),
      ...drone(ctx, out, [440, 554.37, 659.25], "sine", 1000),
    ],
  },
  {
    id: "tavern",
    name: "Tavern Hearth",
    line: "Crackling fireplace, warm embers, and cozy tavern hum.",
    tabletop: true,
    build: (ctx, out) => [
      ...noiseBed(ctx, out, true, 30, 320, 0.4),
      ...crackles(ctx, out),
      ...drone(ctx, out, [110, 165, 220], "triangle", 400),
    ],
  },
  {
    id: "dungeon",
    name: "Underdark Crypt",
    line: "Echoing stone cavern, distant drips, and deep crypt wind.",
    tabletop: true,
    build: (ctx, out) => [
      ...cavernWind(ctx, out, 0.35),
      ...droplets(ctx, out),
      ...drone(ctx, out, [55, 55.25, 82.5], "sine", 240),
    ],
  },
  {
    id: "storm",
    name: "Wilderness Storm",
    line: "Heavy rain patter, gusting wind, and rolling thunder.",
    tabletop: true,
    build: (ctx, out) => [
      ...noiseBed(ctx, out, false, 450, 4500, 0.16),
      ...droplets(ctx, out),
      ...cavernWind(ctx, out, 0.25),
      ...thunderSwells(ctx, out),
    ],
  },
  {
    id: "forest",
    name: "Mystic Woods",
    line: "Gentle forest breeze, rustling leaves, and nocturnal chorus.",
    tabletop: true,
    build: (ctx, out) => [
      ...noiseBed(ctx, out, true, 60, 650, 0.25),
      ...crickets(ctx, out),
      ...breathVoice(ctx, out, 220, "sine", 0.025, rand(15, 25)),
    ],
  },
  {
    id: "arcane",
    name: "Arcane Sanctum",
    line: "Shimmering crystal resonance and ethereal planar hum.",
    tabletop: true,
    build: (ctx, out) => [
      ...noiseBed(ctx, out, false, 1500, 7500, 0.035),
      ...drone(ctx, out, [440, 554.37, 659.25, 880], "sine", 1200),
      ...breathVoice(ctx, out, 1318.51, "sine", 0.012, rand(14, 24)),
    ],
  },
];

export const SOURCES: Source[] = [
  ...CHANNELS.map((channel) => ({ kind: "channel" as const, channel })),
  ...MOODS.map((mood) => ({ kind: "mood" as const, mood })),
];

export function sourceId(s: Source): string {
  return s.kind === "channel" ? s.channel.id : `tone:${s.mood.id}`;
}

/** Stop and disconnect every node and invoke every timer cleanup returned by a mood builder. */
export function teardownSoundscape(nodes: readonly Teardown[]): void {
  for (const n of nodes) {
    if (typeof n === "function") {
      n();
      continue;
    }
    try {
      if ("stop" in n) (n as OscillatorNode).stop();
    } catch {
      // already stopped
    }
    n.disconnect();
  }
}
