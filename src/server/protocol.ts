// Validation for everything that reaches a room from outside.
// Nothing from an agent or a browser is used before it passes a schema here.

import { z } from "zod";
import { sanitize } from "../sim/text";
import { STANCES, type ChampionSpec, type Order } from "../sim/types";

const Point = z.tuple([z.number(), z.number()]);
const SeatIndex = z.union([z.literal(0), z.literal(1)]);
export const ROOM_CODE = /^[A-Z0-9]{4,10}$/;
const Key = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

const RawOrder = z.object({
  move: z.union([z.enum(STANCES), Point]).optional(),
  cast: z.string().max(60).nullable().optional(),
  at: z.union([z.enum(["enemy", "self"]), Point]).optional(),
  say: z.string().max(400).nullable().optional(),
  reply: z.string().max(400).nullable().optional(),
  /** How the agent reads what its coach just said: a standing order ("plan") or for this moment only ("now"). */
  coaching: z.string().max(20).nullable().optional(),
});

export type ParsedOrder = { ok: true; order: Order; say: string; reply: string; coaching: "plan" | "now" | "" } | { ok: false; reason: string };

/**
 * The fallback when an agent does not say how it read some coaching: a short shout is for the moment,
 * a longer sentence is a way of playing.
 */
export function coachingByShape(text: string): "plan" | "now" {
  return /!\s*$/.test(text) || text.trim().split(/\s+/).length <= 2 ? "now" : "plan";
}

const simplify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Checks an agent's answer and turns it into an order the rules engine accepts. */
export function parseOrder(raw: unknown, spec: ChampionSpec, arenaSize: number): ParsedOrder {
  const parsed = RawOrder.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "?");
    const hint =
      field === "move"
        ? `"move" must be one of ${STANCES.join(", ")}, or a point [x, z]`
        : field === "at"
          ? `"at" must be "enemy", "self" or a point [x, z]`
          : `bad field "${field}"; use the documented JSON shape`;
    return { ok: false, reason: hint };
  }
  const data = parsed.data;
  const clampPoint = (point: [number, number]): [number, number] => [
    Math.min(arenaSize, Math.max(0, point[0])),
    Math.min(arenaSize, Math.max(0, point[1])),
  ];

  let cast = -1;
  const wanted = data.cast ? simplify(data.cast) : "";
  if (wanted && wanted !== "none" && wanted !== "null") {
    cast = spec.abilities.findIndex((ability) => simplify(ability.name) === wanted);
    if (cast < 0) {
      return { ok: false, reason: `you have no spell called that; yours are ${spec.abilities.map((a) => a.name).join(", ")}` };
    }
  }

  const order: Order = { move: "hold", cast, at: "enemy" };
  if (Array.isArray(data.move)) {
    order.move = "goto";
    order.point = clampPoint(data.move);
  } else if (data.move) {
    order.move = data.move;
  }
  if (Array.isArray(data.at)) order.at = clampPoint(data.at);
  else if (data.at === "self" || (cast >= 0 && spec.abilities[cast].shape === "self")) order.at = "self";

  const coaching = data.coaching === "plan" || data.coaching === "now" ? data.coaching : "";
  return { ok: true, order, say: sanitize(data.say ?? "", 90), reply: sanitize(data.reply ?? "", 110), coaching };
}

export const AgentMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("join"), key: Key.optional(), seat: SeatIndex.optional() }),
  z.object({ type: z.literal("ready"), model: z.string().max(60).optional(), auth: z.string().max(40).optional() }),
  z.object({ type: z.literal("order"), tick: z.number().int(), order: z.unknown() }),
  z.object({ type: z.literal("design_result"), id: z.number().int(), record: z.unknown() }),
]);

export const ViewerMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), key: Key }),
  z.object({ type: z.literal("claim"), seat: SeatIndex, champion: z.unknown() }),
  z.object({ type: z.literal("release"), seat: SeatIndex }),
  z.object({ type: z.literal("champion"), seat: SeatIndex, champion: z.unknown() }),
  z.object({ type: z.literal("brain"), seat: SeatIndex, brain: z.enum(["agent", "bot"]) }),
  z.object({ type: z.literal("opponent"), starter: z.string().max(30) }),
  z.object({ type: z.literal("arena"), id: z.string().max(20) }),
  z.object({ type: z.literal("start") }),
  // Coaching is a standing order unless `now` marks it as a call for this moment only.
  z.object({ type: z.literal("coach"), seat: SeatIndex, text: z.string().max(600), now: z.boolean().optional() }),
  // Takes one line back out of the plan.
  z.object({ type: z.literal("plan"), seat: SeatIndex, drop: z.number().int().min(0).max(9) }),
  z.object({ type: z.literal("forge"), seat: SeatIndex, slot: z.number().int().min(0).max(9), text: z.string().min(1).max(600) }),
  z.object({ type: z.literal("dream"), seat: SeatIndex, text: z.string().min(1).max(900), spells: z.boolean().optional() }),
  z.object({ type: z.literal("review"), seat: SeatIndex, notes: z.string().max(600) }),
  z.object({ type: z.literal("goto"), room: z.string().regex(ROOM_CODE) }),
]);
export type ViewerMessage = z.infer<typeof ViewerMessage>;
