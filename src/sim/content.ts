// Built-in content: arenas, the spell library and the starter champions.
// All of it is plain data in the same shapes players' own champions and spells use.

import { FRAMES, type Ability, type Arena, type ChampionRecord, type ChampionSpec, type Look, type Reflex, type Vfx } from "./types";

// ---------- arenas ----------

const SIZE = 32;

interface Draft {
  heights: number[];
  lava: number[];
  /** Applies a change to a cell and to its mirror image, so both sides get the same island. */
  both(x: number, z: number, apply: (index: number) => void): void;
  disc(cx: number, cz: number, radius: number, apply: (index: number) => void): void;
}

function draft(): Draft {
  const heights = new Array<number>(SIZE * SIZE).fill(1);
  const lava = new Array<number>(SIZE * SIZE).fill(0);
  const both: Draft["both"] = (x, z, apply) => {
    if (x < 0 || z < 0 || x >= SIZE || z >= SIZE) return;
    apply(x + z * SIZE);
    apply(SIZE - 1 - x + (SIZE - 1 - z) * SIZE);
  };
  const disc: Draft["disc"] = (cx, cz, radius, apply) => {
    for (let z = 0; z < SIZE; z++) {
      for (let x = 0; x < SIZE; x++) {
        const dx = x - cx;
        const dz = z - cz;
        if (Math.sqrt(dx * dx + dz * dz) < radius) both(x, z, apply);
      }
    }
  };
  return { heights, lava, both, disc };
}

const toLava = (d: Draft) => (index: number) => {
  d.heights[index] = 0;
  d.lava[index] = 1;
};
const toHeight = (d: Draft, height: number) => (index: number) => {
  d.heights[index] = height;
  d.lava[index] = 0;
};

function skyTemple(): Arena {
  const d = draft();
  const center = (SIZE - 1) / 2;
  d.disc(8, 8, 2.7, toLava(d));
  d.disc(24, 6, 1.9, toLava(d));
  for (let z = 0; z < SIZE; z++) {
    for (let x = 0; x < SIZE; x++) {
      const dx = x - center;
      const dz = z - center;
      const distance = Math.sqrt(dx * dx + dz * dz);
      if (distance < 4.3) d.heights[x + z * SIZE] = 3;
      else if (distance < 5.9 && Math.abs(dz) > Math.abs(dx)) d.heights[x + z * SIZE] = 2;
    }
  }
  for (const [x, z] of [[10, 20], [10, 21], [11, 21], [15, 26], [6, 13], [6, 14], [20, 23]] as const) d.both(x, z, toHeight(d, 4));
  for (let z = 26; z < SIZE; z++) for (let x = 0; x <= 5; x++) d.both(x, z, toHeight(d, 2));
  return {
    id: "temple",
    name: "Sky Temple",
    brief:
      "A floating island. The central plateau is the high ground, with stairs on its north and south sides. Four lava pits burn anyone standing in them. Rock pillars block sight and projectiles. Being knocked back can throw a champion into lava.",
    size: SIZE,
    heights: d.heights,
    lava: d.lava,
    spawns: [[4.5, 16.5], [27.5, 15.5]],
    runeSpots: [[16, 16], [16, 7], [16, 25]],
  };
}

function lavaBridges(): Arena {
  const d = draft();
  for (let z = 0; z < SIZE; z++) for (let x = 14; x <= 17; x++) toLava(d)(x + z * SIZE);
  for (let z = 5; z <= 7; z++) for (let x = 14; x <= 17; x++) d.both(x, z, toHeight(d, 1));
  for (let z = 13; z <= 18; z++) for (let x = 12; x <= 19; x++) toHeight(d, 2)(x + z * SIZE);
  for (const [x, z] of [[7, 10], [7, 11], [9, 21], [9, 22], [11, 4], [5, 26]] as const) d.both(x, z, toHeight(d, 4));
  for (let z = 12; z <= 19; z++) for (let x = 0; x <= 2; x++) d.both(x, z, toHeight(d, 2));
  return {
    id: "bridges",
    name: "Lava Bridges",
    brief:
      "A river of lava splits the island down the middle. Two narrow bridges cross it in the north and south, and a raised stone island sits on the river in the centre. Spells fly over the lava; champions cannot walk through it without burning. Knocking an enemy into the river is deadly. Pillars on both banks give cover.",
    size: SIZE,
    heights: d.heights,
    lava: d.lava,
    spawns: [[5.5, 16.5], [26.5, 15.5]],
    runeSpots: [[16, 16], [16, 6], [16, 25]],
  };
}

function stoneGarden(): Arena {
  const d = draft();
  d.disc(10, 26, 1.8, toLava(d));
  d.disc(24, 20, 1.8, toLava(d));
  d.disc(15.5, 15.5, 3.2, toHeight(d, 2));
  const pillars = [[7, 7], [8, 7], [7, 8], [11, 13], [12, 20], [12, 21], [6, 22], [7, 22], [15, 6], [16, 6], [5, 12], [19, 10], [3, 18]] as const;
  for (const [x, z] of pillars) d.both(x, z, toHeight(d, 4));
  for (let z = 2; z <= 6; z++) for (let x = 2; x <= 4; x++) d.both(x, z, toHeight(d, 2));
  return {
    id: "garden",
    name: "Stone Garden",
    brief:
      "A wide garden of standing stones. Dozens of rock pillars block sight and projectiles, so fights turn into ambushes around corners. A low dais in the centre is slightly raised. Four small lava pools sit near the edges.",
    size: SIZE,
    heights: d.heights,
    lava: d.lava,
    spawns: [[4.5, 16.5], [27.5, 15.5]],
    runeSpots: [[16, 16], [16, 10], [16, 22]],
  };
}

export const ARENAS = { temple: skyTemple, bridges: lavaBridges, garden: stoneGarden } as const;
export type ArenaId = keyof typeof ARENAS;
export const ARENA_IDS = Object.keys(ARENAS) as ArenaId[];
export const ARENA_NAMES: Record<ArenaId, string> = { temple: "Sky Temple", bridges: "Lava Bridges", garden: "Stone Garden" };

export function buildArena(id: string = "temple"): Arena {
  return (ARENAS[id as ArenaId] ?? ARENAS.temple)();
}

// ---------- spell library ----------

const look = (form: Vfx["form"], trail: Vfx["trail"], impact: Vfx["impact"], arrival: Vfx["arrival"], color2: string): Vfx => ({
  form,
  trail,
  impact,
  arrival,
  color2,
});

/** Ready-made spells. Every one fits the same point budget a custom spell must fit. */
export const LIBRARY: Ability[] = [
  // Projectiles.
  { name: "Fire Bolt", shape: "line", range: 12, speed: 16, effects: [{ type: "damage", amount: 12 }], cooldown: 2, color: "#ff8a1f", vfx: look("orb", "flame", "burst", "fall", "#ffd36b") },
  { name: "Bone Spear", shape: "line", range: 10, speed: 14, effects: [{ type: "damage", amount: 11 }, { type: "slow", factor: 0.5, duration: 1.5 }], cooldown: 2.4, color: "#e6e0c8", vfx: look("shard", "smoke", "shatter", "rise", "#9a8f73") },
  { name: "Grave Hook", shape: "line", range: 11, speed: 18, effects: [{ type: "pull", strength: 7 }, { type: "damage", amount: 8 }], cooldown: 7, color: "#8a4dff", vfx: look("blade", "smoke", "implode", "swirl", "#3a2a66") },
  { name: "Frost Lance", shape: "line", range: 11, speed: 20, effects: [{ type: "damage", amount: 12 }, { type: "root", duration: 1.5 }], cooldown: 8, color: "#8fdcff", vfx: look("shard", "frost", "shatter", "rise", "#ffffff") },
  { name: "Venom Dart", shape: "line", range: 12, speed: 18, effects: [{ type: "damage", amount: 5 }, { type: "burn", perSecond: 5, duration: 4 }], cooldown: 5, color: "#8de04a", vfx: look("arrow", "bubbles", "splash", "bloom", "#3d7a1e") },
  { name: "Gale Shot", shape: "line", range: 9, speed: 22, effects: [{ type: "push", strength: 8 }, { type: "damage", amount: 8 }], cooldown: 6, color: "#d6f4ff", vfx: look("ring", "sparks", "nova", "swirl", "#8fb8d0") },
  { name: "Arcane Missiles", shape: "line", range: 11, speed: 13, count: 3, homing: 0.6, effects: [{ type: "damage", amount: 5 }], cooldown: 4, color: "#c77dff", vfx: look("star", "stars", "burst", "fall", "#ffd6ff") },
  { name: "Fireball", shape: "line", range: 11, speed: 13, effects: [{ type: "damage", amount: 10 }], then: { radius: 2.5, effects: [{ type: "damage", amount: 8 }] }, cooldown: 5, color: "#ff5a1f", vfx: look("orb", "flame", "burst", "fall", "#ffc94a") },
  { name: "Shadow Daggers", shape: "line", range: 8, speed: 20, count: 5, effects: [{ type: "damage", amount: 5 }], cooldown: 5, color: "#6a5acd", vfx: look("blade", "smoke", "burst", "swirl", "#1d1838") },
  // Instant hits.
  { name: "Thunder Strike", shape: "target", range: 8, effects: [{ type: "damage", amount: 15 }, { type: "slow", factor: 0.6, duration: 2 }], cooldown: 6, color: "#3ccfff", vfx: look("bolt", "lightning", "pillar", "strike", "#ffffff") },
  { name: "Mind Spike", shape: "target", range: 10, effects: [{ type: "damage", amount: 12 }, { type: "silence", duration: 1.5 }], cooldown: 6, color: "#ff6ad5", vfx: look("wisp", "stars", "implode", "swirl", "#7a2cff") },
  { name: "Soul Leech", shape: "target", range: 7, effects: [{ type: "drain", amount: 9 }], cooldown: 5, color: "#7dffb0", vfx: look("wisp", "smoke", "implode", "swirl", "#1e6b4a") },
  { name: "Shackle", shape: "target", range: 7, effects: [{ type: "root", duration: 2 }, { type: "damage", amount: 6 }], cooldown: 10, color: "#c9b27a", vfx: look("ring", "sparks", "implode", "rise", "#6b5a36") },
  // Short sweeps.
  { name: "Dragon Breath", shape: "cone", range: 5, effects: [{ type: "damage", amount: 10 }, { type: "burn", perSecond: 4, duration: 3 }], cooldown: 5, color: "#ff7a1f", vfx: look("orb", "flame", "burst", "fall", "#ffe07a") },
  { name: "Cleave", shape: "cone", range: 3.5, effects: [{ type: "damage", amount: 16 }, { type: "push", strength: 3 }], cooldown: 3, color: "#e8e8f0", vfx: look("blade", "sparks", "burst", "swirl", "#9aa0b8") },
  // Blasts.
  { name: "Meteor", shape: "area", range: 11, radius: 2.6, delay: 0.9, effects: [{ type: "damage", amount: 20 }, { type: "push", strength: 4 }], cooldown: 7, color: "#ff3b1f", vfx: look("rock", "flame", "burst", "fall", "#ffb347") },
  { name: "Ice Spikes", shape: "area", range: 9, radius: 2.5, delay: 0.7, effects: [{ type: "damage", amount: 14 }, { type: "slow", factor: 0.5, duration: 2 }], cooldown: 7, color: "#9fe3ff", vfx: look("shard", "frost", "spikes", "rise", "#ffffff") },
  { name: "Thunderstorm", shape: "area", range: 10, radius: 3, delay: 1, effects: [{ type: "damage", amount: 16 }], then: { radius: 3, duration: 3, effects: [{ type: "damage", amount: 2 }] }, cooldown: 10, color: "#5ab8ff", vfx: look("bolt", "lightning", "pillar", "strike", "#f4f7ff") },
  { name: "Grasping Roots", shape: "area", range: 9, radius: 3, delay: 0.8, effects: [{ type: "root", duration: 1.5 }, { type: "damage", amount: 10 }], cooldown: 9, color: "#6fbf4a", vfx: look("shard", "leaves", "spikes", "rise", "#3a5a22") },
  // Lingering ground.
  { name: "Poison Pool", shape: "field", range: 9, radius: 3, duration: 5, effects: [{ type: "damage", amount: 6 }], cooldown: 10, color: "#9be04a", vfx: look("orb", "bubbles", "splash", "bloom", "#476b1e") },
  { name: "Frost Field", shape: "field", range: 8, radius: 3.5, duration: 5, effects: [{ type: "slow", factor: 0.5, duration: 1 }, { type: "damage", amount: 2 }], cooldown: 10, color: "#bfeaff", vfx: look("shard", "frost", "shatter", "bloom", "#ffffff") },
  { name: "Ring of Fire", shape: "field", range: 10, radius: 2.5, duration: 5, effects: [{ type: "damage", amount: 6 }], cooldown: 8, color: "#ff6a1a", vfx: look("orb", "flame", "burst", "bloom", "#ffd36b") },
  // Walls.
  { name: "Ice Wall", shape: "wall", range: 8, length: 5, duration: 4, effects: [], cooldown: 10, color: "#a8e6ff", vfx: look("shard", "frost", "shatter", "rise", "#ffffff") },
  { name: "Earth Spire", shape: "wall", range: 9, length: 3, duration: 5, effects: [{ type: "damage", amount: 8 }, { type: "push", strength: 4 }], cooldown: 9, color: "#a98a5c", vfx: look("rock", "smoke", "spikes", "rise", "#5c4a30") },
  // Minions.
  { name: "Raise Skeletons", shape: "summon", range: 0, count: 3, health: 8, duration: 7, effects: [{ type: "damage", amount: 3 }], cooldown: 14, color: "#e6e0c8", vfx: look("skull", "smoke", "shatter", "rise", "#7dffb0") },
  { name: "Bone Golem", shape: "summon", range: 0, count: 1, health: 40, duration: 12, effects: [{ type: "damage", amount: 9 }], cooldown: 16, color: "#b8ae8f", vfx: look("rock", "smoke", "shatter", "rise", "#8dff7a") },
  { name: "Wisp Swarm", shape: "summon", range: 8, count: 4, health: 5, duration: 5, effects: [{ type: "damage", amount: 3 }], cooldown: 10, color: "#9fd8ff", vfx: look("wisp", "stars", "burst", "bloom", "#ffffff") },
  // On the caster.
  { name: "Flame Wings", shape: "self", range: 0, effects: [{ type: "fly", duration: 4 }], cooldown: 12, color: "#ffc94a", vfx: look("wisp", "flame", "nova", "rise", "#ff7a2a") },
  { name: "Bone Ward", shape: "self", range: 0, effects: [{ type: "shield", amount: 35, duration: 5 }], cooldown: 9, color: "#7dffb0", vfx: look("ring", "sparks", "nova", "rise", "#e6e0c8") },
  { name: "Blink", shape: "self", range: 0, effects: [{ type: "blink", distance: 8 }], cooldown: 6, color: "#b48cff", vfx: look("wisp", "stars", "implode", "swirl", "#ffffff") },
  { name: "Shadow Step", shape: "self", range: 0, effects: [{ type: "dash", distance: 8 }, { type: "stealth", duration: 3 }], cooldown: 10, color: "#5a4a8a", vfx: look("wisp", "smoke", "implode", "swirl", "#16122b") },
  { name: "Second Wind", shape: "self", range: 0, effects: [{ type: "heal", amount: 22 }], cooldown: 16, color: "#8dff9a", vfx: look("wisp", "leaves", "nova", "bloom", "#ffffff") },
  { name: "Battle Rush", shape: "self", range: 0, effects: [{ type: "haste", factor: 1.6, duration: 4 }, { type: "shield", amount: 15, duration: 3 }], cooldown: 10, color: "#ffd24a", vfx: look("ring", "sparks", "nova", "rise", "#ff8a1f") },
  { name: "Shockwave", shape: "self", range: 0, radius: 3.5, effects: [{ type: "push", strength: 7 }, { type: "damage", amount: 10 }], cooldown: 8, color: "#f0e6c8", vfx: look("ring", "sparks", "nova", "rise", "#b8a070") },
  { name: "Charnel Burst", shape: "self", range: 0, radius: 4, effects: [{ type: "damage", amount: 20 }, { type: "pull", strength: 6 }, { type: "heal", amount: 15 }], cooldown: 21, color: "#9a8f73", vfx: look("skull", "smoke", "implode", "swirl", "#4a4436") },
];

export const spell = (name: string): Ability => {
  const found = LIBRARY.find((ability) => ability.name === name);
  if (!found) throw new Error(`no library spell called ${name}`);
  return structuredClone(found);
};

// ---------- starter champions ----------

const baseLook = (part: Partial<Look>): Look => ({
  skin: "#f2c8a0",
  primary: "#c2331f",
  secondary: "#3b1a12",
  glow: "#ffb020",
  head: "bare",
  weapon: "none",
  back: "none",
  aura: "none",
  custom: [],
  ...part,
});

const reflex = (name: string, type: Reflex["when"]["type"], value: number | undefined, cast?: string, move?: Reflex["move"]): Reflex => ({
  name,
  when: value === undefined ? { type } : { type, value },
  ...(cast ? { cast } : {}),
  ...(move ? { move } : {}),
  on: true,
});

export const STARTERS: ChampionRecord[] = [
  {
    name: "Ember",
    personality: "A hot-headed fire mage. Cocky, quick with a taunt, loves a clean long-range kill.",
    frame: "light",
    look: baseLook({ primary: "#c2331f", secondary: "#4a1410", glow: "#ffb020", head: "wizard", weapon: "staff", aura: "embers" }),
    abilities: ["Fire Bolt", "Fireball", "Meteor", "Dragon Breath", "Flame Wings"].map(spell),
    lessons: [],
    reflexes: [reflex("Take wing", "blast_incoming", undefined, "Flame Wings")],
  },
  {
    name: "Grimjaw",
    personality: "A grim bone knight. Patient, dry, speaks in short threats. Likes to drag prey close.",
    frame: "heavy",
    look: baseLook({ skin: "#efe9d6", primary: "#3d2c57", secondary: "#2a2136", glow: "#8dff7a", head: "skull", weapon: "scythe", back: "cape", aura: "shadow" }),
    abilities: ["Bone Spear", "Grave Hook", "Raise Skeletons", "Bone Ward", "Charnel Burst"].map(spell),
    lessons: [],
    reflexes: [reflex("Ward up", "shot_incoming", undefined, "Bone Ward")],
  },
  {
    name: "Frostveil",
    personality: "A calm ice witch. Polite, precise, a little smug. Controls space and waits for mistakes.",
    frame: "medium",
    look: baseLook({ skin: "#dcefff", primary: "#3f6fb5", secondary: "#1f2f5c", glow: "#9fe3ff", head: "crown", weapon: "orb", back: "cape", aura: "snow" }),
    abilities: ["Frost Lance", "Ice Spikes", "Frost Field", "Ice Wall", "Blink"].map(spell),
    lessons: [],
    reflexes: [reflex("Slip away", "enemy_within", 3, "Blink", "retreat")],
  },
  {
    name: "Nyx",
    personality: "A shadow rogue. Whispers, mocks, never fights fair. Strikes from where you are not looking.",
    frame: "light",
    look: baseLook({ skin: "#c9b8e8", primary: "#2b2147", secondary: "#14102a", glow: "#ff6ad5", head: "hood", weapon: "sword", back: "quiver", aura: "shadow" }),
    abilities: ["Shadow Daggers", "Soul Leech", "Mind Spike", "Poison Pool", "Shadow Step"].map(spell),
    lessons: [],
    reflexes: [reflex("Fade", "hp_below", 40, "Shadow Step", "cover")],
  },
  {
    name: "Thorn",
    personality: "An old forest guardian. Slow to anger, speaks in proverbs, impossible to move.",
    frame: "heavy",
    look: baseLook({ skin: "#b9d68a", primary: "#3f6b2a", secondary: "#4a3520", glow: "#d8ff6a", head: "horns", weapon: "hammer", back: "spikes", aura: "leaves" }),
    abilities: ["Venom Dart", "Grasping Roots", "Earth Spire", "Shockwave", "Second Wind"].map(spell),
    lessons: [],
    reflexes: [reflex("Shove off", "enemy_within", 3, "Shockwave")],
  },
  {
    name: "Volt",
    personality: "A storm duelist. Restless, talks fast, cannot stand still for a second.",
    frame: "medium",
    look: baseLook({ skin: "#f0d0a8", primary: "#e0c21f", secondary: "#2a3a66", glow: "#3ccfff", head: "helm", weapon: "bow", back: "halo", aura: "sparks" }),
    abilities: ["Thunder Strike", "Arcane Missiles", "Thunderstorm", "Gale Shot", "Battle Rush"].map(spell),
    lessons: [],
    reflexes: [reflex("Punish the stuck", "enemy_hindered", undefined, "Thunderstorm")],
  },
];

/** Turns a checked record into the champion the engine runs. */
export function toSpec(record: ChampionRecord): ChampionSpec {
  const frame = FRAMES[record.frame];
  return { ...record, maxHp: frame.maxHp, speed: frame.speed, color: record.look.glow };
}

export const starter = (name: string): ChampionSpec => toSpec(structuredClone(STARTERS.find((record) => record.name === name) ?? STARTERS[0]));
export const EMBER = starter("Ember");
export const GRIMJAW = starter("Grimjaw");
