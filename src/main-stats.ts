// Stats, cut out of main.ts (docs/main-ts-split.md): the view's resize, and the Stats panel with its readouts (the
// graphics card, occlusion, converted meshes, the resolution while moving). main() makes it where their code stood,
// and hands it what it may reach (main-context.ts). The motion quality (Settings → resolution while moving) stays in
// main.ts: the frame loop reads and writes its state.
import type * as THREE from 'three';
import { cardName } from './graphics-card';
import { LOWER_ABOVE, type createMovingResolution } from './moving-resolution';
import { isLocator } from './locator';
import { isModifier } from './modifier-objects';
import { eyeClosed, isObjectVisible } from './object-visibility';
import { helpersFor, type storedSharperMoving, type storedHelpers, type storedCompiledSDF, type storedPureSDF, type storedKeepGrids, type storedTightVolumes } from './performance-choices';
import { createHUD } from './hud';
import { type PreviewVolume } from './sdf-raymarch';
import { PREVIEW_VOLUMES } from './grid-slots';
import { gridCounts } from './volume-source';
import { isCage } from './grid-shape';
import { cageReport } from './cage-volumes';
import type { Stage, Edits, Chosen, Opening } from './main-context';
import type { createAmbientOcclusion } from './ambient-occlusion';
import type { createVolumeTextures } from './volume-textures';
import type { MotionMode, createMotionQuality } from './motion-quality';
import type { createGPUTimer } from './gpu-timer';
import type { createMatrixPreview } from './matrix-preview';
import type { createSurfaceAnalysis } from './surface-analysis';
import type { OcclusionStage } from './occlusion-pass';

export type StatsDeps =
  Pick<Stage, 'renderer' | 'view' | 'objects' | 'sdf'> &
  Pick<Edits, 'invalidate'> &
  Pick<Chosen, 'getSelected'> & {
  viewport: HTMLElement;
  ambientOcclusion: ReturnType<typeof createAmbientOcclusion>;
  sharper: ReturnType<typeof createMovingResolution>;
  getFlatShown(): 'Matrix' | 'Analysis' | null;
  volumesShown: Map<string, { volume: PreviewVolume; own: boolean; }>;
  volumeTextures: ReturnType<typeof createVolumeTextures>;
  /** The bytes of the textures in which larger forms' far ones lie together. */
  getAtlasBytes(): number;
  nearTexels: number | undefined;
  gpuAxis: number;
  getMotionMode(): MotionMode;
  sharperActive: () => boolean;
  motion: ReturnType<typeof createMotionQuality>;
  gpuTimer: ReturnType<typeof createGPUTimer>;
  getSharperMoving(): ReturnType<typeof storedSharperMoving>;
  matrixPreview: ReturnType<typeof createMatrixPreview>;
  getFrameTimes(): { interval: number; script: number }[];
  sdfDisplayOn: () => boolean;
  aoButton: HTMLButtonElement;
  getHelperChoice(): ReturnType<typeof storedHelpers>;
  cores: number;
  compiledAllowed: boolean;
  getCompiledSDF(): ReturnType<typeof storedCompiledSDF>;
  meshedLine: () => string;
  surfaceAnalysis: ReturnType<typeof createSurfaceAnalysis>;
  getPureSDF(): ReturnType<typeof storedPureSDF>;
  getSdfDisplayProblem(): string | null;
  getKeepGrids(): ReturnType<typeof storedKeepGrids>;
  getOpening(): Opening | null;
  openingReadout: (current: { start: number; read?: number; decoded?: number; opened?: number; grid?: number; textures?: number; drawn?: number; before: { stored: number; converted: number; texturesStored: number; texturesBuilt: number; }; fence?: WebGLSync | null; after?: { grids: { stored: number; converted: number; }; textures: { stored: number; built: number; }; gridAt: number; }; }) => string;
  getVolumeBoxes(): number;
  getTightVolumes(): ReturnType<typeof storedTightVolumes>;
  getPaintSaid(): string;
  GPU_STAGES: (OcclusionStage | null)[];
  GPU_STAGE_NAMES: Record<OcclusionStage, string>;
  getHudShown(): () => boolean;
  setHudShown(value: () => boolean): void;
};

export function createStats(deps: StatsDeps) {
  const {
    viewport, renderer, ambientOcclusion, view, invalidate, sharper, getFlatShown, volumesShown, volumeTextures, getAtlasBytes, nearTexels, gpuAxis,
    getMotionMode, sharperActive, motion, gpuTimer, getSharperMoving, matrixPreview, objects, getFrameTimes, sdf, sdfDisplayOn, aoButton, getHelperChoice, cores,
    compiledAllowed, getCompiledSDF, meshedLine, surfaceAnalysis, getPureSDF, getSdfDisplayProblem, getKeepGrids, getOpening, openingReadout,
    getVolumeBoxes, getTightVolumes, getPaintSaid, GPU_STAGES, GPU_STAGE_NAMES, getHudShown, setHudShown, getSelected,
  } = deps;
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = viewport;
    // (The display's density as it is now: the page zoomed, or the window on another monitor.)
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
    renderer.setSize(width, height);
    ambientOcclusion.resize(width, height);
    view.resize(width / Math.max(height, 1));
    invalidate();
  };
  new ResizeObserver(resize).observe(viewport);
  resize();
  // A change of density changes no size on the page (a move between monitors): asked about, once each time.
  const densityChanged = () => { sharper.reset(); resize(); window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', densityChanged, { once: true }); };
  window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', densityChanged, { once: true });
  // Size, volume, area and fired clay weight of what would be exported.
  const gpu = graphicsName(renderer);
  // How the occlusion on screen is made, for Stats.
  const occlusionReadout = () => {
    // (Flat colours have none over them: not what the last frame before them had.)
    if (getFlatShown()) return `none over ${getFlatShown()}'s colours`;
    const { frames, done } = ambientOcclusion.refined;
    switch (ambientOcclusion.mode) {
      case 'traced': return ambientOcclusion.still
        ? `ray-traced, ${ambientOcclusion.tracedScale === 1 ? 'full' : 'half'} resolution · ${frames} ray${frames === 1 ? '' : 's'} a pixel${done ? '' : `, refining${ambientOcclusion.tracedRays > 1 ? ` (${ambientOcclusion.tracedRays} a frame)` : ''}`}`
        : 'ray-traced, carried along as the view moves';
      // (A view at rest goes without what a program has yet to be built for: ambient-occlusion.ts ready.)
      case 'field': return ambientOcclusion.still ? 'read from the distance field until its shader programs are built'
        : ambientOcclusion.tracesMoving ? 'read from the distance field while shapes change'
        : 'read from the distance field while moving (ray-traced moving frames came too slowly at this resolution)';
      case 'screen': return 'screen space (meshes are drawn)';
      // (A render's greyball, and its shadows alone, are drawn without any.)
      default: return !ambientOcclusion.still ? 'off while moving' : ambientOcclusion.lacking ? 'none until its shader program is built' : 'none in this picture';
    }
  };
  // What the GPU draws converted meshes from, for Stats: the near texture of
  // the largest (its texels, and which of its grid's nodes they are), the
  // bytes of its textures, and those held for all of them of the most kept.
  const volumeReadout = () => {
    const texels = (volume: PreviewVolume) => volume.nearCounts.x * volume.nearCounts.y * volume.nearCounts.z;
    const shown = [...volumesShown.values()].map(entry => entry.volume).sort((a, b) => texels(b) - texels(a)), [volume] = shown;
    const { bytes, limit, maxCount, refused } = volumeTextures.report(), megabytes = (value: number) => (value / 1048576).toFixed(1);
    const ordinal = volume.stride === 2 ? '2nd' : volume.stride === 3 ? '3rd' : `${volume.stride}th`;
    // (Those whose near texture holds two values a texel: ticked, with a crease the texture can hold.)
    const crispShown = shown.filter(entry => entry.crisp).length;
    const why = refused ? 'this GPU had no memory for more' : nearTexels !== undefined ? `kept to ${nearTexels.toLocaleString()} texels by ?near`
      : maxCount < gpuAxis ? `the display takes ${maxCount} texels a side at most` : `this GPU takes ${maxCount} texels a side`;
    return `${shown.length > 1 ? `${shown.length} objects, the largest ` : ''}${volume.nearCounts.x} × ${volume.nearCounts.y} × ${volume.nearCounts.z} texels, ${
      volume.stride > 1 ? `every ${ordinal} node (${why})` : 'every node'} · ${megabytes(2 * ((volume.crisp ? 2 : 1) * texels(volume) + volume.farCounts.x * volume.farCounts.y * volume.farCounts.z))} MB · ${
      Math.round(bytes / 1048576)} of ${limit / 1048576} MB held${getAtlasBytes() ? `, and ${megabytes(getAtlasBytes())} MB for forms of more than ${PREVIEW_VOLUMES}` : ''}${crispShown ? ` · Crisp edges on ${crispShown === shown.length ? (crispShown > 1 ? 'all' : 'it') : `${crispShown} of them`} (two values a texel)` : ''}`;
  };
  const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[values.length >> 1] : NaN;
  // What Stats → Performance says of the resolution while moving. With Matrix's colours or Analysis's on screen
  // under Auto: their own level (moving-resolution.ts), which starts at full for each scene, and where it has been
  // lowered, by what, and whether it can come back. (A scene just switched to them has drawn no moving frame yet,
  // and is at full.)
  const movingResolutionSaid = () => {
    if (!getFlatShown() || getMotionMode() === 'full') return sharperActive() ? `${Math.round(Math.max(motion.movingScale, sharper.scale) * 100)}% (adapting)` : `${Math.round(motion.movingScale * 100)}%`;
    const lowered = sharper.flat ? sharper.lowered : null, percent = Math.round((sharper.flat ? sharper.scale : 1) * 100);
    if (!lowered) return `${percent}% while moving (${getFlatShown()}: full until frames come late)`;
    // (Said plainly: the frame did not fit. It took more than the share of a frame that is left for it.)
    const why = lowered.by === 'card' ? `frames took too long on the graphics card: ${lowered.ms.toFixed(1)} ms, more than ${Math.round(LOWER_ABOVE * 100)}% of a ${(sharper.budget ?? 0).toFixed(1)} ms frame` : 'frames came late';
    const back = !gpuTimer.supported ? 'a step up is tried now and then as you start to move: this browser does not time the graphics card'
      : !getSharperMoving() ? 'a step up is tried now and then as you start to move: Sharper while moving is off' : 'full is tried again as you start to move';
    return `${percent}% while moving (${getFlatShown()}: lowered from full, ${why}; ${back})`;
  };
  // What Stats → Display says of Matrix's look along a pull at each pixel (the View panel's tick; sdf-raymarch.ts matrixHeld).
  const MATRIX_RAY_SAID: Record<string, string> = { ready: ', the piece that is out looked along at each pixel',
    waiting: ', its look at each pixel being got ready (the check\'s cells meanwhile)', unavailable: ', its look at each pixel not to be had here (the check\'s cells)' };
  const hud = createHUD({ viewport, button: document.querySelector<HTMLButtonElement>('#hud-toggle')!,
    // (The size basis changed: the Matrix line says the mother mould's size at the mould's size, so it is said again.)
    basisChanged: () => matrixPreview.sizeChanged(),
    models: () => objects.filter(mesh => mesh.visible && isObjectVisible(mesh, objects) && !isLocator(mesh) && !isModifier(mesh) && mesh.userData.kind !== 'null'),
    timings: () => {
      const interval = median(getFrameTimes().map(frame => frame.interval)), script = median(getFrameTimes().map(frame => frame.script));
      const cages = cagesReadout(objects, getSelected());
      const timing = sdf.timing, drawn = Number(viewport.dataset.gpuPreview ?? 0), mesh = [
        timing.settled !== undefined ? `finished ${Math.round(timing.settled)} ms` : '',
        timing.drag ? `drag ${Math.round(timing.drag.ms)} ms ${timing.drag.coarser > 1 ? `at ${timing.drag.coarser}× coarser cells` : 'at finished quality'}` : '',
      ].filter(Boolean).join(' · ');
      return [
        ['GPU', gpu],
        ['Frames while moving', Number.isFinite(interval)
          ? `${interval.toFixed(1)} ms (${Math.round(1000 / interval)} fps) · script ${script.toFixed(1)} ms` : 'move the view or an object'],
        ['GPU work per frame', gpuTimer.supported ? [['moving', 'while moving'], ['still', 'still']].map(([label, when]) => {
          const ms = gpuTimer.median(label);
          return ms === null ? '' : `${ms.toFixed(1)} ms ${when}`;
        }).filter(Boolean).join(' · ') || 'move the view or an object' : 'not reported by this browser'],
        ['Resolution while moving', movingResolutionSaid()],
        // Where it applies (the GPU display drawing, with occlusion on): how
        // the occlusion on screen is made.
        ...(sdfDisplayOn() && aoButton.getAttribute('aria-pressed') === 'true'
          ? [['Ambient occlusion', occlusionReadout()] as [string, string]] : []),
        ['Mesh update (worker)', mesh || 'none yet'],
        ['Helper threads', `${helpersFor(getHelperChoice(), cores)} beside the main worker (${getHelperChoice() === null ? 'Auto' : 'chosen'}) · ${cores} threads here`],
        // What Matrix's last checks took on its own worker and helpers (matrix-preview.ts).
        ...(matrixPreview.readout() ? [['Matrix check', matrixPreview.readout()!] as [string, string]] : []),
        ['Display', sdfDisplayOn() ? `SDF shapes on the GPU · ${drawn} group${drawn === 1 ? '' : 's'} drawn${compiledAllowed && getCompiledSDF() ? '' : ' by the general shader'}${meshedLine()}${surfaceAnalysis.enabled ? ', analysed per pixel' : matrixPreview.shading() ? `, coloured by Matrix${MATRIX_RAY_SAID[viewport.dataset.matrixRay ?? 'off'] ?? ''}` : ''}`
          : getPureSDF() && getSdfDisplayProblem() ? `meshes for this session (${getSdfDisplayProblem()})` : 'meshes (Settings → Troubleshooting)'],
        // How converted meshes' grids came to the page this session (grid-store.ts).
        ...(gridCounts().stored + gridCounts().converted ? [['Converted meshes', `${gridCounts().stored} read from this browser · ${gridCounts().converted} converted · display textures ${volumeTextures.report().stored} read, ${volumeTextures.report().built} built${getKeepGrids() ? '' : ' · converting afresh (Settings)'}`] as [string, string]] : []),
        // While the scene holds a Cage: what one Cage costs (cagesReadout, below).
        ...(cages ? [['Cages', cages] as [string, string]] : []),
        // What the last project opened took, to compare machines by.
        ...(getOpening() ? [['Last project opened', openingReadout(getOpening()!)] as [string, string]] : []),
        // Where the GPU draws a converted mesh: what it is drawn from.
        ...(volumesShown.size ? [['To SDF display', volumeReadout()] as [string, string]] : []),
        // Where the graphics card looks for the converted meshes it draws: within the few boxes that hug each
        // form (volume-parts.ts; Settings → Troubleshooting), or within the one box about each, as before.
        ...(volumesShown.size ? [['To SDF boxes', getVolumeBoxes() ? `searched within ${getVolumeBoxes()} tighter boxes in all` : getTightVolumes() ? 'each searched within its one box' : 'each searched within its one box (tighter boxes are off in Settings)'] as [string, string]] : []),
        ['Triangles', Math.round(sdf.triangles).toLocaleString()],
        // What lights the glazes and matcaps when a light or the environment changes.
        ['Surfaces lit by', getPaintSaid()],
        // Where the card can time it: what each stage of a frame costs, the
        // dearest first (each frame times one, in turn).
        ...(gpuTimer.supported ? (['still', 'moving'] as const).map(kind => {
          const parts = GPU_STAGES.flatMap(stage => {
            const ms = stage ? gpuTimer.median(`${kind} ${stage}`) : null;
            return stage && ms !== null ? [{ stage, ms }] : [];
          }).sort((a, b) => b.ms - a.ms);
          const scene = ambientOcclusion.sceneRedrawn;
          const reuse = kind === 'still' && scene.of ? ` · the scene redrawn in ${scene.redrawn} of the last ${scene.of} refining frames` : '';
          // A room's lights' shadows at rest: the figure above is the frame that casts them in full; each
          // refining frame after it is timed apart, with how far this rest's refining has come.
          const refining = kind === 'still' ? gpuTimer.median('still shadow refining') : null, refined = ambientOcclusion.shadowRefinement;
          const shadows = refining === null ? '' : ` · a refining shadow frame ${refining.toFixed(1)} ms${refined.of
            ? ` (${refined.frames} of ${refined.of} drawn${refined.stopped ? ', stopped: they came slowly' : ''})` : ''}`;
          return [kind === 'still' ? 'GPU at rest, by stage' : 'GPU moving, by stage',
            parts.length ? `${parts.map(({ stage, ms }) => `${GPU_STAGE_NAMES[stage]} ${ms.toFixed(1)}`).join(' · ')} ms${shadows}${reuse}` : 'not timed yet'] as [string, string];
        }) : []),
      ];
    } });
  setHudShown(() => hud.visible);
  return { hud };
}

/**
 * Stats' Cages line (Performance), while the scene holds a Cage, and nothing otherwise: of the Cage selected (the last
 * chosen of several), or else the one dragged last, or else the first, its name (with how many Cages there are), its
 * Detail (the level its settled grid was made at, with the level chosen beside it where the two differ: a grid made
 * coarser for its limits, or the grid of a level just chosen still to come), its settled grid's samples and the cage
 * helper's own time to make that grid, how many new forms a second its last drag drew (or the one under way) while the
 * form on screen was behind the hand, and the helper's time a pose, and the memory the cage helper holds
 * (cage-volumes.ts cageReport). So that a screenshot of Stats while a Cage is dragged says what a Cage costs there. A
 * hidden shape is not counted: while any Cage is shown, hidden ones are neither spoken of nor counted; with every Cage
 * hidden, the line speaks of one and says it is hidden (the helper's memory is real).
 */
export function cagesReadout(objects: THREE.Mesh[], selected: readonly THREE.Mesh[]): string {
  const cages = objects.filter(isCage);
  if (!cages.length) return '';
  const shown = cages.filter(mesh => !eyeClosed(mesh, objects)), among = shown.length ? shown : cages;
  const report = cageReport(), chosen = selected.filter(mesh => among.includes(mesh));
  const cage = chosen[chosen.length - 1] ?? among.find(mesh => mesh.uuid === report.draggedLast) ?? among[0];
  const { samples, ms, level, chosen: chosenLevel, drag, dragging, failure } = report.of(cage), name = `${cage.name || 'Cage'}${shown.length ? '' : ' (hidden)'}`;
  const detail = level.id === chosenLevel.id ? chosenLevel.label : `${level.label} (${chosenLevel.label} chosen)`;
  const parts = [among.length > 1 ? `${name}, one of ${among.length}` : name, `Detail ${detail}`];
  if (samples !== undefined) {
    parts.push(samples < 100_000 ? `${Math.round(samples / 1000)} thousand samples` : `${(samples / 1e6).toFixed(1)} million samples`,
      // (The helper's own time, said as the helper's: the textures the display then makes take longer, and are left out.)
      `the helper settled it in ${Math.round(ms ?? 0)} ms`);
  } else parts.push(failure !== undefined ? 'its form could not be made' : 'its form is still being made');
  if (drag?.forms) {
    // (Over the time the form on screen was behind the hand, cage-volumes.ts cageDrawn: pauses are left out.)
    const perSecond = drag.forms * 1000 / drag.ms, rate = perSecond >= 10 ? Math.round(perSecond) : Number(perSecond.toFixed(1));
    const helper = drag.answered ? `the helper ${Math.round(drag.helperMs / drag.answered)} ms a pose` : '';
    parts.push(`${dragging ? 'this' : 'last'} drag ${drag.ms > 0
      ? `${rate} new form${rate === 1 ? '' : 's'} a second (${drag.forms} in ${(drag.ms / 1000).toFixed(1)} s, pauses left out${helper && `; ${helper}`})`
      : `${drag.forms} new form${drag.forms === 1 ? '' : 's'}${helper && ` (${helper})`}`}`);
  }
  if (report.helperBytes) parts.push(`cage helper ${Math.round(report.helperBytes / 1048576)} MB`);
  return parts.join(' · ');
}

/** The graphics adapter's name, as the browser reports it ("Intel(R) Iris(R) Xe Graphics"). */
function graphicsName(renderer: THREE.WebGLRenderer): string {
  try {
    const name = cardName(renderer.getContext());
    // ANGLE wraps it as "ANGLE (vendor, renderer, driver)", the renderer
    // with a device id and an API: "Intel(R) Iris(R) Xe Graphics (0x9A49) Direct3D11 vs_5_0 ps_5_0".
    const inner = /^ANGLE \((.*)\)$/.exec(name)?.[1], parts = inner?.split(', ');
    const described = parts ? parts[parts.length > 1 ? 1 : 0] : name;
    const cleaned = described.replace(/^ANGLE Metal Renderer: /, '').replace(/ \(0x[0-9a-f]+\)/gi, '').replace(/ (?:Direct3D|OpenGL|vs_)\S*.*$/, '').trim();
    return cleaned.slice(0, 80) || 'unknown';
  } catch { return 'unknown'; }
}
