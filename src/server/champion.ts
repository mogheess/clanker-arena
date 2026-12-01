// Strict validation of whole champions: name, personality, look, spells, lessons and reflexes.
// A champion lives on its owner's machine. Every time one enters a room the server checks
// all of it again here, so nothing a browser or an agent sends is ever trusted as it is.

import { z } from "zod";
import { ABILITIES_MAX, ABILITIES_MIN, abilityCost, KIT_BUDGET } from "../sim/budget";
import { toSpec } from "../sim/content";
import { REFLEX_LOADOUT } from "../sim/sim";
import { isClean, sanitize } from "../sim/text";
import {
  AURAS,
  BACKS,
  BOX_SLOTS,
  FRAMES,
  HEADS,
  STANCES,
  TRIGGERS,
  WEAPONS,
  type Ability,
  type ChampionSpec,
  type Frame,
  type Look,
  type Reflex,
  type TriggerType,
} from "../sim/types";
import { boxSchema, Color, tidyBox, validateAbility } from "./ability";

export const CHAMPION_NAME_MAX = 16;
export const PERSONALITY_MAX = 240;
export const LESSON_MAX = 160;
export const LESSONS_MAX = 8;
export const REFLEXES_MAX = 8;
export const CUSTOM_BOXES_MAX = 40;

/** Triggers that carry a number, and the range that number may take. */
const TRIGGER_VALUES: Partial<Record<TriggerType, readonly [number, number]>> = {
  enemy_within: [1, 14],
  enemy_beyond: [1, 14],
  hp_below: [5, 95],
  enemy_hp_below: [5, 95],
};

const simple = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

// ---------- look ----------

const LookSchema = z.strictObject({
  skin: Color,
  primary: Color,
  secondary: Color,
  glow: Color,
  head: z.enum(HEADS),
  weapon: z.enum(WEAPONS),
  back: z.enum(BACKS),
  aura: z.enum(AURAS),
  custom: z.array(z.strictObject({ slot: z.enum(BOX_SLOTS), ...boxSchema(1.2, [0.04, 1.2]) })).max(CUSTOM_BOXES_MAX).optional(),
});

export type LookCheck = { ok: true; look: Look } | { ok: false; reasons: string[] };

export function validateLook(raw: unknown): LookCheck {
  const parsed = LookSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reasons: parsed.error.issues.slice(0, 5).map((issue) => `look.${issue.path.join(".")}: ${issue.message}`) };
  }
  const data = parsed.data;
  return {
    ok: true,
    look: {
      skin: data.skin.toLowerCase(),
      primary: data.primary.toLowerCase(),
      secondary: data.secondary.toLowerCase(),
      glow: data.glow.toLowerCase(),
      head: data.head,
      weapon: data.weapon,
      back: data.back,
      aura: data.aura,
      custom: (data.custom ?? []).map(tidyBox),
    },
  };
}

// ---------- reflexes ----------

const ReflexSchema = z.strictObject({
  name: z.string().min(1).max(60),
  when: z.strictObject({ type: z.enum(TRIGGERS), value: z.number().optional() }),
  cast: z.string().max(60).nullable().optional(),
  move: z.enum(STANCES).nullable().optional(),
  on: z.boolean().optional(),
});

export type ReflexCheck = { ok: true; reflex: Reflex } | { ok: false; reasons: string[] };

/** Checks one reflex against the champion's spell names. */
export function validateReflex(raw: unknown, abilities: Ability[]): ReflexCheck {
  const parsed = ReflexSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reasons: parsed.error.issues.slice(0, 3).map((issue) => `reflex.${issue.path.join(".")}: ${issue.message}`) };
  }
  const data = parsed.data;
  const reasons: string[] = [];
  const name = sanitize(data.name, 24);
  if (name.length < 2 || !isClean(name)) reasons.push("reflex name: needs 2 to 24 plain, clean characters");

  const reflex: Reflex = { name, when: { type: data.when.type }, on: data.on ?? true };
  const limit = TRIGGER_VALUES[data.when.type];
  if (limit) {
    if (data.when.value === undefined || data.when.value < limit[0] || data.when.value > limit[1]) {
      reasons.push(`reflex "${name}": ${data.when.type} needs a value from ${limit[0]} to ${limit[1]}`);
    } else {
      reflex.when.value = Math.round(data.when.value * 10) / 10;
    }
  }
  if (data.cast) {
    const found = abilities.find((ability) => simple(ability.name) === simple(data.cast!));
    if (!found) reasons.push(`reflex "${name}": the champion has no spell called "${sanitize(data.cast, 24)}"; its spells are ${abilities.map((a) => a.name).join(", ")}`);
    else reflex.cast = found.name;
  }
  if (data.move) reflex.move = data.move;
  if (!data.cast && !data.move) reasons.push(`reflex "${name}": needs a spell to cast, a stance to move to, or both`);
  return reasons.length > 0 ? { ok: false, reasons } : { ok: true, reflex };
}

/** Cleans a lesson. Returns an empty string when it should be dropped. */
export function cleanLesson(raw: unknown): string {
  const text = sanitize(raw, LESSON_MAX);
  return text.length >= 4 && isClean(text) ? text : "";
}

// ---------- whole champion ----------

const RecordSchema = z.object({
  name: z.string().min(1).max(80),
  personality: z.string().max(1000).optional(),
  frame: z.enum(Object.keys(FRAMES) as [Frame, ...Frame[]]),
  look: z.unknown(),
  abilities: z.array(z.unknown()).min(ABILITIES_MIN).max(ABILITIES_MAX),
  lessons: z.array(z.unknown()).max(40).optional(),
  reflexes: z.array(z.unknown()).max(40).optional(),
});

export type ChampionCheck = { ok: true; spec: ChampionSpec; notes: string[] } | { ok: false; reasons: string[] };

/**
 * Checks a whole champion. Problems with the name, look or spells reject it.
 * Lessons and reflexes that fail are dropped and listed in `notes`, because a spell
 * a reflex relied on may simply have been replaced.
 */
export function validateChampion(raw: unknown): ChampionCheck {
  const parsed = RecordSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reasons: parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "champion"}: ${issue.message}`) };
  }
  const data = parsed.data;
  const reasons: string[] = [];
  const notes: string[] = [];

  const name = sanitize(data.name, CHAMPION_NAME_MAX);
  if (name.length < 2) reasons.push("name: needs at least 2 plain characters");
  if (!isClean(name)) reasons.push("name: contains a word that is not allowed");
  const personality = sanitize(data.personality ?? "", PERSONALITY_MAX);
  if (!isClean(personality)) reasons.push("personality: contains a word that is not allowed");

  const look = validateLook(data.look);
  if (!look.ok) reasons.push(...look.reasons);

  const abilities: Ability[] = [];
  data.abilities.forEach((entry, slot) => {
    const check = validateAbility(entry, abilities.map((ability) => ability.name));
    if (check.ok) abilities.push(check.ability);
    else reasons.push(...check.reasons.map((reason) => `spell ${slot + 1}: ${reason}`));
  });

  const kit = Math.round(abilities.reduce((sum, ability) => sum + abilityCost(ability).total, 0));
  if (reasons.length === 0 && kit > KIT_BUDGET) {
    reasons.push(`kit: the ${abilities.length} spells cost ${kit} points together and the limit is ${KIT_BUDGET}. A bigger kit needs cheaper spells: weaken some or lengthen their cooldowns.`);
  }

  if (reasons.length > 0 || !look.ok) return { ok: false, reasons };

  const lessons: string[] = [];
  for (const entry of data.lessons ?? []) {
    const lesson = cleanLesson(entry);
    if (lesson && lessons.length < LESSONS_MAX && !lessons.includes(lesson)) lessons.push(lesson);
  }

  const reflexes: Reflex[] = [];
  let switchedOn = 0;
  for (const entry of data.reflexes ?? []) {
    if (reflexes.length >= REFLEXES_MAX) break;
    const check = validateReflex(entry, abilities);
    if (!check.ok) {
      notes.push(...check.reasons);
      continue;
    }
    // Only five reflexes may be switched on at once.
    if (check.reflex.on && switchedOn >= REFLEX_LOADOUT) check.reflex.on = false;
    if (check.reflex.on) switchedOn += 1;
    reflexes.push(check.reflex);
  }

  return { ok: true, spec: toSpec({ name, personality, frame: data.frame, look: look.look, abilities, lessons, reflexes }), notes };
}

// ---------- text for the designing agents ----------

/** The reflex rules, written for the agent that reviews matches. */
export function reflexGuide(): string {
  return `REFLEX RECORD
A reflex is a trained reaction. When its condition holds, the champion acts at once, without waiting 2 seconds for its next decision. A champion takes at most ${REFLEX_LOADOUT} reflexes into a match, each fires at most once every 5 seconds, and the spell must be off cooldown.
{"name": "2 to 24 characters", "when": {"type": "...", "value": n}, "cast": "<one of the champion's spell names>", "move": "<stance>"}
Give "cast", "move", or both.
Conditions ("when.type"):
- "enemy_within" / "enemy_beyond": value is a distance from 1 to 14
- "hp_below" / "enemy_hp_below": value is a percentage from 5 to 95
- "shot_incoming": an enemy projectile is about to hit (no value)
- "blast_incoming": standing where an enemy blast is about to land
- "in_hazard": standing in lava or in an enemy's lingering field
- "enemy_flying": the enemy is in the air
- "hindered": this champion is slowed, rooted, burning or silenced
- "enemy_hindered": the enemy is slowed, rooted, burning or silenced
- "rune_up": a power rune is on the field
Stances for "move": ${STANCES.join(", ")}.`;
}

/** The look rules, written for the agent that designs champions. */
export function lookGuide(): string {
  return `LOOK RECORD
Champions are blocky voxel figures: legs, torso, arms and a head, coloured by the record, plus optional ready-made parts and your own boxes.
{"skin": "#rrggbb", "primary": "#rrggbb", "secondary": "#rrggbb", "glow": "#rrggbb", "head": "...", "weapon": "...", "back": "...", "aura": "...", "custom": [ ... ]}
- skin: face and hands. primary: torso and arms. secondary: legs and trim. glow: eyes, gems and the champion's colour in the interface.
- head: one of ${HEADS.join(" | ")}
- weapon: one of ${WEAPONS.join(" | ")}
- back: one of ${BACKS.join(" | ")}
- aura: particles drifting around the champion, one of ${AURAS.join(" | ")}
- custom: up to ${CUSTOM_BOXES_MAX} boxes of your own, to build what the ready-made parts cannot: antlers, a tail, a lantern, a dragon snout, shoulder plates, a floating book.
  Each box: {"slot": "head" | "body" | "back" | "weapon", "x", "y", "z", "w", "h", "d", "color": "#rrggbb", "glow": true or false}
  Positions run from -1.2 to 1.2 and are measured from the centre of the slot; sizes run from 0.04 to 1.2. x is the champion's left-right, y is up, z is forward (positive z is the front).
  Slot centres: "head" is the middle of the head, a cube about 0.5 wide. "body" is the middle of the chest, about 0.8 wide and 0.9 tall. "back" is just behind the shoulders. "weapon" is the right hand; it swings with the arm.
  Set head, weapon or back to "bare" or "none" when your boxes replace that part.`;
}
