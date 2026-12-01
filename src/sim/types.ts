// Shared data shapes for the battle rules engine.
// Everything here is plain data so it can be logged, replayed and sent over the wire.

export const STEPS_PER_SECOND = 20;
export const DT = 1 / STEPS_PER_SECOND;
/** One decision every 2 seconds. */
export const TICK_STEPS = 40;
/** Orders take effect 1.5 seconds into the tick, the same moment for both champions. */
export const ORDER_APPLY_STEP = 30;
/** A live room applies orders the moment both champions have answered, and no later than this step of the tick. */
export const ORDER_DEADLINE_STEP = 36;
export const MATCH_STEPS = 120 * STEPS_PER_SECOND;
/** A lingering field touches whoever stands in it this often. */
export const FIELD_PULSE = 0.5;

// ---------- abilities ----------

export type Effect =
  // Land on the enemy.
  | { type: "damage"; amount: number }
  | { type: "drain"; amount: number }
  | { type: "burn"; perSecond: number; duration: number }
  | { type: "slow"; factor: number; duration: number }
  | { type: "root"; duration: number }
  | { type: "silence"; duration: number }
  | { type: "pull"; strength: number }
  | { type: "push"; strength: number }
  // Land on the caster.
  | { type: "heal"; amount: number }
  | { type: "shield"; amount: number; duration: number }
  | { type: "dash"; distance: number }
  | { type: "blink"; distance: number }
  | { type: "fly"; duration: number }
  | { type: "haste"; factor: number; duration: number }
  | { type: "stealth"; duration: number };

export const SHAPES = ["line", "target", "cone", "area", "field", "wall", "summon", "self"] as const;
export type Shape = (typeof SHAPES)[number];

// How a spell looks. None of this changes the fight; it only tells the viewer what to draw.
export const FORMS = ["orb", "shard", "bolt", "skull", "blade", "star", "rock", "wisp", "arrow", "ring"] as const;
export const TRAILS = ["sparks", "flame", "frost", "smoke", "leaves", "bubbles", "lightning", "stars", "none"] as const;
export const IMPACTS = ["burst", "shatter", "splash", "nova", "pillar", "implode", "spikes"] as const;
export const ARRIVALS = ["fall", "rise", "strike", "swirl", "bloom"] as const;

/** One coloured box of a custom voxel shape. */
export interface Box {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  color: string;
  glow?: boolean;
}

export interface Vfx {
  /** What flies, falls or rises. */
  form: (typeof FORMS)[number];
  trail: (typeof TRAILS)[number];
  impact: (typeof IMPACTS)[number];
  /** How an area spell arrives: falling from the sky, rising from the ground, a strike, a swirl, a bloom. */
  arrival: (typeof ARRIVALS)[number];
  /** Second colour, mixed into trails and impacts. */
  color2: string;
  /** Optional hand-built voxel shape that replaces the form. */
  custom?: Box[];
}

/** Something extra that happens where a spell lands. */
export interface Follow {
  radius: number;
  /** With a duration this is a lingering field; without, an instant burst. */
  duration?: number;
  effects: Effect[];
}

export interface Ability {
  name: string;
  /**
   * line: projectiles. target: an instant hit. cone: a short instant sweep. area: a delayed blast at a point.
   * field: a lingering patch of ground. wall: blocks raised from the ground. summon: minions that chase and hit.
   * self: applied to the caster.
   */
  shape: Shape;
  range: number;
  /** Blast radius for area and field spells, or a burst around the caster for self spells. */
  radius?: number;
  /** Projectile speed for line spells, in units per second. */
  speed?: number;
  /** Line spells: how many projectiles fly out in a fan. Summon spells: how many minions rise. */
  count?: number;
  /** Line spells: how strongly projectiles curve toward the enemy, 0 to 1. */
  homing?: number;
  /** Seconds between casting an area spell and the blast. */
  delay?: number;
  /** Field, wall and summon spells: how long they stay. */
  duration?: number;
  /** Summon spells: the health of each minion. */
  health?: number;
  /** Wall spells: how many blocks wide. */
  length?: number;
  effects: Effect[];
  then?: Follow;
  cooldown: number;
  color: string;
  vfx: Vfx;
}

// ---------- reflexes ----------

export const TRIGGERS = [
  "enemy_within",
  "enemy_beyond",
  "hp_below",
  "enemy_hp_below",
  "shot_incoming",
  "blast_incoming",
  "in_hazard",
  "enemy_flying",
  "hindered",
  "enemy_hindered",
  "rune_up",
] as const;
export type TriggerType = (typeof TRIGGERS)[number];

/**
 * A trained reaction: when the condition holds, the champion acts at once, without waiting for its agent.
 * Reflexes are data. The engine checks them every step.
 */
export interface Reflex {
  name: string;
  when: { type: TriggerType; value?: number };
  /** Name of one of the champion's spells to cast, if any. */
  cast?: string;
  /** Stance to switch to until the next order, if any. */
  move?: (typeof STANCES)[number];
  /** Only reflexes that are switched on are taken into a match. */
  on: boolean;
}

// ---------- champions ----------

export const FRAMES = {
  light: { maxHp: 135, speed: 4.8, label: "Light, fast" },
  medium: { maxHp: 160, speed: 4.2, label: "Medium" },
  heavy: { maxHp: 190, speed: 3.7, label: "Heavy, tough" },
} as const;
export type Frame = keyof typeof FRAMES;

export const HEADS = ["bare", "hood", "helm", "horns", "crown", "skull", "wizard", "mask"] as const;
export const WEAPONS = ["none", "staff", "sword", "axe", "scythe", "orb", "bow", "hammer"] as const;
export const BACKS = ["none", "cape", "banner", "spikes", "quiver", "halo"] as const;
export const AURAS = ["none", "embers", "snow", "sparks", "leaves", "shadow", "stars"] as const;
export const BOX_SLOTS = ["head", "body", "back", "weapon"] as const;

export interface Look {
  skin: string;
  primary: string;
  secondary: string;
  /** Eyes, gems, wings and the champion's colour in the interface. */
  glow: string;
  head: (typeof HEADS)[number];
  weapon: (typeof WEAPONS)[number];
  back: (typeof BACKS)[number];
  aura: (typeof AURAS)[number];
  /** Extra hand-built voxel pieces, each attached to a part of the body. */
  custom: (Box & { slot: (typeof BOX_SLOTS)[number] })[];
}

/** A champion as its owner stores it. The server checks every field before using one. */
export interface ChampionRecord {
  name: string;
  personality: string;
  frame: Frame;
  look: Look;
  abilities: Ability[];
  lessons: string[];
  reflexes: Reflex[];
}

/** A checked champion, with the numbers the frame gives it. */
export interface ChampionSpec extends ChampionRecord {
  maxHp: number;
  speed: number;
  color: string;
}

// ---------- arena ----------

export interface Arena {
  id: string;
  name: string;
  /** A few sentences describing the place to an agent. */
  brief: string;
  size: number;
  /** Ground height of every cell, row by row (index = x + z * size). */
  heights: number[];
  /** 1 where the cell is lava. */
  lava: number[];
  spawns: [[number, number], [number, number]];
  /** Where power runes appear, in order. */
  runeSpots: [number, number][];
}

// ---------- orders ----------

export const STANCES = ["approach", "keep_range", "retreat", "cover", "high_ground", "strafe", "rune", "hold"] as const;
export type Stance = (typeof STANCES)[number] | "goto";

/** One order, already validated by the server. */
export interface Order {
  move: Stance;
  /** Destination for the "goto" stance. */
  point?: [number, number];
  /** Index into the champion's abilities, or -1 for no cast. */
  cast: number;
  at: "enemy" | "self" | [number, number];
}

export const HOLD: Order = { move: "hold", cast: -1, at: "enemy" };

// ---------- running state ----------

export interface Champ {
  seat: number;
  x: number;
  z: number;
  /** Height of the feet. */
  y: number;
  vy: number;
  vx: number;
  vz: number;
  hp: number;
  maxHp: number;
  speed: number;
  shield: number;
  shieldTime: number;
  slowTime: number;
  slowFactor: number;
  rootTime: number;
  silenceTime: number;
  burnTime: number;
  burnRate: number;
  /** Which of the enemy's spells lit the burn, for the damage numbers. */
  burnAbility: number;
  hasteTime: number;
  hasteFactor: number;
  stealthTime: number;
  flyTime: number;
  cooldowns: number[];
  /** Step at which each ability was last cast, or -1. */
  lastCast: number[];
  order: Order;
  castDone: boolean;
  /** Stance forced by a reflex until the next order. */
  reflexMove: Stance | null;
  /** Seconds until each reflex may fire again. */
  reflexWait: number[];
  /** Seconds until any reflex may fire again. */
  reflexLock: number;
  /** Where this champion last saw its enemy. */
  seenX: number;
  seenZ: number;
  goal: number;
  path: number[];
  repath: number;
  knockX: number;
  knockZ: number;
  knockTime: number;
  dashX: number;
  dashZ: number;
  dashTime: number;
  /** Facing direction on the ground plane. */
  fx: number;
  fz: number;
  /** Running totals, used for the report sent to the agent. */
  dealt: number;
  taken: number;
}

export interface Projectile {
  id: number;
  seat: number;
  ability: number;
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  speed: number;
  left: number;
}

export interface Zone {
  id: number;
  seat: number;
  ability: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  /** Seconds until the blast, or until the next pulse of a field. */
  time: number;
  /** 0 for a blast that is about to land. For a field, the pulses it has left. */
  pulses: number;
  /** True when this zone carries the spell's follow-up effects instead of its main ones. */
  follow: boolean;
}

export interface Wall {
  id: number;
  seat: number;
  ability: number;
  cells: number[];
  time: number;
}

/** A summoned creature. It walks at the enemy champion and hits it with its spell's effects. */
export interface Minion {
  id: number;
  seat: number;
  ability: number;
  x: number;
  /** Height of the feet. */
  y: number;
  z: number;
  /** Facing direction on the ground plane. */
  fx: number;
  fz: number;
  hp: number;
  /** Seconds it has left. */
  time: number;
  /** Seconds until it may hit again. */
  wait: number;
}

export interface Rune {
  kind: "heal" | "surge";
  x: number;
  z: number;
}

export type BuffKind = "shield" | "fly" | "heal" | "dash" | "haste" | "stealth";

export type SimEvent =
  | { t: "cast"; seat: number; a: number }
  | { t: "buff"; seat: number; a: number; kind: BuffKind }
  | { t: "hit"; seat: number; by: number; a: number; amt: number; x: number; y: number; z: number }
  | { t: "blast"; seat: number; a: number; x: number; y: number; z: number; r: number }
  | { t: "pulse"; seat: number; a: number; x: number; y: number; z: number; r: number }
  | { t: "fizzle"; seat: number; a: number; x: number; y: number; z: number }
  | { t: "beam"; seat: number; a: number; x: number; y: number; z: number }
  | { t: "cone"; seat: number; a: number; x: number; y: number; z: number }
  | { t: "blink"; seat: number; a: number; x: number; y: number; z: number }
  | { t: "summon"; seat: number; a: number; x: number; y: number; z: number }
  | { t: "minion_down"; seat: number; a: number; x: number; y: number; z: number }
  | { t: "reflex"; seat: number; r: number }
  | { t: "rune_up"; kind: Rune["kind"]; x: number; y: number; z: number }
  | { t: "rune"; seat: number; kind: Rune["kind"]; x: number; y: number; z: number }
  | { t: "quake"; ring: number }
  | { t: "collapse"; ring: number }
  | { t: "burn"; seat: number }
  | { t: "ko"; seat: number };

export interface State {
  step: number;
  /** This fight's own copy of the arena. Walls and the collapsing edge change it. */
  arena: Arena;
  /** Ground heights without any walls. */
  base: number[];
  specs: [ChampionSpec, ChampionSpec];
  /** For each champion, the ability index each switched-on reflex casts (-1 for none). */
  reflexCasts: [number[], number[]];
  champs: [Champ, Champ];
  projectiles: Projectile[];
  zones: Zone[];
  walls: Wall[];
  minions: Minion[];
  rune: Rune | null;
  runesSpawned: number;
  /** How many rings of the island's edge have fallen into lava. */
  ring: number;
  /** Things that happened during the latest step. Cleared at the start of every step. */
  events: SimEvent[];
  nextId: number;
  /** -1 while running, 0 or 1 for the winning seat, 2 for a draw. */
  winner: number;
}

/** One line of a match log: this order took effect for this seat at this step. */
export interface LoggedOrder {
  step: number;
  seat: number;
  order: Order;
}
