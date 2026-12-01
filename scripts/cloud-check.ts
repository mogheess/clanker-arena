// Drives the locally running Cloudflare build: static page, origin rules, one full bot match, replay check.
import { WebSocket } from "ws";
import { buildArena, STARTERS } from "../src/sim/content";
import { replay } from "../src/sim/runner";
import { hashState } from "../src/sim/sim";

// Usage: start `npm run cloud:dev`, then `npm run cloud:check` (or pass the deployed site address as an argument).
const SITE = process.argv[2] ?? "http://127.0.0.1:8787";
const SECURE = SITE.startsWith("https://");
const HOST = SITE.replace(/^https?:\/\//, "").replace(/\/$/, "");
const HTTP = `${SECURE ? "https" : "http"}://${HOST}`;
const WS = `${SECURE ? "wss" : "ws"}://${HOST}`;
const page = await fetch(`${HTTP}/`).then((r) => r.text());
console.log("static page served:", page.includes("Clanker Arena"));
const status = (path: string, origin?: string) =>
  new Promise<string>((done) => {
    const ws = new WebSocket(`${WS}${path}`, origin ? { origin } : {});
    ws.on("open", () => (done("open"), ws.close()));
    ws.on("unexpected-response", (_req, res) => done(String(res.statusCode)));
    ws.on("error", (e) => done("error " + e.message));
  });
console.log("viewer from another site:", await status("/api/room/TEST/view", "https://evil.example"));
console.log("viewer with no origin:", await status("/api/room/TEST/view"));
console.log("agent from a browser:", await status("/api/room/TEST/agent", HTTP));
console.log("agent, no origin:", await status("/api/room/TEST/agent"));
console.log("bad room code:", await status("/api/room/a/view", HTTP));
console.log("queue from another site:", await status("/api/queue", "https://evil.example"));

// Two players asking for a random match must be sent to the same fresh room, on opposite seats.
const queued = () =>
  new Promise<{ room: string; seat: number } | null>((done) => {
    const waiting = new WebSocket(`${WS}/api/queue`, { origin: HTTP });
    waiting.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (message.type === "matched") done(message);
    });
    waiting.on("error", () => done(null));
    setTimeout(() => done(null), 10_000);
  });
const [one, two] = await Promise.all([queued(), queued()]);
console.log("queue pairs two players into one room:", Boolean(one && two && one.room === two.room && one.seat !== two.seat));

const ws = new WebSocket(`${WS}/api/room/CLOUD1/view`, { origin: HTTP });
const send = (m: unknown) => ws.send(JSON.stringify(m));
let snaps = 0;
let first = 0;
ws.on("open", () => {
  send({ type: "hello", key: "k".repeat(24) });
  send({ type: "claim", seat: 0, champion: STARTERS[5] });
  send({ type: "brain", seat: 0, brain: "bot" });
  send({ type: "start" });
});
ws.on("message", (data) => {
  const m = JSON.parse(String(data));
  if (m.type === "snap" && m.s > 0) {
    if (!first) first = Date.now();
    snaps += 1;
  } else if (m.type === "error") console.log("error:", m.text, m.reasons);
  else if (m.type === "end") console.log("match ended: winner", m.winner, "after", m.seconds, "s; snapshots per second:", (snaps / ((Date.now() - first) / 1000)).toFixed(1));
  else if (m.type === "replay") {
    const r = m.replay;
    const again = replay(buildArena(r.arena), r.specs, r.log, r.steps);
    console.log("replay from the cloud build verifies here:", hashState(again) === r.finalHash, r.specs.map((s: any) => s.name).join(" vs "));
    ws.close();
    process.exit(0);
  }
});
setTimeout(() => (console.log("timed out; snaps so far", snaps), process.exit(1)), 150_000);
