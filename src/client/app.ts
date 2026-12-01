// The shape of the client's shared state, used by the fight view (main.ts) and the screens (ui.ts).

import type { Replay } from "../server/room";
import type { Ability, ChampionRecord, ChampionSpec, Reflex } from "../sim/types";

export type Route = "menu" | "lobby" | "editor" | "online" | "queue" | "ai" | "replays" | "help" | "fight";
export type Mode = "training" | "online" | "local";

export interface InitInfo {
  arenaId: string;
  specs: [ChampionSpec, ChampionSpec];
  budget: number;
  costs: number[][];
  stepsPerSecond: number;
  matchSteps: number;
}

export interface SeatInfo {
  brain: "agent" | "bot";
  owned: boolean;
  connected: boolean;
  ready: boolean;
  model: string;
  auth: string;
}

export interface LobbyInfo {
  room: string;
  local: boolean;
  /** Where the game's code lives on this computer, when the server knows. */
  folder: string;
  phase: "lobby" | "waking" | "countdown" | "running" | "ended";
  arena: string;
  you: [boolean, boolean];
  host: boolean;
  job: { kind: string; seat: number } | null;
  reviewable: [boolean, boolean];
  startsInMs?: number;
  seats: [SeatInfo, SeatInfo];
}

export interface JobInfo {
  kind: "spell" | "champion" | "review";
  status: "working" | "done" | "failed";
  seat: number;
  slot: number;
  attempt?: number;
  reasons: string[];
  ability?: Ability;
  cost?: number;
}

export interface ReviewInfo {
  seat: number;
  summary: string;
  lessons: string[];
  reflexes: Reflex[];
  dropped: string[];
}

export interface EndInfo {
  winner: number;
  hp: number[];
  seconds: number;
  brains: { brain: string; model: string; decisions: number; averageMs: number; late: number; rejected: number }[];
}

export interface App {
  route: Route;
  mode: Mode;
  room: string;
  /** True while the connection to the room is open. */
  online: boolean;
  init: InitInfo | null;
  lobby: LobbyInfo | null;
  job: JobInfo | null;
  review: ReviewInfo | null;
  result: EndInfo | null;
  lastReplay: Replay | null;
  /** A message for the player. `info` marks one that reports something expected rather than a problem. */
  notice: { text: string; reasons: string[]; info?: boolean } | null;
  /** The saved champion open in the editor. */
  editingId: string;
  replaying: boolean;
  /** Which saved champion sits on each seat this player controls. */
  seated: [string | null, string | null];
  /** Random match: "connect" while this player's AI is not connected yet, "waiting" while in the queue. */
  queue: "off" | "connect" | "waiting";
  /** The room a random match sent this player to, or "". */
  matchRoom: string;

  go(route: Route): void;
  send(message: object): void;
  /** Leaves the current room for another one. A connected Claude follows. */
  enterRoom(code: string, intent: "host" | "join" | "guest"): void;
  startMode(mode: Mode): void;
  /** Asks for a random opponent. The search starts once this player's AI is connected. */
  findMatch(): void;
  /** Stops waiting for a random opponent and starts a match against a practice bot instead. */
  fightBot(): void;
  /** Saves a champion in this browser and, if it is seated, sends it to the room to be checked. */
  saveChampion(id: string, record: ChampionRecord): void;
  /** Puts one of the saved champions on a seat this player controls. */
  seat(seat: number, id: string): void;
  /** The seat a saved champion is on, or -1. */
  seatOf(id: string): number;
  /** The terminal command that connects this player's Claude to the current room. */
  connectCommand(codex?: boolean): string;
  playReplay(replay: Replay): void;
  stopReplay(): void;
}
