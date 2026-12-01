// Plays the tracks in tracks.ts the way an old console would: two pulse-wave voices, a triangle
// bass and a noise drum kit. There are no audio files. Notes are scheduled a moment ahead on the
// audio clock, so the beat stays steady even when the page is busy drawing.

import { whenSoundAllowed } from "./sound";
import { parseLine, STEPS_PER_BAR, TRACKS, type Note, type TrackName } from "./tracks";

const SAVED = "champion-arena-music";
const VOLUME = 0.2;
/** How far ahead of the audio clock notes are placed, in seconds. */
const AHEAD = 0.15;

interface Ready {
  lead: Note[];
  bass: Note[];
  chord: number[];
  drums: "soft" | "drive" | "fill";
}

const ready = Object.fromEntries(
  Object.entries(TRACKS).map(([name, track]) => [
    name,
    track.bars.map((bar): Ready => ({
      lead: parseLine(bar.lead),
      bass: parseLine(bar.bass),
      chord: parseLine(bar.chord.split(" ").map((note) => `${note}:1`).join(" ")).map((note) => note.pitch!),
      drums: bar.drums,
    })),
  ]),
) as Record<TrackName, Ready[]>;

let context: AudioContext | null = null;
/** Everything the music plays goes through here, so one switch turns it on and off. */
let out: GainNode | null = null;
/** The track that is playing has its own volume, so the old one can fade while the new one starts. */
let bus: GainNode | null = null;
let noise: AudioBuffer | null = null;
let thin: PeriodicWave | null = null;
let half: PeriodicWave | null = null;

let muted = localStorage.getItem(SAVED) === "off";
let wanted: TrackName | null = null;
let playing: TrackName | null = null;
let step = 0;
let nextAt = 0;
let hurried = false;

const frequency = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
const level = () => (muted ? 0 : VOLUME);

/** A pulse wave of the given width: the thin, buzzy tone of 8-bit sound chips. */
function pulse(audio: AudioContext, width: number): PeriodicWave {
  const size = 48;
  const real = new Float32Array(size);
  const imag = new Float32Array(size);
  for (let n = 1; n < size; n++) imag[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * width);
  return audio.createPeriodicWave(real, imag);
}

function voice(wave: PeriodicWave | "triangle", pitch: number, at: number, length: number, peak: number): void {
  if (!context || !bus) return;
  const oscillator = context.createOscillator();
  if (wave === "triangle") oscillator.type = "triangle";
  else oscillator.setPeriodicWave(wave);
  oscillator.frequency.value = frequency(pitch);
  const gain = context.createGain();
  // A sharp start, a slight fade while held, a short tail: plucked, the way chip music sounds.
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(peak, at + 0.006);
  gain.gain.linearRampToValueAtTime(peak * 0.6, at + Math.max(0.02, length - 0.03));
  gain.gain.linearRampToValueAtTime(0, at + length);
  oscillator.connect(gain).connect(bus);
  oscillator.start(at);
  oscillator.stop(at + length + 0.02);
}

function drum(kind: "kick" | "snare" | "hat", at: number, peak: number): void {
  if (!context || !bus || !noise) return;
  const gain = context.createGain();
  gain.connect(bus);
  if (kind === "kick") {
    const oscillator = context.createOscillator();
    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(150, at);
    oscillator.frequency.exponentialRampToValueAtTime(45, at + 0.1);
    gain.gain.setValueAtTime(peak, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.13);
    oscillator.connect(gain);
    oscillator.start(at);
    oscillator.stop(at + 0.15);
    return;
  }
  const length = kind === "snare" ? 0.11 : 0.035;
  const source = context.createBufferSource();
  source.buffer = noise;
  const filter = context.createBiquadFilter();
  filter.type = kind === "snare" ? "bandpass" : "highpass";
  filter.frequency.value = kind === "snare" ? 1900 : 7000;
  gain.gain.setValueAtTime(peak, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + length);
  source.connect(filter).connect(gain);
  source.start(at, Math.random() * 0.5);
  source.stop(at + length + 0.02);
}

/** Everything that starts on one sixteenth note. */
function playStep(name: TrackName, index: number, at: number, stepLength: number): void {
  const track = TRACKS[name];
  const bar = ready[name][Math.floor(index / STEPS_PER_BAR) % track.bars.length];
  const inBar = index % STEPS_PER_BAR;
  const fight = name === "fight";

  for (const note of bar.lead) {
    if (note.step !== inBar || note.pitch === null) continue;
    voice(half!, note.pitch, at, note.steps * stepLength * 0.92, 0.2);
    // A quieter copy three steps later: the echo trick old game music used to sound bigger.
    voice(half!, note.pitch, at + 3 * stepLength, Math.min(note.steps, 3) * stepLength * 0.9, 0.055);
  }
  for (const note of bar.bass) {
    if (note.step === inBar && note.pitch !== null) voice("triangle", note.pitch, at, note.steps * stepLength * 0.9, 0.42);
  }
  // The menu's arpeggio moves in eighth notes, the fight's in sixteenths.
  if (fight || inBar % 2 === 0) voice(thin!, bar.chord[track.arp[inBar]], at, stepLength * (fight ? 0.8 : 1.6), fight ? 0.07 : 0.085);

  if (bar.drums === "soft") {
    if (inBar === 0) drum("kick", at, 0.28);
    if (inBar % 4 === 2) drum("hat", at, 0.045);
    return;
  }
  if (inBar === 0 || inBar === 6 || inBar === 8) drum("kick", at, 0.5);
  if (inBar === 4 || inBar === 12) drum("snare", at, 0.26);
  if (inBar % 2 === 0 || hurried) drum("hat", at, inBar % 4 === 2 ? 0.09 : 0.055);
  // The last beat of a phrase rolls on the snare.
  if (bar.drums === "fill" && inBar >= 12) drum("snare", at, 0.14 + (inBar - 12) * 0.035);
}

function begin(name: TrackName | null): void {
  if (!context || !out) return;
  if (bus) {
    const old = bus;
    old.gain.setTargetAtTime(0, context.currentTime, 0.12);
    setTimeout(() => old.disconnect(), 900);
    bus = null;
  }
  playing = name;
  if (!name) return;
  bus = context.createGain();
  bus.gain.setValueAtTime(0, context.currentTime);
  bus.gain.linearRampToValueAtTime(1, context.currentTime + 0.4);
  bus.connect(out);
  step = 0;
  nextAt = context.currentTime + 0.25;
}

function tick(): void {
  if (!context) return;
  if (wanted !== playing) begin(wanted);
  // A hidden page gets too little time to keep a beat, and nobody is listening: stay quiet until it is back.
  if (!playing || muted || document.hidden || context.state !== "running") {
    nextAt = 0;
    return;
  }
  if (nextAt < context.currentTime) nextAt = context.currentTime + 0.05;
  const stepLength = 60 / (TRACKS[playing].bpm * (hurried ? 1.12 : 1)) / 4;
  while (nextAt < context.currentTime + AHEAD) {
    playStep(playing, step, nextAt, stepLength);
    nextAt += stepLength;
    step += 1;
  }
}

whenSoundAllowed((audio) => {
  context = audio;
  out = audio.createGain();
  out.gain.value = level();
  out.connect(audio.destination);
  noise = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  thin = pulse(audio, 0.25);
  half = pulse(audio, 0.5);
  setInterval(tick, 25);
});

const applyLevel = () => {
  if (context && out) out.gain.setTargetAtTime(level(), context.currentTime, 0.08);
};

export const music = {
  get muted() {
    return muted;
  },
  toggle(): boolean {
    muted = !muted;
    localStorage.setItem(SAVED, muted ? "off" : "on");
    applyLevel();
    return muted;
  },
  /** Which track should be playing. Asking for the one already playing changes nothing. */
  play(name: TrackName | null): void {
    wanted = name;
  },
  /** Sudden death: the fight track speeds up and the hi-hat doubles. */
  hurry(on: boolean): void {
    hurried = on;
  },
};
