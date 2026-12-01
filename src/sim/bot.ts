// A simple scripted practice bot. It uses the same orders an agent would,
// so fights can be tested and tuned without any model calls.

import { canSee, distanceBetween, EYE_HEIGHT, groundAt, hasLineOfSight } from "./sim";
import type { Order, Stance, State } from "./types";

export function botOrder(state: State, seat: number): Order {
  const me = state.champs[seat];
  const foe = state.champs[1 - seat];
  const abilities = state.specs[seat].abilities;
  const range = distanceBetween(me, foe);
  const sight = canSee(state, me, foe);
  const tick = Math.floor(state.step / 40);
  // The practice bot is a sparring partner, not a rival: it thinks every other tick, casts every other tick,
  // and like any champion it only knows what it can see.
  const dull = (tick + seat) % 2 === 1;
  if (dull && me.order.move !== "hold") return { move: me.order.move, cast: -1, at: "enemy", ...(me.order.point ? { point: me.order.point } : {}) };
  const hurt = me.hp / me.maxHp;

  const underBlast = state.zones.some((zone) => {
    if (zone.seat === seat) return false;
    const dx = me.x - zone.x;
    const dz = me.z - zone.z;
    return Math.sqrt(dx * dx + dz * dz) <= zone.radius + 0.5;
  });

  let cast = -1;
  let at: Order["at"] = "enemy";
  let bestDamage = -1;
  for (let index = 0; index < abilities.length; index++) {
    const ability = abilities[index];
    if (me.cooldowns[index] > 0.6) continue;
    if (ability.shape === "self") {
      const has = (type: string) => ability.effects.some((effect) => effect.type === type);
      const escape = range < 4.5 || underBlast;
      const wanted =
        (has("shield") && hurt < 0.7 && me.shield <= 0 && range < 12) ||
        (has("heal") && hurt < 0.55) ||
        (has("fly") && escape) ||
        ((has("dash") || has("blink") || has("stealth")) && (escape || hurt < 0.35)) ||
        (has("haste") && !sight) ||
        (ability.radius !== undefined && range <= ability.radius);
      if (wanted) {
        cast = index;
        at = "self";
        break;
      }
      continue;
    }
    if (foe.stealthTime > 0) continue;
    if (ability.shape === "wall") {
      // A wall is for breathing room: only when hurt and the enemy is closing in.
      if (hurt < 0.5 && range < 7 && sight) {
        cast = index;
        at = "enemy";
        break;
      }
      continue;
    }
    if (ability.shape === "summon") {
      // Minions are worth raising whenever the enemy is in view.
      if (sight) {
        cast = index;
        at = "enemy";
        break;
      }
      continue;
    }
    if ((ability.shape === "line" || ability.shape === "target" || ability.shape === "cone") && (!sight || range > ability.range)) continue;
    if ((ability.shape === "area" || ability.shape === "field") && range > ability.range + (ability.radius ?? 2)) continue;
    let damage = 0.5;
    for (const effect of [...ability.effects, ...(ability.then?.effects ?? [])]) {
      if (effect.type === "damage" || effect.type === "drain") damage += effect.amount * (ability.count ?? 1) * (ability.shape === "field" ? 3 : 1);
      else if (effect.type === "burn") damage += effect.perSecond * effect.duration;
      else damage += 4;
    }
    if (damage > bestDamage) {
      bestDamage = damage;
      cast = index;
      at = "enemy";
    }
  }

  let move: Stance;
  const rune = state.rune;
  const runeGap = rune && hasLineOfSight(state.arena, me.x, me.y + EYE_HEIGHT, me.z, rune.x, groundAt(state.arena, rune.x, rune.z) + 1, rune.z) ? Math.sqrt((me.x - rune.x) ** 2 + (me.z - rune.z) ** 2) : 99;
  if (underBlast) move = "strafe";
  else if (rune && runeGap < 9 && (rune.kind === "surge" || hurt < 0.85)) move = "rune";
  else if (hurt < 0.3) move = "retreat";
  else if (!sight) move = tick % 4 === seat ? "high_ground" : "approach";
  else if (range < 4.5) move = "keep_range";
  else move = (tick + seat) % 3 === 0 ? "strafe" : "keep_range";

  return { move, cast, at };
}
