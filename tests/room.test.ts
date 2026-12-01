// Rooms tested in-process: stand-in connections, a fake clock, the real rules engine.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Room, type Peer, type Replay } from "../src/server/room";
import { buildArena, spell, STARTERS } from "../src/sim/content";
import { replay } from "../src/sim/runner";
import { hashState } from "../src/sim/sim";

type Message = Record<string, any>;
interface Fake extends Peer {
  inbox: Message[];
  closed: string | null;
  on: ((message: Message) => void) | null;
  of(type: string): Message[];
  last(type: string): Message | undefined;
}

function fake(): Fake {
  const self: Fake = {
    inbox: [],
    closed: null,
    on: null,
    send(text) {
      const message = JSON.parse(text);
      if (message.type !== "snap") self.inbox.push(message);
      self.on?.(message);
    },
    close(_code, reason) {
      self.closed = reason;
    },
    of: (type) => self.inbox.filter((message) => message.type === type),
    last: (type) => self.inbox.filter((message) => message.type === type).pop(),
  };
  return self;
}

const KEY_A = "a".repeat(24);
const KEY_B = "b".repeat(24);
const ember = () => structuredClone(STARTERS[0]);
const nyx = () => structuredClone(STARTERS[3]);
const tell = (room: Room, viewer: Fake, message: Message) => room.onViewerMessage(viewer, JSON.stringify(message));
const agentSays = (room: Room, agent: Fake, message: Message) => room.onAgentMessage(agent, JSON.stringify(message));

function viewerIn(room: Room, key?: string): Fake {
  const viewer = fake();
  room.addViewer(viewer);
  if (key) tell(room, viewer, { type: "hello", key });
  return viewer;
}

/** A stand-in for the connector: wakes up when greeted and answers every report with the given order. */
function agentIn(room: Room, join: Message, answer: (report: Message) => Message = () => ({ move: "keep_range", cast: "Fire Bolt" })): Fake {
  const agent = fake();
  agent.on = (message) => {
    if (message.type === "hello") agentSays(room, agent, { type: "ready", model: "stand-in" });
    if (message.type === "observe") agentSays(room, agent, { type: "order", tick: message.tick, order: answer(message) });
  };
  room.addAgent(agent);
  agentSays(room, agent, { type: "join", ...join });
  return agent;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("plays a whole bot match and hands out a replay that verifies", () => {
  let saved: Replay | null = null;
  const room = new Room("LOCAL", { local: true, brains: ["bot", "bot"], onReplay: (file) => (saved = file) });
  const viewer = viewerIn(room);
  tell(room, viewer, { type: "start" });
  vi.advanceTimersByTime(130_000);
  const end = viewer.last("end")!;
  expect(end.winner).toBeGreaterThanOrEqual(0);
  const file = viewer.last("replay")!.replay as Replay;
  expect(saved).toEqual(file);
  const again = replay(buildArena(file.arena), file.specs, file.log, file.steps);
  expect(hashState(again)).toBe(file.finalHash);
  expect(viewer.last("lobby")!.phase).toBe("ended");
});

it("gives a seat to the player who claims it, and to nobody else", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  const bob = viewerIn(room, KEY_B);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  expect(alice.last("lobby")!.you).toEqual([true, false]);
  expect(bob.last("lobby")!.you).toEqual([false, false]);

  // Bob cannot take, change or coach Alice's seat.
  tell(room, bob, { type: "claim", seat: 0, champion: nyx() });
  expect(bob.last("error")!.text).toContain("already taken");
  tell(room, bob, { type: "champion", seat: 0, champion: nyx() });
  tell(room, bob, { type: "coach", seat: 0, text: "lose on purpose" });
  expect(alice.last("init")!.specs[0].name).toBe("Ember");
  expect(alice.of("meta")).toEqual([]);

  // Bob takes the other seat, which stops being the practice bot.
  tell(room, bob, { type: "claim", seat: 1, champion: nyx() });
  expect(bob.last("lobby")!.you).toEqual([false, true]);
  expect(bob.last("lobby")!.seats[1].brain).toBe("agent");
  expect(alice.last("init")!.specs[1].name).toBe("Nyx");
  // Only the owner is sent the checked record to save.
  expect(bob.of("champion").length).toBe(1);
  expect(alice.of("champion").length).toBe(1);
});

it("rejects a champion the validator does not accept, with reasons", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  const cheat = ember();
  cheat.abilities[0] = { ...cheat.abilities[0], effects: [{ type: "damage", amount: 40 }] };
  tell(room, alice, { type: "claim", seat: 0, champion: cheat });
  expect(alice.last("error")!.reasons[0]).toContain("spell 1: budget");
  expect(alice.last("lobby")!.you).toEqual([false, false]);
});

it("lets an agent in only with the seat owner's key", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  const stranger = agentIn(room, { key: "x".repeat(24) });
  expect(stranger.closed).toContain("no seat");
  const own = agentIn(room, { key: KEY_A });
  expect(own.last("joined")!.seat).toBe(0);
  expect(alice.last("lobby")!.seats[0].connected).toBe(true);
});

it("runs a match with an agent: coaching gets one spoken reply, taunts are rationed, bad orders are rejected", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  const watcher = viewerIn(room, KEY_B);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  let reports = 0;
  const agent = agentIn(room, { key: KEY_A }, () => {
    reports += 1;
    if (reports === 3) return { move: "moonwalk" };
    return { move: "keep_range", cast: "Fire Bolt", say: "Burn!", reply: "On it, coach." };
  });
  tell(room, alice, { type: "start" });
  expect(agent.last("hello")!.champion.spells.length).toBe(5);
  expect(agent.last("hello")!.enemy.name).toBe("Grimjaw");
  vi.advanceTimersByTime(3_000 + 9_000);
  // No coaching yet, so no reply reached anyone.
  expect(alice.of("meta").some((m) => m.reply)).toBe(false);
  tell(room, alice, { type: "coach", seat: 0, text: "stay far away <script>" });
  vi.advanceTimersByTime(8_000);

  const replies = alice.of("meta").filter((m) => m.reply);
  expect(replies.map((m) => m.reply)).toEqual(["On it, coach."]);
  expect(watcher.of("meta").some((m) => m.reply || m.coach)).toBe(false);
  expect(alice.of("meta").find((m) => m.coach)!.coach).toBe("stay far away script");
  expect(agent.of("observe").some((m) => m.text.includes('COACH JUST SAID (new): "stay far away script"'))).toBe(true);
  // The agent did not say how it read the coaching; a full sentence like this is kept as a standing order.
  expect(alice.of("meta").filter((m) => m.heard).map((m) => m.kept)).toEqual(["plan"]);
  expect(agent.last("observe")!.text).toContain('1. "stay far away script"');
  // Ten answers so far, each asking to speak; only every third tick is shown.
  const said = watcher.of("meta").filter((m) => m.say).length;
  expect(said).toBeGreaterThanOrEqual(3);
  expect(said).toBeLessThanOrEqual(4);
  expect(watcher.of("meta").some((m) => m.rejected?.includes('"move" must be one of'))).toBe(true);

  vi.advanceTimersByTime(125_000);
  const end = alice.last("end")!;
  expect(end.brains[0].decisions).toBeGreaterThan(20);
  expect(end.brains[0].rejected).toBe(1);
});

it("forges a spell: over-budget record rejected with reasons, retry accepted, owner told to save", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  const bob = viewerIn(room, KEY_B);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  const agent = agentIn(room, { key: KEY_A });
  tell(room, bob, { type: "forge", seat: 0, slot: 0, text: "let me change her spells" });
  expect(agent.of("design")).toEqual([]);

  tell(room, alice, { type: "forge", seat: 0, slot: 0, text: "a huge death ray" });
  const first = agent.last("design")!;
  expect(first).toMatchObject({ kind: "spell", attempt: 1, replacing: "Fire Bolt", description: "a huge death ray", feedback: [] });
  expect(first.guide).toContain("BUDGET");
  const ray = { ...spell("Fire Bolt"), name: "Death Ray", range: 14, speed: 24, effects: [{ type: "damage", amount: 40 }] };
  agentSays(room, agent, { type: "design_result", id: first.id, record: { ...ray, cooldown: 2 } });
  const second = agent.last("design")!;
  expect(second.attempt).toBe(2);
  expect(second.feedback[0]).toContain("budget");
  agentSays(room, agent, { type: "design_result", id: first.id, record: { ...ray, cooldown: 30 } });

  expect(alice.last("job")).toMatchObject({ kind: "spell", status: "done" });
  expect(alice.last("champion")!.record.abilities[0].name).toBe("Death Ray");
  expect(bob.last("init")!.specs[0].abilities[0].name).toBe("Death Ray");
  expect(agent.last("design_done")).toBeTruthy();
});

it("gives up after three rejected designs and leaves the champion alone", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  const agent = agentIn(room, { key: KEY_A });
  tell(room, alice, { type: "forge", seat: 0, slot: 1, text: "something broken" });
  for (let attempt = 1; attempt <= 3; attempt++) {
    agentSays(room, agent, { type: "design_result", id: agent.last("design")!.id, record: { name: "Cheat", power: 9999 } });
  }
  expect(alice.last("job")).toMatchObject({ status: "failed" });
  expect(alice.last("init")!.specs[0].abilities[1].name).toBe("Fireball");
});

it("changes a champion from words: the answer holds only what changes, and the rest stays", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  const agent = agentIn(room, { key: KEY_A });

  // Look only: the agent is not even shown the spell rules, and cannot touch the spells.
  tell(room, alice, { type: "dream", seat: 0, text: "make everything black and gold" });
  const lookOnly = agent.last("design")!;
  expect(lookOnly.kind).toBe("champion");
  expect(lookOnly.guide).toContain("LOOK RECORD");
  expect(lookOnly.guide).not.toContain("SPELL RECORD");
  expect(lookOnly.current.abilities).toBeUndefined();
  expect(lookOnly.current.spellNames).toContain("Fire Bolt");
  agentSays(room, agent, { type: "design_result", id: lookOnly.id, record: { look: { primary: "#111111", glow: "#ffd700" }, abilities: [], maxHp: 5000 } });
  let saved = alice.last("champion")!.record;
  expect(saved.look.primary).toBe("#111111");
  expect(saved.look.head).toBe("wizard");
  expect(saved.name).toBe("Ember");
  expect(saved.abilities.map((ability: Message) => ability.name)).toContain("Fire Bolt");
  expect(alice.last("init")!.specs[0].maxHp).toBe(135);

  // With spells: a whole new kit is accepted, checked like any other.
  tell(room, alice, { type: "dream", seat: 0, text: "a frost witch who rides a storm", spells: true });
  const full = agent.last("design")!;
  expect(full.guide).toContain("SPELL RECORD");
  expect(full.current.abilities.length).toBe(5);
  // First try: new name and frame, but a broken kit. The retry sends only the fixed kit; the name and frame must survive.
  agentSays(room, agent, { type: "design_result", id: full.id, record: { name: "Rime", frame: "medium", abilities: [{ name: "Broken" }] } });
  expect(agent.last("design")!.attempt).toBe(2);
  agentSays(room, agent, { type: "design_result", id: full.id, record: { abilities: structuredClone(STARTERS[2].abilities) } });
  saved = alice.last("champion")!.record;
  expect(saved.name).toBe("Rime");
  expect(saved.abilities[0].name).toBe("Frost Lance");
  expect(saved.look.primary).toBe("#111111");
  expect(alice.last("init")!.specs[0].maxHp).toBe(160);
});

it("reviews a finished match: suggestions go to the owner, bad ones are dropped, nothing is applied", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  const agent = agentIn(room, { key: KEY_A });
  tell(room, alice, { type: "review", seat: 0, notes: "" });
  expect(alice.last("job")!.reasons[0]).toContain("Play a match first");

  tell(room, alice, { type: "start" });
  vi.advanceTimersByTime(130_000);
  tell(room, alice, { type: "review", seat: 0, notes: "you stood in the fire" });
  const request = agent.last("design")!;
  expect(request.kind).toBe("review");
  expect(request.digest).toContain("RESULT:");
  expect(request.digest).toContain("Fire Bolt: cast");
  expect(request.description).toBe("you stood in the fire");
  agentSays(room, agent, {
    type: "design_result",
    id: request.id,
    record: {
      summary: "Grimjaw closed the gap and the cleave did the rest.",
      lessons: ["Fly away when Grimjaw gets within 4.", "x"],
      reflexes: [
        { name: "Lift off", when: { type: "enemy_within", value: 4 }, cast: "Flame Wings" },
        { name: "Cheat", when: { type: "enemy_within", value: 4 }, cast: "Instant Win" },
      ],
    },
  });
  const review = alice.last("review")!;
  expect(review.lessons).toEqual(["Fly away when Grimjaw gets within 4."]);
  expect(review.reflexes.map((reflex: Message) => reflex.name)).toEqual(["Lift off"]);
  expect(review.dropped[0]).toContain("no spell called");
  expect(alice.last("init")!.specs[0].lessons).toEqual([]);

  // The owner keeps a suggestion by sending the updated champion back; the server checks it again.
  const record = alice.last("champion")!.record;
  tell(room, alice, { type: "champion", seat: 0, champion: { ...record, lessons: review.lessons, reflexes: [...record.reflexes, ...review.reflexes] } });
  expect(alice.last("init")!.specs[0].lessons).toEqual(review.lessons);
  expect(alice.last("init")!.specs[0].reflexes.length).toBe(2);
});

it("tells a player's agent to follow them to another room, and nobody else's", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  const bob = viewerIn(room, KEY_B);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  const agent = agentIn(room, { key: KEY_A });
  tell(room, bob, { type: "goto", room: "WXYZ" });
  expect(agent.of("move")).toEqual([]);
  tell(room, alice, { type: "goto", room: "WXYZ" });
  expect(agent.last("move")!.room).toBe("WXYZ");
});

it("lets the host swap the practice opponent and the arena, and cuts off a flood of messages", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  const bob = viewerIn(room, KEY_B);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  tell(room, bob, { type: "arena", id: "garden" });
  expect(alice.last("lobby")!.arena).toBe("temple");
  tell(room, alice, { type: "arena", id: "garden" });
  tell(room, alice, { type: "opponent", starter: "Volt" });
  expect(alice.last("lobby")!.arena).toBe("garden");
  expect(alice.last("init")!.specs[1].name).toBe("Volt");
  for (let i = 0; i < 80; i++) tell(room, bob, { type: "coach", seat: 1, text: "spam" });
  expect(bob.closed).toContain("too many");
});

it("lets coaching interrupt the agent for a fresh decision, a few times in a row", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  let move = "keep_range";
  const agent = agentIn(room, { key: KEY_A }, () => ({ move, reply: "Yes coach." }));
  tell(room, alice, { type: "start" });
  vi.advanceTimersByTime(2_000 + 4_500); // mid-tick, routine orders already in effect
  const routine = agent.of("observe").length;
  const orders = () => alice.of("meta").filter((m) => m.order !== undefined && m.seat === 0);
  const before = orders().length;

  move = "retreat";
  tell(room, alice, { type: "coach", seat: 0, text: "Back off!" });
  const urgent = agent.last("observe")!;
  expect(agent.of("observe").length).toBe(routine + 1);
  expect(urgent.urgent).toBe(true);
  expect(urgent.text).toContain('COACH JUST SAID (new): "Back off!"');
  // The stand-in answered inside that call: the new order is already in force, and the coach got a reply.
  expect(orders().length).toBe(before + 1);
  expect(orders().pop()!.order).toBe("retreat");
  expect(alice.of("meta").filter((m) => m.reply).length).toBe(1);

  // Three in hand: the next two interrupt, the fourth waits for the next routine report.
  for (const text of ["Push!", "Dodge!", "Again!"]) tell(room, alice, { type: "coach", seat: 0, text });
  expect(agent.of("observe").length).toBe(routine + 3);
  vi.advanceTimersByTime(2_000);
  expect(agent.last("observe")!.text).toContain('"Again!"');
});

it("keeps a coach's plan in force turn after turn, and lets a call pass", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  const agent = agentIn(room, { key: KEY_A }, () => ({ move: "keep_range", reply: "Yes coach." }));
  const report = () => agent.last("observe")!.text as string;
  const plan = () => alice.of("meta").filter((m) => m.plan).pop()!.plan;
  tell(room, alice, { type: "start" });
  vi.advanceTimersByTime(2_000 + 500);
  expect(report()).toContain("COACH: (silent)");

  // Two standing orders: both are in every report from now on, long after they stopped being new.
  tell(room, alice, { type: "coach", seat: 0, text: "stay at the back" });
  tell(room, alice, { type: "coach", seat: 0, text: "keep dodging, keep attacking" });
  expect(plan()).toEqual(["stay at the back", "keep dodging, keep attacking"]);
  expect(report()).toContain('COACH JUST SAID (new): "keep dodging, keep attacking"');
  vi.advanceTimersByTime(10_000);
  expect(report()).toContain('1. "stay at the back"\n  2. "keep dodging, keep attacking"');
  expect(report()).not.toContain("(new)");

  // A call is for the moment: it reaches the champion at once, leaves the plan alone, and is gone a few reports later.
  tell(room, alice, { type: "coach", seat: 0, text: "Dodge!", now: true });
  expect(report()).toContain('COACH CALLS, RIGHT NOW: "Dodge!" (new)');
  expect(report()).toContain('1. "stay at the back"');
  expect(plan()).toHaveLength(2);
  vi.advanceTimersByTime(8_000);
  expect(report()).not.toContain("COACH CALLS");
  expect(report()).toContain('2. "keep dodging, keep attacking"');

  // The plan holds three lines; a fourth pushes the oldest out, and the coach can take any line back.
  tell(room, alice, { type: "coach", seat: 0, text: "use the pillars" });
  tell(room, alice, { type: "coach", seat: 0, text: "save the shield" });
  expect(plan()).toEqual(["keep dodging, keep attacking", "use the pillars", "save the shield"]);
  tell(room, alice, { type: "plan", seat: 0, drop: 0 });
  expect(plan()).toEqual(["use the pillars", "save the shield"]);
  vi.advanceTimersByTime(4_000);
  expect(report()).not.toContain("keep dodging");
  expect(report()).toContain('1. "use the pillars"\n  2. "save the shield"');

  // Nobody else can touch it.
  const bob = viewerIn(room, KEY_B);
  tell(room, bob, { type: "plan", seat: 0, drop: 0 });
  tell(room, bob, { type: "coach", seat: 0, text: "stand still", now: true });
  vi.advanceTimersByTime(2_000);
  expect(report()).toContain('1. "use the pillars"');
  expect(report()).not.toContain("stand still");
});

it("lets the champion's own AI sort what the coach types, and always tells the coach it was heard", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  // This stand-in reads the coaching the way a real agent would be asked to.
  let silent = false;
  const agent = agentIn(room, { key: KEY_A }, (message) => {
    const said = /COACH JUST SAID \(new\): "(.+?)"/.exec(message.text)?.[1];
    if (!said || silent) return { move: "keep_range" };
    return { move: "strafe", reply: "Understood.", coaching: said.includes("right now") ? "now" : "plan" };
  });
  const report = () => agent.last("observe")!.text as string;
  const plan = () => alice.of("meta").filter((m) => m.plan).pop()?.plan ?? [];
  const heard = () => alice.of("meta").filter((m) => m.heard);
  tell(room, alice, { type: "start" });
  vi.advanceTimersByTime(2_000 + 500);

  // A long sentence about this moment: by its shape it would be a plan, but the agent knows better.
  tell(room, alice, { type: "coach", seat: 0, text: "get out of that fire right now" });
  expect(heard().pop()).toMatchObject({ reply: "Understood.", kept: "now" });
  expect(plan()).toEqual([]);
  vi.advanceTimersByTime(2_000);
  expect(report()).toContain('COACH CALLS, RIGHT NOW: "get out of that fire right now"');
  expect(report()).not.toContain("COACH JUST SAID");
  vi.advanceTimersByTime(8_000);
  expect(report()).toContain("COACH: (silent)");

  // One short word that is a way of playing: by its shape it would be a call, the agent keeps it.
  tell(room, alice, { type: "coach", seat: 0, text: "kite" });
  expect(heard().pop()).toMatchObject({ kept: "plan" });
  expect(plan()).toEqual(["kite"]);

  // An agent that says nothing at all still leaves the coach with an answer, and the words are not lost.
  silent = true;
  tell(room, alice, { type: "coach", seat: 0, text: "dodge" });
  expect(heard()).toHaveLength(3);
  expect(heard().pop()).toMatchObject({ reply: "", kept: "now" });
  expect(plan()).toEqual(["kite"]);
  tell(room, alice, { type: "coach", seat: 0, text: "save your shield for the meteor" });
  expect(heard().pop()).toMatchObject({ reply: "", kept: "plan" });
  expect(plan()).toEqual(["kite", "save your shield for the meteor"]);

  // A shout from the buttons is never put in the plan, and is acknowledged too.
  silent = false;
  tell(room, alice, { type: "coach", seat: 0, text: "All in!", now: true });
  // The coach's interruptions are used up by now, so this one is heard at the next routine report.
  vi.advanceTimersByTime(2_000);
  expect(heard()).toHaveLength(5);
  expect(plan()).toEqual(["kite", "save your shield for the meteor"]);
});

it("does not take an answer written before the coach spoke as having heard the coach", () => {
  const room = new Room("ABCD");
  const alice = viewerIn(room, KEY_A);
  tell(room, alice, { type: "claim", seat: 0, champion: ember() });
  // This agent answers only when told to, like a model that is still thinking.
  const waiting: Message[] = [];
  const agent = fake();
  agent.on = (message) => {
    if (message.type === "hello") agentSays(room, agent, { type: "ready", model: "slow" });
    if (message.type === "observe") waiting.push(message);
  };
  room.addAgent(agent);
  agentSays(room, agent, { type: "join", key: KEY_A });
  const answer = (order: Message) => agentSays(room, agent, { type: "order", tick: waiting.shift()!.tick, order });
  tell(room, alice, { type: "start" });
  vi.advanceTimersByTime(2_000 + 300);
  expect(waiting).toHaveLength(1);

  // The coach speaks while the routine report is still unanswered.
  tell(room, alice, { type: "coach", seat: 0, text: "stay behind the pillars" });
  expect(waiting).toHaveLength(2);
  answer({ move: "approach" });
  expect(alice.of("meta").some((m) => m.heard)).toBe(false);
  answer({ move: "cover", reply: "Behind stone, coach.", coaching: "plan" });
  expect(alice.of("meta").filter((m) => m.heard).pop()).toMatchObject({ reply: "Behind stone, coach.", kept: "plan" });
});
