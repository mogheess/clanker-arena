// Checks that a saved match replays to exactly the same result.
// Usage: npm run replay:verify -- replays/match-....json

import { readFileSync } from "node:fs";
import { buildArena, EMBER, GRIMJAW } from "../src/sim/content";
import { replay } from "../src/sim/runner";
import { hashState } from "../src/sim/sim";

const file = process.argv[2];
if (!file) {
  console.error("usage: npm run replay:verify -- <replay file>");
  process.exit(2);
}
const saved = JSON.parse(readFileSync(file, "utf8"));
// A replay carries the arena and the exact champions that fought.
const state = replay(buildArena(saved.arena), saved.specs ?? [EMBER, GRIMJAW], saved.log, saved.steps);
const hash = hashState(state);
const same = hash === saved.finalHash && state.winner === saved.winner;
console.log(`${same ? "MATCH" : "MISMATCH"}: replayed ${state.step} steps, fingerprint ${hash}, saved ${saved.finalHash}`);
process.exit(same ? 0 : 1);
