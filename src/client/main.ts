// The client's core: the connection to a room, the fight view and the coaching bar.
// It draws what the room streams and sends the player's words back. It never decides anything about a fight.

import * as THREE from "three";
import type { Replay } from "../server/room";
import { abilityCost, ABILITY_BUDGET } from "../sim/budget";
import { buildArena, STARTERS } from "../sim/content";
import { orderText, snapshot, type Snapshot } from "../sim/observe";
import { applyOrder, createState, step } from "../sim/sim";
import { MATCH_STEPS, STEPS_PER_SECOND, type ChampionRecord, type State } from "../sim/types";
import type { App, EndInfo, InitInfo, JobInfo, LobbyInfo, Mode, ReviewInfo, Route } from "./app";
import { inkOn } from "./color";
import { SpellEffects } from "./fx";
import { makeChampion, type ChampionModel } from "./model";
import { sound } from "./sound";
import { music } from "./music";
import { newRoomCode, store } from "./store";
import { createUi } from "./ui";
import { createWorld } from "./world";

const $ = <T extends Element>(selector: string, root: ParentNode = document) => root.querySelector(selector) as T;

const world = createWorld($<HTMLCanvasElement>("#scene"));
const tags = $<HTMLDivElement>("#tags");
const hud = $<HTMLElement>("#hud");
const coachBar = $<HTMLElement>("#coach");
const count = $<HTMLDivElement>("#count");
const clock = $<HTMLDivElement>("#clock");
const banner = $<HTMLDivElement>("#banner");
/** A label that floats over the power rune and says what it gives. */
const runeTag = document.createElement("div");
runeTag.className = "rune-tag";
runeTag.style.display = "none";

// ---------- shared state ----------

interface ChampionView {
  model: ChampionModel;
  color: THREE.Color;
  tag: HTMLDivElement;
  tagBar: HTMLElement;
  bubble: HTMLDivElement;
  bubbleUntil: number;
  castPulse: number;
  hitPulse: number;
  angle: number;
  position: THREE.Vector3;
  screenX: number;
  screenY: number;
}

/** Champions are drawn larger than their one-cell footprint so they read from far away. */
const MODEL_SCALE = 1.4;
let champions: ChampionView[] = [];
let previous: Snapshot | null = null;
let current: Snapshot | null = null;
let currentAt = 0;
let stepMs = 50;
let shownArena = "";
let shownRing = 0;
let socket: WebSocket | null = null;
let intent: "host" | "join" | "guest" = "host";
/** The connection to the queue for random matches, while this player is waiting in it. */
let queueSocket: WebSocket | null = null;
let queueTimer = 0;
/** How long a random match looks for another player before a practice bot steps in. */
const QUEUE_WAIT_MS = 20_000;
let noShowTimer = 0;
/** True once the match in a random-match room has been started for this player. */
let autoStarted = false;
let greeted = false;
let lobbiesSeen = 0;
/** True once the player has picked a mode from the menu during this visit. */
let modeChosen = false;
/** The seat the coaching bar talks to. */
let coachSeat = 0;
const chat: { mine: boolean; text: string; note?: string }[][] = [[], []];
/** The standing orders each of this player's champions is under, as the room holds them. */
const plans: string[][] = [[], []];
/** One-tap coaching. Like anything the coach says, the champion's agent decides what to do with it. */
const SHOUTS = ["Dodge!", "Back off!", "All in!", "Get the rune!"];

const fallbackPosition = new THREE.Vector3();
const effects = new SpellEffects(world.scene, {
  abilityOf: (seat, index) => app.init?.specs[seat]?.abilities[index],
  positionOf: (seat) => champions[seat]?.position ?? fallbackPosition,
  colorOf: (seat) => champions[seat]?.color ?? new THREE.Color("#ffffff"),
  groundAt: (x, z) => world.groundAt(x, z),
  shake: (amount) => world.shake(amount),
  floatText,
});

// One address, always encrypted: www and plain http are sent on to https://clankerarena.xyz.
// (Champions are saved per address, so a second address would split them.) This lives here, not in
// the page itself, because the site's security policy allows no script written into the page.
if (/(^|\.)clankerarena\.xyz$/.test(location.hostname) && (location.protocol !== "https:" || location.hostname !== "clankerarena.xyz")) {
  location.replace("https://clankerarena.xyz" + location.pathname + location.search + location.hash);
}

const serverBase = () => (import.meta.env.DEV ? `http://${location.hostname}:8787` : location.origin);

const app: App = {
  route: "menu",
  mode: "training",
  room: store.data.homeRoom,
  online: false,
  init: null,
  lobby: null,
  job: null,
  review: null,
  result: null,
  lastReplay: null,
  notice: null,
  editingId: store.data.activeId,
  replaying: false,
  seated: [null, null],
  queue: "off",
  matchRoom: "",

  go(route: Route) {
    if (route !== "queue") leaveQueue();
    app.route = route;
    app.notice = null;
    refresh();
  },
  send(message: object) {
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  },
  enterRoom(code: string, next: "host" | "join" | "guest") {
    if (code === app.room && socket) return;
    if (code !== app.matchRoom) app.matchRoom = "";
    app.send({ type: "goto", room: code });
    intent = next;
    app.room = code;
    app.lobby = null;
    app.result = null;
    app.review = null;
    app.job = null;
    app.seated = [null, null];
    history.replaceState(null, "", code === store.data.homeRoom ? location.pathname : `#${code}`);
    socket?.close();
  },
  startMode(mode: Mode) {
    app.mode = mode;
    modeChosen = true;
    if (mode === "online") {
      app.enterRoom(newRoomCode(), "host");
    } else if (mode !== "local") {
      if (app.room !== store.data.homeRoom) app.enterRoom(store.data.homeRoom, "host");
      else applyMode();
    }
    app.go("lobby");
  },
  findMatch() {
    // The search runs from the player's own room, with their AI on the seat, so it can follow them to the match.
    modeChosen = true;
    app.mode = "training";
    if (app.room !== store.data.homeRoom) app.enterRoom(store.data.homeRoom, "host");
    else applyMode();
    app.notice = null;
    app.queue = "connect";
    app.route = "queue";
    tryQueue();
    refresh();
  },
  fightBot,
  saveChampion(id: string, record: ChampionRecord) {
    store.champion(id).record = record;
    store.save();
    const seat = app.seatOf(id);
    if (seat >= 0) app.send({ type: "champion", seat, champion: record });
    refresh();
  },
  seat(seat: number, id: string) {
    if (app.lobby?.local) store.data.localSeats[seat] = id;
    else store.data.activeId = id;
    store.save();
    app.seated[seat] = id;
    app.send({ type: app.lobby?.you[seat] ? "champion" : "claim", seat, champion: store.champion(id).record });
  },
  seatOf(id: string) {
    return app.seated.indexOf(id);
  },
  connectCommand(codex = false) {
    const seat = `${serverBase()} ${app.room} ${store.data.playerKey}`;
    // On the developer's own machine the game's folder is known, so the command starts there and runs from source.
    if (app.lobby?.folder) return `cd "${app.lobby.folder}" && npm run ${codex ? "connect:codex" : "connect"} -- ${seat}`;
    // Everyone else has no copy of the code: the site serves the connector as one file to download and run.
    return `curl -fsSL ${location.origin}/connect.mjs -o clanker-connect.mjs && node clanker-connect.mjs ${seat}${codex ? " --brain codex" : ""}`;
  },
  playReplay,
  stopReplay,
};

const ui = createUi(app, $<HTMLElement>("#screen"));
let phaseBefore = "";
let countTimer = 0;

// Every button gets a small click, and one button in the corner turns all sound off.
document.addEventListener("click", (event) => {
  if ((event.target as HTMLElement).closest("button")) sound.click();
});
const soundButton = $<HTMLButtonElement>("#sound");
const musicButton = $<HTMLButtonElement>("#music");
const showSound = () => {
  // While the browser holds sound back, the switches say what will bring it: one click, anywhere.
  const held = sound.blocked && !(sound.muted && music.muted);
  soundButton.textContent = held ? "Click for sound" : sound.muted ? "Sound off" : "Sound on";
  musicButton.textContent = music.muted ? "Music off" : "Music on";
  musicButton.hidden = held;
};
// A press on a switch while sound is held back only lets sound through; it must not also switch it off.
let pressedWhileHeld = false;
for (const switcher of [soundButton, musicButton]) {
  switcher.addEventListener("pointerdown", () => (pressedWhileHeld = sound.blocked), { capture: true });
}
soundButton.addEventListener("click", () => {
  if (!pressedWhileHeld) sound.toggle();
  pressedWhileHeld = false;
  showSound();
});
musicButton.addEventListener("click", () => {
  if (!pressedWhileHeld) music.toggle();
  pressedWhileHeld = false;
  showSound();
});
sound.watch(showSound);
showSound();

function refresh(): void {
  const fighting = app.route === "fight";
  music.play(fighting ? "fight" : "menu");
  hud.hidden = !fighting;
  const lobby = app.lobby;
  const coachable = [0, 1].filter((seat) => lobby?.you[seat] && lobby.seats[seat].brain === "agent");
  coachBar.hidden = !fighting || app.replaying || coachable.length === 0;
  // When exactly one of the two champions is this player's, it is marked "You" in the arena and on its plate.
  const seats = [0, 1].filter((seat) => lobby?.you[seat]);
  const mine = seats.length === 1 && !app.replaying ? seats[0] : -1;
  champions.forEach((view, seat) => view.tag.classList.toggle("mine", seat === mine));
  document.querySelectorAll<HTMLElement>("#hud .plate").forEach((plate) => plate.classList.toggle("mine", Number(plate.dataset.seat) === mine));
  if (!coachable.includes(coachSeat) && coachable.length > 0) coachSeat = coachable[0];
  renderCoach(coachable);
  ui.render();
}

// ---------- the fight view ----------

function build(message: InitInfo): void {
  app.init = message;
  music.hurry(false);
  stepMs = 1000 / message.stepsPerSecond;
  effects.clear();
  previous = current = null;
  if (message.arenaId !== shownArena) {
    world.buildArena(buildArena(message.arenaId));
    shownArena = message.arenaId;
  } else {
    world.setRing(0);
  }
  shownRing = 0;

  for (const view of champions) {
    world.scene.remove(view.model.group);
    view.model.dispose();
  }
  tags.innerHTML = "";
  tags.append(runeTag);
  champions = message.specs.map((spec, seat) => {
    const model = makeChampion(spec.look, spec.frame);
    model.group.scale.setScalar(MODEL_SCALE);
    world.scene.add(model.group);
    const tag = document.createElement("div");
    tag.className = "tag";
    tag.style.setProperty("--seat", spec.color);
    tag.innerHTML = `<div class="label"></div><div class="mini"><i></i></div>`;
    $<HTMLElement>(".label", tag).textContent = spec.name;
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    tags.append(tag, bubble);

    const plate = $<HTMLElement>(`.plate[data-seat="${seat}"]`);
    plate.style.setProperty("--seat", spec.color);
    $<HTMLElement>(".name", plate).textContent = spec.name;
    $<HTMLElement>(".order", plate).textContent = "";
    const chips = $<HTMLElement>(".chips", plate);
    chips.innerHTML = "";
    for (const ability of spec.abilities) {
      const chip = document.createElement("div");
      chip.className = "chip";
      chip.style.setProperty("--spell", ability.color);
      chip.style.setProperty("--on", inkOn(ability.color));
      chip.innerHTML = "<i></i><span></span>";
      $<HTMLElement>("span", chip).textContent = ability.name;
      chips.append(chip);
    }
    return {
      model,
      color: new THREE.Color(spec.color),
      tag,
      tagBar: $<HTMLElement>(".mini i", tag),
      bubble,
      bubbleUntil: 0,
      castPulse: 0,
      hitPulse: 0,
      angle: seat === 0 ? Math.PI / 2 : -Math.PI / 2,
      position: new THREE.Vector3(),
      screenX: 0,
      screenY: 0,
    };
  });
}

function floatText(x: number, y: number, z: number, text: string, glow: string): void {
  const point = world.toScreen(x, y, z);
  if (!point.visible) return;
  const element = document.createElement("div");
  element.className = "float";
  element.textContent = text;
  element.style.left = `${point.x}px`;
  element.style.top = `${point.y}px`;
  element.style.setProperty("--glow", glow);
  tags.append(element);
  setTimeout(() => element.remove(), 1000);
}

let bannerTimer = 0;
function announce(text: string): void {
  banner.textContent = text;
  banner.classList.add("on");
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => banner.classList.remove("on"), 3200);
}

function speak(seat: number, text: string, toCoach: boolean): void {
  const view = champions[seat];
  if (!view || !text) return;
  view.bubble.textContent = text;
  view.bubble.classList.toggle("reply", toCoach);
  view.bubble.classList.add("on");
  view.bubbleUntil = performance.now() + 4200;
  sound.speak();
}

const STATUS: [keyof Snapshot["c"][number], string][] = [
  ["root", "rooted"],
  ["mute", "silenced"],
  ["burn", "burning"],
  ["slow", "slowed"],
  ["fast", "hasted"],
  ["hide", "hidden"],
  ["fly", "flying"],
];

function onSnapshot(snap: Snapshot): void {
  const init = app.init;
  if (!init || champions.length === 0) return;
  previous = current ?? snap;
  current = snap;
  currentAt = performance.now();
  effects.sync(snap);
  for (const event of snap.e) sound.event(event, "a" in event ? init.specs["by" in event ? event.by : event.seat]?.abilities[event.a] : undefined);

  for (const event of snap.e) {
    if (event.t === "cast" || event.t === "beam" || event.t === "cone") champions[event.seat].castPulse = 1;
    else if (event.t === "hit") champions[event.seat].hitPulse = 1;
    else if (event.t === "rune_up") announce(event.kind === "heal" ? "A healing rune has appeared" : "A surge rune has appeared");
    else if (event.t === "quake") {
      music.hurry(true);
      world.quake(event.ring);
      if (event.ring === 0) announce("Sudden death: the island is breaking apart");
    } else if (event.t === "collapse") {
      world.collapse(event.ring);
      shownRing = event.ring + 1;
    }
  }
  // Joined in the middle of sudden death, or a new match began.
  if (snap.rg !== shownRing) {
    world.setRing(snap.rg);
    shownRing = snap.rg;
  }

  const secondsLeft = Math.max(0, Math.ceil((init.matchSteps - snap.s) / init.stepsPerSecond));
  clock.textContent = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;

  snap.c.forEach((champ, seat) => {
    const spec = init.specs[seat];
    const plate = $<HTMLElement>(`.plate[data-seat="${seat}"]`);
    const share = Math.max(0, champ.hp / spec.maxHp);
    const hp = $<HTMLElement>(".hp", plate);
    hp.style.width = `${share * 100}%`;
    hp.classList.toggle("low", share < 0.3);
    $<HTMLElement>(".shield", plate).style.width = `${Math.min(1, champ.sh / spec.maxHp) * 100}%`;
    $<HTMLElement>(".hptext", plate).textContent = `${Math.ceil(champ.hp)}${champ.sh > 0 ? ` +${Math.ceil(champ.sh)}` : ""}`;
    $<HTMLElement>(".status", plate).textContent = STATUS.filter(([flag]) => champ[flag]).map(([, word]) => word).join(" · ");
    plate.querySelectorAll<HTMLElement>(".chip").forEach((chip, index) => {
      const left = champ.cd[index] ?? 0;
      chip.classList.toggle("ready", left <= 0);
      $<HTMLElement>("i", chip).style.width = `${Math.min(1, left / spec.abilities[index].cooldown) * 100}%`;
    });
    champions[seat].tagBar.style.width = `${share * 100}%`;
    champions[seat].model.setShield(champ.sh, spec.abilities.find((a) => a.effects.some((e) => e.type === "shield"))?.color ?? "#a0ebff");
  });
}

function showOrder(seat: number, order: string, late: boolean, rejected = ""): void {
  const line = $<HTMLElement>(`.plate[data-seat="${seat}"] .order`);
  line.textContent = rejected ? `Order rejected: ${rejected}` : `${order.replace(/_/g, " ")}${late ? " (late, repeating)" : ""}`;
  line.classList.toggle("bad", Boolean(rejected) || late);
}

// ---------- connection ----------

function applyMode(): void {
  if (!app.lobby || app.lobby.local) return;
  if (app.mode === "training") {
    app.send({ type: "brain", seat: 0, brain: "agent" });
    if (app.lobby.seats[1].owned) return;
    app.send({ type: "brain", seat: 1, brain: "bot" });
  } else if (app.mode === "online" && app.lobby.host && !app.lobby.seats[1].owned) {
    app.send({ type: "brain", seat: 1, brain: "agent" });
  }
}

/**
 * The room's note about a part of a champion it left out, in the player's words. The usual case is
 * expected, not a fault: the spells were replaced, so a reflex that cast one of the old ones went with them.
 */
function plainNote(note: string): string {
  const lost = /^reflex "(.+?)": the champion has no spell called "(.+?)"/.exec(note);
  if (lost) return `The reflex "${lost[1]}" was removed: it cast ${lost[2]}, a spell this champion no longer has.`;
  const reflex = /^reflex "(.+?)": (.+)$/.exec(note);
  if (reflex) return `The reflex "${reflex[1]}" was removed: ${reflex[2]}.`;
  return note;
}

// ---------- random matches ----------

function leaveQueue(): void {
  clearTimeout(queueTimer);
  const open = queueSocket;
  queueSocket = null;
  open?.close();
  app.queue = "off";
}

/** Nobody else is looking for a match: the player fights a practice bot in their own room, and is told so. */
function fightBot(): void {
  if (app.route !== "queue") return;
  leaveQueue();
  if (!app.lobby || app.lobby.room !== store.data.homeRoom) return app.startMode("training");
  const others = STARTERS.filter((starter) => starter.name !== store.active.record.name);
  app.mode = "training";
  app.send({ type: "brain", seat: 1, brain: "bot" });
  app.send({ type: "opponent", starter: others[Math.floor(Math.random() * others.length)].name });
  app.send({ type: "start" });
  app.route = "lobby";
  app.notice = { text: "Nobody else was looking for a match, so a practice bot stepped in.", reasons: [], info: true };
  refresh();
}

/** Joins the queue as soon as this player sits in their own room with a connected AI. */
function tryQueue(): void {
  if (app.route !== "queue" || queueSocket) return;
  const lobby = app.lobby;
  const mine = lobby && lobby.room === store.data.homeRoom && app.room === lobby.room ? lobby.you.indexOf(true) : -1;
  if (!lobby || mine < 0 || lobby.seats[mine].brain !== "agent" || !lobby.seats[mine].connected) {
    app.queue = "connect";
    return;
  }
  const opened = new WebSocket(`${serverBase().replace(/^http/, "ws")}/api/queue`);
  queueSocket = opened;
  app.queue = "waiting";
  clearTimeout(queueTimer);
  queueTimer = window.setTimeout(() => {
    if (queueSocket === opened) fightBot();
  }, QUEUE_WAIT_MS);
  opened.addEventListener("message", (event) => {
    if (queueSocket !== opened) return;
    const message = JSON.parse(event.data);
    if (message.type === "matched" && typeof message.room === "string" && /^[A-Z0-9]{4,10}$/.test(message.room)) onMatched(message.room, message.seat === 0 ? 0 : 1);
  });
  opened.addEventListener("close", () => {
    if (queueSocket !== opened) return;
    // Dropped without a match, for example because the server restarted: get back in line.
    queueSocket = null;
    setTimeout(() => {
      tryQueue();
      refresh();
    }, 2000);
  });
}

/** The queue found an opponent: both players go to the same fresh room, and the match starts by itself. */
function onMatched(room: string, seat: 0 | 1): void {
  leaveQueue();
  app.mode = "online";
  app.matchRoom = room;
  autoStarted = false;
  app.enterRoom(room, seat === 0 ? "host" : "guest");
  app.route = "lobby";
  clearTimeout(noShowTimer);
  noShowTimer = window.setTimeout(() => {
    if (app.matchRoom !== room || app.room !== room || autoStarted) return;
    app.findMatch();
    app.notice = { text: "Your opponent did not show up. Looking again.", reasons: [] };
    refresh();
  }, 25_000);
  refresh();
}

/** Runs once per connection, when the room has told us who sits where. */
function settle(lobby: LobbyInfo): void {
  if (lobby.local) {
    app.mode = "local";
    app.seated = [...store.data.localSeats];
    app.seated.forEach((id, seat) => app.send({ type: "champion", seat, champion: store.champion(id!).record }));
    return;
  }
  const mine = lobby.you.indexOf(true);
  if (mine >= 0) {
    // Coming back to a seat we already hold.
    app.seated = [null, null];
    app.seated[mine] = store.data.activeId;
    if (!modeChosen) {
      // The page was reloaded: keep the room as it is and work out which mode it was in.
      app.mode = lobby.room === store.data.homeRoom ? "training" : "online";
      return;
    }
    app.send({ type: "champion", seat: mine, champion: store.active.record });
  } else if (intent === "host" && !lobby.seats[0].owned) {
    app.seated = [store.data.activeId, null];
    app.send({ type: "claim", seat: 0, champion: store.active.record });
    lobby.host = true;
    lobby.you = [true, false];
  } else if (intent === "guest" && !lobby.seats[1].owned) {
    // The second player of a random match takes the other seat without being asked.
    app.seated = [null, store.data.activeId];
    app.send({ type: "claim", seat: 1, champion: store.active.record });
  }
  applyMode();
}

function onLobby(lobby: LobbyInfo): void {
  // The room greets every connection before it has read our key. In a shared room the first
  // lobby that knows who we are is the second one, so that is the one to settle on.
  lobbiesSeen += 1;
  const first = !greeted && (lobby.local || lobbiesSeen >= 2);
  if (first) greeted = true;
  app.lobby = lobby;
  // A request the room no longer knows about (it restarted, or Claude dropped out) is over: stop waiting for it.
  if (!lobby.job && app.job?.status === "working") app.job = { ...app.job, status: "failed", reasons: ["That request was interrupted. Try again."] };
  if (first) settle(lobby);
  tryQueue();
  // A random match begins as soon as both players and both of their AIs have arrived.
  if (app.matchRoom && lobby.room === app.matchRoom && !autoStarted && lobby.phase === "lobby" && lobby.you.includes(true) && lobby.seats.every((seat) => seat.owned && seat.connected && seat.brain === "agent")) {
    autoStarted = true;
    clearTimeout(noShowTimer);
    app.send({ type: "start" });
  }
  if (lobby.phase === "running" && phaseBefore !== "running") sound.start();
  phaseBefore = lobby.phase;
  // "waking" is the gap between the countdown and the first step, while a champion's AI is still
  // starting up. It belongs to the fight: showing the lobby there looks like the match never began.
  if (lobby.phase === "countdown" || lobby.phase === "waking" || lobby.phase === "running") {
    if (app.route !== "fight") app.result = null;
    app.route = "fight";
  } else if (app.route === "fight" && !app.replaying) {
    app.route = "lobby";
  }
  if (lobby.phase === "countdown" && lobby.startsInMs) {
    clearInterval(countTimer);
    count.hidden = false;
    count.classList.remove("wait");
    let left = Math.ceil(lobby.startsInMs / 1000);
    count.textContent = String(left);
    sound.count();
    countTimer = window.setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(countTimer);
        // The room may already have said the champions are still waking; leave that message up.
        if (!count.classList.contains("wait")) count.hidden = true;
      } else {
        count.textContent = String(left);
        sound.count();
      }
    }, 1000);
  } else if (lobby.phase === "waking") {
    clearInterval(countTimer);
    count.hidden = false;
    count.classList.add("wait");
    count.textContent = "Waking the champions";
  } else if (lobby.phase !== "countdown") {
    clearInterval(countTimer);
    count.classList.remove("wait");
    count.hidden = true;
  }
  refresh();
}

function onEnd(result: EndInfo): void {
  app.result = result;
  const mine = [0, 1].filter((seat) => app.lobby?.you[seat]);
  sound.finish(mine.length !== 1 || result.winner === mine[0]);
  const stats = store.data.stats;
  const lobby = app.lobby;
  if (!lobby) return;
  [0, 1].forEach((seat) => {
    const brain = result.brains[seat];
    if (!lobby.you[seat] || brain.brain !== "agent") return;
    stats.matches += 1;
    if (result.winner === 2) stats.draws += 1;
    else if (result.winner === seat) stats.wins += 1;
    else stats.losses += 1;
    stats.decisions += brain.decisions;
    stats.totalMs += brain.decisions * brain.averageMs;
    stats.late += brain.late;
    stats.rejected += brain.rejected;
    if (brain.model) stats.model = brain.model;
  });
  store.save();
}

function onMessage(message: any): void {
  if (app.replaying && (message.type === "snap" || message.type === "init")) {
    if (message.type === "init") app.init = message;
    return;
  }
  switch (message.type) {
    case "init":
      build(message);
      return refresh();
    case "lobby":
      return onLobby(message);
    case "snap":
      return onSnapshot(message);
    case "meta":
      if (Array.isArray(message.plan)) {
        plans[message.seat] = message.plan;
        renderCoach();
      } else if (message.coach !== undefined) {
        if (message.coach) pushChat(message.seat, true, message.coach);
      } else if (message.heard) {
        // Every coaching message is answered: in the champion's words when it has any, and always with
        // where the words went, so the coach never wonders whether they landed.
        const note = message.kept === "plan" ? "kept as plan" : message.kept === "now" ? "just this once" : "";
        pushChat(message.seat, false, message.reply || "Heard you.", note);
        if (message.reply) speak(message.seat, message.reply, true);
      } else if (message.rejected) showOrder(message.seat, "", false, message.rejected);
      else if (message.order !== undefined) showOrder(message.seat, message.order, Boolean(message.late));
      else if (message.say) speak(message.seat, message.say, false);
      return;
    case "job": {
      const job = message as JobInfo;
      app.job = job;
      if (job.status === "done" && job.kind === "spell" && app.lobby?.you[job.seat]) store.data.stats.spellsForged += 1;
      return refresh();
    }
    case "review":
      app.review = message as ReviewInfo;
      return refresh();
    case "champion": {
      // The room checked a champion on one of our seats; keep exactly what it accepted.
      const id = app.seated[message.seat];
      if (id) {
        store.champion(id).record = message.record;
        store.save();
      }
      if (message.notes?.length) app.notice = { text: "", reasons: message.notes.map(plainNote), info: true };
      return refresh();
    }
    case "end":
      onEnd(message);
      return refresh();
    case "replay":
      app.lastReplay = message.replay;
      store.addReplay(message.replay);
      return;
    case "error":
      app.notice = { text: message.text, reasons: message.reasons ?? [] };
      return refresh();
  }
}

function connect(): void {
  plans[0] = [];
  plans[1] = [];
  greeted = false;
  lobbiesSeen = 0;
  const room = app.room;
  const opened = new WebSocket(`${serverBase().replace(/^http/, "ws")}/api/room/${room}/view`);
  socket = opened;
  opened.addEventListener("open", () => {
    app.online = true;
    app.send({ type: "hello", key: store.data.playerKey });
  });
  opened.addEventListener("message", (event) => {
    if (socket === opened) onMessage(JSON.parse(event.data));
  });
  opened.addEventListener("close", (event) => {
    if (socket !== opened) return;
    app.online = false;
    socket = null;
    if (event.code === 4000) {
      // The room went to sleep after a long silence. Wake it on the next click instead of holding it open.
      app.notice = { text: "This room went to sleep after a quiet while. Click anywhere to wake it.", reasons: [] };
      refresh();
      window.addEventListener("pointerdown", connect, { once: true });
      return;
    }
    refresh();
    // Reconnect, to the same room or to the one the player just moved to.
    setTimeout(connect, app.room === room ? 1000 : 0);
  });
}

// ---------- replays, played by running the rules engine here ----------

let replayTimer = 0;

function playReplay(replay: Replay): void {
  stopReplay();
  app.replaying = true;
  const savedInit = app.init;
  build({
    arenaId: replay.arena,
    specs: replay.specs,
    budget: ABILITY_BUDGET,
    costs: replay.specs.map((spec) => spec.abilities.map((ability) => abilityCost(ability).total)),
    stepsPerSecond: STEPS_PER_SECOND,
    matchSteps: MATCH_STEPS,
  });
  const state: State = createState(buildArena(replay.arena), replay.specs);
  let next = 0;
  app.route = "fight";
  refresh();
  replayTimer = window.setInterval(() => {
    while (next < replay.log.length && replay.log[next].step === state.step) {
      const entry = replay.log[next++];
      applyOrder(state, entry.seat, entry.order);
      showOrder(entry.seat, orderText(state, entry.seat, entry.order), false);
    }
    step(state);
    onSnapshot(snapshot(state));
    if (state.winner !== -1 || state.step >= replay.steps) {
      clearInterval(replayTimer);
      announce(state.winner === 2 ? "Draw" : `${replay.specs[state.winner].name} wins`);
      setTimeout(() => {
        if (!app.replaying) return;
        stopReplay();
        if (savedInit) build(app.init ?? savedInit);
        app.go("replays");
      }, 3500);
    }
  }, 1000 / STEPS_PER_SECOND);
}

function stopReplay(): void {
  clearInterval(replayTimer);
  if (!app.replaying) return;
  app.replaying = false;
  if (app.init) build(app.init);
}

// ---------- coaching, typed or spoken ----------

function pushChat(seat: number, mine: boolean, text: string, note = ""): void {
  chat[seat].push({ mine, text, note });
  // Room for two exchanges: what the coach said and what the champion answered, twice.
  if (chat[seat].length > 4) chat[seat].shift();
  renderCoach();
}

const coachInput = $<HTMLInputElement>("#coach input");

function renderCoach(coachable: number[] = [0, 1].filter((seat) => app.lobby?.you[seat] && app.lobby.seats[seat].brain === "agent")): void {
  const init = app.init;
  if (!init) return;
  const who = $<HTMLElement>("#coach .who");
  who.innerHTML = "";
  who.hidden = coachable.length < 2;
  for (const seat of coachable) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = init.specs[seat].name;
    button.className = seat === coachSeat ? "pick on" : "pick";
    button.addEventListener("click", () => {
      coachSeat = seat;
      renderCoach();
    });
    who.append(button);
  }
  const name = init.specs[coachSeat]?.name ?? "your champion";
  coachInput.placeholder = `Tell ${name} what to do`;
  const shouts = $<HTMLElement>("#coach .calls");
  shouts.innerHTML = "";
  SHOUTS.forEach((text, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "call";
    button.textContent = `${index + 1}  ${text}`;
    // A shout is a call for this moment. It does not replace the plan.
    button.addEventListener("click", () => app.send({ type: "coach", seat: coachSeat, text, now: true }));
    shouts.append(button);
  });
  // The plan: what the champion keeps doing until the coach takes a line back.
  const plan = $<HTMLElement>("#coach .plan");
  plan.innerHTML = "";
  plans[coachSeat].forEach((text, index) => {
    const line = document.createElement("div");
    line.className = "standing";
    const words = document.createElement("span");
    words.textContent = text;
    const drop = document.createElement("button");
    drop.type = "button";
    drop.className = "drop";
    drop.textContent = "×";
    drop.title = "Take this out of the plan";
    drop.addEventListener("click", () => app.send({ type: "plan", seat: coachSeat, drop: index }));
    line.append(words, drop);
    plan.append(line);
  });
  const log = $<HTMLElement>("#coach .chat");
  log.innerHTML = "";
  for (const line of chat[coachSeat]) {
    const row = document.createElement("div");
    row.className = line.mine ? "line mine" : "line";
    row.textContent = line.mine ? `You: ${line.text}` : `${name}: ${line.text}`;
    if (line.note) {
      const note = document.createElement("span");
      note.className = "filed";
      note.textContent = line.note;
      row.append(note);
    }
    log.append(row);
  }
}

function sendCoaching(): void {
  const text = coachInput.value.trim();
  if (!text) return;
  app.send({ type: "coach", seat: coachSeat, text });
  coachInput.value = "";
}

$<HTMLFormElement>("#coach form").addEventListener("submit", (event) => {
  event.preventDefault();
  sendCoaching();
});

// Keys 1 to 4 send the one-tap coaching, unless the coach is typing.
window.addEventListener("keydown", (event) => {
  const index = ["1", "2", "3", "4"].indexOf(event.key);
  if (index < 0 || coachBar.hidden || document.activeElement === coachInput) return;
  app.send({ type: "coach", seat: coachSeat, text: SHOUTS[index], now: true });
});

// ---------- drawing ----------

let lastFrame = performance.now();

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const time = now / 1000;
  const alpha = current ? Math.min(1, (now - currentAt) / stepMs) : 0;
  const init = app.init;

  if (previous && current && init && champions.length === 2) {
    const top = hud.hidden ? 90 : hud.offsetHeight + 70;
    current.c.forEach((champ, seat) => {
      const before = previous!.c[seat];
      const view = champions[seat];
      view.position.set(before.x + (champ.x - before.x) * alpha, before.y + (champ.y - before.y) * alpha, before.z + (champ.z - before.z) * alpha);
      view.model.group.position.copy(view.position);
      // Turn smoothly toward the facing direction.
      const wanted = Math.atan2(champ.fx, champ.fz);
      let turn = wanted - view.angle;
      while (turn > Math.PI) turn -= Math.PI * 2;
      while (turn < -Math.PI) turn += Math.PI * 2;
      view.angle += turn * Math.min(1, dt * 12);
      view.model.group.rotation.y = view.angle;

      view.castPulse = Math.max(0, view.castPulse - dt * 3);
      view.hitPulse = Math.max(0, view.hitPulse - dt * 4);
      const down = champ.hp <= 0;
      view.model.pose(time, dt, {
        moving: champ.mv,
        flying: champ.fly,
        down,
        castPulse: view.castPulse,
        hitPulse: view.hitPulse,
        slowed: champ.slow,
        rooted: champ.root,
        hidden: champ.hide,
        hasted: champ.fast,
        burning: champ.burn,
        silenced: champ.mute,
      });
      effects.champion(seat, { fly: champ.fly, burn: champ.burn, fast: champ.fast, hide: champ.hide, slow: champ.slow, root: champ.root, mute: champ.mute, down }, init.specs[seat].look.aura, dt);

      const head = world.toScreen(view.position.x, view.position.y + view.model.height * MODEL_SCALE + 0.5, view.position.z);
      view.tag.style.left = `${head.x}px`;
      view.tag.style.top = `${head.y}px`;
      view.tag.style.display = head.visible && app.route === "fight" ? "" : "none";
      // Keep speech on screen and clear of the top bar, even when a champion flies high.
      head.y = Math.max(head.y, top);
      head.x = Math.min(Math.max(head.x, 140), window.innerWidth - 140);
      view.bubble.style.left = `${head.x}px`;
      view.bubble.style.top = `${head.y - 44}px`;
      view.screenX = head.x;
      view.screenY = head.y;
      if (now > view.bubbleUntil) view.bubble.classList.remove("on");
    });
    // When the champions stand close on screen, lift one speech bubble above the other.
    const [first, second] = champions;
    if (Math.abs(first.screenX - second.screenX) < 280 && Math.abs(first.screenY - second.screenY) < 70) {
      const upper = first.screenY <= second.screenY ? first : second;
      upper.bubble.style.top = `${Math.min(first.screenY, second.screenY) - 44 - 70}px`;
    }
  }

  const rune = app.route === "fight" ? current?.rn : null;
  if (rune) {
    const spot = world.toScreen(rune.x, world.groundAt(rune.x, rune.z) + 4.4, rune.z);
    runeTag.textContent = rune.kind === "heal" ? "Heal +30" : "Surge: cooldowns reset";
    runeTag.dataset.kind = rune.kind;
    runeTag.style.left = `${spot.x}px`;
    runeTag.style.top = `${spot.y}px`;
    runeTag.style.display = spot.visible ? "" : "none";
  } else {
    runeTag.style.display = "none";
  }
  if (app.route === "fight" && champions.length === 2 && current) world.follow(champions[0].position, champions[1].position);
  else world.follow(null);
  world.idle(app.route !== "fight");
  effects.update(dt, alpha, time);
  world.render(dt, time);
}

// ---------- start ----------

const wanted = location.hash.replace("#", "").toUpperCase();
if (/^[A-Z0-9]{4,10}$/.test(wanted) && wanted !== store.data.homeRoom) {
  app.room = wanted;
  app.mode = wanted === "LOCAL" ? "local" : "online";
  app.route = "lobby";
  intent = "join";
}
// Following an invite link while the game is already open.
window.addEventListener("hashchange", () => {
  const code = location.hash.replace("#", "").toUpperCase();
  if (!/^[A-Z0-9]{4,10}$/.test(code) || code === app.room) return;
  app.mode = code === "LOCAL" ? "local" : "online";
  app.enterRoom(code, "join");
  app.go("lobby");
});
count.hidden = true;
connect();
refresh();
requestAnimationFrame(frame);
