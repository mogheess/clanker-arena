// Spell visuals, drawn entirely from spell data.
// A spell's `vfx` record picks what flies (form), what it leaves behind (trail), how it lands (impact)
// and how an area spell arrives. Nothing here decides anything about the fight.

import * as THREE from "three";
import type { Snapshot } from "../sim/observe";
import type { Ability, Look, Vfx } from "../sim/types";

const MAX_PARTICLES = 4000;
const ARENA_SIZE = 32;
// Every mesh is one of these shapes, scaled. They are shared and never disposed.
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UNIT_RING = new THREE.RingGeometry(0.82, 1, 48);
const THIN_RING = new THREE.RingGeometry(0.94, 1, 48);
const UNIT_DISC = new THREE.CircleGeometry(1, 40);
const SHARED = new Set<THREE.BufferGeometry>([UNIT_BOX, UNIT_RING, THIN_RING, UNIT_DISC]);
const WHITE = new THREE.Color(1, 1, 1);
const WARM = new THREE.Color(1, 0.95, 0.8);
const FROST = new THREE.Color("#8fdcff");
const rand = (spread: number) => (Math.random() - 0.5) * spread;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export class Particles {
  readonly mesh: THREE.InstancedMesh;
  private position = new Float32Array(MAX_PARTICLES * 3);
  private velocity = new Float32Array(MAX_PARTICLES * 3);
  private life = new Float32Array(MAX_PARTICLES);
  private span = new Float32Array(MAX_PARTICLES);
  private size = new Float32Array(MAX_PARTICLES);
  private gravity = new Float32Array(MAX_PARTICLES);
  private cursor = 0;

  constructor() {
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.mesh = new THREE.InstancedMesh(UNIT_BOX, material, MAX_PARTICLES);
    this.mesh.frustumCulled = false;
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.mesh.setMatrixAt(i, hidden);
      this.mesh.setColorAt(i, WHITE);
    }
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, color: THREE.Color, gravity = 0): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    const p = i * 3;
    this.position[p] = x;
    this.position[p + 1] = y;
    this.position[p + 2] = z;
    this.velocity[p] = vx;
    this.velocity[p + 1] = vy;
    this.velocity[p + 2] = vz;
    this.life[i] = life;
    this.span[i] = life;
    this.size[i] = size;
    this.gravity[i] = gravity;
    this.mesh.instanceColor!.setXYZ(i, color.r, color.g, color.b);
    this.mesh.instanceColor!.needsUpdate = true;
  }

  /** A puff of particles flying outward from a point. */
  burst(x: number, y: number, z: number, count: number, speed: number, life: number, size: number, color: THREE.Color, gravity = 0, lift = 0): void {
    for (let i = 0; i < count; i++) {
      const u = Math.random() * 2 - 1;
      const angle = Math.random() * Math.PI * 2;
      const flat = Math.sqrt(1 - u * u);
      const pace = speed * (0.35 + Math.random() * 0.65);
      this.spawn(x, y, z, Math.cos(angle) * flat * pace, u * pace + lift, Math.sin(angle) * flat * pace, life * (0.6 + Math.random() * 0.4), size * (0.6 + Math.random() * 0.6), color, gravity);
    }
  }

  /** A flat circle of particles moving outward, or inward when the speed is negative. */
  ring(x: number, y: number, z: number, count: number, radius: number, speed: number, life: number, size: number, color: THREE.Color, gravity = 0): void {
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.2;
      const pace = speed * (0.8 + Math.random() * 0.4);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      this.spawn(x + cos * radius, y + rand(0.2), z + sin * radius, cos * pace, 0, sin * pace, life * (0.7 + Math.random() * 0.3), size, color, gravity);
    }
  }

  update(dt: number): void {
    const matrices = this.mesh.instanceMatrix.array as Float32Array;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const base = i * 16;
      if (this.life[i] <= 0) {
        if (matrices[base] !== 0) matrices[base] = matrices[base + 5] = matrices[base + 10] = 0;
        continue;
      }
      this.life[i] -= dt;
      const p = i * 3;
      this.velocity[p + 1] -= this.gravity[i] * dt;
      this.position[p] += this.velocity[p] * dt;
      this.position[p + 1] += this.velocity[p + 1] * dt;
      this.position[p + 2] += this.velocity[p + 2] * dt;
      const scale = this.life[i] > 0 ? this.size[i] * (this.life[i] / this.span[i]) : 0;
      matrices[base] = matrices[base + 5] = matrices[base + 10] = scale;
      matrices[base + 12] = this.position[p];
      matrices[base + 13] = this.position[p + 1];
      matrices[base + 14] = this.position[p + 2];
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

export interface FxContext {
  abilityOf(seat: number, index: number): Ability | undefined;
  /** World position of a champion's feet (already interpolated for this frame). */
  positionOf(seat: number): THREE.Vector3;
  /** The champion's own colour (look.glow). */
  colorOf(seat: number): THREE.Color;
  /** Ground height at a point, ignoring walls. */
  groundAt(x: number, z: number): number;
  shake(amount: number): void;
  floatText(x: number, y: number, z: number, text: string, color: string): void;
}

export interface ChampionFlags {
  fly: boolean;
  burn: boolean;
  fast: boolean;
  hide: boolean;
  slow: boolean;
  root: boolean;
  mute: boolean;
  down: boolean;
}

// ---------- voxel forms ----------

/** One box of a form: position, size, and which colour it takes (0 spell colour, 1 second colour, 2 white). Forward is +z. */
type Part = [x: number, y: number, z: number, w: number, h: number, d: number, tint: 0 | 1 | 2];

const FORM_PARTS: Record<Vfx["form"], Part[]> = {
  orb: [[0, 0, 0, 0.46, 0.46, 0.46, 0], [0.3, 0.3, 0, 0.16, 0.16, 0.16, 1], [-0.3, -0.3, 0, 0.16, 0.16, 0.16, 1], [0, 0.3, -0.3, 0.16, 0.16, 0.16, 2], [0, -0.3, 0.3, 0.16, 0.16, 0.16, 2]],
  shard: [[0, 0, 0, 0.2, 0.2, 1.1, 0], [0, 0, 0.65, 0.12, 0.12, 0.4, 2], [0, 0, -0.45, 0.42, 0.08, 0.3, 1], [0, 0, -0.45, 0.08, 0.42, 0.3, 1]],
  bolt: [[0.12, 0, 0.4, 0.14, 0.14, 0.5, 2], [-0.1, 0, 0, 0.16, 0.16, 0.5, 0], [0.12, 0, -0.4, 0.14, 0.14, 0.5, 0], [0, 0, 0.72, 0.1, 0.1, 0.2, 1]],
  skull: [[0, 0.05, 0, 0.5, 0.44, 0.46, 0], [0, -0.26, 0.06, 0.34, 0.14, 0.3, 0], [-0.12, 0.08, 0.24, 0.12, 0.12, 0.04, 1], [0.12, 0.08, 0.24, 0.12, 0.12, 0.04, 1]],
  blade: [[0, 0, 0, 0.62, 0.06, 0.9, 0], [0, 0, 0.5, 0.34, 0.06, 0.3, 2], [0, 0, -0.5, 0.14, 0.1, 0.3, 1]],
  star: [[0, 0, 0, 0.9, 0.14, 0.14, 0], [0, 0, 0, 0.14, 0.9, 0.14, 0], [0, 0, 0, 0.14, 0.14, 0.9, 1], [0, 0, 0, 0.3, 0.3, 0.3, 2]],
  rock: [[0, 0, 0, 0.62, 0.56, 0.6, 0], [0.26, 0.2, 0.1, 0.3, 0.3, 0.3, 1], [-0.24, -0.18, 0.16, 0.28, 0.26, 0.3, 1], [0.05, -0.24, -0.26, 0.3, 0.24, 0.26, 0]],
  wisp: [[0, 0, 0.1, 0.26, 0.26, 0.26, 2], [0, 0, -0.18, 0.2, 0.2, 0.24, 0], [0, 0, -0.42, 0.14, 0.14, 0.2, 0], [0, 0, -0.62, 0.08, 0.08, 0.16, 1]],
  arrow: [[0, 0, 0, 0.08, 0.08, 1, 1], [0, 0, 0.56, 0.22, 0.22, 0.22, 0], [0, 0, 0.72, 0.1, 0.1, 0.14, 2], [0, 0, -0.46, 0.3, 0.05, 0.2, 0], [0, 0, -0.46, 0.05, 0.3, 0.2, 0]],
  ring: Array.from({ length: 8 }, (_, i): Part => [Math.cos((i / 8) * Math.PI * 2) * 0.36, Math.sin((i / 8) * Math.PI * 2) * 0.36, 0, 0.16, 0.16, 0.16, i % 2 ? 1 : 0]),
};
/** Forms that tumble as they fly. The rest point where they are going. */
const TUMBLING: ReadonlyArray<Vfx["form"]> = ["orb", "star", "rock"];

function block(parent: THREE.Object3D, w: number, h: number, d: number, color: THREE.ColorRepresentation, x: number, y: number, z: number, opacity = 1): THREE.Mesh {
  const mesh = new THREE.Mesh(UNIT_BOX, new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 }));
  mesh.scale.set(w, h, d);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/** A ring or disc lying on the ground. */
function flat(geometry: THREE.BufferGeometry, color: THREE.Color, opacity: number, radius: number): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.scale.setScalar(radius);
  return mesh;
}

function discard(scene: THREE.Scene, object: THREE.Object3D): void {
  scene.remove(object);
  object.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
    else mesh.material?.dispose();
    if (mesh.geometry && !SHARED.has(mesh.geometry)) mesh.geometry.dispose();
  });
}

/** Everything the visuals need to know about one spell, worked out once. */
interface Style {
  vfx: Vfx;
  color: THREE.Color;
  color2: THREE.Color;
  scale: number;
  types: Set<string>;
  /** Damage of one burn tick, so ticks can be drawn smaller than the hit that lit the fire. */
  tick: number;
  direct: number[];
}

function buildShape(style: Style, scale: number): THREE.Group {
  const group = new THREE.Group();
  const custom = style.vfx.custom;
  if (custom && custom.length > 0) {
    for (const box of custom) block(group, box.w, box.h, box.d, box.glow ? new THREE.Color(box.color).lerp(WHITE, 0.25) : box.color, box.x, box.y, box.z);
  } else {
    const tints = [style.color, style.color2, WHITE];
    for (const [x, y, z, w, h, d, tint] of FORM_PARTS[style.vfx.form]) block(group, w, h, d, tints[tint], x, y, z);
  }
  group.scale.setScalar(scale);
  return group;
}

interface Shot { group: THREE.Group; style: Style; fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; seat: number; chain: THREE.Line | null; tumble: boolean; seen: boolean }
interface ZoneFx { group: THREE.Group; fill: THREE.Mesh; edge: THREE.Mesh; prop: THREE.Object3D | null; style: Style; field: boolean; total: number; time: number; left: number; x: number; y: number; z: number; r: number; acc: number; seen: boolean }
interface WallFx { group: THREE.Group; style: Style; age: number; spots: [number, number, number][]; seen: boolean }
interface RuneFx { group: THREE.Group; shape: THREE.Group; beam: THREE.Mesh; core: THREE.Mesh; pulse: THREE.Mesh; color: THREE.Color; kind: string; x: number; y: number; z: number }
interface MinionFx { group: THREE.Group; legs: THREE.Mesh[]; bar: THREE.Mesh; style: Style; floats: boolean; fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; faceX: number; faceZ: number; stride: number; seen: boolean }

/** A small creature raised by a summon spell, built from the spell's colours. Forward is +z, feet at y = 0. */
function buildMinion(style: Style, health: number): { group: THREE.Group; legs: THREE.Mesh[]; bar: THREE.Mesh; floats: boolean } {
  const group = new THREE.Group();
  const legs: THREE.Mesh[] = [];
  // Dimmed a little, so a pack of them does not bloom into one white blob.
  const main = style.color.clone().multiplyScalar(0.8);
  const second = style.color2.clone().multiplyScalar(0.8);
  const eyes = style.color2.clone().lerp(WHITE, 0.5);
  const custom = style.vfx.custom;
  const floats = !custom?.length && (style.vfx.form === "wisp" || style.vfx.form === "orb" || style.vfx.form === "star");
  if (floats) {
    // A floating spirit: the spell's own shape, hovering.
    const shape = buildShape(style, 0.9);
    shape.position.y = 0.6;
    group.add(shape);
  } else {
    for (const side of [-1, 1]) legs.push(block(group, 0.12, 0.3, 0.12, second, side * 0.12, 0.15, 0));
    if (custom && custom.length > 0) {
      // The designer's own voxels are the body.
      const shape = buildShape(style, 0.7);
      shape.position.y = 0.62;
      group.add(shape);
    } else if (style.vfx.form === "skull") {
      // A skeleton: ribs with gaps, thin arms, a skull with lit sockets.
      block(group, 0.1, 0.3, 0.1, main, 0, 0.45, 0);
      for (const y of [0.36, 0.46, 0.56]) block(group, 0.34, 0.05, 0.18, main, 0, y, 0);
      for (const side of [-1, 1]) block(group, 0.07, 0.3, 0.07, main, side * 0.23, 0.44, 0.05);
      block(group, 0.32, 0.26, 0.3, main, 0, 0.78, 0);
      block(group, 0.2, 0.08, 0.2, main, 0, 0.63, 0.04);
      for (const side of [-1, 1]) block(group, 0.08, 0.08, 0.04, eyes, side * 0.08, 0.8, 0.16);
    } else {
      // A stocky little brute.
      block(group, 0.42, 0.34, 0.3, main, 0, 0.47, 0);
      for (const side of [-1, 1]) block(group, 0.1, 0.3, 0.12, second, side * 0.27, 0.46, 0);
      block(group, 0.32, 0.26, 0.3, main.clone().lerp(WHITE, 0.2), 0, 0.78, 0);
      for (const side of [-1, 1]) block(group, 0.08, 0.07, 0.04, eyes, side * 0.08, 0.8, 0.16);
    }
  }
  const bar = block(group, 0.5, 0.06, 0.06, new THREE.Color("#8fe07f"), 0, 1.12, 0);
  // Tougher minions are bigger: a five-health wisp is small, a forty-health golem towers.
  // Drawn large, like the champions, so a pack of them reads from the far camera.
  group.scale.setScalar(1.5 + ((clamp(health, 5, 40) - 5) / 35) * 1.1);
  return { group, legs, bar, floats };
}
interface Transient { object: THREE.Object3D; age: number; life: number; tick(progress: number, object: THREE.Object3D): void }

/** Everything that flies, lands, lingers or explodes. */
export class SpellEffects {
  readonly particles = new Particles();
  private styles = new Map<number, Style>();
  private shots = new Map<number, Shot>();
  private zones = new Map<number, ZoneFx>();
  private walls = new Map<number, WallFx>();
  private minions = new Map<number, MinionFx>();
  private rune: RuneFx | null = null;
  private transients: Transient[] = [];
  /** Leftover fractions of particles owed, so steady streams do not depend on the frame rate. */
  private owed = new Float32Array(16);
  private at = new THREE.Vector3();
  private aim = new THREE.Vector3();
  private dim = new THREE.Color();

  constructor(private scene: THREE.Scene, private context: FxContext) {
    scene.add(this.particles.mesh);
  }

  clear(): void {
    for (const shot of this.shots.values()) this.dropShot(shot);
    for (const zone of this.zones.values()) discard(this.scene, zone.group);
    for (const wall of this.walls.values()) discard(this.scene, wall.group);
    for (const minion of this.minions.values()) discard(this.scene, minion.group);
    this.minions.clear();
    for (const transient of this.transients) discard(this.scene, transient.object);
    if (this.rune) discard(this.scene, this.rune.group);
    this.shots.clear();
    this.zones.clear();
    this.walls.clear();
    this.styles.clear();
    this.transients = [];
    this.rune = null;
  }

  private style(seat: number, index: number): Style {
    const key = seat * 16 + index;
    let style = this.styles.get(key);
    if (style) return style;
    const ability = this.context.abilityOf(seat, index);
    const effects = ability ? [...ability.effects, ...(ability.then?.effects ?? [])] : [];
    const color = new THREE.Color(ability?.color ?? "#ffffff");
    let damage = 6;
    let tick = 0;
    const direct: number[] = [];
    for (const effect of effects) {
      if (effect.type === "damage" || effect.type === "drain") {
        damage = Math.max(damage, effect.amount);
        direct.push(effect.amount);
      } else if (effect.type === "burn") tick = effect.perSecond * 0.5;
    }
    style = {
      vfx: ability?.vfx ?? { form: "orb", trail: "sparks", impact: "burst", arrival: "fall", color2: "#ffffff" },
      color,
      color2: new THREE.Color(ability?.vfx?.color2 ?? ability?.color ?? "#ffffff"),
      scale: clamp(0.8 + damage / 40, 0.8, 1.6),
      types: new Set(effects.map((effect) => effect.type)),
      tick,
      direct,
    };
    this.styles.set(key, style);
    return style;
  }

  private either = (style: Style) => (Math.random() < 0.5 ? style.color : style.color2);

  /** One puff of a spell's trail at a point. */
  private trail(style: Style, x: number, y: number, z: number, spread = 0.2): void {
    const p = this.particles;
    const c = this.either(style);
    const px = x + rand(spread);
    const py = y + rand(Math.min(spread, 0.4));
    const pz = z + rand(spread);
    switch (style.vfx.trail) {
      case "sparks":
        return p.spawn(px, py, pz, rand(2.4), rand(2.4), rand(2.4), 0.3 + Math.random() * 0.2, 0.18, c, 6);
      case "flame":
        return p.spawn(px, py, pz, rand(0.8), 1.5 + Math.random() * 1.8, rand(0.8), 0.4 + Math.random() * 0.3, 0.3, c, -2);
      case "frost":
        return p.spawn(px, py, pz, rand(0.6), -0.9, rand(0.6), 0.7 + Math.random() * 0.4, 0.16, Math.random() < 0.4 ? WHITE : c, 0.5);
      case "smoke":
        return p.spawn(px, py, pz, rand(0.5), 0.6, rand(0.5), 0.9 + Math.random() * 0.5, 0.46, this.dim.copy(c).multiplyScalar(0.3));
      case "leaves":
        return p.spawn(px, py, pz, rand(3), rand(1.2), rand(3), 0.8, 0.2, c, 2);
      case "bubbles":
        return p.spawn(px, py, pz, rand(0.5), 1.2 + Math.random(), rand(0.5), 0.8, 0.14 + Math.random() * 0.16, c, -1);
      case "lightning": {
        // A short jagged crackle.
        let jx = px;
        let jy = py;
        let jz = pz;
        for (let i = 0; i < 3; i++) {
          p.spawn(jx, jy, jz, 0, 0, 0, 0.1 + Math.random() * 0.08, 0.15, i === 0 ? WHITE : c);
          jx += rand(0.5);
          jy += rand(0.5);
          jz += rand(0.5);
        }
        return;
      }
      case "stars":
        return p.spawn(px, py, pz, 0, 0, 0, 0.4 + Math.random() * 0.5, 0.2, Math.random() < 0.5 ? WHITE : c);
      case "none":
        return;
    }
  }

  private due(slot: number, perSecond: number, dt: number, most = 6): number {
    const total = this.owed[slot] + perSecond * dt;
    const whole = Math.floor(total);
    this.owed[slot] = total - whole;
    return Math.min(whole, most);
  }

  private addTransient(object: THREE.Object3D, life: number, tick: Transient["tick"]): void {
    this.scene.add(object);
    tick(0, object);
    this.transients.push({ object, age: 0, life, tick });
  }

  /** A ring on the ground racing outward (or closing in). */
  private ring(x: number, y: number, z: number, radius: number, color: THREE.Color, life = 0.45, opacity = 1, inward = false): void {
    const mesh = flat(UNIT_RING, color, opacity, 0.3);
    mesh.position.set(x, y + 0.12, z);
    this.addTransient(mesh, life, (progress) => {
      mesh.scale.setScalar(0.3 + (inward ? 1 - progress : progress) * radius * 1.25);
      (mesh.material as THREE.MeshBasicMaterial).opacity = opacity * (1 - progress);
    });
  }

  /** A bright column from the sky that thins out and fades: a lightning bolt, a pillar of light. */
  private column(x: number, y: number, z: number, width: number, color: THREE.Color, life: number): void {
    const group = new THREE.Group();
    const outer = block(group, width, 30, width, color, 0, 15, 0, 0.7);
    const core = block(group, width * 0.45, 30, width * 0.45, WHITE, 0, 15, 0, 0.95);
    for (const mesh of [outer, core]) (mesh.material as THREE.MeshBasicMaterial).blending = THREE.AdditiveBlending;
    group.position.set(x, y, z);
    this.addTransient(group, life, (progress) => {
      group.scale.set(1 - progress * 0.8, 1, 1 - progress * 0.8);
      (outer.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - progress);
      (core.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - progress);
    });
  }

  /** Spikes that shoot out of the ground, stand a moment and sink back. */
  private spikes(x: number, y: number, z: number, radius: number, style: Style): void {
    const group = new THREE.Group();
    const count = Math.round(6 + radius * 3);
    const tints = [style.color, style.color2, WHITE];
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const reach = Math.sqrt(Math.random()) * radius * 0.85;
      const height = 1.1 + Math.random() * 1.6 * (1 - reach / (radius + 1));
      const width = 0.2 + Math.random() * 0.22;
      const spike = block(group, width, height, width, tints[i % 3], Math.cos(angle) * reach, height / 2, Math.sin(angle) * reach);
      // Lean away from the centre, like a crown.
      spike.rotation.set(Math.sin(angle) * 0.25, 0, -Math.cos(angle) * 0.25);
    }
    group.position.set(x, y, z);
    this.addTransient(group, 0.75, (progress) => {
      const up = progress < 0.18 ? progress / 0.18 : progress > 0.7 ? Math.max(0, (1 - progress) / 0.3) : 1;
      group.scale.set(1, Math.max(0.02, up), 1);
    });
  }

  // ---------- projectiles ----------

  private dropShot(shot: Shot): void {
    discard(this.scene, shot.group);
    if (shot.chain) discard(this.scene, shot.chain);
  }

  private syncShots(list: Snapshot["p"]): void {
    for (const shot of this.shots.values()) shot.seen = false;
    for (const item of list) {
      let shot = this.shots.get(item.id);
      if (!shot) {
        const style = this.style(item.seat, item.a);
        const group = buildShape(style, style.scale);
        group.position.set(item.x, item.y, item.z);
        this.scene.add(group);
        let chain: THREE.Line | null = null;
        if (style.types.has("pull")) {
          // A hook stays tied to its caster.
          const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
          chain = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: style.color, transparent: true, opacity: 0.85 }));
          chain.frustumCulled = false;
          this.scene.add(chain);
        }
        const tumble = !style.vfx.custom?.length && TUMBLING.includes(style.vfx.form);
        shot = { group, style, fx: item.x, fy: item.y, fz: item.z, tx: item.x, ty: item.y, tz: item.z, seat: item.seat, chain, tumble, seen: true };
        this.shots.set(item.id, shot);
      } else {
        shot.fx = shot.tx;
        shot.fy = shot.ty;
        shot.fz = shot.tz;
        shot.tx = item.x;
        shot.ty = item.y;
        shot.tz = item.z;
        shot.seen = true;
      }
    }
    for (const [id, shot] of this.shots) {
      if (shot.seen) continue;
      this.dropShot(shot);
      this.shots.delete(id);
    }
  }

  // ---------- blasts about to land, and lingering fields ----------

  private syncZones(list: Snapshot["z"]): void {
    for (const zone of this.zones.values()) zone.seen = false;
    for (const item of list) {
      let zone = this.zones.get(item.id);
      if (!zone) {
        const style = this.style(item.seat, item.a);
        const field = item.f > 0;
        const group = new THREE.Group();
        const fill = flat(UNIT_DISC, style.color, field ? 0.2 : 0.12, item.r);
        const edge = flat(THIN_RING, field ? style.color2 : style.color, 0.9, item.r);
        edge.position.y = 0.01;
        group.add(fill, edge);
        group.position.set(item.x, item.y + 0.06, item.z);
        let prop: THREE.Object3D | null = null;
        if (!field) {
          const arrival = style.vfx.arrival;
          if (arrival === "fall") prop = buildShape(style, style.scale * 2.2);
          else if (arrival === "strike") {
            // A thin thread of light from the sky, marking where the bolt will come down.
            prop = block(group, 0.07, 30, 0.07, WHITE, 0, 15, 0, 0.8);
          } else if (arrival === "bloom") {
            prop = flat(UNIT_RING, style.color2, 0.9, 0.1);
            prop.position.y = 0.03;
          }
          if (prop && !prop.parent) group.add(prop);
        }
        this.scene.add(group);
        zone = { group, fill, edge, prop, style, field, total: Math.max(item.t, 0.05), time: item.t, left: item.f, x: item.x, y: item.y, z: item.z, r: item.r, acc: 0, seen: true };
        this.zones.set(item.id, zone);
      } else {
        zone.time = item.t;
        zone.left = item.f;
        zone.seen = true;
      }
    }
    for (const [id, zone] of this.zones) {
      if (zone.seen) continue;
      if (!zone.field && zone.time <= 0.2) this.arrive(zone);
      discard(this.scene, zone.group);
      this.zones.delete(id);
    }
  }

  /** The moment an area spell lands, in the manner of its arrival. The impact itself comes with the blast event. */
  private arrive(zone: ZoneFx): void {
    const { style, x, y, z, r } = zone;
    switch (style.vfx.arrival) {
      case "rise":
        this.spikes(x, y, z, r, style);
        this.particles.burst(x, y + 0.2, z, 30, r * 2.5, 0.6, 0.26, style.color2, 14, 5);
        break;
      case "strike":
        this.column(x, y, z, clamp(r * 0.4, 0.5, 1.4), style.color, 0.3);
        for (let i = 0; i < 26; i++) this.particles.spawn(x + rand(r), y + Math.random() * 6, z + rand(r), 0, 0, 0, 0.12 + Math.random() * 0.15, 0.22, i % 2 ? WHITE : style.color);
        break;
      case "swirl":
        this.particles.ring(x, y + 0.6, z, 60, r * 0.5, -r * 2.5, 0.25, 0.3, style.color2);
        break;
      case "bloom":
        this.ring(x, y, z, r * 1.3, style.color2, 0.6, 0.9);
        this.particles.ring(x, y + 0.25, z, 54, r * 0.3, r * 2.2, 0.6, 0.3, style.color);
        break;
      case "fall":
        break;
    }
  }

  private updateZone(zone: ZoneFx, dt: number, time: number): void {
    const { style, x, y, z, r } = zone;
    const p = this.particles;
    const fill = zone.fill.material as THREE.MeshBasicMaterial;
    if (zone.field) {
      // A lingering patch: a soft disc with slow particles all over it, fading in its last half second.
      zone.left = Math.max(0, zone.left - dt);
      const fade = Math.min(1, zone.left / 0.5);
      fill.opacity = (0.18 + Math.sin(time * 4) * 0.04) * fade;
      (zone.edge.material as THREE.MeshBasicMaterial).opacity = 0.8 * fade;
      zone.acc += (8 + r * r * 3) * fade * dt;
      for (let n = 0; zone.acc >= 1 && n < 6; n++, zone.acc -= 1) {
        const angle = Math.random() * Math.PI * 2;
        const reach = Math.sqrt(Math.random()) * r;
        this.trail(style, x + Math.cos(angle) * reach, y + 0.25, z + Math.sin(angle) * reach, 0.1);
      }
      zone.acc = Math.min(zone.acc, 1);
      return;
    }
    zone.time = Math.max(0, zone.time - dt);
    const progress = 1 - zone.time / zone.total;
    fill.opacity = 0.1 + progress * 0.4;
    switch (style.vfx.arrival) {
      case "fall": {
        // The form drops out of the sky and touches down exactly when the blast does.
        const prop = zone.prop!;
        prop.position.set((1 - progress) * 5, (1 - progress) * 22 + 0.4, (1 - progress) * -3);
        prop.rotation.set(time * 6, time * 4, 0);
        for (let i = 0; i < 3; i++) this.trail(style, x + prop.position.x, y + prop.position.y, z + prop.position.z, 0.6);
        break;
      }
      case "rise":
        // The ground cracks and glows harder and harder.
        for (let i = 0; i < 1 + Math.floor(progress * 3); i++) {
          const angle = Math.random() * Math.PI * 2;
          const reach = Math.sqrt(Math.random()) * r;
          p.spawn(x + Math.cos(angle) * reach, y + 0.1, z + Math.sin(angle) * reach, 0, 0.6 + progress * 2.5, 0, 0.35, 0.16 + progress * 0.14, this.either(style));
        }
        break;
      case "strike": {
        const thread = zone.prop as THREE.Mesh;
        thread.visible = Math.random() < 0.35 + progress * 0.6;
        thread.scale.x = thread.scale.z = 0.05 + progress * 0.1;
        if (Math.random() < 0.5) p.spawn(x + rand(r * 1.4), y + 0.3 + Math.random(), z + rand(r * 1.4), 0, 0, 0, 0.12, 0.16, Math.random() < 0.5 ? WHITE : style.color);
        break;
      }
      case "swirl":
        // Three arms of sparks orbit and tighten toward the centre.
        for (let arm = 0; arm < 3; arm++) {
          const angle = time * 7 + (arm * Math.PI * 2) / 3;
          const reach = r * (1 - progress * 0.8);
          p.spawn(x + Math.cos(angle) * reach, y + 0.3 + progress * 1.6, z + Math.sin(angle) * reach, 0, 0.8, 0, 0.45, 0.26, arm % 2 ? style.color : style.color2);
        }
        break;
      case "bloom": {
        // A ring spreads from the centre to the edge.
        zone.prop!.scale.setScalar(Math.max(0.05, progress * r));
        const angle = Math.random() * Math.PI * 2;
        p.spawn(x + Math.cos(angle) * progress * r, y + 0.2, z + Math.sin(angle) * progress * r, 0, 1.2, 0, 0.5, 0.2, this.either(style), -1);
        break;
      }
    }
  }

  // ---------- walls ----------

  private syncWalls(list: Snapshot["wl"]): void {
    for (const wall of this.walls.values()) wall.seen = false;
    for (const item of list) {
      let wall = this.walls.get(item.id);
      if (!wall) {
        const style = this.style(item.seat, item.a);
        const trail = style.vfx.trail;
        const group = new THREE.Group();
        const spots: [number, number, number][] = [];
        for (const cell of item.c) {
          const x = (cell % ARENA_SIZE) + 0.5;
          const z = Math.floor(cell / ARENA_SIZE) + 0.5;
          const ground = this.context.groundAt(x, z);
          spots.push([x, ground, z]);
          let material: THREE.Material;
          if (trail === "frost") material = new THREE.MeshBasicMaterial({ color: style.color.clone().lerp(WHITE, 0.45), transparent: true, opacity: 0.62 });
          else if (trail === "flame") material = new THREE.MeshBasicMaterial({ color: style.color });
          else {
            const base = new THREE.Color(trail === "leaves" ? 0x3f8a2a : 0x77778a).lerp(style.color, 0.35);
            material = new THREE.MeshStandardMaterial({ color: base, roughness: 0.9, emissive: style.color, emissiveIntensity: 0.12 });
          }
          const column = new THREE.Mesh(UNIT_BOX, material);
          column.scale.set(0.96, 3, 0.96);
          column.position.set(x, ground + 1.5, z);
          column.castShadow = trail !== "frost" && trail !== "flame";
          group.add(column);
          block(group, 0.5, 0.12, 0.5, style.color2, x, ground + 3.06, z);
          this.particles.burst(x, ground + 0.2, z, 10, 3, 0.5, 0.26, style.color2, 10, 3);
        }
        group.scale.y = 0.05;
        this.scene.add(group);
        wall = { group, style, age: 0, spots, seen: true };
        this.walls.set(item.id, wall);
      }
      wall.seen = true;
    }
    for (const [id, wall] of this.walls) {
      if (wall.seen) continue;
      // The wall crumbles.
      for (const [x, ground, z] of wall.spots) {
        for (let h = 0.4; h < 3; h += 0.9) this.particles.burst(x, ground + h, z, 8, 2.5, 0.8, 0.36, this.either(wall.style), 16, 1);
      }
      discard(this.scene, wall.group);
      this.walls.delete(id);
    }
  }

  // ---------- minions ----------

  private syncMinions(list: Snapshot["m"]): void {
    for (const minion of this.minions.values()) minion.seen = false;
    for (const item of list) {
      let minion = this.minions.get(item.id);
      if (!minion) {
        const style = this.style(item.seat, item.a);
        const built = buildMinion(style, this.context.abilityOf(item.seat, item.a)?.health ?? 12);
        built.group.position.set(item.x, item.y, item.z);
        this.scene.add(built.group);
        minion = { ...built, style, fx: item.x, fy: item.y, fz: item.z, tx: item.x, ty: item.y, tz: item.z, faceX: item.fx, faceZ: item.fz, stride: 0, seen: true };
        this.minions.set(item.id, minion);
      } else {
        minion.fx = minion.tx;
        minion.fy = minion.ty;
        minion.fz = minion.tz;
        minion.tx = item.x;
        minion.ty = item.y;
        minion.tz = item.z;
        minion.faceX = item.fx;
        minion.faceZ = item.fz;
        minion.seen = true;
      }
      minion.bar.scale.x = Math.max(0.02, 0.5 * item.hp);
      (minion.bar.material as THREE.MeshBasicMaterial).color.set(item.hp < 0.4 ? "#ff8f73" : "#8fe07f");
    }
    for (const [id, minion] of this.minions) {
      if (minion.seen) continue;
      discard(this.scene, minion.group);
      this.minions.delete(id);
    }
  }

  // ---------- the power rune ----------

  private syncRune(rune: Snapshot["rn"]): void {
    const current = this.rune;
    if (current && (!rune || rune.kind !== current.kind || rune.x !== current.x || rune.z !== current.z)) {
      discard(this.scene, current.group);
      this.rune = null;
    }
    if (!rune || this.rune) return;
    const heal = rune.kind === "heal";
    const color = new THREE.Color(heal ? "#3dff7f" : "#ffc81f");
    const group = new THREE.Group();
    const shape = new THREE.Group();
    if (heal) {
      // A big green cross.
      block(shape, 0.5, 2, 0.5, color, 0, 0, 0);
      block(shape, 2, 0.5, 0.5, color, 0, 0, 0);
      block(shape, 0.62, 0.62, 0.62, WHITE, 0, 0, 0);
    } else {
      // A big gold lightning bolt: three slabs in a zigzag.
      block(shape, 0.5, 0.95, 0.4, color, 0.3, 0.75, 0).rotation.z = -0.5;
      block(shape, 1.1, 0.36, 0.4, WHITE, 0, 0.1, 0);
      block(shape, 0.5, 0.95, 0.4, color, -0.3, -0.6, 0).rotation.z = -0.5;
    }
    const y = this.context.groundAt(rune.x, rune.z);
    // A tall soft beam, visible from across the island, with a brighter thread inside it.
    const glow = (width: number, opacity: number) => {
      const mesh = new THREE.Mesh(UNIT_BOX, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false }));
      mesh.scale.set(width, 16, width);
      mesh.position.y = 8;
      return mesh;
    };
    const beam = glow(1.5, 0.13);
    const core = glow(0.3, 0.4);
    // A wide ring on the ground, and a second one that keeps pulsing outward.
    const circle = flat(UNIT_RING, color, 0.9, 2.3);
    circle.position.y = 0.08;
    const disc = flat(UNIT_DISC, color, 0.16, 2.3);
    disc.position.y = 0.06;
    const pulse = flat(THIN_RING, color, 0.8, 2.3);
    pulse.position.y = 0.1;
    group.add(shape, beam, core, circle, disc, pulse);
    group.position.set(rune.x, y, rune.z);
    this.scene.add(group);
    this.rune = { group, shape, beam, core, pulse, color, kind: rune.kind, x: rune.x, y, z: rune.z };
  }

  // ---------- one-off events ----------

  /** How a blast looks when it goes off, by the spell's impact style. */
  private impact(style: Style, x: number, y: number, z: number, r: number): void {
    const p = this.particles;
    const { color, color2 } = style;
    switch (style.vfx.impact) {
      case "burst":
        p.burst(x, y + 0.4, z, 80, r * 4.5, 0.9, 0.34, color, 14, 5);
        p.burst(x, y + 0.4, z, 36, r * 2.2, 0.5, 0.5, WARM, 0, 2);
        this.ring(x, y, z, r, color);
        break;
      case "shatter":
        // Big chunks and glittering splinters thrown low and wide.
        p.burst(x, y + 0.3, z, 40, r * 5, 0.8, 0.62, color, 22, 3);
        p.burst(x, y + 0.3, z, 44, r * 3.6, 0.7, 0.26, WHITE, 22, 4);
        p.burst(x, y + 0.3, z, 24, r * 2.5, 0.9, 0.4, color2, 22, 5);
        this.ring(x, y, z, r, color2, 0.3);
        break;
      case "splash":
        // A crown of droplets thrown up, and slow ripples.
        for (let i = 0; i < 70; i++) {
          const angle = Math.random() * Math.PI * 2;
          const pace = r * 1.6 * (0.4 + Math.random() * 0.6);
          p.spawn(x, y + 0.2, z, Math.cos(angle) * pace, 5 + Math.random() * 5, Math.sin(angle) * pace, 0.9, 0.26, i % 3 ? color : color2, 16);
        }
        this.ring(x, y, z, r * 1.2, color2, 0.8, 0.7);
        this.ring(x, y, z, r * 0.7, color, 0.6, 0.7);
        break;
      case "nova":
        // Flat rings of light racing outward.
        p.ring(x, y + 0.5, z, 72, 0.3, r * 5, 0.55, 0.4, color);
        p.ring(x, y + 0.9, z, 48, 0.3, r * 3.2, 0.6, 0.3, color2);
        this.ring(x, y, z, r * 1.3, color, 0.5);
        this.ring(x, y + 0.05, z, r * 0.8, WHITE, 0.35);
        break;
      case "pillar":
        for (let i = 0; i < 80; i++) p.spawn(x + rand(r * 0.7), y + Math.random() * 1.5, z + rand(r * 0.7), rand(1), 8 + Math.random() * 10, rand(1), 0.7, 0.34, i % 3 ? color : color2);
        this.column(x, y, z, Math.max(0.5, r * 0.4), color, 0.45);
        this.ring(x, y, z, r, color2, 0.4);
        break;
      case "implode":
        // Everything rushes to the centre, then a small white pop.
        p.ring(x, y + 0.6, z, 80, r, -r * 3.2, 0.32, 0.34, color);
        p.ring(x, y + 1.2, z, 40, r * 0.8, -r * 2.6, 0.32, 0.26, color2);
        p.burst(x, y + 0.6, z, 24, 2, 0.5, 0.3, WHITE);
        this.ring(x, y, z, r, color2, 0.4, 1, true);
        break;
      case "spikes":
        this.spikes(x, y, z, r, style);
        p.burst(x, y + 0.3, z, 40, r * 3, 0.7, 0.3, color2, 18, 4);
        this.ring(x, y, z, r, color, 0.4);
        break;
    }
    this.context.shake(Math.min(0.8, 0.2 + r * 0.13));
  }

  private play(event: Snapshot["e"][number]): void {
    const p = this.particles;
    const { context } = this;
    if (event.t === "quake" || event.t === "collapse") return;
    if (event.t === "summon") {
      // The minion claws its way up: the spell's trail rising from the ground, and a ring where it stands.
      const style = this.style(event.seat, event.a);
      for (let i = 0; i < 12; i++) this.trail(style, event.x + rand(0.6), event.y + Math.random() * 1.1, event.z + rand(0.6), 0.5);
      p.burst(event.x, event.y + 0.2, event.z, 14, 2.5, 0.5, 0.2, style.color2, 0, 3);
      return this.ring(event.x, event.y, event.z, 0.9, style.color, 0.4);
    }
    if (event.t === "minion_down") {
      // It crumbles into pieces that fall.
      const style = this.style(event.seat, event.a);
      p.burst(event.x, event.y + 0.5, event.z, 22, 3, 0.7, 0.2, style.color, 12, 2);
      return p.burst(event.x, event.y + 0.5, event.z, 8, 1.5, 0.5, 0.16, style.color2, 6, 1);
    }
    if (event.t === "rune_up") {
      const color = this.dim.set(event.kind === "heal" ? "#5dff8f" : "#ffcf3a").clone();
      for (let i = 0; i < 50; i++) p.spawn(event.x + rand(1.2), event.y + Math.random() * 0.5, event.z + rand(1.2), 0, 3 + Math.random() * 6, 0, 0.8, 0.24, i % 4 ? color : WHITE);
      return this.ring(event.x, event.y, event.z, 2.4, color, 0.7);
    }
    const here = this.at.copy(context.positionOf(event.seat));
    if (event.t === "rune") {
      const color = this.dim.set(event.kind === "heal" ? "#5dff8f" : "#ffcf3a").clone();
      p.burst(event.x, event.y + 1, event.z, 70, 6, 0.8, 0.3, color, 4, 4);
      this.ring(event.x, event.y, event.z, 2, color);
      return context.floatText(here.x, here.y + 2.6, here.z, event.kind === "heal" ? "+30" : "Surge!", `#${color.getHexString()}`);
    }
    if (event.t === "reflex") {
      this.ring(here.x, here.y + 0.1, here.z, 1.5, WHITE, 0.25);
      p.ring(here.x, here.y + 1.2, here.z, 24, 0.5, 6, 0.2, 0.2, context.colorOf(event.seat));
      return context.floatText(here.x, here.y + 3.2, here.z, "Reflex!", `#${context.colorOf(event.seat).getHexString()}`);
    }
    if (event.t === "burn") return p.burst(here.x, here.y + 0.3, here.z, 10, 2, 0.6, 0.22, this.dim.set("#ff7a2a"), -3, 3);
    if (event.t === "ko") {
      p.burst(here.x, here.y + 1, here.z, 140, 8, 1.1, 0.32, context.colorOf(event.seat), 10, 4);
      p.burst(here.x, here.y + 1, here.z, 40, 4, 0.8, 0.4, WHITE, 4, 3);
      this.ring(here.x, here.y, here.z, 3, context.colorOf(event.seat), 0.6);
      return context.shake(0.8);
    }

    const style = this.style(event.t === "hit" ? event.by : event.seat, event.a);
    const { color, color2 } = style;
    switch (event.t) {
      case "cast":
        p.burst(here.x, here.y + 1.6, here.z, 16, 3, 0.4, 0.2, color);
        break;
      case "buff":
        if (event.kind === "shield") {
          p.ring(here.x, here.y + 1.1, here.z, 40, 1.1, 0.6, 0.7, 0.26, color);
          this.ring(here.x, here.y + 0.1, here.z, 1.6, color, 0.5);
        } else if (event.kind === "fly") {
          p.burst(here.x, here.y + 0.6, here.z, 50, 3, 0.8, 0.26, color, -4, 5);
          this.ring(here.x, here.y, here.z, 1.8, color2, 0.5);
        } else if (event.kind === "heal") {
          for (let i = 0; i < 36; i++) p.spawn(here.x + rand(1.4), here.y + Math.random() * 0.4, here.z + rand(1.4), 0, 1.6 + Math.random() * 1.6, 0, 1 + Math.random() * 0.4, 0.22, i % 3 ? color : WHITE, -0.5);
        } else if (event.kind === "dash") {
          p.ring(here.x, here.y + 0.2, here.z, 36, 0.4, 5, 0.4, 0.24, this.dim.copy(color2).multiplyScalar(0.6));
        } else if (event.kind === "haste") {
          for (let i = 0; i < 28; i++) p.spawn(here.x + rand(1), here.y + Math.random() * 0.3, here.z + rand(1), 0, 7 + Math.random() * 5, 0, 0.35, 0.14, i % 2 ? color : color2);
        } else {
          // Stealth: dim smoke closing in on the champion.
          for (const height of [0.4, 1.1, 1.8]) p.ring(here.x, here.y + height, here.z, 20, 1.6, -4, 0.4, 0.36, this.dim.copy(color).multiplyScalar(0.35));
        }
        break;
      case "hit": {
        const tick = style.tick > 0 && Math.abs(event.amt - style.tick) < 0.01 && !style.direct.includes(event.amt);
        p.burst(event.x, event.y, event.z, Math.round(clamp(8 + event.amt * 1.5, 8, 34)), tick ? 2.5 : 6, 0.5, 0.26, color, 8);
        if (event.amt >= 1) context.floatText(event.x, event.y + 1.4, event.z, `-${Math.round(event.amt)}`, `#${color.getHexString()}`);
        if (tick || style.types.has("burn")) p.burst(event.x, event.y - 0.3, event.z, tick ? 6 : 14, 1.5, 0.7, 0.2, color2, -3, 2.5);
        if (tick) break;
        if (style.types.has("slow")) p.burst(event.x, event.y - 0.6, event.z, 22, 2.5, 0.9, 0.2, FROST, -1.5);
        if (style.types.has("root")) {
          this.ring(event.x, event.y - 0.95, event.z, 1.3, this.dim.copy(color).multiplyScalar(0.5).clone(), 0.6, 1, true);
          p.ring(event.x, event.y - 0.8, event.z, 18, 1.2, -2, 0.5, 0.22, color2);
        }
        if (style.types.has("silence")) p.burst(event.x, event.y + 1.1, event.z, 12, 1.2, 0.6, 0.18, this.dim.set("#b06aff"));
        if (style.types.has("push")) {
          this.ring(event.x, event.y - 0.9, event.z, 1.8, color);
          context.shake(0.15);
        }
        if (style.types.has("drain")) {
          // Stolen life streams back to the caster.
          const caster = this.aim.copy(context.positionOf(event.by));
          for (let i = 0; i < 18; i++) {
            const life = 0.45 + Math.random() * 0.2;
            const sx = event.x + rand(0.6);
            const sy = event.y + rand(0.6);
            const sz = event.z + rand(0.6);
            p.spawn(sx, sy, sz, (caster.x - sx) / life, (caster.y + 1.3 - sy) / life, (caster.z - sz) / life, life, 0.22, i % 2 ? color : color2);
          }
        }
        break;
      }
      case "blast":
        this.impact(style, event.x, event.y, event.z, event.r);
        break;
      case "pulse":
        // A soft ripple each time a field touches what stands in it.
        this.ring(event.x, event.y, event.z, event.r * 0.8, color, 0.5, 0.35);
        for (let i = 0; i < 5; i++) this.trail(style, event.x + rand(event.r), event.y + 0.3, event.z + rand(event.r), 0.1);
        break;
      case "fizzle":
        p.burst(event.x, event.y, event.z, 12, 3, 0.35, 0.2, color);
        break;
      case "beam": {
        // An instant strike: a line from the caster's hand to the target, drawn in the spell's trail.
        const samples = Math.round(clamp(here.distanceTo(this.aim.set(event.x, event.y, event.z)) * 4, 12, 56));
        const jagged = style.vfx.trail === "lightning";
        let ox = 0;
        let oy = 0;
        let oz = 0;
        for (let i = 0; i <= samples; i++) {
          const t = i / samples;
          if (jagged) {
            ox = ox * 0.7 + rand(0.7);
            oy = oy * 0.7 + rand(0.7);
            oz = oz * 0.7 + rand(0.7);
          }
          const x = here.x + (event.x - here.x) * t + ox;
          const y = here.y + 1.5 + (event.y - here.y - 1.5) * t + oy;
          const z = here.z + (event.z - here.z) * t + oz;
          if (jagged || i % 2 === 0) p.spawn(x, y, z, 0, 0, 0, 0.22 + Math.random() * 0.12, jagged ? 0.3 : 0.24, jagged && i % 2 ? WHITE : color);
          this.trail(style, x, y, z, 0.2);
        }
        p.burst(event.x, event.y, event.z, 16, 3, 0.4, 0.24, color2);
        break;
      }
      case "cone": {
        // A spray fanning out from the caster toward the target.
        const dx = event.x - here.x;
        const dy = event.y - (here.y + 1.4);
        const dz = event.z - here.z;
        const reach = Math.max(2, Math.sqrt(dx * dx + dy * dy + dz * dz) + 1);
        const speed = 14;
        const rises = style.vfx.trail === "flame" ? -3 : 0;
        for (let i = 0; i < 70; i++) {
          const pace = speed * (0.55 + Math.random() * 0.45);
          const side = rand(0.9) * speed;
          p.spawn(here.x, here.y + 1.4, here.z, (dx / reach) * pace + (-dz / reach) * side, (dy / reach) * pace + rand(0.35 * speed), (dz / reach) * pace + (dx / reach) * side, reach / speed, 0.3, i % 3 ? color : color2, rises);
        }
        break;
      }
      case "blink":
        // Gone from here in a rush inward; there in a burst.
        p.ring(here.x, here.y + 1, here.z, 36, 1.4, -5, 0.28, 0.28, color);
        p.burst(event.x, event.y + 1, event.z, 40, 5, 0.5, 0.26, color2);
        this.ring(event.x, event.y, event.z, 1.6, color, 0.35);
        break;
    }
  }

  /** Called once per snapshot. */
  sync(snap: Snapshot): void {
    this.syncShots(snap.p);
    this.syncZones(snap.z);
    this.syncWalls(snap.wl);
    this.syncMinions(snap.m);
    this.syncRune(snap.rn);
    for (const event of snap.e) this.play(event);
  }

  /** Called every frame per champion: its aura and whatever its current state adds. */
  champion(seat: number, flags: ChampionFlags, aura: Look["aura"], dt: number): void {
    if (flags.down) return;
    const p = this.particles;
    const { x, y, z } = this.context.positionOf(seat);
    const base = seat * 8;
    const own = this.context.colorOf(seat);
    for (let n = this.due(base, aura === "none" ? 0 : flags.hide ? 1.5 : 9, dt, 2); n > 0; n--) {
      const ax = x + rand(1.5);
      const az = z + rand(1.5);
      if (aura === "embers") p.spawn(ax, y + Math.random() * 1.6, az, 0, 1 + Math.random(), 0, 0.9, 0.14, this.dim.set(Math.random() < 0.5 ? "#ff7a2a" : "#ffc94a"), -0.5);
      else if (aura === "snow") p.spawn(ax, y + 2.7, az, rand(0.3), -1.1, rand(0.3), 1.6, 0.12, Math.random() < 0.6 ? WHITE : FROST);
      else if (aura === "sparks") p.spawn(ax, y + 0.4 + Math.random() * 1.8, az, rand(3), rand(3), rand(3), 0.25, 0.13, Math.random() < 0.5 ? WHITE : own);
      else if (aura === "leaves") p.spawn(ax, y + 2.4, az, rand(1.6), -0.7, rand(1.6), 1.4, 0.15, this.dim.set(Math.random() < 0.5 ? "#7fbf4a" : "#d8ff6a"), 0.4);
      else if (aura === "shadow") p.spawn(ax, y + Math.random() * 0.8, az, 0, 0.5, 0, 1.2, 0.4, this.dim.set("#5a3a8a").multiplyScalar(0.5));
      else if (aura === "stars") p.spawn(ax, y + 0.3 + Math.random() * 2.3, az, 0, 0, 0, 0.5 + Math.random() * 0.5, 0.15, Math.random() < 0.5 ? WHITE : own);
    }
    if (flags.hide) return;
    for (let n = this.due(base + 1, flags.burn ? 30 : 0, dt); n > 0; n--) {
      p.spawn(x + rand(0.8), y + 0.3 + Math.random() * 1.3, z + rand(0.8), rand(0.5), 2 + Math.random() * 2, rand(0.5), 0.45, 0.24, this.dim.set(Math.random() < 0.5 ? "#ff5a1f" : "#ffc94a"), -2);
    }
    for (let n = this.due(base + 2, flags.fast ? 24 : 0, dt); n > 0; n--) p.spawn(x + rand(0.7), y + 0.2 + Math.random() * 1.5, z + rand(0.7), 0, 0, 0, 0.3, 0.14, Math.random() < 0.5 ? WHITE : own);
    for (let n = this.due(base + 3, flags.mute ? 8 : 0, dt); n > 0; n--) p.spawn(x + rand(0.7), y + 2.5, z + rand(0.7), 0, 0.5, 0, 0.6, 0.16, this.dim.set("#b06aff"));
    for (let n = this.due(base + 4, flags.fly ? 20 : 0, dt); n > 0; n--) p.spawn(x + rand(0.9), y + 0.4, z + rand(0.9), 0, -3, 0, 0.5, 0.24, own);
    for (let n = this.due(base + 5, flags.slow ? 8 : 0, dt); n > 0; n--) p.spawn(x + rand(1), y + 0.15, z + rand(1), 0, 0.3, 0, 0.7, 0.16, FROST);
    for (let n = this.due(base + 6, flags.root ? 10 : 0, dt); n > 0; n--) {
      const angle = Math.random() * Math.PI * 2;
      p.spawn(x + Math.cos(angle) * 0.7, y + 0.1, z + Math.sin(angle) * 0.7, 0, 1.4, 0, 0.5, 0.18, this.dim.set("#6b4a2a"));
    }
  }

  /** Called every frame. */
  update(dt: number, alpha: number, time: number): void {
    const many = this.shots.size > 12;
    for (const shot of this.shots.values()) {
      const x = shot.fx + (shot.tx - shot.fx) * alpha;
      const y = shot.fy + (shot.ty - shot.fy) * alpha;
      const z = shot.fz + (shot.tz - shot.fz) * alpha;
      shot.group.position.set(x, y, z);
      if (shot.tumble) shot.group.rotation.set(time * 9, time * 7, time * 5);
      else if (shot.tx !== shot.fx || shot.ty !== shot.fy || shot.tz !== shot.fz) {
        shot.group.lookAt(this.aim.set(x + shot.tx - shot.fx, y + shot.ty - shot.fy, z + shot.tz - shot.fz));
        if (shot.style.vfx.form === "ring" || shot.style.vfx.form === "blade") shot.group.rotateZ(time * 10);
      }
      for (let i = many ? 1 : 2; i > 0; i--) this.trail(shot.style, x, y, z);
      if (shot.chain) {
        const hand = this.context.positionOf(shot.seat);
        const points = shot.chain.geometry.attributes.position as THREE.BufferAttribute;
        points.setXYZ(0, hand.x, hand.y + 1.5, hand.z);
        points.setXYZ(1, x, y, z);
        points.needsUpdate = true;
      }
    }

    for (const zone of this.zones.values()) this.updateZone(zone, dt, time);

    for (const wall of this.walls.values()) {
      // Walls shoot up in a fifth of a second; burning ones keep flickering.
      wall.age += dt;
      wall.group.scale.y = Math.min(1, 0.05 + wall.age / 0.2);
      if (wall.style.vfx.trail !== "none" && Math.random() < 0.5) {
        const [x, ground, z] = wall.spots[Math.floor(Math.random() * wall.spots.length)];
        this.trail(wall.style, x, ground + 3.1, z, 0.8);
      }
    }

    for (const minion of this.minions.values()) {
      const x = minion.fx + (minion.tx - minion.fx) * alpha;
      const y = minion.fy + (minion.ty - minion.fy) * alpha;
      const z = minion.fz + (minion.tz - minion.fz) * alpha;
      const moving = Math.abs(minion.tx - minion.fx) + Math.abs(minion.tz - minion.fz) > 0.01;
      minion.stride += dt * (moving ? 14 : 0);
      // Walkers bob with their steps and swing their legs; spirits hover.
      const lift = minion.floats ? Math.sin(time * 3 + minion.stride) * 0.12 : Math.abs(Math.sin(minion.stride)) * 0.06;
      minion.group.position.set(x, y + lift, z);
      minion.group.rotation.y = Math.atan2(minion.faceX, minion.faceZ);
      minion.legs.forEach((leg, index) => (leg.rotation.x = moving ? Math.sin(minion.stride) * 0.8 * (index ? -1 : 1) : 0));
      if (minion.floats && Math.random() < 0.3) this.trail(minion.style, x, y + 0.6, z, 0.3);
    }

    if (this.rune) {
      const rune = this.rune;
      rune.shape.position.y = 2 + Math.sin(time * 2) * 0.2;
      rune.shape.rotation.y = time * 0.9;
      // The beam breathes; the thin ring keeps spreading out from the centre.
      (rune.beam.material as THREE.MeshBasicMaterial).opacity = 0.11 + 0.05 * Math.sin(time * 2.4);
      const spread = (time * 0.7) % 1;
      rune.pulse.scale.setScalar(0.4 + spread * 2.6);
      (rune.pulse.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - spread);
      if (Math.random() < 0.5) this.particles.spawn(rune.x + rand(2.6), rune.y + 0.1, rune.z + rand(2.6), 0, 2.2, 0, 1.3, 0.18, rune.color, -0.5);
    }

    this.transients = this.transients.filter((transient) => {
      transient.age += dt;
      if (transient.age >= transient.life) {
        discard(this.scene, transient.object);
        return false;
      }
      transient.tick(transient.age / transient.life, transient.object);
      return true;
    });

    this.particles.update(dt);
  }
}
