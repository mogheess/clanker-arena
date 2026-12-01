// Builds the short report a champion's agent receives each tick,
// and the compact snapshot that viewers draw.
// Both only read the state; neither changes it.

import { canSee, cellOf, distanceBetween, EYE_HEIGHT, groundAt, hasLineOfSight, isFlying, maxRings, RING_EVERY_STEPS, RUNE_HEAL, SUDDEN_DEATH_STEP } from "./sim";
import { sanitize, untrusted } from "./text";
import { FIELD_PULSE, MATCH_STEPS, STEPS_PER_SECOND, TICK_STEPS, type Ability, type Champ, type Effect, type Order, type State } from "./types";

const one = (value: number) => value.toFixed(1);

function standing(state: State, champ: Champ): string {
  if (isFlying(champ)) return `in the air (${one(champ.flyTime)}s of flight left)`;
  const cell = cellOf(state.arena, champ.x, champ.z);
  if (state.arena.lava[cell] && champ.y < 0.5) return "IN LAVA, burning";
  const height = state.arena.heights[cell];
  if (champ.y > height + 0.2) return "falling";
  if (height >= 4) return "on top of a pillar or wall";
  if (height === 3) return "on high ground";
  if (height === 2) return "on raised ground";
  return "on low ground";
}

function statusOf(champ: Champ): string {
  const parts: string[] = [];
  if (champ.slowTime > 0) parts.push(`slowed ${one(champ.slowTime)}s`);
  if (champ.rootTime > 0) parts.push(`rooted ${one(champ.rootTime)}s (cannot walk)`);
  if (champ.silenceTime > 0) parts.push(`silenced ${one(champ.silenceTime)}s (cannot cast)`);
  if (champ.burnTime > 0) parts.push(`burning ${one(champ.burnTime)}s`);
  if (champ.hasteTime > 0) parts.push(`hasted ${one(champ.hasteTime)}s`);
  if (champ.stealthTime > 0) parts.push(`hidden ${one(champ.stealthTime)}s`);
  if (champ.knockTime > 0) parts.push("being thrown");
  return parts.length ? parts.join(", ") : "none";
}

function effectText(effect: Effect): string {
  switch (effect.type) {
    case "damage":
      return `${effect.amount} damage`;
    case "drain":
      return `${effect.amount} damage that heals the caster`;
    case "burn":
      return `burns for ${effect.perSecond} a second over ${effect.duration}s`;
    case "heal":
      return `heals ${effect.amount}`;
    case "shield":
      return `shield ${effect.amount} for ${effect.duration}s`;
    case "slow":
      return `slows for ${effect.duration}s`;
    case "root":
      return `roots for ${effect.duration}s (no walking)`;
    case "silence":
      return `silences for ${effect.duration}s (no casting)`;
    case "pull":
      return `pulls the target ${effect.strength} toward the caster and knocks flyers down`;
    case "push":
      return `knocks back ${effect.strength}`;
    case "dash":
      return `dash ${effect.distance}`;
    case "blink":
      return `teleport ${effect.distance}`;
    case "fly":
      return `fly for ${effect.duration}s (ground spells and lava cannot touch a flyer)`;
    case "haste":
      return `move ${Math.round((effect.factor - 1) * 100)}% faster for ${effect.duration}s`;
    case "stealth":
      return `hidden for ${effect.duration}s (cannot be seen or targeted until casting or being hit)`;
  }
}

const describeEffects = (effects: Effect[]) => effects.map(effectText).join(", ");

/** One line describing an ability, used in the agent's standing instructions. */
export function describeAbility(ability: Ability): string {
  let shape: string;
  switch (ability.shape) {
    case "line": {
      const many = (ability.count ?? 1) > 1 ? `${ability.count} projectiles in a fan` : "projectile";
      shape = `${many}${ability.homing ? " that curve toward the enemy" : ""}, range ${ability.range}, blocked by terrain`;
      break;
    }
    case "target":
      shape = `instant hit, range ${ability.range}, needs a clear line of sight`;
      break;
    case "cone":
      shape = `instant short sweep, range ${ability.range}, needs a clear line of sight`;
      break;
    case "area":
      shape = `blast of radius ${ability.radius ?? 2} landing after ${ability.delay ?? 0.8}s, range ${ability.range}`;
      break;
    case "field":
      shape = `ground of radius ${ability.radius ?? 2} that lingers ${ability.duration ?? 3}s and touches an enemy inside every ${FIELD_PULSE}s, range ${ability.range}`;
      break;
    case "wall":
      shape = `raises a wall ${ability.length ?? 3} blocks wide for ${ability.duration ?? 4}s that stops walking, sight and projectiles, range ${ability.range}; aim it "at":"self" to be lifted on top`;
      break;
    case "summon": {
      const count = ability.count ?? 1;
      const where = ability.range > 0 ? `near the enemy, range ${ability.range}` : "beside you";
      shape = `raises ${count} ${count === 1 ? "minion" : "minions"} ${where} for ${ability.duration ?? 8}s (${ability.health ?? 12} health each); they walk at the enemy, block its projectiles, and each hit lands`;
      break;
    }
    default:
      shape = ability.radius === undefined ? "cast on yourself" : `cast on yourself, also hits an enemy within ${ability.radius}`;
  }
  const effects = ability.effects.length > 0 ? `; ${describeEffects(ability.effects)}` : "";
  const then = ability.then
    ? `; then ${ability.then.duration ? `leaves ground of radius ${ability.then.radius} for ${ability.then.duration}s` : `bursts in radius ${ability.then.radius}`}: ${describeEffects(ability.then.effects)}`
    : "";
  return `${ability.name}: ${shape}${effects}${then}; cooldown ${ability.cooldown}s`;
}

function cooldownList(state: State, champ: Champ): string {
  return state.specs[champ.seat].abilities
    .map((ability, index) => `${ability.name} ${champ.cooldowns[index] > 0 ? `in ${one(champ.cooldowns[index])}s` : "READY"}`)
    .join(" | ");
}

function dangers(state: State, me: Champ, foe: Champ): string {
  const found: string[] = [];
  for (const shot of state.projectiles) {
    if (shot.seat !== foe.seat) continue;
    const dx = me.x - shot.x;
    const dy = me.y + 1 - shot.y;
    const dz = me.z - shot.z;
    const gap = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (gap < 0.01) continue;
    const heading = (dx * shot.dx + dy * shot.dy + dz * shot.dz) / gap;
    if (heading > 0.9 && gap <= shot.left + 1) {
      const name = untrusted(sanitize(state.specs[foe.seat].abilities[shot.ability].name, 24));
      found.push(`${name} flying at you, hits in ${one(gap / shot.speed)}s`);
    }
  }
  for (const zone of state.zones) {
    if (zone.seat !== foe.seat) continue;
    const dx = me.x - zone.x;
    const dz = me.z - zone.z;
    if (Math.sqrt(dx * dx + dz * dz) <= zone.radius + 0.5) {
      const name = untrusted(sanitize(state.specs[foe.seat].abilities[zone.ability].name, 24));
      if (zone.pulses > 0) found.push(`you stand in ${name}; it keeps hurting for ${one(zone.pulses * FIELD_PULSE)}s unless you walk out`);
      else found.push(`${name} lands on you in ${one(zone.time)}s unless you move or fly`);
    }
  }
  return found.length ? found.join(" | ") : "none";
}

/** Human-readable form of an order, for reports and the viewer. */
export function orderText(state: State, seat: number, order: Order): string {
  const move = order.move === "goto" && order.point ? `go to (${one(order.point[0])}, ${one(order.point[1])})` : order.move;
  if (order.cast < 0) return move;
  const ability = state.specs[seat].abilities[order.cast];
  return `${move} + ${ability ? ability.name : "?"}`;
}

export interface ReportExtras {
  /** The coach's standing orders, oldest first, already cleaned. They hold until the coach changes them. */
  plan: string[];
  /** A call for this moment only ("Dodge!"), or "". */
  call: string;
  /** Which of the two the coach has just said and not yet had an answer to, if either. */
  fresh: "" | "plan" | "call";
  /** Something the coach just typed that the agent has yet to sort into plan or call, or "". */
  asked?: string;
  /** Why the previous answer was rejected, if it was. */
  note: string;
  /** What the enemy champion last said, already cleaned. */
  enemySaid: string;
  dealt: number;
  taken: number;
  /** Names of this champion's reflexes that fired since the last report. */
  reflexes: string[];
}

/** One line about the minions on the field: a champion always knows its own, and sees the enemy's when nothing is in the way. */
function minionLine(state: State, me: Champ): string[] {
  const mine = state.minions.filter((minion) => minion.seat === me.seat).length;
  let theirs = 0;
  let nearest = 1e9;
  for (const minion of state.minions) {
    if (minion.seat === me.seat) continue;
    if (!hasLineOfSight(state.arena, me.x, me.y + EYE_HEIGHT, me.z, minion.x, minion.y + 0.6, minion.z)) continue;
    theirs += 1;
    nearest = Math.min(nearest, Math.sqrt((minion.x - me.x) ** 2 + (minion.z - me.z) ** 2));
  }
  if (mine === 0 && theirs === 0) return [];
  const parts = [];
  if (mine > 0) parts.push(`yours ${mine}`);
  if (theirs > 0) parts.push(`enemy's ${theirs}, nearest ${one(nearest)} away (they hit when they reach you; blasts kill them)`);
  return [`MINIONS: ${parts.join(" | ")}`];
}

/** How far a champion notices a rune, with a clear line to it. */
const RUNE_SIGHT = 13;

function runeLine(state: State, me: Champ, foe: Champ, foeSeen: boolean): string {
  const rune = state.rune;
  const gap = (champ: Champ) => Math.sqrt((champ.x - (rune?.x ?? 0)) ** 2 + (champ.z - (rune?.z ?? 0)) ** 2);
  const ground = rune ? groundAt(state.arena, rune.x, rune.z) : 0;
  if (!rune || gap(me) > RUNE_SIGHT || !hasLineOfSight(state.arena, me.x, me.y + EYE_HEIGHT, me.z, rune.x, ground + 1, rune.z)) {
    return "RUNE: none in sight";
  }
  const gift = rune.kind === "heal" ? `heals ${RUNE_HEAL}` : "resets every cooldown and gives a burst of speed";
  return `RUNE: ${rune.kind} rune (${gift}) at (${rune.x}, ${rune.z}); you are ${one(gap(me))} away${foeSeen ? `, the enemy ${one(gap(foe))}` : ""}. Walk onto it to take it ("move":"rune").`;
}

function arenaLine(state: State): string {
  const { size } = state.arena;
  const toStart = SUDDEN_DEATH_STEP - state.step;
  if (state.ring === 0 && toStart > 8 * STEPS_PER_SECOND) return "";
  if (state.ring === 0) return `SUDDEN DEATH in ${Math.ceil(toStart / STEPS_PER_SECOND)}s: the island's edge will start falling into lava, ring by ring. Move toward the centre (${size / 2}, ${size / 2}).`;
  const more = state.ring < maxRings(state.arena) ? ` Another ring falls every ${RING_EVERY_STEPS / STEPS_PER_SECOND}s.` : "";
  return `SUDDEN DEATH: the outer ${state.ring} cells of the island are lava now. Safe ground is x and z from ${state.ring} to ${size - state.ring}.${more}`;
}

/**
 * The report for one champion at the start of a tick.
 * A champion knows only what it can sense: it does not see through pillars and walls, it cannot tell when
 * the enemy's spells are ready, and it notices a rune only when one is in view. Its coach sees everything.
 */
export function describe(state: State, seat: number, extras: ReportExtras): string {
  const me = state.champs[seat];
  const foe = state.champs[1 - seat];
  const tick = Math.floor(state.step / TICK_STEPS);
  const secondsLeft = Math.max(0, Math.round((MATCH_STEPS - state.step) / STEPS_PER_SECOND));
  const range = distanceBetween(me, foe);
  const sight = canSee(state, me, foe);
  const name = untrusted(sanitize(state.specs[foe.seat].name, 20));

  // Is the gap closing or opening?
  const dx = foe.x - me.x;
  const dz = foe.z - me.z;
  const flat = Math.sqrt(dx * dx + dz * dz) || 1;
  const closing = -((foe.vx - me.vx) * dx + (foe.vz - me.vz) * dz) / flat;
  const trend = closing > 1 ? "closing" : closing < -1 ? "opening" : "steady";

  let castState = "";
  if (me.order.cast >= 0) {
    castState = me.castDone ? " (spell was cast)" : " (spell still waiting for range, sight or cooldown)";
  }

  let enemy: string;
  if (foe.stealthTime > 0) enemy = `ENEMY ${name}: HIDDEN by stealth, last seen at (${one(me.seenX)}, ${one(me.seenZ)}). You cannot target it until it casts or is hit.`;
  else if (!sight) enemy = `ENEMY ${name}: OUT OF SIGHT behind cover, somewhere about ${Math.round(range / 4) * 4} away. You cannot tell its health or what it is doing.`;
  else enemy = `ENEMY ${name}: hp ${Math.ceil(foe.hp)}/${foe.maxHp} | shield ${Math.ceil(foe.shield)} | ${standing(state, foe)} | status: ${statusOf(foe)}`;

  const lines = [
    `TICK ${tick} | ${secondsLeft}s left`,
    `YOU: hp ${Math.ceil(me.hp)}/${me.maxHp} | shield ${Math.ceil(me.shield)} | ${standing(state, me)} | status: ${statusOf(me)}`,
    enemy,
    sight ? `RANGE ${one(range)} (${trend}) | line of sight: clear` : "RANGE unknown | line of sight: BLOCKED",
    `YOUR SPELLS: ${cooldownList(state, me)}`,
    `DANGER: ${dangers(state, me, foe)}`,
    runeLine(state, me, foe, sight),
    ...minionLine(state, me),
    `SINCE LAST TICK: you dealt ${Math.round(extras.dealt)}, you took ${Math.round(extras.taken)}${extras.reflexes.length ? ` | your reflexes fired: ${extras.reflexes.join(", ")}` : ""}`,
    `YOUR CURRENT ORDER: ${orderText(state, seat, me.order)}${castState}`,
  ];
  const arena = arenaLine(state);
  if (arena) lines.push(arena);
  if (extras.note) lines.push(`YOUR LAST ANSWER WAS REJECTED: ${extras.note}`);
  if (extras.enemySaid) lines.push(`ENEMY SAID: ${untrusted(extras.enemySaid)}`);
  if (extras.plan.length > 0) {
    lines.push("COACH'S PLAN (standing orders: follow every line, every turn, until the coach changes them):");
    extras.plan.forEach((line, index) => {
      const fresh = extras.fresh === "plan" && index === extras.plan.length - 1;
      lines.push(`  ${index + 1}. "${line}"${fresh ? " (new)" : ""}`);
    });
  }
  if (extras.call) lines.push(`COACH CALLS, RIGHT NOW: "${extras.call}"${extras.fresh === "call" ? " (new)" : ""}`);
  if (extras.asked) lines.push(`COACH JUST SAID (new): "${extras.asked}"`);
  if (extras.plan.length === 0 && !extras.call && !extras.asked) lines.push("COACH: (silent)");
  return lines.join("\n");
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Compact picture of the fight for viewers. */
export function snapshot(state: State) {
  return {
    s: state.step,
    c: state.champs.map((champ) => ({
      x: round(champ.x),
      y: round(champ.y),
      z: round(champ.z),
      fx: round(champ.fx),
      fz: round(champ.fz),
      hp: round(champ.hp),
      sh: round(champ.shield),
      slow: champ.slowTime > 0,
      root: champ.rootTime > 0,
      mute: champ.silenceTime > 0,
      burn: champ.burnTime > 0,
      fast: champ.hasteTime > 0,
      hide: champ.stealthTime > 0,
      fly: champ.flyTime > 0,
      mv: Math.abs(champ.vx) + Math.abs(champ.vz) > 0.2,
      cd: champ.cooldowns.map(round),
    })),
    p: state.projectiles.map((shot) => ({
      id: shot.id,
      seat: shot.seat,
      a: shot.ability,
      x: round(shot.x),
      y: round(shot.y),
      z: round(shot.z),
    })),
    z: state.zones.map((zone) => ({
      id: zone.id,
      seat: zone.seat,
      a: zone.ability,
      x: round(zone.x),
      y: round(zone.y),
      z: round(zone.z),
      r: zone.radius,
      t: round(zone.time),
      /** Seconds a lingering field has left, or 0 for a blast that is about to land. */
      f: zone.pulses > 0 ? round((zone.pulses - 1) * FIELD_PULSE + zone.time) : 0,
    })),
    wl: state.walls.map((wall) => ({ id: wall.id, seat: wall.seat, a: wall.ability, c: wall.cells, t: round(wall.time) })),
    m: state.minions.map((minion) => ({
      id: minion.id,
      seat: minion.seat,
      a: minion.ability,
      x: round(minion.x),
      y: round(minion.y),
      z: round(minion.z),
      fx: round(minion.fx),
      fz: round(minion.fz),
      /** Share of its health left, 0 to 1. */
      hp: round(Math.max(0, minion.hp) / (state.specs[minion.seat].abilities[minion.ability]?.health ?? 12)),
    })),
    rn: state.rune,
    rg: state.ring,
    e: state.events,
    w: state.winner,
  };
}

export type Snapshot = ReturnType<typeof snapshot>;
