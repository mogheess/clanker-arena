// A small turntable that shows one champion while it is being designed.

import * as THREE from "three";
import type { Frame, Look } from "../sim/types";
import { makeChampion, type ChampionModel } from "./model";

export interface Preview {
  show(look: Look, frame: Frame): void;
  dispose(): void;
}

export function createPreview(canvas: HTMLCanvasElement): Preview {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 3 / 4, 0.1, 50);
  camera.position.set(0, 2.0, 6.3);
  camera.lookAt(0, 1.3, 0);
  scene.add(new THREE.HemisphereLight(0xcfd8ff, 0x3a2a55, 1.5));
  const key = new THREE.DirectionalLight(0xfff0d8, 2.4);
  key.position.set(3, 6, 5);
  scene.add(key);
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.25, 0.25, 8), new THREE.MeshStandardMaterial({ color: 0x4a3d78, roughness: 0.9 }));
  floor.position.y = -0.125;
  scene.add(floor);

  let model: ChampionModel | null = null;
  let alive = true;
  let last = performance.now();
  const blank = { moving: false, flying: false, down: false, hitPulse: 0, slowed: false, rooted: false, hidden: false, hasted: false, burning: false, silenced: false };

  function frame(now: number): void {
    if (!alive) return;
    requestAnimationFrame(frame);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width === 0) return;
    if (canvas.width !== Math.floor(width * renderer.getPixelRatio())) renderer.setSize(width, height, false);
    const time = now / 1000;
    if (model) {
      model.group.rotation.y = time * 0.7;
      // A slow flourish every few seconds shows the weapon arm.
      model.pose(time, Math.min(0.1, (now - last) / 1000), { ...blank, castPulse: Math.max(0, 1 - (time % 4) * 1.5) });
    }
    last = now;
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);

  return {
    show(look, frame) {
      if (model) {
        scene.remove(model.group);
        model.dispose();
      }
      model = makeChampion(look, frame);
      scene.add(model.group);
    },
    dispose() {
      alive = false;
      model?.dispose();
      renderer.dispose();
    },
  };
}
