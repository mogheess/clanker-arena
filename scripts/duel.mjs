#!/usr/bin/env node
// Starts a local duel: match server, one connector per agent seat, and the viewer.
//
//   node scripts/duel.mjs agent,agent   two Claude Code sessions fight
//   node scripts/duel.mjs bot,bot       two practice bots fight (no model calls)
//   node scripts/duel.mjs agent,bot     one Claude Code session against a practice bot
//   node scripts/duel.mjs none          server and viewer only; connect your Claude from the lobby

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bin = (name) => join(root, "node_modules", ".bin", name);
const seats = (process.argv[2] ?? "agent,agent").split(",");
const children = [];
let stopping = false;

function start(label, command, args, env = {}) {
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: "inherit" });
  children.push(child);
  child.on("exit", (code) => {
    if (stopping) return;
    console.error(`[duel] ${label} stopped (code ${code}); shutting down`);
    shutdown(code ?? 1);
  });
  return child;
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

start("server", bin("tsx"), ["src/server/main.ts"], { ARENA_SEATS: seats.join(",") });
// Give the server a moment to listen before the connectors dial in.
setTimeout(() => {
  seats.forEach((kind, seat) => {
    if (kind === "agent") start(`connector ${seat}`, bin("tsx"), ["src/connector/main.ts", "--local", String(seat)]);
  });
}, 700);
start("viewer", bin("vite"), []);
console.log("[duel] open http://127.0.0.1:5173/#LOCAL and press Start");
