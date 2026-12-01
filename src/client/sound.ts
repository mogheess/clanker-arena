// Sound, made on the spot with the browser's audio engine. There are no audio files:
// every effect is a few oscillators and bursts of filtered noise, shaped by the spell's own look.

import type { Ability, SimEvent } from "../sim/types";

const SAVED = "champion-arena-sound";
let context: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuffer: AudioBuffer | null = null;
let muted = localStorage.getItem(SAVED) === "off";
/** When each kind of sound last played, so a burst of identical events is one sound, not a wall of them. */
const lastPlayed = new Map<string, number>();

const waiting: ((context: AudioContext) => void)[] = [];

/** Called whenever the audio engine starts or stops running, so the page can say so. */
const watchers: (() => void)[] = [];

/** Runs `ready` once the audio engine exists, which is right away if it already does. The music uses this. */
export function whenSoundAllowed(ready: (context: AudioContext) => void): void {
  if (context) ready(context);
  else waiting.push(ready);
}

/** True while the audio engine is making sound. A browser may hold it back until the player clicks. */
const running = () => context?.state === "running";

/** Builds the audio engine. Safe to call at any time; the browser decides whether it may play yet. */
function start(): void {
  if (context) return;
  try {
    context = new AudioContext();
  } catch {
    return; // no audio on this device
  }
  master = context.createGain();
  master.gain.value = muted ? 0 : 0.5;
  master.connect(context.destination);
  noiseBuffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  wind();
  // A browser can pause the engine by itself (a sleeping laptop, a changed speaker, a tab left alone).
  // Each time its state changes, try to get it going again and let the page update what it shows.
  context.addEventListener("statechange", () => {
    wake();
    watchers.forEach((watcher) => watcher());
  });
  waiting.splice(0).forEach((ready) => ready(context!));
  // While developing, the engine can be paused by hand from the console to watch it recover.
  if (import.meta.env.DEV) (window as any).__audio = context;
}

/** Asks a paused engine to play again. Works without a click once the player has clicked anything on the page. */
function wake(): void {
  if (context && context.state !== "running" && context.state !== "closed" && !document.hidden) void context.resume().catch(() => {});
}

/** A click or a key press always lets sound through; this is the browsers' own rule. */
function unlock(): void {
  start();
  wake();
}
for (const gesture of ["pointerdown", "keydown", "touchend", "click"]) window.addEventListener(gesture, unlock, { capture: true });
// Coming back to the page is the usual moment the engine is found paused.
for (const moment of ["focus", "pageshow"]) window.addEventListener(moment, wake);
document.addEventListener("visibilitychange", wake);
// Start right away. A browser that already trusts the page with sound plays at once, with no click needed;
// one that does not keeps the engine paused until the first click.
start();
wake();
// Belt and braces: look once a second, in case the engine was paused without any of the signals above.
setInterval(wake, 1000);

/** A soft envelope: quick rise, smooth fall. */
function envelope(gain: GainNode, at: number, peak: number, length: number): void {
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + Math.min(0.02, length / 4));
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
}

/** One note that may slide from one pitch to another. */
function tone(shape: OscillatorType, from: number, to: number, length: number, peak: number, delay = 0): void {
  // Nothing is queued while the engine is paused: queued sounds would all go off together when it wakes.
  if (!context || !master || !running()) return;
  const at = context.currentTime + delay;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = shape;
  oscillator.frequency.setValueAtTime(from, at);
  oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, to), at + length);
  envelope(gain, at, peak, length);
  oscillator.connect(gain).connect(master);
  oscillator.start(at);
  oscillator.stop(at + length + 0.05);
}

/** A burst of noise through a filter that may sweep: wind, fire, crashes. */
function noise(kind: BiquadFilterType, from: number, to: number, length: number, peak: number, delay = 0, sharpness = 1): void {
  if (!context || !master || !noiseBuffer || !running()) return;
  const at = context.currentTime + delay;
  const source = context.createBufferSource();
  source.buffer = noiseBuffer;
  source.loop = true;
  const filter = context.createBiquadFilter();
  filter.type = kind;
  filter.Q.value = sharpness;
  filter.frequency.setValueAtTime(from, at);
  filter.frequency.exponentialRampToValueAtTime(Math.max(30, to), at + length);
  const gain = context.createGain();
  envelope(gain, at, peak, length);
  source.connect(filter).connect(gain).connect(master);
  source.start(at, Math.random());
  source.stop(at + length + 0.05);
}

/** A quiet wind that never stops, so the island does not sit in silence. */
function wind(): void {
  if (!context || !master || !noiseBuffer) return;
  const source = context.createBufferSource();
  source.buffer = noiseBuffer;
  source.loop = true;
  const filter = context.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 420;
  filter.Q.value = 0.6;
  const gain = context.createGain();
  gain.gain.value = 0.035;
  // The wind swells and fades slowly.
  const swell = context.createOscillator();
  const depth = context.createGain();
  swell.frequency.value = 0.07;
  depth.gain.value = 180;
  swell.connect(depth).connect(filter.frequency);
  source.connect(filter).connect(gain).connect(master);
  source.start();
  swell.start();
}

/** True when this sound may play now; false when the same one just did. */
function fresh(key: string, gapMs: number): boolean {
  const now = performance.now();
  if (now - (lastPlayed.get(key) ?? 0) < gapMs) return false;
  lastPlayed.set(key, now);
  return true;
}

/** The voice of a spell as it is cast, picked by what it trails behind it. */
function castSound(ability: Ability | undefined): void {
  switch (ability?.vfx.trail) {
    case "flame":
      noise("lowpass", 500, 2200, 0.3, 0.3);
      tone("sine", 190, 90, 0.3, 0.2);
      break;
    case "frost":
      tone("triangle", 1900, 2700, 0.25, 0.14);
      tone("triangle", 2500, 3300, 0.2, 0.08, 0.05);
      noise("highpass", 5000, 8000, 0.2, 0.08);
      break;
    case "lightning":
      tone("sawtooth", 1100, 120, 0.14, 0.22);
      noise("highpass", 2500, 6000, 0.09, 0.25);
      break;
    case "smoke":
      tone("sine", 150, 55, 0.45, 0.28);
      noise("lowpass", 600, 150, 0.4, 0.12);
      break;
    case "leaves":
      noise("bandpass", 1400, 2600, 0.25, 0.2, 0, 2);
      tone("triangle", 520, 780, 0.2, 0.08);
      break;
    case "bubbles":
      tone("sine", 380, 900, 0.09, 0.16);
      tone("sine", 520, 1100, 0.09, 0.14, 0.08);
      tone("sine", 440, 980, 0.09, 0.12, 0.16);
      break;
    case "stars":
      tone("sine", 880, 880, 0.18, 0.13);
      tone("sine", 1320, 1320, 0.2, 0.11, 0.07);
      tone("sine", 1760, 1760, 0.25, 0.08, 0.14);
      break;
    default:
      tone("square", 520, 880, 0.1, 0.1);
      noise("bandpass", 1800, 3200, 0.12, 0.1, 0, 3);
  }
}

export const sound = {
  get muted() {
    return muted;
  },
  /** True when the browser is holding sound back until the player clicks or presses a key. */
  get blocked() {
    return !running();
  },
  /** Calls `watcher` whenever sound starts or stops being held back. */
  watch(watcher: () => void): void {
    watchers.push(watcher);
  },
  toggle(): boolean {
    muted = !muted;
    localStorage.setItem(SAVED, muted ? "off" : "on");
    if (master && context) master.gain.setTargetAtTime(muted ? 0 : 0.5, context.currentTime, 0.05);
    return muted;
  },

  /** Something happened in the fight. `ability` is the spell behind it, when there is one. */
  event(event: SimEvent, ability?: Ability): void {
    if (!context || muted || !running()) return;
    switch (event.t) {
      case "cast":
        if (fresh(`cast${event.seat}`, 80)) castSound(ability);
        break;
      case "beam":
        if (!fresh("beam", 80)) break;
        tone("sawtooth", 1500, 260, 0.18, 0.2);
        noise("highpass", 3000, 7000, 0.1, 0.18);
        break;
      case "cone":
        if (fresh("cone", 80)) noise("bandpass", 700, 2600, 0.3, 0.3, 0, 1.5);
        break;
      case "hit":
        if (event.amt < 1 || !fresh(`hit${event.seat}`, 70)) break;
        tone("sine", 170, 50, 0.14, Math.min(0.4, 0.15 + event.amt / 80));
        noise("lowpass", 1400, 300, 0.07, 0.18);
        break;
      case "blast": {
        if (!fresh("blast", 90)) break;
        const size = Math.min(1, event.r / 4);
        noise("lowpass", 1100, 70, 0.5 + size * 0.3, 0.4 + size * 0.2);
        tone("sine", 95, 32, 0.55, 0.4);
        break;
      }
      case "pulse":
        if (fresh("pulse", 240)) noise("bandpass", 900, 500, 0.12, 0.05, 0, 4);
        break;
      case "fizzle":
        if (fresh("fizzle", 90)) noise("highpass", 2600, 1200, 0.1, 0.07);
        break;
      case "blink":
        tone("sine", 1500, 300, 0.12, 0.16);
        tone("sine", 300, 1500, 0.12, 0.16, 0.1);
        break;
      case "buff":
        if (event.kind === "shield") {
          tone("triangle", 392, 392, 0.3, 0.14);
          tone("triangle", 588, 588, 0.3, 0.12, 0.06);
        } else if (event.kind === "heal") {
          tone("sine", 660, 660, 0.3, 0.15);
          tone("sine", 830, 830, 0.35, 0.13, 0.09);
        } else if (event.kind === "fly") {
          noise("bandpass", 400, 2400, 0.5, 0.2, 0, 1.2);
          tone("sine", 300, 900, 0.45, 0.1);
        } else if (event.kind === "haste") {
          tone("square", 700, 1000, 0.06, 0.09);
          tone("square", 900, 1300, 0.06, 0.09, 0.07);
        } else if (event.kind === "stealth") {
          tone("sine", 900, 200, 0.4, 0.12);
        } else {
          noise("bandpass", 600, 2400, 0.16, 0.22, 0, 2);
        }
        break;
      case "reflex":
        tone("sine", 1500, 1900, 0.09, 0.14);
        break;
      case "summon":
        if (!fresh("summon", 200)) break;
        tone("sawtooth", 70, 130, 0.5, 0.16);
        noise("lowpass", 200, 900, 0.5, 0.18);
        break;
      case "minion_down":
        if (fresh("minion_down", 120)) noise("bandpass", 1600, 500, 0.12, 0.14, 0, 3);
        break;
      case "rune_up":
        tone("sine", 660, 660, 1.3, 0.2);
        tone("sine", 990, 990, 1.1, 0.12, 0.02);
        tone("sine", 1320, 1320, 0.9, 0.07, 0.04);
        break;
      case "rune":
        [660, 880, 1100, 1320].forEach((pitch, index) => tone("triangle", pitch, pitch, 0.22, 0.15, index * 0.06));
        break;
      case "quake":
        noise("lowpass", 160, 60, 1.6, 0.35);
        break;
      case "collapse":
        noise("lowpass", 500, 50, 1.6, 0.5);
        tone("sine", 70, 28, 1.4, 0.4);
        break;
      case "burn":
        if (fresh(`burn${event.seat}`, 380)) noise("highpass", 3500, 6000, 0.2, 0.07);
        break;
      case "ko":
        if (!fresh("ko", 1500)) break;
        tone("sawtooth", 330, 55, 0.9, 0.25);
        noise("lowpass", 900, 60, 1.1, 0.45, 0.1);
        break;
    }
  },

  /** One count of the countdown. */
  count(): void {
    tone("sine", 520, 520, 0.18, 0.2);
  },
  /** The fight begins. */
  start(): void {
    tone("sawtooth", 196, 196, 0.9, 0.14);
    tone("sawtooth", 294, 294, 0.9, 0.12);
    tone("sine", 392, 392, 1.1, 0.2);
  },
  /** The fight is over: a rising figure for a win, a falling one otherwise. */
  finish(won: boolean): void {
    const notes = won ? [392, 494, 588, 784] : [392, 370, 330, 262];
    notes.forEach((pitch, index) => tone("triangle", pitch, pitch, 0.5, 0.18, index * 0.16));
  },
  /** A champion speaks. */
  speak(): void {
    if (fresh("speak", 200)) tone("sine", 740, 980, 0.09, 0.1);
  },
  /** A button was pressed. */
  click(): void {
    if (fresh("click", 40)) tone("triangle", 900, 700, 0.05, 0.08);
  },
};
