// The battle rules engine.
// Pure and deterministic: no clock, no randomness, no input other than orders.
// The same arena, champions and order log always produce the same fight.
// Trigonometry is avoided on purpose; only + - * / and square root are used.

import { MINION_HIT_EVERY } from "./budget";
import {
  DT,
  FIELD_PULSE,
  HOLD,
  MATCH_STEPS,
  STEPS_PER_SECOND,
  type Ability,
  type Arena,
  type Champ,
  type ChampionSpec,
  type Effect,
  type Order,
  type Reflex,
  type Stance,
  type State,
} from "./types";

const FLY_SPEED_BONUS = 1.2;
const FLY_HEIGHT = 6;
const CLIMB_SPEED = 9;
const DASH_SPEED = 22;
const KNOCK_TIME = 0.3;
const GRAVITY = 30;
const LAVA_DAMAGE_PER_SECOND = 9;
const REPATH_STEPS = 8;
const KEEP_RANGE_DISTANCE = 7.5;
const HIT_RADIUS = 0.95;
const MIN_GAP = 1.1;
const BURN_TICK_STEPS = 10;
const VOLLEY_SPREAD = 0.16;
const HOMING_TURN = 0.18;
const MINION_SPEED = 3.6;
const MINION_REACH = 1.4;
/** How close a projectile must pass to a minion to hit it instead. */
const MINION_BLOCK = 0.7;
const MINION_FALL_SPEED = 12;
/** A champion keeps at most this many minions alive; a new one replaces the oldest. */
export const MINIONS_MAX = 6;
export const EYE_HEIGHT = 1.4;
export const BODY_HEIGHT = 1.0;
export const WALL_HEIGHT = 3;
const UNREACHABLE = 1e9;

/** A champion takes at most this many reflexes into a match. */
export const REFLEX_LOADOUT = 5;
const REFLEX_WAIT = 5;

const REFLEX_LOCK = 1;

export const RUNE_FIRST_STEP = 20 * STEPS_PER_SECOND;
export const RUNE_EVERY_STEPS = 25 * STEPS_PER_SECOND;
export const RUNE_HEAL = 30;
const RUNE_REACH = 1.1;
const SURGE_HASTE = 1.4;
const SURGE_SECONDS = 4;

/** Late in the match the island's edge falls into lava, ring by ring, to force an ending. */
export const SUDDEN_DEATH_STEP = 70 * STEPS_PER_SECOND;
export const RING_EVERY_STEPS = 4 * STEPS_PER_SECOND;
/** The collapse stops when an 8 by 8 patch is left in the middle. */
export const maxRings = (arena: Arena) => arena.size / 2 - 4;
const QUAKE_WARNING_STEPS = 2 * STEPS_PER_SECOND;

// ---------- helpers ----------

const clamp = (value: number, low: number, high: number) => (value < low ? low : value > high ? high : value);

export function cellOf(arena: Arena, x: number, z: number): number {
  const cx = clamp(Math.floor(x), 0, arena.size - 1);
  const cz = clamp(Math.floor(z), 0, arena.size - 1);
  return cx + cz * arena.size;
}

export function groundAt(arena: Arena, x: number, z: number): number {
  return arena.heights[cellOf(arena, x, z)];
}

/** True when nothing in the terrain blocks the straight line between two points. */
export function hasLineOfSight(arena: Arena, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const samples = Math.ceil(distance / 0.25);
  for (let i = 1; i < samples; i++) {
    const t = i / samples;
    if (groundAt(arena, ax + dx * t, az + dz * t) > ay + dy * t) return false;
  }
  return true;
}

/** A champion sees its enemy when the terrain does not block the view and the enemy is not hidden by stealth. */
export function canSee(state: State, from: Champ, to: Champ): boolean {
  if (to.stealthTime > 0) return false;
  return hasLineOfSight(state.arena, from.x, from.y + EYE_HEIGHT, from.z, to.x, to.y + EYE_HEIGHT, to.z);
}

export function distanceBetween(a: Champ, b: Champ): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export const isFlying = (champ: Champ) => champ.flyTime > 0;

/** The reflexes a champion actually brings into a match. */
export const loadout = (spec: ChampionSpec): Reflex[] => spec.reflexes.filter((reflex) => reflex.on).slice(0, REFLEX_LOADOUT);

/** How many cells of safe ground are left around the centre once `ring` rings have fallen. */
export const ringOf = (arena: Arena, cell: number): number => {
  const x = cell % arena.size;
  const z = (cell - x) / arena.size;
  return Math.min(x, z, arena.size - 1 - x, arena.size - 1 - z);
};

// ---------- setup ----------

export function createState(arena: Arena, specs: [ChampionSpec, ChampionSpec]): State {
  const own: Arena = { ...arena, heights: [...arena.heights], lava: [...arena.lava] };
  const makeChamp = (seat: number): Champ => {
    const spec = specs[seat];
    const [x, z] = own.spawns[seat];
    const [foeX, foeZ] = own.spawns[1 - seat];
    return {
      seat,
      x,
      z,
      y: groundAt(own, x, z),
      vy: 0,
      vx: 0,
      vz: 0,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      speed: spec.speed,
      shield: 0,
      shieldTime: 0,
      slowTime: 0,
      slowFactor: 1,
      rootTime: 0,
      silenceTime: 0,
      burnTime: 0,
      burnRate: 0,
      burnAbility: 0,
      hasteTime: 0,
      hasteFactor: 1,
      stealthTime: 0,
      flyTime: 0,
      cooldowns: spec.abilities.map(() => 0),
      lastCast: spec.abilities.map(() => -1),
      order: { ...HOLD },
      castDone: true,
      reflexMove: null,
      reflexWait: loadout(spec).map(() => 0),
      reflexLock: 0,
      seenX: foeX,
      seenZ: foeZ,
      goal: -1,
      path: [],
      repath: 0,
      knockX: 0,
      knockZ: 0,
      knockTime: 0,
      dashX: 0,
      dashZ: 0,
      dashTime: 0,
      fx: seat === 0 ? 1 : -1,
      fz: 0,
      dealt: 0,
      taken: 0,
    };
  };
  const casts = (spec: ChampionSpec) =>
    loadout(spec).map((reflex) => (reflex.cast ? spec.abilities.findIndex((ability) => ability.name === reflex.cast) : -1));
  return {
    step: 0,
    arena: own,
    base: [...own.heights],
    specs,
    reflexCasts: [casts(specs[0]), casts(specs[1])],
    champs: [makeChamp(0), makeChamp(1)],
    projectiles: [],
    zones: [],
    walls: [],
    minions: [],
    rune: null,
    runesSpawned: 0,
    ring: 0,
    events: [],
    nextId: 1,
    winner: -1,
  };
}

/** Gives a champion a new order. Call this only between steps. */
export function applyOrder(state: State, seat: number, order: Order): void {
  const champ = state.champs[seat];
  champ.order = {
    move: order.move,
    cast: order.cast,
    at: Array.isArray(order.at) ? [order.at[0], order.at[1]] : order.at,
    ...(order.point ? { point: [order.point[0], order.point[1]] as [number, number] } : {}),
  };
  champ.castDone = false;
  champ.reflexMove = null;
  champ.repath = 0;
}

// ---------- pathfinding ----------

const NEIGHBORS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 10],
  [-1, 0, 10],
  [0, 1, 10],
  [0, -1, 10],
  [1, 1, 14],
  [1, -1, 14],
  [-1, 1, 14],
  [-1, -1, 14],
];

/** Walking cost from one cell to every other cell. A champion can step up one block and drop any height. */
function flood(arena: Arena, start: number): { cost: number[]; parent: number[] } {
  const { size, heights, lava } = arena;
  const total = size * size;
  const cost = new Array<number>(total).fill(UNREACHABLE);
  const parent = new Array<number>(total).fill(-1);
  const done = new Array<boolean>(total).fill(false);
  cost[start] = 0;
  for (;;) {
    let best = -1;
    let bestCost = UNREACHABLE;
    for (let i = 0; i < total; i++) {
      if (!done[i] && cost[i] < bestCost) {
        best = i;
        bestCost = cost[i];
      }
    }
    if (best < 0) break;
    done[best] = true;
    const bx = best % size;
    const bz = (best - bx) / size;
    const height = heights[best];
    for (const [dx, dz, weight] of NEIGHBORS) {
      const nx = bx + dx;
      const nz = bz + dz;
      if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
      const next = nx + nz * size;
      if (done[next]) continue;
      if (heights[next] - height > 1) continue;
      if (dx !== 0 && dz !== 0) {
        // No cutting corners through blocks that are too tall.
        if (heights[nx + bz * size] - height > 1 || heights[bx + nz * size] - height > 1) continue;
      }
      const stepCost = weight + (lava[next] ? 60 : 0) + (height - heights[next] > 2 ? 4 : 0);
      if (bestCost + stepCost < cost[next]) {
        cost[next] = bestCost + stepCost;
        parent[next] = best;
      }
    }
  }
  return { cost, parent };
}

function pathTo(parent: number[], start: number, goal: number): number[] {
  const path: number[] = [];
  let cell = goal;
  while (cell !== start && cell >= 0) {
    path.push(cell);
    cell = parent[cell];
  }
  return cell === start ? path.reverse() : [];
}

/** Picks the cell a champion should head for, given its stance. Returns -1 to stand still. */
function pickGoal(state: State, champ: Champ, foe: Champ, cost: number[] | null): number {
  const { arena } = state;
  const { size, heights, lava } = arena;
  let stance: Stance = champ.reflexMove ?? champ.order.move;
  let escape = false;
  if (stance === "hold") {
    // Nobody holds still in lava.
    if (isFlying(champ) || !lava[cellOf(arena, champ.x, champ.z)]) return -1;
    escape = true;
  }
  if (stance === "rune" && !state.rune) stance = "keep_range";

  const reach = (index: number): number => {
    if (cost) return cost[index] >= UNREACHABLE ? -1 : cost[index] / 10;
    const dx = (index % size) + 0.5 - champ.x;
    const dz = Math.floor(index / size) + 0.5 - champ.z;
    return Math.sqrt(dx * dx + dz * dz);
  };

  // A hidden enemy is chased, or fled from, where it was last seen.
  const hidden = foe.stealthTime > 0;
  const foeX = hidden ? champ.seenX : foe.x;
  const foeZ = hidden ? champ.seenZ : foe.z;
  const foeEyeY = (hidden ? groundAt(arena, foeX, foeZ) : foe.y) + EYE_HEIGHT;

  let wantX = champ.x;
  let wantZ = champ.z;
  let towardPoint = false;
  if (stance === "goto" && champ.order.point) {
    wantX = champ.order.point[0];
    wantZ = champ.order.point[1];
    towardPoint = true;
  } else if (stance === "rune" && state.rune) {
    wantX = state.rune.x;
    wantZ = state.rune.z;
    towardPoint = true;
  } else if (stance === "strafe") {
    const dx = foeX - champ.x;
    const dz = foeZ - champ.z;
    const length = Math.sqrt(dx * dx + dz * dz) || 1;
    const side = (Math.floor(state.step / 30) + champ.seat) % 2 === 0 ? 1 : -1;
    wantX = champ.x + (-dz / length) * 3 * side;
    wantZ = champ.z + (dx / length) * 3 * side;
    towardPoint = true;
  }

  let best = -1;
  let bestScore = -UNREACHABLE;
  for (let index = 0; index < size * size; index++) {
    if (lava[index]) continue;
    const walk = reach(index);
    if (walk < 0) continue;
    const cx = (index % size) + 0.5;
    const cz = Math.floor(index / size) + 0.5;
    const height = heights[index];
    let score: number;
    if (escape) {
      score = -walk;
    } else if (towardPoint) {
      const dx = cx - wantX;
      const dz = cz - wantZ;
      score = -Math.sqrt(dx * dx + dz * dz) - walk * 0.01;
    } else {
      const dx = cx - foeX;
      const dz = cz - foeZ;
      const toFoe = Math.sqrt(dx * dx + dz * dz);
      if (stance === "high_ground") {
        score = height * 4 - walk * 0.15 + toFoe * 0.01;
      } else {
        const sight = hasLineOfSight(arena, cx, height + EYE_HEIGHT, cz, foeX, foeEyeY, foeZ);
        if (stance === "approach") {
          score = -Math.abs(toFoe - 2.5) - walk * 0.02 + (sight ? 1 : 0);
        } else if (stance === "keep_range") {
          score = -Math.abs(toFoe - KEEP_RANGE_DISTANCE) + (sight ? 2 : 0) + height * 0.3 - walk * 0.08;
        } else if (stance === "retreat") {
          score = Math.min(toFoe, 14) - walk * 0.25 + (sight ? 0 : 1.5);
        } else {
          // cover
          score = (sight ? -100 : 0) - walk * 0.3 + Math.min(toFoe, 8) * 0.05;
        }
      }
    }
    if (index === champ.goal) score += 0.4; // stickiness, so champions do not dither
    if (score > bestScore) {
      bestScore = score;
      best = index;
    }
  }
  return best;
}

function plan(state: State, champ: Champ, foe: Champ): void {
  const start = cellOf(state.arena, champ.x, champ.z);
  if (isFlying(champ)) {
    champ.goal = pickGoal(state, champ, foe, null);
    champ.path = [];
    return;
  }
  const { cost, parent } = flood(state.arena, start);
  champ.goal = pickGoal(state, champ, foe, cost);
  champ.path = champ.goal < 0 || champ.goal === start ? [] : pathTo(parent, start, champ.goal);
}

// ---------- movement ----------

function slide(arena: Arena, champ: Champ, dx: number, dz: number, maxStepUp: number): void {
  const edge = 0.3;
  const canEnter = (x: number, z: number) => isFlying(champ) || groundAt(arena, x, z) - champ.y <= maxStepUp + 0.01;
  const nextX = clamp(champ.x + dx, edge, arena.size - edge);
  if (canEnter(nextX, champ.z)) champ.x = nextX;
  const nextZ = clamp(champ.z + dz, edge, arena.size - edge);
  if (canEnter(champ.x, nextZ)) champ.z = nextZ;
}

function walk(state: State, champ: Champ, foe: Champ): void {
  const { arena } = state;
  champ.repath -= 1;
  if (champ.repath <= 0) {
    plan(state, champ, foe);
    champ.repath = REPATH_STEPS;
  }
  const flying = isFlying(champ);
  let target = -1;
  if (flying) target = champ.goal;
  else if (champ.path.length > 0) target = champ.path[0];
  if (target < 0) return;

  const tx = (target % arena.size) + 0.5;
  const tz = Math.floor(target / arena.size) + 0.5;
  const dx = tx - champ.x;
  const dz = tz - champ.z;
  const distance = Math.sqrt(dx * dx + dz * dz);
  if (distance < 0.12) {
    if (!flying) champ.path.shift();
    return;
  }
  let speed = champ.speed;
  if (champ.slowTime > 0) speed *= champ.slowFactor;
  if (champ.hasteTime > 0) speed *= champ.hasteFactor;
  if (flying) speed *= FLY_SPEED_BONUS;
  const length = Math.min(distance, speed * DT);
  const beforeX = champ.x;
  const beforeZ = champ.z;
  slide(arena, champ, (dx / distance) * length, (dz / distance) * length, 1);
  if (champ.x === beforeX && champ.z === beforeZ) champ.repath = 0; // blocked, think again
  champ.fx = dx / distance;
  champ.fz = dz / distance;
}

function moveChamp(state: State, champ: Champ, foe: Champ): void {
  const { arena } = state;
  const beforeX = champ.x;
  const beforeZ = champ.z;
  const rooted = champ.rootTime > 0;
  if (rooted) champ.dashTime = 0;
  const dashing = champ.dashTime > 0;
  if (champ.hp > 0) {
    if (champ.knockTime > 0) {
      slide(arena, champ, champ.knockX * DT, champ.knockZ * DT, 0);
      champ.knockTime -= DT;
    } else if (dashing) {
      slide(arena, champ, champ.dashX * DT, champ.dashZ * DT, 1);
      champ.dashTime -= DT;
    } else if (!rooted) {
      walk(state, champ, foe);
    }
  }

  const ground = groundAt(arena, champ.x, champ.z);
  if (isFlying(champ)) {
    if (champ.y < FLY_HEIGHT) champ.y = Math.min(FLY_HEIGHT, champ.y + CLIMB_SPEED * DT);
    champ.vy = 0;
  } else if (dashing) {
    if (champ.y < ground) champ.y = ground;
    champ.vy = 0;
  } else if (champ.y > ground) {
    champ.vy -= GRAVITY * DT;
    champ.y += champ.vy * DT;
    if (champ.y <= ground) {
      champ.y = ground;
      champ.vy = 0;
    }
  } else {
    champ.y = ground;
    champ.vy = 0;
  }
  champ.vx = (champ.x - beforeX) / DT;
  champ.vz = (champ.z - beforeZ) / DT;
}

/** Champions cannot stand inside each other: nudge them apart when they overlap. */
function separate(state: State): void {
  const [a, b] = state.champs;
  if (a.hp <= 0 || b.hp <= 0 || Math.abs(a.y - b.y) > 1.5) return;
  let dx = b.x - a.x;
  let dz = b.z - a.z;
  let gap = Math.sqrt(dx * dx + dz * dz);
  if (gap >= MIN_GAP) return;
  if (gap < 0.001) {
    dx = 1;
    dz = 0;
    gap = 1;
  }
  const push = (MIN_GAP - gap) / 2;
  slide(state.arena, a, (-dx / gap) * push, (-dz / gap) * push, 0);
  slide(state.arena, b, (dx / gap) * push, (dz / gap) * push, 0);
}

// ---------- terrain that changes ----------

/** Sets the height of cells again after a wall rose or fell, or the ground gave way. */
function rebuild(state: State, cells: number[]): void {
  const { heights, lava } = state.arena;
  for (const cell of cells) {
    const walled = state.walls.some((wall) => wall.cells.includes(cell));
    heights[cell] = lava[cell] ? 0 : state.base[cell] + (walled ? WALL_HEIGHT : 0);
  }
  for (const champ of state.champs) champ.repath = 0;
}

function collapseRing(state: State): void {
  const { arena } = state;
  const fallen: number[] = [];
  for (let cell = 0; cell < arena.size * arena.size; cell++) {
    if (ringOf(arena, cell) !== state.ring) continue;
    state.base[cell] = 0;
    arena.lava[cell] = 1;
    fallen.push(cell);
  }
  rebuild(state, fallen);
  state.events.push({ t: "collapse", ring: state.ring });
  state.ring += 1;
  if (state.rune && arena.lava[cellOf(arena, state.rune.x, state.rune.z)]) state.rune = null;
}

function stepArena(state: State): void {
  const { arena } = state;
  // Power runes.
  const sinceRune = state.step - RUNE_FIRST_STEP;
  if (sinceRune >= 0 && sinceRune % RUNE_EVERY_STEPS === 0 && !state.rune) {
    for (let tries = 0; tries < arena.runeSpots.length; tries++) {
      const [x, z] = arena.runeSpots[(state.runesSpawned + tries) % arena.runeSpots.length];
      if (arena.lava[cellOf(arena, x, z)]) continue;
      state.rune = { kind: state.runesSpawned % 2 === 0 ? "heal" : "surge", x, z };
      state.events.push({ t: "rune_up", kind: state.rune.kind, x, y: groundAt(arena, x, z), z });
      break;
    }
    state.runesSpawned += 1;
  }
  // Sudden death.
  if (state.ring < maxRings(arena)) {
    const since = state.step - SUDDEN_DEATH_STEP;
    if (since + QUAKE_WARNING_STEPS >= 0 && (since + QUAKE_WARNING_STEPS) % RING_EVERY_STEPS === 0) {
      state.events.push({ t: "quake", ring: state.ring });
    }
    if (since >= 0 && since % RING_EVERY_STEPS === 0) collapseRing(state);
  }
}

function stepWalls(state: State): void {
  const fallen: number[] = [];
  state.walls = state.walls.filter((wall) => {
    wall.time -= DT;
    if (wall.time > 0) return true;
    fallen.push(...wall.cells);
    return false;
  });
  if (fallen.length > 0) rebuild(state, fallen);
}

function stepRune(state: State): void {
  const rune = state.rune;
  if (!rune) return;
  const ground = groundAt(state.arena, rune.x, rune.z);
  const reach = state.champs.map((champ) => {
    if (champ.hp <= 0 || Math.abs(champ.y - ground) > 1.2) return UNREACHABLE;
    const dx = champ.x - rune.x;
    const dz = champ.z - rune.z;
    return Math.sqrt(dx * dx + dz * dz);
  });
  if (Math.min(reach[0], reach[1]) > RUNE_REACH || reach[0] === reach[1]) return;
  const champ = state.champs[reach[0] < reach[1] ? 0 : 1];
  if (rune.kind === "heal") {
    champ.hp = Math.min(champ.maxHp, champ.hp + RUNE_HEAL);
  } else {
    champ.cooldowns = champ.cooldowns.map(() => 0);
    champ.hasteTime = Math.max(champ.hasteTime, SURGE_SECONDS);
    champ.hasteFactor = Math.max(champ.hasteTime > 0 ? champ.hasteFactor : 1, SURGE_HASTE);
  }
  state.events.push({ t: "rune", seat: champ.seat, kind: rune.kind, x: rune.x, y: ground, z: rune.z });
  state.rune = null;
}

// ---------- spells ----------

function hurt(state: State, target: Champ, amount: number, bySeat: number, ability: number): void {
  if (target.hp <= 0) return;
  let left = amount;
  if (target.shield > 0) {
    const absorbed = Math.min(target.shield, left);
    target.shield -= absorbed;
    left -= absorbed;
  }
  target.hp = Math.max(0, target.hp - left);
  target.taken += amount;
  target.stealthTime = 0; // a hit reveals a hidden champion
  if (bySeat !== target.seat) state.champs[bySeat].dealt += amount;
  state.events.push({ t: "hit", seat: target.seat, by: bySeat, a: ability, amt: amount, x: target.x, y: target.y + BODY_HEIGHT, z: target.z });
}

/** Applies the effects in a list that land on the enemy. Effects for the caster are skipped here. */
function applyEffects(state: State, caster: Champ, target: Champ, effects: Effect[], index: number, originX: number, originZ: number): void {
  if (target.hp <= 0) return;
  for (const effect of effects) {
    switch (effect.type) {
      case "damage":
        hurt(state, target, effect.amount, caster.seat, index);
        break;
      case "drain":
        hurt(state, target, effect.amount, caster.seat, index);
        if (caster.hp > 0) caster.hp = Math.min(caster.maxHp, caster.hp + effect.amount);
        break;
      case "burn":
        target.burnTime = Math.max(target.burnTime, effect.duration);
        target.burnRate = effect.perSecond;
        target.burnAbility = index;
        break;
      case "slow":
        target.slowTime = Math.max(target.slowTime, effect.duration);
        target.slowFactor = effect.factor;
        break;
      case "root":
        target.rootTime = Math.max(target.rootTime, effect.duration);
        target.dashTime = 0;
        break;
      case "silence":
        target.silenceTime = Math.max(target.silenceTime, effect.duration);
        break;
      case "pull": {
        const dx = caster.x - target.x;
        const dz = caster.z - target.z;
        const gap = Math.sqrt(dx * dx + dz * dz);
        const travel = Math.min(effect.strength, Math.max(0, gap - 1.2));
        if (gap > 0) {
          target.knockX = ((dx / gap) * travel) / KNOCK_TIME;
          target.knockZ = ((dz / gap) * travel) / KNOCK_TIME;
          target.knockTime = KNOCK_TIME;
        }
        target.flyTime = 0; // a hook drags a flyer out of the sky
        target.dashTime = 0;
        break;
      }
      case "push": {
        let dx = target.x - originX;
        let dz = target.z - originZ;
        let gap = Math.sqrt(dx * dx + dz * dz);
        if (gap < 0.01) {
          dx = caster.fx;
          dz = caster.fz;
          gap = 1;
        }
        target.knockX = ((dx / gap) * effect.strength) / KNOCK_TIME;
        target.knockZ = ((dz / gap) * effect.strength) / KNOCK_TIME;
        target.knockTime = KNOCK_TIME;
        target.dashTime = 0;
        break;
      }
    }
  }
}

/** Applies the effects of an ability that land on the caster. */
function applyToSelf(state: State, caster: Champ, foeX: number, foeZ: number, ability: Ability, index: number, at: Order["at"]): void {
  // Dashes and blinks go to the chosen point, or toward or away from the enemy depending on the stance.
  const heading = (): [number, number, number] | null => {
    let dx: number;
    let dz: number;
    if (Array.isArray(at)) {
      dx = at[0] - caster.x;
      dz = at[1] - caster.z;
    } else {
      const stance = caster.reflexMove ?? caster.order.move;
      const away = stance === "retreat" || stance === "keep_range" || stance === "cover" ? -1 : 1;
      dx = (foeX - caster.x) * away;
      dz = (foeZ - caster.z) * away;
    }
    const length = Math.sqrt(dx * dx + dz * dz);
    return length > 0.01 ? [dx / length, dz / length, Array.isArray(at) ? length : UNREACHABLE] : null;
  };

  for (const effect of ability.effects) {
    switch (effect.type) {
      case "shield":
        caster.shield = Math.max(caster.shield, effect.amount);
        caster.shieldTime = effect.duration;
        state.events.push({ t: "buff", seat: caster.seat, a: index, kind: "shield" });
        break;
      case "heal":
        caster.hp = Math.min(caster.maxHp, caster.hp + effect.amount);
        state.events.push({ t: "buff", seat: caster.seat, a: index, kind: "heal" });
        break;
      case "fly":
        caster.flyTime = effect.duration;
        state.events.push({ t: "buff", seat: caster.seat, a: index, kind: "fly" });
        break;
      case "haste":
        caster.hasteTime = effect.duration;
        caster.hasteFactor = effect.factor;
        state.events.push({ t: "buff", seat: caster.seat, a: index, kind: "haste" });
        break;
      case "stealth":
        caster.stealthTime = effect.duration;
        state.events.push({ t: "buff", seat: caster.seat, a: index, kind: "stealth" });
        break;
      case "dash": {
        const way = heading();
        if (!way || caster.rootTime > 0) break;
        caster.dashX = way[0] * DASH_SPEED;
        caster.dashZ = way[1] * DASH_SPEED;
        caster.dashTime = Math.min(effect.distance, way[2]) / DASH_SPEED;
        state.events.push({ t: "buff", seat: caster.seat, a: index, kind: "dash" });
        break;
      }
      case "blink": {
        const way = heading();
        if (!way) break;
        const { arena } = state;
        // Land on the farthest safe spot along the way.
        for (let reach = Math.min(effect.distance, way[2]); reach >= 0.5; reach -= 0.5) {
          const x = clamp(caster.x + way[0] * reach, 0.3, arena.size - 0.3);
          const z = clamp(caster.z + way[1] * reach, 0.3, arena.size - 0.3);
          const cell = cellOf(arena, x, z);
          if (arena.lava[cell]) continue;
          caster.x = x;
          caster.z = z;
          if (!isFlying(caster)) caster.y = arena.heights[cell];
          caster.vy = 0;
          caster.knockTime = 0;
          caster.dashTime = 0;
          caster.rootTime = 0;
          caster.repath = 0;
          state.events.push({ t: "blink", seat: caster.seat, a: index, x, y: caster.y, z });
          break;
        }
        break;
      }
    }
  }
}

/** What a spell leaves behind where it lands: an instant burst or a lingering field. */
function follow(state: State, seat: number, index: number, x: number, y: number, z: number): void {
  const then = state.specs[seat].abilities[index].then;
  if (!then) return;
  const { arena } = state;
  const fx = clamp(x, 0.3, arena.size - 0.3);
  const fz = clamp(z, 0.3, arena.size - 0.3);
  if (then.duration) {
    state.zones.push({
      id: state.nextId++,
      seat,
      ability: index,
      x: fx,
      y: groundAt(arena, fx, fz),
      z: fz,
      radius: then.radius,
      time: FIELD_PULSE,
      pulses: Math.max(1, Math.round(then.duration / FIELD_PULSE)),
      follow: true,
    });
    return;
  }
  const foe = state.champs[1 - seat];
  state.events.push({ t: "blast", seat, a: index, x: fx, y: Math.max(y - BODY_HEIGHT, groundAt(arena, fx, fz)), z: fz, r: then.radius });
  hurtMinions(state, seat, fx, fz, then.radius, then.effects);
  const dx = foe.x - fx;
  const dz = foe.z - fz;
  if (Math.sqrt(dx * dx + dz * dz) <= then.radius && Math.abs(foe.y + BODY_HEIGHT - y) < 3) {
    applyEffects(state, state.champs[seat], foe, then.effects, index, fx, fz);
  }
}

/** Casts one ability if it can fire right now. Returns false when it has to wait (cooldown, range, sight). */
function castAbility(state: State, champ: Champ, foe: Champ, index: number, at: Order["at"]): boolean {
  const ability = state.specs[champ.seat].abilities[index];
  if (!ability || champ.hp <= 0 || champ.cooldowns[index] > 0 || champ.knockTime > 0 || champ.silenceTime > 0) return false;
  const { arena } = state;
  const edge = 0.3;
  const originY = champ.y + BODY_HEIGHT;
  const hidden = foe.stealthTime > 0;
  const foeX = hidden ? champ.seenX : foe.x;
  const foeZ = hidden ? champ.seenZ : foe.z;
  let faceX = foeX - champ.x;
  let faceZ = foeZ - champ.z;

  if (ability.shape === "self") {
    if (ability.radius !== undefined) {
      const dx = foe.x - champ.x;
      const dz = foe.z - champ.z;
      state.events.push({ t: "blast", seat: champ.seat, a: index, x: champ.x, y: champ.y, z: champ.z, r: ability.radius });
      hurtMinions(state, champ.seat, champ.x, champ.z, ability.radius, ability.effects);
      if (Math.sqrt(dx * dx + dz * dz) <= ability.radius && Math.abs(foe.y - champ.y) < 3) {
        applyEffects(state, champ, foe, ability.effects, index, champ.x, champ.z);
      }
    }
  } else if (ability.shape === "line") {
    const speed = ability.speed ?? 14;
    let tx: number;
    let ty: number;
    let tz: number;
    if (Array.isArray(at)) {
      tx = at[0];
      tz = at[1];
      ty = groundAt(arena, tx, tz) + BODY_HEIGHT;
    } else {
      // Wait for range and a clear shot, then lead the target a little.
      const gap = distanceBetween(champ, foe);
      if (gap > ability.range || !canSee(state, champ, foe)) return false;
      const flight = gap / speed;
      tx = foe.x + foe.vx * flight * 0.8;
      tz = foe.z + foe.vz * flight * 0.8;
      ty = foe.y + BODY_HEIGHT;
    }
    const dx = tx - champ.x;
    const dy = ty - originY;
    const dz = tz - champ.z;
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (length < 0.01) return false;
    faceX = dx;
    faceZ = dz;
    const flat = Math.sqrt(dx * dx + dz * dz);
    const sideX = flat > 0.01 ? -dz / flat : 1;
    const sideZ = flat > 0.01 ? dx / flat : 0;
    const count = ability.count ?? 1;
    for (let i = 0; i < count; i++) {
      const lean = (i - (count - 1) / 2) * VOLLEY_SPREAD;
      const vx = dx / length + sideX * lean;
      const vy = dy / length;
      const vz = dz / length + sideZ * lean;
      const size = Math.sqrt(vx * vx + vy * vy + vz * vz);
      state.projectiles.push({
        id: state.nextId++,
        seat: champ.seat,
        ability: index,
        x: champ.x,
        y: originY,
        z: champ.z,
        dx: vx / size,
        dy: vy / size,
        dz: vz / size,
        speed,
        left: ability.range,
      });
    }
  } else if (ability.shape === "target" || ability.shape === "cone") {
    // Instant: needs range and a clear line, cannot be dodged.
    if (foe.hp <= 0 || distanceBetween(champ, foe) > ability.range || !canSee(state, champ, foe)) return false;
    state.events.push({ t: ability.shape === "cone" ? "cone" : "beam", seat: champ.seat, a: index, x: foe.x, y: foe.y + BODY_HEIGHT, z: foe.z });
    applyEffects(state, champ, foe, ability.effects, index, champ.x, champ.z);
    follow(state, champ.seat, index, foe.x, foe.y + BODY_HEIGHT, foe.z);
  } else if (ability.shape === "area" || ability.shape === "field") {
    const delay = ability.shape === "area" ? (ability.delay ?? 0.8) : FIELD_PULSE;
    let tx: number;
    let tz: number;
    if (Array.isArray(at)) {
      tx = at[0];
      tz = at[1];
    } else if (at === "self") {
      tx = champ.x;
      tz = champ.z;
    } else {
      tx = foeX + (hidden ? 0 : foe.vx * delay * 0.6);
      tz = foeZ + (hidden ? 0 : foe.vz * delay * 0.6);
    }
    let dx = tx - champ.x;
    let dz = tz - champ.z;
    const gap = Math.sqrt(dx * dx + dz * dz);
    if (gap > ability.range) {
      dx = (dx / gap) * ability.range;
      dz = (dz / gap) * ability.range;
    }
    tx = clamp(champ.x + dx, edge, arena.size - edge);
    tz = clamp(champ.z + dz, edge, arena.size - edge);
    if (gap > 0.01) {
      faceX = dx;
      faceZ = dz;
    }
    state.zones.push({
      id: state.nextId++,
      seat: champ.seat,
      ability: index,
      x: tx,
      y: groundAt(arena, tx, tz),
      z: tz,
      radius: ability.radius ?? 2,
      time: delay,
      pulses: ability.shape === "field" ? Math.max(1, Math.round((ability.duration ?? 3) / FIELD_PULSE)) : 0,
      follow: false,
    });
  } else if (ability.shape === "summon") {
    // Minions rise beside the caster, or at the aimed spot within range, in a short row facing the enemy.
    let lineX = foeX - champ.x;
    let lineZ = foeZ - champ.z;
    let line = Math.sqrt(lineX * lineX + lineZ * lineZ);
    if (line < 0.01) {
      lineX = champ.fx;
      lineZ = champ.fz;
      line = 1;
    }
    let tx = champ.x + (lineX / line) * 1.1;
    let tz = champ.z + (lineZ / line) * 1.1;
    if (ability.range > 0) {
      if (Array.isArray(at)) {
        tx = at[0];
        tz = at[1];
      } else if (at !== "self") {
        const reach = Math.max(1.1, line - 1.6);
        tx = champ.x + (lineX / line) * reach;
        tz = champ.z + (lineZ / line) * reach;
      }
      const dx = tx - champ.x;
      const dz = tz - champ.z;
      const gap = Math.sqrt(dx * dx + dz * dz);
      if (gap > ability.range && gap > 0.01) {
        tx = champ.x + (dx / gap) * ability.range;
        tz = champ.z + (dz / gap) * ability.range;
      }
      if (gap > 0.01) {
        faceX = dx;
        faceZ = dz;
      }
    }
    const count = ability.count ?? 1;
    for (let i = 0; i < count; i++) {
      const mine = state.minions.filter((minion) => minion.seat === champ.seat);
      if (mine.length >= MINIONS_MAX) {
        const oldest = mine[0];
        state.minions = state.minions.filter((minion) => minion !== oldest);
        state.events.push({ t: "minion_down", seat: oldest.seat, a: oldest.ability, x: oldest.x, y: oldest.y, z: oldest.z });
      }
      const along = (i - (count - 1) / 2) * 0.9;
      const x = clamp(tx + (-lineZ / line) * along, edge, arena.size - edge);
      const z = clamp(tz + (lineX / line) * along, edge, arena.size - edge);
      const y = groundAt(arena, x, z);
      state.minions.push({ id: state.nextId++, seat: champ.seat, ability: index, x, y, z, fx: lineX / line, fz: lineZ / line, hp: ability.health ?? 12, time: ability.duration ?? 8, wait: 0.5 });
      state.events.push({ t: "summon", seat: champ.seat, a: index, x, y, z });
    }
  } else {
    // Wall: blocks rise out of the ground, across the line from the caster.
    let tx: number;
    let tz: number;
    if (Array.isArray(at)) {
      tx = at[0];
      tz = at[1];
    } else if (at === "self") {
      tx = champ.x;
      tz = champ.z;
    } else {
      const dx = foeX - champ.x;
      const dz = foeZ - champ.z;
      const gap = Math.sqrt(dx * dx + dz * dz) || 1;
      const reach = clamp(gap - 1.8, Math.min(1.2, gap), ability.range);
      tx = champ.x + (dx / gap) * reach;
      tz = champ.z + (dz / gap) * reach;
    }
    let dx = tx - champ.x;
    let dz = tz - champ.z;
    let gap = Math.sqrt(dx * dx + dz * dz);
    if (gap > ability.range) {
      tx = champ.x + (dx / gap) * ability.range;
      tz = champ.z + (dz / gap) * ability.range;
    }
    if (gap < 0.01) {
      dx = champ.fx;
      dz = champ.fz;
      gap = 1;
    } else {
      faceX = dx;
      faceZ = dz;
    }
    const length = ability.length ?? 3;
    const cells: number[] = [];
    for (let i = 0; i < length; i++) {
      const along = i - (length - 1) / 2;
      const x = tx + (-dz / gap) * along;
      const z = tz + (dx / gap) * along;
      if (x < 0 || z < 0 || x >= arena.size || z >= arena.size) continue;
      const cell = cellOf(arena, x, z);
      if (!arena.lava[cell] && !cells.includes(cell)) cells.push(cell);
    }
    if (cells.length === 0) return false;
    if (cells.includes(cellOf(arena, foe.x, foe.z)) && Math.abs(foe.y - groundAt(arena, foe.x, foe.z)) < 1) {
      applyEffects(state, champ, foe, ability.effects, index, champ.x, champ.z);
    }
    state.walls.push({ id: state.nextId++, seat: champ.seat, ability: index, cells, time: ability.duration ?? 4 });
    rebuild(state, cells);
  }

  champ.stealthTime = 0; // casting gives a hidden champion away
  applyToSelf(state, champ, foeX, foeZ, ability, index, at);
  const faceLength = Math.sqrt(faceX * faceX + faceZ * faceZ);
  if (faceLength > 0.01) {
    champ.fx = faceX / faceLength;
    champ.fz = faceZ / faceLength;
  }
  champ.cooldowns[index] = ability.cooldown;
  champ.lastCast[index] = state.step;
  state.events.push({ t: "cast", seat: champ.seat, a: index });
  return true;
}

function tryCast(state: State, champ: Champ, foe: Champ): void {
  const order = champ.order;
  if (order.cast < 0 || champ.castDone || champ.hp <= 0) return;
  if (!state.specs[champ.seat].abilities[order.cast] || castAbility(state, champ, foe, order.cast, order.at)) champ.castDone = true;
}

function stepProjectiles(state: State): void {
  const { arena } = state;
  const survivors = [];
  for (const shot of state.projectiles) {
    const foe = state.champs[1 - shot.seat];
    const caster = state.champs[shot.seat];
    const ability = state.specs[shot.seat].abilities[shot.ability];
    if (ability.homing && foe.hp > 0 && foe.stealthTime <= 0) {
      const tx = foe.x - shot.x;
      const ty = foe.y + BODY_HEIGHT - shot.y;
      const tz = foe.z - shot.z;
      const gap = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (gap > 0.01) {
        const turn = ability.homing * HOMING_TURN;
        const vx = shot.dx + (tx / gap) * turn;
        const vy = shot.dy + (ty / gap) * turn;
        const vz = shot.dz + (tz / gap) * turn;
        const size = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
        shot.dx = vx / size;
        shot.dy = vy / size;
        shot.dz = vz / size;
      }
    }
    const pieces = 3;
    const length = (shot.speed * DT) / pieces;
    let alive = true;
    for (let i = 0; i < pieces && alive; i++) {
      shot.x += shot.dx * length;
      shot.y += shot.dy * length;
      shot.z += shot.dz * length;
      shot.left -= length;
      const outside = shot.x < 0 || shot.z < 0 || shot.x >= arena.size || shot.z >= arena.size || shot.y < 0;
      if (outside || shot.y < groundAt(arena, shot.x, shot.z)) {
        state.events.push({ t: "fizzle", seat: shot.seat, a: shot.ability, x: shot.x, y: shot.y, z: shot.z });
        if (!outside) follow(state, shot.seat, shot.ability, shot.x, shot.y, shot.z);
        alive = false;
        break;
      }
      // An enemy minion in the way takes the hit.
      const blocker = state.minions.find((minion) => {
        if (minion.seat === shot.seat || minion.hp <= 0) return false;
        const dx = minion.x - shot.x;
        const dy = minion.y + 0.5 - shot.y;
        const dz = minion.z - shot.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz) < MINION_BLOCK;
      });
      if (blocker) {
        blocker.hp -= strikeOf(ability.effects);
        state.events.push({ t: "fizzle", seat: shot.seat, a: shot.ability, x: shot.x, y: shot.y, z: shot.z });
        follow(state, shot.seat, shot.ability, shot.x, shot.y, shot.z);
        alive = false;
        break;
      }
      if (foe.hp > 0) {
        const dx = foe.x - shot.x;
        const dy = foe.y + BODY_HEIGHT - shot.y;
        const dz = foe.z - shot.z;
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) < HIT_RADIUS) {
          applyEffects(state, caster, foe, ability.effects, shot.ability, shot.x, shot.z);
          follow(state, shot.seat, shot.ability, shot.x, shot.y, shot.z);
          alive = false;
          break;
        }
      }
      if (shot.left <= 0) {
        state.events.push({ t: "fizzle", seat: shot.seat, a: shot.ability, x: shot.x, y: shot.y, z: shot.z });
        follow(state, shot.seat, shot.ability, shot.x, shot.y, shot.z);
        alive = false;
      }
    }
    if (alive) survivors.push(shot);
  }
  state.projectiles = survivors;
}

function stepZones(state: State): void {
  const survivors = [];
  const before = state.zones;
  state.zones = [];
  for (const zone of before) {
    zone.time -= DT;
    if (zone.time > 0) {
      survivors.push(zone);
      continue;
    }
    const caster = state.champs[zone.seat];
    const foe = state.champs[1 - zone.seat];
    const ability = state.specs[zone.seat].abilities[zone.ability];
    const dx = foe.x - zone.x;
    const dz = foe.z - zone.z;
    const inside = foe.hp > 0 && Math.sqrt(dx * dx + dz * dz) <= zone.radius;
    if (zone.pulses === 0) {
      state.events.push({ t: "blast", seat: zone.seat, a: zone.ability, x: zone.x, y: zone.y, z: zone.z, r: zone.radius });
      if (inside && foe.y - zone.y < 3) applyEffects(state, caster, foe, ability.effects, zone.ability, zone.x, zone.z);
      hurtMinions(state, zone.seat, zone.x, zone.z, zone.radius, ability.effects);
      if (ability.then?.duration) follow(state, zone.seat, zone.ability, zone.x, zone.y + BODY_HEIGHT, zone.z);
      continue;
    }
    state.events.push({ t: "pulse", seat: zone.seat, a: zone.ability, x: zone.x, y: zone.y, z: zone.z, r: zone.radius });
    const effects = zone.follow ? (ability.then?.effects ?? []) : ability.effects;
    if (inside && Math.abs(foe.y - zone.y) < 2.5) applyEffects(state, caster, foe, effects, zone.ability, zone.x, zone.z);
    hurtMinions(state, zone.seat, zone.x, zone.z, zone.radius, effects);
    zone.pulses -= 1;
    if (zone.pulses > 0) {
      zone.time = FIELD_PULSE;
      survivors.push(zone);
    }
  }
  // Fields left behind by blasts this step were added to state.zones while we walked the old list.
  state.zones = survivors.concat(state.zones);
}

// ---------- minions ----------

/** The plain damage a list of effects deals, which is what a minion feels of a spell. */
const strikeOf = (effects: Effect[]) => effects.reduce((sum, effect) => sum + (effect.type === "damage" || effect.type === "drain" ? effect.amount : 0), 0);

/** A blast by `seat` damages every enemy minion inside its radius. */
function hurtMinions(state: State, seat: number, x: number, z: number, radius: number, effects: Effect[]): void {
  const strike = strikeOf(effects);
  if (strike <= 0) return;
  for (const minion of state.minions) {
    if (minion.seat === seat) continue;
    const dx = minion.x - x;
    const dz = minion.z - z;
    if (Math.sqrt(dx * dx + dz * dz) <= radius) minion.hp -= strike;
  }
}

/** Minions are mindless: they walk straight at the enemy champion and hit it when they get there. */
function stepMinions(state: State): void {
  const { arena } = state;
  const edge = 0.3;
  const survivors = [];
  for (const minion of state.minions) {
    const owner = state.champs[minion.seat];
    const foe = state.champs[1 - minion.seat];
    const ability = state.specs[minion.seat].abilities[minion.ability];
    minion.time -= DT;
    minion.wait = tickDown(minion.wait);
    const here = cellOf(arena, minion.x, minion.z);
    const inLava = arena.lava[here] === 1 && minion.y <= arena.heights[here] + 0.01;
    if (inLava) minion.hp -= LAVA_DAMAGE_PER_SECOND * DT;
    if (!ability || minion.hp <= 0 || minion.time <= 0 || owner.hp <= 0) {
      state.events.push({ t: "minion_down", seat: minion.seat, a: minion.ability, x: minion.x, y: minion.y, z: minion.z });
      continue;
    }
    survivors.push(minion);

    // A hidden enemy is not chased: the minion waits where it stands.
    if (foe.hp > 0 && foe.stealthTime <= 0) {
      const dx = foe.x - minion.x;
      const dz = foe.z - minion.z;
      const gap = Math.sqrt(dx * dx + dz * dz);
      if (gap > 0.01) {
        minion.fx = dx / gap;
        minion.fz = dz / gap;
      }
      if (gap > MINION_REACH * 0.75) {
        // One block up at most, never through pillars or walls, and not into lava by choice.
        const length = Math.min(gap - MINION_REACH * 0.75, MINION_SPEED * DT);
        const canEnter = (x: number, z: number) => {
          const cell = cellOf(arena, x, z);
          return arena.heights[cell] - minion.y <= 1.01 && (inLava || arena.lava[cell] === 0);
        };
        const nextX = clamp(minion.x + minion.fx * length, edge, arena.size - edge);
        if (canEnter(nextX, minion.z)) minion.x = nextX;
        const nextZ = clamp(minion.z + minion.fz * length, edge, arena.size - edge);
        if (canEnter(minion.x, nextZ)) minion.z = nextZ;
      }
      if (gap <= MINION_REACH && minion.wait <= 0 && !isFlying(foe) && Math.abs(foe.y - minion.y) < 1.5) {
        applyEffects(state, owner, foe, ability.effects, minion.ability, minion.x, minion.z);
        minion.wait = MINION_HIT_EVERY;
      }
    }
    const ground = groundAt(arena, minion.x, minion.z);
    minion.y = minion.y > ground ? Math.max(ground, minion.y - MINION_FALL_SPEED * DT) : ground;
  }
  state.minions = survivors;
}

// ---------- reflexes ----------

/** True when an enemy projectile is about to hit this champion. */
function shotIncoming(state: State, me: Champ): boolean {
  for (const shot of state.projectiles) {
    if (shot.seat === me.seat) continue;
    const dx = me.x - shot.x;
    const dy = me.y + BODY_HEIGHT - shot.y;
    const dz = me.z - shot.z;
    const gap = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (gap < 0.01) return true;
    const heading = (dx * shot.dx + dy * shot.dy + dz * shot.dz) / gap;
    if (heading > 0.9 && gap <= shot.left + 1 && gap / shot.speed <= 0.7) return true;
  }
  return false;
}

function insideZone(state: State, me: Champ, fields: boolean): boolean {
  return state.zones.some((zone) => {
    if (zone.seat === me.seat || zone.pulses > 0 !== fields) return false;
    const dx = me.x - zone.x;
    const dz = me.z - zone.z;
    return Math.sqrt(dx * dx + dz * dz) <= zone.radius + 0.3;
  });
}

const hindered = (champ: Champ) => champ.slowTime > 0 || champ.rootTime > 0 || champ.burnTime > 0 || champ.silenceTime > 0;

function triggered(state: State, me: Champ, foe: Champ, when: Reflex["when"]): boolean {
  const value = when.value ?? 0;
  const seen = foe.stealthTime <= 0 && foe.hp > 0;
  switch (when.type) {
    case "enemy_within":
      return seen && distanceBetween(me, foe) <= value;
    case "enemy_beyond":
      return seen && distanceBetween(me, foe) >= value;
    case "hp_below":
      return (me.hp / me.maxHp) * 100 <= value;
    case "enemy_hp_below":
      return seen && (foe.hp / foe.maxHp) * 100 <= value;
    case "shot_incoming":
      return shotIncoming(state, me);
    case "blast_incoming":
      return insideZone(state, me, false);
    case "in_hazard":
      return insideZone(state, me, true) || (!isFlying(me) && state.arena.lava[cellOf(state.arena, me.x, me.z)] === 1);
    case "enemy_flying":
      return seen && isFlying(foe);
    case "hindered":
      return hindered(me);
    case "enemy_hindered":
      return seen && hindered(foe);
    case "rune_up":
      return state.rune !== null;
  }
}

function stepReflexes(state: State, champ: Champ, foe: Champ): void {
  if (champ.hp <= 0 || champ.reflexLock > 0 || champ.knockTime > 0) return;
  const reflexes = loadout(state.specs[champ.seat]);
  for (let i = 0; i < reflexes.length; i++) {
    const reflex = reflexes[i];
    if (champ.reflexWait[i] > 0 || !triggered(state, champ, foe, reflex.when)) continue;
    const cast = state.reflexCasts[champ.seat][i];
    if (reflex.cast) {
      if (cast < 0) continue;
      const shape = state.specs[champ.seat].abilities[cast].shape;
      if (!castAbility(state, champ, foe, cast, shape === "self" ? "self" : "enemy")) continue;
    }
    if (reflex.move) {
      champ.reflexMove = reflex.move;
      champ.repath = 0;
    }
    champ.reflexWait[i] = REFLEX_WAIT;
    champ.reflexLock = REFLEX_LOCK;
    state.events.push({ t: "reflex", seat: champ.seat, r: i });
    return;
  }
}

// ---------- one step ----------

const tickDown = (value: number) => (value > 0 ? Math.max(0, value - DT) : 0);

/** Advances the fight by one fixed step (1/20 of a second). */
export function step(state: State): void {
  state.events = [];
  if (state.winner !== -1) return;
  const [a, b] = state.champs;

  for (const champ of state.champs) {
    const foe = state.champs[1 - champ.seat];
    for (let i = 0; i < champ.cooldowns.length; i++) champ.cooldowns[i] = tickDown(champ.cooldowns[i]);
    for (let i = 0; i < champ.reflexWait.length; i++) champ.reflexWait[i] = tickDown(champ.reflexWait[i]);
    champ.reflexLock = tickDown(champ.reflexLock);
    if (champ.shieldTime > 0) {
      champ.shieldTime -= DT;
      if (champ.shieldTime <= 0) {
        champ.shieldTime = 0;
        champ.shield = 0;
      }
    }
    if (champ.shield <= 0) champ.shieldTime = 0;
    champ.slowTime = tickDown(champ.slowTime);
    champ.rootTime = tickDown(champ.rootTime);
    champ.silenceTime = tickDown(champ.silenceTime);
    champ.hasteTime = tickDown(champ.hasteTime);
    champ.stealthTime = tickDown(champ.stealthTime);
    champ.flyTime = tickDown(champ.flyTime);
    if (champ.burnTime > 0) {
      champ.burnTime = tickDown(champ.burnTime);
      if (state.step % BURN_TICK_STEPS === 0) hurt(state, champ, champ.burnRate * BURN_TICK_STEPS * DT, foe.seat, champ.burnAbility);
    }
    if (foe.stealthTime <= 0) {
      champ.seenX = foe.x;
      champ.seenZ = foe.z;
    }
  }

  stepArena(state);
  stepReflexes(state, a, b);
  stepReflexes(state, b, a);
  tryCast(state, a, b);
  tryCast(state, b, a);
  moveChamp(state, a, b);
  moveChamp(state, b, a);
  separate(state);
  stepMinions(state);
  stepProjectiles(state);
  stepZones(state);
  stepWalls(state);
  stepRune(state);

  for (const champ of state.champs) {
    if (champ.hp <= 0 || isFlying(champ)) continue;
    const cell = cellOf(state.arena, champ.x, champ.z);
    if (state.arena.lava[cell] && champ.y <= state.arena.heights[cell] + 0.01) {
      const burn = LAVA_DAMAGE_PER_SECOND * DT;
      champ.hp = Math.max(0, champ.hp - burn);
      champ.taken += burn;
      if (state.step % 8 === 0) state.events.push({ t: "burn", seat: champ.seat });
    }
  }

  state.step += 1;

  const aDown = a.hp <= 0;
  const bDown = b.hp <= 0;
  if (aDown) state.events.push({ t: "ko", seat: 0 });
  if (bDown) state.events.push({ t: "ko", seat: 1 });
  if (aDown && bDown) state.winner = 2;
  else if (aDown) state.winner = 1;
  else if (bDown) state.winner = 0;
  else if (state.step >= MATCH_STEPS) {
    const aShare = a.hp / a.maxHp;
    const bShare = b.hp / b.maxHp;
    state.winner = aShare > bShare ? 0 : bShare > aShare ? 1 : 2;
  }
}

// ---------- fingerprint ----------

/** A short fingerprint of everything that matters in the fight. Equal fingerprints mean equal fights. */
export function hashState(state: State): string {
  const text = JSON.stringify([
    state.step,
    state.winner,
    state.champs,
    state.projectiles,
    state.zones,
    state.walls,
    state.minions,
    state.rune,
    state.runesSpawned,
    state.ring,
    state.nextId,
  ]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
