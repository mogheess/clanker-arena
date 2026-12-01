// The queue for random matches, tested with stand-in connections.

import { expect, it } from "vitest";
import { ROOM_CODE } from "../src/server/protocol";
import { Matchmaker, matchRoomCode } from "../src/server/queue";
import type { Peer } from "../src/server/room";

interface Fake extends Peer {
  inbox: Record<string, any>[];
  closed: string | null;
}

function fake(): Fake {
  const self: Fake = {
    inbox: [],
    closed: null,
    send: (text) => void self.inbox.push(JSON.parse(text)),
    close: (_code, reason) => void (self.closed = reason),
  };
  return self;
}

it("makes room codes the rooms accept, and does not repeat them", () => {
  const codes = new Set(Array.from({ length: 500 }, matchRoomCode));
  expect(codes.size).toBe(500);
  for (const code of codes) expect(code).toMatch(ROOM_CODE);
});

it("holds the first player and pairs them with the second, on opposite seats of one room", () => {
  const queue = new Matchmaker();
  const [first, second] = [fake(), fake()];
  queue.join(first);
  expect(first.inbox).toEqual([{ type: "waiting" }]);
  expect(first.closed).toBeNull();

  queue.join(second);
  const told = [first.inbox.at(-1)!, second.inbox.at(-1)!];
  expect(told.map((message) => message.type)).toEqual(["matched", "matched"]);
  expect(told[0].room).toBe(told[1].room);
  expect(told.map((message) => message.seat)).toEqual([0, 1]);
  expect([first.closed, second.closed]).toEqual(["matched", "matched"]);
});

it("never pairs a player with someone who left, or with themselves", () => {
  const queue = new Matchmaker();
  const [gone, alone, third] = [fake(), fake(), fake()];
  queue.join(gone);
  queue.leave(gone);
  queue.join(alone);
  queue.join(alone);
  expect(alone.inbox.every((message) => message.type === "waiting")).toBe(true);
  expect(gone.inbox).toEqual([{ type: "waiting" }]);

  queue.join(third);
  expect(third.inbox.at(-1)!.room).toBe(alone.inbox.at(-1)!.room);
});

it("gives every pair its own room", () => {
  const queue = new Matchmaker();
  const players = Array.from({ length: 6 }, fake);
  players.forEach((player) => queue.join(player));
  const rooms = players.map((player) => player.inbox.at(-1)!.room);
  expect(rooms[0]).toBe(rooms[1]);
  expect(rooms[2]).toBe(rooms[3]);
  expect(rooms[4]).toBe(rooms[5]);
  expect(new Set(rooms).size).toBe(3);
});
