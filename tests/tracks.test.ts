// The music is data, so it can be checked like data: every bar must be exactly one bar long.

import { expect, it } from "vitest";
import { parseLine, pitchOf, STEPS_PER_BAR, TRACKS } from "../src/client/tracks";

it("reads note names as pitches", () => {
  expect(pitchOf("A4")).toBe(69);
  expect(pitchOf("C#5")).toBe(73);
  expect(pitchOf("Bb2")).toBe(46);
  expect(() => pitchOf("H2")).toThrow();
});

it("places notes one after another and keeps rests silent", () => {
  expect(parseLine("A4:4 -:4 C5:8")).toEqual([
    { pitch: 69, step: 0, steps: 4 },
    { pitch: null, step: 4, steps: 4 },
    { pitch: 72, step: 8, steps: 8 },
  ]);
});

it("has tracks whose every bar is full, in tune with its chord range, and playable", () => {
  for (const [name, track] of Object.entries(TRACKS)) {
    expect(track.arp).toHaveLength(STEPS_PER_BAR);
    expect(track.bars.length % 4, `${name}: phrases are four bars`).toBe(0);
    track.bars.forEach((bar, index) => {
      const where = `${name} bar ${index + 1}`;
      for (const line of [bar.lead, bar.bass]) {
        const notes = parseLine(line);
        expect(notes.reduce((sum, note) => sum + note.steps, 0), where).toBe(STEPS_PER_BAR);
        for (const note of notes) expect(note.steps, where).toBeGreaterThan(0);
      }
      const chord = bar.chord.split(" ").map(pitchOf);
      expect(chord, where).toHaveLength(4);
      expect([...chord].sort((a, b) => a - b), where).toEqual(chord);
      for (const step of track.arp) expect(chord[step], where).toBeDefined();
      // The lead stays in the range a square wave sounds good in.
      for (const note of parseLine(bar.lead)) if (note.pitch !== null) expect(note.pitch >= 60 && note.pitch <= 88, where).toBe(true);
    });
  }
});
