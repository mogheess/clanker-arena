// Champion models: blocky voxel figures built entirely from a champion's Look and Frame.
// The rig (legs, torso, arms, head) is always the same so the animation works for everyone;
// colours, ready-made parts and the owner's own boxes make each champion its own.

import * as THREE from "three";
import type { Frame, Look } from "../sim/types";

export interface PoseState {
  moving: boolean;
  flying: boolean;
  down: boolean;
  /** 1 right after a cast, fading to 0. */
  castPulse: number;
  /** 1 right after being hit, fading to 0. */
  hitPulse: number;
  slowed: boolean;
  rooted: boolean;
  hidden: boolean;
  hasted: boolean;
  burning: boolean;
  silenced: boolean;
}

export interface ChampionModel {
  /** Origin at the feet, facing +z. */
  group: THREE.Group;
  /** Height of the top of the model above the feet, for name labels. */
  height: number;
  pose(time: number, dt: number, state: PoseState): void;
  setShield(amount: number, color: string): void;
  /** Frees geometries and materials. */
  dispose(): void;
}

/** How each frame changes the proportions of the rig. */
const BUILD: Record<Frame, { wide: number; tall: number }> = {
  light: { wide: 0.84, tall: 0.92 },
  medium: { wide: 1, tall: 1 },
  heavy: { wide: 1.24, tall: 1.1 },
};

const BONE = 0xe9e3cf;
const STEEL = 0xcfd5e2;
const IRON = 0x8a8f9c;
const WOOD = 0x6b4a2a;
const GOLD = 0xffd24a;
const DARK = 0x1a1420;
const LEATHER = 0x7a4a26;

/** Darkens (negative) or lightens (positive) a colour. */
function shade(color: number, amount: number): number {
  const mixed = new THREE.Color(color);
  mixed.lerp(new THREE.Color(amount < 0 ? 0x000000 : 0xffffff), Math.abs(amount));
  return mixed.getHex();
}

export function makeChampion(look: Look, frame: Frame): ChampionModel {
  const { wide, tall } = BUILD[frame];
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  // One unit cube, scaled per part, so there is a single geometry to free.
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const lit = new Map<number, THREE.MeshStandardMaterial>();
  const glowing = new Map<number, THREE.MeshBasicMaterial>();
  const disposables: { dispose(): void }[] = [unit];

  const box = (parent: THREE.Object3D, w: number, h: number, d: number, color: number, x: number, y: number, z: number, glow = false): THREE.Mesh => {
    let material: THREE.Material | undefined = glow ? glowing.get(color) : lit.get(color);
    if (!material) {
      if (glow) glowing.set(color, (material = new THREE.MeshBasicMaterial({ color })) as THREE.MeshBasicMaterial);
      else lit.set(color, (material = new THREE.MeshStandardMaterial({ color, roughness: 0.85 })) as THREE.MeshStandardMaterial);
    }
    const mesh = new THREE.Mesh(unit, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    mesh.castShadow = !glow;
    mesh.receiveShadow = !glow;
    parent.add(mesh);
    return mesh;
  };
  const part = (parent: THREE.Object3D, x: number, y: number, z: number): THREE.Group => {
    const made = new THREE.Group();
    made.position.set(x, y, z);
    parent.add(made);
    return made;
  };

  const skin = new THREE.Color(look.skin).getHex();
  const primary = new THREE.Color(look.primary).getHex();
  const secondary = new THREE.Color(look.secondary).getHex();
  const glow = new THREE.Color(look.glow).getHex();

  // ---------- the rig ----------

  const legH = 0.55 * tall;
  const legW = 0.26 * wide;
  const torsoW = 0.8 * wide;
  const torsoH = 0.78 * tall;
  const torsoD = 0.46 + 0.08 * wide;
  const armW = 0.2 * wide;
  const armH = 0.64 * tall;
  const shoulderY = legH + torsoH - 0.04;
  const chestY = legH + torsoH / 2;
  const headY = legH + torsoH + 0.25;

  /** A limb hangs from a pivot so it can swing; `tip` is the boot or the hand. */
  const limb = (x: number, y: number, w: number, h: number, color: number, tip: number): THREE.Group => {
    const pivot = part(body, x, y, 0);
    box(pivot, w, h * 0.72, w, color, 0, -h * 0.36, 0);
    box(pivot, w * 1.08, h * 0.28, w * 1.08, tip, 0, -h * 0.86, 0);
    return pivot;
  };

  const legLeft = limb(-0.19 * wide, legH, legW, legH, secondary, shade(secondary, -0.35));
  const legRight = limb(0.19 * wide, legH, legW, legH, secondary, shade(secondary, -0.35));
  box(body, torsoW + 0.06, 0.22 * tall, torsoD + 0.06, shade(primary, -0.22), 0, legH + 0.07 * tall, 0); // tunic hem
  box(body, torsoW, torsoH, torsoD, primary, 0, chestY, 0);
  box(body, torsoW + 0.04, 0.1, torsoD + 0.04, shade(secondary, 0.18), 0, legH + 0.24 * tall, 0); // belt
  box(body, 0.14, 0.14, 0.04, glow, 0, chestY + 0.16 * tall, torsoD / 2 + 0.015, true); // chest gem
  const armX = torsoW / 2 + armW / 2 + 0.01;
  const armLeft = limb(-armX, shoulderY, armW, armH, primary, skin);
  const armRight = limb(armX, shoulderY, armW, armH, primary, skin);
  if (frame === "heavy") {
    // Broad shoulder plates.
    for (const side of [-1, 1]) box(body, 0.36, 0.2, torsoD + 0.12, shade(secondary, 0.25), side * armX, shoulderY + 0.06, 0);
  }

  const chest = part(body, 0, chestY, 0);
  const head = part(body, 0, headY, 0);
  const hand = part(armRight, 0.02, -armH + 0.05, 0.16);
  const back = part(body, 0, shoulderY - 0.12, -torsoD / 2 - 0.05);

  // ---------- heads ----------

  box(head, 0.48, 0.48, 0.48, look.head === "skull" ? shade(skin, 0.1) : skin, 0, 0, 0);
  const eyes = (z: number, w = 0.09, h = 0.09) => {
    for (const side of [-1, 1]) box(head, w, h, 0.03, glow, side * 0.11, 0.04, z, true);
  };
  const hair = () => {
    box(head, 0.52, 0.1, 0.52, shade(secondary, -0.15), 0, 0.27, 0);
    box(head, 0.52, 0.3, 0.08, shade(secondary, -0.15), 0, 0.12, -0.26);
  };

  switch (look.head) {
    case "bare":
      eyes(0.245);
      hair();
      break;
    case "hood":
      eyes(0.245);
      box(head, 0.6, 0.14, 0.6, secondary, 0, 0.29, -0.01);
      box(head, 0.6, 0.6, 0.1, secondary, 0, 0.02, -0.29);
      for (const side of [-1, 1]) box(head, 0.08, 0.52, 0.54, secondary, side * 0.28, 0.04, -0.02);
      box(head, 0.3, 0.16, 0.3, shade(secondary, -0.15), 0, 0.4, -0.16); // drooping tip
      box(head, 0.5, 0.06, 0.06, shade(secondary, -0.3), 0, 0.2, 0.26); // shadowed brow
      break;
    case "helm":
      eyes(0.245);
      box(head, 0.56, 0.16, 0.56, STEEL, 0, 0.26, 0);
      box(head, 0.56, 0.44, 0.08, STEEL, 0, 0.04, -0.28);
      for (const side of [-1, 1]) box(head, 0.08, 0.42, 0.5, STEEL, side * 0.28, 0.03, -0.01);
      box(head, 0.56, 0.1, 0.06, IRON, 0, 0.16, 0.27); // brow
      box(head, 0.08, 0.34, 0.06, IRON, 0, -0.06, 0.27); // nose guard
      box(head, 0.1, 0.3, 0.42, glow, 0, 0.48, -0.04, true); // plume
      break;
    case "horns":
      eyes(0.245);
      hair();
      box(head, 0.54, 0.08, 0.06, shade(secondary, 0.2), 0, 0.2, 0.25);
      for (const side of [-1, 1]) {
        box(head, 0.2, 0.16, 0.16, BONE, side * 0.32, 0.16, 0);
        box(head, 0.14, 0.34, 0.14, BONE, side * 0.42, 0.36, 0).rotation.z = -side * 0.35;
        box(head, 0.09, 0.24, 0.09, shade(BONE, 0.3), side * 0.44, 0.62, 0).rotation.z = side * 0.25;
      }
      break;
    case "crown":
      eyes(0.245);
      hair();
      box(head, 0.56, 0.12, 0.56, GOLD, 0, 0.32, 0);
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 1], [0, -1]]) box(head, 0.1, 0.18, 0.1, GOLD, x * 0.23, 0.46, z * 0.23);
      box(head, 0.12, 0.12, 0.04, glow, 0, 0.32, 0.29, true); // front gem
      break;
    case "skull":
      // Dark sockets with burning eyes, a row of teeth and a heavy jaw.
      for (const side of [-1, 1]) box(head, 0.17, 0.16, 0.02, DARK, side * 0.11, 0.05, 0.245);
      eyes(0.255, 0.11, 0.1);
      box(head, 0.06, 0.08, 0.02, DARK, 0, -0.07, 0.245); // nose hole
      for (let tooth = -2; tooth <= 2; tooth++) box(head, 0.06, 0.08, 0.03, 0xffffff, tooth * 0.08, -0.19, 0.24);
      box(head, 0.42, 0.12, 0.4, shade(skin, -0.18), 0, -0.3, 0.03);
      break;
    case "wizard":
      eyes(0.245);
      box(head, 0.98, 0.07, 0.98, secondary, 0, 0.27, 0); // brim
      box(head, 0.54, 0.09, 0.54, glow, 0, 0.35, 0, true); // band
      box(head, 0.5, 0.26, 0.5, secondary, 0, 0.52, 0);
      box(head, 0.34, 0.26, 0.34, secondary, 0, 0.77, -0.05);
      box(head, 0.18, 0.24, 0.18, shade(secondary, 0.12), 0, 1.0, -0.13);
      break;
    case "mask":
      hair();
      box(head, 0.52, 0.52, 0.05, 0xf2ecdc, 0, 0, 0.265);
      eyes(0.3, 0.12, 0.05);
      for (const side of [-1, 1]) {
        box(head, 0.1, 0.05, 0.02, glow, side * 0.15, -0.1, 0.295, true); // cheek marks
        box(head, 0.12, 0.18, 0.06, 0xf2ecdc, side * 0.2, 0.33, 0.24); // ears
      }
      break;
  }

  // ---------- weapons, held in the right hand ----------

  let orb: THREE.Group | null = null;
  switch (look.weapon) {
    case "none":
      break;
    case "staff":
      box(hand, 0.07, 1.6, 0.07, WOOD, 0, 0.15, 0);
      for (const side of [-1, 1]) box(hand, 0.06, 0.22, 0.06, shade(WOOD, 0.2), side * 0.13, 1.0, 0);
      box(hand, 0.24, 0.24, 0.24, glow, 0, 1.08, 0, true);
      break;
    case "sword":
      box(hand, 0.07, 0.26, 0.07, DARK, 0, 0, 0);
      box(hand, 0.36, 0.07, 0.1, GOLD, 0, 0.15, 0);
      box(hand, 0.13, 0.96, 0.05, STEEL, 0, 0.66, 0);
      box(hand, 0.07, 0.14, 0.05, STEEL, 0, 1.2, 0);
      box(hand, 0.03, 0.7, 0.06, glow, 0, 0.6, 0, true);
      break;
    case "axe":
      box(hand, 0.08, 1.35, 0.08, WOOD, 0, 0.25, 0);
      box(hand, 0.1, 0.46, 0.4, IRON, 0, 0.8, 0.24);
      box(hand, 0.07, 0.64, 0.1, STEEL, 0, 0.8, 0.48); // cutting edge
      box(hand, 0.08, 0.16, 0.18, IRON, 0, 0.8, -0.12);
      box(hand, 0.11, 0.08, 0.1, glow, 0, 0.8, 0.12, true);
      break;
    case "scythe":
      box(hand, 0.07, 1.95, 0.07, WOOD, 0, 0.3, 0);
      box(hand, 0.06, 0.16, 0.72, STEEL, 0, 1.22, 0.36);
      box(hand, 0.06, 0.3, 0.12, STEEL, 0, 1.04, 0.72); // hooked tip
      box(hand, 0.07, 0.04, 0.6, glow, 0, 1.13, 0.4, true);
      break;
    case "orb":
      // A floating gem with small satellites; it bobs beside the hand.
      orb = part(hand, 0.2, 0.2, 0.12);
      box(orb, 0.3, 0.3, 0.3, glow, 0, 0, 0, true).rotation.set(0.6, 0.8, 0);
      for (const [x, y, z] of [[0.3, 0.05, 0], [-0.22, 0.14, 0.2], [0, -0.1, -0.3]]) box(orb, 0.08, 0.08, 0.08, shade(glow, 0.5), x, y, z, true);
      break;
    case "bow":
      box(hand, 0.08, 0.3, 0.08, LEATHER, 0, 0.05, 0.08);
      for (const side of [-1, 1]) {
        box(hand, 0.06, 0.42, 0.06, WOOD, 0, 0.05 + side * 0.34, 0.03).rotation.x = side * 0.3;
        box(hand, 0.06, 0.3, 0.06, shade(WOOD, 0.2), 0, 0.05 + side * 0.66, -0.1).rotation.x = side * 0.55;
      }
      box(hand, 0.02, 1.5, 0.02, glow, 0, 0.05, -0.17, true); // string
      break;
    case "hammer":
      box(hand, 0.09, 1.35, 0.09, WOOD, 0, 0.25, 0);
      box(hand, 0.38, 0.38, 0.56, IRON, 0, 0.98, 0);
      for (const side of [-1, 1]) box(hand, 0.4, 0.4, 0.06, glow, 0, 0.98, side * 0.2, true);
      break;
  }

  // ---------- backs ----------

  let cape: THREE.Group | null = null;
  let halo: THREE.Group | null = null;
  switch (look.back) {
    case "none":
      break;
    case "cape":
      box(back, torsoW + 0.1, 0.14, 0.16, shade(secondary, 0.15), 0, 0.06, 0.03); // collar
      cape = part(back, 0, 0, 0);
      box(cape, torsoW + 0.04, 1.05 * tall, 0.06, secondary, 0, -0.52 * tall, -0.02);
      box(cape, torsoW + 0.04, 0.08, 0.07, glow, 0, -1.0 * tall, -0.02, true); // glowing hem
      break;
    case "banner":
      box(back, 0.06, 1.8, 0.06, WOOD, 0, 0.5, 0);
      box(back, 0.56, 0.66, 0.04, primary, 0.3, 1.02, 0);
      box(back, 0.56, 0.08, 0.05, GOLD, 0.3, 1.36, 0);
      box(back, 0.2, 0.2, 0.06, glow, 0.3, 1.0, 0, true);
      break;
    case "spikes":
      box(back, 0.14, 0.6, 0.14, BONE, 0, 0.34, 0);
      for (const side of [-1, 1]) {
        box(back, 0.12, 0.46, 0.12, BONE, side * 0.26, 0.24, 0).rotation.z = -side * 0.45;
        box(back, 0.1, 0.34, 0.1, shade(BONE, -0.15), side * 0.2, -0.22, -0.03).rotation.z = -side * 0.7;
      }
      break;
    case "quiver": {
      const quiver = part(back, 0.06, -0.05, 0);
      quiver.rotation.z = -0.5;
      box(quiver, 0.24, 0.66, 0.2, LEATHER, 0, 0, 0);
      box(quiver, 0.26, 0.08, 0.22, shade(LEATHER, 0.3), 0, 0.26, 0);
      for (const offset of [-0.07, 0, 0.07]) {
        box(quiver, 0.03, 0.34, 0.03, WOOD, offset, 0.48, 0);
        box(quiver, 0.07, 0.1, 0.07, glow, offset, 0.66, 0, true);
      }
      break;
    }
    case "halo":
      // A square ring of light turning slowly behind the head.
      halo = part(back, 0, 0.62, -0.1);
      for (const side of [-1, 1]) {
        box(halo, 0.9, 0.08, 0.05, glow, 0, side * 0.41, 0, true);
        box(halo, 0.08, 0.74, 0.05, glow, side * 0.41, 0, 0, true);
      }
      break;
  }

  // ---------- the owner's own boxes ----------

  const slots = { head, body: chest, back, weapon: hand };
  for (const piece of look.custom) {
    box(slots[piece.slot], piece.w, piece.h, piece.d, new THREE.Color(piece.color).getHex(), piece.x, piece.y, piece.z, Boolean(piece.glow));
  }

  // Measured before the wings and the shield, which are not part of the figure.
  const height = new THREE.Box3().setFromObject(group).max.y;

  // ---------- wings, shield and status marks ----------

  // Wings of light, shown whenever the champion flies. Any champion can learn a flight spell.
  const wings: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const wing = part(body, side * 0.2, shoulderY - 0.1, -torsoD / 2 - 0.1);
    box(wing, 0.95, 0.5, 0.05, glow, side * 0.55, 0.12, 0, true);
    box(wing, 0.6, 0.3, 0.05, shade(glow, 0.45), side * 0.9, -0.2, 0, true);
    wing.visible = false;
    wings.push(wing);
  }

  const shieldGeometry = new THREE.BoxGeometry(1.6 * wide, 2.5 * tall, 1.6 * wide);
  const shieldEdgeGeometry = new THREE.EdgesGeometry(shieldGeometry);
  const shieldFillMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false });
  const shieldEdgeMaterial = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 });
  const shield = part(group, 0, 1.2 * tall, 0);
  shield.add(new THREE.Mesh(shieldGeometry, shieldFillMaterial), new THREE.LineSegments(shieldEdgeGeometry, shieldEdgeMaterial));
  shield.visible = false;

  // Slowed: a frosty slab at the feet.
  const frostMaterial = new THREE.MeshBasicMaterial({ color: 0x7fd4ff, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false });
  const frost = new THREE.Mesh(unit, frostMaterial);
  frost.scale.set(1.2 * wide, 0.25, 1.2 * wide);
  frost.position.y = 0.13;
  frost.visible = false;
  group.add(frost);

  // Rooted: a ring of dark blocks gripping the ankles.
  const rootMaterial = new THREE.MeshStandardMaterial({ color: 0x3b2a1c, roughness: 1 });
  const roots = part(group, 0, 0, 0);
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    const block = new THREE.Mesh(unit, rootMaterial);
    block.scale.set(0.2, 0.28 + (i % 2) * 0.16, 0.2);
    block.position.set(Math.cos(angle) * 0.42 * wide, block.scale.y / 2, Math.sin(angle) * 0.42 * wide);
    block.rotation.y = angle;
    roots.add(block);
  }
  roots.visible = false;

  disposables.push(shieldGeometry, shieldEdgeGeometry, shieldFillMaterial, shieldEdgeMaterial, frostMaterial, rootMaterial);

  let stride = 0;
  let fall = 0;
  let lean = 0;
  let faded = false;

  return {
    group,
    height,
    pose(time, dt, state) {
      const { flying, down } = state;
      fall = Math.min(1, Math.max(0, fall + (down ? dt * 2.2 : -dt * 6)));
      lean += ((state.hasted && !down ? 0.2 : 0) - lean) * Math.min(1, dt * 8);
      body.rotation.x = -fall * 1.5 + lean;
      body.position.y = fall * 0.25;

      const walking = state.moving && !flying && !down && !state.rooted;
      stride += dt * (walking ? (state.hasted ? 15 : 11) * (state.slowed ? 0.6 : 1) : 0);
      const swing = walking ? Math.sin(stride) * 0.7 : 0;
      const dangle = flying && !down ? 0.25 : 0;
      legLeft.rotation.x = swing + dangle;
      legRight.rotation.x = -swing + dangle * 0.6;
      armLeft.rotation.x = -swing * 0.8;
      armRight.rotation.x = swing * 0.5 - state.castPulse * 1.9;
      if (!down) body.position.y += flying ? Math.sin(time * 4) * 0.12 : Math.abs(Math.sin(stride)) * 0.05;

      wings.forEach((wing, index) => {
        wing.visible = flying;
        wing.rotation.y = (index === 0 ? 1 : -1) * (0.35 + Math.sin(time * 16) * 0.45);
      });
      if (cape) cape.rotation.x = flying ? 0.6 + Math.sin(time * 9) * 0.1 : walking ? 0.38 + Math.sin(time * 7) * 0.08 : 0.08 + Math.sin(time * 1.6) * 0.04;
      if (halo) halo.rotation.z = time * 0.8;
      if (orb) {
        orb.position.y = 0.2 + Math.sin(time * 2.4) * 0.07;
        orb.rotation.y = time * 1.6;
      }

      const flash = state.hitPulse * 0.9;
      for (const material of lit.values()) material.emissive.setRGB(flash, flash * 0.5, flash * 0.4);

      // Hidden by stealth: the whole figure turns ghostly.
      if (state.hidden !== faded) {
        faded = state.hidden;
        for (const material of [...lit.values(), ...glowing.values()]) {
          material.transparent = faded;
          material.opacity = faded ? 0.3 : 1;
          material.depthWrite = !faded;
          material.needsUpdate = true;
        }
      }

      frost.visible = state.slowed;
      roots.visible = state.rooted;
      shield.rotation.y = time * 0.8;
      shield.scale.setScalar(1 + Math.sin(time * 5) * 0.03);
    },
    setShield(amount, color) {
      shield.visible = amount > 0;
      if (amount > 0) {
        shieldFillMaterial.color.set(color);
        shieldEdgeMaterial.color.set(color);
      }
    },
    dispose() {
      for (const item of disposables) item.dispose();
      for (const material of lit.values()) material.dispose();
      for (const material of glowing.values()) material.dispose();
    },
  };
}
