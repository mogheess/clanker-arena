// Packs the connector (src/connector) into one readable file that the site serves at /connect.mjs.
// A player downloads that file and runs it with Node; nobody needs a copy of this repository.
// It is not minified on purpose: the command a player pastes runs it, so they must be able to read it.
// The connector uses only what is built into Node, so the packed file is the three source files and nothing else.

import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "public"), { recursive: true });

await build({
  entryPoints: [join(root, "src/connector/main.ts")],
  outfile: join(root, "public/connect.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  minify: false,
  legalComments: "inline",
  banner: {
    js: [
      "// Clanker Arena connector. Run with: node clanker-connect.mjs <site address> <room code> <seat key>",
      "//",
      "// What it does: connects to the game, and for each report of the fight asks the Claude Code (or Codex)",
      "// already installed and signed in on this computer for one order. It starts that program with its tools",
      "// switched off, so it cannot read files, run commands or browse. This file never reads, stores or sends",
      "// any login, key or token. It has no dependencies: every line it runs is in this file.",
      "// Source, with history: https://github.com/mogheess/clanker-arena/tree/main/src/connector",
    ].join("\n"),
  },
  logLevel: "warning",
});
console.log("connector packed into public/connect.mjs");
