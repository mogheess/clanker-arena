// The screens around the fight: home, lobby, champion workshop, replays and help.
// Screens are rebuilt from the shared state whenever it changes. They are kept short on purpose.

import { ABILITIES_MAX, ABILITIES_MIN, abilityCost, ABILITY_BUDGET, KIT_BUDGET } from "../sim/budget";
import { ARENA_IDS, ARENA_NAMES, LIBRARY, STARTERS } from "../sim/content";
import { describeAbility } from "../sim/observe";
import { AURAS, BACKS, FRAMES, HEADS, WEAPONS, type Ability, type ChampionRecord, type Frame, type Reflex } from "../sim/types";
import type { App, Route } from "./app";
import { createPreview, type Preview } from "./preview";
import { store } from "./store";

type Child = Node | string | null | undefined | false;

/** Builds an element. Props starting with "on" are listeners; the rest are properties. */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else if (key === "style") Object.entries(value as Record<string, string>).forEach(([name, text]) => element.style.setProperty(name, text));
    else (element as any)[key] = value;
  }
  for (const child of children) if (child) element.append(child);
  return element;
}

/** Where the game's code can be read. */
const SOURCE = "https://github.com/mogheess/clanker-arena";
const openSource = (path = "") => window.open(SOURCE + path, "_blank", "noopener,noreferrer");

const button = (label: string, onclick: () => void, className = "", disabled = false) => h("button", { type: "button", className, onclick, disabled }, label);
const words = (text: string) => text.replace(/_/g, " ");
const describe = (ability: Ability) => describeAbility(ability).replace(/^[^:]+: /, "");
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const TRIGGER_WORDS: Record<string, (value?: number) => string> = {
  enemy_within: (value) => `enemy within ${value}`,
  enemy_beyond: (value) => `enemy farther than ${value}`,
  hp_below: (value) => `health below ${value}%`,
  enemy_hp_below: (value) => `enemy health below ${value}%`,
  shot_incoming: () => "a shot is about to hit",
  blast_incoming: () => "a blast is about to land",
  in_hazard: () => "standing in lava or a field",
  enemy_flying: () => "enemy in the air",
  hindered: () => "slowed, rooted, burning or silenced",
  enemy_hindered: () => "enemy slowed, rooted, burning or silenced",
  rune_up: () => "a rune appears",
};
const reflexWords = (reflex: Reflex) =>
  `${TRIGGER_WORDS[reflex.when.type]?.(reflex.when.value) ?? reflex.when.type}: ${[reflex.cast && `cast ${reflex.cast}`, reflex.move && words(reflex.move)].filter(Boolean).join(", ")}`;

export function createUi(app: App, root: HTMLElement) {
  // State that must survive a rebuild of the screen.
  let draft: ChampionRecord | null = null;
  let draftOf = "";
  let draftSource = "";
  let tab: "look" | "spells" | "mind" = "look";
  let openSlot = -1;
  let openMode: "swap" | "invent" = "swap";
  let showConnect = false;
  let showWhy = false;
  let useCodex = false;
  /** Whether a described change may rework the spells too, and whether the manual controls are open. */
  let refit = true;
  /** What the last request to change a champion asked for, so the result can say what changed. */
  let askedForSpells = true;
  let byHand = false;
  let cameFrom: "menu" | "lobby" = "menu";
  /** The screen the "Your AI" screen was opened from, to go back to. */
  let aiFrom: Route = "menu";
  let preview: Preview | null = null;
  let previewCanvas: HTMLCanvasElement | null = null;
  const typed: Record<string, string> = {};
  let shown = "";
  let stale = false;

  /** A text box whose content survives rebuilds of the screen. */
  const memo = (key: string, props: Record<string, any>, onenter?: () => void) => {
    const element = h("input", { type: "text", ...props, value: typed[key] ?? "" });
    element.addEventListener("input", () => (typed[key] = element.value));
    if (onenter) element.addEventListener("keydown", (event) => event.key === "Enter" && onenter());
    return element;
  };

  const notice = () => {
    if (!app.notice) return null;
    return h("div", { className: app.notice.info ? "note" : "note bad" }, [app.notice.text, ...app.notice.reasons].filter(Boolean).join(" "));
  };

  const mySeats = () => [0, 1].filter((seat) => app.lobby?.you[seat]);
  /** A seat of mine whose Claude is connected, for design and review work. */
  const claudeSeat = (id?: string) => mySeats().find((seat) => app.lobby!.seats[seat].connected && (id === undefined || app.seated[seat] === id)) ?? -1;
  const busy = () => Boolean(app.lobby?.job) || ["waking", "countdown", "running"].includes(app.lobby?.phase ?? "");

  const jobLine = (kinds: string[]) => {
    const job = app.job;
    if (!job || !kinds.includes(job.kind)) return null;
    if (job.status === "working") return h("div", { className: "note working" }, job.attempt && job.attempt > 1 ? "Server said no. Claude is fixing it" : "Claude is working");
    if (job.status === "failed") return h("div", { className: "note bad" }, job.reasons.join(" "));
    if (job.kind === "spell" && job.ability) return h("div", { className: "note good" }, `${job.ability.name}: ${job.cost} of ${ABILITY_BUDGET} points`);
    if (job.kind === "champion" && job.status === "done") return h("div", { className: "note good" }, askedForSpells ? "Done. New look, new spells to match." : "Done. New look, same spells.");
    return null;
  };

  /** A button that copies text and says so. */
  const copyButton = (label: string, text: string) => {
    const element = button(label, () => {
      void navigator.clipboard?.writeText(text);
      element.textContent = "Copied";
      element.classList.add("done");
      setTimeout(() => {
        element.textContent = label;
        element.classList.remove("done");
      }, 1500);
    });
    return element;
  };

  /** How to connect Claude: the command, and on request what it does and does not do. */
  const connectPanel = () =>
    h(
      "div",
      { className: "connect" },
      h(
        "div",
        { className: "row" },
        h("div", { className: "grow" }, app.lobby?.folder ? "Paste this into any terminal." : `Paste this into a terminal. It needs Node.js 22 or newer and ${useCodex ? "Codex" : "Claude Code"} on your computer.`),
        ...[false, true].map((codex) => button(codex ? "Codex" : "Claude", () => {
          useCodex = codex;
          render(true);
        }, useCodex === codex ? "pick on" : "pick")),
      ),
      // The whole command is shown, never cut short: people should see what they are about to run.
      h("code", { className: "command whole" }, app.connectCommand(useCodex)),
      h("div", { className: "row" }, copyButton("Copy", app.connectCommand(useCodex))),
      // Right where people decide whether to run it: what it runs is open for anyone to read.
      h(
        "div",
        { className: "row trust" },
        h("div", { className: "grow" }, h("b", {}, "Open source. "), "What this runs is a short, readable program, and every line of it is public on GitHub."),
        button("Read the code", () => openSource("/tree/main/src/connector"), "ghost"),
      ),
      button(showWhy ? "Hide details" : "What does this do?", () => {
        showWhy = !showWhy;
        render(true);
      }, "link"),
      showWhy
        ? h(
            "ul",
            {},
            app.lobby?.folder ? null : h("li", {}, "Downloads one file from this site, clanker-connect.mjs, into the folder your terminal is in, and runs it with Node. It is about 570 lines of plain text with nothing else bundled in: open it to read what it does."),
            h("li", {}, `Starts your own ${useCodex ? "Codex" : "Claude Code"} with its tools off. It cannot read files, run commands or browse.`),
            h("li", {}, "In: a short report of the fight. Out: one order, and the designs you ask for."),
            h("li", {}, useCodex ? "The game never sees your login. It uses your own Codex usage. Codex answers slower, so its champion reacts later." : "The game never sees your Claude login. It uses your own Claude usage, on the small Haiku model."),
            h("li", {}, app.lobby?.folder ? "Stop it with Ctrl+C. The code is in src/connector." : "Stop it with Ctrl+C. Delete the file whenever you like."),
          )
        : null,
    );

  /** True when this player's AI is connected to the room they are in. */
  const aiConnected = () => claudeSeat() >= 0;
  const openAi = (from: Route) => {
    aiFrom = from;
    app.go("ai");
  };
  /** One line for screens that need the player's AI and do not have it; the way to connect lives on its own screen. */
  const aiRow = (from: Route, before?: () => void) =>
    h("div", { className: "row" }, h("div", { className: "grow" }, "Your AI is not connected."), button("Connect your AI", () => {
      before?.();
      openAi(from);
    }));

  // ---------- your AI ----------

  function aiScreen(): HTMLElement {
    const connected = aiConnected();
    const leave = button(connected ? "Done" : "Back", () => (aiFrom === "queue" ? app.findMatch() : app.go(aiFrom)), connected ? "" : "ghost");
    const head = h("div", { className: "head" }, h("h2", {}, "Your AI"), leave);
    if (!app.lobby) return h("div", { className: "sheet small stack" }, head, h("div", { className: "note" }, "Connecting"));
    if (connected) {
      return h(
        "div",
        { className: "sheet small stack" },
        head,
        h("div", { className: "note good" }, "Connected. It drives your champion in every match."),
        h("div", { className: "note" }, "Keep its terminal window open while you play. Ctrl+C there disconnects it."),
      );
    }
    if (mySeats().length === 0) return h("div", { className: "sheet small stack" }, head, h("div", { className: "note" }, "Take a seat in this room first; your AI connects to your seat."));
    return h(
      "div",
      { className: "sheet stack" },
      head,
      h("div", { className: "note" }, "Your champion is driven by your own Claude Code or Codex, running on your computer. Not connected yet."),
      connectPanel(),
    );
  }

  /** The turntable canvas, shared by the home screen and the workshop. */
  function stage(): HTMLCanvasElement {
    if (!previewCanvas) {
      previewCanvas = h("canvas", {});
      preview = createPreview(previewCanvas);
    }
    return previewCanvas;
  }

  const customize = (id: string, from: "menu" | "lobby") => {
    app.editingId = id;
    cameFrom = from;
    app.go("editor");
  };

  // ---------- home ----------

  function home(): HTMLElement {
    const mine = store.active.record;
    const canvas = stage();
    preview!.show(mine.look, mine.frame);
    return h(
      "div",
      { className: "home" },
      h("div", { className: "home-top" }, h("h1", {}, "Clanker Arena"), h("div", { className: "row" }, button(aiConnected() ? "AI connected" : "Connect your AI", () => openAi("menu"), aiConnected() ? "ghost ai-on" : "ghost ai-off"), button("Replays", () => app.go("replays"), "ghost"), button("How it works", () => app.go("help"), "ghost"), button("GitHub", () => openSource(), "ghost"))),
      h("div", { className: "home-hero" }, canvas, h("div", { className: "nameplate", style: { "--seat": mine.look.glow } }, mine.name), button("Customize", () => customize(store.data.activeId, "menu"), "ghost")),
      h(
        "div",
        { className: "home-play" },
        notice(),
        h(
          "div",
          { className: "row" },
          button("Train", () => app.startMode("training"), "big"),
          button("Random match", () => app.findMatch(), "big ghost"),
          button("Play a friend", () => app.go("online"), "big ghost"),
        ),
      ),
    );
  }

  const back = () =>
    button("Back", () => {
      if (app.replaying) app.stopReplay();
      app.go("menu");
    }, "ghost");

  // ---------- random match ----------

  function queueScreen(): HTMLElement {
    const head = h("div", { className: "head" }, h("h2", {}, "Random match"), back());
    if (app.queue === "waiting") {
      return h(
        "div",
        { className: "sheet small stack" },
        head,
        notice(),
        h("div", { className: "note working" }, "Looking for an opponent"),
        h("div", { className: "row" }, h("div", { className: "grow" }, "No one after 20 seconds? A practice bot steps in."), button("Fight a bot now", () => app.fightBot(), "ghost")),
      );
    }
    return h(
      "div",
      { className: "sheet stack" },
      head,
      notice(),
      app.lobby ? aiRow("queue") : h("div", { className: "note" }, "Connecting"),
    );
  }

  // ---------- play a friend ----------

  function online(): HTMLElement {
    const join = () => {
      const wanted = (typed.join ?? "").trim().toUpperCase();
      if (!/^[A-Z0-9]{4,10}$/.test(wanted)) return;
      app.mode = "online";
      app.enterRoom(wanted, "join");
      app.go("lobby");
    };
    return h(
      "div",
      { className: "sheet small stack" },
      h("div", { className: "head" }, h("h2", {}, "Play a friend"), back()),
      button("Create a room", () => app.startMode("online"), "big"),
      h("div", { className: "row" }, h("div", { className: "grow" }, memo("join", { placeholder: "Or enter a room code", maxLength: 10 }, join)), button("Join", join, "ghost")),
    );
  }

  // ---------- lobby ----------

  function seatRow(seat: number): HTMLElement {
    const lobby = app.lobby!;
    const spec = app.init!.specs[seat];
    const info = lobby.seats[seat];
    const mine = lobby.you[seat];
    const locked = busy();
    let state: string;
    let ok = false;
    if (info.brain === "bot") {
      state = mine ? "Autopilot" : "Practice bot";
      ok = true;
    } else if (mine) {
      state = info.connected ? "AI connected" : "AI not connected";
      ok = info.connected;
    } else if (info.owned) {
      state = info.connected ? "Ready" : "Connecting AI";
      ok = info.connected;
    } else {
      state = "Waiting for a friend";
    }

    const controls: Child[] = [];
    if (mine) {
      controls.push(button("Customize", () => customize(app.seated[seat] ?? store.data.activeId, "lobby"), "ghost", locked));
      if (lobby.local) controls.push(button(info.brain === "agent" ? "Autopilot" : "Use AI", () => app.send({ type: "brain", seat, brain: info.brain === "agent" ? "bot" : "agent" }), "ghost", locked));
      // After a match on autopilot, one press hands the champion back to the player's AI.
      else if (app.mode === "training" && info.brain === "bot") controls.push(button("Use my AI", () => app.send({ type: "brain", seat, brain: "agent" }), "ghost", locked));
    } else if (!info.owned && !lobby.local) {
      if (lobby.host && info.brain === "bot") {
        const select = h("select", { disabled: locked, onchange: () => app.send({ type: "opponent", starter: select.value }) }, ...STARTERS.map((entry) => h("option", { value: entry.name, selected: entry.name === spec.name }, entry.name)));
        controls.push(select);
      } else if (lobby.host) {
        controls.push(button("Use a bot", () => app.send({ type: "brain", seat: 1, brain: "bot" }), "ghost", locked));
      } else if (mySeats().length === 0) {
        controls.push(button("Join", () => app.seat(seat, store.data.activeId), "", locked));
      }
    }
    return h(
      "div",
      { className: "seat", style: { "--seat": spec.color } },
      h("div", { className: "grow" }, h("div", { className: "title" }, spec.name), h("div", { className: ok ? "state ok" : "state" }, state)),
      ...controls,
    );
  }

  function reviewRow(): Child[] {
    const lobby = app.lobby!;
    const seat = mySeats().find((index) => lobby.reviewable[index] && lobby.seats[index].brain === "agent" && lobby.seats[index].connected);
    if (seat === undefined || !app.result) return [];
    const id = app.seated[seat];
    if (!id) return [];
    const ask = () => {
      app.review = null;
      app.send({ type: "review", seat, notes: typed.review ?? "" });
    };
    const review = app.review?.seat === seat ? app.review : null;
    const keep = (change: (record: ChampionRecord) => void) => {
      const record = structuredClone(store.champion(id).record);
      change(record);
      app.saveChampion(id, record);
    };
    const rows: Child[] = [
      h("div", { className: "row" }, h("div", { className: "grow" }, memo("review", { placeholder: "What should it do differently?", maxLength: 300 }, ask)), button("Train it", ask, "", busy())),
      jobLine(["review"]),
    ];
    if (review) {
      rows.push(h("div", { className: "note" }, review.summary));
      review.lessons.forEach((lesson, index) =>
        rows.push(h("div", { className: "item" }, h("div", { className: "grow" }, lesson), button("Keep", () => {
          review.lessons.splice(index, 1);
          keep((record) => record.lessons.push(lesson));
        }))),
      );
      review.reflexes.forEach((reflex, index) =>
        rows.push(h("div", { className: "item" }, h("div", { className: "grow" }, h("b", {}, `${reflex.name}. `), reflexWords(reflex)), button("Keep", () => {
          review.reflexes.splice(index, 1);
          keep((record) => record.reflexes.push(reflex));
        }))),
      );
    }
    return rows;
  }

  function lobbyScreen(): HTMLElement {
    const lobby = app.lobby;
    const init = app.init;
    const leave = button("Back", () => {
      if (app.mode === "online") app.enterRoom(store.data.homeRoom, "host");
      app.go("menu");
    }, "ghost");
    if (!lobby || !init) return h("div", { className: "sheet small" }, h("div", { className: "head" }, h("h2", {}, "Connecting"), leave));

    const matched = lobby.room === app.matchRoom;
    const title = lobby.local ? "Local duel" : matched ? "Random match" : app.mode === "training" ? "Training" : `Room ${lobby.room}`;
    const result = app.result;
    const needsClaude = mySeats().some((seat) => lobby.seats[seat].brain === "agent" && !lobby.seats[seat].connected);
    const filled = lobby.seats.every((seat) => seat.brain === "bot" || seat.connected);
    const canStart = mySeats().length > 0 && filled && !busy();
    const invite = `${location.origin}${location.pathname}#${lobby.room}`;

    return h(
      "div",
      { className: "sheet stack" },
      h("div", { className: "head" }, h("h2", {}, title), leave),
      notice(),
      result ? h("div", { className: "result" }, result.winner === 2 ? "Draw" : `${init.specs[result.winner].name} wins`) : null,
      seatRow(0),
      seatRow(1),
      app.mode === "online" && !lobby.local && !matched && !lobby.seats[1].owned ? h("div", { className: "row" }, h("code", { className: "command grow" }, invite), copyButton("Copy invite", invite)) : null,
      h("div", { className: "row" }, ...ARENA_IDS.map((id) => button(ARENA_NAMES[id], () => app.send({ type: "arena", id }), lobby.arena === id ? "pick on" : "pick", !lobby.host || busy()))),
      needsClaude ? aiRow("lobby") : null,
      h(
        "div",
        { className: "row" },
        button(result ? "Rematch" : "Start", () => app.send({ type: "start" }), "big", !canStart),
        // No AI yet: the champion can still fight by itself, to see how a match goes.
        needsClaude && app.mode === "training" && !busy()
          ? button("Start on autopilot", () => {
              mySeats().forEach((seat) => app.send({ type: "brain", seat, brain: "bot" }));
              app.send({ type: "start" });
            }, "big ghost")
          : null,
        app.lastReplay && result ? button("Replay", () => app.playReplay(app.lastReplay!), "big ghost") : null,
      ),
      ...reviewRow(),
    );
  }

  // ---------- champion workshop ----------

  function loadDraft(): ChampionRecord {
    const saved = store.champion(app.editingId);
    const source = JSON.stringify(saved.record);
    // Reload when another champion is opened, or when the room sent back a changed record.
    if (!draft || draftOf !== saved.id || draftSource !== source) {
      draft = structuredClone(saved.record);
      draftOf = saved.id;
      draftSource = source;
    }
    return draft;
  }

  const showPreview = () => draft && preview?.show(draft.look, draft.frame);

  function choice<T extends string>(label: string, all: readonly T[], value: T, choose: (value: T) => void, text: (value: T) => string = words): HTMLElement {
    const select = h("select", { onchange: () => {
      choose(select.value as T);
      showPreview();
    } }, ...all.map((option) => h("option", { value: option, selected: option === value }, text(option))));
    return h("label", { className: "field" }, label, select);
  }

  function lookTab(record: ChampionRecord): Child[] {
    const look = record.look;
    const name = h("input", { type: "text", maxLength: 16, value: record.name, oninput: () => (record.name = name.value) });
    const color = (label: string, key: "skin" | "primary" | "secondary" | "glow") => {
      const input = h("input", { type: "color", value: look[key], title: label, oninput: () => {
        look[key] = input.value;
        showPreview();
      } });
      return input;
    };
    const restart = h("select", { onchange: () => {
      const starter = STARTERS.find((entry) => entry.name === restart.value);
      if (!starter) return;
      draft = structuredClone(starter);
      showPreview();
      render(true);
    } }, h("option", { value: "" }, "Choose"), ...STARTERS.map((entry) => h("option", { value: entry.name }, entry.name)));
    return [
      h(
        "div",
        { className: "grid" },
        h("label", { className: "field" }, "Name", name),
        choice<Frame>("Build", Object.keys(FRAMES) as Frame[], record.frame, (value) => (record.frame = value), (value) => FRAMES[value].label),
        choice("Head", HEADS, look.head, (value) => (look.head = value)),
        choice("Weapon", WEAPONS, look.weapon, (value) => (look.weapon = value)),
        choice("Back", BACKS, look.back, (value) => (look.back = value)),
        choice("Aura", AURAS, look.aura, (value) => (look.aura = value)),
        h("label", { className: "field" }, "Colours", h("div", { className: "row" }, color("Skin", "skin"), color("Outfit", "primary"), color("Trim", "secondary"), color("Glow", "glow"))),
        h("label", { className: "field" }, "Start over from", restart),
      ),
      look.custom.length
        ? h("div", { className: "item" }, h("div", { className: "grow" }, `${look.custom.length} pieces built by Claude`), button("Remove", () => {
            look.custom = [];
            showPreview();
            render(true);
          }, "ghost"))
        : null,
    ];
  }

  function spellsTab(record: ChampionRecord, seat: number): Child[] {
    const kit = Math.round(record.abilities.reduce((sum, ability) => sum + abilityCost(ability).total, 0));
    const adding = openSlot === record.abilities.length;
    return [
      jobLine(["spell"]),
      h(
        "div",
        { className: "row" },
        h("div", { className: kit > KIT_BUDGET ? "grow over" : "grow" }, `${record.abilities.length} spells, ${kit} of ${KIT_BUDGET} points`),
        record.abilities.length < ABILITIES_MAX
          ? button("Add a spell", () => {
              openSlot = adding ? -1 : record.abilities.length;
              render(true);
            }, adding ? "pick on" : "pick")
          : null,
      ),
      adding
        ? h("div", { className: "options" }, ...LIBRARY.filter((entry) => !record.abilities.some((ability) => ability.name === entry.name)).map((entry) => h("button", { type: "button", className: "pick", title: describe(entry), onclick: () => {
            record.abilities.push(structuredClone(entry));
            openSlot = -1;
            render(true);
          } }, `${entry.name} ${Math.round(abilityCost(entry).total)}`)))
        : null,
      ...record.abilities.map((ability, slot) => {
        const open = openSlot === slot;
        const toggle = (mode: "swap" | "invent") => () => {
          openSlot = open && openMode === mode ? -1 : slot;
          openMode = mode;
          render(true);
        };
        let extra: Child = null;
        if (open && openMode === "swap") {
          const taken = record.abilities.map((entry) => entry.name);
          extra = h("div", { className: "options" }, ...LIBRARY.filter((entry) => !taken.includes(entry.name)).map((entry) => h("button", { type: "button", className: "pick", title: describe(entry), onclick: () => {
            // Reflexes that cast the old spell have nothing to cast any more.
            record.reflexes = record.reflexes.filter((reflex) => reflex.cast !== ability.name);
            record.abilities[slot] = structuredClone(entry);
            openSlot = -1;
            render(true);
          } }, entry.name)));
        } else if (open) {
          const invent = () => {
            const text = (typed[`invent${slot}`] ?? "").trim();
            if (!text || seat < 0 || busy()) return;
            // Save first, so the room works on exactly what is on screen.
            app.saveChampion(app.editingId, structuredClone(record));
            app.send({ type: "forge", seat, slot, text });
            typed[`invent${slot}`] = "";
            openSlot = -1;
          };
          extra = h("div", { className: "row" }, h("div", { className: "grow" }, memo(`invent${slot}`, { maxLength: 300, placeholder: seat < 0 ? "Connect your Claude first" : "frozen ravens that chase the enemy" }, invent)), button("Invent", invent, "", seat < 0 || busy()));
        }
        return h(
          "div",
          { className: "spell", style: { "--spell": ability.color } },
          h("div", { className: "row" }, h("i", {}), h("div", { className: "grow name", title: describe(ability) }, ability.name), h("span", { className: "cost" }, `${Math.round(abilityCost(ability).total)}/${ABILITY_BUDGET}`), button("Swap", toggle("swap"), open && openMode === "swap" ? "pick on" : "pick"), button("Invent", toggle("invent"), open && openMode === "invent" ? "pick on" : "pick"), record.abilities.length > ABILITIES_MIN ? button("Drop", () => {
            record.reflexes = record.reflexes.filter((reflex) => reflex.cast !== ability.name);
            record.abilities.splice(slot, 1);
            openSlot = -1;
            render(true);
          }, "ghost") : null),
          open ? h("div", { className: "what" }, describe(ability)) : null,
          extra,
        );
      }),
    ];
  }

  function mindTab(record: ChampionRecord): Child[] {
    const personality = h("textarea", { rows: 2, maxLength: 240, value: record.personality, oninput: () => (record.personality = personality.value) });
    const switchedOn = record.reflexes.filter((reflex) => reflex.on).length;
    return [
      h("label", { className: "field" }, "Personality", personality),
      ...record.lessons.map((lesson, index) =>
        h("div", { className: "item" }, h("div", { className: "grow" }, lesson), button("Forget", () => {
          record.lessons.splice(index, 1);
          render(true);
        }, "ghost")),
      ),
      ...record.reflexes.map((reflex, index) =>
        h(
          "div",
          { className: "item" },
          h("div", { className: "grow" }, h("b", {}, `${reflex.name}. `), reflexWords(reflex)),
          button(reflex.on ? "On" : "Off", () => {
            reflex.on = !reflex.on && switchedOn < 5;
            render(true);
          }, reflex.on ? "pick on" : "pick"),
          button("Remove", () => {
            record.reflexes.splice(index, 1);
            render(true);
          }, "ghost"),
        ),
      ),
      record.lessons.length + record.reflexes.length === 0 ? h("div", { className: "note" }, "Lessons and reflexes appear here after you train it.") : null,
    ];
  }

  function editor(): HTMLElement {
    const record = loadDraft();
    const seat = claudeSeat(app.editingId);
    const canvas = stage();
    showPreview();
    const save = () => {
      app.saveChampion(app.editingId, structuredClone(record));
      draftSource = JSON.stringify(store.champion(app.editingId).record);
    };
    const wish = () => {
      const text = (typed.wish ?? "").trim();
      if (!text) return;
      if (seat < 0) {
        showConnect = true;
        return render(true);
      }
      if (busy()) return;
      // Save first, so Claude changes exactly what is on screen.
      save();
      askedForSpells = refit;
      app.send({ type: "dream", seat, text, spells: refit });
      typed.wish = "";
    };
    // What a description changes: the look alone, or the look and a kit of spells that suits it.
    const scope = (label: string, spells: boolean) =>
      button(label, () => {
        refit = spells;
        render(true);
      }, refit === spells ? "pick on" : "pick");

    return h(
      "div",
      { className: "sheet workshop" },
      h("div", { className: "stage" }, canvas, h("div", { className: "nameplate", style: { "--seat": record.look.glow } }, record.name)),
      h(
        "div",
        { className: "stack" },
        h("div", { className: "head" }, h("h2", {}, "Your champion"), button("Done", () => {
          save();
          app.go(cameFrom);
        })),
        h("div", { className: "row" }, h("div", { className: "grow" }, memo("wish", { maxLength: 600, placeholder: "Describe it: an undead lord in rusted armour" }, wish)), button("Make it so", wish, "", busy())),
        h("div", { className: "row" }, h("div", {}, "Change"), scope("Look and spells", true), scope("Look only", false)),
        jobLine(["champion"]),
        notice(),
        seat < 0 && showConnect ? aiRow("editor", save) : null,
        ...spellsTab(record, seat),
        button(byHand ? "Hide the manual controls" : "Adjust by hand", () => {
          byHand = !byHand;
          render(true);
        }, "link"),
        ...(byHand ? [...lookTab(record), ...mindTab(record)] : []),
      ),
    );
  }

  // ---------- replays and help ----------

  function replays(): HTMLElement {
    const rows = store.data.replays.map(({ replay }) => {
      const [a, b] = replay.specs;
      const outcome = replay.winner === 2 ? "draw" : `${replay.specs[replay.winner].name} won`;
      return h("div", { className: "item" }, h("div", { className: "grow" }, h("b", {}, `${a.name} vs ${b.name}`), ` · ${outcome} · ${clock(Math.round(replay.steps / 20))}`), button("Watch", () => app.playReplay(replay)));
    });
    return h("div", { className: "sheet small stack" }, h("div", { className: "head" }, h("h2", {}, "Replays"), back()), rows.length ? null : h("div", { className: "note" }, "No matches yet."), ...rows);
  }

  function help(): HTMLElement {
    const line = (title: string, text: string) => h("div", { className: "item" }, h("div", {}, h("b", {}, `${title}. `), text));
    return h(
      "div",
      { className: "sheet small stack" },
      h("div", { className: "head" }, h("h2", {}, "How it works"), back()),
      line("You do not steer", "Every two seconds your Claude gives your champion one order."),
      line("You coach", "Type during the fight. It answers and adapts."),
      line("You design", "Describe looks and spells in words. Every spell fits one point budget."),
      line("It learns", "After a match, keep the lessons and reflexes you like."),
      line("It stays yours", "Everything is saved in this browser. No Claude login, ever."),
      line("It is open", "All of the code is public on GitHub. Read it, or build your own game on it."),
    );
  }

  // ---------- drawing the current screen ----------

  function render(force = false): void {
    const route = app.route;
    // Do not pull a text box out from under someone who is typing in it.
    const active = document.activeElement;
    if (!force && route === shown && active && root.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && (active as HTMLInputElement).type !== "color") {
      stale = true;
      return;
    }
    stale = false;
    if (route !== shown) showConnect = false;
    shown = route;
    let screen: HTMLElement | null = null;
    if (route === "menu") screen = home();
    else if (route === "online") screen = online();
    else if (route === "queue") screen = queueScreen();
    else if (route === "ai") screen = aiScreen();
    else if (route === "lobby") screen = lobbyScreen();
    else if (route === "editor") screen = editor();
    else if (route === "replays") screen = replays();
    else if (route === "help") screen = help();
    if (route !== "editor") draft = null;
    if (route !== "editor" && route !== "menu" && preview) {
      preview.dispose();
      preview = null;
      previewCanvas = null;
    }
    root.className = route === "menu" ? "open" : "";
    root.replaceChildren(...(screen ? [screen] : []));
  }

  root.addEventListener("focusout", () => {
    if (stale) setTimeout(() => stale && render(), 0);
  });

  return { render: () => render() };
}
