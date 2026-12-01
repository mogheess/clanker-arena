// Strict validation of ability records.
// An agent proposes a record; the server accepts it only if it matches the schema,
// follows the shape rules and fits the point budget. Everything else is rejected
// with reasons the agent can act on.

import { z } from "zod";
import {
  ABILITY_BUDGET,
  abilityCost,
  EFFECTS_MAX,
  FIELD_EFFECTS,
  FLY_COOLDOWN_FACTOR,
  landsOnCaster,
  LIMITS,
  NAME_MAX,
  STEALTH_COOLDOWN_FACTOR,
  type Cost,
} from "../sim/budget";
import { isClean, sanitize } from "../sim/text";
import { ARRIVALS, FORMS, IMPACTS, SHAPES, TRAILS, type Ability, type Box, type Effect, type Follow, type Vfx } from "../sim/types";

const within = (limit: readonly [number, number]) => z.number().min(limit[0]).max(limit[1]);
export const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const EffectSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("damage"), amount: within(LIMITS.damage) }),
  z.strictObject({ type: z.literal("drain"), amount: within(LIMITS.drain) }),
  z.strictObject({ type: z.literal("burn"), perSecond: within(LIMITS.burnRate), duration: within(LIMITS.burnDuration) }),
  z.strictObject({ type: z.literal("slow"), factor: within(LIMITS.slowFactor), duration: within(LIMITS.slowDuration) }),
  z.strictObject({ type: z.literal("root"), duration: within(LIMITS.root) }),
  z.strictObject({ type: z.literal("silence"), duration: within(LIMITS.silence) }),
  z.strictObject({ type: z.literal("pull"), strength: within(LIMITS.pull) }),
  z.strictObject({ type: z.literal("push"), strength: within(LIMITS.push) }),
  z.strictObject({ type: z.literal("heal"), amount: within(LIMITS.heal) }),
  z.strictObject({ type: z.literal("shield"), amount: within(LIMITS.shieldAmount), duration: within(LIMITS.shieldDuration) }),
  z.strictObject({ type: z.literal("dash"), distance: within(LIMITS.dash) }),
  z.strictObject({ type: z.literal("blink"), distance: within(LIMITS.blink) }),
  z.strictObject({ type: z.literal("fly"), duration: within(LIMITS.fly) }),
  z.strictObject({ type: z.literal("haste"), factor: within(LIMITS.hasteFactor), duration: within(LIMITS.hasteDuration) }),
  z.strictObject({ type: z.literal("stealth"), duration: within(LIMITS.stealth) }),
]);

/** A box of a custom voxel shape. `reach` bounds its position, `size` its sides. */
export const boxSchema = (reach: number, size: readonly [number, number]) => ({
  x: z.number().min(-reach).max(reach),
  y: z.number().min(-reach).max(reach),
  z: z.number().min(-reach).max(reach),
  w: within(size),
  h: within(size),
  d: within(size),
  color: Color,
  glow: z.boolean().optional(),
});

const VfxSchema = z.strictObject({
  form: z.enum(FORMS),
  trail: z.enum(TRAILS),
  impact: z.enum(IMPACTS),
  arrival: z.enum(ARRIVALS),
  color2: Color,
  custom: z.array(z.strictObject(boxSchema(0.8, [0.05, 1]))).max(12).optional(),
});

const FollowSchema = z.strictObject({
  radius: within(LIMITS.radius),
  duration: within(LIMITS.duration).optional(),
  effects: z.array(EffectSchema).min(1).max(2),
});

const AbilitySchema = z.strictObject({
  name: z.string().min(1).max(80),
  shape: z.enum(SHAPES),
  range: z.number().min(0).max(LIMITS.range[1]).optional(),
  speed: within(LIMITS.speed).optional(),
  count: z.number().int().min(LIMITS.count[0]).max(LIMITS.count[1]).optional(),
  homing: within(LIMITS.homing).optional(),
  radius: within(LIMITS.radius).optional(),
  delay: within(LIMITS.delay).optional(),
  // Fields and walls last 2 to 6 seconds, minions up to 12; the per-shape limit is checked below.
  duration: z.number().min(LIMITS.duration[0]).max(LIMITS.summonDuration[1]).optional(),
  health: within(LIMITS.health).optional(),
  length: z.number().int().min(LIMITS.length[0]).max(LIMITS.length[1]).optional(),
  // A wall needs no effects, and agents often leave the key out for one.
  effects: z.array(EffectSchema).max(EFFECTS_MAX).default([]),
  then: FollowSchema.optional(),
  cooldown: within(LIMITS.cooldown),
  color: Color,
  vfx: VfxSchema.optional(),
});

export type AbilityCheck = { ok: true; ability: Ability; cost: Cost } | { ok: false; reasons: string[] };

const tenth = (value: number) => Math.round(value * 10) / 10;
const hundredth = (value: number) => Math.round(value * 100) / 100;

function tidyEffect(effect: Effect): Effect {
  const copy: Record<string, unknown> = { type: effect.type };
  for (const [key, value] of Object.entries(effect)) if (typeof value === "number") copy[key] = tenth(value);
  return copy as Effect;
}

export function tidyBox<T extends Box>(box: T): T {
  const copy = { ...box, color: box.color.toLowerCase() };
  for (const key of ["x", "y", "z", "w", "h", "d"] as const) copy[key] = hundredth(box[key]);
  if (!box.glow) delete copy.glow;
  return copy;
}

const repeats = (effects: Effect[]) => new Set(effects.map((effect) => effect.type)).size !== effects.length;

/**
 * Checks a proposed ability. `otherNames` are the names of the champion's other abilities,
 * which the new one must not repeat (orders refer to spells by name).
 */
export function validateAbility(raw: unknown, otherNames: string[] = []): AbilityCheck {
  const parsed = AbilitySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      reasons: parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "record"}: ${issue.message}`),
    };
  }
  const data = parsed.data;
  const reasons: string[] = [];
  const shape = data.shape;

  const name = sanitize(data.name, NAME_MAX);
  if (name.length < 2) reasons.push("name: needs at least 2 plain characters");
  if (!isClean(name)) reasons.push("name: contains a word that is not allowed");
  const simple = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (otherNames.some((other) => simple(other) === simple(name))) reasons.push("name: the champion already has a spell with this name");

  if (repeats(data.effects)) reasons.push("effects: each effect type may appear only once");
  if (data.effects.length === 0 && shape !== "wall") reasons.push("effects: this spell needs at least one effect");
  const onEnemy = data.effects.filter((effect) => !landsOnCaster(effect));

  // Keep only the fields each shape uses, so a stray field never changes how a spell behaves.
  const color = data.color.toLowerCase();
  const vfx: Vfx = data.vfx
    ? {
        form: data.vfx.form,
        trail: data.vfx.trail,
        impact: data.vfx.impact,
        arrival: data.vfx.arrival,
        color2: data.vfx.color2.toLowerCase(),
        ...(data.vfx.custom && data.vfx.custom.length > 0 ? { custom: data.vfx.custom.map(tidyBox) } : {}),
      }
    : { form: "orb", trail: "sparks", impact: "burst", arrival: "fall", color2: color };
  const ability: Ability = { name, shape, range: 0, effects: data.effects.map(tidyEffect), cooldown: tenth(data.cooldown), color, vfx };

  if (shape === "self") {
    if (onEnemy.length > 0 && data.radius === undefined) reasons.push("radius: a self spell that affects the enemy needs a radius");
    if (onEnemy.length > 0 && data.radius !== undefined) ability.radius = tenth(data.radius);
  } else {
    const limit = shape === "cone" ? LIMITS.coneRange : shape === "summon" ? LIMITS.summonRange : LIMITS.range;
    if (data.range === undefined || data.range < limit[0] || data.range > limit[1]) {
      reasons.push(`range: ${shape} spells need a range from ${limit[0]} to ${limit[1]}`);
    } else {
      ability.range = tenth(data.range);
    }
    if (shape === "line") {
      ability.speed = tenth(data.speed ?? 14);
      if (data.count !== undefined && data.count > 1) ability.count = data.count;
      if (data.homing !== undefined && data.homing > 0) ability.homing = hundredth(data.homing);
    }
    if (shape === "area") {
      ability.radius = tenth(data.radius ?? 2);
      ability.delay = tenth(data.delay ?? 0.8);
    }
    if (shape === "field") {
      ability.radius = tenth(data.radius ?? 2);
      ability.duration = tenth(data.duration ?? 3);
      const wrong = onEnemy.filter((effect) => !FIELD_EFFECTS.includes(effect.type));
      if (wrong.length > 0) reasons.push(`effects: a field can only carry ${FIELD_EFFECTS.join(" and ")} on the enemy, not ${wrong.map((effect) => effect.type).join(", ")}`);
    }
    if (shape === "wall") {
      ability.length = data.length ?? 3;
      ability.duration = tenth(data.duration ?? 4);
    }
    if ((shape === "field" || shape === "wall") && data.duration !== undefined && data.duration > LIMITS.duration[1]) {
      reasons.push(`duration: a ${shape} lasts ${LIMITS.duration[0]} to ${LIMITS.duration[1]} seconds`);
    }
    if (shape === "summon") {
      const count = data.count ?? 1;
      const duration = data.duration ?? 8;
      if (count > LIMITS.summonCount[1]) reasons.push(`count: a summon raises ${LIMITS.summonCount[0]} to ${LIMITS.summonCount[1]} minions`);
      if (duration < LIMITS.summonDuration[0]) reasons.push(`duration: minions last ${LIMITS.summonDuration[0]} to ${LIMITS.summonDuration[1]} seconds`);
      ability.count = count;
      ability.duration = tenth(duration);
      ability.health = tenth(data.health ?? 12);
      const onCaster = data.effects.filter(landsOnCaster);
      if (onCaster.length > 0) reasons.push(`effects: a summon carries only enemy effects, not ${onCaster.map((effect) => effect.type).join(", ")}`);
      if (!data.effects.some((effect) => effect.type === "damage" || effect.type === "drain")) reasons.push("effects: minions need damage or drain to hit with");
    }
  }

  if (data.then) {
    if (shape === "self" || shape === "field" || shape === "wall" || shape === "summon") {
      reasons.push(`then: a ${shape} spell cannot have a follow-up`);
    } else {
      const then: Follow = { radius: tenth(data.then.radius), effects: data.then.effects.map(tidyEffect) };
      if (data.then.duration !== undefined) then.duration = tenth(data.then.duration);
      if (repeats(data.then.effects)) reasons.push("then.effects: each effect type may appear only once");
      const onCaster = data.then.effects.filter(landsOnCaster);
      if (onCaster.length > 0) reasons.push(`then.effects: ${onCaster.map((effect) => effect.type).join(", ")} cannot be in a follow-up; put caster effects in the main effects`);
      if (shape === "area" && then.duration === undefined) reasons.push("then: an area spell's follow-up must be a field; give it a duration");
      if (then.duration !== undefined) {
        const wrong = data.then.effects.filter((effect) => !landsOnCaster(effect) && !FIELD_EFFECTS.includes(effect.type));
        if (wrong.length > 0) reasons.push(`then.effects: a lingering field can only carry ${FIELD_EFFECTS.join(" and ")}, not ${wrong.map((effect) => effect.type).join(", ")}`);
      }
      ability.then = then;
    }
  }

  for (const effect of data.effects) {
    if (effect.type === "fly" && data.cooldown < effect.duration * FLY_COOLDOWN_FACTOR) {
      reasons.push(`cooldown: a flight of ${effect.duration}s needs a cooldown of at least ${tenth(effect.duration * FLY_COOLDOWN_FACTOR)}s`);
    }
    if (effect.type === "stealth" && data.cooldown < effect.duration * STEALTH_COOLDOWN_FACTOR) {
      reasons.push(`cooldown: stealth of ${effect.duration}s needs a cooldown of at least ${tenth(effect.duration * STEALTH_COOLDOWN_FACTOR)}s`);
    }
  }

  if (reasons.length > 0) return { ok: false, reasons };

  const cost = abilityCost(ability);
  if (cost.total > ABILITY_BUDGET) {
    return {
      ok: false,
      reasons: [
        `budget: "${name}" costs ${cost.total} points and the limit is ${ABILITY_BUDGET} ` +
          `(caster ${cost.caster} + enemy ${cost.enemy} x delivery ${cost.delivery} + follow-up ${cost.follow}, all x cooldown factor ${cost.cooldown}). ` +
          `Weaken an effect, shorten the range, slow or thin out the projectiles, lengthen the delay or lengthen the cooldown.`,
      ],
    };
  }
  return { ok: true, ability, cost };
}
