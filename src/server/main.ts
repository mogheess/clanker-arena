// The local match server. It carries WebSocket connections to rooms; the rooms do everything else.
// It listens on this machine only. The hosted version (worker/index.ts) wraps the same Room class.

import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { ROOM_CODE } from "./protocol";
import { Matchmaker } from "./queue";
import { Room, type Peer } from "./room";

const PORT = Number(process.env.ARENA_PORT ?? 8787);
const EMPTY_ROOM_MS = 5 * 60_000;
const MAX_ROOMS = 200;

const rooms = new Map<string, Room>();
const matchmaker = new Matchmaker();

function saveReplay(code: string, replay: unknown): void {
  try {
    mkdirSync("replays", { recursive: true });
    const file = join("replays", `match-${code}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(file, JSON.stringify(replay));
    console.log(`[server] replay saved to ${file}`);
  } catch (error) {
    console.error("[server] could not save replay", error);
  }
}

function makeRoom(code: string, local: boolean): Room {
  const brains = (process.env.ARENA_SEATS ?? "agent,agent").split(",").map((kind) => (kind.trim() === "bot" ? "bot" : "agent"));
  const room = new Room(code, {
    local,
    ...(local ? { brains: [brains[0] ?? "agent", brains[1] ?? "agent"] as ["agent" | "bot", "agent" | "bot"] } : {}),
    folder: process.cwd(),
    onReplay: (replay) => saveReplay(code, replay),
    log: (line) => console.log(line),
  });
  rooms.set(code, room);
  return room;
}

// The LOCAL room is the two-champions-on-one-machine duel: whoever opens the page controls both seats.
makeRoom("LOCAL", true);

function forget(code: string): void {
  if (code === "LOCAL") return;
  setTimeout(() => {
    if (rooms.get(code)?.empty) rooms.delete(code);
  }, EMPTY_ROOM_MS);
}

const isLocalOrigin = (origin: string | undefined) => {
  if (!origin) return false;
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
};

const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/plain" });
  response.end("Clanker Arena match server\n");
});
const sockets = new WebSocketServer({ server, maxPayload: 32 * 1024 });

sockets.on("connection", (socket, request) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const origin = request.headers.origin;

  // Random matches: wait here until a second player turns up, then both are sent to a fresh room.
  if (url.pathname === "/api/queue") {
    if (!isLocalOrigin(origin)) return socket.close(1008, "viewer must be local");
    const waiter: Peer = {
      send: (text) => socket.send(text),
      close: (closeCode, reason) => socket.close(closeCode, reason),
    };
    socket.on("close", () => matchmaker.leave(waiter));
    socket.on("error", () => socket.close());
    return matchmaker.join(waiter);
  }

  const match = /^\/api\/room\/([^/]+)\/(view|agent)$/.exec(url.pathname);
  if (!match || !ROOM_CODE.test(match[1])) return socket.close(1008, "unknown path");
  const [, code, role] = match;

  // Only pages served from this machine may watch and coach. Agents are local programs, never web pages.
  if (role === "view" && !isLocalOrigin(origin)) return socket.close(1008, "viewer must be local");
  if (role === "agent" && origin) return socket.close(1008, "agents do not connect from browsers");

  let room = rooms.get(code);
  if (!room) {
    if (rooms.size >= MAX_ROOMS) return socket.close(1013, "too many rooms");
    room = makeRoom(code, false);
  }
  const peer: Peer = {
    send: (text) => socket.send(text),
    close: (closeCode, reason) => socket.close(closeCode, reason),
  };
  if (role === "view") {
    room.addViewer(peer);
    socket.on("message", (data) => room.onViewerMessage(peer, String(data)));
    socket.on("close", () => {
      room.removeViewer(peer);
      forget(code);
    });
  } else {
    room.addAgent(peer);
    socket.on("message", (data) => room.onAgentMessage(peer, String(data)));
    socket.on("close", () => {
      room.removeAgent(peer);
      forget(code);
    });
  }
  socket.on("error", () => socket.close());
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[server] match server on ws://127.0.0.1:${PORT} (local duel seats: ${process.env.ARENA_SEATS ?? "agent,agent"})`);
});
