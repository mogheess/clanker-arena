// The hosted match server, for Cloudflare Workers.
// The Worker serves the built site and passes WebSocket connections to one Durable Object per room.
// Each Durable Object wraps the same Room class the local server uses.

import { DurableObject } from "cloudflare:workers";
import { matchedMessage, matchRoomCode, waitingMessage } from "../src/server/queue";
import { Room, type Peer } from "../src/server/room";

interface Env {
  ROOMS: DurableObjectNamespace<RoomDO>;
  QUEUE: DurableObjectNamespace<QueueDO>;
  ASSETS: Fetcher;
}

const ROOM_PATH = /^\/api\/room\/([A-Z0-9]{4,10})\/(view|agent)$/;
/** A room with nobody doing anything is put to sleep, so an abandoned browser tab does not hold it open all day. */
const IDLE_MS = 15 * 60_000;
const MAX_MESSAGE = 32 * 1024;

export class RoomDO extends DurableObject<Env> {
  private room: Room | null = null;
  private watch: ReturnType<typeof setInterval> | null = null;

  async fetch(request: Request): Promise<Response> {
    const match = ROOM_PATH.exec(new URL(request.url).pathname);
    if (!match) return new Response("not found", { status: 404 });
    const room = (this.room ??= new Room(match[1]));
    this.watch ??= setInterval(() => {
      if (Date.now() - room.lastActive > IDLE_MS) room.closeAll(4000, "room went to sleep");
      if (room.empty && this.watch) {
        clearInterval(this.watch);
        this.watch = null;
      }
    }, 60_000);

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    const peer: Peer = {
      send: (text) => server.send(text),
      close: (code, reason) => {
        try {
          server.close(code, reason);
        } catch {
          // Already closed.
        }
      },
    };
    const viewer = match[2] === "view";
    if (viewer) room.addViewer(peer);
    else room.addAgent(peer);
    server.addEventListener("message", (event) => {
      if (typeof event.data !== "string" || event.data.length > MAX_MESSAGE) return;
      if (viewer) room.onViewerMessage(peer, event.data);
      else room.onAgentMessage(peer, event.data);
    });
    const gone = () => (viewer ? room.removeViewer(peer) : room.removeAgent(peer));
    server.addEventListener("close", gone);
    server.addEventListener("error", gone);
    return new Response(null, { status: 101, webSocket: client });
  }
}

/**
 * The queue for random matches. There is one of it. It keeps nothing in memory: the players who are
 * waiting are simply the connections it holds, so Cloudflare can put it to sleep between arrivals
 * and a player who waits a long time costs nothing.
 */
export class QueueDO extends DurableObject<Env> {
  async fetch(_request: Request): Promise<Response> {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const first = this.ctx.getWebSockets().find((socket) => socket.readyState === 1);
    this.ctx.acceptWebSocket(server);
    if (first) {
      const room = matchRoomCode();
      first.send(matchedMessage(room, 0));
      server.send(matchedMessage(room, 1));
      first.close(1000, "matched");
      server.close(1000, "matched");
    } else {
      server.send(waitingMessage());
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(): void {
    // Waiting players have nothing to say.
  }

  webSocketClose(socket: WebSocket): void {
    try {
      socket.close(1000, "left the queue");
    } catch {
      // Already closed.
    }
  }

  webSocketError(socket: WebSocket): void {
    this.webSocketClose(socket);
  }
}

/** True when a request comes from one of this site's own pages. */
function fromThisSite(request: Request, url: URL): boolean {
  try {
    return new URL(request.headers.get("Origin") ?? "").host === url.host;
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = ROOM_PATH.exec(url.pathname);
    const queue = url.pathname === "/api/queue";
    if (!match && !queue) return url.pathname.startsWith("/api/") ? new Response("not found", { status: 404 }) : env.ASSETS.fetch(request);
    if (request.headers.get("Upgrade") !== "websocket") return new Response("expected a WebSocket", { status: 426 });

    if (!match) {
      if (!fromThisSite(request, url)) return new Response("players must come from this site", { status: 403 });
      return env.QUEUE.get(env.QUEUE.idFromName("queue")).fetch(request);
    }

    // Viewers must come from this site's own pages. Agents are programs, never web pages.
    if (match[2] === "view") {
      if (!fromThisSite(request, url)) return new Response("viewers must come from this site", { status: 403 });
    } else if (request.headers.get("Origin")) {
      return new Response("agents do not connect from browsers", { status: 403 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(request);
  },
} satisfies ExportedHandler<Env>;
