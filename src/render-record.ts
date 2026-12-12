import * as THREE from 'three';
import type { LightSettings } from './light';
import { sceneKey } from './occlusion-pass';

// What main.ts tells Render (render-mode.ts) of the page around it: what a
// render's picture depends on besides its own settings (its key: the view,
// the surfaces and their materials, the light, the background), and what an
// export's render.json records besides its passes.

/** The light as a render's key reads it (light-controls.ts). */
type RenderLight = { settings: LightSettings; shadowVersion: number; moving: boolean };

const scratch: number[] = [];
/** Appends to `out` everything a render's picture is made from outside Render itself: another number, another picture. */
export function renderPictureKey(out: number[], from: {
  camera: THREE.Camera; surfaces: readonly THREE.Object3D[]; objects: readonly THREE.Mesh[];
  /** The GPU display's own key (what it shows, and its revision). */
  display: (out: number[]) => void;
  light: RenderLight | null;
  /** The grey ball's material (its pass's picture: an environment may have lit it since). */
  greyball: THREE.MeshMatcapMaterial;
  scene: THREE.Scene; renderer: THREE.WebGLRenderer;
  /** Whether the GPU draws the SDF shapes. */
  sdfDisplay: boolean;
}) {
  const surfaces: number[] = [];
  from.display(surfaces);
  out.push(...sceneKey(from.camera, from.surfaces, surfaces, scratch, false));
  for (const object of from.objects) {
    const material = object.material as THREE.MeshMatcapMaterial;
    out.push((material as unknown as { id: number }).id, material.version, material.color?.getHex() ?? -1, material.matcap?.version ?? -1, object.visible ? 1 : 0);
  }
  const light = from.light, settings = light?.settings;
  if (settings) out.push(settings.rotation, settings.scale, settings.elevation ?? -1, settings.shadow ? 1 : 0, settings.size, settings.strength, settings.pinned ? 1 : 0, ...(settings.world ?? [0, 0, 0]), settings.roomShadows ? 1 : 0, settings.environmentTurn, settings.environmentFixed ? 1 : 0, light!.shadowVersion, light!.moving ? 1 : 0);
  // (The greyball pass's picture: an environment may have lit it since.)
  out.push(from.greyball.matcap?.version ?? -1);
  const background = from.scene.background;
  out.push(background instanceof THREE.Color ? background.getHex() : (background as THREE.Texture | null)?.version ?? -1, from.renderer.toneMappingExposure, from.sdfDisplay ? 1 : 0);
}

/** What an export's render.json records besides its passes: the samples, the lines' detail, the camera, the occlusion and the light. */
export function renderRecord(from: {
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera; samples: number; lineDetail: unknown;
  /** Occlusion: whether it is on, its strength, spread and bounce (ambient-occlusion.ts settings). */
  occlusion: readonly [boolean, number, number, number];
  light: LightSettings | null;
}) {
  const camera = from.camera, [occlusion, strength, spread, bounce] = from.occlusion;
  return {
    samples: from.samples, lineDetail: from.lineDetail,
    camera: {
      projection: camera instanceof THREE.PerspectiveCamera ? 'perspective' : 'orthographic',
      ...(camera instanceof THREE.PerspectiveCamera ? { fov: camera.fov, zoom: camera.zoom } : { zoom: camera.zoom }),
      position: camera.getWorldPosition(new THREE.Vector3()).toArray(), direction: camera.getWorldDirection(new THREE.Vector3()).toArray(),
      matrixWorld: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray(),
    },
    occlusion: { on: occlusion, strength, spread, bounce }, light: from.light,
  };
}
