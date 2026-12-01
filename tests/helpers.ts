import { starter } from "../src/sim/content";
import { applyOrder, step } from "../src/sim/sim";
import type { Ability, Arena, ChampionSpec, Order, Reflex, Stance, State } from "../src/sim/types";

/** A bare, flat arena so tests control exactly what stands where. */
export function flat(pillars: [number, number][] = []): Arena {
  const size = 32;
  const heights = new Array<number>(size * size).fill(1);
  for (const [x, z] of pillars) heights[x + z * size] = 4;
  return {
    id: "flat",
    name: "Flat",
    brief: "",
    size,
    heights,
    lava: new Array<number>(size * size).fill(0),
    spawns: [[10.5, 16.5], [20.5, 16.5]],
    runeSpots: [[16, 16]],
  };
}

export function champion(base: string, abilities: Ability[], reflexes: Reflex[] = []): ChampionSpec {
  return { ...starter(base), abilities, reflexes };
}

export function order(state: State, seat: number, move: Stance, cast = -1, at: Order["at"] = "enemy", point?: [number, number]): void {
  applyOrder(state, seat, { move, cast, at, ...(point ? { point } : {}) });
}

export function run(state: State, seconds: number): void {
  for (let i = 0; i < Math.round(seconds * 20); i++) step(state);
}
