// Random matches. Players who ask for one wait here; as soon as two are waiting, both are told
// the code of a fresh room and which seat to take. The queue never sees a champion, a key or a name:
// it only hands out a room, and the room checks everything as it does for any other match.

import type { Peer } from "./room";

/** The same letters room codes use everywhere: no 0/O or 1/I to mix up. */
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** A room code picked by the server, longer than the ones players make for friends. */
export function matchRoomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => LETTERS[byte % LETTERS.length]).join("");
}

export const waitingMessage = () => JSON.stringify({ type: "waiting" });
export const matchedMessage = (room: string, seat: 0 | 1) => JSON.stringify({ type: "matched", room, seat });

/** The queue for the local server, which keeps its connections in memory. The hosted one is in worker/index.ts. */
export class Matchmaker {
  private waiting: Peer | null = null;

  join(peer: Peer): void {
    const first = this.waiting;
    if (!first || first === peer) {
      this.waiting = peer;
      peer.send(waitingMessage());
      return;
    }
    this.waiting = null;
    const room = matchRoomCode();
    first.send(matchedMessage(room, 0));
    peer.send(matchedMessage(room, 1));
    first.close(1000, "matched");
    peer.close(1000, "matched");
  }

  leave(peer: Peer): void {
    if (this.waiting === peer) this.waiting = null;
  }
}
