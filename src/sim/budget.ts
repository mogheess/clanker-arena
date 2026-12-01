// The point budget for abilities.
// Every ability is built from the same blocks and must fit the same budget, so a spell
// that hits harder has to give up range, speed or cooldown. The server uses this to
// accept or reject records; the designing agent reads the same numbers as text.

import { ARRIVALS, FIELD_PULSE, FORMS, IMPACTS, TRAILS, type Ability, type Effect } from "./types";

export const ABILITY_BUDGET = 60;
/** A champion carries five to ten spells. */
export const ABILITIES_MIN = 5;
export const ABILITIES_MAX = 10;
/** All of a champion's spells together must fit this, so a bigger kit means cheaper spells. */
export const KIT_BUDGET = 300;

/** Allowed range for every number in an ability record: [lowest, highest]. */
export const LIMITS = {
  range: [2, 14],
  coneRange: [2, 6],
  radius: [1, 4],
  speed: [8, 24],
  count: [1, 5],
  homing: [0, 1],
  delay: [0.5, 2],
  duration: [2, 6],
  summonCount: [1, 4],
  summonDuration: [4, 12],
  summonRange: [0, 10],
  health: [5, 40],
  length: [1, 5],
  cooldown: [2, 30],
  damage: [1, 40],
  drain: [1, 20],
  burnRate: [1, 10],
  burnDuration: [1, 5],
  heal: [1, 30],
  shieldAmount: [5, 40],
  shieldDuration: [1, 6],
  slowFactor: [0.3, 0.9],
  slowDuration: [0.5, 4],
  root: [0.5, 2.5],
  silence: [0.5, 3],
  pull: [1, 9],
  push: [1, 8],
  dash: [2, 9],
  blink: [2, 9],
  fly: [1, 5],
  hasteFactor: [1.2, 1.8],
  hasteDuration: [1, 5],
  stealth: [1, 5],
} as const;

export const NAME_MAX = 24;
export const EFFECTS_MAX = 3;
/** A flight spell's cooldown must be at least this many times its duration, so nobody stays airborne forever. */
export const FLY_COOLDOWN_FACTOR = 3;
/** The same rule for stealth. */
export const STEALTH_COOLDOWN_FACTOR = 3;

const SELF_EFFECTS: ReadonlyArray<Effect["type"]> = ["shield", "heal", "dash", "blink", "fly", "haste", "stealth"];
export const landsOnCaster = (effect: Effect) => SELF_EFFECTS.includes(effect.type);
/** Effects a lingering field may carry. It touches the enemy twice a second, so it stays simple. */
export const FIELD_EFFECTS: ReadonlyArray<Effect["type"]> = ["damage", "slow"];

export function effectCost(effect: Effect): number {
  switch (effect.type) {
    case "damage":
      return effect.amount * 2;
    case "drain":
      return effect.amount * 3;
    case "burn":
      return effect.perSecond * effect.duration * 1.6;
    case "slow":
      return (1 - effect.factor) * effect.duration * 16;
    case "root":
      return effect.duration * 14;
    case "silence":
      return effect.duration * 10;
    case "pull":
      return effect.strength * 4;
    case "push":
      return effect.strength * 3;
    case "heal":
      return effect.amount * 3.5;
    case "shield":
      return effect.amount * 1.2 + effect.duration * 2;
    case "dash":
      return effect.distance * 3;
    case "blink":
      return effect.distance * 4;
    case "fly":
      return effect.duration * 9;
    case "haste":
      return (effect.factor - 1) * effect.duration * 12;
    case "stealth":
      return effect.duration * 8;
  }
}

/** Seconds between a minion's hits. The engine uses the same number. */
export const MINION_HIT_EVERY = 1.2;

const pulses = (duration: number) => Math.max(1, Math.round(duration / FIELD_PULSE));
/** A field touches the enemy many times, but the enemy can walk out, so each touch counts for less. */
const fieldSpread = (radius: number, duration: number) => (0.6 + radius / 4) * pulses(duration) * 0.4;

/** How much easier a shape makes it to land effects on the enemy. */
export function deliveryFactor(ability: Ability): number {
  switch (ability.shape) {
    case "line":
      return (
        (0.6 + ability.range / 20) *
        (0.8 + (ability.speed ?? 14) / 40) *
        (1 + 0.6 * ((ability.count ?? 1) - 1)) *
        (1 + 0.6 * (ability.homing ?? 0))
      );
    case "target":
      return 1 + ability.range / 12;
    case "cone":
      return 0.75 + ability.range / 12;
    case "area":
      return (0.6 + ability.range / 20) * (0.6 + (ability.radius ?? 2) / 4) * (1.4 - (ability.delay ?? 0.8) * 0.5);
    case "field":
      return (0.6 + ability.range / 20) * fieldSpread(ability.radius ?? 2, ability.duration ?? 3);
    case "wall":
      return 0.5;
    case "summon":
      return 1 + ability.range / 20;
    case "self":
      return ability.radius === undefined ? 1 : 0.5 + ability.radius / 5;
  }
}

export interface Cost {
  total: number;
  /** Points from effects that land on the caster, plus the wall itself. */
  caster: number;
  /** Points from effects that land on the enemy, before delivery. */
  enemy: number;
  delivery: number;
  /** Points from the follow-up burst or field. */
  follow: number;
  cooldown: number;
}

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

export function abilityCost(ability: Ability): Cost {
  let caster = 0;
  let enemy = 0;
  for (const effect of ability.effects) {
    if (landsOnCaster(effect)) caster += effectCost(effect);
    else enemy += effectCost(effect);
  }
  if (ability.shape === "wall") caster += (ability.length ?? 3) * (ability.duration ?? 4) * 1.5;
  const delivery = deliveryFactor(ability);
  if (ability.shape === "summon") {
    // Minions hit again and again, but they are slow and can be killed, so each possible hit counts for less.
    const count = ability.count ?? 1;
    const hits = (ability.duration ?? 8) / MINION_HIT_EVERY;
    const bodies = (ability.health ?? 12) * count * 0.4;
    const strikes = enemy * count * hits * 0.3;
    const pace = Math.sqrt(4 / ability.cooldown);
    return {
      total: round((strikes + bodies) * delivery * pace, 1),
      caster: round(bodies, 1),
      enemy: round(strikes, 1),
      delivery: round(delivery, 2),
      follow: 0,
      cooldown: round(pace, 2),
    };
  }
  let follow = 0;
  if (ability.then) {
    const points = ability.then.effects.reduce((sum, effect) => sum + effectCost(effect), 0);
    const spread = ability.then.duration ? fieldSpread(ability.then.radius, ability.then.duration) : 0.5 + ability.then.radius / 4;
    follow = points * spread * delivery;
  }
  const cooldown = Math.sqrt(4 / ability.cooldown);
  return {
    total: round((caster + enemy * delivery + follow) * cooldown, 1),
    caster: round(caster, 1),
    enemy: round(enemy, 1),
    delivery: round(delivery, 2),
    follow: round(follow, 1),
    cooldown: round(cooldown, 2),
  };
}

const span = (limit: readonly [number, number]) => `${limit[0]} to ${limit[1]}`;

/** The rules above written out for the agent that designs abilities. Built from the same numbers the server checks. */
export function forgeGuide(): string {
  const L = LIMITS;
  return `SPELL RECORD
One JSON object. Leave out the keys a shape does not use.
{"name": "...", "shape": "...", "range": n, "speed": n, "count": n, "homing": n, "radius": n, "delay": n, "duration": n, "length": n, "health": n, "effects": [ ... ], "then": { ... }, "cooldown": n, "color": "#rrggbb", "vfx": { ... }}
- name: 2 to ${NAME_MAX} characters, letters, digits, spaces and plain punctuation only.
- effects: up to ${EFFECTS_MAX} effects, each type at most once. A wall may have none; every other spell needs at least one.
- cooldown: ${span(L.cooldown)} seconds. A champion casts at most one spell every 2 seconds.

SHAPES
- "line": projectiles that fly straight. Can be dodged, blocked by terrain. range ${span(L.range)}, speed ${span(L.speed)}. Optional count ${span(L.count)} (a fan of projectiles, each carrying the full effects) and homing ${span(L.homing)} (how hard they curve toward the enemy).
- "target": hits the enemy instantly when in range with a clear line of sight. range ${span(L.range)}.
- "cone": a short instant sweep in front of the caster: a breath, a cleave, a shout. range ${span(L.coneRange)}.
- "area": a blast that lands on a spot after a delay. range ${span(L.range)}, radius ${span(L.radius)}, delay ${span(L.delay)} seconds.
- "field": a patch of ground that lingers and touches an enemy inside it every ${FIELD_PULSE} seconds. range ${span(L.range)}, radius ${span(L.radius)}, duration ${span(L.duration)} seconds. Only damage and slow; the damage amount is dealt on every touch, so keep it small (1 to 8).
- "wall": blocks rise from the ground for a while. They stop walking, sight and projectiles; a champion standing there is lifted on top. range ${span(L.range)}, length ${span(L.length)} blocks, duration ${span(L.duration)} seconds. Enemy effects hit only an enemy standing where it rises.
- "summon": raises minions that walk at the enemy and hit it every ${MINION_HIT_EVERY} seconds with the spell's effects: skeletons, wolves, wisps, a golem. They are slow and mindless, block enemy projectiles with their bodies, and die to blasts. count ${span(L.summonCount)} minions, health ${span(L.health)} each, duration ${span(L.summonDuration)} seconds, range ${span(L.summonRange)} (0 raises them beside the caster; more lets them rise near the enemy). Enemy effects only, and damage or drain is required; keep the damage per hit small (2 to 10). No follow-up. The vfx form is the minion's look: "skull" makes skeletons, or build the creature with custom boxes.
- "self": applied to the caster. No range. Add a radius (${span(L.radius)}) if it also hits an enemy standing close.

EFFECTS ON THE ENEMY
- {"type": "damage", "amount": ${span(L.damage)}}
- {"type": "drain", "amount": ${span(L.drain)}}  damage that heals the caster for the same amount
- {"type": "burn", "perSecond": ${span(L.burnRate)}, "duration": ${span(L.burnDuration)}}  damage over time: fire, poison, bleeding
- {"type": "slow", "factor": ${span(L.slowFactor)}, "duration": ${span(L.slowDuration)}}  factor is the speed multiplier, so 0.5 means half speed
- {"type": "root", "duration": ${span(L.root)}}  cannot walk, can still cast
- {"type": "silence", "duration": ${span(L.silence)}}  cannot cast
- {"type": "pull", "strength": ${span(L.pull)}}  drags the enemy toward the caster and knocks a flyer out of the air
- {"type": "push", "strength": ${span(L.push)}}  knocks the enemy away; can throw them into lava

EFFECTS ON THE CASTER (allowed in any shape; they happen at the moment of casting)
- {"type": "shield", "amount": ${span(L.shieldAmount)}, "duration": ${span(L.shieldDuration)}}
- {"type": "heal", "amount": ${span(L.heal)}}
- {"type": "dash", "distance": ${span(L.dash)}}  a fast run along the ground
- {"type": "blink", "distance": ${span(L.blink)}}  teleport; can land on top of pillars and walls
- {"type": "fly", "duration": ${span(L.fly)}}  cooldown must be at least ${FLY_COOLDOWN_FACTOR} times the duration
- {"type": "haste", "factor": ${span(L.hasteFactor)}, "duration": ${span(L.hasteDuration)}}
- {"type": "stealth", "duration": ${span(L.stealth)}}  the enemy cannot see or target the caster until it casts or is hit; cooldown at least ${STEALTH_COOLDOWN_FACTOR} times the duration

FOLLOW-UP ("then", optional, only for line, target, cone and area)
What the spell leaves where it lands. {"radius": ${span(L.radius)}, "effects": [enemy effects]} is an instant burst (an exploding fireball). Add "duration": ${span(L.duration)} to make it a lingering field instead (burning ground; damage and slow only). An area spell's follow-up must be a field.

LOOK ("vfx", required). It changes only what players see, so make it fit the idea.
{"form": one of ${FORMS.join(" | ")}, "trail": one of ${TRAILS.join(" | ")}, "impact": one of ${IMPACTS.join(" | ")}, "arrival": one of ${ARRIVALS.join(" | ")}, "color2": "#rrggbb"}
- form: what flies, falls or rises. trail: what it leaves behind. impact: how it lands.
- arrival: how an area, field or wall appears. "fall" drops from the sky, "rise" erupts from the ground, "strike" is a bolt from above, "swirl" spins in, "bloom" spreads outward.
- Optional "custom": up to 12 boxes that replace the form with your own voxel shape, each {"x","y","z" from -0.8 to 0.8, "w","h","d" from 0.05 to 1, "color": "#rrggbb", "glow": true or false}. Use it when no form fits: a swan, an anchor, a tiny moon.

BUDGET: at most ${ABILITY_BUDGET} points per spell.
cost = (caster points + enemy points x delivery + follow-up points) x sqrt(4 / cooldown)
Effect points: damage = amount x 2 | drain = amount x 3 | burn = perSecond x duration x 1.6 | slow = (1 - factor) x duration x 16 | root = duration x 14 | silence = duration x 10 | pull = strength x 4 | push = strength x 3 | heal = amount x 3.5 | shield = amount x 1.2 + duration x 2 | dash = distance x 3 | blink = distance x 4 | fly = duration x 9 | haste = (factor - 1) x duration x 12 | stealth = duration x 8
Delivery: line = (0.6 + range / 20) x (0.8 + speed / 40) x (1 + 0.6 x (count - 1)) x (1 + 0.6 x homing) | target = 1 + range / 12 | cone = 0.75 + range / 12 | area = (0.6 + range / 20) x (0.6 + radius / 4) x (1.4 - delay x 0.5) | field = (0.6 + range / 20) x (0.6 + radius / 4) x (duration x 2) x 0.4 | wall = 0.5, plus length x duration x 1.5 caster points for the wall itself | self with a radius = 0.5 + radius / 5
Summon is counted differently: cost = (enemy effect points x count x (duration / ${MINION_HIT_EVERY}) x 0.3 + health x count x 0.4) x (1 + range / 20) x sqrt(4 / cooldown)
Follow-up points = its effect points x delivery of the main spell x (0.5 + radius / 4 for a burst, or (0.6 + radius / 4) x (duration x 2) x 0.4 for a field)
So a stronger effect must be paid for with shorter range, a slower projectile, a longer delay or a longer cooldown.

EXAMPLES
{"name": "Frost Comet", "shape": "area", "range": 9, "radius": 2.5, "delay": 0.8, "effects": [{"type": "damage", "amount": 12}], "then": {"radius": 2.5, "duration": 3, "effects": [{"type": "slow", "factor": 0.5, "duration": 1}]}, "cooldown": 9, "color": "#9fe3ff", "vfx": {"form": "shard", "trail": "frost", "impact": "shatter", "arrival": "fall", "color2": "#ffffff"}}
{"name": "Swarm of Wasps", "shape": "line", "range": 10, "speed": 12, "count": 4, "homing": 0.8, "effects": [{"type": "damage", "amount": 3}, {"type": "burn", "perSecond": 2, "duration": 2}], "cooldown": 7, "color": "#ffd24a", "vfx": {"form": "arrow", "trail": "sparks", "impact": "burst", "arrival": "swirl", "color2": "#3a2a00"}}
{"name": "Raise Skeletons", "shape": "summon", "range": 0, "count": 3, "health": 10, "duration": 8, "effects": [{"type": "damage", "amount": 4}], "cooldown": 14, "color": "#e6e0c8", "vfx": {"form": "skull", "trail": "smoke", "impact": "shatter", "arrival": "rise", "color2": "#7dffb0"}}`;
}
