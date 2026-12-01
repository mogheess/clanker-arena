// Match statistics and the written summary a champion's agent reads when it reviews a fight.

import { loadout } from "../sim/sim";
import { STEPS_PER_SECOND, type SimEvent, type State } from "../sim/types";

export interface MatchStats {
  /** Per seat, per spell. */
  casts: number[][];
  hits: number[][];
  damage: number[][];
  /** Per seat. */
  lavaSeconds: number[];
  reflexFires: number[][];
  runes: number[];
  decisions: number[];
  totalMs: number[];
  rejected: number[];
  late: number[];
  stances: Record<string, number>[];
  timeline: { second: number; hp: [number, number] }[];
}

export function emptyStats(state: State): MatchStats {
  const perSpell = () => state.specs.map((spec) => spec.abilities.map(() => 0));
  return {
    casts: perSpell(),
    hits: perSpell(),
    damage: perSpell(),
    lavaSeconds: [0, 0],
    reflexFires: state.specs.map((spec) => loadout(spec).map(() => 0)),
    runes: [0, 0],
    decisions: [0, 0],
    totalMs: [0, 0],
    rejected: [0, 0],
    late: [0, 0],
    stances: [{}, {}],
    timeline: [],
  };
}

/** Adds what happened in one step to the running totals. */
export function record(stats: MatchStats, state: State, events: SimEvent[]): void {
  for (const event of events) {
    if (event.t === "cast") stats.casts[event.seat][event.a] += 1;
    else if (event.t === "hit") {
      stats.hits[event.by][event.a] += 1;
      stats.damage[event.by][event.a] += event.amt;
    } else if (event.t === "burn") stats.lavaSeconds[event.seat] += 0.4;
    else if (event.t === "reflex") stats.reflexFires[event.seat][event.r] += 1;
    else if (event.t === "rune") stats.runes[event.seat] += 1;
  }
  if (state.step % (10 * STEPS_PER_SECOND) === 0) {
    stats.timeline.push({ second: state.step / STEPS_PER_SECOND, hp: [Math.ceil(state.champs[0].hp), Math.ceil(state.champs[1].hp)] });
  }
}

/** The fight from one champion's side, in plain words, for its agent to learn from. */
export function buildDigest(state: State, stats: MatchStats, seat: number): string {
  const me = state.specs[seat];
  const foe = state.specs[1 - seat];
  const mine = state.champs[seat];
  const theirs = state.champs[1 - seat];
  const seconds = Math.round(state.step / STEPS_PER_SECOND);
  const outcome = state.winner === 2 ? "a draw" : state.winner === seat ? "a WIN" : "a LOSS";
  const spellLines = (who: number) =>
    state.specs[who].abilities.map((ability, index) => {
      const casts = stats.casts[who][index];
      const hits = stats.hits[who][index];
      return `- ${who === seat ? ability.name : `enemy spell ${index + 1} (${ability.shape})`}: cast ${casts} times, landed ${hits} hits, ${Math.round(stats.damage[who][index])} damage`;
    });
  const reflexes = loadout(me).map((reflex, index) => `- ${reflex.name}: fired ${stats.reflexFires[seat][index]} times`);
  const stances = Object.entries(stats.stances[seat])
    .sort((a, b) => b[1] - a[1])
    .map(([stance, count]) => `${stance} x${count}`)
    .join(", ");
  const average = stats.decisions[seat] > 0 ? (stats.totalMs[seat] / stats.decisions[seat] / 1000).toFixed(1) : "?";

  return [
    `RESULT: ${outcome} for ${me.name} after ${seconds}s. Final health: ${me.name} ${Math.ceil(mine.hp)}/${mine.maxHp}, enemy ${Math.ceil(theirs.hp)}/${theirs.maxHp}.`,
    `ARENA: ${state.arena.name}. ${state.ring > 0 ? `Sudden death was reached; ${state.ring} rings of the edge fell into lava.` : "The match ended before sudden death."}`,
    `HEALTH OVER TIME (${me.name} / enemy): ${stats.timeline.map((point) => `${point.second}s ${point.hp[seat]}/${point.hp[1 - seat]}`).join(", ")}`,
    `YOUR SPELLS:`,
    ...spellLines(seat),
    `ENEMY SPELLS (frame: ${foe.frame}):`,
    ...spellLines(1 - seat),
    `YOUR STANCES: ${stances || "none"}`,
    `TIME IN LAVA: you ${stats.lavaSeconds[seat].toFixed(1)}s, enemy ${stats.lavaSeconds[1 - seat].toFixed(1)}s`,
    `RUNES TAKEN: you ${stats.runes[seat]}, enemy ${stats.runes[1 - seat]}`,
    `YOUR REFLEXES:`,
    ...(reflexes.length ? reflexes : ["- none equipped"]),
    `DECISIONS: ${stats.decisions[seat]} made, ${average}s on average, ${stats.late[seat]} too late, ${stats.rejected[seat]} rejected as invalid`,
  ].join("\n");
}
