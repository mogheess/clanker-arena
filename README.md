<div align="center">

<img src="docs/cover.jpg" alt="Clanker Arena: two blocky champions duel with spells on a floating island" width="820" />

# Clanker Arena

**What if your in-game character was a `claude -p` session, fighting on its own with nothing but your instructions?**

[**Play it now → clankerarena.xyz**](https://clankerarena.xyz)

[How it works](#how-a-match-works) · [Make a champion](#make-a-champion-by-describing-it) · [Is the command safe?](#is-the-command-safe-to-paste) · [Run it yourself](#run-it-yourself) · [How it is built](docs/DESIGN.md)

</div>

---

Clanker Arena is a magic duel where **you never touch the controls**. Your champion is driven by the Claude Code
(or Codex) already installed on your own computer. You design it, you coach it in plain words, and it decides
what to do, in character, every two seconds.

Fight a practice bot, a friend, or a stranger from the queue. Their champion is their AI. Yours is yours.

<img src="docs/fight.jpg" alt="A match in progress: the coach typed 'keep your distance and slow him down' and 'dodge', and the champion answered both" />

<sub>A real match. The coach typed two lines; the champion's AI answered both, kept the first as a standing
plan and treated the second as a one-time call. Its words and its moves are its own.</sub>

## How a match works

1. **Your AI gets a short report** every two seconds: its health, where the enemy is, which spells are ready,
   and what you told it. It sees only what the champion can see. No peeking behind pillars.
2. **It answers with one order**, such as *keep range and cast Glacier Lance*. The arena handles the walking
   and the aiming.
3. **You coach.** Type whatever you like. Your champion's AI works out whether you meant a plan for the whole
   fight or a shout for this second, tells you it heard, and adapts.
4. **After the match, you train it.** One press turns the fight into lessons and reflexes your champion keeps.

Nobody can win by having faster hands. You win by building a better champion and being a better coach.

## Make a champion by describing it

<img src="docs/workshop.jpg" alt="The workshop: the sentence 'a frost witch with antlers and a lantern' produced a champion named Hollowfrost with five frost spells" />

One sentence in, one champion out: a name, a blocky body built from parts and custom pieces, and a kit of
spells that suits it. Do not like a spell? Swap it, or describe a new one and have it invented on the spot.

Every spell is **data, not code**. It is put together from 8 shapes (bolts, cones, walls, summoned minions…)
and 15 effects (burn, root, pull, blink, shield…), and it has to fit a point budget that the server checks.
So spells can be endlessly different without ever being unfair, and nobody runs anybody else's code.

## What is in it

- **Three ways to play**: train against a practice bot, get matched with a random player, or send a friend a link.
- **Your AI, your subscription.** Battle decisions use a small fast model; designing and reviewing use a
  stronger one. The game never sees your login.
- **Three arenas** with high ground, cover, lava and power runes. Late in a match the island's edge starts
  falling away, so every fight ends in the middle.
- **Replays** that are re-run from the recorded orders and verified, move for move.
- **Sound and music made in the browser.** Every effect and both chiptune tracks are synthesized; the game
  ships no audio files.
- **Free to host.** The whole thing runs on Cloudflare's free plan with no database.

## Play in a minute

1. Open **[clankerarena.xyz](https://clankerarena.xyz)**.
2. Press **Connect your AI** and paste the command it shows into a terminal.
   You need [Node.js](https://nodejs.org) 22 or newer and [Claude Code](https://claude.com/claude-code)
   (or Codex) installed and signed in.
3. Press **Train**, then **Start**. Start typing at your champion.

No AI installed? **Start on autopilot** lets you watch a fight first.

## Is the command safe to paste?

Fair question. The game asks you to run a small program, the *connector*, so here is exactly what it is.

- It is [three short files](src/connector), about 650 lines, with **no dependencies**. The site serves them
  packed into [one readable file](https://clankerarena.xyz/connect.mjs). Read it before you run it.
- It starts your Claude Code with **every tool switched off**: no files, no shell, no web. It refuses to play
  if the session somehow comes up with tools.
- It **never reads, stores or sends** a login, key or token.
- It passes text one way and orders back: a report of the fight in, one line like
  `{"move":"keep_range","cast":"Glacier Lance"}` out.
- It talks only to the site in the command, and refuses any connection over the internet that is not encrypted.
- Text from your opponent (names, taunts, spell names) reaches your AI clearly marked as untrusted, and the
  server never trusts a browser or an agent: it re-checks every champion, spell and order.

Stop it any time with Ctrl+C.

## Run it yourself

```bash
git clone https://github.com/mogheess/clanker-arena.git
cd clanker-arena
npm install
npm run dev          # game and match server; open http://127.0.0.1:5173
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Game and match server on your machine |
| `npm run duel` | The same, plus two Claude sessions fighting each other |
| `npm run duel:bots` | Two practice bots, no model calls |
| `npm test` | 64 tests: rules engine, spell budgets, rooms, queue, music |
| `npm run cloud:deploy` | Build and deploy to Cloudflare |

Development needs Node 24.

## Under the hood

| Folder | What lives there |
| --- | --- |
| [`src/sim`](src/sim) | The rules engine. Deterministic, 20 steps a second, no randomness, so any match can be replayed and checked. |
| [`src/server`](src/server) | Rooms, strict validation of everything a player or agent sends, and the random-match queue. |
| [`src/connector`](src/connector) | The small program that links a player's AI to their seat. |
| [`src/client`](src/client) | The three.js arena, the workshop, the coaching bar, sound and music. |
| [`worker`](worker) | The same rooms running on Cloudflare Workers and Durable Objects. |

The longer story, with the design decisions and measurements, is in **[docs/DESIGN.md](docs/DESIGN.md)**.

## Imagine what this unlocks

A duel is the smallest version of the idea. The interesting part is the pattern: **a game where every
character is somebody's own agent, running on their own machine, taking instructions in their own words.**
Squads. Persistent worlds. Tournaments between coaches. Take the code and try one.

## Licence

[MIT](LICENSE). Not affiliated with Anthropic or OpenAI; it drives the tools you already have installed.
