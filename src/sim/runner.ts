// Runs whole fights without a clock: scripted matches for tests, and replays from a log.

import { applyOrder, createState, step } from "./sim";
import { ORDER_APPLY_STEP, TICK_STEPS, type Arena, type ChampionSpec, type LoggedOrder, type Order, type State } from "./types";

export type Policy = (state: State, seat: number) => Order;

/** Plays a full match where both champions follow a scripted policy. Returns the final state and the order log. */
export function runScripted(
  arena: Arena,
  specs: [ChampionSpec, ChampionSpec],
  policies: [Policy, Policy],
): { state: State; log: LoggedOrder[] } {
  const state = createState(arena, specs);
  const log: LoggedOrder[] = [];
  const pending: (Order | null)[] = [null, null];
  while (state.winner === -1) {
    const phase = state.step % TICK_STEPS;
    if (phase === 0) {
      pending[0] = policies[0](state, 0);
      pending[1] = policies[1](state, 1);
    }
    if (phase === ORDER_APPLY_STEP) {
      for (const seat of [0, 1]) {
        const order = pending[seat];
        if (!order) continue;
        applyOrder(state, seat, order);
        log.push({ step: state.step, seat, order });
      }
    }
    step(state);
  }
  return { state, log };
}

/** Replays a match from its order log. The result must match the original exactly. */
export function replay(arena: Arena, specs: [ChampionSpec, ChampionSpec], log: LoggedOrder[], steps: number): State {
  const state = createState(arena, specs);
  let next = 0;
  while (state.step < steps && state.winner === -1) {
    while (next < log.length && log[next].step === state.step) {
      applyOrder(state, log[next].seat, log[next].order);
      next += 1;
    }
    step(state);
  }
  return state;
}
