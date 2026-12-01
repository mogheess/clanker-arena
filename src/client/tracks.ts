// The game's music, written down as data: two original chiptune loops in the style of old
// consoles. Nothing here makes a sound; music.ts plays these with a few oscillators.
//
// A line is a row of "note:length" pairs. Notes are named like C#5; "-" is a rest. Lengths are
// in sixteenth notes, and every bar is sixteen of them long.

export interface Bar {
  /** Four chord notes, low to high, for the fast background arpeggio. */
  chord: string;
  bass: string;
  lead: string;
  drums: "soft" | "drive" | "fill";
}

export interface Track {
  /** Beats per minute. */
  bpm: number;
  /** The order in which `chord` notes are played over the sixteen steps of a bar. */
  arp: number[];
  bars: Bar[];
}

export interface Note {
  /** MIDI note number, or null for a rest. */
  pitch: number | null;
  /** The step of the bar the note starts on, 0 to 15. */
  step: number;
  /** How many steps it lasts. */
  steps: number;
}

export const STEPS_PER_BAR = 16;
const SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "A4" is 69, "C#5" is 73, "Bb2" is 46. */
export function pitchOf(name: string): number {
  const match = /^([A-G])([#b]?)(\d)$/.exec(name);
  if (!match) throw new Error(`not a note: ${name}`);
  return 12 * (Number(match[3]) + 1) + SEMITONES[match[1]] + (match[2] === "#" ? 1 : match[2] === "b" ? -1 : 0);
}

export function parseLine(line: string): Note[] {
  let step = 0;
  return line.split(/\s+/).filter(Boolean).map((token) => {
    const [name, length] = token.split(":");
    const note: Note = { pitch: name === "-" ? null : pitchOf(name), step, steps: Number(length) };
    step += note.steps;
    return note;
  });
}

/** A slow bass: the root, a touch of the fifth, the root again. */
const stroll = (root: string, fifth: string) => `${root}:6 ${fifth}:2 ${root}:8`;
/** A driving bass in eighth notes that keeps jumping up an octave. */
const gallop = (low: string, high: string) => `${low}:2 ${low}:2 ${high}:2 ${low}:2 ${low}:2 ${high}:2 ${low}:2 ${high}:2`;

/** The menu: unhurried, in A minor, a little wistful. */
export const MENU: Track = {
  bpm: 100,
  // The menu plays only every second step, so each chord note is written twice: up the chord and halfway back.
  arp: [0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 1, 1, 2, 2, 3, 3],
  bars: [
    { chord: "A3 C4 E4 A4", bass: stroll("A2", "E3"), lead: "E5:6 D5:2 C5:4 A4:4", drums: "soft" },
    { chord: "F3 A3 C4 F4", bass: stroll("F2", "C3"), lead: "C5:6 A4:2 F4:4 A4:4", drums: "soft" },
    { chord: "G3 C4 E4 G4", bass: stroll("C3", "G2"), lead: "G4:4 C5:4 E5:6 D5:2", drums: "soft" },
    { chord: "G3 B3 D4 G4", bass: stroll("G2", "D3"), lead: "D5:8 B4:4 G4:4", drums: "soft" },
    { chord: "A3 C4 E4 A4", bass: stroll("A2", "E3"), lead: "E5:6 D5:2 C5:4 E5:4", drums: "soft" },
    { chord: "F3 A3 C4 F4", bass: stroll("F2", "C3"), lead: "A5:6 G5:2 F5:4 C5:4", drums: "soft" },
    { chord: "A3 D4 F4 A4", bass: stroll("D3", "A2"), lead: "D5:4 F5:4 A5:4 F5:4", drums: "soft" },
    { chord: "G#3 B3 E4 G#4", bass: stroll("E2", "B2"), lead: "E5:8 G#4:4 B4:4", drums: "soft" },
  ],
};

/** The fight: fast, in D minor, eight bars of charge and eight of lift. */
export const FIGHT: Track = {
  bpm: 152,
  arp: [0, 2, 1, 2, 3, 2, 1, 2, 0, 2, 1, 2, 3, 2, 1, 2],
  bars: [
    { chord: "D4 F4 A4 D5", bass: gallop("D2", "D3"), lead: "D5:2 F5:2 A5:4 G5:2 F5:2 E5:2 F5:2", drums: "drive" },
    { chord: "D4 F4 A4 D5", bass: gallop("D2", "D3"), lead: "D5:4 A4:4 D5:2 E5:2 F5:4", drums: "drive" },
    { chord: "D4 F4 Bb4 D5", bass: gallop("Bb1", "Bb2"), lead: "F5:2 D5:2 Bb4:4 D5:2 F5:2 G5:4", drums: "drive" },
    { chord: "C4 E4 G4 C5", bass: gallop("C2", "C3"), lead: "E5:4 G5:4 E5:2 C5:2 E5:4", drums: "fill" },
    { chord: "D4 F4 A4 D5", bass: gallop("D2", "D3"), lead: "D5:2 F5:2 A5:4 G5:2 F5:2 E5:2 F5:2", drums: "drive" },
    { chord: "D4 F4 A4 D5", bass: gallop("D2", "D3"), lead: "A5:4 D6:4 C6:2 A5:2 F5:4", drums: "drive" },
    { chord: "D4 F4 Bb4 D5", bass: gallop("Bb1", "Bb2"), lead: "Bb5:4 A5:2 G5:2 F5:4 D5:4", drums: "drive" },
    { chord: "C#4 E4 A4 C#5", bass: gallop("A1", "A2"), lead: "E5:4 C#5:4 E5:2 G5:2 A5:4", drums: "fill" },
    { chord: "C4 F4 A4 C5", bass: gallop("F2", "F3"), lead: "A5:6 F5:2 C5:4 F5:4", drums: "drive" },
    { chord: "C4 E4 G4 C5", bass: gallop("C2", "C3"), lead: "G5:6 E5:2 C5:4 E5:4", drums: "drive" },
    { chord: "D4 F4 A4 D5", bass: gallop("D2", "D3"), lead: "F5:2 E5:2 D5:4 A4:4 D5:4", drums: "drive" },
    { chord: "D4 F4 Bb4 D5", bass: gallop("Bb1", "Bb2"), lead: "D5:2 F5:2 Bb5:4 A5:4 F5:4", drums: "fill" },
    { chord: "C4 F4 A4 C5", bass: gallop("F2", "F3"), lead: "A5:6 C6:2 A5:4 F5:4", drums: "drive" },
    { chord: "C4 E4 G4 C5", bass: gallop("C2", "C3"), lead: "G5:4 C6:4 Bb5:2 G5:2 E5:4", drums: "drive" },
    { chord: "C#4 E4 A4 C#5", bass: gallop("A1", "A2"), lead: "A5:2 G5:2 E5:2 C#5:2 E5:2 G5:2 A5:2 C#6:2", drums: "drive" },
    { chord: "C#4 E4 A4 C#5", bass: gallop("A1", "A2"), lead: "A5:8 -:4 A4:2 C#5:2", drums: "fill" },
  ],
};

export const TRACKS = { menu: MENU, fight: FIGHT };
export type TrackName = keyof typeof TRACKS;
