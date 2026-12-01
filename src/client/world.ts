// The 3D scene: night sky, a floating voxel island with scenery around the playfield, lights and camera.
// Everything here is decoration. The fight itself is decided by the server and drawn by main.ts.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import type { Arena } from "../sim/types";

export interface World {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Builds the island for an arena from scratch (also resets any collapse). */
  buildArena(arena: Arena): void;
  /** Sudden death: ring `ring` (cells whose distance to the nearest edge is `ring`) breaks off, falls and leaves lava. Animated. */
  collapse(ring: number): void;
  /** Two seconds before a collapse: make that ring visibly crack, glow or tremble. */
  quake(ring: number): void;
  /** Sets how many rings are already gone without animation (joining a match late, starting a replay). 0 restores the island. */
  setRing(count: number): void;
  /** Ground height at a point right now, ignoring spell walls: the arena height, or 0 where the ground has collapsed. */
  groundAt(x: number, z: number): number;
  shake(amount: number): void;
  /** Points the camera at the action between two points, closing in when they are near each other. Null shows the whole arena. */
  follow(a: THREE.Vector3 | null, b?: THREE.Vector3): void;
  /** Lets the camera drift slowly around the island while nothing is being fought. */
  idle(on: boolean): void;
  render(dt: number, time: number): void;
  toScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean };
}

// ---------- helpers ----------

/** Stable pseudo-random number in [0, 1) for a cell, so the island looks the same every time. */
const noise = (x: number, z: number, salt = 0) => {
  let h = (Math.imul(x + 374761393, 668265263) ^ Math.imul(z + salt * 97 + 1274126177, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** The same noise, blended between cells, for shapes that should vary slowly. */
const smooth = (x: number, z: number, salt: number) => {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const u = (x - x0) * (x - x0) * (3 - 2 * (x - x0));
  const v = (z - z0) * (z - z0) * (3 - 2 * (z - z0));
  const a = noise(x0, z0, salt);
  const b = noise(x0 + 1, z0, salt);
  const c = noise(x0, z0 + 1, salt);
  const d = noise(x0 + 1, z0 + 1, salt);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
};

const pick = (colors: number[], t: number) => colors[Math.min(colors.length - 1, Math.floor(t * colors.length))];

// ---------- themes ----------

interface Theme {
  ground: number[];
  raised: number[];
  high: number[];
  cliff: number[];
  pillar: number[];
  /** Ground right next to lava. In the bridges arena this is what makes the bridges read as stone. */
  scorched: number[];
  dirt: number[];
  deep: number[];
  rim: number[];
  stone: number[];
  trunk: number;
  leaves: number[];
  flowers: number[];
  banner: number[];
  /** Glowing cap on pillars, crystals on the rim, and the inlaid rune marks. */
  cap: number;
  crystal: number;
  rune: number;
  lava: [number, number];
  sky: [number, number, number];
  fog: number;
  mist: number;
  hemi: [number, number];
  sun: number;
  sunPower: number;
}

const THEMES: Record<string, Theme> = {
  // Lush grass, pale marble high ground, gold accents.
  temple: {
    ground: [0x4c9a58, 0x55a55f, 0x479253],
    raised: [0x8fc48a, 0x9bcd94, 0x86bb82],
    high: [0xd8d3e6, 0xcdc7de, 0xe2deee],
    cliff: [0xb3acc8, 0xa69fbd, 0xbdb7d0],
    pillar: [0x6c6985, 0x7a7794, 0x605d78],
    scorched: [0x6f7a52, 0x66704b],
    dirt: [0x7a5438, 0x6c4a31, 0x835b3d],
    deep: [0x4a4563, 0x3f3a57, 0x35304b],
    rim: [0x3f8650, 0x468e56, 0x3a7d4a],
    stone: [0xd6d0e2, 0xc6c0d6],
    trunk: 0x5a3d2c,
    leaves: [0xff9ccd, 0xffb3d9, 0xf783bd],
    flowers: [0xffe36e, 0xffffff, 0xff9ccd, 0x9be7ff],
    banner: [0xe0b23c, 0xb8405a],
    cap: 0xffd27a,
    crystal: 0x7df9ff,
    rune: 0xffd98a,
    lava: [0xe2410c, 0xff8a1f],
    sky: [0x070b2c, 0x2a2468, 0xc86a8e],
    fog: 0x4a2f6e,
    mist: 0x8a6fc0,
    hemi: [0xc4d4ff, 0x4a3a66],
    sun: 0xffe6c8,
    sunPower: 2.0,
  },
  // Dark basalt and ember tones around a bright lava river.
  bridges: {
    ground: [0x4a4552, 0x514b59, 0x443f4c],
    raised: [0x7b6e6c, 0x857774, 0x726664],
    high: [0x9a8a84, 0xa3938c],
    cliff: [0x5e5458, 0x554c50],
    pillar: [0x2b2732, 0x332e3b, 0x25212b],
    scorched: [0x8a8078, 0x7d736c, 0x948a81],
    dirt: [0x4e3530, 0x45302c, 0x573b35],
    deep: [0x2e2832, 0x27222b, 0x211c25],
    rim: [0x3d3944, 0x44404b, 0x37333e],
    stone: [0x6a6068, 0x5c535b],
    trunk: 0x2a2226,
    leaves: [],
    flowers: [0x2c2830, 0x38333c],
    banner: [0xc8452a, 0x3a3340],
    cap: 0xff8a3a,
    crystal: 0xff7a3a,
    rune: 0xffb066,
    lava: [0xe2410c, 0xff931f],
    sky: [0x08060f, 0x2a1228, 0xb8482a],
    fog: 0x3a1a22,
    mist: 0xa8482e,
    hemi: [0xffc4a0, 0x2a1c26],
    sun: 0xffd0a8,
    sunPower: 1.8,
  },
  // Soft moss and autumn trees around tall grey standing stones.
  garden: {
    ground: [0x7f9a56, 0x88a35d, 0x76914f],
    raised: [0xb9a27a, 0xc2ab82, 0xb09971],
    high: [0xcfc9bb, 0xd8d2c5],
    cliff: [0x9a927f, 0x8f8775],
    pillar: [0x8a8d98, 0x7e818c, 0x969aa5],
    scorched: [0x8c8660, 0x827c58],
    dirt: [0x6f5236, 0x62482f, 0x785a3c],
    deep: [0x47424f, 0x3d3845, 0x34303b],
    rim: [0x6f8a4c, 0x789252, 0x678146],
    stone: [0xa9acb5, 0x9a9da6],
    trunk: 0x4f3626,
    leaves: [0xe8892e, 0xd9602a, 0xf2b441],
    flowers: [0xf2b441, 0xffffff, 0xe8892e],
    banner: [0x3f8f8a, 0xd9602a],
    cap: 0x7df9ff,
    crystal: 0x9be7ff,
    rune: 0x9ff3ff,
    lava: [0xe2410c, 0xff8a1f],
    sky: [0x06122c, 0x1c3a66, 0xe0a070],
    fog: 0x35506e,
    mist: 0x7fa6c8,
    hemi: [0xd0e4ff, 0x4a4436],
    sun: 0xffdfb0,
    sunPower: 2.1,
  },
};

// ---------- building blocks ----------

interface Cube {
  /** -1 for scenery that never moves, a cell index for playfield blocks, or cells + sector for the rim. */
  owner: number;
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  color: number;
}

/** One block that can break off and fall: where it sits in its instanced mesh and where it belongs. */
interface Piece {
  glow: boolean;
  index: number;
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  spin: number;
}

interface Faller {
  owner: number;
  /** Playfield cell that turns to lava once the blocks are gone, or -1 for the rim. */
  cell: number;
  t: number;
  lit: boolean;
  outX: number;
  outZ: number;
}

const SECTORS = 16;
const RIM_REACH = 7;
const FALL_SECONDS = 1.3;
const QUAKE_SECONDS = 2;
const WATER_BLOCKS = 18;
const LOOK = new THREE.Vector3(0, 0.55, 0.835).normalize();

/** A soft round blob, used for the moon's halo and the mist below the island. */
function blobTexture(patchy: boolean): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d")!;
  const blob = (x: number, y: number, radius: number, alpha: number) => {
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(255,255,255,${alpha})`);
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 256, 256);
  };
  if (!patchy) blob(128, 128, 128, 1);
  else {
    for (let i = 0; i < 46; i++) {
      const angle = noise(i, 3, 41) * Math.PI * 2;
      const reach = noise(i, 5, 42) * 96;
      blob(128 + Math.cos(angle) * reach, 128 + Math.sin(angle) * reach, 16 + noise(i, 7, 43) * 30, 0.5);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createWorld(canvas: HTMLCanvasElement): World {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x4a2f6e, 90, 300);

  const target = new THREE.Vector3(16, 1.5, 16.5);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 800);
  camera.position.copy(target).addScaledVector(LOOK, 52);
  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(target);
  controls.enableDamping = true;
  controls.maxPolarAngle = 1.4;
  controls.minDistance = 16;
  controls.maxDistance = 120;
  controls.enablePan = false;

  const hemi = new THREE.HemisphereLight(0xc4d4ff, 0x4a3a66, 1.15);
  const sun = new THREE.DirectionalLight(0xffe6c8, 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -30;
  sun.shadow.camera.right = 30;
  sun.shadow.camera.top = 30;
  sun.shadow.camera.bottom = -30;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 130;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.03;
  scene.add(hemi, sun, sun.target);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  // Only colours brighter than white bloom, so lit ground stays crisp and glowing blocks glow.
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.6, 0.92));
  composer.addPass(new OutputPass());

  // ----- sky: gradient dome, stars, two moons, drifting clouds, mist below -----

  const skyUniforms = {
    top: { value: new THREE.Color() },
    mid: { value: new THREE.Color() },
    horizon: { value: new THREE.Color() },
    below: { value: new THREE.Color() },
  };
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(400, 32, 20),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: "varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; uniform vec3 below; varying vec3 vDir;
        void main() {
          float h = normalize(vDir).y;
          vec3 color = mix(horizon, mid, smoothstep(-0.02, 0.32, h));
          color = mix(color, top, smoothstep(0.28, 0.85, h));
          color = mix(color, below, smoothstep(0.0, -0.35, h));
          gl_FragColor = vec4(color, 1.0);
        }`,
    }),
  );
  scene.add(dome);

  const starPositions = new Float32Array(700 * 3);
  for (let i = 0; i < 700; i++) {
    const up = noise(i, 1, 51) * 0.95 - 0.05;
    const angle = noise(i, 2, 52) * Math.PI * 2;
    const flat = Math.sqrt(1 - up * up);
    starPositions.set([Math.cos(angle) * flat * 380 + 16, up * 380, Math.sin(angle) * flat * 380 + 16], i * 3);
  }
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
  const stars = new THREE.Points(
    starGeometry,
    new THREE.PointsMaterial({ color: 0xffffff, size: 1.8, sizeAttenuation: false, transparent: true, opacity: 0.85, depthWrite: false, fog: false }),
  );
  scene.add(stars);

  const haloTexture = blobTexture(false);
  const addMoon = (x: number, y: number, z: number, radius: number, color: number, halo: number) => {
    const moon = new THREE.Mesh(new THREE.IcosahedronGeometry(radius, 1), new THREE.MeshBasicMaterial({ color, fog: false }));
    (moon.material as THREE.MeshBasicMaterial).color.multiplyScalar(1.25);
    moon.position.set(x, y, z);
    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: haloTexture, color, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }),
    );
    glow.scale.setScalar(halo);
    moon.add(glow);
    scene.add(moon);
  };
  addMoon(-120, 150, -290, 26, 0xfff1d6, 190);
  addMoon(170, 95, -260, 9, 0xa8d8ff, 70);

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const matrix = new THREE.Matrix4();
  const paint = new THREE.Color();

  // Voxel clouds, far behind and beside the island, drifting sideways.
  const cloudParts: { cloud: number; dx: number; dy: number; dz: number; sx: number; sy: number; sz: number }[] = [];
  const clouds: { x: number; y: number; z: number; speed: number }[] = [];
  for (let i = 0; i < 16; i++) {
    clouds.push({ x: noise(i, 1, 61) * 400, y: -14 + noise(i, 2, 62) * 62, z: -60 - noise(i, 3, 63) * 150, speed: 0.6 + noise(i, 4, 64) * 1.2 });
    const lumps = 4 + Math.floor(noise(i, 5, 65) * 4);
    for (let k = 0; k < lumps; k++) {
      cloudParts.push({
        cloud: i,
        dx: (k - lumps / 2) * 5 + noise(i, k, 66) * 3,
        dy: noise(i, k, 67) * 2.4,
        dz: (noise(i, k, 68) - 0.5) * 6,
        sx: 7 + noise(i, k, 69) * 6,
        sy: 2.2 + noise(i, k, 70) * 2.4,
        sz: 5 + noise(i, k, 71) * 5,
      });
    }
  }
  const cloudMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false, fog: false });
  const cloudMesh = new THREE.InstancedMesh(unitBox, cloudMaterial, cloudParts.length);
  cloudMesh.frustumCulled = false;
  scene.add(cloudMesh);

  // A sea of mist far below: two slowly turning layers.
  const mistMaterials = [blobTexture(false), blobTexture(true)].map(
    (map, layer) => new THREE.MeshBasicMaterial({ map, transparent: true, opacity: layer ? 0.5 : 0.75, depthWrite: false, fog: false }),
  );
  const mists = mistMaterials.map((material, layer) => {
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(layer ? 230 : 330, 48), material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(16, layer ? -26 : -34, 16);
    scene.add(mesh);
    return mesh;
  });

  // Drifting motes of light around the island.
  const moteCount = 320;
  const motePositions = new Float32Array(moteCount * 3);
  for (let i = 0; i < moteCount; i++) motePositions.set([-22 + Math.random() * 76, -8 + Math.random() * 34, -22 + Math.random() * 76], i * 3);
  const moteGeometry = new THREE.BufferGeometry();
  moteGeometry.setAttribute("position", new THREE.BufferAttribute(motePositions, 3));
  const moteMaterial = new THREE.PointsMaterial({ color: 0xffd9a0, size: 0.17, transparent: true, opacity: 0.8, depthWrite: false });
  scene.add(new THREE.Points(moteGeometry, moteMaterial));

  // ----- the island -----

  const solidMaterial = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  const glowMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const lavaMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const warnMaterial = new THREE.MeshBasicMaterial({ color: 0xff3a14, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
  warnMaterial.color.multiplyScalar(2);
  const waterMaterial = new THREE.MeshBasicMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.7, depthWrite: false });
  const lavaCool = new THREE.Color();
  const lavaHot = new THREE.Color();

  const arenaGroup = new THREE.Group();
  scene.add(arenaGroup);

  let arena: Arena | null = null;
  let solidMesh: THREE.InstancedMesh | null = null;
  let glowMesh: THREE.InstancedMesh | null = null;
  let lavaMesh: THREE.InstancedMesh | null = null;
  let warnMesh: THREE.InstancedMesh | null = null;
  let waterMesh: THREE.InstancedMesh | null = null;
  let owners: Piece[][] = [];
  let gone = new Uint8Array(0);
  let rimGone = false;
  let fallers: Faller[] = [];
  let warnRing = -1;
  let warnTime = 0;
  let braziers: THREE.PointLight[] = [];
  let waterfalls: { x: number; z: number }[] = [];
  let fittedSize = 0;

  const ringOf = (cell: number, size: number) => {
    const x = cell % size;
    const z = (cell - x) / size;
    return Math.min(x, z, size - 1 - x, size - 1 - z);
  };

  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const euler = new THREE.Euler();

  /** Moves one block away from where it belongs. A scale of 0 hides it. */
  function write(piece: Piece, dx: number, dy: number, dz: number, tumble: number, size: number): void {
    const mesh = piece.glow ? glowMesh : solidMesh;
    if (!mesh) return;
    position.set(piece.x + dx, piece.y + dy, piece.z + dz);
    euler.set(tumble * piece.spin, tumble * 0.3, tumble * (1 - piece.spin));
    turn.setFromEuler(euler);
    scale.set(piece.sx * size, piece.sy * size, piece.sz * size);
    mesh.setMatrixAt(piece.index, matrix.compose(position, turn, scale));
    mesh.instanceMatrix.needsUpdate = true;
  }

  function setLava(cell: number, on: boolean): void {
    if (!lavaMesh || !arena) return;
    const x = cell % arena.size;
    const z = (cell - x) / arena.size;
    matrix.makeScale(on ? 1 : 0, on ? 0.9 : 0, on ? 1 : 0);
    matrix.setPosition(x + 0.5, -0.55, z + 0.5);
    lavaMesh.setMatrixAt(cell, matrix);
    lavaMesh.instanceMatrix.needsUpdate = true;
  }

  function setRimGone(value: boolean): void {
    rimGone = value;
    for (const light of braziers) light.visible = !value;
    if (waterMesh) waterMesh.visible = !value;
  }

  function buildInstanced(cubes: Cube[], material: THREE.Material, glow: boolean): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(unitBox, material, Math.max(1, cubes.length));
    mesh.count = cubes.length;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cubes.forEach((cube, index) => {
      matrix.makeScale(cube.sx, cube.sy, cube.sz);
      matrix.setPosition(cube.x, cube.y, cube.z);
      mesh.setMatrixAt(index, matrix);
      mesh.setColorAt(index, paint.setHex(cube.color));
      if (cube.owner >= 0) {
        owners[cube.owner].push({ glow, index, x: cube.x, y: cube.y, z: cube.z, sx: cube.sx, sy: cube.sy, sz: cube.sz, spin: noise(index, cube.owner, 81) });
      }
    });
    mesh.frustumCulled = false;
    mesh.castShadow = !glow;
    mesh.receiveShadow = !glow;
    arenaGroup.add(mesh);
    return mesh;
  }

  function buildArena(next: Arena): void {
    for (const child of [...arenaGroup.children]) if (child instanceof THREE.InstancedMesh) child.dispose();
    arenaGroup.clear();
    arena = next;
    const theme = THEMES[next.id] ?? THEMES.temple;
    const { size, heights, lava } = next;
    const cells = size * size;
    const center = (size - 1) / 2;
    owners = Array.from({ length: cells + SECTORS }, () => []);
    gone = new Uint8Array(cells);
    fallers = [];
    warnRing = -1;
    warnTime = 0;
    braziers = [];
    waterfalls = [];

    // Colours of sky, fog and light follow the arena's theme.
    skyUniforms.top.value.setHex(theme.sky[0]);
    skyUniforms.mid.value.setHex(theme.sky[1]);
    skyUniforms.horizon.value.setHex(theme.sky[2]);
    skyUniforms.below.value.setHex(theme.fog);
    (scene.fog as THREE.Fog).color.setHex(theme.fog);
    hemi.color.setHex(theme.hemi[0]);
    hemi.groundColor.setHex(theme.hemi[1]);
    sun.color.setHex(theme.sun);
    sun.intensity = theme.sunPower;
    sun.position.set(center + 20, 44, center - 14);
    sun.target.position.set(center, 0, center);
    cloudMaterial.color.setHex(theme.sky[2]).lerp(paint.setHex(0xffffff), 0.45);
    for (const material of mistMaterials) material.color.setHex(theme.mist);
    moteMaterial.color.setHex(theme.rune);
    lavaCool.setHex(theme.lava[0]).multiplyScalar(1.25);
    lavaHot.setHex(theme.lava[1]).multiplyScalar(1.7);
    // Re-frame the camera only when the playfield changes size, so a rebuilt arena keeps the player's view.
    if (fittedSize !== size) {
      fittedSize = size;
      target.set(center + 0.5, 1.5, center + 1);
      controls.target.copy(target);
      resize();
    }

    const solid: Cube[] = [];
    const glow: Cube[] = [];
    const put = (list: Cube[], owner: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number) =>
      list.push({ owner, x, y, z, sx, sy, sz, color });
    const isLava = (x: number, z: number) => x >= 0 && z >= 0 && x < size && z < size && lava[x + z * size] === 1;

    // The playfield: one column of blocks per cell, kept calm so champions and spells stand out.
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        const cell = x + z * size;
        const height = heights[cell];
        const tint = noise(x, z);
        const hot = isLava(x + 1, z) || isLava(x - 1, z) || isLava(x, z + 1) || isLava(x, z - 1);
        for (let y = 0; y < height; y++) {
          const top = y === height - 1;
          let color: number;
          if (height >= 4) color = pick(theme.pillar, noise(x, z, y + 3));
          else if (!top) color = pick(height === 3 ? theme.cliff : theme.dirt, noise(x, z, y + 1));
          else if (height === 3) color = pick(theme.high, tint);
          else if (height === 2) color = pick(theme.raised, tint);
          else color = pick(hot ? theme.scorched : theme.ground, tint);
          put(solid, cell, x + 0.5, y + 0.5, z + 0.5, 1, 1, 1, color);
        }
        if (height >= 4) {
          // A glowing cap on every pillar.
          put(glow, cell, x + 0.5, height + 0.3, z + 0.5, 0.3, 0.6, 0.3, theme.cap);
        } else if (!lava[cell] && height <= 2 && !hot && noise(x, z, 9) < 0.07) {
          // Small flowers or pebbles on open ground.
          put(solid, cell, x + 0.25 + noise(x, z, 5) * 0.5, height + 0.08, z + 0.25 + noise(x, z, 6) * 0.5, 0.16, 0.16, 0.16, pick(theme.flowers, noise(x, z, 7)));
        }
        // Ragged underside. The first layer breaks away with the cell; the rest stays under the lava.
        const falloff = Math.max(0, 1 - Math.hypot(x - center, z - center) / (size * 0.62));
        const depth = 2 + Math.floor(falloff * falloff * 11 + noise(x, z, 2) * 2);
        if (!lava[cell]) put(solid, cell, x + 0.5, -0.5, z + 0.5, 1, 1, 1, pick(theme.dirt, noise(x, z, 21)));
        for (let y = 2; y <= depth; y++) put(solid, -1, x + 0.5, -y + 0.5, z + 0.5, 1, 1, 1, pick(y < 4 ? theme.dirt : theme.deep, noise(x, z, y + 20)));
      }
    }

    // Inlaid marks where power runes appear.
    for (const [rx, rz] of next.runeSpots) {
      const cell = Math.min(size - 1, Math.floor(rx)) + Math.min(size - 1, Math.floor(rz)) * size;
      const y = heights[cell] + 0.03;
      put(glow, cell, rx, y, rz, 0.34, 0.05, 0.34, theme.rune);
      for (let k = 0; k < 8; k++) {
        const angle = (k / 8) * Math.PI * 2;
        put(glow, cell, rx + Math.cos(angle) * 0.95, y, rz + Math.sin(angle) * 0.95, 0.2, 0.05, 0.2, theme.rune);
      }
    }

    // ----- scenery on the rim of land around the playfield -----

    const rim = (x: number, z: number) => cells + (Math.floor(((Math.atan2(z - center, x - center) + Math.PI) / (Math.PI * 2)) * SECTORS) % SECTORS);
    const streamZ = [9, size - 10];
    const reserved = (x: number, z: number) =>
      (z === streamZ[0] && x < 0) ||
      (z === streamZ[1] && x >= size) ||
      (Math.abs(x - center) < 4.5 && (z === -3 || z === size + 2)) ||
      ((x === -2 || x === size + 1) && (z === -2 || z === size + 1));
    const streamEnd = [0, size - 1];

    const tree = (owner: number, x: number, base: number, z: number) => {
      const tall = 2 + Math.floor(noise(x, z, 32) * 2);
      for (let y = 0; y < tall; y++) put(solid, owner, x + 0.5, base + y + 0.5, z + 0.5, 0.45, 1, 0.45, theme.trunk);
      if (theme.leaves.length === 0) {
        // Burnt trees: bare branches.
        put(solid, owner, x + 0.85, base + tall - 0.3, z + 0.5, 0.7, 0.18, 0.18, theme.trunk);
        put(solid, owner, x + 0.2, base + tall + 0.2, z + 0.5, 0.18, 0.8, 0.18, theme.trunk);
        return;
      }
      [2.7, 2.1, 1.2].forEach((spread, layer) => {
        put(solid, owner, x + 0.5, base + tall + 0.4 + layer * 0.85, z + 0.5, spread, 0.9, spread, pick(theme.leaves, noise(x, z, 33 + layer)));
      });
    };
    const column = (owner: number, x: number, base: number, z: number) => {
      const drums = 1 + Math.floor(noise(x, z, 34) * 3);
      for (let y = 0; y < drums; y++) put(solid, owner, x + 0.5, base + y + 0.5, z + 0.5, 0.8, 1, 0.8, pick(theme.stone, noise(x, z, 35 + y)));
      if (drums === 3) put(solid, owner, x + 0.5, base + 3.15, z + 0.5, 1.1, 0.3, 1.1, theme.stone[0]);
    };
    const crystal = (owner: number, x: number, base: number, z: number) => {
      put(glow, owner, x + 0.5, base + 0.65, z + 0.5, 0.34, 1.3, 0.34, theme.crystal);
      put(glow, owner, x + 0.82, base + 0.4, z + 0.4, 0.24, 0.8, 0.24, theme.crystal);
      put(glow, owner, x + 0.25, base + 0.3, z + 0.7, 0.2, 0.6, 0.2, theme.crystal);
    };

    for (let z = -RIM_REACH; z < size + RIM_REACH; z++) {
      for (let x = -RIM_REACH; x < size + RIM_REACH; x++) {
        if (x >= 0 && z >= 0 && x < size && z < size) continue;
        const outX = x < 0 ? -x : x > size - 1 ? x - (size - 1) : 0;
        const outZ = z < 0 ? -z : z > size - 1 ? z - (size - 1) : 0;
        const out = Math.hypot(outX, outZ);
        const width = 3 + smooth(x / 6, z / 6, 11) * 3.2;
        if (out > width) continue;
        const owner = rim(x, z);
        const kept = reserved(x, z);
        const base = !kept && out >= 2 && smooth(x / 4, z / 4, 12) > 0.72 ? 2 : 1;
        for (let y = 0; y < base; y++) put(solid, owner, x + 0.5, y + 0.5, z + 0.5, 1, 1, 1, y === base - 1 ? pick(theme.rim, noise(x, z)) : pick(theme.dirt, noise(x, z, 1)));
        const depth = 1 + Math.floor((width - out) * 1.1 + noise(x, z, 2) * 2);
        for (let y = 1; y <= depth; y++) put(solid, owner, x + 0.5, -y + 0.5, z + 0.5, 1, 1, 1, pick(y < 3 ? theme.dirt : theme.deep, noise(x, z, y + 20)));

        if (z === streamZ[0] && x < 0) {
          // A stream running to the western edge.
          put(glow, owner, x + 0.5, 1.03, z + 0.5, 1, 0.06, 0.7, 0x3f9fd6);
          streamEnd[0] = Math.min(streamEnd[0], x);
        } else if (z === streamZ[1] && x >= size) {
          put(glow, owner, x + 0.5, 1.03, z + 0.5, 1, 0.06, 0.7, 0x3f9fd6);
          streamEnd[1] = Math.max(streamEnd[1], x);
        }
        if (kept) continue;
        const roll = noise(x, z, 31);
        if (out >= 2 && roll < 0.085) tree(owner, x, base, z);
        else if (roll < 0.115) column(owner, x, base, z);
        else if (roll < 0.14) crystal(owner, x, base, z);
      }
    }

    // Ruined arches with banners at the north and south ends.
    for (const z of [-3, size + 2]) {
      const owner = rim(Math.round(center), z);
      for (const side of [-1, 1]) {
        for (let y = 0; y < 5; y++) put(solid, owner, center + 0.5 + side * 3, 1.5 + y, z + 0.5, 0.9, 1, 0.9, pick(theme.stone, noise(side, y, 36)));
        put(solid, owner, center + 0.5 + side * 1.5, 4.9, z + 0.5, 0.9, 2, 0.08, theme.banner[side < 0 ? 0 : 1]);
      }
      put(solid, owner, center + 0.5, 6.4, z + 0.5, 7.4, 0.8, 1.1, theme.stone[0]);
      put(glow, owner, center + 0.5, 6.4, z + 0.5 + (z < 0 ? 0.56 : -0.56), 0.6, 0.6, 0.1, theme.cap);
    }

    // Braziers on the four corners, each with a flickering light.
    for (const [x, z] of [[-2, -2], [size + 1, -2], [-2, size + 1], [size + 1, size + 1]]) {
      const owner = rim(x, z);
      put(solid, owner, x + 0.5, 1.5, z + 0.5, 0.7, 1, 0.7, theme.stone[1]);
      put(solid, owner, x + 0.5, 2.15, z + 0.5, 1.1, 0.3, 1.1, theme.pillar[0]);
      put(glow, owner, x + 0.5, 2.6, z + 0.5, 0.5, 0.6, 0.5, 0xffa040);
      const light = new THREE.PointLight(0xffa24a, 45, 15, 2);
      light.position.set(x + 0.5, 3.4, z + 0.5);
      arenaGroup.add(light);
      braziers.push(light);
    }

    // Small islands drifting in the distance, each with a tree.
    const islets = [[-24, 4, -8, 3], [60, 8, 2, 4], [64, -3, 38, 3], [-22, -4, 44, 4], [10, 12, -30, 3], [42, 5, -26, 2], [-32, 9, 20, 2], [24, -7, 66, 3]];
    islets.forEach(([ix, iy, iz, radius], which) => {
      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const distance = Math.hypot(dx, dz);
          if (distance > radius + 0.3) continue;
          put(solid, -1, ix + dx, iy, iz + dz, 1, 1, 1, pick(theme.rim, noise(dx, dz, which)));
          const depth = Math.floor((radius - distance) * 1.4 + noise(dx, dz, which + 30) * 1.5);
          for (let y = 1; y <= depth; y++) put(solid, -1, ix + dx, iy - y, iz + dz, 1, 1, 1, pick(y < 2 ? theme.dirt : theme.deep, noise(dx, dz, y)));
        }
      }
      tree(-1, ix - 0.5, iy + 0.5, iz - 0.5);
    });

    solidMesh = buildInstanced(solid, solidMaterial, false);
    glowMesh = buildInstanced(glow, glowMaterial, true);

    // Lava: one slab per playfield cell, shown where the arena has lava and wherever the ground has fallen.
    lavaMesh = new THREE.InstancedMesh(unitBox, lavaMaterial, cells);
    lavaMesh.frustumCulled = false;
    lavaMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let cell = 0; cell < cells; cell++) {
      setLava(cell, lava[cell] === 1);
      // Dark crust drifting on bright melt, so a wide lake of it still reads as lava.
      const heat = noise(cell % size, Math.floor(cell / size), 8);
      lavaMesh.setColorAt(cell, paint.setScalar(heat < 0.34 ? 0.16 + heat * 0.5 : 0.55 + heat * 0.5));
    }
    arenaGroup.add(lavaMesh);

    // Warm light over the biggest lava areas. Long ones, like a river, get a light per third.
    const seen = new Uint8Array(cells);
    const pools: number[][] = [];
    for (let start = 0; start < cells; start++) {
      if (!lava[start] || seen[start]) continue;
      const pool: number[] = [];
      const queue = [start];
      seen[start] = 1;
      while (queue.length > 0) {
        const cell = queue.pop()!;
        pool.push(cell);
        const x = cell % size;
        const z = (cell - x) / size;
        for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
          if (isLava(nx, nz) && !seen[nx + nz * size]) {
            seen[nx + nz * size] = 1;
            queue.push(nx + nz * size);
          }
        }
      }
      pools.push(pool);
    }
    pools.sort((a, b) => b.length - a.length);
    let lavaLights = 0;
    for (const pool of pools) {
      const parts = pool.length > 60 ? 3 : 1;
      const sorted = [...pool].sort((a, b) => Math.floor(a / size) - Math.floor(b / size));
      for (let part = 0; part < parts && lavaLights < 4; part++) {
        const slice = sorted.slice(Math.floor((part * sorted.length) / parts), Math.floor(((part + 1) * sorted.length) / parts));
        const light = new THREE.PointLight(theme.lava[0], 55, 12, 2);
        light.position.set(
          slice.reduce((sum, cell) => sum + (cell % size) + 0.5, 0) / slice.length,
          1.7,
          slice.reduce((sum, cell) => sum + Math.floor(cell / size) + 0.5, 0) / slice.length,
        );
        arenaGroup.add(light);
        lavaLights += 1;
      }
    }

    // Red slabs that flash on a ring just before it breaks off.
    warnMesh = new THREE.InstancedMesh(unitBox, warnMaterial, size * 4);
    warnMesh.count = 0;
    warnMesh.frustumCulled = false;
    arenaGroup.add(warnMesh);

    // Waterfalls pouring off the rim where the two streams end.
    waterfalls = [
      { x: streamEnd[0] - 0.1, z: streamZ[0] + 0.5 },
      { x: streamEnd[1] + 1.1, z: streamZ[1] + 0.5 },
    ];
    waterMesh = new THREE.InstancedMesh(unitBox, waterMaterial, waterfalls.length * WATER_BLOCKS);
    waterMesh.frustumCulled = false;
    waterMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    arenaGroup.add(waterMesh);
    setRimGone(false);
  }

  // ----- sudden death -----

  function startFall(owner: number, cell: number, delay: number, x: number, z: number): void {
    if (!arena) return;
    const center = (arena.size - 1) / 2;
    const reach = Math.hypot(x - center, z - center) || 1;
    fallers.push({ owner, cell, t: -delay, lit: false, outX: (x - center) / reach, outZ: (z - center) / reach });
  }

  function collapse(ring: number): void {
    if (!arena) return;
    const { size } = arena;
    warnRing = -1;
    warnTime = 0;
    if (warnMesh) warnMesh.count = 0;
    for (let cell = 0; cell < size * size; cell++) {
      if (gone[cell] || ringOf(cell, size) !== ring) continue;
      gone[cell] = 1;
      const x = cell % size;
      const z = (cell - x) / size;
      startFall(cell, cell, noise(x, z, 91) * 0.3, x, z);
    }
    if (ring === 0 && !rimGone) {
      // The scenery around the playfield goes first, sector by sector.
      setRimGone(true);
      const center = (size - 1) / 2;
      for (let sector = 0; sector < SECTORS; sector++) {
        const angle = ((sector + 0.5) / SECTORS) * Math.PI * 2 - Math.PI;
        startFall(size * size + sector, -1, noise(sector, 1, 92) * 0.4, center + Math.cos(angle) * 10, center + Math.sin(angle) * 10);
      }
    }
  }

  function quake(ring: number): void {
    if (!arena || !warnMesh) return;
    const { size, heights } = arena;
    warnRing = ring;
    warnTime = QUAKE_SECONDS;
    let count = 0;
    for (let cell = 0; cell < size * size; cell++) {
      if (gone[cell] || ringOf(cell, size) !== ring) continue;
      const x = cell % size;
      matrix.makeScale(1.02, 0.08, 1.02);
      matrix.setPosition(x + 0.5, heights[cell] + 0.05, (cell - x) / size + 0.5);
      warnMesh.setMatrixAt(count++, matrix);
    }
    warnMesh.count = count;
    warnMesh.instanceMatrix.needsUpdate = true;
  }

  function setRing(count: number): void {
    if (!arena) return;
    const { size, lava } = arena;
    fallers = [];
    warnRing = -1;
    warnTime = 0;
    if (warnMesh) warnMesh.count = 0;
    for (let cell = 0; cell < size * size; cell++) {
      const fallen = ringOf(cell, size) < count;
      gone[cell] = fallen ? 1 : 0;
      for (const piece of owners[cell]) write(piece, 0, 0, 0, 0, fallen ? 0 : 1);
      setLava(cell, fallen || lava[cell] === 1);
    }
    for (let sector = 0; sector < SECTORS; sector++) {
      for (const piece of owners[size * size + sector]) write(piece, 0, 0, 0, 0, count > 0 ? 0 : 1);
    }
    setRimGone(count > 0);
  }

  /** Moves the blocks that are falling, and makes a ring that is about to go tremble. */
  function animateGround(dt: number, time: number): void {
    if (!arena) return;
    if (warnTime > 0 && warnRing >= 0) {
      warnTime -= dt;
      const { size } = arena;
      const still = warnTime <= 0;
      warnMaterial.opacity = 0.35 + 0.45 * Math.abs(Math.sin(time * 9));
      for (let cell = 0; cell < size * size; cell++) {
        if (gone[cell] || ringOf(cell, size) !== warnRing) continue;
        const shiver = still ? 0 : 0.05 * (1 - warnTime / QUAKE_SECONDS + 0.3);
        const dx = Math.sin(time * 41 + cell) * shiver;
        const dy = Math.sin(time * 53 + cell * 1.7) * shiver;
        for (const piece of owners[cell]) write(piece, dx, dy, -dx, 0, 1);
      }
      if (still && warnMesh) warnMesh.count = 0;
    }
    if (fallers.length === 0) return;
    for (const faller of fallers) {
      faller.t += dt;
      if (faller.t < 0) continue;
      const over = faller.t >= FALL_SECONDS;
      for (const piece of owners[faller.owner]) {
        const t = Math.max(0, faller.t - piece.spin * 0.18);
        if (over) write(piece, 0, 0, 0, 0, 0);
        else write(piece, faller.outX * t * 1.6, -11 * t * t, faller.outZ * t * 1.6, t * 2.4, 1 - t * 0.25);
      }
      if (faller.cell >= 0 && !faller.lit && faller.t > 0.5) {
        faller.lit = true;
        setLava(faller.cell, true);
      }
    }
    fallers = fallers.filter((faller) => faller.t < FALL_SECONDS);
  }

  // ----- camera -----

  /** How far back the camera must sit for the whole playfield to fit between the interface bars. */
  function fitDistance(width: number, height: number): number {
    const size = arena?.size ?? 32;
    const half = THREE.MathUtils.degToRad(camera.fov / 2);
    const usable = Math.max(0.45, (height - 240) / height);
    const tall = (size * 0.41) / Math.tan(half * usable);
    const wide = (size * 0.56) / (Math.tan(half) * (width / height)) + size * 0.38;
    return Math.min(190, Math.max(34, tall, wide));
  }

  let sizedWidth = 0;
  let sizedHeight = 0;

  // The action camera: it drifts toward the fight unless the player is steering it.
  const home = target.clone();
  const wantTarget = home.clone();
  let wantDistance = 0;
  let steering = false;
  let handsOffAt = 0;
  controls.addEventListener("start", () => (steering = true));
  controls.addEventListener("end", () => {
    steering = false;
    handsOffAt = performance.now() + 3500;
  });
  const offset = new THREE.Vector3();

  function resize(): void {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    sizedWidth = canvas.clientWidth;
    sizedHeight = canvas.clientHeight;
    // A page that has not been laid out yet has no size at all. Camera maths on a 0 by 0 view gives
    // "not a number", which never heals: the scene would stay black after the page gets its size.
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    composer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    // Keep the viewing direction, reset the distance so the arena fits the new window.
    const distance = fitDistance(width, height);
    const direction = camera.position.clone().sub(controls.target);
    if (direction.lengthSq() < 0.01) direction.copy(LOOK);
    camera.position.copy(controls.target).addScaledVector(direction.normalize(), distance);
    controls.maxDistance = distance * 1.7;
    const fog = scene.fog as THREE.Fog;
    fog.near = distance * 1.15 + 25;
    fog.far = distance * 1.15 + 260;
  }
  window.addEventListener("resize", resize);
  resize();

  let shakeAmount = 0;
  const projected = new THREE.Vector3();

  return {
    scene,
    camera,
    buildArena,
    collapse,
    quake,
    setRing,
    groundAt(x, z) {
      if (!arena) return 0;
      const cx = Math.min(arena.size - 1, Math.max(0, Math.floor(x)));
      const cz = Math.min(arena.size - 1, Math.max(0, Math.floor(z)));
      const cell = cx + cz * arena.size;
      return gone[cell] ? 0 : arena.heights[cell];
    },
    shake(amount) {
      shakeAmount = Math.max(shakeAmount, amount);
    },
    idle(on) {
      controls.autoRotate = on;
      controls.autoRotateSpeed = 0.3;
    },
    follow(a, b) {
      if (!a || !b) {
        wantTarget.copy(home);
        wantDistance = 0;
        return;
      }
      wantTarget.set((a.x + b.x) / 2, (a.y + b.y) / 2 + 1.5, (a.z + b.z) / 2 + 1);
      wantDistance = a.distanceTo(b) * 1.3 + 30;
    },
    render(dt, time) {
      // The canvas can change size without a window resize, for example when its pane is first shown.
      if (canvas.clientWidth !== sizedWidth || canvas.clientHeight !== sizedHeight) resize();
      if (sizedWidth === 0 || sizedHeight === 0) return;
      if (!steering && performance.now() > handsOffAt) {
        const whole = fitDistance(sizedWidth, sizedHeight);
        const goal = wantDistance > 0 ? Math.min(wantDistance, whole) : whole;
        controls.target.lerp(wantTarget, 1 - Math.exp(-dt * 2));
        offset.copy(camera.position).sub(controls.target);
        const distance = offset.length();
        camera.position.copy(controls.target).addScaledVector(offset.normalize(), distance + (goal - distance) * (1 - Math.exp(-dt * 1.6)));
      }
      controls.update();
      shakeAmount = Math.max(0, shakeAmount - dt * 1.6);
      scene.position.set((Math.random() - 0.5) * shakeAmount, (Math.random() - 0.5) * shakeAmount, (Math.random() - 0.5) * shakeAmount);

      // Glowing blocks breathe; lava pulses between two colours and bobs a little.
      glowMaterial.color.setScalar(1.7 + 0.25 * Math.sin(time * 2.2));
      lavaMaterial.color.copy(lavaCool).lerp(lavaHot, 0.5 + 0.5 * Math.sin(time * 1.7));
      if (lavaMesh) lavaMesh.position.y = Math.sin(time * 1.3) * 0.04;
      braziers.forEach((light, index) => (light.intensity = 40 + 12 * Math.sin(time * 9 + index * 2.1) + 6 * Math.sin(time * 23 + index)));
      animateGround(dt, time);

      // Water keeps pouring down past the edge.
      if (waterMesh && waterMesh.visible) {
        waterfalls.forEach((fall, which) => {
          for (let i = 0; i < WATER_BLOCKS; i++) {
            // Blocks touch end to end and fall slowly, so the water flows without strobing.
            const drop = (time * 2.4 + i * 1.5) % (WATER_BLOCKS * 1.5);
            matrix.makeScale(0.26 + (i % 3) * 0.04, 1.5, 0.7 - drop * 0.012);
            matrix.setPosition(fall.x + (which ? 1 : -1) * drop * 0.05, 0.9 - drop, fall.z);
            waterMesh!.setMatrixAt(which * WATER_BLOCKS + i, matrix);
          }
        });
        waterMesh.instanceMatrix.needsUpdate = true;
      }

      cloudParts.forEach((part, index) => {
        const cloud = clouds[part.cloud];
        const x = ((cloud.x + time * cloud.speed) % 400) - 184;
        matrix.makeScale(part.sx, part.sy, part.sz);
        matrix.setPosition(x + part.dx, cloud.y + part.dy, cloud.z + part.dz);
        cloudMesh.setMatrixAt(index, matrix);
      });
      cloudMesh.instanceMatrix.needsUpdate = true;
      mists[0].rotation.z = time * 0.004;
      mists[1].rotation.z = -time * 0.011;
      stars.rotation.y = time * 0.002;

      const positions = moteGeometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < moteCount; i++) {
        let y = positions.getY(i) + dt * (0.25 + (i % 5) * 0.05);
        if (y > 26) y = -8;
        positions.setY(i, y);
      }
      positions.needsUpdate = true;
      composer.render();
    },
    toScreen(x, y, z) {
      projected.set(x, y, z).project(camera);
      return {
        x: (projected.x * 0.5 + 0.5) * canvas.clientWidth,
        y: (-projected.y * 0.5 + 0.5) * canvas.clientHeight,
        visible: projected.z < 1,
      };
    },
  };
}
