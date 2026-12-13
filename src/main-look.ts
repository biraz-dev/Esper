// The look, cut out of main.ts (docs/main-ts-split.md): the material swatches, the shading buttons and Wireframe
// (createSwatches), and the light and environments, Clay & glaze and Render (createLook). Their code stood in two
// places, with the scale slider, the tools, Settings and the GPU display between, so there are two factories, each
// made by main() where its code stood and handed what it may reach (main-context.ts).
import * as THREE from 'three';
import { ceramicOf, type createCeramicLibrary } from './ceramic-materials';
import { ceramicBase, MATCAP_STAND_INS, type LitMatcap, bakeCeramic, type CeramicSettings } from './ceramic';
import { createCeramicControls } from './ceramic-controls';
import { type Shading, type ModelMesh } from './scene-state';
import { createLightControls } from './light-controls';
import { createEnvironments } from './environments';
import { createEnvironmentReader } from './environment-reader';
import { createRenderMode, createRenderBar, LINE_DETAILS } from './render-mode';
import { renderPictureKey, renderRecord } from './render-record';
import { createLightPins, shownMatcaps, GLAZED_WHITE } from './light-pins';
import { wireDisplay, setWireDisplay, nextWireDisplay, WIRE_LABELS, type WireDisplay } from './wire-display';
import type { Stage, Edits, Chosen, Busy, Matcap } from './main-context';
import type { createMaterials } from './materials';
import type { createMatcapTransform } from './light';
import type { createWorkspace } from './workspace';
import type { createRaymarchPreview } from './sdf-raymarch';
import type { createAmbientOcclusion } from './ambient-occlusion';

export type SwatchesDeps =
  Pick<Stage, 'letGo'> &
  Pick<Edits, 'beginEdit' | 'syncPalette' | 'commitEdit' | 'report'> &
  Pick<Chosen, 'getSelected'> &
  Pick<Busy, 'isInteracting'> & {
  materials: ReturnType<typeof createMaterials>;
  shadingButtons: HTMLButtonElement[];
  getActiveShading(): Shading;
  setActiveShading(value: Shading): void;
  shadingModels: () => ModelMesh[];
  shadingMaterial: (shading?: Shading, ceramic?: CeramicSettings) => THREE.MeshMatcapMaterial;
  wireframe: HTMLButtonElement;
  wireModels: () => ModelMesh[];
  selectedWire: (meshes: ModelMesh[]) => WireDisplay;
};

export function createSwatches(deps: SwatchesDeps) {
  const {
    materials, shadingButtons, isInteracting, beginEdit, getActiveShading, setActiveShading, shadingModels, getSelected, letGo, shadingMaterial,
    syncPalette, commitEdit, wireframe, wireModels, selectedWire, report,
  } = deps;
  // A material's actual matcap as a little sphere; no extra WebGL views.
  const matcapSwatches = new Map<HTMLCanvasElement, Matcap>();
  function drawSwatch(icon: HTMLCanvasElement, shading: Matcap) {
    const context = icon.getContext('2d')!;
    context.save();
    context.clearRect(0, 0, 72, 72);
    context.beginPath();
    context.arc(36, 36, 34, 0, Math.PI * 2);
    context.clip();
    context.drawImage(materials[shading].matcap!.image as HTMLCanvasElement, 0, 0, 72, 72);
    context.restore();
  }
  function swatch(shading: Matcap) {
    const icon = document.createElement('canvas');
    icon.width = icon.height = 72;
    icon.setAttribute('aria-hidden', 'true');
    drawSwatch(icon, shading); matcapSwatches.set(icon, shading);
    return icon;
  }
  /** The matcaps' little spheres drawn again as their pictures are now (the
   * key turned them, or an environment lights them); those gone, let go. */
  function drawSwatches() {
    for (const [icon, shading] of matcapSwatches) {
      // (One taken off the page with its pin is let go: pins are made anew whenever the layout changes.)
      if (!icon.isConnected) { matcapSwatches.delete(icon); continue; }
      drawSwatch(icon, shading);
    }
  }
  // The material buttons are hidden: commands and their pins (bottom left by
  // default, see interface-config.ts) press them and show their state.
  for (const button of shadingButtons) {
    button.append(swatch(button.dataset.shading as Matcap));
    button.disabled = false;
    button.onclick = () => {
      if (isInteracting()) return;
      beginEdit();
      setActiveShading(button.dataset.shading as Shading);
      const models = shadingModels();
      // Each model keeps its wireframe display; a silhouette shows none.
      if (getSelected().length) {
        for (const mesh of models) {
          const wire = getActiveShading() === 'silhouette' ? 'off' : wireDisplay(mesh.material);
          letGo(mesh.material);
          mesh.material = shadingMaterial();
          setWireDisplay(mesh.material, wire);
          mesh.userData.shading = getActiveShading();
        }
      }
      syncPalette();
      commitEdit();
    };
  }
  wireframe.disabled = false;
  // Each press steps the selected meshes on: off, edges over the shaded
  // surface, over the flat shaded surface, edges alone, off again
  // (wire-display.ts). SDFs in the selection are left as they are.
  wireframe.onclick = () => {
    const meshes = wireModels();
    if (isInteracting() || !meshes.length) return;
    beginEdit();
    const next = nextWireDisplay(selectedWire(meshes));
    for (const mesh of meshes) setWireDisplay(mesh.material, next);
    syncPalette();
    commitEdit();
    report(`Wireframe ${WIRE_LABELS[next]} · press again for wireframe ${WIRE_LABELS[nextWireDisplay(next)]}`);
  };
  return { drawSwatches, swatch };
}

export type LookDeps =
  Pick<Stage, 'objects' | 'scene' | 'renderer' | 'view' | 'display'> &
  Pick<Edits, 'invalidate' | 'beginEdit' | 'syncPalette' | 'commitEdit'> &
  Pick<Chosen, 'getSelected'> &
  Pick<Busy, 'isInteracting' | 'placementActive'> & {
  getLight(): ReturnType<typeof createLightControls> | null;
  setLight(value: ReturnType<typeof createLightControls> | null): void;
  getMatcapsLater(): (() => void) | null;
  setMatcapsLater(value: (() => void) | null): void;
  drawSwatches: () => void;
  ceramics: ReturnType<typeof createCeramicLibrary>;
  materials: ReturnType<typeof createMaterials>;
  getGreyBallShown(): () => boolean;
  setGreyBallShown(value: () => boolean): void;
  matcapTransform: ReturnType<typeof createMatcapTransform>;
  shadingModels: () => ModelMesh[];
  getMatcapsLit(): boolean;
  setMatcapsLit(value: boolean): void;
  getCeramicControls(): ReturnType<typeof createCeramicControls> | null;
  setCeramicControls(value: ReturnType<typeof createCeramicControls> | null): void;
  getWorkspaceUI(): ReturnType<typeof createWorkspace> | null;
  getActiveCeramic(): CeramicSettings;
  applyCeramic: (settings: CeramicSettings, live: boolean) => HTMLCanvasElement;
  ceramicButton: HTMLButtonElement;
  raymarch: ReturnType<typeof createRaymarchPreview>;
  ambientOcclusion: ReturnType<typeof createAmbientOcclusion>;
  refineFrame: () => void | undefined;
  sdfDisplayOn: () => boolean;
  viewport: HTMLElement;
  getMatrixRendering(): () => boolean;
  setMatrixRendering(value: () => boolean): void;
};

export function createLook(deps: LookDeps) {
  const {
    getLight, setLight, getMatcapsLater, setMatcapsLater, drawSwatches, invalidate, ceramics, objects, scene, materials, renderer, getGreyBallShown,
    setGreyBallShown, matcapTransform, view, shadingModels, getMatcapsLit, setMatcapsLit, getCeramicControls, setCeramicControls, getWorkspaceUI,
    isInteracting, placementActive, getSelected, getActiveCeramic, applyCeramic, beginEdit, syncPalette, commitEdit, ceramicButton, display, raymarch,
    ambientOcclusion, refineFrame, sdfDisplayOn, viewport, getMatrixRendering, setMatrixRendering,
  } = deps;
  // Light & environment (light-controls.ts): the light turns the matcaps
  // (matcapTransform), the greyball's key light casting the shadows; the
  // key, the fill, the rim and the environment light the ceramics, baked
  // again as they change (environments are read the first time chosen).
  // (Read on a worker: the page stays free while an environment is decoded and prefiltered.)
  const environments = createEnvironments(id => getLight()?.environmentReady(id), createEnvironmentReader());
  setMatcapsLater(() => { drawSwatches(); invalidate(); });
  const lightPins = createLightPins(() => ceramics.studio);
  const ballBase = ceramicBase();
  /** What shows a matcap now (light-pins.ts): with `greyBall`, the render's grey ball too. */
  const matcapsShown = (greyBall: boolean) => shownMatcaps(objects, scene, greyBall ? materials.white.matcap ?? null : null);
  // (The graphics card's context restored: its textures are made again from their canvases, and one the card
  // had painted since its canvas was last drawn would show the studio before. The pictures shown are lit again.)
  renderer.domElement.addEventListener('webglcontextrestored', () => { if (ceramics.setStudio(ceramics.studio, matcapsShown(getGreyBallShown()()), false)) invalidate(); });
  setLight(createLightControls({
    transform: matcapTransform,
    greyball: materials.white.matcap as THREE.CanvasTexture,
    camera: () => view.camera, environments,
    preview: (studio, size) => {
      // The selection's surface: its ceramic; in an environment that lights the matcaps, its matcap's stand-in (White: the grey ball).
      const model = shadingModels()[0], shading = model?.userData.shading as Shading | undefined;
      const ceramic = shading === 'ceramic' ? ceramicOf(model!.material) : getMatcapsLit() && shading && shading in MATCAP_STAND_INS ? MATCAP_STAND_INS[shading as LitMatcap] : null;
      // (What the lights do not change of the ball's picture is kept from one bake to the next.)
      return bakeCeramic(ceramic ?? GLAZED_WHITE, size, studio, ballBase);
    },
    onStudio: (studio, quick, matcaps, turning = false) => {
      // An environment lights the matcaps too (when ticked): each is baked
      // from its stand-in, as a ceramic is, in place of its drawn picture
      // turned by the key; back in the simple studio the drawn ones return.
      if (matcaps !== getMatcapsLit()) {
        setMatcapsLit(matcaps);
        for (const name of Object.keys(MATCAP_STAND_INS) as LitMatcap[]) {
          const texture = materials[name].matcap as THREE.CanvasTexture;
          if (matcaps) { matcapTransform.hold(texture); ceramics.adopt(texture, MATCAP_STAND_INS[name]); }
          else { ceramics.release(texture); matcapTransform.release(texture); }
        }
        invalidate();
      }
      // (The pictures something shows: the grey ball's too while a render shows that pass.)
      // (The view turning in an environment that stays put: a studio a frame, lit by the graphics card alone;
      // the Clay sheet's ball follows once the view rests.)
      if (ceramics.setStudio(studio, matcapsShown(getGreyBallShown()()), quick, turning)) invalidate();
      if (!turning) getCeramicControls()?.redraw();
      if (!quick) { lightPins.redraw(); drawSwatches(); }
    },
    // (Turning one is cheap: the grey ball's is kept turned whatever shows.)
    shown: () => matcapsShown(true),
    onChange: invalidate,
  }));
  const lightButton = document.querySelector<HTMLButtonElement>('#light-sheet-open')!;
  lightButton.onclick = () => {
    const pin = document.querySelector<HTMLElement>('.floating-shortcut[data-command="light"]');
    getWorkspaceUI()?.open('light-sheet', pin ?? undefined);
  };
  // Clay & glaze (ceramic-controls.ts): the selected models' ceramic surface,
  // or the one new models take. A slider moving shows quick pictures; let go,
  // the ceramic's own matcap, one step of undo.
  const canChangeSurface = () => !isInteracting() && !placementActive() && !(getSelected().length && !shadingModels().length);
  setCeramicControls(createCeramicControls({
    current: () => {
      const model = shadingModels()[0];
      return model?.userData.shading === 'ceramic' ? ceramicOf(model.material) ?? getActiveCeramic() : getActiveCeramic();
    },
    apply: applyCeramic,
    picture: settings => ceramics.texture(settings).image as HTMLCanvasElement,
    begin: () => beginEdit(),
    end: () => { syncPalette(); commitEdit(); },
    canEdit: canChangeSurface,
    target: () => {
      const count = shadingModels().length;
      if (getSelected().length && !count) return 'Helpers have no surface: select a model to give it one.';
      return count ? `Changes apply to the ${count === 1 ? 'selected model' : `${count} selected models`}, and to new ones.`
        : 'New models take this surface. Select models to change theirs.';
    },
  }));
  ceramicButton.onclick = () => {
    // From its pin, the sheet opens beside it (above it, low in the window).
    const pin = document.querySelector<HTMLElement>('.floating-shortcut[data-command="ceramic"]');
    getWorkspaceUI()?.open('ceramic-sheet', pin ?? undefined);
  };
  // Render (render-mode.ts): the viewport as a render, antialiased at rest,
  // its passes reviewed one by one. Its picture depends on the view, the
  // surfaces and their materials, the light, the background (its key).
  const renderMode = createRenderMode({
    renderer, scene, surfaces: display.rendered, models: () => objects, raymarch, ambientOcclusion,
    greyball: () => ({ matcap: materials.white.matcap ?? null, color: materials.white.color }),
    refine: refineFrame,
    key: out => renderPictureKey(out, { camera: view.camera, surfaces: display.rendered, objects, display: surfaces => raymarch.depthKey(surfaces), light: getLight(),
      greyball: materials.white, scene, renderer, sdfDisplay: sdfDisplayOn() }),
    onChange: () => {
      renderBar.sync();
      viewport.dataset.render = renderMode.active ? 'on' : 'off'; viewport.dataset.renderPass = renderMode.pass;
      invalidate();
    },
  });
  setGreyBallShown(() => renderMode.active && renderMode.pass === 'greyball');
  setMatrixRendering(() => renderMode.active);
  const renderToggle = document.querySelector<HTMLButtonElement>('#render-mode');
  // (What an export's render.json records besides its passes.)
  const renderBar = createRenderBar(viewport, renderMode, renderToggle, () => renderRecord({
    camera: view.camera, samples: renderMode.target, lineDetail: LINE_DETAILS[renderMode.lineDetail], occlusion: ambientOcclusion.settings, light: getLight()?.settings ?? null }));
  // (Its samples add up in float targets.)
  if (renderToggle) renderToggle.disabled = !renderer.extensions.has('EXT_color_buffer_float');
  return { renderToggle, renderMode, lightPins, renderBar };
}
