import * as THREE from 'three';
import { bakeCeramic, type CeramicSettings, type Studio } from './ceramic';

// The Light pins (a small glazed ball on each Light shortcut, lit as the
// studio lights the scene) and which matcap pictures the scene shows now:
// what main.ts tells the studio's lighting of the page around it.

/** A white glaze: what the studio ball and the Light pins show when the selection has no ceramic. */
export const GLAZED_WHITE: CeramicSettings = { color: '#ebe7de', finish: 0.9, glaze: 1, metal: 0, lustre: 0 };
const PIN = 72;

/** The Light pins: each a canvas `PIN` pixels a side, drawn in `studio()`'s light. */
export function createLightPins(studio: () => Studio) {
  const pins = new Set<HTMLCanvasElement>();
  function draw(canvas: HTMLCanvasElement, picture = bakeCeramic(GLAZED_WHITE, PIN, studio())) {
    const context = canvas.getContext('2d'), image = context?.createImageData(PIN, PIN);
    if (!context || !image) return;
    image.data.set(picture); context.putImageData(image, 0, 0);
  }
  return {
    /** A new pin's canvas: drawn now (it joins the page after), and again whenever the light changes. */
    add(canvas: HTMLCanvasElement) { draw(canvas); pins.add(canvas); },
    /** The pins drawn again in the studio's light (pins taken off the page let go). */
    redraw() {
      let picture: Uint8ClampedArray | null = null;
      for (const canvas of pins) {
        if (!canvas.isConnected) { pins.delete(canvas); continue; }
        draw(canvas, picture ??= bakeCeramic(GLAZED_WHITE, PIN, studio()));
      }
    },
  };
}

/** What shows a matcap: the models, whatever else in the scene is drawn with one, and (`greyBall`) the render's grey ball. */
export function shownMatcaps(objects: readonly THREE.Mesh[], scene: THREE.Scene, greyBall: THREE.Texture | null): Set<THREE.Texture> {
  const shown = new Set<THREE.Texture>();
  if (greyBall) shown.add(greyBall);
  for (const mesh of objects) { const matcap = (mesh.material as THREE.MeshMatcapMaterial).matcap; if (matcap) shown.add(matcap); }
  scene.traverse(object => {
    const material = (object as THREE.Mesh).material as THREE.MeshMatcapMaterial | THREE.Material[] | undefined;
    if (material && !Array.isArray(material) && material.matcap) shown.add(material.matcap);
  });
  return shown;
}
