// One game room: the single source of truth for a fight.
// It runs the rules engine on a fixed clock, tells each agent only what its champion
// can see, validates everything that comes in, and streams the fight to viewers.
//
// A room knows nothing about how its connections are carried. The local server and the
// hosted one both hand it "peers" that can send text and be closed.

import { botOrder } from "../sim/bot";
import { ABILITY_BUDGET, abilityCost, forgeGuide } from "../sim/budget";
import { ARENA_IDS, buildArena, starter, STARTERS, type ArenaId } from "../sim/content";
import { describe, describeAbility, orderText, snapshot } from "../sim/observe";
import { applyOrder, createState, hashState, loadout, step } from "../sim/sim";
import { sanitize } from "../sim/text";
import {
  MATCH_STEPS,
  ORDER_DEADLINE_STEP,
  STANCES,
  STEPS_PER_SECOND,
  TICK_STEPS,
  type ChampionRecord,
  type ChampionSpec,
  type LoggedOrder,
  type Order,
  type State,
} from "../sim/types";
import { validateAbility } from "./ability";
import { cleanLesson, lookGuide, reflexGuide, validateChampion, validateReflex } from "./champion";
import { buildDigest, emptyStats, record, type MatchStats } from "./digest";
import { AgentMessage, coachingByShape, parseOrder, ViewerMessage } from "./protocol";

const STEP_MS = 1000 / STEPS_PER_SECOND;
const COUNTDOWN_MS = 2000;
const WAKE_TIMEOUT_MS = 45_000;
const JOB_ATTEMPTS = 3;
const JOB_TIMEOUT_MS = 120_000;
const MAX_MESSAGE = 24 * 1024;
const MAX_VIEWERS = 24;
const MESSAGES_PER_SECOND = 60;
/** New coaching makes the agent decide again at once. A coach can do that this many times in a row; one comes back every few seconds. */
const URGENT_MAX = 3;
/** A coach's plan holds this many standing orders; a new one pushes the oldest out. */
const PLAN_MAX = 3;
/** A call for the moment ("Dodge!") is shown to the champion for this many reports, then it is over. */
const CALL_REPORTS = 3;
const URGENT_RECHARGE_STEPS = 8 * STEPS_PER_SECOND;
/** A champion may taunt at most once in this many ticks. */
const SAY_EVERY_TICKS = 3;

export interface Peer {
  send(text: string): void;
  close(code: number, reason: string): void;
}

export interface Replay {
  version: 3;
  arena: string;
  specs: [ChampionSpec, ChampionSpec];
  steps: number;
  winner: number;
  finalHash: string;
  late: number[];
  log: LoggedOrder[];
}

export interface RoomOptions {
  /** A local room trusts everyone on this machine: any viewer controls both seats and agents join by seat number. */
  local?: boolean;
  /** Who drives each seat at the start. */
  brains?: [Brain, Brain];
  /** The folder the connector must be started from, when the server knows it (the local server does). */
  folder?: string;
  onReplay?(replay: Replay): void;
  log?(line: string): void;
}

type Brain = "agent" | "bot";
type Phase = "lobby" | "waking" | "countdown" | "running" | "ended";
type JobKind = "spell" | "champion" | "review";

interface Seat {
  /** The owner's player key, or "" when nobody owns the seat. */
  key: string;
  brain: Brain;
  spec: ChampionSpec;
  peer: Peer | null;
  ready: boolean;
  model: string;
  auth: string;
  /** Answer received for the current tick, waiting to take effect. */
  pending: Order | null;
  last: Order | null;
  said: string;
  saidTick: number;
  /** The coach's standing orders, oldest first. They stay in force until the coach changes them. */
  plan: string[];
  /** A call for this moment only, and how many more reports will carry it. */
  call: string;
  callLeft: number;
  /** What the coach said last and the champion has not been shown yet: a plan line, a call, or nothing. */
  fresh: "" | "plan" | "call";
  /** Typed coaching the agent has been shown but has not yet sorted into plan or call, and how often it was shown. */
  asked: string;
  askedShown: number;
  /** Answers still on their way that were written before the latest coaching; they cannot acknowledge it. */
  staleAnswers: number;
  /** True from a new coaching message until the champion has answered it. */
  owesReply: boolean;
  note: string;
  observedAt: number;
  dealtSeen: number;
  takenSeen: number;
  reflexesFired: string[];
  /** Urgent interruptions the coach has in hand. Fractions are one that is still coming back. */
  urgent: number;
  /** Orders the seat may still send: one per report it was given and has not answered, two at most. */
  open: number;
}

interface Viewer {
  peer: Peer;
  key: string;
  windowStart: number;
  count: number;
}

interface Job {
  id: number;
  kind: JobKind;
  seat: number;
  slot: number;
  description: string;
  /** For a champion change: whether the spells may be reworked too. */
  spells: boolean;
  /** For a champion change: everything the agent has changed so far, kept across retries. */
  patch: Record<string, unknown>;
  attempt: number;
  timer: ReturnType<typeof setTimeout>;
}

const toRecord = (spec: ChampionSpec): ChampionRecord => ({
  name: spec.name,
  personality: spec.personality,
  frame: spec.frame,
  look: spec.look,
  abilities: spec.abilities,
  lessons: spec.lessons,
  reflexes: spec.reflexes,
});

/** How to change a champion. With `spells` off, the agent is not shown the spell rules at all, which keeps it quick. */
function championGuide(spells: boolean): string {
  return `CHAMPION
A champion has a name (2 to 16 plain characters), a personality (up to 240 characters: how it talks and likes to fight), a frame ("light" is fast with 135 health, "medium" has 160, "heavy" is slow with 190), a voxel look${spells ? " and five to ten spells" : ""}.

YOUR ANSWER
You are given the champion as it is now and what the player asks for. Answer with one JSON object that holds ONLY the parts that change:
{"name": "...", "personality": "...", "frame": "...", "look": { ... }${spells ? `, "abilities": [ ... ]` : ""}}
- Leave out every key that stays the same. Asked for a red cape, you answer with "look" alone.
- Inside "look", give only the keys that change. "custom" is the exception: when you give it, it replaces the whole list of boxes, so repeat the boxes you want to keep.
- A change of outfit ("a red cape", "black and gold") changes the look and nothing else. Do it fully: the right colours, and your own boxes in "custom" whenever a ready-made part is not exactly what was asked.
- A change of who the champion is ("make it an undead lord", "a storm witch") changes everything that should follow: colours, parts and boxes, a fitting name, a fitting personality${spells ? ", and the spells" : ""}.
${
  spells
    ? `- "abilities", when given, is the complete new list of five to ten spell records. Make the spells fit who the champion now is: an undead lord raises the dead, a storm witch throws lightning. Keep spells that still fit; rework or replace the ones that do not. All spells together may cost at most 300 points. Give it at least one cheap spell with a short cooldown, then a way to control space, a way to escape or defend, and a signature move.`
    : `- Do not include "abilities". The spells stay as they are.`
}

${lookGuide()}${spells ? `\n\n${forgeGuide()}` : ""}`;
}

function reviewGuide(): string {
  return `You are reviewing a finished match for the champion you play. Suggest what it should learn.

ANSWER FORMAT
One JSON object and nothing else:
{"summary": "two or three sentences on what decided the match", "lessons": ["...", "..."], "reflexes": [ ... ]}
- lessons: 0 to 3 short rules for future fights, each under 160 characters, written as an instruction to the champion ("Save Blink for when the hook is ready"). Concrete and tied to what happened. Do not repeat lessons the champion already has.
- reflexes: 0 to 2 reflex records. Only suggest one when the match shows a moment where reacting at once would have helped.

${reflexGuide()}`;
}

export class Room {
  private local: boolean;
  private seats: [Seat, Seat];
  private arenaId: ArenaId = "temple";
  private state: State;
  private stats: MatchStats;
  private log: LoggedOrder[] = [];
  private phase: Phase = "lobby";
  private currentTick = -1;
  private nextStepAt = 0;
  private loop: ReturnType<typeof setInterval> | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private viewers = new Map<Peer, Viewer>();
  /** Connected agents and the seat each has joined (-1 before it joins). */
  private agents = new Map<Peer, number>();
  private job: Job | null = null;
  private nextJobId = 1;
  /** What each seat's agent reads when asked to review the last match. */
  private digests: [string, string] = ["", ""];

  constructor(
    readonly code: string,
    private options: RoomOptions = {},
  ) {
    this.local = Boolean(options.local);
    const brains = options.brains ?? (this.local ? ["agent", "agent"] : ["agent", "bot"]);
    this.seats = [this.makeSeat(brains[0], starter("Ember")), this.makeSeat(brains[1], starter("Grimjaw"))];
    this.state = createState(buildArena(this.arenaId), this.specs());
    this.stats = emptyStats(this.state);
  }

  /** When anyone last did anything here. A host may put a room to sleep after a long silence. */
  lastActive = Date.now();

  get empty(): boolean {
    return this.viewers.size === 0 && this.agents.size === 0;
  }

  /** Closes every connection, for example when the room has been idle for too long. */
  closeAll(code: number, reason: string): void {
    for (const peer of [...this.viewers.keys(), ...this.agents.keys()]) peer.close(code, reason);
  }

  // ---------- small helpers ----------

  private makeSeat(brain: Brain, spec: ChampionSpec): Seat {
    return {
      key: "",
      brain,
      spec,
      peer: null,
      ready: false,
      model: "",
      auth: "",
      pending: null,
      last: null,
      said: "",
      saidTick: -99,
      plan: [],
      call: "",
      callLeft: 0,
      fresh: "",
      asked: "",
      askedShown: 0,
      staleAnswers: 0,
      owesReply: false,
      note: "",
      observedAt: 0,
      dealtSeen: 0,
      takenSeen: 0,
      reflexesFired: [],
      urgent: URGENT_MAX,
      open: 0,
    };
  }

  private specs = (): [ChampionSpec, ChampionSpec] => [this.seats[0].spec, this.seats[1].spec];
  private say = (line: string) => this.options.log?.(`[room ${this.code}] ${line}`);
  private owns = (viewer: Viewer, seat: number) => this.local || (this.seats[seat].key !== "" && this.seats[seat].key === viewer.key);
  private isHost = (viewer: Viewer) => this.owns(viewer, 0);
  private busy = () => this.phase === "waking" || this.phase === "countdown" || this.phase === "running";
  private filled = (seat: Seat) => seat.brain === "bot" || seat.peer !== null;

  private sendTo(peer: Peer | null, message: unknown): void {
    if (!peer) return;
    try {
      peer.send(JSON.stringify(message));
    } catch {
      // A closed connection is cleaned up by its own close event.
    }
  }

  private broadcast(message: unknown): void {
    const text = JSON.stringify(message);
    for (const viewer of this.viewers.values()) {
      try {
        viewer.peer.send(text);
      } catch {
        // See sendTo.
      }
    }
  }

  private toOwners(seat: number, message: unknown): void {
    for (const viewer of this.viewers.values()) if (this.owns(viewer, seat)) this.sendTo(viewer.peer, message);
  }

  private fail(peer: Peer, text: string, reasons: string[] = []): void {
    this.sendTo(peer, { type: "error", text, reasons });
  }

  private lobbyFor(viewer: Viewer, startsInMs?: number) {
    return {
      type: "lobby",
      room: this.code,
      local: this.local,
      folder: this.options.folder ?? "",
      phase: this.phase,
      arena: this.arenaId,
      you: [this.owns(viewer, 0), this.owns(viewer, 1)],
      host: this.isHost(viewer),
      job: this.job ? { kind: this.job.kind, seat: this.job.seat } : null,
      reviewable: [this.digests[0] !== "", this.digests[1] !== ""],
      startsInMs,
      seats: this.seats.map((seat) => ({
        brain: seat.brain,
        owned: this.local || seat.key !== "",
        connected: seat.peer !== null,
        ready: seat.brain === "bot" || seat.ready,
        model: seat.model,
        auth: seat.auth,
      })),
    };
  }

  private pushLobby(startsInMs?: number): void {
    for (const viewer of this.viewers.values()) this.sendTo(viewer.peer, this.lobbyFor(viewer, startsInMs));
  }

  private initMessage() {
    const specs = this.specs();
    return {
      type: "init",
      arenaId: this.arenaId,
      specs,
      budget: ABILITY_BUDGET,
      costs: specs.map((spec) => spec.abilities.map((ability) => abilityCost(ability).total)),
      tickSteps: TICK_STEPS,
      stepsPerSecond: STEPS_PER_SECOND,
      matchSteps: MATCH_STEPS,
    };
  }

  /** Builds a fresh fight from the current champions and arena, and shows it to everyone. */
  private resetMatch(): void {
    this.state = createState(buildArena(this.arenaId), this.specs());
    this.stats = emptyStats(this.state);
    this.log = [];
    this.currentTick = -1;
    for (const seat of this.seats) {
      Object.assign(seat, { pending: null, last: null, said: "", saidTick: -99, note: "", dealtSeen: 0, takenSeen: 0, reflexesFired: [], urgent: URGENT_MAX, open: 0 });
      // A plan made in the lobby opens the match; a call from the last match does not.
      seat.call = "";
      seat.callLeft = 0;
      seat.asked = "";
      seat.askedShown = 0;
      seat.staleAnswers = 0;
      seat.owesReply = false;
      seat.fresh = seat.plan.length > 0 ? "plan" : "";
    }
    this.broadcast(this.initMessage());
    this.broadcast({ type: "snap", ...snapshot(this.state) });
  }

  /** Called after a seat's champion changed. The owner's browser is told so it can save the checked record. */
  private seatChanged(seat: number, notes: string[] = []): void {
    this.digests[seat] = "";
    this.toOwners(seat, { type: "champion", seat, record: toRecord(this.seats[seat].spec), notes });
    if (this.phase === "ended") this.phase = "lobby";
    this.resetMatch();
    this.pushLobby();
  }

  // ---------- match flow ----------

  private hello(index: number): void {
    const seat = this.seats[index];
    const foe = this.seats[1 - index].spec;
    const { arena } = this.state;
    seat.ready = false;
    this.sendTo(seat.peer, {
      type: "hello",
      seat: index,
      champion: {
        name: seat.spec.name,
        personality: seat.spec.personality,
        frame: seat.spec.frame,
        maxHp: seat.spec.maxHp,
        spells: seat.spec.abilities.map(describeAbility),
        lessons: seat.spec.lessons,
        reflexes: loadout(seat.spec).map((reflex) => {
          const when = `${reflex.when.type}${reflex.when.value !== undefined ? ` ${reflex.when.value}` : ""}`;
          return `${reflex.name}: when ${when}${reflex.cast ? `, cast ${reflex.cast}` : ""}${reflex.move ? `, switch to ${reflex.move}` : ""}`;
        }),
      },
      // The opponent's words are cleaned here, before they ever reach the other agent.
      enemy: {
        name: sanitize(foe.name, 20),
        maxHp: foe.maxHp,
        spells: foe.abilities.map((ability) => ({
          name: sanitize(ability.name, 24),
          text: describeAbility({ ...ability, name: "it" }).replace(/^it: /, ""),
        })),
      },
      arena: { name: arena.name, brief: arena.brief, size: arena.size },
      stances: STANCES,
      tickSeconds: TICK_STEPS / STEPS_PER_SECOND,
      matchSeconds: MATCH_STEPS / STEPS_PER_SECOND,
    });
  }

  private requestStart(viewer: Viewer): void {
    if (!this.owns(viewer, 0) && !this.owns(viewer, 1)) return;
    if (this.busy() || this.job) return;
    if (!this.seats.every(this.filled)) {
      return this.fail(viewer.peer, "Both champions need a brain before the match can start: a connected Claude, or the practice bot.");
    }
    this.resetMatch();
    // The champions wake up while the countdown runs, so a match starts as soon as both are done.
    this.phase = "countdown";
    this.counted = false;
    this.seats.forEach((seat, index) => {
      if (seat.brain === "agent") this.hello(index); // a fresh agent session for every match
    });
    this.pushLobby(COUNTDOWN_MS);
    setTimeout(() => {
      if (this.phase !== "countdown") return;
      this.counted = true;
      if (!this.awake()) {
        this.phase = "waking";
        this.pushLobby();
      }
      this.maybeBegin();
    }, COUNTDOWN_MS);
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => {
      if (this.phase !== "waking" && this.phase !== "countdown") return;
      this.phase = "lobby";
      this.broadcast({ type: "error", text: "A champion's Claude did not wake up in time. Check the connector's terminal.", reasons: [] });
      this.pushLobby();
    }, WAKE_TIMEOUT_MS);
  }

  private counted = false;
  /** True once this tick's orders have taken effect. */
  private applied = false;
  private awake = () => this.seats.every((seat) => seat.brain === "bot" || seat.ready);

  private maybeBegin(): void {
    if (!this.counted || (this.phase !== "waking" && this.phase !== "countdown") || !this.awake()) return;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.phase = "running";
    this.nextStepAt = Date.now();
    this.pushLobby();
    this.loop = setInterval(() => this.pump(), 10);
  }

  private pump(): void {
    if (this.phase !== "running") return;
    const now = Date.now();
    if (now - this.nextStepAt > 250) this.nextStepAt = now; // fell far behind; do not fast-forward
    while (this.phase === "running" && now >= this.nextStepAt) {
      this.runStep();
      this.nextStepAt += STEP_MS;
    }
  }

  private beginTick(): void {
    const { state } = this;
    this.currentTick = state.step / TICK_STEPS;
    this.applied = false;
    this.seats.forEach((seat, index) => {
      seat.pending = null;
      if (seat.brain === "bot") {
        seat.pending = botOrder(state, index);
        return;
      }
      this.report(index, false);
    });
  }

  /** Sends a seat's agent a fresh report of the fight. An urgent one arrives between ticks, right after new coaching. */
  private report(index: number, urgent: boolean): void {
    const { state } = this;
    const seat = this.seats[index];
    const champ = state.champs[index];
    const foeSeat = this.seats[1 - index];
    // Coaching the agent has seen twice without sorting it is sorted for it, so nothing the coach says is lost.
    if (seat.asked && seat.askedShown >= 2) this.heard(index, "", "");
    const text = describe(state, index, {
      asked: seat.asked,
      plan: seat.plan,
      call: seat.callLeft > 0 ? seat.call : "",
      // Stays marked new until the champion has answered it, so a late answer does not swallow the reply.
      fresh: seat.fresh,
      note: seat.note,
      enemySaid: foeSeat.saidTick === this.currentTick - 1 ? foeSeat.said : "",
      dealt: champ.dealt - seat.dealtSeen,
      taken: champ.taken - seat.takenSeen,
      reflexes: seat.reflexesFired,
    });
    seat.dealtSeen = champ.dealt;
    seat.takenSeen = champ.taken;
    seat.reflexesFired = [];
    if (!seat.owesReply) seat.fresh = "";
    if (seat.callLeft > 0) seat.callLeft -= 1;
    if (seat.asked) seat.askedShown += 1;
    seat.note = "";
    seat.observedAt = Date.now();
    seat.open = Math.min(2, seat.open + 1);
    if (seat.ready) this.sendTo(seat.peer, { type: "observe", tick: this.currentTick, text, urgent });
  }

  private applyOrders(): void {
    this.seats.forEach((seat, index) => {
      let late = false;
      if (seat.pending) {
        seat.last = seat.pending;
      } else if (seat.brain === "agent") {
        late = true;
        this.stats.late[index] += 1;
      }
      // A champion whose agent answered late repeats its last order.
      if (!seat.last) return;
      applyOrder(this.state, index, seat.last);
      this.log.push({ step: this.state.step, seat: index, order: seat.last });
      const stance = seat.last.move;
      this.stats.stances[index][stance] = (this.stats.stances[index][stance] ?? 0) + 1;
      this.broadcast({ type: "meta", seat: index, order: orderText(this.state, index, seat.last), late, lateCount: this.stats.late[index] });
      seat.pending = null;
    });
  }

  private runStep(): void {
    const { state } = this;
    const tickPhase = state.step % TICK_STEPS;
    if (tickPhase === 0) this.beginTick();
    // Orders land for both champions at the same step: as soon as both have answered, or at the deadline.
    if (!this.applied && (tickPhase === ORDER_DEADLINE_STEP || this.seats.every((seat) => seat.pending !== null))) {
      this.applied = true;
      this.applyOrders();
    }
    step(state);
    for (const seat of this.seats) seat.urgent = Math.min(URGENT_MAX, seat.urgent + 1 / URGENT_RECHARGE_STEPS);
    record(this.stats, state, state.events);
    for (const event of state.events) {
      if (event.t === "reflex") this.seats[event.seat].reflexesFired.push(loadout(state.specs[event.seat])[event.r]?.name ?? "reflex");
    }
    this.broadcast({ type: "snap", ...snapshot(state) });
    if (state.winner !== -1) this.endMatch();
  }

  private endMatch(): void {
    const { state, stats } = this;
    this.phase = "ended";
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
    const result = {
      type: "end",
      winner: state.winner,
      hp: state.champs.map((champ) => Math.ceil(champ.hp)),
      seconds: Math.round(state.step / STEPS_PER_SECOND),
      brains: this.seats.map((seat, index) => ({
        brain: seat.brain,
        model: seat.model,
        decisions: stats.decisions[index],
        averageMs: stats.decisions[index] ? Math.round(stats.totalMs[index] / stats.decisions[index]) : 0,
        late: stats.late[index],
        rejected: stats.rejected[index],
      })),
    };
    this.broadcast(result);
    for (const seat of this.seats) this.sendTo(seat.peer, { type: "end" });
    this.digests = [buildDigest(state, stats, 0), buildDigest(state, stats, 1)];
    const replay: Replay = {
      version: 3,
      arena: this.arenaId,
      specs: this.specs(),
      steps: state.step,
      winner: state.winner,
      finalHash: hashState(state),
      late: stats.late,
      log: this.log,
    };
    this.broadcast({ type: "replay", replay });
    this.options.onReplay?.(replay);
    this.say(`match over after ${result.seconds}s, winner seat ${state.winner}`);
    this.pushLobby();
  }

  // ---------- jobs for the designing agent: spells, whole champions, reviews ----------

  private startJob(viewer: Viewer, kind: JobKind, seatIndex: number, slot: number, text: string, spells = false): void {
    const seat = this.seats[seatIndex];
    const refuse = (reason: string) => this.sendTo(viewer.peer, { type: "job", kind, status: "failed", seat: seatIndex, slot, reasons: [reason] });
    if (!this.owns(viewer, seatIndex)) return;
    if (this.busy()) return refuse("This can only be done between matches.");
    if (this.job) return refuse("Claude is still working on something else in this room.");
    if (!seat.peer) return refuse("This champion has no Claude connected. Start the connector first.");
    const description = sanitize(text, kind === "champion" ? 600 : 300);
    if (kind !== "review" && description.length < 3) return refuse("Describe what you want in a few words.");
    if (kind === "spell" && !seat.spec.abilities[slot]) return refuse("That spell slot does not exist.");
    if (kind === "review" && !this.digests[seatIndex]) return refuse("Play a match first; there is nothing to review yet.");
    this.job = { id: this.nextJobId++, kind, seat: seatIndex, slot, description, spells, patch: {}, attempt: 1, timer: setTimeout(() => {}, 0) };
    this.askJob([]);
    this.pushLobby();
  }

  /** Asks the seat's agent for a record. `feedback` carries the reasons the previous attempt was rejected. */
  private askJob(feedback: string[]): void {
    const job = this.job;
    if (!job) return;
    const seat = this.seats[job.seat];
    const spec = seat.spec;
    clearTimeout(job.timer);
    job.timer = setTimeout(() => this.finishJob(false, ["Claude did not answer in time."]), JOB_TIMEOUT_MS);
    const base = { type: "design", id: job.id, kind: job.kind, attempt: job.attempt, description: job.description, feedback };
    if (job.kind === "spell") {
      this.sendTo(seat.peer, {
        ...base,
        guide: forgeGuide(),
        champion: { name: spec.name, personality: spec.personality },
        replacing: spec.abilities[job.slot].name,
        keeping: spec.abilities.filter((_, index) => index !== job.slot).map((ability) => ability.name),
      });
    } else if (job.kind === "champion") {
      const { lessons: _lessons, reflexes: _reflexes, abilities, ...rest } = toRecord(spec);
      // Without the spells in play the agent sees only their names, enough to keep the look in tune with them.
      const current = job.spells ? { ...rest, abilities } : { ...rest, spellNames: abilities.map((ability) => ability.name) };
      this.sendTo(seat.peer, { ...base, guide: championGuide(job.spells), current });
    } else {
      this.sendTo(seat.peer, {
        ...base,
        guide: reviewGuide(),
        champion: {
          name: spec.name,
          personality: spec.personality,
          spells: spec.abilities.map(describeAbility),
          lessons: spec.lessons,
          reflexes: spec.reflexes.map((reflex) => reflex.name),
        },
        digest: this.digests[job.seat],
      });
    }
    this.broadcast({ type: "job", kind: job.kind, status: "working", seat: job.seat, slot: job.slot, attempt: job.attempt, reasons: feedback });
  }

  private finishJob(ok: boolean, reasons: string[], extra: Record<string, unknown> = {}): void {
    const job = this.job;
    if (!job) return;
    clearTimeout(job.timer);
    this.sendTo(this.seats[job.seat].peer, { type: "design_done", id: job.id });
    this.job = null;
    this.broadcast({ type: "job", kind: job.kind, status: ok ? "done" : "failed", seat: job.seat, slot: job.slot, reasons, ...extra });
    this.pushLobby();
  }

  private onJobResult(seatIndex: number, id: number, raw: unknown): void {
    const job = this.job;
    if (!job || job.id !== id || job.seat !== seatIndex) return;
    const seat = this.seats[seatIndex];
    const retry = (reasons: string[]) => {
      this.say(`${job.kind} attempt ${job.attempt} rejected: ${reasons.join(" | ")}`);
      if (job.attempt >= JOB_ATTEMPTS) return this.finishJob(false, reasons);
      job.attempt += 1;
      this.askJob(reasons);
    };
    if (raw === null || typeof raw !== "object") return retry(["The answer was not a JSON record."]);

    if (job.kind === "spell") {
      const old = seat.spec.abilities[job.slot];
      const others = seat.spec.abilities.filter((_, index) => index !== job.slot).map((ability) => ability.name);
      const check = validateAbility(raw, others);
      if (!check.ok) return retry(check.reasons);
      seat.spec = {
        ...seat.spec,
        abilities: seat.spec.abilities.map((ability, index) => (index === job.slot ? check.ability : ability)),
        // Reflexes that cast the replaced spell have nothing to cast any more.
        reflexes: seat.spec.reflexes.filter((reflex) => reflex.cast !== old.name),
      };
      this.say(`${seat.spec.name} learned ${check.ability.name} (${check.cost.total} points)`);
      this.finishJob(true, [], { ability: check.ability, cost: check.cost.total });
      return this.seatChanged(seatIndex);
    }

    if (job.kind === "champion") {
      // What the champion has learned stays with it. Reflexes for spells it no longer has are dropped by the check.
      // The answer holds only what changes; everything else stays exactly as the champion has it.
      const now = toRecord(seat.spec);
      // A retry often carries only the fix. What an earlier attempt changed is kept, so nothing gets lost.
      const answer = raw as Record<string, unknown>;
      const isObject = (value: unknown): value is object => typeof value === "object" && value !== null && !Array.isArray(value);
      job.patch = { ...job.patch, ...answer, ...(isObject(job.patch.look) || isObject(answer.look) ? { look: { ...(job.patch.look as object), ...(answer.look as object) } } : {}) };
      const patch = job.patch;
      this.say(`champion change attempt ${job.attempt} touches: ${Object.keys(answer).join(", ") || "nothing"}`);
      const look = isObject(patch.look) ? { ...now.look, ...patch.look } : now.look;
      const check = validateChampion({
        name: patch.name ?? now.name,
        personality: patch.personality ?? now.personality,
        frame: patch.frame ?? now.frame,
        look,
        abilities: job.spells && Array.isArray(patch.abilities) ? patch.abilities : now.abilities,
        lessons: now.lessons,
        reflexes: now.reflexes,
      });
      if (!check.ok) return retry(check.reasons);
      seat.spec = check.spec;
      this.say(`champion designed: ${check.spec.name}`);
      this.finishJob(true, []);
      return this.seatChanged(seatIndex, check.notes);
    }

    // Review: suggestions go to the owner, who decides what to keep. Nothing is applied here.
    const data = raw as { summary?: unknown; lessons?: unknown; reflexes?: unknown };
    const dropped: string[] = [];
    const lessons = (Array.isArray(data.lessons) ? data.lessons : [])
      .slice(0, 3)
      .map(cleanLesson)
      .filter((lesson) => lesson && !seat.spec.lessons.includes(lesson));
    const reflexes = [];
    for (const entry of (Array.isArray(data.reflexes) ? data.reflexes : []).slice(0, 2)) {
      const check = validateReflex(entry, seat.spec.abilities);
      if (check.ok) reflexes.push(check.reflex);
      else dropped.push(...check.reasons);
    }
    this.toOwners(seatIndex, { type: "review", seat: seatIndex, summary: sanitize(data.summary, 400), lessons, reflexes, dropped });
    this.finishJob(true, []);
  }

  // ---------- viewers ----------

  addViewer(peer: Peer): void {
    if (this.viewers.size >= MAX_VIEWERS) return peer.close(1013, "room is full");
    const viewer: Viewer = { peer, key: "", windowStart: Date.now(), count: 0 };
    this.viewers.set(peer, viewer);
    this.sendTo(peer, this.initMessage());
    this.sendTo(peer, this.lobbyFor(viewer));
    this.sendTo(peer, { type: "snap", ...snapshot(this.state) });
    if (this.local) this.sendPrivate(viewer);
  }

  removeViewer(peer: Peer): void {
    this.viewers.delete(peer);
  }

  /** Things only a seat's owner sees: its coaching line and the checked champion record. */
  private sendPrivate(viewer: Viewer): void {
    this.seats.forEach((seat, index) => {
      if (!this.owns(viewer, index)) return;
      if (seat.plan.length > 0) this.sendTo(viewer.peer, { type: "meta", seat: index, plan: seat.plan });
    });
  }

  /** True when a connection sends more than it should. */
  private flooding(meter: { windowStart: number; count: number }): boolean {
    const now = Date.now();
    if (now - meter.windowStart > 1000) {
      meter.windowStart = now;
      meter.count = 0;
    }
    meter.count += 1;
    return meter.count > MESSAGES_PER_SECOND;
  }

  private parse(text: string): unknown {
    if (text.length > MAX_MESSAGE) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  onViewerMessage(peer: Peer, text: string): void {
    const viewer = this.viewers.get(peer);
    if (!viewer) return;
    if (this.flooding(viewer)) return peer.close(1008, "too many messages");
    this.lastActive = Date.now();
    const parsed = ViewerMessage.safeParse(this.parse(text));
    if (!parsed.success) return;
    const message = parsed.data;
    const between = !this.busy() && !this.job;

    switch (message.type) {
      case "hello":
        viewer.key = message.key;
        this.sendTo(peer, this.lobbyFor(viewer));
        this.sendPrivate(viewer);
        return;

      case "claim":
      case "champion": {
        const seat = this.seats[message.seat];
        if (!this.local && !viewer.key) return;
        if (!between) return this.fail(peer, "Champions can only be changed between matches.");
        const mine = this.owns(viewer, message.seat);
        if (message.type === "champion" && !mine) return;
        if (!mine) {
          if (seat.key !== "") return this.fail(peer, "That seat is already taken.");
          if (this.owns(viewer, 1 - message.seat)) return this.fail(peer, "You already have a seat in this room.");
        }
        const check = validateChampion(message.champion);
        if (!check.ok) return this.fail(peer, "The server did not accept that champion.", check.reasons);
        if (!mine) {
          seat.key = viewer.key;
          seat.brain = "agent";
          seat.plan = [];
          seat.call = "";
        }
        seat.spec = check.spec;
        return this.seatChanged(message.seat, check.notes);
      }

      case "release": {
        if (this.local || !this.owns(viewer, message.seat) || !between) return;
        this.vacate(message.seat, message.seat === 1 ? "bot" : "agent");
        return this.seatChanged(message.seat);
      }

      case "brain": {
        if (!between) return;
        const seat = this.seats[message.seat];
        if (this.owns(viewer, message.seat)) {
          seat.brain = message.brain;
        } else if (this.isHost(viewer) && message.seat === 1) {
          // The host fills the other seat with the practice bot, or opens it for a friend.
          this.vacate(1, message.brain);
        } else return;
        return this.seatChanged(message.seat);
      }

      case "opponent": {
        if (!between || !this.isHost(viewer) || this.local || this.seats[1].key !== "") return;
        if (!STARTERS.some((entry) => entry.name === message.starter)) return;
        this.seats[1].spec = starter(message.starter);
        return this.seatChanged(1);
      }

      case "arena":
        if (!between || !this.isHost(viewer) || !ARENA_IDS.includes(message.id as ArenaId)) return;
        this.arenaId = message.id as ArenaId;
        if (this.phase === "ended") this.phase = "lobby";
        this.resetMatch();
        return this.pushLobby();

      case "start":
        return this.requestStart(viewer);

      case "coach": {
        if (!this.owns(viewer, message.seat)) return;
        const seat = this.seats[message.seat];
        const text = sanitize(message.text, 200);
        if (!text) return;
        const live = this.phase === "running" && seat.brain === "agent" && seat.ready;
        // Something said earlier that the agent never got round to sorting is sorted now, before the new words.
        if (seat.asked) this.fileCoaching(message.seat, coachingByShape(seat.asked));
        if (message.now) {
          seat.call = text;
          seat.callLeft = CALL_REPORTS;
          seat.fresh = "call";
        } else if (live) {
          // The champion's own AI decides whether this is a way of playing or a call for the moment.
          seat.asked = text;
          seat.askedShown = 0;
        } else {
          // Nobody to ask between matches: what the coach says then is the plan for the next one.
          this.addToPlan(seat, text);
          seat.fresh = "plan";
        }
        seat.owesReply = live;
        // Answers already on their way were written before these words; they must not count as hearing them.
        seat.staleAnswers = seat.open;
        this.toOwners(message.seat, { type: "meta", seat: message.seat, coach: text });
        this.toOwners(message.seat, { type: "meta", seat: message.seat, plan: seat.plan });
        // The champion hears its coach at once and decides again, without waiting for the next tick.
        if (this.phase === "running" && seat.brain === "agent" && seat.ready && seat.urgent >= 1) {
          seat.urgent -= 1;
          this.report(message.seat, true);
        }
        return;
      }

      case "plan": {
        if (!this.owns(viewer, message.seat)) return;
        const seat = this.seats[message.seat];
        if (message.drop >= seat.plan.length) return;
        seat.plan = seat.plan.filter((_, index) => index !== message.drop);
        return this.toOwners(message.seat, { type: "meta", seat: message.seat, plan: seat.plan });
      }

      case "forge":
        return this.startJob(viewer, "spell", message.seat, message.slot, message.text);
      case "dream":
        return this.startJob(viewer, "champion", message.seat, 0, message.text, message.spells === true);
      case "review":
        return this.startJob(viewer, "review", message.seat, 0, message.notes);

      case "goto":
        // The player is moving to another room; their connected Claude follows them there.
        if (this.local) return;
        this.seats.forEach((seat, index) => {
          if (this.owns(viewer, index) && seat.peer && !this.busy()) this.sendTo(seat.peer, { type: "move", room: message.room });
        });
        return;
    }
  }

  /** Empties a seat: its owner and agent leave, and it becomes an open seat or the practice bot. */
  private vacate(index: number, brain: Brain): void {
    const seat = this.seats[index];
    if (this.job?.seat === index) this.finishJob(false, ["The seat was emptied."]);
    const peer = seat.peer;
    seat.peer = null;
    seat.key = "";
    seat.brain = brain;
    seat.ready = false;
    seat.plan = [];
    seat.call = "";
    seat.callLeft = 0;
    seat.asked = "";
    seat.model = "";
    if (peer) {
      this.agents.delete(peer);
      peer.close(1000, "seat emptied");
    }
  }

  // ---------- agents ----------

  addAgent(peer: Peer): void {
    this.agents.set(peer, -1);
  }

  removeAgent(peer: Peer): void {
    const index = this.agents.get(peer);
    this.agents.delete(peer);
    if (index === undefined || index < 0 || this.seats[index].peer !== peer) return;
    const seat = this.seats[index];
    seat.peer = null;
    seat.ready = false;
    this.say(`agent for seat ${index} disconnected`);
    if (this.job?.seat === index) this.finishJob(false, ["Claude disconnected."]);
    if (this.phase === "waking" || this.phase === "countdown") {
      if (this.wakeTimer) clearTimeout(this.wakeTimer);
      this.phase = "lobby";
    }
    this.pushLobby();
  }

  private meters = new WeakMap<Peer, { windowStart: number; count: number }>();

  onAgentMessage(peer: Peer, text: string): void {
    let index = this.agents.get(peer);
    if (index === undefined) return;
    let meter = this.meters.get(peer);
    if (!meter) this.meters.set(peer, (meter = { windowStart: Date.now(), count: 0 }));
    if (this.flooding(meter)) return peer.close(1008, "too many messages");
    this.lastActive = Date.now();
    const parsed = AgentMessage.safeParse(this.parse(text));
    if (!parsed.success) return;
    const message = parsed.data;

    if (message.type === "join") {
      // An agent proves which seat it drives with the owner's key. In a local room the seat number is enough.
      const wanted = this.local ? (message.seat ?? -1) : this.seats.findIndex((seat) => seat.key !== "" && seat.key === message.key);
      if (wanted < 0 || index >= 0) return peer.close(1008, "no seat for this key in this room");
      const seat = this.seats[wanted];
      const old = seat.peer;
      seat.peer = peer;
      seat.ready = false;
      this.agents.set(peer, wanted);
      if (old && old !== peer) {
        this.agents.delete(old);
        old.close(1000, "replaced by a newer connection");
      }
      this.say(`agent joined seat ${wanted}`);
      this.sendTo(peer, { type: "joined", seat: wanted, room: this.code });
      return this.pushLobby();
    }
    if (index < 0) return;
    const seat = this.seats[index];

    if (message.type === "ready") {
      seat.ready = true;
      seat.model = sanitize(message.model ?? "", 40);
      seat.auth = sanitize(message.auth ?? "", 30);
      this.pushLobby();
      return this.maybeBegin();
    }
    if (message.type === "design_result") return this.onJobResult(index, message.id, message.record);

    // One order per report. An answer that misses its moment is still used, the instant it arrives.
    if (this.phase !== "running" || seat.brain !== "agent" || seat.open < 1) return;
    if (message.tick !== this.currentTick && message.tick !== this.currentTick - 1) return;
    seat.open -= 1;
    const result = parseOrder(message.order, seat.spec, this.state.arena.size);
    const ms = Date.now() - seat.observedAt;
    this.stats.decisions[index] += 1;
    this.stats.totalMs[index] += ms;
    if (!result.ok) {
      seat.note = result.reason;
      this.stats.rejected[index] += 1;
      return this.broadcast({ type: "meta", seat: index, rejected: result.reason, ms });
    }
    if (this.applied || message.tick !== this.currentTick) {
      seat.last = result.order;
      applyOrder(this.state, index, result.order);
      this.log.push({ step: this.state.step, seat: index, order: result.order });
      this.broadcast({ type: "meta", seat: index, order: orderText(this.state, index, result.order), late: false, lateCount: this.stats.late[index] });
    } else {
      seat.pending = result.order;
    }
    // Champions speak rarely: a taunt is shown at most once every few ticks.
    let say = "";
    if (result.say && this.currentTick - seat.saidTick >= SAY_EVERY_TICKS) {
      say = result.say;
      seat.said = say;
      seat.saidTick = this.currentTick;
    }
    this.broadcast({ type: "meta", seat: index, say, ms });
    if (!seat.owesReply) return;
    // An answer that was already on its way when the coach spoke says nothing about the coaching.
    if (seat.staleAnswers > 0 && !result.reply && !result.coaching) {
      seat.staleAnswers -= 1;
      return;
    }
    this.heard(index, result.reply, result.coaching);
  }

  private addToPlan(seat: Seat, text: string): void {
    // Saying the same thing again moves it to the end instead of filling the plan with copies.
    seat.plan = [...seat.plan.filter((line) => line !== text), text].slice(-PLAN_MAX);
  }

  /** Puts typed coaching where it belongs: into the standing plan, or up as a call that passes. */
  private fileCoaching(index: number, kind: "plan" | "now"): void {
    const seat = this.seats[index];
    const text = seat.asked;
    seat.asked = "";
    seat.askedShown = 0;
    if (!text) return;
    if (kind === "plan") this.addToPlan(seat, text);
    else {
      seat.call = text;
      seat.callLeft = CALL_REPORTS - 1;
    }
    this.toOwners(index, { type: "meta", seat: index, plan: seat.plan });
  }

  /**
   * The champion has taken in what its coach said. The coach is always told so, with the champion's
   * own words when it gave any, and with where typed coaching ended up.
   */
  private heard(index: number, reply: string, coaching: "plan" | "now" | ""): void {
    const seat = this.seats[index];
    const kept = seat.asked ? coaching || coachingByShape(seat.asked) : "";
    if (kept) this.fileCoaching(index, kept);
    seat.owesReply = false;
    seat.staleAnswers = 0;
    this.toOwners(index, { type: "meta", seat: index, heard: true, reply, kept });
  }
}
