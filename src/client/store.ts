// Everything the game remembers lives in this browser: champions, replays, statistics
// and the random key that proves which seat is yours. Nothing personal is stored on a server.

import type { Replay } from "../server/room";
import { STARTERS } from "../sim/content";
import type { ChampionRecord } from "../sim/types";

const STORAGE_KEY = "champion-arena-v2";
const REPLAYS_KEPT = 12;

export interface SavedChampion {
  id: string;
  record: ChampionRecord;
}

export interface SavedReplay {
  at: number;
  replay: Replay;
}

export interface Stats {
  matches: number;
  wins: number;
  losses: number;
  draws: number;
  decisions: number;
  totalMs: number;
  late: number;
  rejected: number;
  model: string;
  spellsForged: number;
  lessonsLearned: number;
}

interface Saved {
  playerKey: string;
  homeRoom: string;
  champions: SavedChampion[];
  activeId: string;
  /** Champions used for the two seats of the local duel. */
  localSeats: [string, string];
  replays: SavedReplay[];
  stats: Stats;
}

function random(length: number, alphabet: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let text = "";
  for (const byte of bytes) text += alphabet[byte % alphabet.length];
  return text;
}

export const newRoomCode = () => random(6, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789");
const newId = () => random(10, "abcdefghijklmnopqrstuvwxyz0123456789");
const cloneStarter = (name: string): ChampionRecord => structuredClone(STARTERS.find((entry) => entry.name === name) ?? STARTERS[0]);

function fresh(): Saved {
  const mine = { id: newId(), record: cloneStarter("Ember") };
  const rival = { id: newId(), record: cloneStarter("Grimjaw") };
  return {
    playerKey: random(32, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"),
    homeRoom: `H${random(7, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789")}`,
    champions: [mine, rival],
    activeId: mine.id,
    localSeats: [mine.id, rival.id],
    replays: [],
    stats: { matches: 0, wins: 0, losses: 0, draws: 0, decisions: 0, totalMs: 0, late: 0, rejected: 0, model: "", spellsForged: 0, lessonsLearned: 0 },
  };
}

function load(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Saved | null;
    if (saved && saved.playerKey && Array.isArray(saved.champions) && saved.champions.length > 0) {
      const blank = fresh();
      return { ...blank, ...saved, stats: { ...blank.stats, ...saved.stats } };
    }
  } catch {
    // Unreadable storage: start over.
  }
  return fresh();
}

const data = load();

export const store = {
  data,
  save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Storage full or blocked: the game still works for this visit.
    }
  },
  champion(id: string): SavedChampion {
    return data.champions.find((entry) => entry.id === id) ?? data.champions[0];
  },
  get active(): SavedChampion {
    return this.champion(data.activeId);
  },
  /** Adds a new champion copied from a starter and makes it the active one. */
  add(starterName: string): SavedChampion {
    const entry = { id: newId(), record: cloneStarter(starterName) };
    data.champions.push(entry);
    data.activeId = entry.id;
    this.save();
    return entry;
  },
  remove(id: string): void {
    if (data.champions.length <= 1) return;
    data.champions = data.champions.filter((entry) => entry.id !== id);
    if (data.activeId === id) data.activeId = data.champions[0].id;
    data.localSeats = data.localSeats.map((seat) => (seat === id ? data.champions[0].id : seat)) as [string, string];
    this.save();
  },
  addReplay(replay: Replay): void {
    data.replays.unshift({ at: Date.now(), replay });
    data.replays.length = Math.min(data.replays.length, REPLAYS_KEPT);
    this.save();
  },
};
