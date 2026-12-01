# Clanker Arena: how it is built

An arena duel where each champion's mind is a Claude Code session running on its owner's computer.
Players do not steer. They design a champion, coach it in plain words, and train it between matches.
The agent chooses one order every two seconds.

## Run it

Requires Node 24 and Claude Code installed and signed in (`claude auth login`).

```bash
npm install
npm run dev         # match server and the game; open http://127.0.0.1:5173
npm run duel        # same, plus two Claude sessions for the local duel; open http://127.0.0.1:5173/#LOCAL
npm run duel:bots   # local duel between two practice bots, no model calls
```

From the menu:

- **Your AI** (top of the menu): the one command that connects your Claude or Codex, and whether it is connected.
- **Training**: your champion against a practice bot, driven by your AI. With no AI connected, "Start on autopilot" lets it fight by itself.
- **Random match**: a queue for another player; a practice bot steps in after 20 seconds.
- **Play a friend**: opens a room and gives you a link. Each player runs their own Claude.
- **Champions**: look, spells, personality, lessons and reflexes.

```bash
npm test                                   # rules engine, validators and rooms
npm run typecheck
npm run replay:verify -- replays/<file>    # check a saved match replays identically
```

## How it fits together

- `src/sim` is the rules engine. Pure and deterministic: fixed 20 steps per second, no clock, no randomness.
  The same arena, champions and order log always produce the same fight, so any match can be replayed and checked.
- `src/server/room.ts` is one game room and the only authority. It runs the engine, writes each champion's report,
  checks everything that comes in against a schema, and streams the fight to viewers. It knows nothing about sockets.
  - `src/server/main.ts` carries rooms over WebSockets on this machine.
  - `worker/index.ts` carries the same rooms on Cloudflare: one Durable Object per room.
- `src/connector` starts the installed `claude` program as a long-running session with every tool removed, and
  passes reports in and orders out. It never reads or handles credentials. Set `ANTHROPIC_API_KEY` to pay by API key
  instead of the Claude Code login.
- `src/client` is the three.js game: menu, champion editor, lobby, fight view, replays.

Champions, replays and statistics are kept in the player's browser. The server stores nothing and has no accounts.
A random key made by the browser proves which seat is yours; the connector presents the same key.

## Orders

Every 2 seconds an agent gets a short report and answers with one line of JSON:

```json
{"move":"keep_range","cast":"Fire Bolt","at":"enemy"}
```

`move` is an intent (`approach`, `keep_range`, `retreat`, `cover`, `high_ground`, `strafe`, `rune`, `hold`, or a point).
The server handles pathfinding and aiming. Orders take effect for both champions at the same step: as soon as both
have answered, and no later than 1.8 seconds into the tick. A late answer means the champion repeats its last order. A champion may add `say` (a taunt, shown rarely) and,
right after new coaching, `reply` (its spoken answer to its coach, shown only to that coach).

## Coaching: a plan and calls

Coaching comes in two kinds.

- **The plan.** Standing orders. The champion is shown every line of the plan on every turn until the coach
  takes a line back, so "stay at the back" and "keep dodging but keep attacking" are both in force for the
  rest of the fight. The plan holds three lines; a fourth pushes the oldest out. The coaching bar shows the
  plan, with a button on each line to remove it.
- **Calls.** For the moment only. A call reaches the champion at once, is shown for three reports, and leaves
  the plan as it was. The four one-tap phrases (keys 1 to 4: Dodge, Back off, All in, Get the rune) are always calls.

The coach does not choose which is which when typing. The champion's own agent reads the words and says how it
took them (`"coaching": "plan"` or `"now"` in its answer): "use all your spells" is kept as plan, "dodge" is done
once. If the agent does not say, the server decides by shape: a shout or one or two words is a call, a longer
sentence is plan. Either way the coach always gets an answer in the chat, with the champion's reply when it gave
one and "Heard you." when it did not, tagged with where the words went.

Either kind gives the champion's agent a fresh report at once, so it decides again without waiting for the next
tick. The agent still chooses what to do with the words. A coach can interrupt three times in a row; one
interruption comes back every eight seconds, and further messages wait for the next routine report.

## Random match

"Random match" puts a player in a queue once their AI is connected. When two players are waiting, the server
gives both the code of a fresh room and a seat each; their connectors follow them there and the match starts
by itself. The queue holds no champions, keys or names. If the other player never arrives, the search starts again.
If nobody else is waiting after 20 seconds, the player fights a practice bot in their own room instead, and is told so.

## Sound and music

Every sound is made in the browser with the Web Audio API: there are no audio files. Spells are voiced by their
look, and two original chiptune loops (`src/client/tracks.ts`) play in the menu and in the fight. The fight loop
speeds up when the island starts to fall. Sound and music have separate switches.

## What a champion knows

A champion's agent is told only what the champion can sense: nothing behind pillars or walls, never when the
enemy's spells are ready, and a rune only when it is in view. The coach sees the whole arena, so calling out
what the champion cannot see is the coach's job. The practice bot plays by the same rule and thinks every other tick.

## Codex instead of Claude

`npm run connect:codex -- <site> <room> <key>` drives the champion with the player's own signed-in Codex
(`src/connector/codex.ts`). Its tool features are switched off, the sandbox is read-only, and the session is killed
the moment it starts anything but a plain reply. It answers in about 1.3 to 1.5 seconds even on the small Luna model with reasoning off (Claude Haiku: 0.65),
so a Codex champion reacts later than a Claude one. A late answer is still used the moment it arrives.

## Champions are data

A champion is one record: name, personality, build (light, medium, heavy), look, five spells, lessons and reflexes.
The room checks every part of it every time it enters a room (`src/server/champion.ts`, `src/server/ability.ts`).

- **Look**: colours, ready-made head, weapon, back and aura, plus up to 40 hand-placed voxel boxes.
- **Spells**: five to ten per champion under a shared 300 point kit budget. Eight shapes (projectiles with volleys
  and homing, instant hit, cone, delayed blast, lingering field, wall, summoned minions, self), fifteen effects, and an optional follow-up burst or field. Each spell also carries its own look:
  form, trail, impact, arrival style and optional custom voxels. Every spell must fit a 60 point budget
  (`src/sim/budget.ts`): stronger effects cost range, speed or cooldown.
- **Lessons**: short rules the agent reads before each match.
- **Reflexes**: trained reactions the engine fires instantly, such as "when a shot is about to hit, cast Bone Ward".
  At most five are taken into a match. They are data, never code.

With a Claude connected, a player can describe a whole champion or a single spell in words. A stronger model
(Sonnet, there is no time pressure) writes the record; the room rejects anything that breaks the schema or the budget
and sends the reasons back, up to three attempts. After a match the same model reviews what happened and suggests
lessons and reflexes; the player chooses what to keep.

No game code changes when something is invented: the engine and the viewer only know the building blocks.

## The arena

Three islands, 32 by 32 cells. Power runes appear during the match (a heal, then a surge that resets cooldowns).
After 70 seconds the island's edge falls into lava ring by ring, so every match ends near the centre.

## Hosting

Live at https://clankerarena.xyz (www.clankerarena.xyz sends the browser there)

The hosted build runs on Cloudflare's free plan: static files, one Durable Object per room, and one more for the
random-match queue, which sleeps while players wait. There is no database: rooms live in memory for as long as
someone is in them, and champions, replays and settings are saved in each player's own browser.

```bash
npm run cloud:dev      # build, then run the hosted version locally in Cloudflare's runtime (port 8787)
npm run cloud:check    # drive it: origin rules, one full bot match, replay check
npm run cloud:check -- https://clankerarena.xyz   # the same against the live site
npm run cloud:deploy   # build and deploy (needs `npx wrangler login` first)
```

Players need no copy of this repository. The "Your AI" screen on the hosted site shows one command that downloads
`/connect.mjs` and runs it with Node (22 or newer). That file is the connector packed into a single readable file by
`scripts/build-connector.mjs`, which every build runs first. The connector has no dependencies, so the file is
its three source files and nothing else: about 570 lines.

### What protects players

- The connector starts Claude Code or Codex directly, never through a shell, with every tool switched off, and
  refuses to play if the session comes up with tools. Text from the server only ever becomes a prompt.
- It talks only to the site named in the command, follows a player only to another room on that same site, and
  refuses any address over the internet that is not encrypted.
- The page builds everything another player can influence (names, speech, spell names) as text, never as markup.
- `public/_headers` sends a content security policy with every page: only the site's own script files run, no
  script written into the page and none from elsewhere, and the page talks only to this site.
- What none of this covers: whoever controls the Cloudflare account or the domain controls the file players
  download. Those accounts need strong passwords and two-step sign-in.

`npm run typecheck` also checks the hosted build, which needs Cloudflare's type file first: `npx wrangler types worker/worker-configuration.d.ts`.

A room that sees no activity for 15 minutes closes its connections, so a forgotten browser tab does not keep it running.

## Measured

`spike/latency.mjs` is the timing test behind the 2 second tick. On Haiku 4.5 with hidden reasoning off,
one decision takes about 0.7 seconds.
