import { describe as suite, expect, it } from "vitest";
import { validateAbility } from "../src/server/ability";
import { validateChampion, validateReflex } from "../src/server/champion";
import { ABILITY_BUDGET } from "../src/sim/budget";
import { spell, STARTERS } from "../src/sim/content";

const bolt = () => spell("Fire Bolt");
const reasonsOf = (raw: unknown, others: string[] = []) => {
  const check = validateAbility(raw, others);
  return check.ok ? [] : check.reasons;
};

suite("ability validation", () => {
  it("rejects a spell over the budget and says how far over it is", () => {
    const reasons = reasonsOf({ ...bolt(), effects: [{ type: "damage", amount: 40 }] });
    expect(reasons[0]).toContain("budget");
    expect(reasons[0]).toContain(String(ABILITY_BUDGET));
  });

  it("rejects unknown fields, unknown effects and numbers outside the limits", () => {
    expect(reasonsOf({ ...bolt(), power: 9999 }).length).toBeGreaterThan(0);
    expect(reasonsOf({ ...bolt(), effects: [{ type: "instakill" }] }).length).toBeGreaterThan(0);
    expect(reasonsOf({ ...bolt(), range: 500 }).length).toBeGreaterThan(0);
    expect(reasonsOf({ ...bolt(), count: 2.5 }).length).toBeGreaterThan(0);
    expect(reasonsOf({ ...bolt(), script: "alert(1)" }).length).toBeGreaterThan(0);
  });

  it("rejects duplicate names, blocked words and repeated effects", () => {
    expect(reasonsOf(bolt(), ["fire bolt"])[0]).toContain("already has a spell");
    expect(reasonsOf({ ...bolt(), name: "Sh1t Storm" })[0]).toContain("not allowed");
    expect(reasonsOf({ ...bolt(), effects: [{ type: "damage", amount: 2 }, { type: "damage", amount: 3 }] })[0]).toContain("only once");
  });

  it("enforces the rules of each shape", () => {
    expect(reasonsOf({ ...spell("Dragon Breath"), range: 9 })[0]).toContain("range");
    expect(reasonsOf({ ...spell("Poison Pool"), effects: [{ type: "root", duration: 1 }] })[0]).toContain("field can only carry");
    expect(reasonsOf({ ...spell("Bone Ward"), then: { radius: 2, effects: [{ type: "damage", amount: 2 }] } })[0]).toContain("cannot have a follow-up");
    expect(reasonsOf({ ...spell("Meteor"), cooldown: 20, then: { radius: 2, effects: [{ type: "damage", amount: 2 }] } })[0]).toContain("must be a field");
    expect(reasonsOf({ ...spell("Shockwave"), radius: undefined })[0]).toContain("needs a radius");
    expect(reasonsOf({ ...spell("Flame Wings"), cooldown: 5 })[0]).toContain("flight");
    expect(reasonsOf({ ...spell("Shadow Step"), cooldown: 6 })[0]).toContain("stealth");
    expect(reasonsOf({ ...bolt(), effects: [] })[0]).toContain("at least one effect");
    expect(reasonsOf({ ...spell("Ice Wall"), effects: [] })).toEqual([]);
  });

  it("checks summon spells: counts, health, what they may carry, and the budget", () => {
    const skeletons = spell("Raise Skeletons");
    const ok = validateAbility({ ...skeletons, speed: 20, radius: 3 });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.ability.count).toBe(3);
      expect(ok.ability.health).toBe(8);
      expect(ok.ability.speed).toBeUndefined();
      expect(ok.ability.radius).toBeUndefined();
    }
    expect(reasonsOf({ ...skeletons, count: 5 })[0]).toContain("minions");
    expect(reasonsOf({ ...skeletons, health: 400 }).length).toBeGreaterThan(0);
    expect(reasonsOf({ ...skeletons, duration: 2 })[0]).toContain("minions last");
    expect(reasonsOf({ ...skeletons, range: 12 })[0]).toContain("range");
    expect(reasonsOf({ ...skeletons, effects: [{ type: "slow", factor: 0.5, duration: 1 }] })[0]).toContain("damage or drain");
    expect(reasonsOf({ ...skeletons, effects: [{ type: "damage", amount: 3 }, { type: "heal", amount: 5 }] })[0]).toContain("only enemy effects");
    expect(reasonsOf({ ...skeletons, then: { radius: 2, effects: [{ type: "damage", amount: 2 }] } })[0]).toContain("cannot have a follow-up");
    expect(reasonsOf({ ...skeletons, count: 4, health: 40, duration: 12, cooldown: 4, effects: [{ type: "damage", amount: 20 }] })[0]).toContain("budget");
    // A field still may not outlast six seconds, now that the schema allows longer for minions.
    expect(reasonsOf({ ...spell("Poison Pool"), duration: 9, cooldown: 30 })[0]).toContain("lasts 2 to 6");
  });

  it("lets a caster effect ride on an attack and charges for it", () => {
    const plain = validateAbility({ ...bolt(), cooldown: 6 });
    const withDash = validateAbility({ ...bolt(), cooldown: 6, effects: [{ type: "damage", amount: 12 }, { type: "dash", distance: 5 }] });
    expect(plain.ok && withDash.ok).toBe(true);
    if (plain.ok && withDash.ok) expect(withDash.cost.total).toBeGreaterThan(plain.cost.total);
  });

  it("checks the look of a spell and fills in a default when it is missing", () => {
    const { vfx: _unused, ...bare } = bolt();
    const filled = validateAbility(bare);
    expect(filled.ok && filled.ability.vfx.form).toBe("orb");
    expect(reasonsOf({ ...bolt(), vfx: { ...bolt().vfx, form: "nuke" } }).length).toBeGreaterThan(0);
    const box = { x: 0, y: 0, z: 0, w: 0.3, h: 0.3, d: 0.3, color: "#ffffff" };
    expect(reasonsOf({ ...bolt(), vfx: { ...bolt().vfx, custom: [box] } })).toEqual([]);
    expect(reasonsOf({ ...bolt(), vfx: { ...bolt().vfx, custom: [{ ...box, w: 50 }] } }).length).toBeGreaterThan(0);
    expect(reasonsOf({ ...bolt(), vfx: { ...bolt().vfx, custom: new Array(13).fill(box) } }).length).toBeGreaterThan(0);
  });

  it("drops fields a shape does not use", () => {
    const check = validateAbility({ ...spell("Thunder Strike"), speed: 20, count: 3, delay: 1 });
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(check.ability.speed).toBeUndefined();
      expect(check.ability.count).toBeUndefined();
      expect(check.ability.delay).toBeUndefined();
    }
  });
});

suite("champion validation", () => {
  const ember = () => structuredClone(STARTERS[0]);

  it("rejects the wrong number of spells, a bad look and a blocked name", () => {
    const short = validateChampion({ ...ember(), abilities: ember().abilities.slice(0, 3) });
    expect(short.ok).toBe(false);
    const look = validateChampion({ ...ember(), look: { ...ember().look, primary: "red" } });
    expect(look.ok).toBe(false);
    const name = validateChampion({ ...ember(), name: "Hitler" });
    expect(name.ok).toBe(false);
    const sixth = validateChampion({ ...ember(), look: { ...ember().look, head: "dragon" } });
    expect(sixth.ok).toBe(false);
  });

  it("accepts five to ten spells, as long as the whole kit fits its budget", () => {
    const cheap = ["Flame Wings", "Blink", "Ice Wall", "Earth Spire", "Shadow Step"].map(spell);
    const ten = validateChampion({ ...ember(), reflexes: [], abilities: [...cheap, ...["Bone Ward", "Battle Rush", "Thunderstorm", "Soul Leech", "Shockwave"].map(spell)] });
    expect(ten.ok).toBe(true);
    const greedy = validateChampion({ ...ember(), reflexes: [], abilities: ["Fire Bolt", "Bone Spear", "Thunder Strike", "Mind Spike", "Charnel Burst", "Venom Dart", "Meteor"].map(spell) });
    expect(greedy.ok).toBe(false);
    if (!greedy.ok) expect(greedy.reasons[0]).toContain("kit:");
    const eleven = validateChampion({ ...ember(), abilities: [...cheap, ...cheap, cheap[0]] });
    expect(eleven.ok).toBe(false);
  });

  it("rejects a champion whose spell breaks the budget, naming the slot", () => {
    const record = ember();
    record.abilities[2] = { ...record.abilities[2], cooldown: 2 };
    const check = validateChampion(record);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reasons[0]).toContain("spell 3: budget");
  });

  it("gives the frame's health and speed, never the client's", () => {
    const check = validateChampion({ ...ember(), frame: "heavy", maxHp: 9999, speed: 99 });
    expect(check.ok && check.spec.maxHp).toBe(190);
    expect(check.ok && check.spec.speed).toBe(3.7);
  });

  it("drops reflexes that cast a spell the champion no longer has, and says so", () => {
    const record = ember();
    record.reflexes = [{ name: "Old habit", when: { type: "shot_incoming" }, cast: "Bone Ward", on: true }];
    const check = validateChampion(record);
    expect(check.ok && check.spec.reflexes).toEqual([]);
    expect(check.ok && check.notes[0]).toContain("no spell called");
  });

  it("allows at most five reflexes switched on and eight stored", () => {
    const record = ember();
    record.reflexes = Array.from({ length: 12 }, (_, index) => ({ name: `Reflex ${index}`, when: { type: "hp_below" as const, value: 50 }, move: "retreat" as const, on: true }));
    const check = validateChampion(record);
    expect(check.ok && check.spec.reflexes.length).toBe(8);
    expect(check.ok && check.spec.reflexes.filter((reflex) => reflex.on).length).toBe(5);
  });

  it("cleans lessons, drops unclean ones and caps their number", () => {
    const record = ember();
    record.lessons = ["Stay <b>back</b> until Meteor is ready", "you are shit", "", ...Array.from({ length: 12 }, (_, i) => `Lesson number ${i}`)];
    const check = validateChampion(record);
    expect(check.ok && check.spec.lessons.length).toBe(8);
    expect(check.ok && check.spec.lessons[0]).toBe("Stay b back b until Meteor is ready");
    expect(check.ok && check.spec.lessons.some((lesson) => lesson.includes("shit"))).toBe(false);
  });

  it("checks reflex conditions and their numbers", () => {
    const spells = ember().abilities;
    expect(validateReflex({ name: "Run", when: { type: "enemy_within" }, move: "retreat" }, spells).ok).toBe(false);
    expect(validateReflex({ name: "Run", when: { type: "enemy_within", value: 3 }, move: "retreat" }, spells).ok).toBe(true);
    expect(validateReflex({ name: "Run", when: { type: "enemy_within", value: 3 } }, spells).ok).toBe(false);
    expect(validateReflex({ name: "Run", when: { type: "on_tuesday" }, move: "retreat" }, spells).ok).toBe(false);
    expect(validateReflex({ name: "Run", when: { type: "hp_below", value: 40 }, cast: "flame wings", code: "x" }, spells).ok).toBe(false);
    const cast = validateReflex({ name: "Fly", when: { type: "hp_below", value: 40 }, cast: "flame wings" }, spells);
    expect(cast.ok && cast.reflex.cast).toBe("Flame Wings");
  });
});
