// First of all: a key held down is spent once the box that holds the page is no longer the one its press began with,
// closed or newly opened (box-presses.ts). Its listeners must be the first any key meets, so this import stays first.
import './box-presses';
import { setGeometryCore } from './geometry-core';
import { createProgressiveSDF } from './progressive-sdf';
import { createDisplaySnapshots } from './display-snapshots';
import * as THREE from 'three';
import { createView } from './view';
import './style.css';
import './theme/graphite.css';
import './theme/compact-controls.css';
import sphereUrl from './generated/sphere.wasm?url';
import { createMaterials } from './materials';
import { createProgramKeeper } from './program-keeper';
import { createCeramicLibrary, ceramicOf } from './ceramic-materials';
import { createCeramicPainter, createCheckedPainter } from './ceramic-gpu';
import { createPointerFrames, keyWantsFrame } from './pointer-frames';
import { CERAMIC_PRESETS, DEFAULT_CERAMIC, MATCAP_STAND_INS, bakeCeramic, ceramicBase, ceramicKey, parseCeramic, type CeramicSettings, type LitMatcap } from './ceramic';
import { createCeramicControls, drawCeramicSwatch } from './ceramic-controls';
import { createMatcapTransform } from './light';
import { suzanneGeometry } from './models';
import { createSelection } from './selection';
import { createTools } from './tools';
import { createHistory } from './history';
import { createAmbientOcclusion } from './ambient-occlusion';
import { createMotionQuality, type MotionMode } from './motion-quality';
import { createMovingResolution, createPageWork, flatMovingScale, flatSceneKey, LOWER_ABOVE } from './moving-resolution';
import { createOutliner } from './outliner';
import { parentOf, reparent, withDescendants, reorderObject, dropFromList } from './hierarchy';
import { isPanelNull, normalizePanelSDF, normalizeShellSDF, PANEL_JOINTS, sdfAddingSolids, sdfAssemblies, sdfAssemblyReaches, sdfAssemblyScope, sdfScopeGroups, sdfScopeReaches, sdfShells } from './sdf-scope';
import { bendReach, panelDefaults, panelKeys, panelPieces, panelPlane, pieceCutters, pieceNames, planeCrosses, samePlane, type FieldAt } from './panel-cuts';
import { downloadSTL, stlSurfaces, stlTriangles, type STLSurface } from './stl';
import { meshFileName, meshFileRefusal, meshFormat } from './mesh-import';
import { createMeshMasterPanel } from './mesh-master-panel';
import { createHollowerPanel } from './hollower-panel';
import { bakeFailure, bakeTriangleRefusal, bakeVoxelSize, bakeWall, BAKE_WALL_VOXELS, formatLength, hollowVoxelSize, MESHER_LIMIT } from './hollower';
import { createMeshWorker } from './mesh-worker-client';
import { dataFromGeometry, geometryFromMeshData, weldPositions } from './mesh-data';
import { markRepairedGeometry } from './mesh-repair-source';
import type { MeshRepairReport } from './mesh-repair';
import { dropToFloor, notDropped } from './floor';
import { createWorkplane } from './workplane';
import { configureAffineBounds } from './affine-bounds';
import { createSurfaceAnalysis } from './surface-analysis';
import { createSurfaceAnalysisControls } from './surface-analysis-controls';
import { createMatrixPreview } from './matrix-preview';
import { hasPins, normalizePins, pinsKey, NO_PINS, type MatrixPins } from './matrix-pins';
import { colorLocator, createLocatorGeometry, getLocatorDisplayScale, isLocator, setupLocator } from './locator';
import { createCylinderGeometry, DEFAULT_CYLINDER, getCylinderParameters, normalizeCylinderParameters, type CylinderParameters, type CylinderWasm } from './cylinder';
import { createCylinderControls } from './cylinder-controls';
import { createCylinderHandles } from './cylinder-handles';
import { createModifiers, sourceGeometry } from './modifiers';
import { disposeModifierDisplay, isCurve, isModifier, latticeCount, latticeDivisions, latticePoint, resizeLattice, setupModifier, updateModifierDisplay, type LatticeData } from './modifier-objects';
import { createLatticeHandles } from './lattice-handles';
import { createSelectionModes } from './selection-modes';
import { installMatrixBar, matrixCheck } from './matrix-bar';
import { mergeWeightedSelection } from './selection-math';
import { circleData, type CurveData } from './curve-geometry';
import { createCurveEditor } from './curve-editor';
import { createPolygonEditor } from './polygon-editor';
import { NEW_PRIMITIVE_SIZES, primitiveBounds, scaledPrimitiveSizes, type ContourPoint } from './sdf-primitives';
import { createAlignmentControls } from './alignment-controls';
import { createScreenCut, cutSolidReaches, type CutShape } from './screen-cut';
import { createSurfaceDraw, createSurfaceRestChoice, surfacePosition } from './surface-draw';
import { leaveIsolationBehind, relinkCopies } from './object-copies';
import { applyObjectVisibility, isObjectHidden, isObjectVisible, setObjectsHidden, showObjects, isolateSelection, showAll, exitIsolation } from './object-visibility';
import { createChannels } from './channels';
import { createPanels } from './panels';
import { createOptions } from './options';
import { DEFAULT_RADIAL, normalizeRadial } from './radial';
import { createSnapping } from './snapping';
import { createPivotEditor } from './pivot-editor';
import { createSettings } from './settings';
import { helpersFor, storedCompiledSDF, storedHelpers, storedKeepGrids, storeCompiledSDF, storeHelpers, storeKeepGrids, storedPureSDF, storePureSDF, storedSharperMoving, storeSharperMoving, storedTightVolumes, storeTightVolumes } from './performance-choices';
import { forgetGrids } from './grid-store';
import { upgradeNumberInputs } from './number-input';
import { copiedModels, DEFAULT_SCATTER, normalizeScatter } from './scatter';
import { contourGeometry, contourPolygons, type ContourOptions } from './contour';
import { applyTransform, captureTransform } from './group-transform';
import { createContourDialog } from './contour-dialog';
import { reliefGeometry, type ReliefOptions } from './relief';
import { createReliefDialog } from './relief-dialog';
import { createHUD, STANDARD_104 } from './hud';
import { addKeptWhenFree, keptNamed, keptSaid, keptSet, mouldScale } from './matrix-kept';
import { DEFAULT_SETTINGS, type EnvironmentSettings } from './settings-math';
import { DEFAULT_FIELD, normalizeField, patchField } from './field';
import { instanceModels, isInstance, isInstanceSource, resolveInstanceSources } from './instances';
import { defaultShellWall, exportObjects, exportSDFSources, meshExportSDFs, shellForm } from './export-selection';
import { modifierFit } from './object-extent';
import { createWireOverlay, loadWire, nextWireDisplay, setWireDisplay, wireDisplay, WIRE_LABELS, type WireDisplay } from './wire-display';
import { gridGeometry } from './grid';
import { convertSDFVolumes, isSDF, NEW_SDF, meshSDFAsync, normalizeSDF, normalizeSDFMeshing, sdfBentWhole, sdfFieldAt, sdfFieldAtAsync, sdfAddingParts, sdfFormOutOfView, sdfFormParts, sdfFormSignature, sdfJobObjects, sdfNearestShape, sdfOperationCode, sdfPreviewShapes, sdfShapeAt, sdfSeed, sdfSolidBounds, SDF_OPERATIONS, type SDFMeshing, type SDFShape, type SDFWasm } from './sdf';
import { createRaymarchPreview, matrixLook, matrixRayWhole, previewGroup, previewProgram, previewRefusal, type PreviewGroup, type PreviewSource, type PreviewVolume } from './sdf-raymarch';
import { createPreviewMemo, groupsDiffer } from './preview-memo';
import { SDF_DISPLAY_SHADER } from './sdf-warp';
import { watchShaderErrors } from './shader-errors';
import { createGPUTimer } from './gpu-timer';
import { deformers, scopedModifiers } from './sdf-deformation';
import { createSDFWorker } from './sdf-worker-client';
import { defaultVolumeSettings, normalizeVolumeSettings, volumeAllowanceMB, MAX_VOLUME_MEMORY_MB, type VolumeMetrics } from './volume-types';
import { softenedNote, softenedSaid, thinShapeSaid } from './thin-shape';
import { prepareVolumeConversion } from './volume-conversion';
import { VOLUME_DETAIL_PRESETS, volumeDetailId } from './volume-quality';
import { gridCountedAt, gridCounts, heldVolumeGrid, sourceShadedSmooth, sourceSmoothPieces, storedVolumeSettings, volumeCrisp, volumeDescriptor, volumeSourcePositions } from './volume-source';
import { createVolumeTextures, crispKey } from './volume-textures';
import { bakeSDFPiece, cutParts, sliceLeftOut, sliceRefusal, sliceSDFAsync, sliceTargets } from './sdf-slice';
import { setupSDFGuide, updateSDFGuide, colorSDFGuide, disposeSDFGuide, syncSDFGuidesShown, setSDFGuideRelease } from './sdf-guide';
import { scaleMagnitude } from './scale-math';
import { captureSceneObjects, restoreSceneObject, sceneHistoryKey, type ModelKind, type ModelMesh, type Shading } from './scene-state';
import { createGeometryResources } from './geometry-resources';
import { createRenderLoop } from './render-loop';
import { guidesShown, hideGuideObjects, setGuidesShown } from './guides-view';
import { createProjectSession } from './project-session';
import { commandKeys, createCommandSearch, type Command } from './command-search';
import { createMarkingMenu } from './marking-menu';
import { commandFor, HANDLED_COMMANDS, heldKey, keysFor, matches } from './hotkeys';
import { getInterfaceConfig, loadInterfaceConfig } from './interface-config';
import { createLayoutEditor } from './layout-editor';
import { createCustomize } from './customize';
import { buildMarkingMenu } from './marking-menu-items';
import { buttonCommands } from './commands';
import { createWorkspace } from './workspace';
import { decorateCreationTiles } from './creation-icons';
import { createInspector } from './inspector';
import { createToolContext } from './tool-context';
import { createStartupRenderer } from './renderer-startup';
import { createLightControls } from './light-controls';
import { createEnvironments } from './environments';
import { createEnvironmentReader } from './environment-reader';
import { LINE_DETAILS, createRenderBar, createRenderMode } from './render-mode';
import { boardHistoryKey, boardHistoryMemory, createImageBoards, viewOfDirection, type BoardHistory, type References } from './image-boards';
import { createImagePanel } from './image-panel';
import { renderPictureKey, renderRecord } from './render-record';
import { GLAZED_WHITE, createLightPins, shownMatcaps } from './light-pins';
import type { OcclusionStage } from './occlusion-pass';
import { boxHoldsPage } from './box-presses';

// Rust exports a small C-style interface, avoiding a Wasm binding dependency.
interface SphereWasm extends CylinderWasm, SDFWasm {
  primitive_float_count(kind: number): number;
  primitive_create(kind: number): number;
  primitive_free(pointer: number, kind: number): void;
}

// Whether a display surface draws triangles this frame (visible, not left
// to the GPU display, with geometry): what the screen-space occlusion sees.
function drawsSurface(proxy: THREE.Object3D): boolean {
  const mesh = proxy as THREE.Mesh;
  if (!mesh.isMesh || !mesh.visible || mesh.layers.mask === 0) return false;
  const geometry = mesh.geometry;
  return (geometry.index ? geometry.index.count : geometry.attributes.position?.count ?? 0) > 0;
}

function repairSummary(repair: MeshRepairReport): string {
  const removed = repair.removedInvalid + repair.removedDegenerate + repair.removedDuplicates;
  const changes = [repair.weldedVertices ? `Welded ${repair.weldedVertices} vertices` : '',
    removed ? `Removed ${removed} faces` : '', repair.flippedFaces ? `Oriented ${repair.flippedFaces} faces` : '',
    repair.filledHoles ? `Filled ${repair.filledHoles} holes` : ''].filter(Boolean);
  const nearPlanar = repair.warnings.some(warning => warning.startsWith('Near-planar'));
  return `Mesh repaired · ${changes.join(' · ')} · Original retained (Undo)${nearPlanar ? ' · Near-planar caps; inspect shape' : ''}`;
}

async function main() {
  // The interface config (marking menu, hotkeys, layout) before any input.
  loadInterfaceConfig();
  let renderLoop: ReturnType<typeof createRenderLoop> | null = null;
  let workspaceUI: ReturnType<typeof createWorkspace> | null = null;
  let inspector: ReturnType<typeof createInspector> | null = null;
  let toolContext: ReturnType<typeof createToolContext> | null = null;
  let panelLayout: ReturnType<typeof createPanels> | null = null;
  // (While it is open, a box that holds the page waits: one opened over it would lie on top, and the first Escape would
  // close the menu beneath, the box staying. The cheatsheet's key, Search's, Contour, Emboss and Rename wait for it.)
  let markingMenu: ReturnType<typeof createMarkingMenu> | null = null;
  let syncActions = () => {};
  // Whether anything but the ambient occlusion's refinement has asked for a
  // frame since the last: a frame asked for by that alone draws the same scene,
  // whose image the occlusion then reuses (ambient-occlusion.ts).
  let sceneChanged = true, occludedLast = false;
  // Whose flat colours the last frame showed in place of the display's own (no occlusion or shadows over them), if any.
  let flatShown: 'Matrix' | 'Analysis' | null = null;
  const invalidate = () => { sceneChanged = true; renderLoop?.invalidate(); };
  const refineFrame = () => renderLoop?.invalidate();
  let sceneBusy = false, busyRevision = 0;
  let volumeConversionKey: string | null = null, conversionRepairing = false;
  let meshOperation: 'import' | 'repair' | null = null, ioVersion = 0, exporting = false, slicing = false;
  // A bake under way (the Bake SDF command's, or the Hollower's: `panel`).
  // Cancelled, it commits nothing, whatever it was waiting for (`stop` ends a
  // wait no worker's cancelling ends).
  type BakeJob = { cancelled: boolean; panel: boolean; stop?: () => void };
  let baking: BakeJob | null = null;
  let cancelFileRead: (() => void) | undefined;
  let projectSession: ReturnType<typeof createProjectSession> | null = null;
  let environment: EnvironmentSettings = { ...DEFAULT_SETTINGS };
  const viewport = document.querySelector<HTMLElement>('#viewport')!;
  decorateCreationTiles();
  const slider = document.querySelector<HTMLInputElement>('#scale')!;
  const value = document.querySelector<HTMLOutputElement>('#scale-value')!;
  const startupRenderer = createStartupRenderer(document, () => new THREE.WebGLRenderer({ antialias: true, stencil: true }));
  if (!startupRenderer) return;
  const renderer = startupRenderer;
  // Stats → GPU work per frame, where the browser can time it, and by pass:
  // every frame the whole frame or one stage of it, in turn (null: the whole).
  // Sharper while moving (moving-resolution.ts) follows the moving frames timed whole, each with the
  // resolution it was drawn at (a frame of flat colours, Matrix's or Analysis's, hands its own over below zero, to
  // be told from an ordinary frame's), and what the pass that stretches a reduced frame to the canvas takes.
  const sharper = createMovingResolution();
  // The page's own work outside the frame loop's script time, which makes a frame late with nothing for fewer
  // pixels to cure: a pointer's handlers (timed here from the event's arrival at the window to its leaving it; these
  // listeners are the first on it) and a stroke's look-ups of the surface under the brush (matrix-preview.ts,
  // which times its own). Added to the script time that frames of flat colours are judged with (the frame loop, below).
  const pageWork = createPageWork();
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'wheel']) {
    window.addEventListener(type, pageWork.begin, { capture: true, passive: true });
    window.addEventListener(type, pageWork.end, { passive: true });
  }
  const gpuTimer = createGPUTimer(renderer.getContext(), (label, ms, scale) => {
    if (label === 'moving' && scale !== undefined) sharper.sample(ms, Math.abs(scale), scale < 0);
    else if (label === 'moving composite') sharper.composite(ms);
  });
  const GPU_STAGES: (OcclusionStage | null)[] = [null, 'rays', 'filter', 'composite', 'scene', 'carry', 'resolve', 'depth', 'shadow'];
  const GPU_STAGE_NAMES: Record<OcclusionStage, string> = {
    scene: 'scene', depth: 'depth', carry: 'carry', rays: 'rays', resolve: 'resolve', filter: 'filter', shadow: 'shadows', composite: 'composite',
  };
  let gpuFrames = 0;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  viewport.append(renderer.domElement);
  renderer.domElement.tabIndex = 0;
  renderer.domElement.addEventListener('pointerdown', () => renderer.domElement.focus({ preventScroll: true }));

  const scene = new THREE.Scene();
  // The Graphite canvas (theme/graphite.css --sj-canvas); the grids keep their colours.
  scene.background = new THREE.Color('#191a1b');
  const GRID_CENTER = 0x77818f, GRID_LINES = 0x515a67;
  const grid = new THREE.GridHelper(20, 40, GRID_CENTER, GRID_LINES);
  grid.visible = false;
  grid.material.transparent = true;
  grid.material.opacity = 0.35;
  grid.material.depthWrite = false;
  scene.add(grid);
  // Vertical reference planes appear only in their matching axis views.
  // They help read orthographic views without changing the modeling workplane.
  const referenceGrid = new THREE.GridHelper(20, 40, GRID_CENTER, GRID_LINES);
  referenceGrid.material.transparent = true;
  referenceGrid.material.opacity = 0.35;
  referenceGrid.material.depthWrite = false;
  referenceGrid.visible = false;
  scene.add(referenceGrid);
  let referenceAxis: 'x' | 'z' | null = null;
  const gridButton = document.querySelector<HTMLButtonElement>('#grid')!;
  let showWorkplaneGrid = (_visible: boolean) => {};
  const gridChip = document.querySelector<HTMLButtonElement>('#show-grid')!;
  const setGrid = (visible: boolean) => {
    grid.visible = visible;
    showWorkplaneGrid(visible);
    referenceGrid.visible = visible && referenceAxis !== null;
    for (const button of [gridButton, gridChip]) button.setAttribute('aria-pressed', String(visible));
    gridButton.textContent = `Grid: ${visible ? 'on' : 'off'}`;
    viewport.dataset.gridVisible = String(visible);
  };
  gridButton.onclick = gridChip.onclick = () => setGrid(!grid.visible);
  // Guides (guides-view.ts): shown or hidden, here and by the chip under the
  // lens. Form only (H) hides the grid and the guides together, and brings
  // back what it hid.
  const guidesButton = document.querySelector<HTMLButtonElement>('#guides')!, guidesChip = document.querySelector<HTMLButtonElement>('#show-guides')!;
  const setGuides = (visible: boolean) => {
    setGuidesShown(visible);
    for (const button of [guidesButton, guidesChip]) button.setAttribute('aria-pressed', String(visible));
    guidesButton.textContent = `Guides: ${visible ? 'on' : 'off'}`;
    viewport.dataset.guidesVisible = String(visible);
    syncSDFGuidesShown(objects); invalidate();
  };
  guidesButton.onclick = guidesChip.onclick = () => setGuides(!guidesShown());
  let formOnlyHid: { grid: boolean; guides: boolean } | null = null;
  function toggleFormOnly() {
    if (grid.visible || guidesShown()) {
      formOnlyHid = { grid: grid.visible, guides: guidesShown() };
      setGrid(false); setGuides(false);
      return true;
    }
    setGrid(formOnlyHid?.grid ?? false); setGuides(formOnlyHid?.guides ?? true);
    formOnlyHid = null;
    return false;
  }
  // Camera snaps reveal the grid without changing the active modeling frame.
  // (The view snapped to, for its reference image: image-boards.ts.)
  let snappedDirection: THREE.Vector3 | null = null;
  // Reference images and the mood board (image-boards.ts), made once the display is.
  let boards: ReturnType<typeof createImageBoards> | null = null, imagePanel: ReturnType<typeof createImagePanel> | null = null;
  const view = createView(viewport, renderer.domElement, direction => {
    snappedDirection = direction ? direction.clone() : null;
    imagePanel?.sync();
    referenceAxis = direction && Math.abs(direction.x) === 1 ? 'x'
      : direction && Math.abs(direction.z) === 1 ? 'z' : null;
    referenceGrid.rotation.set(0, 0, 0);
    if (referenceAxis === 'x') referenceGrid.rotation.z = Math.PI / 2;
    if (referenceAxis === 'z') referenceGrid.rotation.x = Math.PI / 2;
    if (direction) setGrid(true);
    else referenceGrid.visible = false;
  });
  document.querySelector<HTMLButtonElement>('#reset')!.onclick = view.reset;

  // The single-file preview embeds Wasm as a data URL; normal builds fetch it.
  let bytes: Uint8Array<ArrayBuffer>;
  if (sphereUrl.startsWith('data:')) {
    bytes = Uint8Array.from(atob(sphereUrl.split(',')[1]), char => char.charCodeAt(0));
  } else {
    const response = await fetch(sphereUrl, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Geometry download failed (${response.status})`);
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  const { instance, module } = await WebAssembly.instantiate(bytes);
  const wasm = instance.exports as unknown as SphereWasm;
  setGeometryCore(wasm);

  function geometry(kind: number): THREE.BufferGeometry {
    const pointer = wasm.primitive_create(kind);
    if (!pointer) throw new Error('Rust could not create the primitive');
    // Copy before freeing: Three.js must never retain a view into released Wasm memory.
    let vertices: Float32Array;
    try {
      vertices = new Float32Array(wasm.memory.buffer, pointer, wasm.primitive_float_count(kind)).slice();
    } finally {
      wasm.primitive_free(pointer, kind);
    }
    const buffer = new THREE.InterleavedBuffer(vertices, 6);
    const result = new THREE.BufferGeometry();
    result.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
    result.setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
    result.computeBoundingSphere();
    return result;
  }

  const materials = createMaterials();
  // A model's material that may have been drawn is let go through this: the last to hold a shader program stays as
  // that program's holder, so that an undo, which makes every model's material anew, compiles nothing again
  // (program-keeper.ts). The cutters' frames (here), and the Instances' looks, the looks made for edges alone and
  // Matrix's arrows (where each is made, below) are let go the same way.
  const letGo = createProgramKeeper(renderer);
  setSDFGuideRelease(letGo);
  /** The matcaps (a look's own picture, no ceramic). */
  type Matcap = keyof typeof materials;
  // The matcaps the light turns (the normals' and the flat one have no light
  // to turn). Ceramics are baked with the studio's lights instead (ceramic-materials.ts).
  const matcapTransform = createMatcapTransform((['white', 'chrome', 'gold', 'redClay', 'greenClay'] as const).map(name => materials[name].matcap as THREE.CanvasTexture));
  // (A matcap an environment lights, baked in its turn after the studio settled: its pin and the view follow.)
  let matcapsLater: (() => void) | null = null;
  // Surfaces are lit on the graphics card where its picture agrees with the processor's (ceramic-gpu.ts:
  // checked once in each environment); ?paint=cpu keeps to the processor, for comparing.
  const paintAllowed = new URLSearchParams(location.search).get('paint') !== 'cpu';
  let paintSaid = paintAllowed ? 'not used yet' : 'the processor (asked for)';
  const painter = paintAllowed ? createCheckedPainter(createCeramicPainter(renderer), ({ agrees, mean, most }) => {
    paintSaid = agrees ? 'the graphics card' : `the processor (the card's picture differed: ${Number.isFinite(mean) ? `${mean.toFixed(1)} on average, ${most} at most` : 'it could not be read'})`;
    viewport.dataset.paint = agrees ? 'gpu' : 'cpu'; viewport.dataset.paintDifference = `${mean.toFixed(2)} ${most}`;
  }) : null;
  const ceramics = createCeramicLibrary({ onLater: () => matcapsLater?.(), paint: painter?.paint });
  const objects: ModelMesh[] = [];
  const geometryResources = createGeometryResources();
  const report = (message: string) => { document.querySelector('#status')!.textContent = message; };
  // Last line of defense: an error nothing else caught is shown, not silent.
  // The scene, its undo history and the browser recovery copy are untouched.
  const unexpected = (error: unknown) => {
    if ((error as Error | undefined)?.name === 'AbortError') return; // A superseded rebuild.
    console.error(error);
    report(`Something went wrong: ${error instanceof Error ? error.message : String(error)} · Your scene is kept; Save project to be safe`);
  };
  window.addEventListener('error', event => unexpected(event.error ?? event.message));
  window.addEventListener('unhandledrejection', event => unexpected(event.reason));
  // Kept in this browser (performance-choices.ts): the helper workers each
  // mesh job asks for (Settings → Performance), and whether the GPU draws SDF
  // shapes (unless Settings → Troubleshooting says to draw their meshes).
  const cores = navigator.hardwareConcurrency || 1;
  let helperChoice = storedHelpers(), pureSDF = storedPureSDF(), compiledSDF = storedCompiledSDF(), keepGrids = storedKeepGrids(), sharperMoving = storedSharperMoving();
  // Whether converted meshes are drawn within their tighter boxes (Settings → Troubleshooting), and how many the last frame used (Stats).
  let tightVolumes = storedTightVolumes(), volumeBoxes = 0;
  const sdfWorker = createSDFWorker(bytes, invalidate, report, () => helperChoice, () => keepGrids);
  // A shape too thin to mesh beside a converted form is refused by id and
  // length; whoever asked (Export STL, the Hollower, Mesh Master, Bake SDF,
  // the mesh display) is told in its name and the scene's units (thin-shape.ts).
  const nameOf = (id: string) => objects.find(object => object.uuid === id)?.name, sceneLength = (value: number) => formatLength(value);
  const runSDF = sdfWorker.run.bind(sdfWorker);
  sdfWorker.run = (job, key, progress) => runSDF(job, key, progress).catch(error => { throw thinShapeSaid(error, nameOf, sceneLength); });
  // Converted meshes' textures for the GPU display and drag preview
  // (volume-textures.ts), built in their own worker; a frame draws them once ready.
  const gl = renderer.getContext() as WebGL2RenderingContext;
  // ?near=<texels> keeps their near textures to so many texels, to compare on
  // this GPU: ?near=4194304 draws a large one from every second node, as all
  // were drawn before (volume-texture.ts NEAR_TEXELS).
  const nearAsked = Number(new URLSearchParams(location.search).get('near'));
  const nearTexels = nearAsked >= 1 ? Math.min(2 ** 30, Math.floor(nearAsked)) : undefined;
  // (512 texels a side at most, or as many as the GPU takes if fewer.)
  const gpuAxis = Number(gl.getParameter(gl.MAX_3D_TEXTURE_SIZE)) || 256;
  // What the last project opened took, step by step (Stats → Last project opened): when it was chosen, read,
  // checked and its scene rebuilt; when the last grid and the last textures its converted meshes waited for
  // came, and how many of each were read back from this browser; and when the GPU had finished the first
  // frame that drew all of it.
  type Opening = { start: number; read?: number; decoded?: number; opened?: number; grid?: number; textures?: number; drawn?: number;
    before: { stored: number; converted: number; texturesStored: number; texturesBuilt: number }; fence?: WebGLSync | null;
    /** The session's grids and textures as its first whole frame was drawn, and when its last grid came: what came
     * after is not the opening's. */
    after?: { grids: { stored: number; converted: number }; textures: { stored: number; built: number }; gridAt: number } };
  let opening: Opening | null = null;
  const volumeTextures = createVolumeTextures(bytes, () => {
    if (opening && opening.drawn === undefined) opening.textures = performance.now();
    invalidate();
  }, Math.min(512, gpuAxis), undefined, nearTexels, () => keepGrids);
  const openingStep = (step: 'start' | 'read' | 'decoded' | 'opened' | 'failed') => {
    if (step === 'start') {
      const grids = gridCounts(), textures = volumeTextures.report();
      opening = { start: performance.now(), before: { stored: grids.stored, converted: grids.converted, texturesStored: textures.stored, texturesBuilt: textures.built } };
      delete viewport.dataset.openingMs;
      // (The workers its converted meshes will need start now, while the file is read and checked.)
      sdfWorker.warm?.(); volumeTextures.warm();
    } else if (step === 'failed') opening = null;
    else if (opening) opening[step] = performance.now();
  };
  // The frame just drawn is the first since a project was opened that drew all of it: timed to when the GPU
  // has finished it, asked of a fence between tasks (nothing waits for the GPU).
  const watchOpening = (current: Opening) => {
    const grids = gridCounts(), textures = volumeTextures.report();
    current.after = { grids: { stored: grids.stored, converted: grids.converted }, textures: { stored: textures.stored, built: textures.built }, gridAt: gridCountedAt() };
    const done = () => { current.fence = null; current.drawn = performance.now(); viewport.dataset.openingMs = String(Math.round(current.drawn - current.start)); };
    let fence: WebGLSync | null = null;
    try { fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); } catch { /* Timed to the frame's end. */ }
    if (!fence) { done(); return; }
    current.fence = fence;
    const poll = () => {
      let state: number = gl.WAIT_FAILED;
      try { if (opening === current && !gl.isContextLost()) state = gl.clientWaitSync(fence, 0, 0); } catch { /* As failed. */ }
      if (state === gl.TIMEOUT_EXPIRED) { setTimeout(poll, 8); return; }
      try { gl.deleteSync(fence); } catch { /* A lost context has none. */ }
      if (opening === current) done();
    };
    setTimeout(poll, 0);
  };
  const openingReadout = (current: Opening) => {
    const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(ms < 9950 ? 2 : 1)} s`;
    if (current.read === undefined || current.decoded === undefined || current.opened === undefined) return 'opening';
    const parts = [`file read ${seconds(current.read - current.start)}`, `checked ${seconds(current.decoded - current.read)}`, `scene ${seconds(current.opened - current.decoded)}`];
    const { grids, textures, gridAt } = current.after ?? { grids: gridCounts(), textures: volumeTextures.report(), gridAt: gridCountedAt() };
    const counted = (stored: number, made: number, verb: string) => [stored ? `${stored} read back` : '', made ? `${made} ${verb}` : ''].filter(Boolean).join(', ');
    let last = current.opened;
    // (When its last grid came: as noted once a conversion the display asked for is done, or as counted where the
    // mesher made it, as while Stats is open: the meshes are kept then, and the display asks for no grid.)
    const grid = gridAt > current.start ? Math.max(current.grid ?? gridAt, gridAt) : current.grid;
    const gridsNow = counted(grids.stored - current.before.stored, grids.converted - current.before.converted, 'converted');
    if (grid !== undefined && gridsNow) { parts.push(`grids +${seconds(grid - last)} (${gridsNow})`); last = Math.max(last, grid); }
    const texturesNow = counted(textures.stored - current.before.texturesStored, textures.built - current.before.texturesBuilt, 'built');
    if (current.textures !== undefined && texturesNow) { parts.push(`textures +${seconds(current.textures - last)} (${texturesNow})`); last = Math.max(last, current.textures); }
    parts.push(current.drawn === undefined ? 'drawing' : `first whole frame +${seconds(current.drawn - last)} · ${seconds(current.drawn - current.start)} in all`);
    return parts.join(' · ');
  };
  const volumesHeld = new Set<string>();
  // What each converted mesh was drawn from in the last frame, and whether
  // those are its own textures for its settings (not others' standing in);
  // whether one waited with nothing to draw (its mesh showed it); and which
  // were drawn coarser than they are stored.
  const volumesShown = new Map<string, { volume: PreviewVolume; own: boolean }>();
  let volumesWaiting = false, volumesCoarse = '';
  const volumeFor = (mesh: THREE.Mesh, reach: number) => {
    const descriptor = volumeDescriptor(mesh, objects);
    // A Field bends it as any shape (sdf-warp.ts); a deformer the mesher
    // cannot apply to it keeps its mesh.
    if (descriptor.unsupported?.length) return null;
    const { voxelSize } = descriptor.settings, own = descriptor.source.key, band = descriptor.settings.bandVoxels * voxelSize;
    // With Crisp edges its textures are others of the same grid, under a key of their own (the grid's key, marked):
    // those without stand in while they are built, and come back at once when the tick is taken off.
    const crisp = volumeCrisp(mesh), shown = crispKey(own, crisp);
    // (The textures it was last drawn with stand in for the same source
    // only: an object of its id in another project, or one converted again
    // from an edited mesh, is another shape.)
    const owner = `${mesh.uuid} ${sourceGeometry(mesh).uuid}`;
    // Its grid is seen: what was noted of making it is forgotten (it is
    // asked for again if it is gone when textures next need it).
    if (descriptor.source.grid) displayConversions.delete(own);
    // Its own textures, kept (after an undo, say): drawn at once, and nothing
    // more is needed, its grid neither.
    if (volumeTextures.state(shown, reach, voxelSize, band) === 'ready') {
      volumesHeld.delete(mesh.uuid);
      return { volume: volumeTextures.get(owner, shown, descriptor.source.grid, descriptor.source.positions, reach, voxelSize, band, crisp)!, own: true };
    }
    // While its grid is made again for a new band (a shell's wall changed),
    // the one held still draws it. (`volumesHeld`: for tests.)
    const held = descriptor.source.grid ? undefined : heldVolumeGrid(mesh);
    const { key, grid, bandVoxels } = held ?? { key: own, grid: descriptor.source.grid, bandVoxels: descriptor.settings.bandVoxels };
    const textures = volumeTextures.get(owner, crispKey(key, crisp), grid, descriptor.source.positions, reach, voxelSize, bandVoxels * voxelSize, crisp);
    if (held) volumesHeld.add(mesh.uuid); else volumesHeld.delete(mesh.uuid);
    const standIn = textures ? { volume: textures, own: false } : undefined;
    // From its grid its textures are being built (the ones it has are drawn
    // meanwhile, or its mesh), or they could not be (null: its mesh shows it).
    if (descriptor.source.grid) return volumeTextures.building(shown) ? standIn : null;
    const state = volumeTextures.state(shown, reach, voxelSize, band);
    if (state === 'failed') return null;
    if (state === 'wanted') {
      // Its grid could not be made: its mesh shows it and the mesher says
      // why, rather than another grid's textures for good.
      if (displayConversions.get(own) === false) return null;
      // No grid to build them from (a new detail, a wall given or widened, a
      // project just opened), and no mesh to make the mesher convert it:
      // asked for here, once. Whatever `get` found is drawn meanwhile, and
      // only meanwhile. (It was drawn for good while there was anything to
      // draw: a new detail never shown, a wall undone and redone left on the
      // other band's grid.) Asked for only while textures need it: the page
      // keeps few grids (volume-source.ts), and objects asking for theirs
      // whenever it was gone would push each other's out in turn, for ever.
      if (sdf.drawn.has(mesh) && displayConversions.get(own) === undefined) convertForDisplay(mesh, own);
    }
    // (Meshed, the mesher makes its grid.)
    return standIn;
  };
  // Whether the GPU did not take `textures`, sent in the frame just drawn
  // (volume-textures.ts `drawn`: asked after such a frame only, as reading
  // an error waits for the GPU). One with no memory for a texture says so in
  // an error, which may come with others the calls after it raised: each is
  // read, a few at most. Another may leave the texture without storage and
  // say something else (seen in software WebGL), so after any error the
  // textures themselves are asked. Untried on a GPU that really ran out.
  const volumeRefused = (textures: THREE.Texture[]) => {
    if (gl.isContextLost()) return false;
    const errors = new Set<number>();
    for (let reads = 0, error; reads < 8 && (error = gl.getError()) !== gl.NO_ERROR; reads++) errors.add(error);
    if (errors.has(gl.OUT_OF_MEMORY)) return true;
    return errors.size > 0 && textures.some(texture => {
      const handle = (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture;
      if (!handle) return false;
      renderer.state.bindTexture(gl.TEXTURE_3D, handle);
      return gl.getTexParameter(gl.TEXTURE_3D, gl.TEXTURE_IMMUTABLE_FORMAT) === false;
    });
  };
  const previewVolume = (mesh: THREE.Mesh, reach: number) => {
    const found = volumeFor(mesh, reach);
    if (found) volumesShown.set(mesh.uuid, found); else volumesShown.delete(mesh.uuid);
    if (found === undefined) volumesWaiting = true;
    return found ? found.volume : found;
  };
  // A converted mesh drawn without a mesh, whose textures need a grid the
  // page does not hold, is converted for them: its grid made and kept,
  // nothing meshed. Noted for each source key: true while it is being made,
  // false when no grid came of it (it could not be made, or kept); nothing
  // otherwise.
  const displayConversions = new Map<string, boolean>();
  let displayConverted = 0;
  const convertForDisplay = (mesh: THREE.Mesh, key: string) => {
    displayConversions.set(key, true);
    // (How many were asked for: for tests.)
    viewport.dataset.displayConversions = String(++displayConverted);
    for (const old of displayConversions.keys()) { if (displayConversions.size <= 64) break; if (displayConversions.get(old) === false) displayConversions.delete(old); }
    // (No grid for the settings it still has: it could not be kept. One made for settings it has left since
    // is asked for again if it returns to them.)
    const made = () => {
      const { source } = volumeDescriptor(mesh, objects);
      if (source.key === key && !source.grid) displayConversions.set(key, false); else displayConversions.delete(key);
    };
    convertSDFVolumes([mesh], sdf.meshing, sdfWorker, `display:${mesh.uuid}`, objects).then(made, error => {
      // Superseded by a newer conversion of the same mesh: asked again if still needed.
      if ((error as Error)?.name === 'AbortError') displayConversions.delete(key); else displayConversions.set(key, false);
    }).finally(() => { if (opening && opening.drawn === undefined) opening.grid = performance.now(); invalidate(); });
  };
  const meshWorker = createMeshWorker(report, module);
  // (Its last argument: a mesh that shows a thin shape softened says so in the status line, in the export's words.)
  const sdf = createProgressiveSDF(wasm, objects, report, sdfWorker, invalidate, softened => softenedSaid(softened, nameOf, sceneLength));
  try { sdf.setMeshing(JSON.parse(localStorage.getItem('esper-sdf-meshing-v1') ?? '{}')); } catch { /* Defaults also work without storage. */ }
  const meshModifiers = createModifiers(objects, report, sdf.geometry, sdf.sharedEvaluation, letGo);
  const display = createDisplaySnapshots(scene, objects, meshModifiers.frames);
  // Edges drawn over the surfaces whose wireframe display asks for them.
  const wireOverlay = createWireOverlay(letGo);
  // A shape drawn without a mesh frames by its own extent (worldBounds).
  const frameDisplayed = (meshes: THREE.Mesh[]) => view.frameObjects(meshes.map(mesh => !sdf.drawn.has(mesh) ? display.surface(mesh)
    : isObjectVisible(mesh, objects) && normalizeSDF(mesh.userData.sdf).operation === 'union' ? worldBounds(mesh) : new THREE.Box3()));
  // What framing all frames: not the mood board behind the scene (framed when selected).
  const framedAll = () => objects.filter(mesh => !boards?.isBoard(mesh));
  let meshingBusy = () => false;
  // The GPU drag preview draws every group a gesture changes: no drag meshes.
  let previewHolds = false;
  // The Scale slider held down (an SDF's Blend slider is in Options).
  let sliding = false;
  // The solids the GPU drew in the last frame (their meshes hidden).
  let gpuDrawn = new Set<THREE.Mesh>();
  // Pure SDF (meshes only at import and export): the SDF models drawn
  // without a mesh (see `meshlessModels` below), and those the GPU could not
  // draw in the last frame.
  let undrawn = new Set<THREE.Mesh>();
  let meshlessModels = (): ReadonlySet<THREE.Mesh> => new Set(), hudShown = () => false;
  sdf.setDrawn(() => meshlessModels());
  // Panels due a sync in the next frame (see syncPaletteSoon), and whether
  // the full panel sync is running (it syncs Options and the Inspector itself).
  let paletteDue = false, syncingPalette = false;
  const modifiers = { update() {
    const visibilityChanged = applyObjectVisibility(objects);
    const changed = sdf.update(meshingBusy(), previewHolds && meshingBusy()); meshModifiers.update();
    display.update(sdf.displayGroups);
    // An assembly's shapes only cut: their guides show it (sdf-scope.ts).
    const held = sdfAssemblies(objects.filter(isSDF), objects);
    // One drawn without a mesh shows on the GPU: no cage for a buried one.
    for (const mesh of objects) if (isSDF(mesh)) updateSDFGuide(mesh, held.get(mesh)?.[0]?.operation ?? null, sdf.drawn.has(mesh));
    viewport.dataset.sdfBusy = String(sceneBusy || sdf.busy); viewport.setAttribute('aria-busy', String(sceneBusy || sdf.busy));
    // A new mesh shows in Options and the Inspector as the busy flag clears,
    // once: a full panel sync does both just after this.
    if (changed && !syncingPalette) { objectOptions?.sync(); inspector?.sync(); }
    alignmentControls?.sync();
    if (visibilityChanged) {
      selection.invalidateSurfaceHover();
      tools.setSelected(componentTargets().length ? componentTargets() : visibleSelected());
      outliner.sync(selected);
    }
    const isolated = objects.some(mesh => mesh.userData.isolatedOut === true);
    const isolation = document.querySelector<HTMLElement>('#isolation-indicator');
    if (isolation) isolation.hidden = !isolated;
    viewport.dataset.isolated = String(isolated);
    viewport.dataset.visibleObjects = String(objects.filter(mesh => mesh.visible).length);
  } };
  // (Esper is millimetres: the ball 50 mm across and the box 30 mm, as a new shape is made, which shows them until it is drawn.)
  const sizedTo = (made: THREE.BufferGeometry, across: number) => {
    made.computeBoundingBox(); const size = made.boundingBox!.getSize(new THREE.Vector3()), scale = across / Math.max(size.x, size.y, size.z);
    return made.scale(scale, scale, scale);
  };
  const geometries = { sphere: sizedTo(geometry(0), 2 * NEW_PRIMITIVE_SIZES.sphere.radius!), cube: sizedTo(geometry(1), NEW_PRIMITIVE_SIZES.cube.width!),
    cylinder: createCylinderGeometry(wasm, DEFAULT_CYLINDER), suzanne: suzanneGeometry(), null: createLocatorGeometry() };
  /** A new null's size (its cross): as large as a new shape, 50 mm across. */
  const NULL_SIZE = 25;
  // A session's first conversion waits about a second while the browser
  // compiles the code it runs. An imported mesh is likely to be made an SDF
  // next, so after the first import a small one (Rust's own sphere) is
  // converted and meshed on every worker in the background, and discarded.
  let conversionWarmed = false;
  const warmConversion = () => {
    if (conversionWarmed) return;
    conversionWarmed = true;
    const position = geometries.sphere.getAttribute('position'), positions = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) positions.set([position.getX(i), position.getY(i), position.getZ(i)], i * 3);
    sdfWorker.run({ objects: [{ id: 'warm-conversion', kind: 'sdf-volume', matrix: new THREE.Matrix4().toArray(), parameters: { blend: 0, operation: 'union' },
      volume: { source: { key: 'warm-conversion', positions }, fields: [], settings: defaultVolumeSettings(2 * NEW_PRIMITIVE_SIZES.sphere.radius!) } }],
      settings: normalizeSDFMeshing(sdf.meshing), indexed: true, quality: 'preview', warm: true }, 'warm:conversion')
      .catch(() => { /* A warm-up only compiles code and fills caches. */ });
  };
  type Primitive = keyof typeof geometries;
  type Model = ModelKind;
  let selected: ModelMesh[] = [];
  let activeShading: Shading = 'white';
  /** The ceramic new models take while the active shading is 'ceramic' (and the Clay sheet starts from). */
  let activeCeramic: CeramicSettings = { ...DEFAULT_CERAMIC };
  let uniformScale = 1;
  let spawnScale = 1;
  const wireframe = document.querySelector<HTMLButtonElement>('#wireframe')!;
  const shadingButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-shading]'));
  /** Clay & glaze's trigger (hidden: its command and pin press it), pressed while the selection is ceramic. */
  const ceramicButton = document.querySelector<HTMLButtonElement>('#ceramic-shading')!;
  let ceramicControls: ReturnType<typeof createCeramicControls> | null = null;
  /** The surface the studio ball last showed (its ceramic's key; '' the white glaze). */
  let lightShowing = '';
  /** Whether an environment lights the matcaps now (they are baked: ceramic-materials.ts adopt). */
  let matcapsLit = false;
  /** Whether a render shows its grey ball pass now (set once the render is made). */
  let greyBallShown = () => false;
  const objectNumbers: Record<Model, number> = { sphere: 0, cube: 0, cylinder: 0, suzanne: 0, null: 0, stl: 0, lattice: 0, symmetry: 0, curve: 0, circle: 0, radial: 0, field: 0, scatter: 0, instance: 0,
    'sdf-sphere': 0, 'sdf-cube': 0, 'sdf-cone': 0, 'sdf-cylinder': 0, 'sdf-torus': 0, 'sdf-polygon': 0, 'sdf-volume': 0 };
  let cylinderControls: ReturnType<typeof createCylinderControls> | null = null;
  let cylinderHandles: ReturnType<typeof createCylinderHandles> | null = null;
  let latticeHandles: ReturnType<typeof createLatticeHandles> | null = null;
  let curveEditor: ReturnType<typeof createCurveEditor> | null = null;
  // Where history stood as the Bézier pen began, for Cancel.
  let curvePenMark: number | null = null;
  let polygonEditor: ReturnType<typeof createPolygonEditor> | null = null;
  let screenCut: ReturnType<typeof createScreenCut> | null = null;
  let surfaceDraw: ReturnType<typeof createSurfaceDraw> | null = null;
  let alignmentControls: ReturnType<typeof createAlignmentControls> | null = null;
  let selectionModes: ReturnType<typeof createSelectionModes> | null = null;
  let channels: ReturnType<typeof createChannels> | null = null;
  let objectOptions: ReturnType<typeof createOptions> | null = null;
  let snapping: ReturnType<typeof createSnapping> | null = null;
  let pivotEditor: ReturnType<typeof createPivotEditor> | null = null;
  let creatingCurve = false;
  function finishDrawing() { curveEditor?.finishDrawing(); polygonEditor?.finishDrawing(); if (screenCut?.active) screenCut.cancel(); }
  // The gizmo is away while something is placed or drawn. Not while the cut
  // tool is only held out by Ctrl+Shift: a press on a handle is the gizmo's
  // then (Ctrl+Shift there copies and moves), and the tool gives way.
  function gizmoSuspended(): boolean { return sceneBusy || placementActive() && !screenCut?.momentary || !!surfaceDraw?.active; }
  function placementActive(): boolean { return workplane.placing || !!curveEditor?.drawing || !!polygonEditor?.drawing || !!screenCut?.active; }
  function visibleSelected() { return selected.filter(mesh => mesh.visible); }
  function componentTargets() { return visibleSelected().length ? pivotEditor?.editing ? pivotEditor.targets : latticeHandles?.targets.length ? latticeHandles.targets : polygonEditor?.targets.length ? polygonEditor.targets : curveEditor?.targets ?? [] : []; }
  function applyComponents() { latticeHandles?.applyTransforms(); curveEditor?.applyTransforms(); polygonEditor?.applyTransforms(); pivotEditor?.applyTransforms(); }
  // (An arrow of Matrix's being dragged is a gesture like the rest: set where the preview is made.)
  let matrixDragging: () => boolean = () => false;
  // (Whether the finished render is on show: Matrix's colours are not, then. Set where the render mode is made.)
  let matrixRendering: () => boolean = () => false;
  function hasActiveGesture() { return matrixDragging() || tools.interacting || !!cylinderHandles?.interacting || !!latticeHandles?.interacting || !!curveEditor?.interacting || !!polygonEditor?.interacting || !!selectionModes?.interacting || !!channels?.scrubbing || !!surfaceDraw?.drawing; }
  // A slider dragged (Scale, Blend) changes the scene on every move as a
  // gesture does, but leaves the panels free: the mesher waits for it, and the
  // view draws at its moving resolution, as for a gesture.
  function sliderDragging() { return sliding || !!objectOptions?.sliding; }
  function isInteracting() { return sceneBusy || hasActiveGesture() || !!screenCut?.active; }
  function editableCylinder() {
    return selected.length === 1 && selected[0].visible && selected[0].userData.kind === 'cylinder' ? selected[0] : null;
  }
  function shadingModels() {
    const links = resolveInstanceSources(objects);
    return [...new Set(selected.map(mesh => {
      let model = mesh;
      while (isInstance(model) && links.get(model)) model = links.get(model)! as ModelMesh;
      return model;
    }).filter(mesh => !isLocator(mesh) && !isModifier(mesh) && !isInstance(mesh)))];
  }
  // Only meshes have triangles worth showing: SDFs are drawn from their
  // shapes, so they never show edges, and the Wireframe button steps the
  // selected meshes' displays (wire-display.ts).
  function wireModels() { return shadingModels().filter(mesh => !isSDF(mesh)); }
  // The meshes' wireframe display when they share one (a mixed selection
  // reads as off).
  function selectedWire(meshes: ModelMesh[]): WireDisplay {
    if (!meshes.length) return 'off';
    const mode = wireDisplay(meshes[0].material);
    return meshes.every(mesh => wireDisplay(mesh.material) === mode) ? mode : 'off';
  }
  /** The display a new mesh arrives with: its edges over the shaded surface
   * (a silhouette shows none). */
  const arrivingWire = (shading: Shading): WireDisplay => shading === 'silhouette' ? 'off' : 'shaded';
  /** A new material in a shading (by default the active one): a matcap's copy, or a ceramic's. */
  const shadingMaterial = (shading: Shading = activeShading, ceramic: CeramicSettings = activeCeramic): THREE.MeshMatcapMaterial =>
    shading === 'ceramic' ? ceramics.material(ceramic) : materials[shading].clone();
  /** The matcap new models show (panels showing a model in its look use it). */
  const activeMatcap = () => activeShading === 'ceramic' ? ceramics.texture(activeCeramic) : materials[activeShading].matcap;
  /** The Clay pins' faces: the ceramic new models take (drawn again when it changes). */
  const ceramicPins = new Set<HTMLCanvasElement>();
  let pinsShow = '';
  function drawCeramicPins() {
    const key = ceramicKey(activeCeramic);
    if (key === pinsShow) return;
    pinsShow = key;
    for (const canvas of ceramicPins) if (canvas.isConnected) drawCeramicSwatch(canvas, activeCeramic, 72); else ceramicPins.delete(canvas);
  }
  /** Lets go of the ceramic matcaps no model shows (but for a few kept for undo). */
  const pruneCeramics = () => ceramics.prune(new Set(objects.map(mesh => mesh.material.matcap)));
  /**
   * Shows a ceramic on the selected models (each keeps its edges) and makes
   * it the one new models take; `live` while a control moves (a quick
   * picture). Returns the picture shown.
   */
  function applyCeramic(settings: CeramicSettings, live: boolean): HTMLCanvasElement {
    const texture = live ? ceramics.live(settings) : ceramics.texture(settings);
    for (const mesh of shadingModels()) {
      if (mesh.userData.shading !== 'ceramic') {
        const wire = wireDisplay(mesh.material);
        letGo(mesh.material);
        mesh.material = new THREE.MeshMatcapMaterial();
        setWireDisplay(mesh.material, wire);
        mesh.userData.shading = 'ceramic';
      }
      // (A new texture: the render's key and the meshes' uniforms follow the material's version.)
      mesh.material.matcap = texture; mesh.material.userData.ceramic = { ...settings }; mesh.material.needsUpdate = true;
    }
    activeShading = 'ceramic'; activeCeramic = { ...settings };
    if (!live) { pruneCeramics(); drawCeramicPins(); }
    invalidate();
    return texture.image as HTMLCanvasElement;
  }
  /** A new model's material: the active shading, a mesh's edges on; `mesh`
   * false (an SDF, a null) shows no edges. */
  function modelMaterial(mesh = true) {
    const material = shadingMaterial();
    setWireDisplay(material, mesh ? arrivingWire(activeShading) : 'off');
    return material;
  }

  // A continuous gesture (the gizmo, handles) changes the scene on every
  // pointer move. The live transform fields follow at once; the rest of the
  // panels once, in the next frame, where the frame's own scene update is
  // this one (pointer moves arrive just before frames). Outside a gesture (as
  // one ends, a typed value) everything syncs at once: the finished mesh of
  // a release starts meshing without waiting for a frame.
  function syncPaletteSoon() {
    if (!hasActiveGesture()) { syncPalette(); return; }
    channels?.sync();
    if (!paletteDue) { paletteDue = true; invalidate(); }
  }
  // Panel elements present from the start, looked up once.
  let paletteElements: { addButtons: HTMLButtonElement[]; byId: Map<string, HTMLElement> } | null = null;
  const palette = () => paletteElements ??= { byId: new Map(), addButtons: Array.from(document.querySelectorAll<HTMLButtonElement>(
    '[data-add], [data-add-sdf], #add-symmetry, #add-radial, #add-field, #add-scatter, #add-contour, #add-relief, #add-instance, #add-curve, #add-circle, #add-panel-cut')) };
  const paletteElement = <T extends HTMLElement = HTMLButtonElement>(id: string): T => {
    const { byId } = palette();
    let element = byId.get(id);
    if (!element) { element = document.querySelector<HTMLElement>(`#${id}`)!; byId.set(id, element); }
    return element as T;
  };
  function syncPalette() {
    syncingPalette = true;
    try { modifiers.update(); } finally { syncingPalette = false; }
    paletteDue = false;
    selection.invalidateSurfaceHover();
    const points = componentTargets();
    const scaleTargets = points.length ? points : selected;
    uniformScale = scaleTargets.length ? Math.exp(scaleTargets.reduce((sum, mesh) => {
      const scale = isLocator(mesh) ? getLocatorDisplayScale(mesh) : mesh.scale;
      return sum + Math.log(scaleMagnitude(scale));
    }, 0) / scaleTargets.length) : spawnScale;
    slider.min = String(Math.min(0.25, uniformScale));
    slider.max = String(Math.max(2, uniformScale));
    slider.value = String(uniformScale);
    value.value = `${uniformScale.toFixed(2)}×`;
    const editableMesh = selected.length === 1 && ['stl', 'sphere', 'cube', 'cylinder', 'suzanne'].includes(selected[0].userData.kind);
    for (const id of ['repair-mesh', 'convert-volume']) paletteElement(id).disabled = sceneBusy || !editableMesh;
    paletteElement('mesh-master').disabled = paletteElement('hollower').disabled = sceneBusy || !objects.length;
    for (const id of ['import-stl', 'export-stl']) paletteElement(id).disabled = sceneBusy;
    const models = shadingModels();
    const helperOnly = selected.length > 0 && !models.length;
    const locatorOnly = selected.length > 0 && selected.every(isLocator);
    slider.disabled = sceneBusy || !!pivotEditor?.editing;
    paletteElement('scale-label').textContent = pivotEditor?.editing ? 'Pivot' : points.length ? 'Point scale' : locatorOnly ? 'Null size' : 'Scale';
    slider.title = pivotEditor?.editing ? 'Pivot editing changes position and orientation only' : points.length ? 'Scale selected control points about their shared center'
      : locatorOnly ? 'Resize the plus display only; children keep their size and position' : 'Uniform selection scale';
    if (models.length) {
      activeShading = models[0].userData.shading as Shading;
      if (activeShading === 'ceramic') { activeCeramic = ceramicOf(models[0].material) ?? activeCeramic; drawCeramicPins(); }
    }
    const meshes = wireModels(), wire = selectedWire(meshes);
    wireframe.disabled = sceneBusy || !meshes.length;
    wireframe.setAttribute('aria-pressed', String(wire !== 'off'));
    wireframe.dataset.wire = wire;
    wireframe.textContent = `Wireframe: ${WIRE_LABELS[wire]}`;
    for (const button of shadingButtons) {
      button.disabled = sceneBusy || helperOnly;
      button.setAttribute('aria-pressed', String(!helperOnly && button.dataset.shading === activeShading && models.every(mesh => mesh.userData.shading === activeShading)));
    }
    ceramicButton.disabled = sceneBusy;
    ceramicButton.setAttribute('aria-pressed', String(!helperOnly && activeShading === 'ceramic' && models.every(mesh => mesh.userData.shading === 'ceramic')));
    ceramicControls?.sync();
    // The studio ball shows the selection's surface: baked again when it changes.
    // (A ceramic's own look; a matcap's stand-in while an environment lights the matcaps; else the glazed white.)
    const shading = models[0]?.userData.shading as Shading | undefined, shown = shading === 'ceramic' ? ceramicOf(models[0].material) : null;
    const lightShows = shown ? ceramicKey(shown) : matcapsLit && shading && shading in MATCAP_STAND_INS ? `matcap:${shading}` : '';
    if (lightShows !== lightShowing) { lightShowing = lightShows; light?.refresh(); }
    const cylinder = editableCylinder();
    cylinderControls?.sync(cylinder ? getCylinderParameters(cylinder) : null);
    paletteElement('lattice-hint').hidden = !(selected.length === 1 && selected[0].userData.kind === 'lattice');
    if (selected.length === 1 && selected[0].userData.kind === 'lattice') paletteElement('lattice-size').textContent = latticeDivisions(selected[0]).join('×');
    paletteElement('curve-hint').hidden = !(selected.length === 1 && isCurve(selected[0]));
    paletteElement('lattice-selection').textContent = points.length ? `${points.length} point${points.length === 1 ? '' : 's'} selected` : 'Whole cage';
    paletteElement('add-lattice').disabled = sceneBusy || !withDescendants(selected, objects)
      .some(mesh => !isModifier(mesh) && !isLocator(mesh));
    for (const button of palette().addButtons) button.disabled = sceneBusy;
    channels?.sync();
    objectOptions?.sync(); pivotEditor?.sync();
    alignmentControls?.sync();
    paletteElement('screen-cut').disabled = sceneBusy;
    const visibilityBusy = isInteracting() || placementActive();
    paletteElement('hide-selection').disabled = visibilityBusy || !visibleSelected().length;
    paletteElement('show-selection').disabled = visibilityBusy || !selected.some(mesh => !mesh.visible);
    paletteElement('isolate-selection').disabled = visibilityBusy || !selected.length;
    paletteElement('show-all').disabled = visibilityBusy || !objects.some(mesh => !mesh.visible);
    document.querySelector<HTMLButtonElement>('#exit-isolation')!.disabled = visibilityBusy;
    // (The Scene list's eyes and fold arrows wait on the same. A refresh of the list made while the scene was busy or
    // a handle was dragged greyed them; they answer again from here once neither is so, as these buttons do: after a
    // project opened they used to stay greyed until a row was pressed. outliner.ts unlock.)
    outliner.unlock();
    inspector?.sync();
    // Menus, undo and redo, and tool hints cannot change during a gesture:
    // they sync as it ends (endTransform).
    if (!hasActiveGesture()) { toolContext?.sync(); workspaceUI?.sync(); syncActions(); }
  }
  type SceneState = ReturnType<typeof captureScene>;
  // (Undo keeps the mood board's pictures with the scene, and which
  // document's reference images it had: image-boards.ts. And which project
  // the scene is: `project`, below.)
  type HistoryState = SceneState & { board: BoardHistory | null; references: Readonly<References> | null; matrix: MatrixPins; project: number };
  let history: ReturnType<typeof createHistory<HistoryState>> | null = null;
  // The mesh detail and the workplane are settings, not edits: an undo leaves them as they were last set.
  // But opening a project (Open, Restore, an earlier version) brings the file's with its scene, in one undo step: an
  // undo or a redo across an opening brings back those of the project on the other side, as they were when it was
  // left. (`project`: the one the scene is, each opening a new one; `projects`: how many have been opened.)
  let project = 0, projects = 0;
  const projectSettings = new Map<number, { meshing: { resolution: number; decimation: number }; workplane: { position: number[]; orientation: number[] } }>();
  function leaveProject() {
    const { resolution, decimation } = sdf.meshing;
    const left = { meshing: { resolution, decimation }, workplane: { position: workplane.position.toArray(), orientation: workplane.orientation.toArray() } };
    projectSettings.set(project, left); return left;
  }
  function enterProject(id: number) {
    const left = leaveProject(), kept = projectSettings.get(id);
    project = id;
    if (!kept) return;
    if (JSON.stringify(kept.workplane) !== JSON.stringify(left.workplane)) workplane.restore(kept.workplane.position, kept.workplane.orientation);
    sdf.setMeshing(kept.meshing);
  }
  // Matrix's pulls the user has turned (matrix-pins.ts): the scene's, with
  // its undo and its project file. `matrixPinsChanged` tells the preview
  // (made further down) when an undo or an opened project sets them.
  let matrixPins: MatrixPins = NO_PINS, matrixPinsChanged: (opened?: boolean) => void = () => {};
  // An edit can change what an object is and leave the selection and the hierarchy alone, which are what refresh the
  // Scene list: To SDF makes a mesh an SDF object, and the Inspector sets a shape to Subtract or gives it a wall of its
  // own. Its row kept its old icon until something else refreshed the list. So as each edit is committed, the list
  // writes again the rows that no longer say what their objects are, and no other (`rowsEdited`, set where the list
  // is made: outliner.ts refresh).
  let rowsEdited: () => void = () => {};
  function commitEdit() { history?.commit(); rowsEdited(); projectSession?.scheduleRecovery(); syncActions(); invalidate(); }
  let geometryCommand: AbortController | null = null;
  async function withCurrentGeometry(label: string, action: () => void, required?: THREE.Mesh[]) {
    if (geometryCommand || sceneBusy) return;
    const controller = new AbortController(); geometryCommand = controller;
    const selectionBefore = [...selected], planeBefore = JSON.stringify([workplane.position, workplane.orientation]);
    setSceneBusy(true); const busyOwner = busyRevision; report(`${label} · Waiting for current geometry · Escape cancels`);
    try {
      await sdf.withCurrent(() => {
        if (selectionBefore.length !== selected.length || selectionBefore.some((mesh, i) => mesh !== selected[i]) ||
          planeBefore !== JSON.stringify([workplane.position, workplane.orientation])) throw new DOMException('Command context changed', 'AbortError');
        meshModifiers.update(); report(`${label} · Current geometry ready`); action();
      }, controller.signal, required ?? (selectionBefore.length ? withDescendants(selectionBefore, objects) : objects.filter(mesh => mesh.visible)));
    } catch (error) { report(`${label}: ${error instanceof Error ? error.message : String(error)}`); }
    finally { if (geometryCommand === controller) { geometryCommand = null; if (busyRevision === busyOwner) setSceneBusy(false); } }
  }
  function setSceneBusy(busy: boolean) { busyRevision++; sceneBusy = busy; tools.setSuspended(gizmoSuspended()); syncPalette(); projectSession?.syncBusy(); invalidate(); }
  function beginTransform() { latticeHandles?.beginTransform(); curveEditor?.beginTransform(); polygonEditor?.beginTransform(); pivotEditor?.beginTransform(); history?.begin(); }
  function endTransform() { latticeHandles?.endTransform(); curveEditor?.endTransform(); polygonEditor?.endTransform(); pivotEditor?.endTransform(); snapping?.clear(); commitEdit(); syncPaletteSoon(); }
  const tools = createTools(scene, renderer.domElement, () => view.camera, view.setNavigationEnabled,
    () => { applyComponents(); syncPaletteSoon(); }, beginTransform, endTransform,
    objects, () => workplane.orientation, () => { workplane.cancel(); finishDrawing(); },
    () => { sdf.invalidate(); latticeHandles?.cancelTransform(); curveEditor?.cancelTransform(); polygonEditor?.cancelTransform(); pivotEditor?.cancelTransform(); },
    { beforeTranslate: (position, pointer) => snapping?.snap(position, pointer) ?? { position },
      duplicate: instance => duplicateForDrag(instance), abandonDuplicate: duplicate => abandonDuplicate(duplicate as NonNullable<ReturnType<typeof duplicateForDrag>>),
      onHover: () => invalidate(), blocked: () => !!screenCut?.drawing });
  const workplane = createWorkplane(scene, renderer.domElement, () => { tools.sync(); alignWorkplaneGrid(); projectSession?.scheduleRecovery(); invalidate(); },
    placing => { if (placing) surfaceDraw?.cancel(); tools.setSuspended(gizmoSuspended()); syncPalette(); outliner.sync(selected); }, () => !isInteracting() && !polygonEditor?.drawing && !curveEditor?.drawing);
  showWorkplaneGrid = visible => workplane.setGridVisible(visible);
  setGrid(grid.visible);
  // Picking an instance's source: the next object clicked, in the view or the
  // outliner, becomes the source; the instance stays selected.
  let pickingInstance: ModelMesh | null = null;
  const selection = createSelection(objects, renderer.domElement, () => view.camera, mesh => {
    // (A selection made inside a tool's own undo step, as Create selects its new shape, is that tool's and not the
    // pick: the pick ends there, as Delete ends it.)
    if (pickingInstance && history?.editing) pickingInstance = null;
    if (pickingInstance) {
      const instance = pickingInstance, target = mesh.length === 1 ? mesh[0] as ModelMesh : null;
      pickingInstance = null;
      if (target && target !== instance && objects.includes(instance)) {
        if (instance.userData.kind === 'scatter') setScatterTarget(instance, target.uuid);
        else setInstanceSource(instance, target.uuid);
      }
      selection.select([instance]);
      return;
    }
    // Commit a focused parameter field against its original object first.
    const focused = document.activeElement as HTMLElement;
    if (focused?.closest('#cylinder-controls')) focused.blur();
    if (!creatingCurve && curveEditor?.drawing && selected.length === 1 && isCurve(selected[0]) && !mesh.includes(selected[0])) finishDrawing();
    latticeHandles?.clearSelection(false);
    curveEditor?.clearSelection(false);
    polygonEditor?.clearSelection(false);
    pivotEditor?.clearSelection(false);
    selected = mesh as ModelMesh[];
    tools.setSelected(visibleSelected());
    syncPalette();
    outliner.sync(selected, true);
  }, isInteracting, hit => workplane.pick(hit),
    () => workplane.placing, hit => workplane.hover(hit), display,
    // Shapes drawn on the GPU are picked at the pixel (sdf-raymarch.ts pick),
    // where they are drawn, not by their meshes.
    { available: () => gpuDrawn.size > 0 && raymarch.picks, drawn: mesh => gpuDrawn.has(mesh), standsIn: () => meshlessModels(),
      pick: (x, y, width, height) => raymarch.pick(view.camera, x, y, width, height) });

  const outliner = createOutliner(objects, meshes => selection.select(meshes), (mesh, name) => {
    if (mesh.name === name) return;
    history?.begin();
    mesh.name = name;
    selection.select(selected);
    commitEdit();
  }, renderer.domElement, changeParent, () => isInteracting() || placementActive(), (object, target, before) => {
    if (isInteracting()) return;
    history?.begin();
    const moved = reorderObject(object, target, before, objects);
    commitEdit();
    outliner.sync(selected);
    // A drop where the row already is moves nothing (the Scene list offers no
    // drop into a row's own branch: outliner.ts updateDrop).
    document.querySelector('#status')!.textContent = !moved
      ? `Nothing moved: ${object.name} is already ${target ? `just ${before ? 'before' : 'after'} ${target.name}` : 'last at the scene root'}`
      : target
        ? `Moved ${object.name} ${before ? 'before' : 'after'} ${target.name}`
        : `Moved ${object.name} to scene root`;
  }, { onToggleVisibility: mesh => changeVisibility(() => mesh.visible ? setObjectsHidden([mesh], true) : showObjects([mesh], objects)),
    isVisible: mesh => mesh.visible });
  rowsEdited = () => outliner.refresh();

  function changeVisibility(change: () => number, message = 'Object visibility updated') {
    if (isInteracting() || placementActive()) return;
    history?.begin();
    const changed = change();
    applyObjectVisibility(objects);
    selection.select(visibleSelected());
    modifiers.update(); outliner.sync(selected); syncPalette();
    commitEdit();
    if (changed) report(message);
  }
  document.querySelector<HTMLButtonElement>('#hide-selection')!.onclick = () => changeVisibility(() => setObjectsHidden(selected, true), 'Selection hidden · Use the Outliner eyes or Show All to reveal it');
  document.querySelector<HTMLButtonElement>('#show-selection')!.onclick = () => changeVisibility(() => showObjects(selected, objects), 'Selection shown');
  document.querySelector<HTMLButtonElement>('#isolate-selection')!.onclick = () => changeVisibility(() => isolateSelection(selected, objects), 'Selection isolated · Exit Isolate returns to the scene as it was');
  document.querySelector<HTMLButtonElement>('#exit-isolation')!.onclick = () => changeVisibility(() => exitIsolation(objects), 'Isolation ended · What was hidden stays hidden; Show All reveals it');
  document.querySelector<HTMLButtonElement>('#show-all')!.onclick = () => changeVisibility(() => showAll(objects), 'All objects shown');

  function changeParent(children: THREE.Mesh[], parent: THREE.Mesh | null) {
    if (isInteracting()) return;
    history?.begin();
    const changed = reparent(children, parent, objects);
    modifiers.update();
    commitEdit();
    if (changed) {
      outliner.sync(selected);
      document.querySelector('#status')!.textContent = parent
        ? `Parent: ${parent.name} · ${children.length} object(s) parented`
        : 'Selection moved to scene root';
    } else {
      // reparent() refuses a loop, and changes nothing for objects already
      // where they would go: say which.
      const only = children.length === 1 ? children[0] : null;
      const why = !children.length ? 'nothing is selected.'
        : !children.every(child => parentOf(child, objects) === parent) ? 'cannot parent an object to itself or its descendants.'
        : parent ? (only ? `${only.name} is already a child of ${parent.name}.` : `the other selected objects are already children of ${parent.name}.`)
        : only ? `${only.name} has no parent.` : 'none of the selected objects has a parent.';
      document.querySelector('#status')!.textContent = `Parenting unchanged: ${why}`;
    }
  }

  function alignWorkplaneGrid() {
    grid.position.copy(workplane.position);
    grid.quaternion.copy(workplane.orientation);
    referenceGrid.position.copy(workplane.position);
  }

  /** New models' look (`activeCeramic` is absent in older files). */
  type SceneDefaults = { activeShading: Shading; activeCeramic?: CeramicSettings; defaultWireframe: boolean; spawnScale: number };
  function captureScene() {
    const defaults: SceneDefaults = { activeShading, activeCeramic: { ...activeCeramic }, defaultWireframe: false, spawnScale };
    return {
      objects: captureSceneObjects(objects),
      selected: selected.map(mesh => mesh.uuid),
      points: latticeHandles?.selection ?? null,
      curvePoints: curveEditor?.selection ?? null,
      polygonPoints: polygonEditor?.selection ?? null,
      editingPivot: pivotEditor?.selection ?? null,
      // `defaultWireframe` stays for older versions, which read it as new
      // objects' display: here a new mesh always arrives with its edges on.
      defaults,
    };
  }
  function restoreScene(state: SceneState) {
    selection.select(null);
    sdf.invalidate(); display.dispose();
    for (const mesh of objects) { selection.release(mesh); disposeModifierDisplay(mesh); disposeSDFGuide(mesh); mesh.removeFromParent(); letGo(mesh.material); }
    objects.length = 0;
    ({ activeShading, spawnScale } = state.defaults);
    activeCeramic = parseCeramic(state.defaults.activeCeramic) ?? activeCeramic;
    for (const row of state.objects) {
      const material = shadingMaterial(row.shading, parseCeramic(row.ceramic) ?? DEFAULT_CERAMIC);
      setWireDisplay(material, loadWire(row.wireframe, row.wireframeOn));
      const mesh = restoreSceneObject(row, material);
      // SDFs never show edges, whatever an older file saved for them.
      if (isSDF(mesh)) setWireDisplay(mesh.material, 'off');
      configureAffineBounds(mesh);
      setupLocator(mesh, renderer.domElement);
      setupModifier(mesh, renderer.domElement);
      setupSDFGuide(mesh, renderer.domElement);
      objects.push(mesh);
      scene.add(mesh);
    }
    selection.select(state.selected.map(id => objects.find(mesh => mesh.uuid === id)!).filter(Boolean));
    if (state.points && selected.length === 1 && selected[0].uuid === state.points.id) latticeHandles?.selectPoints(state.points.indices, state.points.weights);
    if (state.curvePoints && selected.length === 1 && selected[0].uuid === state.curvePoints.id) curveEditor?.selectPoints(state.curvePoints.keys, state.curvePoints.weights);
    if (state.polygonPoints && selected.length === 1 && selected[0].uuid === state.polygonPoints.id) polygonEditor?.selectPoints(state.polygonPoints.keys, state.polygonPoints.weights);
    if (state.editingPivot && selected.length === 1 && selected[0].uuid === state.editingPivot) pivotEditor?.restore(selected[0]);
    updateObjectCount();
    pruneCeramics(); drawCeramicPins();
    geometryResources.sync(objects); projectSession?.scheduleRecovery(); invalidate();
  }
  function updateObjectCount() {
    outliner.sync(selected);
    document.querySelector<HTMLOutputElement>('#object-count')!.value = `${objects.length} object${objects.length === 1 ? '' : 's'}`;
    // (The board is one of the objects: deleted, its pictures go with it.)
    imagePanel?.sync();
  }
  function registerObject(mesh: ModelMesh, frame: boolean, name?: string, notify = true) {
    const kind = mesh.userData.kind as Model;
    let number = ++objectNumbers[kind];
    const label = isSDF(mesh) ? `SDF ${kind.slice(4)[0].toUpperCase()}${kind.slice(5)}`
      : kind === 'stl' ? 'STL' : kind[0].toUpperCase() + kind.slice(1);
    let candidate = name ?? `${label} ${number}`;
    while (objects.some(object => object.name === candidate)) {
      number = ++objectNumbers[kind]; candidate = name ? `${name} ${number}` : `${label} ${number}`;
    }
    mesh.name = candidate;
    configureAffineBounds(mesh);
    setupLocator(mesh, renderer.domElement);
    setupModifier(mesh, renderer.domElement);
    setupSDFGuide(mesh, renderer.domElement);
    objects.push(mesh);
    scene.add(mesh);
    applyObjectVisibility(objects);
    if (notify) { selection.select(mesh); updateObjectCount(); }
    if (frame) frameDisplayed(framedAll());
  }
  // A new object out of view says so: it is selected, so F frames it. Adding
  // leaves the working camera where it is.
  function outOfView(mesh: THREE.Mesh) {
    const camera = view.camera; camera.updateMatrixWorld();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const box = new THREE.Box3().setFromObject(mesh);
    return !box.isEmpty() && !frustum.intersectsBox(box);
  }
  function addObject(kind: Primitive, startup = false) {
    if (isInteracting()) return;
    finishDrawing();
    workplane.cancel();
    history?.begin();
    // Geometry is immutable and shared; each object owns its transform/material.
    const material = modelMaterial(kind !== 'null');
    const mesh = new THREE.Mesh(geometries[kind], material);
    mesh.userData = { kind, shading: activeShading };
    if (kind === 'cylinder') mesh.userData.cylinder = { ...DEFAULT_CYLINDER };
    mesh.position.copy(workplane.position);
    mesh.quaternion.copy(workplane.orientation);
    if (isLocator(mesh)) mesh.userData.displayScale = [NULL_SIZE * spawnScale, NULL_SIZE * spawnScale, NULL_SIZE * spawnScale];
    else mesh.scale.setScalar(spawnScale);
    registerObject(mesh, false);
    commitEdit();
    if (!startup && outOfView(mesh)) report(`${mesh.name} is out of view · F frames it`);
  }
  function newSDF(shape: SDFShape) {
    const material = modelMaterial(false);
    // A small Rust-generated surface stays visible during first-time sampling
    // and if a combined rebuild is rejected by its quality/memory limits.
    const seed = shape === 'cone'
      ? createCylinderGeometry(wasm, { ...DEFAULT_CYLINDER, ...NEW_PRIMITIVE_SIZES.cone } as CylinderParameters)
      : shape === 'sphere' || shape === 'cube' || shape === 'cylinder' ? geometries[shape] : sdfSeed();
    const mesh = new THREE.Mesh(seed, material);
    // At Scale 1, with its own sizes in millimetres (sdf-primitives.ts NEW_PRIMITIVE_SIZES), so its boxes read true.
    mesh.userData = { kind: `sdf-${shape}`, shading: activeShading, sdf: { ...NEW_SDF, ...NEW_PRIMITIVE_SIZES[shape] } };
    return mesh;
  }
  function addSDF(shape: SDFShape) {
    if (isInteracting()) return;
    finishDrawing(); workplane.cancel(); history?.begin();
    const mesh = newSDF(shape);
    // (The size Scale gives new objects with nothing selected goes into its sizes: Scale 1, sizes that read true.)
    if (spawnScale !== 1) mesh.userData.sdf = { ...mesh.userData.sdf, ...scaledPrimitiveSizes(NEW_PRIMITIVE_SIZES[shape], spawnScale) };
    mesh.position.copy(workplane.position); mesh.quaternion.copy(workplane.orientation);
    registerObject(mesh, false); modifiers.update(); commitEdit();
    report(outOfView(mesh) ? `${mesh.name} is out of view · F frames it`
      : 'SDF · Move primitives together to merge · Adjust Blend in Options · Buried shapes remain in the Outliner');
  }
  function addPolygon(contour: ContourPoint[], frame: { position: THREE.Vector3; orientation: THREE.Quaternion }): ModelMesh {
    const material = modelMaterial(false);
    const mesh = new THREE.Mesh(sdfSeed(), material);
    mesh.userData = { kind: 'sdf-polygon', shading: activeShading, sdf: { ...NEW_SDF, ...NEW_PRIMITIVE_SIZES.polygon, contour } };
    mesh.position.copy(frame.position); mesh.quaternion.copy(frame.orientation);
    registerObject(mesh, false); modifiers.update(); return mesh;
  }
  // A shape's world box for a new shell's wall (defaultShellWall): a shape drawn without a mesh by its own extent.
  function shellShapeBounds(mesh: THREE.Mesh) { return sdf.drawn.has(mesh) ? worldBounds(mesh) : new THREE.Box3().setFromObject(mesh); }
  // SDFs that only cut: cutters, and the shapes inside a null set to
  // Subtract or Intersect (an assembly, see sdf-scope.ts); not the hidden
  // ones, which take no part.
  function cuttingSDFs() {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    return new Set(models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects)));
  }
  async function cutSDF() {
    if (isInteracting() || !selected.length || !selected.every(isSDF)) return;
    // (A hidden cutter cuts nothing; hidden targets take no part: said, and nothing touched.)
    const refusal = sliceRefusal(selected, objects); if (refusal) { report(`Slice: ${refusal}`); return; }
    workplane.cancel(); finishDrawing();
    const cutter = selected[selected.length - 1];
    const targets = sliceTargets(selected, objects);
    // (Selected hidden targets beside shown ones take no part, and the line says so.)
    const leftOut = sliceLeftOut(selected, objects);
    const cutting = cuttingSDFs();
    const constraints = objects.filter(mesh => cutting.has(mesh) && mesh !== cutter && !targets.includes(mesh));
    slicing = true; setSceneBusy(true);
    report('Slice · Preparing both pieces on the CPU · Escape cancels');
    try {
      // Validate and prepare both pieces before changing the live scene.
      const geometry = await sliceSDFAsync([...targets, ...constraints], cutter, objects, sdf.meshing, sdfWorker, 'slice');
      const materialSource = targets.find(mesh => !cutting.has(mesh)) ?? targets[0];
      const pieces = geometry.map((geometry, index) => {
        const center = geometry.boundingBox!.getCenter(new THREE.Vector3());
        geometry.translate(-center.x, -center.y, -center.z);
        const mesh = new THREE.Mesh(geometry, materialSource.material.clone());
        // Meshes now, so they arrive with their edges on, as any new mesh.
        setWireDisplay(mesh.material, arrivingWire(materialSource.userData.shading as Shading));
        mesh.userData = { kind: 'stl', shading: materialSource.userData.shading }; mesh.position.copy(center);
        mesh.name = `${materialSource.name} · ${index ? 'inside' : 'outside'}`;
        return mesh;
      });
      history?.begin(); selection.select(null);
      const removed = new Set([...targets, cutter]);
      for (const mesh of objects) if (!removed.has(mesh) && removed.has(parentOf(mesh, objects) as ModelMesh)) {
        // Baked helpers remain available at scene root without applying twice.
        // Model children/linked copies follow the outside piece.
        mesh.userData.parentId = isModifier(mesh) ? null : pieces[0].uuid;
      }
      for (const mesh of removed) {
        objects.splice(objects.indexOf(mesh), 1); selection.release(mesh); mesh.removeFromParent(); disposeSDFGuide(mesh); letGo(mesh.material);
      }
      for (const mesh of pieces) registerObject(mesh, false, mesh.name, false);
      updateObjectCount();
      modifiers.update(); selection.select(pieces); commitEdit();
      report(`Slice · Two independent mesh objects created${leftOut ? ` · ${leftOut}` : ''} · Undo restores the editable SDF sources`);
    } catch (error) { report((error as Error)?.name === 'AbortError' ? 'Slice cancelled · Original objects preserved'
      : `Slice: ${error instanceof Error ? error.message : String(error)}`); }
    finally { slicing = false; setSceneBusy(false); }
  }
  function addModifier(kind: 'lattice' | 'symmetry' | 'radial' | 'field' | 'scatter') {
    if (isInteracting() || (kind === 'lattice' && !selected.length)) return;
    finishDrawing();
    workplane.cancel();
    void withCurrentGeometry('Add modifier', () => {
      const targets = selected.filter(mesh => mesh.userData.kind !== 'lattice' && mesh.userData.kind !== 'field');
      if (kind === 'lattice' && !targets.length) return;
      const roots = targets.filter(mesh => !targets.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
      modifiers.update();
      history?.begin();
      const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial());
      mesh.userData = { kind, shading: activeShading };
      mesh.quaternion.copy(workplane.orientation);
      const parent = roots.length && roots.every(object => parentOf(object, objects) === parentOf(roots[0], objects))
        ? parentOf(roots[0], objects) : null;
      mesh.userData.parentId = parent?.uuid ?? null;
      const orientationInverse = new THREE.Matrix4().makeRotationFromQuaternion(mesh.quaternion).invert();
      // (Each model's own extent, the cutters left out: modifierFit.)
      const { bounds, blend } = modifierFit(roots, objects, orientationInverse);
      // A smooth join can bulge past its shapes by a quarter of the blend.
      if (!bounds.isEmpty()) bounds.expandByScalar(blend / 4);
      if (bounds.isEmpty()) bounds.setFromCenterAndSize(workplane.position.clone().applyMatrix4(orientationInverse), new THREE.Vector3(50, 50, 50));
      const size = bounds.getSize(new THREE.Vector3()).max(new THREE.Vector3(2.5, 2.5, 2.5));
      if (kind === 'lattice' || kind === 'field') {
        mesh.position.copy(bounds.getCenter(new THREE.Vector3()).applyQuaternion(mesh.quaternion));
        if (kind === 'lattice') {
          mesh.scale.copy(size.multiplyScalar(1.04));
          // It bends its parent's branch: the one selected object, or a new
          // group holding the selection and the lattice (its siblings).
          mesh.userData.lattice = { offsets: Array(81).fill(0), targets: null } satisfies LatticeData;
          if (roots.length > 1) mesh.userData.parentId = groupUnder(roots, 'Lattice group').uuid;
        } else {
          mesh.userData.field = normalizeField({ ...DEFAULT_FIELD, radius: Math.max(2.5, size.length() / 2) });
          mesh.userData.fieldTargets = targets.length <= 1 ? null : roots.map(object => object.uuid);
        }
        if (targets.length === 1) mesh.userData.parentId = targets[0].uuid;
        else if (kind === 'lattice' && roots.length === 1) mesh.userData.parentId = roots[0].uuid;
      } else {
        mesh.position.copy(roots.length ? roots.reduce((sum, object) => sum.add(object.position), new THREE.Vector3()).divideScalar(roots.length) : workplane.position);
        mesh.userData.symmetrySize = Math.max(size.y, size.z) * .6;
        if (kind === 'radial') mesh.userData.radial = { ...DEFAULT_RADIAL };
        if (kind === 'scatter') mesh.userData.scatter = { ...DEFAULT_SCATTER };
      }
      registerObject(mesh, false);
      if (kind !== 'lattice' && kind !== 'field' && roots.length) reparent(roots, mesh, objects);
      modifiers.update();
      selection.select(mesh);
      commitEdit();
      document.querySelector('#status')!.textContent = kind === 'lattice'
        ? `Lattice${roots.length > 1 ? ' · Grouped with the selection under Lattice group: it bends its siblings' : ''} · Click or Shift-click points · W/E/R transforms selected points · Escape returns to the cage`
        : kind === 'field' ? 'Field · Assign a transform in Options, then move/rotate/scale its influence sphere'
        : kind === 'radial' ? 'Radial · Children repeat around local Y · Count and radius are in Options'
        : kind === 'scatter' ? 'Scatter · Its children are the pieces · Pick the surface to cover in Options (or parent the Scatter to it)'
        : 'Symmetry · Children use local +X mirrored across YZ · Delete keeps the children';
    });
  }
  function addCurve(data: CurveData, kind: 'curve' | 'circle' = 'curve') {
    const parent = selected.length === 1 && !isModifier(selected[0]) && !isLocator(selected[0]) ? selected[0] : null;
    const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial());
    mesh.userData = { kind, shading: activeShading, parentId: parent?.uuid ?? null, curve: data };
    mesh.position.copy(workplane.position);
    mesh.quaternion.copy(workplane.orientation);
    if (kind === 'circle' && parent) mesh.position.copy(parent.position);
    creatingCurve = true;
    try { registerObject(mesh, false); }
    finally { creatingCurve = false; }
    modifiers.update();
    return mesh;
  }
  function setInstanceSource(instance: ModelMesh, id: string | null) {
    history?.begin();
    if (id) instance.userData.instanceSourceId = id; else delete instance.userData.instanceSourceId;
    modifiers.update(); syncPalette(); commitEdit();
    document.querySelector('#status')!.textContent = instance.userData.instanceStatus;
  }
  function setScatterTarget(scatter: ModelMesh, id: string | null) {
    history?.begin();
    scatter.userData.scatter = normalizeScatter({ ...scatter.userData.scatter, targetId: id });
    modifiers.update(); syncPalette(); commitEdit();
  }
  // Escape ends a waiting Pick, but not while a box that holds the page is open (the rename box, which Enter opens for
  // the instance, or Hotkeys): that Escape is the box's, which closes it (or ends the key Hotkeys records), and the Pick
  // waits on.
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && pickingInstance && !boxHoldsPage()) { pickingInstance = null; syncPalette(); event.stopImmediatePropagation(); }
  }, true);
  function addInstance() {
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing(); history?.begin();
    const source = selected.length === 1 && isInstanceSource(selected[0]) ? selected[0] : null;
    const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial());
    mesh.userData = { kind: 'instance', shading: activeShading, parentId: source?.uuid ?? null };
    mesh.position.copy(source?.position ?? workplane.position);
    mesh.quaternion.copy(source?.quaternion ?? workplane.orientation);
    if (source) mesh.scale.copy(source.scale);
    // A source kept as its exact matrix (a turned shape squashed along another axis, group-transform.ts) is drawn
    // from that matrix, not its fields: the instance keeps it too, as a duplicate does, so it sits on its source.
    if (source && !source.matrixAutoUpdate) { mesh.matrixAutoUpdate = false; mesh.matrix.copy(source.matrix); mesh.matrixWorldNeedsUpdate = true; }
    registerObject(mesh, false); modifiers.update(); syncPalette(); commitEdit();
    document.querySelector('#status')!.textContent = mesh.userData.instanceStatus;
  }
  // An in-app clipboard snapshots the object, not its outline/manipulator.
  // Geometry/textures are immutable and shared; transforms/materials are copied.
  let clipboard: ModelMesh[] = [];
  function selectAll(fromOutliner = false) {
    if (latticeHandles?.targets.length) latticeHandles.selectPoints(Array.from({ length: latticeCount(selected[0]) }, (_, i) => i));
    else if (polygonEditor?.targets.length) polygonEditor.selectPoints(polygonEditor.candidates().map(point => point.id));
    else if (curveEditor?.targets.length) curveEditor.selectPoints(curveEditor.candidates().map(point => point.id));
    else selection.select(fromOutliner ? objects : objects.filter(mesh => mesh.visible));
  }
  function clipboardEntries(sources: ModelMesh[]) {
    // (Each entry is told where its original stands in the Scene list now: the copies of lattices and Fields that bend
    // one thing are placed in the order their originals stand in, placeCopies. Told as a property that is not listed
    // among userData's keys: three.js copies userData by the keys listed, so it stays the entry's own, no copy placed
    // carries it, and nothing has to be taken off a copy again.)
    const places = new Map(objects.map((object, place) => [object, place]));
    return withDescendants(sources, objects).map(mesh => {
      const copy = mesh.clone(false);
      copy.material = mesh.material.clone();
      copy.geometry = sourceGeometry(mesh);
      copy.userData.sourceId = mesh.uuid;
      copy.userData.clipboardSelected = sources.includes(mesh);
      Object.defineProperty(copy.userData, 'sourcePlace', { value: places.get(mesh) });
      return copy;
    });
  }
  function copySelection() {
    for (const mesh of clipboard) mesh.material.dispose();
    clipboard = clipboardEntries(selected);
  }
  // Registers copies of clipboard-style entries, relinking parents, lattice and
  // field targets among the copies (object-copies.ts), and selects the copied
  // selection roots. With `inPlace`, a root whose parent is still in the scene
  // stays under it (a duplicate); otherwise it goes to the scene root.
  // Shapes copied together fold as their originals do. Shapes that blend into one form are folded in the order of
  // their ids (sdf.ts), and a copy's ids are fresh: several shapes placed together sorted among themselves in an order
  // of their own, so where shapes of different blends met, the copy's surface was not quite its original's (a paste,
  // a duplicate, Emboss's copy, and a Slice, whose other side is such a copy). Where two shapes or more are placed
  // together, every entry is cloned first, each copy drawing the id it always drew, and the shapes' ids are dealt out
  // among them in the order of their originals' ids (`sourceId`), as sdf.ts's collator sorts them, before any copy is
  // registered: nothing reads an id that is not the copy's own. Every other copy keeps the id it drew, and one shape
  // alone is placed as it always was.
  // The same for groups that cut (a null set to Subtract or Intersect, one cutting shape each: sdf-scope.ts), among
  // themselves: where two of them meet they cut in the order of their ids (sdfScopeEncode gives them their bits by it).
  // (Registering makes a copy's cross, ring, cage or frame, which draws an id of its own: where ids are dealt, those
  // are drawn after the copies' ids instead of between them, as many in all.)
  // Lattices and Fields bend a copy in the order their originals bend its original, too. They bend in the order they
  // stand in the Scene list, and copies are listed level by level: a ball in a group inside a group, a Field in each,
  // the inner one made first, was bent the other way round as a copy. Where the copies of two that bend one thing
  // stand otherwise than their originals, the copies' places among themselves, last in the list as ever, are given
  // anew, every row where the list showed it (object-copies.ts). Names, ids, links and the selection are as they were.
  function placeCopies(entries: ModelMesh[], inPlace = false) {
    const cloned = (mesh: ModelMesh) => { const copy = mesh.clone(false); copy.material = mesh.material.clone(); return copy; };
    const placed = (copy: ModelMesh) => { registerObject(copy, false, undefined, false); return copy; };
    const cuts = (entry: ModelMesh) => entry.userData.kind === 'null' && (entry.userData.sdf?.operation === 'subtract' || entry.userData.sdf?.operation === 'intersect');
    // (Those of a kind whose originals are told, by their places among the entries; a kind with fewer than two has nothing to deal.)
    const told = (kind: (entry: ModelMesh) => boolean) => entries.flatMap((entry, i) => kind(entry) && typeof entry.userData.sourceId === 'string' ? [i] : []);
    const dealt = entries.length > 1 ? [told(isSDF), told(cuts)].filter(set => set.length > 1) : [];
    let copies: ModelMesh[];
    if (dealt.length) {
      copies = entries.map(cloned);
      const collator = new Intl.Collator();
      for (const set of dealt) {
        const fresh = set.map(i => copies[i].uuid).sort(collator.compare);
        [...set].sort((a, b) => collator.compare(entries[a].userData.sourceId, entries[b].userData.sourceId)).forEach((i, rank) => { copies[i].uuid = fresh[rank]; });
      }
      copies.forEach(placed);
    } else copies = entries.map(mesh => placed(cloned(mesh)));
    // (`stood`: the copies in the order they are to stand in, where lattices and Fields among them would bend in
    // another order than their originals; they are the last of the list, and are put there in that order.)
    const stood = relinkCopies(copies, inPlace ? objects : undefined, entries), from = objects.length - copies.length;
    if (stood && copies.every((copy, i) => objects[from + i] === copy)) stood.forEach((copy, i) => { objects[from + i] = copy; });
    leaveIsolationBehind(copies, objects);
    modifiers.update();
    selection.select(copies.filter(mesh => mesh.userData.clipboardSelected));
    updateObjectCount();
    return copies;
  }
  function pasteSelection() {
    history?.begin();
    // (A ceramic copied a while ago shows its picture as the library keeps it now: while nothing showed it, that
    // picture kept an earlier light, or was let go.)
    for (const entry of clipboard) {
      const ceramic = entry.userData.shading === 'ceramic' ? ceramicOf(entry.material) : null;
      if (ceramic) entry.material.matcap = ceramics.texture(ceramic);
    }
    placeCopies(clipboard);
    commitEdit();
  }
  // Shift+drag on a transform handle: duplicate in place inside the edit the
  // drag is about to open, so the copy and its transform undo together. The
  // clipboard is untouched.
  function duplicateForDrag(instance = false) {
    if (!selected.length || componentTargets().length) return null;
    if (instance) return instancesForDrag();
    history?.begin();
    const entries = clipboardEntries(selected), copies = placeCopies(entries, true);
    for (const entry of entries) entry.material.dispose();
    return { copies, originals: entries.filter(entry => entry.userData.clipboardSelected).map(entry => objects.find(mesh => mesh.uuid === entry.userData.sourceId)!).filter(Boolean) };
  }
  // Alt+Shift+drag: an instance of each selected root (a group brings its whole
  // hierarchy), placed on it, selected, and moved by the drag.
  function instancesForDrag() {
    const roots = selected.filter(mesh => !selected.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
    if (!roots.length) return null;
    history?.begin();
    const copies = roots.map(root => {
      const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial()) as ModelMesh;
      mesh.userData = { kind: 'instance', shading: activeShading, parentId: root.userData.parentId ?? null, instanceSourceId: root.uuid };
      mesh.position.copy(root.position); mesh.quaternion.copy(root.quaternion); mesh.scale.copy(root.scale);
      // (One kept as its exact matrix gives the instance that matrix, as in addInstance.)
      if (!root.matrixAutoUpdate) { mesh.matrixAutoUpdate = false; mesh.matrix.copy(root.matrix); mesh.matrixWorldNeedsUpdate = true; }
      registerObject(mesh, false);
      return mesh;
    });
    modifiers.update();
    selection.select(copies);
    return { copies, originals: roots };
  }
  // A Shift+click on a handle that never moved leaves no stacked duplicate.
  function abandonDuplicate(duplicate: { copies: ModelMesh[]; originals: ModelMesh[] }) {
    selection.select(duplicate.originals);
    removeObjects(duplicate.copies);
  }
  function removeObjects(removed: ModelMesh[]) {
    for (const mesh of objects) if (!removed.includes(mesh)) {
      let parent = parentOf(mesh, objects);
      while (parent && removed.includes(parent)) parent = parentOf(parent, objects);
      mesh.userData.parentId = parent?.uuid ?? null;
    }
    for (const mesh of removed) {
      dropFromList(mesh, objects);
      mesh.removeFromParent();
      selection.release(mesh);
      disposeModifierDisplay(mesh);
      disposeSDFGuide(mesh);
      letGo(mesh.material);
    }
    updateObjectCount();
    modifiers.update();
  }
  // An object's extent in world space: an SDF's own shape, a mesh's surface,
  // a helper's position.
  function worldBounds(mesh: THREE.Mesh) {
    mesh.updateWorldMatrix(true, false);
    if (isSDF(mesh)) {
      const local = mesh.userData.kind === 'sdf-volume'
        ? (sourceGeometry(mesh).boundingBox ?? (sourceGeometry(mesh).computeBoundingBox(), sourceGeometry(mesh).boundingBox!))
        : primitiveBounds(mesh.userData.kind, mesh.userData.sdf);
      if (!local.isEmpty()) return local.clone().applyMatrix4(mesh.matrixWorld);
    } else if (!isModifier(mesh) && !isLocator(mesh)) {
      const geometry = mesh.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (geometry.boundingBox && !geometry.boundingBox.isEmpty()) return geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
    }
    return new THREE.Box3().setFromCenterAndSize(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), new THREE.Vector3());
  }
  // A new null named `name` holding `members` (the topmost of them), at their
  // shared parent's level (or the scene root when parents differ) and at the
  // centre of what they hold. Part of the caller's edit.
  function groupUnder(members: ModelMesh[], name = 'Group') {
    const roots = members.filter(mesh => !members.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
    const parent = roots.length && roots.every(mesh => parentOf(mesh, objects) === parentOf(roots[0], objects)) ? parentOf(roots[0], objects) : null;
    const group = new THREE.Mesh(geometries.null, shadingMaterial());
    group.userData = { kind: 'null', shading: activeShading, parentId: parent?.uuid ?? null, displayScale: [NULL_SIZE * spawnScale, NULL_SIZE * spawnScale, NULL_SIZE * spawnScale] };
    withDescendants(roots, objects).reduce((box, mesh) => box.union(worldBounds(mesh)), new THREE.Box3()).getCenter(group.position);
    registerObject(group, false, name, false);
    reparent(roots, group, objects);
    return group;
  }
  // G: the selection goes into a new Group null.
  function groupSelection() {
    if (isInteracting() || !selected.length) return;
    history?.begin();
    const group = groupUnder([...selected]);
    modifiers.update(); selection.select(group); updateObjectCount(); commitEdit();
    const ungroup = keysFor('ungroup-selection')[0];
    report(`Group · ${group.name} holds the selection${ungroup ? ` · ${ungroup} ungroups it` : ''}`);
  }
  // An SDF shell: the SDF shapes go into a new null set to Shell
  // (sdf-scope.ts), hollowed to `wall` as they are, live: they stay
  // editable, and a cutter opens the wall where it passes. With nothing
  // selected, the scene's. Refused, saying why, where something solid is no
  // SDF (a mesh: To SDF makes one of it, or the Hollower hollows it). The
  // Hollower's Bake SDF is the other way to an SDF hollow: one new object
  // of the form as it looks, walled across what its cutters cut.
  function shellSelection(): { group: ModelMesh } | { refused: string } {
    if (isInteracting()) return { refused: 'Finish what is in progress first.' };
    const chosen = shellForm(selected, objects).filter(mesh => !isModifier(mesh) || isLocator(mesh));
    const members = withDescendants(chosen, objects);
    // (A cutting group's shapes are set to Add too, but they only bite: sdfAddingSolids.)
    const solids = sdfAddingSolids(members.filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union'), objects);
    if (!solids.length) {
      // (With nothing selected it takes what is shown, shellForm. Where every shape that would add to a form is hidden,
      // there are shapes all the same: it says they are hidden, not that there are none.)
      const adding = selected.length ? [] : sdfAddingSolids(objects.filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union'), objects);
      return { refused: adding.length && adding.every(mesh => isObjectHidden(mesh, objects))
        ? 'Nothing shown to hollow: the SDF shapes are hidden (show them, or select them).'
        : 'No SDF shapes to hollow: an SDF shell hollows SDF shapes (To SDF makes one of a mesh).' };
    }
    const mesh = members.find(object => !isSDF(object) && !isLocator(object) && !isModifier(object));
    if (mesh) return { refused: `${mesh.name} is a mesh: To SDF makes an SDF of it first, or the Hollower's Bake mesh hollows it as a mesh.` };
    history?.begin();
    const group = groupUnder(chosen, 'Shell');
    group.userData.sdf = normalizeShellSDF({ operation: 'shell' }, defaultShellWall(group, objects, shellShapeBounds));
    modifiers.update(); selection.select(group); updateObjectCount(); commitEdit();
    return { group };
  }
  function shellCommand() {
    const done = shellSelection();
    if ('refused' in done) { report(`Shell · ${done.refused}`); return; }
    report(`Shell · ${done.group.name} hollows its SDFs to a ${formatLength(done.group.userData.sdf.wall)} wall · the Inspector sets it; a shape set to Subtract opens it`);
  }
  // A Panel cut (a null set to Panel, sdf-scope.ts) through the middle of
  // the selected SDFs (or the scene's), level with the workplane, its square
  // about as wide as they are.
  function addPanelCut() {
    if (isInteracting()) return;
    finishDrawing(); workplane.cancel();
    const chosen = selected.length ? withDescendants(selected.filter(mesh => !isPanelNull(mesh)), objects) : [];
    const pool = sdfAddingSolids((chosen.length ? chosen : objects).filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union' && isObjectVisible(mesh, objects)), objects);
    const box = sdfSolidBounds(pool);
    history?.begin();
    const cut = new THREE.Mesh(geometries.null, shadingMaterial());
    const size = box.isEmpty() ? NULL_SIZE * spawnScale * 2 : Math.max(...box.getSize(new THREE.Vector3()).toArray()) * 1.25;
    cut.userData = { kind: 'null', shading: activeShading, parentId: null, displayScale: [size, size, size],
      sdf: normalizePanelSDF({ operation: 'panel', joint: 'keys' }, panelDefaults(pool, objects)) };
    if (box.isEmpty()) cut.position.copy(workplane.position); else box.getCenter(cut.position);
    cut.quaternion.copy(workplane.orientation);
    const number = objects.filter(isPanelNull).length + 1;
    registerObject(cut, false, `Panel Cut ${number}`, false);
    modifiers.update(); selection.select(cut); updateObjectCount(); commitEdit();
    report('Panel cut · Move and rotate it to where the form should part (W, E); add more for more pieces; Make Panels (Inspector) cuts them all');
  }
  // Make Panels: the form cut along every Panel cut (panel-cuts.ts), each
  // piece a mesh of its own with the cuts' joints, spread a little apart to
  // show them; the form and the cuts are hidden, and one Undo brings them
  // back. The form: the selected SDFs (the cuts aside), or the scene's.
  // While it runs, Escape (keydown below) stops it: `stopPanels`.
  let panelling = false, stopPanels: (() => void) | null = null;
  async function makePanels() {
    if (isInteracting() || panelling) return;
    const cuts = objects.filter(mesh => isPanelNull(mesh) && isObjectVisible(mesh, objects));
    if (!cuts.length) { report('Make Panels · Add a Panel cut first (Create, Panel cut) and place it across the form'); return; }
    const chosen = selected.filter(mesh => !isPanelNull(mesh));
    const cutting = cuttingSDFs();
    const targets = (chosen.length ? withDescendants(chosen, objects) : objects)
      .filter(mesh => isSDF(mesh) && !cutting.has(mesh) && isObjectVisible(mesh, objects));
    if (!targets.length) { report('Make Panels · No SDF form to cut: select one, or nothing for the scene'); return; }
    const constraints = objects.filter(mesh => cutting.has(mesh)), parts = [...targets, ...constraints];
    // A lattice that bends the finished surface leaves no field to cut where it shows.
    if (sdfBentWhole(parts, objects).size) { report('Make Panels · A lattice bends the finished surface of this form: its pieces would not lie where it shows (Split into Two can cut one in two)'); return; }
    // Primitives' field here; with converted meshes or bent primitives, the worker's.
    // (Its shapes are packed here, which refuses what the mesher only reports, such as more groups with their own
    // cutters than can meet: said as this command's own message, not as an unexpected error.)
    let primitive: ReturnType<typeof sdfFieldAt>;
    try { primitive = sdfFieldAt(wasm as unknown as SDFWasm, parts, objects); }
    catch (error) { report(`Make Panels · ${error instanceof Error ? error.message : String(error)}`); return; }
    // Those mesh on one lattice across the form, which small keys would make
    // finer than any RAM allowance holds (key size / 28 everywhere).
    const keyed = cuts.filter(cut => normalizePanelSDF(cut.userData.sdf)?.joint === 'keys');
    if (!primitive && keyed.length) {
      report(`Make Panels · Keys need finer sampling than a form holding a converted mesh or a bent shape can be meshed at yet: set ${keyed.map(cut => cut.name).join(', ')} to Butt to cut it into pieces`);
      return;
    }
    const formField: FieldAt = primitive ?? sdfFieldAtAsync(parts, objects, sdfWorker, sdf.meshing);
    workplane.cancel(); finishDrawing();
    panelling = true; setSceneBusy(true);
    // Escape: the piece being meshed is cancelled at once; the search stops at its next request for the field.
    let cancelled = false, meshing = '';
    stopPanels = () => { cancelled = true; if (meshing) sdfWorker.cancel?.(meshing); };
    const stopped = () => { if (cancelled) throw Object.assign(new Error('Make Panels cancelled'), { name: 'AbortError' }); };
    const field: FieldAt = (points, reach) => { stopped(); return formField(points, reach); };
    report('Make Panels · Finding the pieces and their keys… · Escape cancels');
    try {
      const planes = cuts.map(cut => panelPlane(cut, normalizePanelSDF(cut.userData.sdf)!));
      const bounds = sdfSolidBounds(targets), size = bounds.getSize(new THREE.Vector3());
      const walls = [...sdfShells(targets, objects).values()].flat().map(shell => shell.wall);
      const step = Math.min(walls.length ? Math.min(...walls) / 2 : Infinity, Math.max(size.x, size.y, size.z) / 64);
      const padded = bounds.clone().expandByScalar(step);
      // (Where the form reaches past its shapes' box, searched on as far as a Field or lattice can pull it.)
      const pieces = await panelPieces(planes, field, padded, step, bendReach(targets, objects));
      if (pieces.length < 2) throw new Error('the Panel cuts do not cross the form: move them through it');
      const keys = await panelKeys(planes, field, padded), reach = 4 * size.length() + 1;
      const formCentre = bounds.getCenter(new THREE.Vector3());
      // (`kept`: the sides of the pieces that meshed, beside their geometries.)
      const geometries: THREE.BufferGeometry[] = [], kept: typeof pieces = [];
      try {
        for (const [i, sides] of pieces.entries()) {
          stopped();
          report(`Make Panels · Meshing piece ${i + 1} of ${pieces.length}… · Escape cancels`);
          const { shapes, nulls } = pieceCutters(planes, keys, sides, reach, formCentre);
          meshing = `panels-${i}`;
          const surfaces = await meshSDFAsync([...parts, ...shapes], sdf.meshing, undefined, sdfWorker, false,
            meshing, 'export', [...objects, ...nulls, ...shapes]);
          const geometry = bakeSDFPiece(surfaces, targets, objects);
          if (geometry) { geometries.push(geometry); kept.push(sides); }
        }
      } catch (error) { geometries.forEach(geometry => geometry.dispose()); throw error; }
      const named = (plane: typeof planes[number]) => objects.find(mesh => mesh.uuid === plane.id)?.name ?? 'a cut';
      // A piece found but meshed to nothing (the cap a cut just below the top of a form takes off, or the slab between
      // two cuts close together, thinner than the mesher's cells) is lost. The cuts that cut it off are named: one it
      // meets a piece made across, or one whose pieces on a side all came to nothing. They do not miss the form, and
      // smaller keys would not bring it back; a finer mesh detail may (the mesher's grid is set by the form, not the
      // cut, and the thinnest caps make nothing at any detail), and moving the cut does. The line speaks of the pieces
      // made, and counts the pieces lost.
      const lost = pieces.filter(sides => !kept.includes(sides));
      const thin = planes.filter((_, index) => (planeCrosses(pieces, index) && !planeCrosses(kept, index))
        || lost.some(sides => kept.some(other => other.every((above, k) => (above === sides[k]) === (k !== index))))).map(named);
      const them = lost.length === 1 ? 'it' : 'them', moved = thin.length === 1 ? 'the cut' : 'the cuts';
      const tooThin = `${thin.join(', ')} ${thin.length === 1 ? 'cuts' : 'cut'} off ${lost.length === 1 ? 'a piece' : 'pieces'} too thin to make `
        + (targets.some(mesh => mesh.userData.kind === 'sdf-volume') ? `at this detail: a finer Detail on the converted mesh (Inspector) may keep ${them}, or move ${moved}`
          : sdf.meshing.resolution >= 4 ? `even at the highest Primitive mesh detail (View): move ${moved}`
          : `at this Primitive mesh detail (View): a higher one may keep ${them}, or move ${moved}`);
      if (geometries.length < 2) {
        geometries.forEach(geometry => geometry.dispose());
        throw new Error(thin.length ? tooThin : 'the Panel cuts do not cross the form: move them through it');
      }
      const source = targets[0], form = parentOf(source, objects)?.name ?? source.name;
      const center = bounds.getCenter(new THREE.Vector3()), gap = Math.max(size.x, size.y, size.z) * .08;
      const names = pieceNames(geometries.length);
      const made = geometries.map(geometry => {
        const middle = geometry.boundingBox!.getCenter(new THREE.Vector3());
        geometry.translate(-middle.x, -middle.y, -middle.z);
        const mesh = new THREE.Mesh(geometry, source.material.clone());
        setWireDisplay(mesh.material, arrivingWire(source.userData.shading as Shading));
        mesh.userData = { kind: 'stl', shading: source.userData.shading };
        const away = middle.clone().sub(center);
        if (away.lengthSq() > 1e-12) away.setLength(gap);
        mesh.position.copy(middle).add(away);
        return mesh;
      });
      history?.begin(); selection.select(null);
      setObjectsHidden([...targets, ...cuts], true);
      for (const [index, mesh] of made.entries()) registerObject(mesh, false, `${form} · ${names[index]}`, false);
      applyObjectVisibility(objects);
      updateObjectCount(); modifiers.update(); selection.select(made); commitEdit();
      const keyed = planes.filter(plane => plane.settings.joint === 'keys');
      // (A cut that misses the form has no keys either, but smaller keys would not help it.)
      const missing = planes.filter((_, index) => !planeCrosses(pieces, index)).map(named);
      // (Nor one on another cut, which keeps its keys off both: a cut on an earlier one, where either has keys.)
      const stacked = planes.flatMap((plane, index) => {
        const under = planes.find((other, k) => k < index && samePlane(other, plane));
        return under && planeCrosses(kept, index) && (keyed.includes(plane) || keyed.includes(under)) ? [[plane, under]] : [];
      });
      const roomless = keyed.filter(plane => planeCrosses(kept, planes.indexOf(plane)) && !keys.some(key => planes[key.plane] === plane)
        && !stacked.some(pair => pair.includes(plane))).map(named);
      report(`Make Panels · ${made.length} panels${keyed.length ? `, ${keys.length} ${keys.length === 1 ? 'key' : 'keys'}` : ''}, spread a little apart · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing`
        + (roomless.length ? ` · No room for keys at ${roomless.join(', ')}: smaller keys fit a thinner wall` : '')
        + (stacked.length ? ` · ${stacked.map(([plane, under]) => `${named(plane)} lies on ${named(under)}`).join(', ')}: move or turn ${stacked.length === 1 ? 'it' : 'them'}` : '')
        + (thin.length ? ` · ${tooThin}` : '')
        + (missing.length ? ` · ${missing.join(', ')} ${missing.length === 1 ? 'misses' : 'miss'} the form and cut nothing` : ''));
    } catch (error) {
      report((error as Error)?.name === 'AbortError' ? 'Make Panels cancelled · the form is as it was'
        : `Make Panels · ${error instanceof Error ? error.message : String(error)}`);
    } finally { panelling = false; stopPanels = null; setSceneBusy(false); }
  }
  // Make blocks (docs/matrix-blocks.md, step 5): the blocks or the pieces with their backs that Matrix's Wall shows,
  // made on Matrix's worker as closed solids (matrix-make.ts) and added under a new group named for the form, one
  // object a piece, at the mould's size (Stats' size basis and the clay's shrinkage), beside the form (matrix-kept.ts).
  // The form stays as it is: it is not hidden, grouped or changed. One Undo takes the set away. A press while they
  // are made stops it, as Escape does; nothing is added then. Pieces in doubt ask for a second press first. With the
  // Mother tick and pieces with backs, the mother mould's halves come too, each section an object in the same group
  // (docs/matrix-mother.md, step 5).
  let makeAsked = '', makeWaiting = false;
  async function makeBlocks() {
    if (matrixPreview.making) { matrixPreview.cancelMake(); report('Make blocks cancelled · nothing was added'); return; }
    if (makeWaiting) { report('Make blocks · The set just made waits to be added until what is under way is finished'); return; }
    if (isInteracting()) return;
    const state = matrixPreview.makeState();
    if (!state.ready) { report(`Make blocks · ${state.why}`); return; }
    if (state.doubt.length && makeAsked !== state.key) {
      makeAsked = state.key;
      const grouped = new Map<string, number[]>();
      for (const { piece, words } of state.doubt) grouped.set(words, [...(grouped.get(words) ?? []), piece + 1]);
      const said = [...grouped].map(([words, pieces]) => `${pieces.length === 1 ? `piece ${pieces[0]}` : `pieces ${pieces.slice(0, -1).join(', ')} and ${pieces.at(-1)}`} (${words})`).join('; ');
      report(`Make blocks · In doubt: ${said}. Press Make blocks again to make them anyway: the doubt goes into their names`);
      return;
    }
    makeAsked = '';
    const started = performance.now();
    report('Make blocks · Checking the form once more, then closing each piece… press Cancel (or Escape) to stop');
    try {
      // (The preview passes on only this press's progress, and none once it has stopped: a late word never covers "cancelled".)
      const { made, signature, scale: madeAt, cut, as: madeAs } = await matrixPreview.make((done, total) => report(`Make blocks · ${done} of ${total} made… press Cancel (or Escape) to stop`));
      if ('refused' in made) { report(`Make blocks · Nothing made: ${made.refused}`); return; }
      if (!made.solids.some(solid => !solid.failed && solid.triangles > 0)) {
        report(`Make blocks · Nothing added: ${made.solids.map(solid => `piece ${solid.piece + 1}: ${solid.failed || 'nothing of it was meshed'}`).join('; ')}`);
        return;
      }
      const parts = sdfAddingParts(matrixParts(), objects);
      const bounds = sdfSolidBounds(parts);
      // (With the mother mould's halves, the pieces and halves together at the size the halves were cut and checked for
      // the printer at, the press's (pick 51): the preview refuses them only where Stats' size basis changed meanwhile
      // and the halves would be cut otherwise at the size it gives now.)
      const scale = made.mother && 'sections' in made.mother ? madeAt : mouldScale(hud.basis, STANDARD_104.shrinkage);
      // (Named for the form: the one group its shapes are all in, or its one shape; otherwise "Form".)
      const roots = [...new Set(parts.map(mesh => { let root: ModelMesh = mesh; for (let up = parentOf(root, objects) as ModelMesh | null; up; up = parentOf(up, objects) as ModelMesh | null) root = up; return root; }))];
      const form = roots.length === 1 ? roots[0].name : 'Form';
      // (Clear of the form by a wall's thickness: 25 mm.)
      const gap = 25;
      // (Pressed again, past those of the sets already made from this form that stand in its way, each where it stands
      // now, clear of each by the same gap (pick 44): a set is known by its group's name, as keptSet names it; hidden, it
      // still counts. A group with no pieces under it, only groups or nothing (its pieces deleted, the group kept),
      // stands in no one's way: an empty box, which still counts in the new set's number.)
      const before = objects.filter(mesh => isLocator(mesh) && keptNamed(mesh.name, form)).map(group => {
        const held = withDescendants([group], objects);
        return { name: group.name, bounds: held.some(mesh => !isLocator(mesh)) ? held.reduce((box, mesh) => box.union(worldBounds(mesh)), new THREE.Box3()) : new THREE.Box3() };
      });
      const set = keptSet(made, form, bounds, gap, scale, before);
      // (Added only once nothing else is under way: a drag or a stroke begun while the blocks were made has its own undo
      // step, and the set never joins it. Waited for a frame at a time; if the form changed meanwhile, nothing is added.)
      if (isInteracting() || history?.editing) report('Make blocks · Made: added as soon as what is under way is finished');
      makeWaiting = true;
      // (The step begins with the selection there was, which Undo puts back, and ends with the set selected, which Redo
      // selects again.)
      let keptGroup: ModelMesh | null = null;
      const added = await addKeptWhenFree<ModelMesh>(set, {
        busy: () => isInteracting() || !!history?.editing || matrixPreview.dragging,
        // (A set with the mother mould's halves: also the Mother tick and Stats' size basis as at the press, where the
        // halves would be cut otherwise; said in words. And for any set, the pieces slider, the buttons' and joggle's
        // sizes and the Wall and Mother ticks as at the press, said in words too.)
        stale: () => !matrixPreview.stillShows(signature) || matrixPreview.halvesStale(cut, madeAt) || matrixPreview.madeUnlike(madeAs),
        wait: () => new Promise(resolve => requestAnimationFrame(() => resolve())),
        begin: () => { history?.begin(); selection.select(null); },
        group: (name, position) => {
          const group = new THREE.Mesh(geometries.null, shadingMaterial());
          group.userData = { kind: 'null', shading: activeShading, parentId: null, displayScale: [NULL_SIZE * spawnScale, NULL_SIZE * spawnScale, NULL_SIZE * spawnScale] };
          group.position.copy(position);
          registerObject(group, false, name, false);
          keptGroup = group;
          return group;
        },
        piece: (piece, group, name) => {
          const mesh = new THREE.Mesh(piece.geometry, modelMaterial());
          mesh.userData = { kind: 'stl', shading: activeShading, parentId: group.uuid };
          mesh.position.copy(piece.position);
          registerObject(mesh, false, name, false);
          return mesh;
        },
        commit: () => { applyObjectVisibility(objects); updateObjectCount(); modifiers.update(); if (keptGroup) selection.select(keptGroup); commitEdit(); },
      });
      makeWaiting = false;
      if ('refused' in added) { for (const piece of set.pieces) piece.geometry.dispose(); report(`Make blocks · ${added.refused}`); return; }
      report(keptSaid(set, made, 'mm', (performance.now() - started) / 1000));
    } catch (error) {
      makeWaiting = false;
      const message = error instanceof Error ? error.message.replace(/^Matrix: /, '') : String(error);
      report((error as Error)?.name === 'AbortError' ? (/changed/.test(message) ? `Make blocks stopped · ${message}; nothing was added` : 'Make blocks cancelled · nothing was added')
        : `Make blocks · ${message}`);
    }
  }
  // Alt+G: selected nulls go away; what they held moves up a level, unchanged.
  function ungroupSelection() {
    const groups = selected.filter(isLocator);
    if (isInteracting() || !groups.length) { if (!groups.length) report('Ungroup: select a group (a null) first'); return; }
    history?.begin();
    const freed = objects.filter(mesh => !groups.includes(mesh) && groups.some(group => mesh.userData.parentId === group.uuid));
    selection.select(null);
    removeObjects(groups);
    selection.select(freed.filter(mesh => objects.includes(mesh)));
    commitEdit();
    report(`Ungroup · ${groups.length === 1 ? groups[0].name : `${groups.length} groups`} removed · ${freed.length} object(s) kept where they were`);
  }
  function deleteSelection() {
    // A source pick still waiting ends here: the deselection below would
    // otherwise be taken as the pick and select the instance again, just
    // before it is removed.
    pickingInstance = null;
    history?.begin();
    const removed = [...new Set(selected.flatMap(mesh => isModifier(mesh) ? [mesh] : withDescendants([mesh], objects)))];
    selection.select(null);
    removeObjects(removed);
    commitEdit();
  }
  window.addEventListener('keydown', event => {
    // Escape stops the work under way, but not while a box that holds the page is open (a modal dialog: the rename
    // box, Hotkeys, the cheatsheet): that Escape is the box's, which closes it, and the work goes on, as the cut tools
    // leave a box its keys (typedIn, screen-cut.ts). Typed in the box or not: when Hotkeys redraws its rows (a key set
    // or taken off), the focus falls from the box to the page, and the browser still closes the box. (Not every
    // dialog: Settings is one, and an Escape typed in it docked stops the work, as one from the view or an Inspector
    // field does.) The key's repeats while it is held are the same press: once its first closed the box, they find
    // none open, and leave the work alone too.
    const stops = event.key === 'Escape' && !event.repeat && !boxHoldsPage();
    if (stops && geometryCommand) { event.preventDefault(); geometryCommand.abort(); return; }
    // (Make blocks under way: stopped, and nothing is added.)
    if (stops && matrixPreview.making) { event.preventDefault(); matrixPreview.cancelMake(); report('Make blocks cancelled · nothing was added'); return; }
    // (Make Panels under way: stopped, and the form is as it was.)
    if (stops && stopPanels) { event.preventDefault(); stopPanels(); return; }
    // (The Hollower's bake is cancelled by its closing, which Escape does: hollower-panel.ts.)
    if (stops && (volumeConversionKey || meshOperation || exporting || slicing) && !baking?.panel) {
      event.preventDefault();
      cancelBake();
      if (meshOperation) { ioVersion++; cancelFileRead?.(); meshWorker.cancel(); }
      if (volumeConversionKey) sdfWorker.cancel?.(volumeConversionKey);
      if (conversionRepairing) { ioVersion++; meshWorker.cancel(); }
      if (exporting) sdfWorker.cancel?.('export');
      if (slicing) sdfWorker.cancel?.('slice');
      return;
    }
    const target = event.target as HTMLElement;
    // (Keys typed in a field or a box are theirs, and every key while a box that holds the page is open, though the
    // focus has fallen from it to the page, as it does when Hotkeys redraws its rows: Delete or Ctrl+Z there must not
    // act on the scene beneath the box.)
    if (event.repeat || isInteracting() || target.isContentEditable ||
      target.closest('input, select, textarea, dialog') || boxHoldsPage()) return;
    const key = event.key.toLowerCase();
    if ((curveEditor?.drawing || polygonEditor?.drawing) && ['z', 'a', 'p', 'c', 'v', 'delete', 'backspace'].includes(key)) finishDrawing();
    // Keys come from the keymap (Settings → Hotkeys); these are the defaults'
    // own rules, such as Enter renaming only from the viewport or Outliner.
    const objectKeys = ['delete-selection', 'parent-selection', 'unparent-selection', 'group-selection', 'ungroup-selection', 'rename-selection', 'copy-selection', 'paste'];
    if (matches(event, 'undo')) {
      event.preventDefault(); history?.undo();
    } else if (matches(event, 'redo')) {
      event.preventDefault(); history?.redo();
    } else if (matches(event, 'select-all')) {
      event.preventDefault();
      selectAll(!!target.closest('#object-list'));
    } else if (componentTargets().length && objectKeys.some(id => matches(event, id))) {
      event.preventDefault();
      document.querySelector('#status')!.textContent = 'Point selection active · Press Escape or select the object in the Outliner for object operations';
    } else if (matches(event, 'unparent-selection')) {
      event.preventDefault();
      changeParent(selected, null);
    } else if (matches(event, 'parent-selection')) {
      event.preventDefault();
      if (selected.length > 1) changeParent(selected.slice(0, -1), selected[selected.length - 1]);
    } else if (matches(event, 'group-selection')) {
      event.preventDefault();
      if (selected.length) groupSelection(); else report('Group: select the objects to group first');
    } else if (matches(event, 'ungroup-selection')) {
      event.preventDefault();
      ungroupSelection();
    } else if (matches(event, 'rename-selection') && (target === renderer.domElement || !!target.closest('#object-list'))) {
      event.preventDefault();
      // (Not over the open marking menu: the rename box would lie on top of it. The menu takes Enter itself; a key such
      // as F2, given to Rename in Hotkeys, it lets by.)
      if (!markingMenu?.isOpen) outliner.renameSelection();
    } else if (matches(event, 'form-only')) {
      event.preventDefault();
      report(toggleFormOnly() ? `Form only · The grid and the guides are hidden · ${keysFor('form-only')[0] ?? 'H'} shows them again` : 'The grid and the guides are back as they were');
    } else if (matches(event, 'toggle-board') && boards?.present) {
      event.preventDefault();
      boards.toggle();
      report(`Mood board ${boards.shown ? 'shown' : 'hidden'}`);
    } else if (matches(event, 'frame-selection')) {
      event.preventDefault();
      frameDisplayed(selected.length ? withDescendants(selected, objects) : framedAll());
    } else if (matches(event, 'copy-selection') && selected.length) {
      event.preventDefault();
      copySelection();
    } else if (matches(event, 'paste') && clipboard.length) {
      event.preventDefault();
      pasteSelection();
    } else if (matches(event, 'delete-selection') && selected.length) {
      event.preventDefault();
      deleteSelection();
    }
  });
  addObject('suzanne', true);
  history = createHistory<HistoryState>(() => ({ ...captureScene(), board: boards?.historyState() ?? null, references: boards?.references ?? null, matrix: matrixPins, project }),
    state => {
      if (state.project !== project) enterProject(state.project);
      restoreScene(state); boards?.restoreHistory(state.board, state.references); matrixPins = state.matrix ?? NO_PINS; matrixPinsChanged();
    },
    state => sceneHistoryKey(state) + boardHistoryKey(state.board, state.references) + pinsKey(state.matrix ?? NO_PINS), boardHistoryMemory);
  document.querySelector<HTMLButtonElement>('#reset')!.onclick = () => { view.reset(); frameDisplayed(framedAll()); };
  const status = document.querySelector<HTMLElement>('#status')!;
  const floorButton = document.querySelector<HTMLButtonElement>('#drop-to-floor')!;
  floorButton.disabled = false;
  floorButton.onclick = () => {
    if (isInteracting() || !objects.length) return;
    void withCurrentGeometry('Drop to Floor', () => {
      const targets = selected.length ? selected : objects;
      // A selected descendant travels with its selected ancestor, only once.
      const roots = targets.filter(mesh => {
        for (let parent = parentOf(mesh, objects); parent; parent = parentOf(parent, objects)) {
          if (targets.includes(parent)) return false;
        }
        return true;
      });
      history?.begin();
      // (`found`: whether anything could be measured, kept for the words below, so nothing is measured twice.)
      const branches = roots.map(mesh => withDescendants([mesh], objects)), found: { measured?: boolean } = {};
      const moved = dropToFloor(branches, workplane, objects, found);
      // (Points chosen on a dropped shape, a polygon's or a curve's, go down with it: chosen again where they now
      // are, the move arrows on them, and a nudge moves them by the nudge alone.)
      if (moved) for (const editor of [polygonEditor, curveEditor]) { const points = editor?.selection; if (points) editor!.selectPoints(points.keys, points.weights); }
      // (So do a lattice's, when a shape under it brings it down, and the pivot while Edit Pivot is on: its move arrows
      // are put back on it.)
      if (moved) { const points = latticeHandles?.selection; if (points) latticeHandles!.selectPoints(points.indices, points.weights); pivotEditor?.reseat(); }
      commitEdit();
      tools.sync();
      syncPalette();
      selection.invalidateSurfaceHover();
      alignWorkplaneGrid();
      setGrid(true);
      // (Nothing moved: on the workplane already, or why there was nothing to put down: a cutter, a path, a hidden pick.)
      status.textContent = moved ? `Dropped ${moved} object branch${moved === 1 ? '' : 'es'} onto the workplane`
        : notDropped(branches, workplane, objects, selected.length > 0, found.measured);
    }, withDescendants(selected.length ? selected : objects, objects).filter(mesh => mesh.visible && isObjectVisible(mesh, objects)));
  };
  const fileInput = document.querySelector<HTMLInputElement>('#stl-file')!;
  const importButton = document.querySelector<HTMLButtonElement>('#import-stl')!;
  const exportButton = document.querySelector<HTMLButtonElement>('#export-stl')!;
  importButton.disabled = exportButton.disabled = false;
  importButton.onclick = () => { if (!isInteracting()) fileInput.click(); };
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (isInteracting()) { fileInput.value = ''; return; }
    workplane.cancel(); finishDrawing();
    const version = ++ioVersion;
    meshOperation = 'import'; setSceneBusy(true);
    status.textContent = `Importing ${file.name} · Escape cancels`;
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        cancelFileRead = () => reject(Object.assign(new Error('Import cancelled'), { name: 'AbortError' }));
      });
      // Too large a file or too many triangles is told from its size and
      // header, before a hundred megabytes of it are read. An STL, an OBJ
      // and a 3MF all become the same imported mesh, its surface only.
      const format = meshFormat(file.name);
      const refusal = meshFileRefusal(format, file.size, await Promise.race([file.slice(0, 84).arrayBuffer(), cancelled]));
      if (refusal) throw new Error(refusal);
      const bytes = await Promise.race([file.arrayBuffer(), cancelled]);
      cancelFileRead = undefined;
      if (version !== ioVersion) throw Object.assign(new Error('Import cancelled'), { name: 'AbortError' });
      const { data, note } = await meshWorker.import(bytes, format);
      if (version !== ioVersion) throw Object.assign(new Error('Import cancelled'), { name: 'AbortError' });
      const geometry = geometryFromMeshData(data);
      const material = modelMaterial();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData = { kind: 'stl', shading: activeShading };
      mesh.position.copy(workplane.position);
      mesh.quaternion.copy(workplane.orientation);
      history?.begin();
      registerObject(mesh, false, meshFileName(file.name) || `Imported ${format.toUpperCase()}`);
      commitEdit();
      frameDisplayed([mesh]);
      status.textContent = `Imported ${file.name}${note ? ` · ${note}` : ''}`;
      warmConversion();
    } catch (error) {
      status.textContent = (error as Error)?.name === 'AbortError' ? 'Import cancelled'
        : `Unable to import: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      fileInput.value = ''; // Allow choosing the same file again.
      cancelFileRead = undefined;
      meshOperation = null; setSceneBusy(false);
    }
  };
  document.querySelector<HTMLButtonElement>('#repair-mesh')!.onclick = async () => {
    if (isInteracting() || selected.length !== 1) return;
    const mesh = selected[0];
    if (!['stl', 'sphere', 'cube', 'cylinder', 'suzanne'].includes(mesh.userData.kind)) return;
    workplane.cancel(); finishDrawing();
    const source = sourceGeometry(mesh), version = ++ioVersion;
    meshOperation = 'repair'; setSceneBusy(true);
    report('Repairing mesh on the CPU · Escape cancels');
    try {
      const result = await meshWorker.repair(dataFromGeometry(source));
      if (version !== ioVersion) throw Object.assign(new Error('Repair cancelled'), { name: 'AbortError' });
      const repair = result.report;
      if (!repair.closed) {
        const issues = [repair.boundaryEdges ? `${repair.boundaryEdges} boundary edges` : '',
          repair.nonManifoldEdges ? `${repair.nonManifoldEdges} nonmanifold edges` : '',
          repair.inconsistentEdges ? `${repair.inconsistentEdges} inconsistent edges` : ''].filter(Boolean);
        const reason = repair.warnings.find(warning => warning.startsWith('Opening skipped:'))
          ?? repair.warnings.find(warning => !warning.startsWith('Self-intersections'));
        const remaining = issues.length ? `${issues.join(' · ')} remain after the attempted repair` : 'No reliable solid';
        report(`Repair incomplete · ${remaining}${reason ? ` · ${reason}` : ''} · Original mesh preserved`);
        return;
      }
      if (!repair.changed) { report('Mesh already closed · No repair needed'); return; }
      const geometry = geometryFromMeshData(result.data);
      markRepairedGeometry(geometry, source, repair);
      history?.begin(); mesh.geometry = geometry;
      modifiers.update(); tools.sync(); selection.invalidateSurfaceHover(); commitEdit();
      report(repairSummary(repair));
    } catch (error) {
      report((error as Error)?.name === 'AbortError' ? 'Mesh repair cancelled · Original mesh preserved'
        : `Unable to repair: ${error instanceof Error ? error.message : String(error)} · Original mesh preserved`);
    } finally { meshOperation = null; setSceneBusy(false); }
  };
  document.querySelector<HTMLButtonElement>('#convert-volume')!.onclick = async () => {
    if (isInteracting() || selected.length !== 1) return;
    const mesh = selected[0];
    if (!['stl', 'sphere', 'cube', 'cylinder', 'suzanne'].includes(mesh.userData.kind)) return;
    workplane.cancel(); finishDrawing();
    volumeConversionKey = `convert:${mesh.uuid}`;
    setSceneBusy(true);
    report('Volume · Checking and converting the source mesh on the CPU · Escape cancels');
    const version = ++ioVersion, original = mesh.geometry;
    let repaired: THREE.BufferGeometry | null = null, repairNote = '';
    // A mesh that was shaded smooth (Suzanne) relied on its normals to look
    // smooth: it is rounded first (smooth-source.ts; Smooth in the Inspector
    // turns that off). One that was not (an STL, a mesh decimated for flat
    // faces) is converted as modelled, and Smooth turns it on.
    const smooth = sourceShadedSmooth(mesh);
    // The GPU display's far texture needs the source's tree: its worker
    // builds it while the grid is made.
    if (sdfDisplayOn()) volumeTextures.prepare(volumeSourcePositions(mesh, smooth));
    try {
      let converted;
      try { converted = await prepareVolumeConversion(mesh, objects, sdf.meshing, sdfWorker, volumeConversionKey, { smooth }); }
      catch (error) {
        // An open, inconsistently wound or degenerate mesh (Suzanne's eye
        // holes) is repaired, as Repair Mesh would, and converted again; one
        // Undo restores the original. A valid mesh never pays for the repair.
        if (!/closed and consistently wound|degenerate triangle|no reliable enclosed volume/.test(error instanceof Error ? error.message : '')) throw error;
        if (version !== ioVersion) throw Object.assign(new Error('Conversion cancelled'), { name: 'AbortError' });
        const source = sourceGeometry(mesh);
        report('Volume · The mesh is open; repairing a copy before converting · Escape cancels');
        conversionRepairing = true;
        let checked;
        try { checked = await meshWorker.repair(dataFromGeometry(source)); }
        finally { conversionRepairing = false; }
        if (version !== ioVersion) throw Object.assign(new Error('Conversion cancelled'), { name: 'AbortError' });
        if (!checked.report.closed || !checked.report.changed) throw new Error('Mesh must be closed and consistently wound, and the automatic repair could not close it. Try Repair Mesh for details');
        repaired = geometryFromMeshData(checked.data);
        markRepairedGeometry(repaired, source, checked.report);
        repairNote = repairSummary(checked.report).replace(/^Mesh repaired · /, 'Repaired first: ').replace(/ · Original retained \(Undo\)/, '');
        mesh.geometry = repaired;
        if (sdfDisplayOn()) volumeTextures.prepare(volumeSourcePositions(mesh, smooth));
        try { converted = await prepareVolumeConversion(mesh, objects, sdf.meshing, sdfWorker, volumeConversionKey, { smooth }); }
        finally { mesh.geometry = original; }
      }
      history?.begin();
      // Commit only a validated source; original buffers and graph identity stay.
      if (repaired) mesh.geometry = repaired;
      mesh.userData.kind = 'sdf-volume';
      // An SDF now: drawn from its volume, it shows no edges (undo restores them).
      setWireDisplay(mesh.material, 'off');
      mesh.userData.volume = converted.settings; mesh.userData.volumeMetrics = converted.metrics;
      mesh.userData.sdf = { blend: 0, operation: 'union' };
      setupSDFGuide(mesh, renderer.domElement);
      modifiers.update(); commitEdit();
      report(`Volume · Converted${repairNote ? ` · ${repairNote}` : ''}${converted.settings.smooth && sourceSmoothPieces(mesh) > 1 ? ' · Smoothed first, as it was shaded (Smooth in the Inspector)' : ''} · Undo restores the mesh · Detail is in Options`);
    } catch (error) {
      if (repaired && mesh.geometry === repaired) mesh.geometry = original;
      report((error as Error)?.name === 'AbortError' ? 'Volume conversion cancelled'
        : `Unable to convert: ${error instanceof Error ? error.message : String(error)} · Original mesh preserved`);
    } finally { volumeConversionKey = null; setSceneBusy(false); }
  };
  // What Export STL writes for the selection (nothing selected: the scene);
  // Mesh Master starts from the same triangles. A bake gives the selection
  // it read (`chosen`), its own mesh detail (`meshing`) and the cutters it
  // leaves cutting (`spared`: bakeSubject).
  async function selectionSTL(chosen: readonly ModelMesh[] = selected, meshing: Partial<SDFMeshing> = sdf.meshing, spared?: ReadonlySet<THREE.Mesh>): Promise<DataView<ArrayBuffer>> {
    // Export only the requested dependencies. An unrelated failed volume must
    // not block an ordinary mesh or a valid selected SDF component.
    modifiers.update();
    const meshes = exportObjects(chosen, objects);
    // Remesh a selected SDF subset on its own, so it exports a complete union
    // rather than open ownership fragments from its unselected neighbors.
    const sdfSelection = exportSDFSources(meshes, objects, isSDF);
    // The file is written in the mesh worker: a large one would hold up the
    // page for a second or more (STLExporter, then the clean-up of SDF surfaces).
    if (!sdfSelection.length) return meshWorker.stl(stlSurfaces(meshes, MAX_VOLUME_MEMORY_MB), MAX_VOLUME_MEMORY_MB);
    // Include operator constraints even when only an additive target is
    // selected. They define that target's current solid, not extra exports.
    const cutting = cuttingSDFs(), constraints = objects.filter(mesh => cutting.has(mesh) && !sdfSelection.includes(mesh) && !spared?.has(mesh));
    const surfaces = await meshExportSDFs(meshes, sdfSelection, constraints, objects.filter(mesh => cutting.has(mesh) && !spared?.has(mesh)), objects,
      models => meshSDFAsync(models, meshing, undefined, sdfWorker, false, 'export', 'export', objects, 0, true));
    const proxies = objects.map(object => {
      const proxy = object.clone(false); proxy.uuid = object.uuid;
      proxy.geometry = sourceGeometry(object); proxy.material = object.material.clone();
      return proxy;
    });
    const evaluator = createModifiers(proxies, report, proxy => {
      const original = objects.find(mesh => mesh.uuid === proxy.uuid)!;
      return surfaces.get(original) ?? sdf.geometry(original);
    });
    let parts: STLSurface[];
    try {
      evaluator.update();
      // Baked Slice pieces can accompany live SDFs. Keep their STL cleanup
      // allowance consistent with exporting the same pieces on their own.
      parts = stlSurfaces(proxies.filter(proxy => meshes.some(mesh => mesh.uuid === proxy.uuid)), MAX_VOLUME_MEMORY_MB);
    } finally {
      proxies.forEach(proxy => proxy.material.dispose()); proxies.length = 0; evaluator.update();
      surfaces.forEach(geometry => geometry.dispose());
    }
    return meshWorker.stl(parts, MAX_VOLUME_MEMORY_MB);
  }
  exportButton.onclick = async () => {
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing();
    exporting = true; setSceneBusy(true);
    try {
      downloadSTL(await selectionSTL());
      const meshes = exportObjects(selected, objects);
      // A volume scene too large for its RAM allowance, or for the mesher, at
      // the chosen detail was exported more coarsely; say so, and how to get
      // full detail where an allowance gives it.
      const exported = objects.flatMap(mesh => mesh.userData.volumeMetrics?.quality === 'export' && (mesh.userData.volumeMetrics.coarsened ?? 1) > 1
        ? [mesh.userData.volumeMetrics as VolumeMetrics] : []);
      const coarsened = Math.max(1, ...exported.map(metrics => metrics.coarsened ?? 1)), cells = exported.some(metrics => metrics.coarsenedFor === 'cells');
      // Thin shapes that were given fewer steps than they asked for, so that the form beside them could be exported at all.
      const softened = meshes.flatMap(mesh => mesh.userData.volumeMetrics?.quality === 'export' ? [(mesh.userData.volumeMetrics as VolumeMetrics).softened] : []).find(Boolean);
      // Finer where detailed: how much of the form it meshed finer (rust/src/adaptive.rs).
      const refined = meshes.flatMap(mesh => mesh.userData.volumeMetrics?.quality === 'export' ? [(mesh.userData.volumeMetrics as VolumeMetrics).refined ?? []].flat() : []);
      const finerNote = refined.length ? ` · Finer where detailed: ${refined.reduce((sum, r) => sum + r.cells, 0).toLocaleString()} cells meshed twice as finely, ${refined.reduce((sum, r) => sum + r.before, 0).toLocaleString()} triangles became ${refined.reduce((sum, r) => sum + r.after, 0).toLocaleString()}` : '';
      status.textContent = `Exported ${meshes.filter(mesh => !isLocator(mesh) && !isModifier(mesh)).length} mesh object(s) to esper.stl in millimetres${coarsened > 1
        ? cells ? ` · Sampled ${coarsened.toFixed(1)}× coarser: one lattice spans the form, and the mesher takes at most 8 million cells`
          : ` · Volumes sampled ${coarsened.toFixed(1)}× coarser to fit the RAM allowance; raise it in the Inspector for full detail` : ''}${softenedNote(softened, nameOf, sceneLength)}${finerNote}`;
    } catch (error) {
      status.textContent = (error as Error)?.name === 'AbortError' ? 'STL export cancelled'
        : `Unable to export: ${error instanceof Error ? error.message : String(error)}`;
    } finally { exporting = false; setSceneBusy(false); }
  };
  // Cutters that cut whatever they meet at the scene's root: with no group
  // of their own, or in a cutting null with none (sdf-scope.ts).
  function rootCutters() {
    const models = objects.filter(isSDF), paths = sdfScopeGroups(models, objects), held = sdfAssemblies(models, objects);
    return [...cuttingSDFs()].filter(mesh => held.has(mesh) ? held.get(mesh)![0].scope === null : !paths.get(mesh)?.length);
  }
  // Those of `cutters` near enough to the world box `box` to cut what fills
  // it: within their blend of it (their cutting null's, where that is
  // wider), and `slack` more.
  function cuttersNear(cutters: readonly ModelMesh[], box: THREE.Box3, slack = 0) {
    const held = sdfAssemblies(objects.filter(isSDF), objects);
    return cutters.filter(cutter => worldBounds(cutter).expandByScalar(Math.max(normalizeSDF(cutter.userData.sdf).blend, ...(held.get(cutter) ?? []).map(assembly => assembly.blend)) + slack).intersectsBox(box));
  }
  // What a bake (the Bake SDF command's, the Hollower's) stands in for, read
  // before any meshing, as the selection can change while that runs. `form`:
  // the selection, or with nothing selected the scene's top-level objects
  // that are shown and hold something exported (not an empty null, a mood
  // board, or what is hidden already). `sources`: the SDFs its mesh is made
  // of. `held`: the finest detail a To SDF object among them holds, in scene
  // units (one scaled unevenly: as fine as keeps the count of its voxels).
  // `walled`: some of them are hollowed already (a Shell, a wall of their own).
  // `blend`: the largest blend among its solids. A group meets what is around
  // it with that (its neighbours, and the cutters that cut it:
  // rust/src/sdf.rs scoped_group), so the new object takes it, and what
  // stays live around it meets it as it met the form.
  // `spared`: a cutter at the scene's root that is not part of the form will
  // reach the new object too, which lands at the root; baked in as well, it
  // would cut twice (a smooth one deeper than before: 8% of a sphere's volume
  // gone in one measured case). So it is left out of the bake's mesh and goes
  // on cutting, live (those of them that reach the form are named when it is
  // baked: cuttersNear). Cutters grouped with the form's shapes stop reaching
  // what is baked, and are baked in; so are those the form holds.
  const listed = (meshes: readonly THREE.Mesh[]) => meshes.length <= 2 ? meshes.map(mesh => mesh.name).join(' and ') : `${meshes[0].name} and ${meshes.length - 1} more`;
  type BakeSubject = { chosen: ModelMesh[]; form: ModelMesh[]; label: string; written: ModelMesh[]; sources: ModelMesh[]; spared: ModelMesh[];
    held: { voxel: number; name: string } | null; walled: boolean; blend: number };
  function bakeSubject(): BakeSubject {
    const chosen = [...selected], written = exportObjects(chosen, objects).filter(mesh => !isLocator(mesh) && !isModifier(mesh)), holds = new Set(written);
    const form = shellForm(chosen, objects).filter(root => !isObjectHidden(root, objects) && withDescendants([root], objects).some(mesh => holds.has(mesh)));
    const label = chosen.length ? listed(written) : 'The scene';
    const sources = exportSDFSources(written, objects, isSDF), stowed = new Set(withDescendants(form, objects));
    let held: BakeSubject['held'] = null;
    for (const mesh of sources) if (mesh.userData.kind === 'sdf-volume') {
      mesh.updateWorldMatrix(true, false);
      const voxel = normalizeVolumeSettings(mesh.userData.volume).voxelSize * Math.cbrt(Math.abs(mesh.matrixWorld.determinant()));
      if (voxel > 0 && !(held && held.voxel <= voxel)) held = { voxel, name: mesh.name };
    }
    const cutting = sdfAssemblies(objects.filter(isSDF), objects);
    const blend = Math.max(0, ...sources.map(mesh => normalizeSDF(mesh.userData.sdf)).filter((sdf, i) => sdf.operation === 'union' && !cutting.has(sources[i])).map(sdf => sdf.blend));
    return { chosen, form, label, written, sources, spared: rootCutters().filter(mesh => !stowed.has(mesh) && !sources.includes(mesh)), held, walled: sdfShells(sources, objects).size > 0, blend };
  }
  // Mesh Master (mesh-master-panel.ts) and the Hollower (hollower-panel.ts)
  // start from what Export STL would write, hold the scene still while open,
  // show their own meshes and bake new mesh objects.
  // What the Hollower was opened on (bakeSubject), for its bakes: the
  // selection changes while it is open (its own Bake mesh selects the baked
  // mesh, a click in the Scene list another object). Cutters at the scene's
  // root can cut the form it shows without being part of it. The Hollower shows the form as they cut it, a wall around
  // each cut, and its bakes make what it shows: those that cut nothing else
  // (`panelOwn`) are hidden with what the form was made of, since left
  // cutting they would cut the baked wall again (a blended cut eats into it:
  // 8% more of a sphere, measured). One that cuts other shapes too stays,
  // for them, and so still reaches what is baked: said before and after.
  let panelSubject: BakeSubject | null = null, panelOwn: ModelMesh[] = [];
  async function collectExport(hollowing = false) {
    const subject = bakeSubject();
    if (hollowing) { panelSubject = subject; panelStowed = null; panelOwn = []; }
    const positions = stlTriangles(await selectionSTL(subject.chosen));
    if (!hollowing || !subject.spared.length) return { positions, label: subject.label };
    // (Those that reach the form as collected, with a voxel's slack: a cut face lies on its cutter's own surface.)
    const box = new THREE.Box3().setFromArray(positions), cutters = cuttersNear(subject.spared, box, hollowVoxelSize(box.getSize(new THREE.Vector3()).toArray()));
    if (!cutters.length) return { positions, label: subject.label };
    const one = cutters.length === 1;
    // (A mesh is cut by nothing, until it is an SDF.)
    if (!subject.sources.length) return { positions, label: subject.label,
      note: `${listed(cutters)} will cut what Bake SDF makes of this form, as ${one ? 'it cuts every SDF it reaches' : 'they cut every SDF they reach'} (hide ${one ? 'it' : 'them'} first to keep the form whole)` };
    // Its own: a plain cutter (not one of a cutting null's) that reaches no other solid that is shown and stays.
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects), form = new Set<THREE.Mesh>(withDescendants(subject.form, objects));
    const others = models.filter(model => !form.has(model) && !subject.sources.includes(model as ModelMesh) && !held.has(model)
      && normalizeSDF(model.userData.sdf).operation === 'union' && isObjectVisible(model, objects));
    panelOwn = cutters.filter(cutter => !held.has(cutter) && !others.some(other => cuttersNear([cutter], worldBounds(other)).length));
    const kept = cutters.filter(cutter => !panelOwn.includes(cutter)), notes: string[] = [];
    if (panelOwn.length) { const one = panelOwn.length === 1; notes.push(`${listed(panelOwn)} ${one ? 'cuts' : 'cut'} this form: a bake keeps the cut as shown, walled, and hides ${one ? 'it' : 'them'} with the originals (to open the wall there instead, cut the baked form)`); }
    if (kept.length) { const one = kept.length === 1; notes.push(`${listed(kept)} ${one ? 'cuts' : 'cut'} this form and other shapes: a bake keeps the cut as shown, walled, and ${one ? 'it stays' : 'they stay'}, still reaching what is baked`); }
    return { positions, label: subject.label, note: notes.join('. ') };
  }
  function holdForPanel() {
    if (isInteracting()) return false;
    workplane.cancel(); finishDrawing(); setSceneBusy(true);
    return true;
  }
  function meshFromTriangles(positions: Float32Array, index: Uint32Array) {
    // Flat, as the panels show it and as an STL holds it: corners apart, a normal per triangle.
    const flat = new Float32Array(index.length * 3), normals = new Float32Array(index.length * 3);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = 0; t < index.length; t += 3) {
      a.fromArray(positions, index[t] * 3); b.fromArray(positions, index[t + 1] * 3); c.fromArray(positions, index[t + 2] * 3);
      const n = new THREE.Vector3().subVectors(b, a).cross(c.clone().sub(a)).normalize();
      for (let k = 0; k < 3; k++) {
        flat.set(positions.subarray(index[t + k] * 3, index[t + k] * 3 + 3), (t + k) * 3);
        normals.set([n.x, n.y, n.z], (t + k) * 3);
      }
    }
    const mesh = new THREE.Mesh(geometryFromMeshData({ positions: flat, normals }), modelMaterial());
    mesh.geometry.computeBoundingBox(); mesh.geometry.computeBoundingSphere();
    mesh.userData = { kind: 'stl', shading: activeShading };
    return mesh;
  }
  // What a bake stands in for (`form`) goes into one group, hidden (hidden,
  // it takes no part in the scene: nothing of it blends with or cuts the
  // baked form), less anything no longer in the scene. Part of the caller's
  // edit: one Undo brings it back. The group, or null with nothing to stow.
  function stowForm(form: readonly ModelMesh[], label: string): ModelMesh | null {
    const originals = shellForm([], objects, form);
    if (!originals.length) return null;
    const group = groupUnder(originals, `${label} · originals`);
    setObjectsHidden([group], true); applyObjectVisibility(objects);
    return group;
  }
  // The Hollower's form is stowed once per opening, by whichever of its bakes comes first.
  let panelStowed: ModelMesh | null = null;
  function stowPanelForm() { return panelStowed ??= panelSubject && stowForm([...panelSubject.form, ...panelOwn], panelSubject.label); }
  // `stow`: the baked mesh stands in for the Hollower's form (Mesh Master's
  // bake leaves the scene as it is).
  function bakeTriangles(positions: Float32Array, index: Uint32Array, name: string, stow = false) {
    const mesh = meshFromTriangles(positions, index);
    history?.begin();
    if (stow) stowPanelForm();
    registerObject(mesh, false, name);
    selection.select(mesh);
    modifiers.update(); updateObjectCount(); commitEdit();
  }
  const bakeCancelled = () => Object.assign(new Error('Bake SDF cancelled'), { name: 'AbortError' });
  // A bake's own refusal, in its own words already (bakeSaid).
  const refusedBake = (why: string) => Object.assign(new Error(why), { name: 'BakeRefusal' });
  // Why a bake failed, in its words: the mesher's and the converter's are put into them (bakeFailure).
  const bakeSaid = (error: unknown) => error instanceof Error ? error.name === 'BakeRefusal' ? error.message : bakeFailure(error.message) : String(error);
  function cancelBake() {
    if (!baking) return;
    baking.cancelled = true; baking.stop?.();
    if (exporting) sdfWorker.cancel?.('export');
    if (volumeConversionKey) sdfWorker.cancel?.(volumeConversionKey);
  }
  // A bake: a form as it is shown (`positions`: the triangles Export STL
  // would write of it, world space, three corners each: cutters cut, blends
  // blended) becomes one new SDF object at the scene's root, as To SDF makes
  // of a mesh, named `<label> · <suffix>`. `wall`: a wall of its own (0:
  // solid), which follows its whole surface, across a cut face and around a
  // cut hole too, and stays exact and live (the Inspector sets it; a cutter
  // that reaches it opens it). Its detail is To SDF's Fine, or as fine as
  // the form's To SDF objects hold (bakeVoxelSize). Converted, and so
  // checked, and with the GPU display on its textures made, before anything
  // changes: its first frame draws it finished (without them it showed as
  // its triangles, faceted, for half a second). Then one edit, one Undo:
  // `stow` hides what it was made of (`hid`: in this edit, not an earlier
  // one). Cancelled (`job`) or refused, nothing has changed.
  // It takes the form's blend (BakeSubject), so what is left live around it
  // meets it as before: with none, a cutter with no blend of its own, left
  // cutting a sphere blended at 0.25, cut it square where it had cut it
  // round (0.7% of its volume), and a blended join with a neighbour not
  // selected became a crease (1.3%). Not a form with a wall in it: its
  // cavity is part of the solid now, and any blend would let every cutter
  // eat into the wall (bakeRefusal).
  // (`cutters`: those not hidden with its form that reach it, and so cut it.
  // `coarse`: its triangles are the mesher's lowest detail, all it took.
  // `bakedIn`: those whose cut is in its triangles and that are hidden with what it was made of.)
  type Baked = { mesh: ModelMesh; group: ModelMesh | null; hid: boolean; voxel: number; wall: number; raised: boolean; lowered: boolean; cutters: ModelMesh[]; bakedIn: ModelMesh[]; coarse: boolean; subject: BakeSubject };
  async function bakeSDFObject(positions: Float32Array, subject: BakeSubject, job: BakeJob,
    options: { wall?: number; deepest?: number; suffix: string; coarse?: boolean; bakedIn?: readonly ModelMesh[]; stow: () => { group: ModelMesh | null; hid: boolean } }): Promise<Baked> {
    // (Counted here, before the converter refuses it without saying how many.)
    const many = bakeTriangleRefusal(positions.length / 9, listed(subject.sources.filter(mesh => mesh.userData.kind === 'sdf-volume')));
    if (many) throw refusedBake(many);
    // Its source mesh is kept for good (a new Detail or a wider band converts
    // it again) and saved with the project: with its corners welded where
    // they coincide, in a third of the bytes that corners apart take. The
    // converter reads the same triangles, bit for bit (volume-source.ts
    // gives it corners again). It is drawn only until the object's own
    // surface is ready (with its meshes drawn, about a second): smooth, it
    // is near what follows, where flat it showed its facets.
    const welded = weldPositions(positions);
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(welded.positions, 3)).setIndex(new THREE.BufferAttribute(welded.index, 1));
    const mesh = new THREE.Mesh(geometry, modelMaterial()) as ModelMesh;
    mesh.userData = { kind: 'stl', shading: activeShading };
    const blend = subject.walled ? 0 : subject.blend;
    let voxel = 0, wall = 0, raised = false, lowered = false, cutters: ModelMesh[] = [];
    try {
      // Its pivot at its middle, where its handles belong.
      geometry.computeBoundingBox();
      const centre = geometry.boundingBox!.getCenter(new THREE.Vector3());
      cutters = cuttersNear(subject.spared.filter(cutter => !options.bakedIn?.includes(cutter)), geometry.boundingBox!);
      geometry.translate(-centre.x, -centre.y, -centre.z); mesh.position.copy(centre); mesh.updateMatrixWorld();
      geometry.computeVertexNormals(); geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const extent = geometry.boundingBox!.getSize(new THREE.Vector3()).toArray(), asked = options.wall ?? 0;
      ({ voxel, lowered } = bakeVoxelSize(extent, subject.held?.voxel, asked));
      const walled = bakeWall(asked, voxel, options.deepest);
      if (!walled) {
        const deep = formatLength(options.deepest!), floor = BAKE_WALL_VOXELS * voxel;
        throw refusedBake(asked < floor
          ? `the form is ${deep} deep at most, and the thinnest wall this detail holds is ${formatLength(floor)} (two voxels): no cavity would be left inside it. `
            + 'Bake SDF in command search bakes it solid; a finer Detail in the Inspector then takes a thinner wall'
          : `the form is ${deep} deep at most: a wall of ${formatLength(asked)} leaves no cavity its voxels can hold. A thinner wall leaves one`);
      }
      ({ wall, raised } = walled);
      if (sdfDisplayOn()) volumeTextures.prepare(volumeSourcePositions(mesh));
      volumeConversionKey = `convert:${mesh.uuid}`;
      // (With its wall, so that its grid's band holds the wall from the
      // start; finer than Fine, with the allowance Extra fine gets.)
      const converted = await prepareVolumeConversion(mesh, [...objects, mesh], sdf.meshing, sdfWorker, volumeConversionKey,
        { voxelSize: voxel, wall, ...(voxel < hollowVoxelSize(extent) ? { memoryLimitMB: MAX_VOLUME_MEMORY_MB } : {}) });
      if (job.cancelled) throw bakeCancelled();
      mesh.userData.kind = 'sdf-volume';
      mesh.userData.volume = converted.settings; mesh.userData.volumeMetrics = converted.metrics;
      mesh.userData.sdf = normalizeSDF({ blend, operation: 'union', wall });
      if (sdfDisplayOn()) {
        // (As its first frame will ask for them, previewVolume: reaching as deep as its wall, and as far as it
        // and the cutters left cutting it blend.)
        const { settings, source } = volumeDescriptor(mesh, [...objects, mesh]), reach = Math.max(wall, blend, ...cutters.map(cutter => normalizeSDF(cutter.userData.sdf).blend));
        if (!volumeTextures.get(mesh.uuid, source.key, source.grid, source.positions, reach, settings.voxelSize, settings.bandVoxels * settings.voxelSize))
          await Promise.race([volumeTextures.built(source.key), new Promise<never>((_resolve, reject) => { job.stop = () => reject(bakeCancelled()); })]);
        if (job.cancelled) throw bakeCancelled();
      }
    } catch (error) {
      geometry.dispose(); mesh.material.dispose();
      throw error;
    } finally { volumeConversionKey = null; job.stop = undefined; }
    history?.begin();
    const { group, hid } = options.stow();
    // An SDF: drawn from its volume, with no edges.
    setWireDisplay(mesh.material, 'off');
    registerObject(mesh, false, `${subject.label} · ${options.suffix}`);
    setupSDFGuide(mesh, renderer.domElement);
    selection.select(mesh);
    modifiers.update(); updateObjectCount(); commitEdit();
    return { mesh, group, hid, voxel, wall, raised, lowered, cutters, bakedIn: [...options.bakedIn ?? []], coarse: !!options.coarse, subject };
  }
  // What a bake did, in one line, what is unusual first: the status bar
  // cuts a long line short (about 190 characters fit a laptop's window).
  function bakeLine({ mesh, group, hid, voxel, wall, raised, lowered, cutters, bakedIn, coarse, subject }: Baked) {
    const exact = (value: number) => `${Number(value.toPrecision(3)).toLocaleString(undefined, { maximumSignificantDigits: 3 })} mm`;
    const held = subject.held, cut = `cut${cutters.length === 1 ? 's' : ''} it`;
    const first = [
      // (A mesh was cut by nothing: the SDF made of it is.)
      bakedIn.length ? `Cut${bakedIn.length === 1 ? '' : 's'} of ${listed(bakedIn)} baked in` : '',
      cutters.length ? `${listed(cutters)} ${subject.sources.length ? `still ${cut}` : `${cut} now`}` : '',
      raised ? `Wall raised to ${formatLength(wall)}: two voxels, the thinnest this detail holds` : '',
      // (The finest one grid of the whole form can be: bakeVoxelSize.)
      lowered && held ? `Detail lowered to voxels of ${exact(voxel)} (${held.name} holds ${exact(held.voxel)})` : '',
      subject.walled ? 'Its wall is now part of the form' : '',
      coarse ? 'Meshed at Low detail, the most the mesher takes of this form' : '',
    ].filter(Boolean);
    const box = sourceGeometry(mesh).boundingBox!.getSize(new THREE.Vector3());
    const preset = VOLUME_DETAIL_PRESETS.find(entry => entry.id === volumeDetailId(Math.max(box.x, box.y, box.z), normalizeVolumeSettings(mesh.userData.volume)));
    // (Hidden by an earlier edit, the Hollower's Bake mesh: this one's Undo leaves them hidden.)
    return [...first, `Bake SDF · ${mesh.name}`, ...(group ? [hid ? `originals hidden in "${group.name}" (Undo restores)` : `originals already hidden in "${group.name}"`] : []),
      wall ? `${formatLength(wall)} wall` : 'solid', preset?.label ?? `voxels of ${exact(voxel)}`, 'Wall and Detail: Inspector'].join(' · ');
  }
  // Why the Bake SDF command cannot take a form, by what it holds, before
  // anything is meshed; null when it can. (The Hollower shows a form first,
  // and says there what it cannot take.)
  function bakeRefusal({ written, sources, spared, walled }: BakeSubject): string | null {
    const links = resolveInstanceSources(objects), models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    const mesh = written.find(object => instanceModels(object, objects, links).some(model => !isSDF(model) && !isLocator(model) && !isModifier(model)));
    if (mesh) return `${mesh.name} is a mesh: To SDF makes an SDF of it first`;
    if (!sources.length) return 'Nothing shown to bake';
    if (!sources.some(model => normalizeSDF(model.userData.sdf).operation === 'union' && !held.has(model)))
      return `${listed(written)} only cut${written.length === 1 ? 's' : ''}: select the shapes ${written.length === 1 ? 'it cuts' : 'they cut'} too`;
    // One To SDF object with nothing a bake would add to it (no cutter baked
    // in, no deformer, mirror or array, no Shell around it): a bake would
    // only copy it, and its Wall and Detail are live already.
    const [lone] = sources;
    if (sources.length === 1 && written.length === 1 && written[0] === lone && lone.userData.kind === 'sdf-volume') {
      const paths = sdfScopeGroups(models, objects), left = new Set<THREE.Mesh>(spared);
      const cut = [...cuttingSDFs()].some(cutter => !left.has(cutter) && (held.has(cutter)
        ? sdfAssemblyReaches(held.get(cutter)![0].scope, paths.get(lone)) : sdfScopeReaches(paths.get(cutter), paths.get(lone))));
      const around = new Set<THREE.Mesh>(objects.filter(object => parentOf(object, objects) === lone));
      for (let parent = parentOf(lone, objects); parent && !around.has(parent); parent = parentOf(parent, objects)) around.add(parent);
      const shelled = (sdfShells([lone], objects).get(lone) ?? []).some(shell => shell.id !== lone.uuid);
      if (!cut && !shelled && !scopedModifiers(lone, objects).length && ![...around].some(isModifier)) {
        // (A cutter left cutting it is no part of the bake: with it, there is a cut to bake in.)
        const near = cuttersNear(spared, worldBounds(lone));
        return `${lone.name} is already an SDF object: ${near.length ? `select ${listed(near)} too, to bake ${near.length === 1 ? 'its cut' : 'their cuts'} in` : 'Wall and Detail are in the Inspector'}`;
      }
    }
    // A form with a wall in it, and a smooth cutter that would go on cutting
    // what is baked. Live, a Shell's wall rounds such a cut's rim by half
    // the wall at most (rust/src/scope.rs); baked, the cavity is part of a
    // solid, the cut blends as deep as the cutter's own blend and eats the
    // wall back around its hole (a default cylinder through a Shell 0.1
    // thick took 85% more: 3.1% of the form). Selected with the form, its
    // cut is baked as it shows. (One with no blend of its own cuts square
    // after, where the live wall rounded its rim: a quarter of a percent.)
    if (walled) {
      const solids = sources.filter(model => normalizeSDF(model.userData.sdf).operation === 'union' && !held.has(model));
      const box = solids.reduce((all, model) => all.union(worldBounds(model)), new THREE.Box3());
      const smooth = cuttersNear(spared, box).filter(cutter => { const cut = held.get(cutter)?.[0] ?? normalizeSDF(cutter.userData.sdf); return !cut.hardCut && sdfOperationCode(cut) !== 4 && cut.blend > 0; });
      if (smooth.length) {
        const one = smooth.length === 1;
        return `${listed(smooth)} cut${one ? 's' : ''} this hollow form: select ${one ? 'it' : 'them'} too, so the cut is baked in (left cutting, ${one ? 'it' : 'they'} would eat into the baked wall)`;
      }
    }
    return null;
  }
  // The bake's own mesh detail, whatever View's mesh detail and Decimation
  // say: those are for exports, and its time and the size of what it keeps
  // should not follow them (the default detail is already invisible in its
  // grid: half a hundredth of a voxel from the shapes' surface, at the median).
  const BAKE_MESHING: SDFMeshing = { resolution: 2, decimation: 0 };
  // Bake SDF (command search, or a key): the selection, or with nothing
  // selected everything shown, becomes one new solid SDF object (bakeSDFObject)
  // and is hidden in a group. The Hollower's Bake SDF is the same bake of
  // the form it shows, with the wall it previews.
  async function bakeSDFCommand() {
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing();
    const subject = bakeSubject(), refused = bakeRefusal(subject);
    if (refused) { report(`Bake SDF · ${refused}`); return; }
    const job: BakeJob = { cancelled: false, panel: false };
    baking = job; exporting = true; setSceneBusy(true);
    report(`Bake SDF · Meshing ${subject.label} · Escape cancels`);
    try {
      // A form past the mesher's limits at that detail (a plate 25 times as
      // wide as it is thick) is meshed at the lowest instead, which takes
      // more, and the status line says so: better than no bake.
      const spared = new Set(subject.spared);
      let coarse = false;
      const data = await selectionSTL(subject.chosen, BAKE_MESHING, spared).catch(error => {
        if (job.cancelled || !MESHER_LIMIT.test(error instanceof Error ? error.message : '')) throw error;
        coarse = true;
        return selectionSTL(subject.chosen, { ...BAKE_MESHING, resolution: 1 }, spared);
      });
      if (job.cancelled) throw bakeCancelled();
      exporting = false;
      report(`Bake SDF · Converting ${subject.label} · Escape cancels`);
      report(bakeLine(await bakeSDFObject(stlTriangles(data), subject, job, { suffix: 'baked', coarse, stow: () => ({ group: stowForm(subject.form, subject.label), hid: true }) })));
    } catch (error) {
      report((error as Error)?.name === 'AbortError' ? 'Bake SDF cancelled · nothing changed' : `Bake SDF · Nothing changed: ${bakeSaid(error)}`);
    } finally { exporting = false; if (baking === job) baking = null; setSceneBusy(false); }
  }
  const panelHost = {
    module,
    collect: () => collectExport(),
    hold: holdForPanel,
    release: () => setSceneBusy(false),
    bake: (positions: Float32Array, index: Uint32Array, name: string) => bakeTriangles(positions, index, name),
    download: (data: DataView<ArrayBuffer>) => downloadSTL(data),
    matcap: () => activeMatcap() ?? null,
    background: () => scene.background as THREE.Color | THREE.Texture | null,
    invalidate,
  };
  // Mesh Master: fewer triangles, print legal at every count.
  const meshMaster = createMeshMasterPanel(panelHost);
  document.querySelector<HTMLButtonElement>('#mesh-master')!.onclick = () => { void meshMaster.open(); };
  // The Hollower: walls of a chosen thickness inside the form, the inner
  // surface as true to the outer or as much simpler as asked.
  const hollower = createHollowerPanel({
    ...panelHost,
    collect: () => collectExport(true),
    release: () => { panelOwn = []; setSceneBusy(false); },
    bake: (positions, index, name) => bakeTriangles(positions, index, name, true),
    bakeSDF: async (positions, wall, deepest) => {
      const subject = panelSubject!, job: BakeJob = { cancelled: false, panel: true };
      baking = job;
      try {
        // The form as it shows it, its cutters' cuts in its triangles.
        const done = await bakeSDFObject(positions, subject, job, { wall, deepest, suffix: 'hollow', bakedIn: panelOwn, stow: () => { const hid = !panelStowed; return { group: stowPanelForm(), hid }; } });
        return { name: done.mesh.name, said: bakeLine(done) };
      } catch (error) {
        throw (error as Error)?.name === 'AbortError' ? error : new Error(bakeSaid(error));
      } finally { if (baking === job) baking = null; }
    },
    cancelBake,
    report,
    clipping: on => { renderer.localClippingEnabled = on; },
  });
  document.querySelector<HTMLButtonElement>('#hollower')!.onclick = () => { void hollower.open(); };
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add]'))) {
    button.disabled = false;
    button.onclick = () => addObject(button.dataset.add as Primitive);
  }
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add-sdf]'))) {
    button.disabled = false; button.onclick = () => {
      if (button.dataset.addSdf === 'polygon') {
        if (isInteracting()) return;
        workplane.cancel(); surfaceDraw?.cancel(); curveEditor?.finishDrawing(); polygonEditor?.beginDrawing();
      } else if (surfaceDraw?.active) chooseDrawShape(button.dataset.addSdf as SDFShape);
      else addSDF(button.dataset.addSdf as SDFShape);
    };
  }
  document.querySelector<HTMLButtonElement>('#add-lattice')!.onclick = () => addModifier('lattice');
  const symmetryButton = document.querySelector<HTMLButtonElement>('#add-symmetry')!;
  symmetryButton.disabled = false;
  symmetryButton.onclick = () => addModifier('symmetry');
  document.querySelector<HTMLButtonElement>('#add-radial')!.onclick = () => addModifier('radial');
  document.querySelector<HTMLButtonElement>('#add-field')!.onclick = () => addModifier('field');
  document.querySelector<HTMLButtonElement>('#add-scatter')!.onclick = () => addModifier('scatter');
  // Contour: the selection's outline on the workplane, extruded solid or as a
  // cookie cutter's wall. The originals stay as they are.
  function createContour(settings: ContourOptions) {
    const sources = withDescendants(selected, objects).filter(mesh => mesh.visible && !isModifier(mesh) && !isLocator(mesh)
      && mesh.geometry.getAttribute('position')?.count);
    if (!sources.length) { report('Contour: select the objects to outline first'); return; }
    void withCurrentGeometry('Contour', () => {
      const plane = new THREE.Matrix4().compose(workplane.position, workplane.orientation, new THREE.Vector3(1, 1, 1));
      const geometry = contourGeometry(sources, plane, settings);
      if (!geometry) { report('Contour: the selection has no outline on the workplane (seen edge-on, or too large at this detail)'); return; }
      // The object's origin sits on the plane at the outline's centre.
      const centre = geometry.boundingBox!.getCenter(new THREE.Vector3()).setY(0);
      geometry.translate(-centre.x, 0, -centre.z);
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const material = modelMaterial();
      const mesh = new THREE.Mesh(geometry, material) as ModelMesh;
      mesh.userData = { kind: 'stl', shading: activeShading };
      mesh.position.copy(centre.applyMatrix4(plane));
      mesh.quaternion.copy(workplane.orientation);
      history?.begin();
      registerObject(mesh, false, settings.mode === 'cutter' ? 'Cookie cutter' : 'Contour');
      selection.select(mesh);
      commitEdit();
      report(`${mesh.name} · ${settings.mode === 'cutter' ? 'Wall' : 'Outline'} of ${sources.length} object${sources.length === 1 ? '' : 's'} on the workplane`);
    }, selected);
  }
  // (Nor over the open marking menu, run by a key given to it in Hotkeys: the menu's own item runs once it has closed.)
  const contourDialog = createContourDialog({ onCreate: createContour, isBusy: () => isInteracting() || placementActive() || !!markingMenu?.isOpen });
  // Emboss: a relief of the selection's heights on a plate on the workplane.
  function createRelief(settings: ReliefOptions) {
    const sources = withDescendants(selected, objects).filter(mesh => mesh.visible && !isModifier(mesh) && !isLocator(mesh)
      && mesh.geometry.getAttribute('position')?.count);
    if (!sources.length) { report('Emboss: select the design to emboss first'); return; }
    if (settings.method === 'squash') { squashEmboss(settings, sources); return; }
    void withCurrentGeometry('Emboss', () => {
      const plane = new THREE.Matrix4().compose(workplane.position, workplane.orientation, new THREE.Vector3(1, 1, 1));
      const geometry = reliefGeometry(sources, plane, settings);
      if (!geometry) { report('Emboss: the selection has no area seen from the workplane (seen edge-on, or too large at this detail)'); return; }
      const centre = geometry.boundingBox!.getCenter(new THREE.Vector3()).setY(0);
      geometry.translate(-centre.x, 0, -centre.z);
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const material = modelMaterial();
      const mesh = new THREE.Mesh(geometry, material) as ModelMesh;
      mesh.userData = { kind: 'stl', shading: activeShading };
      mesh.position.copy(centre.applyMatrix4(plane));
      mesh.quaternion.copy(workplane.orientation);
      history?.begin();
      registerObject(mesh, false, settings.invert ? 'Deboss' : 'Relief');
      selection.select(mesh);
      commitEdit();
      report(`${mesh.name} · ${sources.length} object${sources.length === 1 ? '' : 's'} on the workplane${settings.mirror ? ' · mirrored' : ''}`);
    }, selected);
  }
  // Emboss by squashing: an SDF block of the design's outline, beside the
  // original, with a copy of the design squashed along the workplane normal
  // into it: added on top (emboss), or flipped face down and subtracted
  // (press in). Everything stays live SDF, so every part remains editable.
  function squashEmboss(settings: ReliefOptions, sources: ModelMesh[]) {
    const meshes = sources.filter(mesh => !isSDF(mesh) && !isInstance(mesh));
    if (meshes.length) {
      report(`Emboss (squashed SDF) needs SDF objects: convert ${meshes.map(mesh => mesh.name).join(', ')} with Convert to SDF, or use the Height map method`);
      return;
    }
    const roots = selected.filter(mesh => !selected.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
    void withCurrentGeometry('Emboss', () => {
      const plane = new THREE.Matrix4().compose(workplane.position, workplane.orientation, new THREE.Vector3(1, 1, 1));
      const toPlane = plane.clone().invert(), point = new THREE.Vector3(), box = new THREE.Box3();
      for (const mesh of sources) {
        const position = mesh.geometry.getAttribute('position');
        mesh.updateWorldMatrix(true, false);
        const matrix = toPlane.clone().multiply(mesh.matrixWorld);
        for (let i = 0; i < position.count; i++) box.expandByPoint(point.fromBufferAttribute(position, i).applyMatrix4(matrix));
      }
      const height = box.max.y - box.min.y;
      const { polygons: outlines, dropped } = contourPolygons(sources, plane, settings.margin);
      // An outline no polygon can follow (at a polygon's 64 points it would
      // cross itself, or it is over 2000 units across) has no block: make
      // nothing, rather than part of an emboss or a block that cannot be
      // drawn or saved.
      if (dropped) {
        report('Emboss (squashed SDF): the outline is too intricate or too large for a block (a polygon of 64 points, 2000 units across at most): use the Height map method');
        return;
      }
      if (!outlines.length || !(height > 0)) { report('Emboss: the selection has no area seen from the workplane'); return; }
      const squash = Math.max(settings.depth, 1e-6) / height;
      // Beside the original, so the subtraction never touches it.
      const shift = (box.max.x - box.min.x) + settings.margin * 2 + (box.max.x - box.min.x) * .25;
      const top = settings.invert ? settings.base + settings.depth : settings.base;
      history?.begin();
      // Each block's origin is its own outline's centre, moved beside the
      // design: its points stay as small as the outline, however far the
      // design lies from the workplane's origin.
      const blocks = outlines.map(({ centre, contour }) => {
        const block = addPolygon(contour, { position: new THREE.Vector3(centre[0] + shift, top / 2, centre[1]).applyMatrix4(plane), orientation: workplane.orientation.clone() });
        block.userData.sdf = normalizeSDF({ ...block.userData.sdf, height: top, blend: 0 });
        block.name = 'Emboss block';
        return block;
      });
      // The copy: squashed to the depth (flipped face down to press in), its
      // base resting a little into the block's top so they join.
      const entries = clipboardEntries(roots), copies = placeCopies(entries);
      for (const entry of entries) entry.material.dispose();
      const overlap = settings.invert ? -settings.depth * .02 : settings.depth * .05;
      // In the plane's frame: squash (flipped to press in) from the design's
      // base, mirror about its own centre, then set it on the block beside it.
      const centre = (box.min.x + box.max.x) / 2;
      const local = new THREE.Matrix4().makeTranslation(shift, top - overlap, 0);
      if (settings.mirror) local.multiply(new THREE.Matrix4().makeTranslation(centre, 0, 0))
        .multiply(new THREE.Matrix4().makeScale(-1, 1, 1)).multiply(new THREE.Matrix4().makeTranslation(-centre, 0, 0));
      local.multiply(new THREE.Matrix4().makeScale(1, settings.invert ? -squash : squash, 1))
        .multiply(new THREE.Matrix4().makeTranslation(0, -box.min.y, 0));
      const delta = plane.clone().multiply(local).multiply(toPlane);
      // A blend wider than the relief would round it away.
      const blend = settings.depth * .25;
      // Pressed in, a copied group (a null) cuts as one, set to Subtract: the
      // shapes in it keep their own settings. Shapes set to Subtract under a
      // plain group would cut only inside that group, never the block.
      // (A shell or a panel cut keeps its own setting, and its shapes are set to Subtract as before.)
      const byId = new Map(copies.map(copy => [copy.uuid, copy]));
      const cutsAsOne = (copy: ModelMesh) => copy.userData.kind === 'null' && [undefined, 'union', 'subtract'].includes(copy.userData.sdf?.operation);
      const inCopiedGroup = (copy: ModelMesh) => {
        for (let above = byId.get(copy.userData.parentId); above; above = byId.get(above.userData.parentId)) if (cutsAsOne(above)) return true;
        return false;
      };
      for (const copy of copies) {
        applyTransform(captureTransform(copy), delta);
        const grouped = settings.invert && inCopiedGroup(copy);
        if (settings.invert && cutsAsOne(copy) && !grouped) copy.userData.sdf = { ...copy.userData.sdf, blend: 0, operation: 'subtract' };
        if (!isSDF(copy)) continue;
        const sdf = normalizeSDF(copy.userData.sdf);
        copy.userData.sdf = normalizeSDF({ ...sdf, blend: Math.min(sdf.blend, blend), ...(settings.invert && !grouped ? { operation: 'subtract' as const, blend: 0 } : {}) });
      }
      const copyRoots = copies.filter(copy => !copies.some(other => other.uuid === copy.userData.parentId));
      // Pressed in, one emboss: the other outlines' blocks sit under the
      // first, with the copy, so what is pressed in cuts every block, not
      // only the first. (Raised, the blocks stay as they were.)
      if (settings.invert) reparent(blocks.slice(1), blocks[0], objects);
      reparent(copyRoots, blocks[0], objects);
      modifiers.update();
      selection.select(blocks);
      commitEdit();
      report(`Emboss · ${settings.invert ? 'Pressed into' : 'Raised on'} a block of the outline${settings.mirror ? ' · mirrored' : ''} · All parts stay editable SDF`);
    }, selected);
  }
  // (Nor over the open marking menu, as Contour.)
  const reliefDialog = createReliefDialog({ onCreate: createRelief, isBusy: () => isInteracting() || placementActive() || !!markingMenu?.isOpen });
  document.querySelector<HTMLButtonElement>('#add-relief')!.onclick = () => {
    if (!selected.length) { report('Emboss: select the design to emboss first'); return; }
    reliefDialog.open();
  };
  document.querySelector<HTMLButtonElement>('#add-contour')!.onclick = () => {
    if (!selected.length) { report('Contour: select the objects to outline first'); return; }
    contourDialog.open();
  };
  document.querySelector<HTMLButtonElement>('#add-instance')!.onclick = addInstance;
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
      history?.begin();
      activeShading = button.dataset.shading as Shading;
      const models = shadingModels();
      // Each model keeps its wireframe display; a silhouette shows none.
      if (selected.length) {
        for (const mesh of models) {
          const wire = activeShading === 'silhouette' ? 'off' : wireDisplay(mesh.material);
          letGo(mesh.material);
          mesh.material = shadingMaterial();
          setWireDisplay(mesh.material, wire);
          mesh.userData.shading = activeShading;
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
    history?.begin();
    const next = nextWireDisplay(selectedWire(meshes));
    for (const mesh of meshes) setWireDisplay(mesh.material, next);
    syncPalette();
    commitEdit();
    report(`Wireframe ${WIRE_LABELS[next]} · press again for wireframe ${WIRE_LABELS[nextWireDisplay(next)]}`);
  };
  slider.disabled = false;
  let slidePointer: number | null = null;
  slider.addEventListener('pointerdown', event => { sliding = true; slidePointer = event.pointerId; history?.begin(); });
  // A drag ends as the slider commits, or as its pointer is let go anywhere
  // (the slider may not see that).
  const finishScale = () => { if (sliding) { sliding = false; commitEdit(); } };
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, event => { if (event.pointerId === slidePointer) finishScale(); }, true);
  slider.addEventListener('change', finishScale);
  slider.oninput = () => {
    if (sceneBusy) return;
    if (!sliding) history?.begin();
    const scale = Number(slider.value);
    if (selected.length) {
      tools.scaleSelection(scale / uniformScale);
      applyComponents();
    }
    else spawnScale = scale;
    syncPalette();
    tools.sync();
    if (!sliding) commitEdit();
  };

  function changeCylinder(mesh: ModelMesh, patch: Partial<CylinderParameters>) {
    const before = getCylinderParameters(mesh);
    if (!before) return;
    const parameters = normalizeCylinderParameters({ ...before, ...patch });
    if (JSON.stringify(parameters) === JSON.stringify(before)) return;
    const previous = sourceGeometry(mesh);
    mesh.geometry = createCylinderGeometry(wasm, parameters);
    mesh.userData.cylinder = parameters;
    // Free GPU buffers, retaining immutable CPU arrays for history and copies.
    if (previous !== geometries.cylinder) previous.dispose();
    syncPalette();
  }
  cylinderControls = createCylinderControls({
    onStart: () => history?.begin(),
    onChange: patch => { const mesh = editableCylinder(); if (mesh) changeCylinder(mesh, patch); },
    onEnd: commitEdit,
    isBusy: () => isInteracting() || workplane.placing,
  });
  cylinderHandles = createCylinderHandles(renderer.domElement, () => view.camera,
    editableCylinder, getCylinderParameters,
    () => { (document.activeElement as HTMLElement)?.blur(); history?.begin(); },
    (mesh, patch) => changeCylinder(mesh as ModelMesh, patch),
    () => { commitEdit(); syncPalette(); },
    view.setNavigationEnabled, () => !sceneBusy && !tools.interacting && !placementActive() && !selectionModes?.interacting, () => !workplane.placing);
  latticeHandles = createLatticeHandles(renderer.domElement, () => view.camera,
    () => selected.length === 1 && selected[0].visible && selected[0].userData.kind === 'lattice' ? selected[0] : null,
    beginTransform, () => { modifiers.update(); selection.invalidateSurfaceHover(); tools.sync(); syncPaletteSoon(); },
    endTransform, view.setNavigationEnabled,
    () => !sceneBusy && !tools.interacting && !placementActive() && !selectionModes?.interacting, () => !workplane.placing,
    () => { const points = latticeHandles?.targets ?? []; tools.setSelected(points.length ? points : visibleSelected()); syncPalette(); });

  function syncComponentTools() { const points = componentTargets(); tools.setSelected(points.length ? points : visibleSelected()); syncPalette(); }
  curveEditor = createCurveEditor({
    canvas: renderer.domElement, getCamera: () => view.camera,
    getSelected: () => selected.length === 1 && selected[0].visible && isCurve(selected[0]) ? selected[0] : null,
    getWorkplane: () => workplane, onCreate: data => addCurve(data),
    onStart: beginTransform, onChange: () => { modifiers.update(); tools.sync(); syncPaletteSoon(); }, onEnd: endTransform,
    onSelectionChange: syncComponentTools,
    onDrawingChange: (drawing, curve) => {
      if (drawing) curvePenMark = history?.mark() ?? null;
      tools.setSuspended(gizmoSuspended()); selectionModes?.setActive(!sceneBusy && !placementActive() && tools.tool === 'select');
      projectSession?.syncBusy();
      syncPalette(); outliner.sync(selected);
      document.querySelector('#add-curve')!.setAttribute('aria-pressed', String(drawing));
      document.querySelector('#status')!.textContent = drawing ? 'Bézier · Click to add a knot · Drag to pull handles · Enter finishes · Escape ends the pen'
        : curve ? 'Curve · Select knots or handles · W/E/R transforms selection · Child curves repeat their parent 8 times'
        : 'Curve cancelled.';
    },
    onDiscard: draft => {
      // Back to where history stood as the pen began; should it no longer
      // hold that, the draft goes as an edit of its own.
      const mark = curvePenMark; curvePenMark = null;
      if (mark !== null && history?.rollback(mark)) syncPalette();
      else { history?.begin(); selection.select(null); removeObjects([draft as ModelMesh]); commitEdit(); }
      // (The draft gone and no curve left to edit, by getSelected's test above: the pen made nothing.)
      if (!(selected.length === 1 && selected[0].visible && isCurve(selected[0]))) report('Curve cancelled.');
    },
    setNavigation: view.setNavigationEnabled, canEdit: () => !sceneBusy && !tools.interacting && !workplane.placing && !selectionModes?.interacting && !polygonEditor?.drawing && !screenCut?.active,
  });
  polygonEditor = createPolygonEditor({
    canvas: renderer.domElement, getCamera: () => view.camera,
    getSelected: () => selected.length === 1 && selected[0].visible && selected[0].userData.kind === 'sdf-polygon' ? selected[0] : null,
    getWorkplane: () => workplane, onCreate: addPolygon,
    onStart: beginTransform, onChange: () => { modifiers.update(); tools.sync(); syncPaletteSoon(); }, onEnd: endTransform,
    onSelectionChange: syncComponentTools, onError: report,
    onDrawingChange: (drawing, polygon) => {
      tools.setSuspended(gizmoSuspended());
      selectionModes?.setActive(!sceneBusy && !placementActive() && tools.tool === 'select');
      projectSession?.syncBusy();
      syncPalette(); outliner.sync(selected);
      document.querySelector('[data-add-sdf="polygon"]')!.setAttribute('aria-pressed', String(drawing));
      report(drawing ? 'Polygon · Click points · Click the first point or Enter to close · Escape cancels'
        : polygon ? 'Polygon · Select points or handles · Right-click a point to toggle Bézier handles · Extrusion height and bevel in Options'
        : 'Polygon cancelled.');
      invalidate();
    },
    setNavigation: view.setNavigationEnabled,
    canEdit: () => !sceneBusy && !tools.interacting && !workplane.placing && !selectionModes?.interacting && !curveEditor?.drawing && !screenCut?.active,
  });
  const cutButtons: Record<CutShape, HTMLButtonElement> = { line: document.querySelector<HTMLButtonElement>('#screen-cut')!,
    circle: document.querySelector<HTMLButtonElement>('#screen-cut-circle')!, polygon: document.querySelector<HTMLButtonElement>('#screen-cut-polygon')! };
  const lineCutModels = () => { const cutting = cuttingSDFs(); return objects.filter(mesh => mesh.visible && isSDF(mesh) && !cutting.has(mesh)); };
  // What a line cut cuts: the selected solids (a selected group stands for
  // what it holds) when there are any, otherwise every visible solid.
  const lineCutTargets = () => {
    const models = lineCutModels(), chosen = new Set(withDescendants(selected, objects));
    const picked = models.filter(mesh => chosen.has(mesh));
    return picked.length ? picked : models;
  };
  function lineCutBounds(mesh: THREE.Mesh) {
    mesh.updateWorldMatrix(true, false);
    const geometry = mesh.geometry.getAttribute('position')?.count ? mesh.geometry : sourceGeometry(mesh);
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const bounds = geometry.boundingBox && !geometry.boundingBox.isEmpty() ? geometry.boundingBox.clone()
      : mesh.userData.kind === 'sdf-volume' ? new THREE.Box3() : primitiveBounds(mesh.userData.kind, mesh.userData.sdf);
    return bounds.applyMatrix4(mesh.matrixWorld);
  }
  // The cut tools (screen-cut.ts): a line (a box takes one side), a circle (a
  // cylinder through it) or a polygon (a prism through it), drawn on the
  // screen. They start at once: what they need of the solids is their boxes,
  // which shapes have without meshes.
  // Ctrl+Shift held (below) takes the tool out for as long as they are held.
  const cutHold = { timer: null as ReturnType<typeof setTimeout> | null, held: false };
  let sliceMode = false;
  function startCut(shape: CutShape, held = false) {
    if (screenCut?.active) { if (!held) screenCut.begin(shape); return; }
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing(); surfaceDraw?.cancel(); screenCut?.begin(shape, held);
  }
  screenCut = createScreenCut({ canvas: renderer.domElement, buttons: cutButtons, getCamera: () => view.camera,
    getBounds: () => lineCutTargets().reduce((bounds, mesh) => bounds.union(lineCutBounds(mesh)), new THREE.Box3()),
    canStart: () => !sceneBusy && !hasActiveGesture() && !placementActive(), setNavigation: view.setNavigationEnabled, report,
    // (The gizmo's own press handler has run by then: tools.ts listens first.)
    yields: () => tools.interacting, slicing: () => sliceMode,
    onActiveChange: () => { tools.setSuspended(gizmoSuspended()); selectionModes?.setActive(!sceneBusy && !placementActive() && tools.tool === 'select'); projectSession?.syncBusy(); syncPalette(); outliner.sync(selected); invalidate(); },
    onCommit: cut => {
      const name = cut.shape === 'line' ? 'Line cut' : cut.shape === 'circle' ? 'Circle cut' : 'Polygon cut';
      const reached = (mesh: THREE.Mesh) => {
        const bounds = lineCutBounds(mesh);
        if (bounds.isEmpty()) return false;
        return cut.shape === 'line' ? bounds.intersectsPlane(cut.plane) || cut.plane.distanceToPoint(bounds.getCenter(new THREE.Vector3())) > 0 : cutSolidReaches(cut, bounds);
      };
      // (Still held: out again for the next cut, whatever became of this one.)
      const again = () => { if (cutHold.held) startCut(cut.shape, true); };
      const affected = lineCutTargets().filter(reached);
      const target = [...selected].reverse().find(mesh => affected.includes(mesh)) ?? affected[0];
      if (!target) { report(`${name} · ${cut.shape === 'line' ? 'The line' : 'It'} missed the solids to cut`); again(); return; }
      // A cutter with a parent cuts only that parent's branch (sdf-scope.ts).
      // One cut object keeps the cutter beneath it. Several go into a group
      // with the cutter, as the lattice does: the group they already share
      // when nothing else in it is in reach, else a new one.
      const roots = affected.filter(mesh => !affected.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
      const shared = roots.every(mesh => parentOf(mesh, objects) === parentOf(roots[0], objects)) ? parentOf(roots[0], objects) : null;
      const reuse = roots.length > 1 && !!shared && isLocator(shared)
        && withDescendants([shared], objects).every(mesh => !lineCutModels().includes(mesh) || affected.includes(mesh) || !reached(mesh));
      // A Slice makes two pieces only where what its cutter will cut lies on
      // each side of it, not where the cut passes all that by within its box.
      // That is the cut solids with all they hold, or all of the group they
      // share when the cutter goes in there: every shape there that adds,
      // isolated out of view or not; a hidden one takes no part.
      if (sliceMode) {
        const cutting = cuttingSDFs(), solids = withDescendants(reuse ? [shared!] : roots, objects)
          .filter(mesh => isSDF(mesh) && !cutting.has(mesh) && !isObjectHidden(mesh, objects));
        if (!cutParts(wasm as unknown as SDFWasm, solids, objects, cut)) {
          report(`${name} · ${cut.shape === 'line' ? 'The line' : 'It'} does not cross the solids: nothing to part`); again(); return;
        }
      }
      const keepSelected = selected.filter(mesh => affected.includes(mesh));
      history?.begin();
      const parent = roots.length === 1 ? roots[0] : reuse ? shared! : groupUnder(roots);
      const mesh = new THREE.Mesh(sdfSeed(), shadingMaterial());
      // Shown, so that it cuts (a hidden cutter takes no part); a hard
      // cutter's guide draws only while it is selected (sdf-guide.ts).
      const kind = cut.shape === 'line' ? 'sdf-cube' : cut.kind;
      mesh.userData = { kind, shading: activeShading, parentId: parent?.uuid ?? null,
        sdf: { blend: 0, operation: 'subtract', hardCut: true, ...(cut.shape === 'line' ? { width: 2, height: 2, depth: 2 } : cut.sdf) },
        // (A line's box: its manipulator on the cutting face, within the model's view.)
        ...(cut.shape === 'line' ? { pivot: { position: [-1, 0, 0], rotation: [0, 0, 0, 1] } } : {}) };
      mesh.position.copy(cut.position); mesh.quaternion.copy(cut.orientation); mesh.scale.setScalar(cut.shape === 'line' ? cut.size : cut.scale);
      registerObject(mesh, false, `${name} ${objectNumbers[kind] + 1}`, false);
      // A slice separates: what was cut is copied whole, cutter and all, and
      // the copy's cutter keeps what the first removes. Both sides stay, each
      // a piece of its own, live SDFs as before; what is drawn reaches right
      // through the form, so they are always apart. The copy stands beside
      // the original in the hierarchy.
      // A line's copy is cut by the same box on the line's other side: a hard
      // cut too, so the two faces are the same plane whatever the form's
      // blend. A circle's or a polygon's keeps what is inside it (Intersect),
      // with Hard edge ticked, so the plug is square like its hole and the two
      // pieces add up to the form (the owner's word, 12 December; unticked,
      // the plug follows the form's blend and is rounded on a blended
      // primitive, falling short of its hole).
      if (sliceMode) {
        const entries = clipboardEntries([parent]), copies = placeCopies(entries);
        for (const entry of entries) entry.material.dispose();
        const piece = copies.find(copy => copy.userData.sourceId === parent.uuid)!, twin = copies.find(copy => copy.userData.sourceId === mesh.uuid)!;
        if (cut.shape === 'line') {
          twin.position.copy(mesh.position).addScaledVector(new THREE.Vector3(1, 0, 0).applyQuaternion(mesh.quaternion), -2 * cut.size);
          twin.userData.pivot = { position: [1, 0, 0], rotation: [0, 0, 0, 1] };
        } else twin.userData.sdf = { ...twin.userData.sdf, operation: 'intersect', hardEdge: true };
        piece.userData.parentId = parent.userData.parentId ?? null;
        // A Field or lattice beside it that bends what was cut by name bends
        // its other side too, so that the two still meet (its copy bends the copy).
        const branch = new Set(withDescendants([parent], objects));
        for (const object of objects) if (!branch.has(object) && !copies.includes(object)) {
          const lattice = object.userData.lattice as LatticeData | undefined;
          if (lattice?.targets?.includes(parent.uuid)) object.userData.lattice = { ...lattice, targets: [...lattice.targets, piece.uuid] };
          if (object.userData.fieldTargets?.includes(parent.uuid)) object.userData.fieldTargets = [...object.userData.fieldTargets, piece.uuid];
        }
        const named = (base: string) => { let candidate = base; for (let n = 2; objects.some(object => object !== piece && object !== twin && object.name === candidate); n++) candidate = `${base} ${n}`; return candidate; };
        piece.name = named(`${parent.name} · ${cut.shape === 'line' ? 'other side' : 'inside'}`); twin.name = named(`${mesh.name} · ${cut.shape === 'line' ? 'other side' : 'keeps'}`);
        selection.select(piece); updateObjectCount();
        modifiers.update(); commitEdit();
        report(`Slice · ${parent.name} is two pieces now: ${piece.name} is selected, W moves it away · Each keeps its own cutter (Scene list) · Undo joins them again`);
        again(); return;
      }
      selection.select(keepSelected.length ? keepSelected : target); updateObjectCount();
      modifiers.update(); commitEdit();
      report(`${name} · Cutter added ${roots.length === 1 ? `beneath ${parent.name}` : reuse ? `to ${parent.name}, with the cut solids` : `to ${parent.name}, a new group holding the cut solids`} · It cuts only there · Select it in the Scene list to move it; its eye turns the cut off`);
      again();
    },
  });
  for (const shape of ['line', 'circle', 'polygon'] as const) { cutButtons[shape].disabled = false; cutButtons[shape].onclick = () => startCut(shape); }
  // Slice: a switch for the cut tools. On, a cut separates (onCommit above) instead of removing.
  const sliceButton = document.querySelector<HTMLButtonElement>('#screen-cut-slice')!;
  sliceButton.disabled = false;
  sliceButton.onclick = () => {
    sliceMode = !sliceMode; sliceButton.setAttribute('aria-pressed', String(sliceMode));
    // (With a cut tool out, its label on the view says at once what becomes of what is red.)
    if (screenCut?.active) screenCut.relabel();
    report(sliceMode ? 'Slice is on · A cut now separates: both sides stay, as two pieces · Pick Line, Circle or Poly cut, or hold Ctrl+Shift' : 'Slice is off · A cut removes again');
  };
  // Ctrl+Shift held a moment (not on the way to a chord: Ctrl+Shift+Z) takes
  // the cut tool out, with the shape it was last out with, until they are
  // let go; a cut being drawn then is finished first.
  const typing = () => { const focus = document.activeElement as HTMLElement | null; return !!focus && (focus.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(focus.tagName)); };
  const dropCutHold = () => {
    if (cutHold.timer !== null) { clearTimeout(cutHold.timer); cutHold.timer = null; }
    if (!cutHold.held) return;
    cutHold.held = false;
    if (screenCut?.momentary && !screenCut.drawing) screenCut.cancel();
  };
  window.addEventListener('keydown', event => {
    if (event.repeat) return;
    if ((event.key === 'Control' || event.key === 'Shift') && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey) {
      if (cutHold.held || cutHold.timer !== null || typing() || screenCut?.active) return;
      cutHold.timer = setTimeout(() => {
        cutHold.timer = null;
        // (Not over another tool that is out: a curve being drawn, a workplane being placed, Draw on surface. Those stay.
        // Nor while a box that holds the page is open: the keys are its own, as Ctrl+Shift+K being recorded in Hotkeys.)
        if (typing() || isInteracting() || placementActive() || surfaceDraw?.active || boxHoldsPage()) return;
        cutHold.held = true; startCut(screenCut?.shape ?? 'line', true);
      }, 150);
    } else if (!(screenCut?.active && (event.key === 'Escape' || event.key === ' ' || event.code === 'Space' || event.key === 'Enter' || event.key === 'Backspace'))) dropCutHold();
  }, true);
  window.addEventListener('keyup', event => { if (event.key === 'Control' || event.key === 'Shift') dropCutHold(); }, true);
  window.addEventListener('blur', dropCutHold);
  // Draw on surface (surface-draw.ts): while its button is on, a press on a
  // surface puts the shape chosen there, turned to the surface (its +Y the
  // surface's normal, as the workplane is set), its middle on the surface
  // (Centre, the default) or its base on it (Base, chosen beside the tool);
  // the drag from the press sizes it. Beside what it was drawn on in the
  // hierarchy, so that it joins that form. A shape picked in Create while
  // the tool is out is the shape drawn, not one more at the origin.
  let drawShape: SDFShape = 'sphere';
  const drawButton = document.querySelector<HTMLButtonElement>('#draw-on-surface')!;
  const drawTiles = () => { for (const tile of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add-sdf]'))) if (tile.dataset.addSdf !== 'polygon') tile.setAttribute('aria-pressed', String(!!surfaceDraw?.active && tile.dataset.addSdf === drawShape)); };
  const surfaceRest = createSurfaceRestChoice({ container: document.querySelector('#tool-context'), report });
  const drawHint = () => `Draw on surface · SDF ${drawShape[0].toUpperCase()}${drawShape.slice(1)}${surfaceRest.rest === 'base' ? ' · Base on the surface' : ''} · Press on a surface and drag for its size · A press on nothing turns the view · Create picks another shape · Escape puts the tool away`;
  function chooseDrawShape(shape: SDFShape) { drawShape = shape; drawTiles(); report(drawHint()); }
  surfaceDraw = createSurfaceDraw({ canvas: renderer.domElement, button: drawButton, getCamera: () => view.camera,
    surfaceAt: (x, y) => selection.surfaceAt(x, y),
    canStart: () => !isInteracting() && !placementActive(), setNavigation: view.setNavigationEnabled, report,
    onActiveChange: active => { surfaceRest.setShown(active); tools.setSuspended(gizmoSuspended()); drawTiles(); syncPalette(); invalidate(); if (active) report(drawHint()); },
    place: (frame, size, on) => {
      const before = [...selected], under = display.model(on) as ModelMesh;
      history?.begin();
      const mesh = newSDF(drawShape) as ModelMesh;
      mesh.userData.parentId = under?.userData.parentId ?? null;
      // (Base: how far the shape's own box reaches below its middle, at its new size, lifted clear of the surface as it is sized.)
      const rest = surfaceRest.rest, bottom = rest === 'base' ? primitiveBounds(mesh.userData.kind, mesh.userData.sdf).min.y : 0;
      // The drag's length is the size as a ball's radius: while it lasts the shape is scaled to it, and as it ends
      // that scale goes into its sizes (Scale 1, sizes that read true in millimetres).
      const unit = NEW_PRIMITIVE_SIZES.sphere.radius!, made = { ...mesh.userData.sdf }, shape = drawShape;
      const sized = (value: number) => {
        mesh.scale.setScalar(value / unit); mesh.position.copy(surfacePosition(frame, value / unit, bottom, rest)); mesh.updateMatrixWorld(); syncPaletteSoon(); invalidate();
      };
      mesh.quaternion.copy(frame.orientation); sized(size);
      registerObject(mesh, false); modifiers.update();
      return {
        resize: sized,
        commit: value => {
          sized(value ?? unit * spawnScale);
          // (The panels follow at once: the drag's own sync, while it lasted, showed the scale.)
          mesh.userData.sdf = { ...made, ...scaledPrimitiveSizes(NEW_PRIMITIVE_SIZES[shape], mesh.scale.x) }; mesh.scale.setScalar(1); mesh.updateMatrixWorld();
          modifiers.update(); commitEdit(); syncPaletteSoon();
          report(`${mesh.name} · Drawn on ${under?.name ?? 'the surface'}${value === null ? ' at the usual size (drag for another)' : ''} · Press again for the next · Escape puts the tool away`);
        },
        cancel: () => { selection.select(before.filter(mesh => objects.includes(mesh))); removeObjects([mesh]); modifiers.update(); commitEdit(); },
      };
    } });
  drawButton.disabled = false;
  drawButton.onclick = () => {
    if (surfaceDraw!.active) { surfaceDraw!.cancel(); report('Draw on surface is off.'); return; }
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing(); screenCut?.cancel(); surfaceDraw!.begin();
  };
  // A press on the view cube, the lens or Reset view while a tool is out leaves the tool's own line in the footer (view.ts).
  view.setToolOut(() => placementActive() || !!surfaceDraw?.active);
  alignmentControls = createAlignmentControls({ getSelected: () => selected, getObjects: () => objects,
    isBusy: () => isInteracting() || placementActive() || !!componentTargets().length,
    onStart: () => history?.begin(), onChange: () => { modifiers.update(); tools.sync(); syncPalette(); outliner.sync(selected); }, onEnd: commitEdit, report,
    withGeometry: action => { void withCurrentGeometry('Align', action, selected); } });
  document.querySelector<HTMLButtonElement>('#add-curve')!.onclick = () => { if (!isInteracting()) { workplane.cancel(); surfaceDraw?.cancel(); polygonEditor?.finishDrawing(); curveEditor!.beginDrawing(); } };
  document.querySelector<HTMLButtonElement>('#add-panel-cut')!.onclick = addPanelCut;
  document.querySelector<HTMLButtonElement>('#add-circle')!.onclick = () => {
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing();
    history?.begin(); addCurve(circleData(), 'circle'); commitEdit();
  };
  installMatrixBar(document.querySelector('#tool-context'), () => renderer.domElement.focus({ preventScroll: true }), invalidate,
    // (Detail changed on the bar: the form is checked again at the new fineness.)
    () => matrixPreview.detailChanged(),
    // (The Seams tick: the ribbons are shown or put away, and worked out if the answer on show has none.)
    () => matrixPreview.seamsChanged(),
    // (A size of the joggle: the waves are laid and drawn again from the answer on show.)
    () => matrixPreview.joggleChanged(),
    // (The Explode slider: the pieces' patches slide off, or are put away at rest.)
    () => matrixPreview.explodeChanged(),
    // (The Wall tick: the exploded pieces are drawn as shells, or as skins again.)
    () => matrixPreview.wallChanged(),
    // (A size of the buttons: the backs are asked for again at the new size.)
    () => matrixPreview.buttonsChanged(),
    // (Make blocks: the blocks or backs on show made solids in the Scene list; pressed again while making, stopped.)
    () => { void makeBlocks(); });
  selectionModes = createSelectionModes(renderer.domElement, () => view.camera, {
    getCandidates: () => {
      const object = selected.length === 1 && selected[0].visible ? selected[0] : null;
      if (object?.userData.kind === 'lattice') {
        object.updateWorldMatrix(true, false);
        return Array.from({ length: latticeCount(object) }, (_, i) => ({ id: String(i), position: latticePoint(object, i).applyMatrix4(object.matrixWorld) }));
      }
      if (object && isCurve(object)) return curveEditor!.candidates();
      if (object?.userData.kind === 'sdf-polygon') return polygonEditor!.candidates();
      // A shape drawn without a mesh is found by its own extent.
      return objects.filter(mesh => mesh.visible).map(mesh => sdf.drawn.has(mesh)
        ? { id: mesh.uuid, position: new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), bounds: worldBounds(mesh) } : display.selectionCandidate(mesh));
    },
    onSelect: (hits, operation) => {
      if (sceneBusy) return;
      const object = selected.length === 1 && selected[0].visible ? selected[0] : null;
      if (object?.userData.kind === 'lattice') {
        const current = latticeHandles!.targets.map(point => ({ id: String(point.userData.latticePoint), weight: point.userData.selectionWeight ?? 1 }));
        const next = mergeWeightedSelection(current, hits, operation);
        latticeHandles!.selectPoints(next.map(point => Number(point.id)), next.map(point => point.weight));
      } else if (object && isCurve(object)) {
        const current = curveEditor!.targets.map(point => ({ id: String(point.userData.curvePoint), weight: point.userData.selectionWeight ?? 1 }));
        const next = mergeWeightedSelection(current, hits, operation);
        curveEditor!.selectPoints(next.map(point => point.id), next.map(point => point.weight));
      } else if (object?.userData.kind === 'sdf-polygon') {
        const current = polygonEditor!.targets.map(point => ({ id: String(point.userData.polygonPoint), weight: point.userData.selectionWeight ?? 1 }));
        const next = mergeWeightedSelection(current, hits, operation);
        polygonEditor!.selectPoints(next.map(point => point.id), next.map(point => point.weight));
      } else {
        const next = mergeWeightedSelection(visibleSelected().map(mesh => ({ id: mesh.uuid, weight: 1 })), hits, operation);
        selection.select(next.map(point => objects.find(mesh => mesh.uuid === point.id)!).filter(Boolean));
      }
    },
    canSelect: () => tools.tool === 'select' && !isInteracting() && !placementActive(),
    setNavigation: view.setNavigationEnabled,
  });
  function cycleSelection() {
    if (screenCut?.active) screenCut.cancel();
    if (isInteracting()) return;
    if (tools.tool === 'select') selectionModes!.cycle();
    tools.setTool('select');
    selectionModes!.setActive(!sceneBusy && !placementActive());
  }
  document.querySelector<HTMLButtonElement>('[data-tool="select"]')!.onclick = cycleSelection;
  // (Not typed in a field or a box, nor while a box that holds the page is open, though the focus has fallen from it to
  // the page, as it does when Hotkeys redraws its rows: that key is the box's.)
  window.addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    if (!matches(event, 'tool-select') || event.repeat || target.isContentEditable || target.closest('input, select, textarea, dialog') ||
      boxHoldsPage()) return;
    event.preventDefault(); event.stopImmediatePropagation(); cycleSelection();
  }, true);
  channels = createChannels({ getTargets: () => componentTargets().length ? componentTargets() : selected,
    getObjects: () => objects, onStart: beginTransform,
    onChange: () => { applyComponents(); modifiers.update(); tools.sync(); syncPaletteSoon(); }, onEnd: endTransform,
    isBusy: () => isInteracting() || placementActive(),
    // Shift+middle-drag on a channel scrubs a copy, as Shift+drag on a handle does.
    duplicate: () => duplicateForDrag(false),
    abandonDuplicate: duplicate => abandonDuplicate(duplicate as NonNullable<ReturnType<typeof duplicateForDrag>>) });
  // Every number field takes arithmetic, units and relative changes.
  upgradeNumberInputs(document);
  objectOptions = createOptions({ getSelected: () => selected, getArrayCost: mesh => meshModifiers.arrayCost(mesh), getSmoothPieces: mesh => sourceSmoothPieces(mesh), getVolumeStride: mesh => { const shown = volumesShown.get(mesh.uuid); return shown?.own ? shown.volume.stride : undefined; }, getStoredBand: mesh => storedVolumeSettings(mesh, objects).bandVoxels, onStart: () => history?.begin(),
    onChange: (mesh, patch) => {
      if (mesh.userData.kind === 'radial') mesh.userData.radial = normalizeRadial({ ...mesh.userData.radial, ...patch });
      else if (mesh.userData.kind === 'scatter') mesh.userData.scatter = normalizeScatter({ ...mesh.userData.scatter, ...patch });
      else if (mesh.userData.kind === 'field') mesh.userData.field = patchField(mesh.userData.field, patch);
      else if (mesh.userData.kind === 'sdf-volume' && Object.keys(patch).some(key => key in mesh.userData.volume || key === 'smooth' || key === 'crisp' || key === 'smoothShading' || key === 'finer')) {
        // (Smooth, Crisp edges, Smooth shading and Finer where detailed are flags, there only while they are on.)
        mesh.userData.volume = normalizeVolumeSettings({ ...mesh.userData.volume, ...patch, ...('smooth' in patch ? { smooth: !!patch.smooth } : {}), ...('crisp' in patch ? { crisp: !!patch.crisp } : {}),
          ...('smoothShading' in patch ? { smoothShading: !!patch.smoothShading } : {}), ...('finer' in patch ? { finer: !!patch.finer } : {}) });
        // Smooth makes several times the triangles: the allowance is for those converted.
        if (patch.smooth) mesh.userData.volume.memoryLimitMB = volumeAllowanceMB(volumeSourcePositions(mesh, true).length / 9, mesh.userData.volume.memoryLimitMB);
      }
      else if (isSDF(mesh)) {
        const operation = patch.operation === undefined ? mesh.userData.sdf?.operation : SDF_OPERATIONS[patch.operation];
        // A Blend set on a cutter is what it asks for: it clears a hard cut, and unticks Hard edge.
        mesh.userData.sdf = normalizeSDF({ ...mesh.userData.sdf, ...patch, operation,
          ...(patch.hardEdge !== undefined ? { hardEdge: !!patch.hardEdge } : {}),
          ...(patch.blend !== undefined ? { hardCut: false, hardEdge: false } : {}) });
        updateSDFGuide(mesh); colorSDFGuide(mesh, selected.some(object => object === mesh), mesh === selected[selected.length - 1]);
      }
      else if (isLocator(mesh) && ['operation', 'blend', 'wall', 'joint', 'key', 'spacing', 'clearance'].some(key => patch[key] !== undefined)) {
        // A null set to Subtract or Intersect: its SDFs cut as one; set to
        // Shell: they are hollowed to its wall; set to Panel: a cutting
        // plane for Make Panels (sdf-scope.ts).
        const current = mesh.userData.sdf as Record<string, unknown> | undefined;
        const operation = patch.operation === undefined ? current?.operation as string ?? 'union'
          : patch.operation === 3 ? 'shell' : patch.operation === 4 ? 'panel' : SDF_OPERATIONS[patch.operation] ?? 'union';
        if (operation === 'shell') mesh.userData.sdf = normalizeShellSDF({ operation, wall: patch.wall ?? current?.wall }, defaultShellWall(mesh, objects, shellShapeBounds));
        else if (operation === 'panel') {
          const { joint, ...sizes } = patch;
          mesh.userData.sdf = normalizePanelSDF({ ...current, ...sizes, operation, ...(joint !== undefined ? { joint: PANEL_JOINTS[joint] } : {}) },
            panelDefaults(objects, objects));
        }
        else {
          const blend = THREE.MathUtils.clamp(patch.blend ?? (current?.blend as number | undefined) ?? 0, 0, 1000);
          mesh.userData.sdf = { blend: Number.isFinite(blend) ? blend : 0, operation };
        }
        colorLocator(mesh, selected.some(object => object === mesh), mesh === selected[selected.length - 1]);
        outliner.sync(selected);
      }
      else if (isCurve(mesh)) mesh.userData.curve.copies = THREE.MathUtils.clamp(Math.round(patch.copies), 1, 64);
      // A new size renumbers the points: the point selection goes back to the cage.
      else if (mesh.userData.kind === 'lattice' && resizeLattice(mesh, [patch.latticeX, patch.latticeY, patch.latticeZ])) latticeHandles?.clearSelection();
      updateModifierDisplay(mesh); modifiers.update(); syncPalette();
    }, onEnd: commitEdit,
    isBusy: () => isInteracting() || placementActive(),
    onSlice: cutSDF,
    onMakePanels: () => { void makePanels(); }, canMakePanels: makePanelsReady,
    getMeshing: () => ({ ...sdf.meshing, triangles: sdf.triangles, limited: sdf.limited, limitReason: sdf.limitReason, volumeScene: selected.some(mesh => mesh.userData.kind === 'sdf-volume'),
      drawn: sdf.drawn.size }),
    onPickInstanceSource: instance => { pickingInstance = pickingInstance ? null : instance as ModelMesh;
      document.querySelector('#status')!.textContent = !pickingInstance ? ''
        : instance.userData.kind === 'scatter' ? 'Click the surface to scatter over · Esc cancels' : 'Click the object or group to instance · Esc cancels'; },
    onClearInstanceSource: instance => instance.userData.kind === 'scatter' ? setScatterTarget(instance as ModelMesh, null) : setInstanceSource(instance as ModelMesh, null),
    isPickingInstanceSource: () => !!pickingInstance,
    objectName: id => { const object = objects.find(mesh => mesh.uuid === id); return object ? object.name || object.userData.kind : undefined; },
    cutterGroup: mesh => {
      const id = sdfScopeGroups([mesh], objects).get(mesh)?.[0], group = id ? objects.find(object => object.uuid === id) : undefined;
      return group ? group.name || group.userData.kind : null;
    },
    assemblyOf: mesh => {
      const outermost = sdfAssemblies([mesh], objects).get(mesh)?.[0], node = outermost && objects.find(object => object.uuid === outermost.id);
      return node ? node.name || 'its group' : null;
    },
    assemblyReach: mesh => {
      const group = sdfAssemblyScope(mesh, objects);
      return { group: group ? group.name || group.userData.kind : null, shapes: withDescendants([mesh], objects).filter(isSDF).length };
    },
    onMeshingChange: patch => {
      const before = sdf.meshing;
      sdf.setMeshing(patch);
      try { localStorage.setItem('esper-sdf-meshing-v1', JSON.stringify(sdf.meshing)); } catch { /* Optional browser preference. */ }
      // (A project keeps the detail and the decimation, not Fast drag (rust/src/project.rs): a change of either is
      // saved for recovery as an edit is, or Restore would bring back the one before it. Only once the recovery is
      // this session's: project-session.ts.)
      const after = sdf.meshing;
      if (after.resolution !== before.resolution || after.decimation !== before.decimation) projectSession?.scheduleSettingRecovery();
      modifiers.update(); syncPalette();
    } });
  pivotEditor = createPivotEditor({ getSelected: visibleSelected,
    canEdit: () => !isInteracting() && !placementActive() && !latticeHandles?.targets.length && !curveEditor?.targets.length && !polygonEditor?.targets.length,
    onSelectionChange: () => { syncComponentTools(); if (pivotEditor?.editing && (tools.tool === 'select' || tools.tool === 'scale')) tools.setTool('translate'); },
    onStart: beginTransform, onEnd: endTransform, withGeometry: action => { void withCurrentGeometry('Center pivot', action, selected); } });
  snapping = createSnapping({ canvas: renderer.domElement, getCamera: () => view.camera,
    getObjects: () => objects, displaySurface: display.surface, getWorkplane: () => workplane,
    getMoving: () => pivotEditor?.editing ? [] : withDescendants(selected, objects), getGridSpacing: () => environment.gridSpacing });
  let settingsApplied = false;
  const settings = createSettings({ onChange: applySettings, isBusy: () => isInteracting() || placementActive(),
    orbit: { tumble: () => view.tumble, setTumble: on => view.setTumble(on) }, performance: {
    cores,
    helpers: () => helperChoice,
    // The next mesh job starts the new helpers; meshing again shows their time.
    setHelpers: choice => { helperChoice = choice; storeHelpers(choice); sdf.invalidate(); },
    pureSDF: () => pureSDF,
    setPureSDF: on => { pureSDF = on; storePureSDF(on); analysisControls.setPerPixel(sdfDisplayOn()); gpuTimer.reset(); invalidate(); },
    compiledSDF: () => compiledSDF,
    setCompiledSDF: on => { compiledSDF = on; storeCompiledSDF(on); gpuTimer.reset(); invalidate(); },
    keepGrids: () => keepGrids,
    // (Converting afresh also forgets the ones kept: one of them is what looked wrong.)
    setKeepGrids: on => { keepGrids = on; storeKeepGrids(on); if (!on) forgetGrids(); },
    sharperMoving: () => sharperMoving,
    // (Switched either way, it starts from the resolution used without it.)
    setSharperMoving: on => { sharperMoving = on; storeSharperMoving(on); sharper.reset(); syncMotion(); invalidate(); },
    tightVolumes: () => tightVolumes,
    // (Stats' graphics times start over, to compare the two.)
    setTightVolumes: on => { tightVolumes = on; storeTightVolumes(on); gpuTimer.reset(); invalidate(); },
  } });
  function applySettings(state: EnvironmentSettings) {
    const previous = environment;
    environment = { ...state };
    if (!settingsApplied || previous.gridExtent !== state.gridExtent || previous.gridSpacing !== state.gridSpacing) {
      grid.geometry.dispose(); grid.geometry = gridGeometry(state.gridExtent, state.gridSpacing, GRID_CENTER, GRID_LINES);
      referenceGrid.geometry.dispose(); referenceGrid.geometry = gridGeometry(state.gridExtent, state.gridSpacing, GRID_CENTER, GRID_LINES);
      workplane.setGrid(state.gridExtent, state.gridSpacing);
    }
    if (!settingsApplied || previous.cameraNear !== state.cameraNear || previous.cameraFar !== state.cameraFar) view.setClipping(state.cameraNear, state.cameraFar);
    history?.setLimit(state.undoLimit); settingsApplied = true;
  }
  applySettings(settings.state);
  meshingBusy = () => hasActiveGesture() || sliderDragging();
  inspector = createInspector({ getSelected: () => selected, getTargets: () => componentTargets().length ? componentTargets() : selected,
    isBusy: () => isInteracting() || placementActive(), getTool: () => tools.tool });
  panelLayout = createPanels(); channels.sync(); objectOptions.sync(); pivotEditor.sync(); inspector.sync();
  toolContext = createToolContext({
    getTool: () => tools.tool,
    getTargetLabel: () => {
      if (pivotEditor?.editing) return 'Pivot';
      const points = componentTargets();
      if (points.length) {
        const label = points[0].userData.latticePoint !== undefined ? 'lattice points'
          : points[0].userData.polygonPoint !== undefined ? 'contour points' : 'curve points';
        return `${points.length} ${points.length === 1 ? label.slice(0, -1) : label}`;
      }
      return selected.length > 1 ? `${selected.length} objects` : 'Object';
    },
    getPlacement: () => workplane.placing ? 'workplane' : screenCut?.active ? 'cut'
      : polygonEditor?.drawing ? 'polygon' : curveEditor?.drawing ? 'curve' : null,
    isWorkplaneCustom: () => workplane.position.lengthSq() > 1e-16 || workplane.orientation.angleTo(new THREE.Quaternion()) > 1e-8,
    canFinishTarget: () => placementActive() || !!pivotEditor?.editing || !!componentTargets().length,
    onFinishTarget: () => {
      if (polygonEditor?.drawing) polygonEditor.completeDrawing();
      else if (curveEditor?.drawing) curveEditor.finishDrawing();
      else { workplane.cancel(); finishDrawing(); selection.select(selected); }
      syncPalette();
    },
    onCancelTarget: () => { polygonEditor?.cancelDrawing(); curveEditor?.cancelDrawing(); syncPalette(); },
    isBusy: () => sceneBusy || hasActiveGesture(),
  });
  projectSession = createProjectSession({
    capture: () => ({ scene: captureScene(), extras: { workplane: { position: workplane.position.toArray(), orientation: workplane.orientation.toArray() }, meshing: sdf.meshing, images: boards?.extras(), hiddenRule: 1,
      ...(hasPins(matrixPins) ? { matrix: normalizePins(matrixPins) } : {}) } }),
    restore: async document => {
      // (A project of its own: an undo across this opening brings back the settings of the one it replaces.)
      history?.begin(); leaveProject(); project = ++projects; restoreScene(document.scene);
      if (document.extras.workplane) workplane.restore(document.extras.workplane.position, document.extras.workplane.orientation);
      if (document.extras.meshing) sdf.setMeshing(document.extras.meshing);
      boards?.restore(document.extras.images);
      matrixPins = normalizePins(document.extras.matrix); matrixPinsChanged(true);
      commitEdit();
      let warning: string | undefined;
      try { await sdf.whenIdle(); } catch (error) { warning = `SDF generation needs attention: ${error instanceof Error ? error.message : String(error)}`; }
      // The converted meshes the GPU draws are asked for their grids now, not by the first frame that
      // would draw them: the worker reads or makes them while that frame is set up and drawn.
      // (By what the display would draw now: the mesher's own note of it is a frame behind.)
      const meshless = meshlessModels();
      for (const mesh of objects) if (mesh.userData.kind === 'sdf-volume' && meshless.has(mesh) && isObjectVisible(mesh, objects)) {
        const { source, settings, unsupported } = volumeDescriptor(mesh, objects);
        if (!unsupported?.length && !source.grid && displayConversions.get(source.key) === undefined
          && volumeTextures.state(crispKey(source.key, volumeCrisp(mesh)), 0, settings.voxelSize, settings.bandVoxels * settings.voxelSize) === 'wanted') convertForDisplay(mesh, source.key);
      }
      modifiers.update(); frameDisplayed(framedAll()); invalidate();
      return warning;
    },
    isBusy: () => isInteracting() || placementActive(), setBusy: setSceneBusy, report, invalidate, timing: openingStep,
    // (A recovery saved changes nothing drawn: a resting view keeps its picture, and goes on refining.)
    refresh: refineFrame,
  });

  // A still view's occlusion refines over a few frames; it asks for them.
  // The GPU display's shapes occlude as meshes do: the occlusion draws their
  // depth after the meshes' (sdf-raymarch.ts).
  // Each group draws with its own compiled program unless Settings →
  // Troubleshooting says to use the general shader; ?sdf-compiled=off does
  // too, for comparing.
  const compiledAllowed = new URLSearchParams(location.search).get('sdf-compiled') !== 'off';
  // The GPU display's groups, kept from frame to frame while the scene is as it was. (?groups=check, or the
  // same asked for in storage, as a test run does: each frame's kept groups are compared with fresh ones.)
  const checkGroups = new URLSearchParams(location.search).get('groups') === 'check' || (() => { try { return localStorage.getItem('esper-groups-check') === 'on'; } catch { return false; } })();
  const previewGroups = createPreviewMemo<{ undrawable: Set<THREE.Mesh>; sources: (PreviewSource | null)[]; groups: (PreviewGroup | null)[]; shortcuts: (Uint8Array | null)[]; why: string[] }>();
  // Why the groups the display leaves to their meshes are left to them (Stats → Display).
  let meshedWhy: string[] = [];
  const raymarch = createRaymarchPreview(scene, renderer, { compiled: () => compiledAllowed && compiledSDF, onCompiled: invalidate });
  // Light & environment (light-controls.ts), made once the display is: the
  // shadows of the shapes the GPU draws, from the greyball's key light.
  let light: ReturnType<typeof createLightControls> | null = null;
  const ambientOcclusion = createAmbientOcclusion(renderer, scene, view.camera, display.rendered, { refine: refineFrame,
    depthExtra: { draw: (target, camera) => raymarch.drawDepth(target, camera), key: out => raymarch.depthKey(out), shadowKey: out => raymarch.shadowKey(out),
      occlude: (target, camera, stage, o) => raymarch.drawOcclusion(target, camera, stage, o),
      shadow: (target, camera, o) => raymarch.drawShadow(target, camera, o) },
    worldSpace: (strength, radius, power) => raymarch.setOcclusion(strength, radius, power),
    motionMode: () => motionMode,
    shadow: always => light && sdfDisplayOn() && raymarch.shown ? light.shadow(view.camera, always) : null });
  // ?ao=only shows the occlusion alone: a look at what it adds.
  if (new URLSearchParams(location.search).get('ao') === 'only') ambientOcclusion.setOutput('occlusion');
  // ?shadows=full refines a resting view's shadows at the view's own size (they are refined at half): to compare.
  if (new URLSearchParams(location.search).get('shadows') === 'full') ambientOcclusion.setShadowRefineScale(1);
  const surfaceAnalysis = createSurfaceAnalysis(renderer, display.rendered);
  const analysisControls = createSurfaceAnalysisControls(surfaceAnalysis);
  // Matrix's live preview (matrix-preview.ts): on its own worker, started
  // the first time it is turned on, so it never holds up meshing.
  let matrixRunner: ReturnType<typeof createSDFWorker> | null = null;
  // (As the display draws: Add shapes isolated out are left out, cutters, and a cutting group's shapes, still cut: sdfFormParts.)
  const matrixParts = () => sdfFormParts(objects);
  const matrixPreview = createMatrixPreview({
    runner: {
      // (Its worker's own helpers, as many as Settings → Performance gives the mesher: they share each check.)
      run: (job, key, progress) => (matrixRunner ??= createSDFWorker(bytes, invalidate, report, () => helperChoice, () => keepGrids)).run(job, key, progress),
      cancel: key => matrixRunner?.cancel?.(key),
      abandon: key => matrixRunner?.abandon?.(key),
      // Turned off: the worker and its memory go, until Matrix is turned on again.
      dispose: () => { matrixRunner?.dispose?.(); matrixRunner = null; },
    },
    scene, invalidate, release: letGo,
    form: () => {
      const parts = matrixParts();
      return sdfAddingParts(parts, objects).length ? { objects: sdfJobObjects(parts, objects), settings: sdf.meshing } : null;
    },
    // (With none of the form's shapes on view: whether they are hidden or isolated out of view, for the line.)
    outOfView: () => sdfFormOutOfView(objects),
    signature: () => `${sdfFormSignature(matrixParts(), objects)}#${JSON.stringify(sdf.meshing)}`,
    // (Esper is millimetres: a scene unit is a millimetre.)
    millimetre: () => 1,
    units: () => 'mm',
    detail: () => matrixCheck.detail,
    seams: () => matrixCheck.seams,
    joggle: () => matrixCheck.joggle,
    explode: () => matrixCheck.explode,
    wall: () => matrixCheck.wall,
    buttons: () => matrixCheck.buttons,
    makeButton: document.querySelector<HTMLButtonElement>('#matrix-make') ?? undefined,
    // (The Mother tick beside Wall: docs/matrix-mother.md, step 1. Its change calls wallChanged, as Wall's does.)
    mother: () => matrixCheck.mother,
    // (The mould's size over the model's, by Stats' size basis: fired ÷ (1 − shrinkage) for a fired-size model.)
    mouldScale: () => { try { return hud.basis === 'wet' ? 1 : 1 / (1 - STANDARD_104.shrinkage); } catch { return 1 / (1 - STANDARD_104.shrinkage); } },
    // The shape under a place of the form: of the shapes added to it, the one whose own surface is nearest. (A
    // converted mesh has no quick field here: with one alone, it is that one.)
    shapeAt: point => {
      // (Inside a shape counts for it: a place within the body belongs to the body, not to a small shape nearby. A
      // shape with no quick field here, as a converted mesh or a bent one among several: which shape the place is on
      // cannot be told, so what is set there holds to nothing rather than to the wrong shape.)
      const best = sdfShapeAt(wasm as unknown as SDFWasm, matrixParts(), objects, point);
      if (!best) return null;
      best.updateWorldMatrix(true, false);
      return { on: best.uuid, at: best.matrixWorld.toArray() };
    },
    place: id => {
      const shape = objects.find(object => object.uuid === id);
      if (!shape || !isSDF(shape)) return null;
      shape.updateWorldMatrix(true, false);
      return shape.matrixWorld.toArray();
    },
    // The shape whose own surface is nearest the point (primitives; a converted mesh has no quick field here).
    nearest: point => sdfNearestShape(wasm as unknown as SDFWasm, matrixParts(), objects, point),
    button: document.querySelector<HTMLButtonElement>('#matrix-toggle')!,
    line: document.querySelector<HTMLElement>('#matrix-line')!,
    // (The sheets and the view cube; and the tool's own bar at the top left, measured by what it holds.)
    covers: Array.from(document.querySelectorAll<HTMLElement>('dialog.workspace-sheet, #view-cube')),
    bars: Array.from(document.querySelectorAll<HTMLElement>('#tool-context')),
    // Pulls the user turns by dragging an arrow: one undo step a drag.
    pins: () => matrixPins,
    setPins: (pins, step) => {
      if (step === 'begin') history?.begin();
      matrixPins = pins;
      if (step === 'commit') commitEdit(); else invalidate();
    },
    // (Under Render, Matrix's arrows, brush and pen are away with its colours: a press is the view's.)
    canDrag: event => !isInteracting() && !placementActive() && !matrixRendering() && !tools.handleUnder(event),
    idle: () => !isInteracting() && !placementActive() && !matrixRendering(),
    camera: () => view.camera,
    canvas: renderer.domElement,
    proposeButton: document.querySelector<HTMLButtonElement>('#matrix-propose')!,
    slider: document.querySelector<HTMLInputElement>('#matrix-pieces')!,
    sliderRow: document.querySelector<HTMLElement>('#matrix-pieces-row')!,
    sliderValue: document.querySelector<HTMLOutputElement>('#matrix-pieces-value')!,
    fewestButton: document.querySelector<HTMLButtonElement>('#matrix-fewest')!,
    chips: Array.from(document.querySelectorAll<HTMLButtonElement>('#matrix-chips .matrix-chip')),
    chipsRow: document.querySelector<HTMLElement>('#matrix-chips')!,
    lookButton: document.querySelector<HTMLButtonElement>('#matrix-look')!,
    // The view stands where the piece is drawn off to, looking back at it.
    lookAlong: (pull, centre) => { view.lookFrom(pull, 'Along pull', centre); invalidate(); },
    paintButton: document.querySelector<HTMLButtonElement>('#matrix-paint')!,
    mergeButton: document.querySelector<HTMLButtonElement>('#matrix-merge')!,
    lockButton: document.querySelector<HTMLButtonElement>('#matrix-lock')!,
    bestButton: document.querySelector<HTMLButtonElement>('#matrix-best')!,
    seamButton: document.querySelector<HTMLButtonElement>('#matrix-seam')!,
    straysButton: document.querySelector<HTMLButtonElement>('#matrix-strays')!,
    brush: document.querySelector<HTMLInputElement>('#matrix-brush')!,
    brushRow: document.querySelector<HTMLElement>('#matrix-brush-row')!,
    // (The form's surface under the pointer, as the selection picks it.)
    surfaceAt: (x, y) => selection.surfaceAt(x, y)?.point ?? null,
    // (A stroke's look-ups, between frames: page work the frame loop does not see.)
    worked: ms => pageWork.add(ms),
  });
  matrixPinsChanged = opened => matrixPreview.pinsChanged(opened);
  matrixDragging = () => matrixPreview.dragging;
  {
    const button = document.querySelector<HTMLButtonElement>('#matrix-toggle')!;
    button.disabled = false;
    button.onclick = () => matrixPreview.setEnabled(!matrixPreview.enabled);
  }
  // The GPU display stands down for the rest of the session, and the meshes
  // show, if this graphics card cannot compile its shaders or loses its
  // context while drawing it (a sign the card gave up on its frames). Nothing
  // is stored: the next session tries again.
  let sdfDisplayProblem: string | null = null;
  const sdfDisplayOn = () => pureSDF && !sdfDisplayProblem;
  // (Stats: the groups left to their meshes, and why, each reason once.)
  const meshedLine = () => {
    if (!meshedWhy.length) return '';
    const reasons = [...new Set(meshedWhy)];
    return ` · ${meshedWhy.length} drawn as ${meshedWhy.length === 1 ? 'its mesh' : 'their meshes'}: ${reasons.join('; ')}`;
  };
  const standDown = (problem: string) => {
    if (sdfDisplayProblem) return;
    sdfDisplayProblem = problem;
    analysisControls.setPerPixel(false);
    report(`SDF shapes drawn as meshes for this session: ${problem}.`);
    invalidate();
  };
  // Pure SDF: meshes exist only at import and export. The SDF models the GPU
  // draws (all but those it could not draw in the last frame) are not meshed,
  // unless an instance copies them or a Scatter covers them, snapping or the
  // Stats panel reads their surfaces, or a command needs them (progressive-
  // sdf.ts withCurrent). Without GPU picks, selecting needs their meshes.
  meshlessModels = () => {
    if (!sdfDisplayOn() || !raymarch.picks || hudShown() || snapping?.point || snapping?.surface) return new Set();
    const needed = copiedModels(objects);
    return new Set(objects.filter(mesh => isSDF(mesh) && !undrawn.has(mesh) && !needed.has(mesh)));
  };
  watchShaderErrors(renderer, SDF_DISPLAY_SHADER, log => {
    console.warn(`The 💀 display's shader did not compile here:\n${log}`);
    standDown('this graphics card could not compile the SDF shader');
  });
  renderer.domElement.addEventListener('webglcontextlost', () => { if (raymarch.shown) standDown('the graphics card reset while drawing the shapes'); });
  analysisControls.setPerPixel(sdfDisplayOn());
  const aoStrength = document.querySelector<HTMLInputElement>('#ao-strength')!;
  const aoSpread = document.querySelector<HTMLInputElement>('#ao-spread')!;
  aoStrength.oninput = () => {
    ambientOcclusion.setStrength(Number(aoStrength.value) / 100);
    document.querySelector<HTMLOutputElement>('#ao-strength-value')!.value = `${aoStrength.value}%`;
  };
  aoSpread.oninput = () => {
    ambientOcclusion.setSpread(Number(aoSpread.value));
    document.querySelector<HTMLOutputElement>('#ao-spread-value')!.value = `${+Number(aoSpread.value).toFixed(2)} mm`;
  };
  const aoBounce = document.querySelector<HTMLInputElement>('#ao-bounce')!;
  aoBounce.oninput = () => {
    ambientOcclusion.setBounce(Number(aoBounce.value) / 100);
    document.querySelector<HTMLOutputElement>('#ao-bounce-value')!.value = `${aoBounce.value}%`;
  };
  const aoButton = document.querySelector<HTMLButtonElement>('#ao')!;
  // Light & environment (light-controls.ts): the light turns the matcaps
  // (matcapTransform), the greyball's key light casting the shadows; the
  // key, the fill, the rim and the environment light the ceramics, baked
  // again as they change (environments are read the first time chosen).
  // (Read on a worker: the page stays free while an environment is decoded and prefiltered.)
  const environments = createEnvironments(id => light?.environmentReady(id), createEnvironmentReader());
  matcapsLater = () => { drawSwatches(); invalidate(); };
  const lightPins = createLightPins(() => ceramics.studio);
  const ballBase = ceramicBase();
  /** What shows a matcap now (light-pins.ts): with `greyBall`, the render's grey ball too. */
  const matcapsShown = (greyBall: boolean) => shownMatcaps(objects, scene, greyBall ? materials.white.matcap ?? null : null);
  // (The graphics card's context restored: its textures are made again from their canvases, and one the card
  // had painted since its canvas was last drawn would show the studio before. The pictures shown are lit again.)
  renderer.domElement.addEventListener('webglcontextrestored', () => { if (ceramics.setStudio(ceramics.studio, matcapsShown(greyBallShown()), false)) invalidate(); });
  light = createLightControls({
    transform: matcapTransform,
    greyball: materials.white.matcap as THREE.CanvasTexture,
    camera: () => view.camera, environments,
    preview: (studio, size) => {
      // The selection's surface: its ceramic; in an environment that lights the matcaps, its matcap's stand-in (White: the grey ball).
      const model = shadingModels()[0], shading = model?.userData.shading as Shading | undefined;
      const ceramic = shading === 'ceramic' ? ceramicOf(model!.material) : matcapsLit && shading && shading in MATCAP_STAND_INS ? MATCAP_STAND_INS[shading as LitMatcap] : null;
      // (What the lights do not change of the ball's picture is kept from one bake to the next.)
      return bakeCeramic(ceramic ?? GLAZED_WHITE, size, studio, ballBase);
    },
    onStudio: (studio, quick, matcaps, turning = false) => {
      // An environment lights the matcaps too (when ticked): each is baked
      // from its stand-in, as a ceramic is, in place of its drawn picture
      // turned by the key; back in the simple studio the drawn ones return.
      if (matcaps !== matcapsLit) {
        matcapsLit = matcaps;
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
      if (ceramics.setStudio(studio, matcapsShown(greyBallShown()), quick, turning)) invalidate();
      if (!turning) ceramicControls?.redraw();
      if (!quick) { lightPins.redraw(); drawSwatches(); }
    },
    // (Turning one is cheap: the grey ball's is kept turned whatever shows.)
    shown: () => matcapsShown(true),
    onChange: invalidate,
  });
  const lightButton = document.querySelector<HTMLButtonElement>('#light-sheet-open')!;
  lightButton.onclick = () => {
    const pin = document.querySelector<HTMLElement>('.floating-shortcut[data-command="light"]');
    workspaceUI?.open('light-sheet', pin ?? undefined);
  };
  // Clay & glaze (ceramic-controls.ts): the selected models' ceramic surface,
  // or the one new models take. A slider moving shows quick pictures; let go,
  // the ceramic's own matcap, one step of undo.
  const canChangeSurface = () => !isInteracting() && !placementActive() && !(selected.length && !shadingModels().length);
  ceramicControls = createCeramicControls({
    current: () => {
      const model = shadingModels()[0];
      return model?.userData.shading === 'ceramic' ? ceramicOf(model.material) ?? activeCeramic : activeCeramic;
    },
    apply: applyCeramic,
    picture: settings => ceramics.texture(settings).image as HTMLCanvasElement,
    begin: () => history?.begin(),
    end: () => { syncPalette(); commitEdit(); },
    canEdit: canChangeSurface,
    target: () => {
      const count = shadingModels().length;
      if (selected.length && !count) return 'Helpers have no surface: select a model to give it one.';
      return count ? `Changes apply to the ${count === 1 ? 'selected model' : `${count} selected models`}, and to new ones.`
        : 'New models take this surface. Select models to change theirs.';
    },
  });
  ceramicButton.onclick = () => {
    // From its pin, the sheet opens beside it (above it, low in the window).
    const pin = document.querySelector<HTMLElement>('.floating-shortcut[data-command="ceramic"]');
    workspaceUI?.open('ceramic-sheet', pin ?? undefined);
  };
  // Render (render-mode.ts): the viewport as a render, antialiased at rest,
  // its passes reviewed one by one. Its picture depends on the view, the
  // surfaces and their materials, the light, the background (its key).
  const renderMode = createRenderMode({
    renderer, scene, surfaces: display.rendered, models: () => objects, raymarch, ambientOcclusion,
    greyball: () => ({ matcap: materials.white.matcap ?? null, color: materials.white.color }),
    refine: refineFrame,
    key: out => renderPictureKey(out, { camera: view.camera, surfaces: display.rendered, objects, display: surfaces => raymarch.depthKey(surfaces), light,
      greyball: materials.white, scene, renderer, sdfDisplay: sdfDisplayOn() }),
    onChange: () => {
      renderBar.sync();
      viewport.dataset.render = renderMode.active ? 'on' : 'off'; viewport.dataset.renderPass = renderMode.pass;
      invalidate();
    },
  });
  greyBallShown = () => renderMode.active && renderMode.pass === 'greyball';
  matrixRendering = () => renderMode.active;
  const renderToggle = document.querySelector<HTMLButtonElement>('#render-mode');
  // (What an export's render.json records besides its passes.)
  const renderBar = createRenderBar(viewport, renderMode, renderToggle, () => renderRecord({
    camera: view.camera, samples: renderMode.target, lineDetail: LINE_DETAILS[renderMode.lineDetail], occlusion: ambientOcclusion.settings, light: light?.settings ?? null }));
  // (Its samples add up in float targets.)
  if (renderToggle) renderToggle.disabled = !renderer.extensions.has('EXT_color_buffer_float');
  // Images (image-boards.ts): a reference image for each orthographic view,
  // shown while the view is snapped to it, and the mood board, a null of
  // pictures behind the scene. Both kept with the project.
  boards = createImageBoards({
    scene, objects: () => objects, camera: () => view.camera, snapped: () => snappedDirection, target: () => view.target,
    bounds: () => objects.filter(mesh => mesh.visible && !isLocator(mesh) && !isModifier(mesh)).reduce((box, mesh) => box.union(worldBounds(mesh)), new THREE.Box3()),
    createBoard: (position, quaternion, size) => {
      const board = new THREE.Mesh(geometries.null, shadingMaterial()) as ModelMesh;
      board.userData = { kind: 'null', shading: activeShading, parentId: null, displayScale: [size, size, size] };
      board.position.copy(position); board.quaternion.copy(quaternion);
      registerObject(board, false, 'Mood Board', false);
      modifiers.update(); updateObjectCount();
      return board;
    },
    edit: change => { history?.begin(); try { change(); } finally { commitEdit(); } },
    invalidate, onChange: () => { imagePanel?.sync(); projectSession?.scheduleRecovery(); },
  });
  imagePanel = createImagePanel({ boards, viewport, camera: () => view.camera, target: () => view.target, snapped: () => snappedDirection, report });
  const warmGizmo = () => {
    const warm = () => {
      ambientOcclusion.precompile(tools.gizmo, view.camera).catch(() => { /* Warm-up only. */ });
      // A computer known to need a lower resolution while moving gets that
      // pipeline ready too, so the first orbit does not stall compiling it.
      ambientOcclusion.warmReduced(view.camera, motion.movingScale);
    };
    if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 2000 }); else setTimeout(warm, 500);
  };
  // Resolution while moving (motion-quality.ts): Auto learns this computer's
  // level from its frames; the choice and the learned level persist.
  const motionSelect = document.querySelector<HTMLSelectElement>('#motion-quality')!;
  const motionStatus = document.querySelector<HTMLElement>('#motion-quality-status')!;
  const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
  const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* Preferences also work for this session only. */ } };
  let motionMode: MotionMode = (['auto', 'full', 'smooth'] as const).find(mode => mode === stored('esper-motion-quality-v1')) ?? 'auto';
  // Ambient occlusion is left out while moving unless kept here; a still view always has it.
  const motionAO = document.querySelector<HTMLInputElement>('#motion-ao')!;
  motionAO.checked = stored('esper-motion-ao-v1') === 'on';
  motionAO.onchange = () => { store('esper-motion-ao-v1', motionAO.checked ? 'on' : 'off'); syncMotion(); invalidate(); };
  // Experimental: dragged primitive groups drawn on the GPU from their
  // distance fields (sdf-raymarch.ts) until the finished mesh arrives.
  const gpuPreview = document.querySelector<HTMLInputElement>('#gpu-preview')!;
  gpuPreview.checked = stored('esper-gpu-preview-v1') === 'on';
  gpuPreview.onchange = () => { store('esper-gpu-preview-v1', gpuPreview.checked ? 'on' : 'off'); invalidate(); };
  let previewing = false;
  const motion = createMotionQuality({ mode: () => motionMode, level: Number(stored('esper-motion-level-v1')) || 0,
    aoWhileMoving: () => motionAO.checked,
    onLevel: level => { store('esper-motion-level-v1', String(level)); syncMotion(); } });
  // Sharper while moving (Settings → Performance, moving-resolution.ts): where Auto has settled below full
  // resolution and the browser times the graphics card, moving frames are drawn at the step that time
  // allows, never below Auto's. Full and Smoothest stay as chosen.
  const sharperActive = () => sharperMoving && motionMode === 'auto' && gpuTimer.supported && motion.movingScale < 1;
  const syncMotion = () => {
    motionSelect.value = motionMode;
    const percent = Math.round(motion.movingScale * 100), ao = motionAO.checked ? '' : ' · AO off while moving';
    motionStatus.textContent = (motionMode === 'full' ? 'Always full resolution'
      : motionMode === 'smooth' ? `${percent}% resolution while moving · full when still · Matrix and Analysis: full until frames come late`
      : percent === 100 ? 'Full resolution · lowers itself if frames come slowly'
      : `${percent}% resolution while moving, learned on this computer${sharperActive() ? ', sharper where the graphics card has time' : ''} · full when still · Matrix and Analysis: full until frames come late`) + ao;
  };
  motionSelect.onchange = () => {
    motionMode = (['auto', 'full', 'smooth'] as const).find(mode => mode === motionSelect.value) ?? 'auto';
    store('esper-motion-quality-v1', motionMode);
    // Full resets what Auto learned, so a faster setup is measured again.
    if (motionMode === 'full') motion.reset();
    syncMotion(); warmGizmo(); invalidate();
  };
  syncMotion();
  aoButton.onclick = () => {
    const enabled = aoButton.getAttribute('aria-pressed') !== 'true';
    ambientOcclusion.setEnabled(enabled); warmGizmo();
    aoStrength.disabled = aoSpread.disabled = aoBounce.disabled = !enabled;
    aoButton.setAttribute('aria-pressed', String(enabled));
    aoButton.textContent = `AO: ${enabled ? 'on' : 'off'}`;
  };
  const objectSelection = () => !!selected.length && !componentTargets().length;
  // Whether Make Panels can run: for its command below and the Inspector's own button (options.ts).
  function makePanelsReady() { return !isInteracting() && !panelling && objects.some(mesh => isPanelNull(mesh) && isObjectVisible(mesh, objects)); }
  const sceneCommands: Command[] = [
    { id: 'undo', label: 'Undo', shortcut: 'Ctrl+Z', enabled: () => !!history?.canUndo, run: () => { history?.undo(); } },
    { id: 'redo', label: 'Redo', shortcut: 'Ctrl+Shift+Z', enabled: () => !!history?.canRedo, run: () => { history?.redo(); } },
    { id: 'select-all', label: 'Select All', shortcut: 'Ctrl+A', enabled: () => !!objects.length, run: () => selectAll() },
    { id: 'deselect-all', label: 'Deselect All', keywords: 'clear selection', enabled: () => !!selected.length, run: () => selection.select(null) },
    // (Its pin, reached by Tab over the open marking menu and pressed, opens no rename box on top of the menu.)
    { id: 'rename-selection', label: 'Rename Selection', shortcut: 'Enter', enabled: () => objectSelection() && selected.length === 1, run: () => { if (!markingMenu?.isOpen) outliner.renameSelection(); } },
    // (Framing all leaves the mood board out: with only the board, nothing is framed unless it is selected.)
    { id: 'frame-selection', label: 'Frame Selection', keywords: 'focus selected zoom fit', shortcut: 'F', enabled: () => !!selected.length || !!framedAll().length,
      run: () => frameDisplayed(selected.length ? withDescendants(selected, objects) : framedAll()) },
    { id: 'frame-all', label: 'Frame All', keywords: 'focus scene zoom fit', enabled: () => !!framedAll().length, run: () => frameDisplayed(framedAll()) },
    { id: 'copy-selection', label: 'Copy Selection', shortcut: 'Ctrl+C', enabled: objectSelection, run: copySelection },
    { id: 'paste', label: 'Paste', keywords: 'duplicate clipboard', shortcut: 'Ctrl+V', enabled: () => !!clipboard.length && !componentTargets().length, run: pasteSelection },
    { id: 'delete-selection', label: 'Delete Selection', keywords: 'remove objects', shortcut: 'Delete', enabled: objectSelection, run: deleteSelection },
    { id: 'emboss', label: 'Emboss / Relief', keywords: 'relief bas heightmap stamp deboss engrave plaque plate', enabled: objectSelection,
      run: () => reliefDialog.open() },
    { id: 'form-only', label: 'Form Only (hide the grid and guides)', keywords: 'form only clean view hide show grid guides helpers wireframes nulls cutters negative overlays clutter', shortcut: 'H',
      run: () => { toggleFormOnly(); } },
    { id: 'toggle-free-tumble', label: 'Free Tumble On/Off (turn the view past the poles)', keywords: 'orbit tumble trackball turntable gimbal lock poles rotate view camera roll free zbrush',
      run: () => { view.setTumble(!view.tumble); report(view.tumble ? 'Free tumble: the view turns about the screen, with no poles · a view button sets it level again' : 'Turntable: the view turns about the upright'); } },
    { id: 'toggle-guides', label: 'Show/Hide Guides', keywords: 'guides helpers wireframes nulls cutters negative lattice cage overlays', run: () => setGuides(!guidesShown()) },
    { id: 'toggle-board', label: 'Show/Hide Mood Board', keywords: 'mood board reference images pictures inspiration hide show', shortcut: 'B',
      enabled: () => !!boards?.present, run: () => boards?.toggle() },
    { id: 'add-board-images', label: 'Add Images to Mood Board', keywords: 'mood board reference images pictures inspiration photos drop', run: () => imagePanel?.pick('board') },
    { id: 'reference-image', label: 'Reference Image for This View', keywords: 'reference image blueprint front side top orthographic background plane',
      enabled: () => !!viewOfDirection(snappedDirection), reason: () => 'snap the view to Front, Back, Left, Right, Top or Bottom first', run: () => imagePanel?.pick('reference') },
    { id: 'toggle-light', label: 'Light On/Off', keywords: 'light shadows sun lamp matcap turn disable off on', enabled: () => !!light,
      run: () => { if (!light) return; light.setOn(!light.settings.on); report(`Light ${light.settings.on ? 'on' : 'off'}`); } },
    { id: 'render-mode', label: 'Render', keywords: 'render passes antialias aa bpr depth normals occlusion shadow lines matte comp export',
      enabled: () => !renderToggle?.disabled, run: () => renderMode.setActive(!renderMode.active) },
    { id: 'mesh-master', label: 'Mesh Master', keywords: 'decimate reduce simplify fewer triangles polygons low poly print check 3d print watertight manifold clean slivers',
      enabled: () => !!objects.length && !componentTargets().length,
      reason: () => componentTargets().length ? 'Finish point editing for object actions.' : 'Add an object first.', run: () => { void meshMaster.open(); } },
    { id: 'hollower', label: 'Hollower', keywords: 'hollow shell wall thickness vessel pot cavity inside ceramic clay print offset inner surface',
      enabled: () => !!objects.length && !componentTargets().length,
      reason: () => componentTargets().length ? 'Finish point editing for object actions.' : 'Add an object first.', run: () => { void hollower.open(); } },
    { id: 'contour', label: 'Contour / Cookie Cutter', keywords: 'outline silhouette flatten extrude footprint projection cookie cutter', enabled: objectSelection,
      run: () => contourDialog.open() },
    { id: 'parent-selection', label: 'Parent Selection', keywords: 'hierarchy child', shortcut: 'P', enabled: () => objectSelection() && selected.length > 1,
      run: () => changeParent(selected.slice(0, -1), selected[selected.length - 1]) },
    { id: 'unparent-selection', label: 'Unparent Selection', keywords: 'hierarchy root', shortcut: 'Shift+P',
      enabled: () => objectSelection() && selected.some(mesh => !!parentOf(mesh, objects)), run: () => changeParent(selected, null) },
    { id: 'group-selection', label: 'Group Selection', keywords: 'hierarchy null locator collect assembly', shortcut: 'G',
      enabled: objectSelection, run: groupSelection },
    { id: 'ungroup-selection', label: 'Ungroup', keywords: 'hierarchy null locator dissolve explode', shortcut: 'Alt+G',
      enabled: () => objectSelection() && selected.some(isLocator),
      reason: () => componentTargets().length ? 'Finish point editing for object actions.' : 'Select a group (a null) first.', run: ungroupSelection },
    { id: 'shell-selection', label: 'Shell Selection', keywords: 'hollow wall thickness vessel ceramic sdf onion',
      enabled: () => !isInteracting() && objects.some(isSDF), run: shellCommand },
    { id: 'bake-sdf', label: 'Bake SDF (shapes into one SDF object)', keywords: 'freeze merge join flatten combine one object voxel grid volume hollower',
      enabled: () => !isInteracting() && !componentTargets().length && objects.some(isSDF),
      reason: () => componentTargets().length ? 'Finish point editing for object actions.' : 'Add an SDF shape first (To SDF makes one of a mesh).', run: () => { void bakeSDFCommand(); } },
    { id: 'add-panel-cut', label: 'Add Panel Cut', keywords: 'plane section split piece panel print assemble ceramic key joint',
      enabled: () => !isInteracting(), run: addPanelCut },
    // (Only a shown Panel cut cuts: Make Panels hides its cuts with the form.)
    { id: 'make-panels', label: 'Make Panels', keywords: 'cut split sections pieces print assemble keys joints ceramic',
      enabled: makePanelsReady, run: () => { void makePanels(); } },
    ...(['outliner', 'inspector', 'settings'] as const).flatMap(id => (['show', 'hide'] as const).map(action => ({
      id: `${action}-${id}`, label: `${action === 'show' ? 'Show' : 'Hide'} ${id === 'outliner' ? 'Outliner' : id === 'inspector' ? 'Inspector' : 'Settings'}`,
      keywords: id === 'inspector' ? 'channels options properties window panel' : 'window panel',
      enabled: () => !!document.querySelector<HTMLElement>(`#${id}`) && document.querySelector<HTMLElement>(`#${id}`)!.hidden === (action === 'show'),
      reason: () => action === 'show' ? 'This panel is already open.' : 'This panel is already hidden.',
      run: () => { if (action === 'show') panelLayout?.show(id); else panelLayout?.hide(id); },
    }))),
    { id: 'reset-workspace', label: 'Reset Workspace', keywords: 'panels layout restore default windows', run: () => { panelLayout?.reset(); } },
  ];
  workspaceUI = createWorkspace({ canvas: renderer.domElement, canOpen: () => !isInteracting() && !placementActive(),
    onOpen: () => panelLayout?.closeFloating() });
  const actions = new Map(sceneCommands.map(command => [command.id, command]));
  for (const id of ['undo', 'redo']) document.querySelector<HTMLElement>(`#${id}`)!.dataset.sceneCommand = id;
  const actionButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-scene-command]'));
  const unavailableReasons: Record<string, string> = {
    undo: 'No earlier edit to undo.', redo: 'No later edit to redo.', paste: 'Copy an object first, then paste it in place.',
    'parent-selection': 'Select two or more objects. The last selected object becomes the parent.',
    'unparent-selection': 'Select an object that has a parent.',
    'rename-selection': 'Select one object to rename.',
    'select-all': 'Add an object first.', 'frame-all': 'Add an object first.', 'frame-selection': 'Add an object first.',
    // (As each says when run.)
    'shell-selection': 'No SDF shapes to hollow: an SDF shell hollows SDF shapes (To SDF makes one of a mesh).',
    'make-panels': 'Add a Panel cut first (Create, Panel cut) and place it across the form.',
  };
  const unavailableReason = (id: string) => unavailableReasons[id] ?? (componentTargets().length ? 'Finish point editing for object actions.' : 'Select an object first.');
  for (const command of sceneCommands) command.reason ??= () => unavailableReason(command.id);
  syncActions = () => {
    for (const button of actionButtons) {
      const command = actions.get(button.dataset.sceneCommand!);
      const allowed = !!command && !isInteracting() && !placementActive() && (command.enabled?.() ?? true), key = command && commandKeys(command)[0];
      button.disabled = !allowed;
      button.title = allowed ? `${command!.label}${key ? ` · ${key}` : ''}`
        : isInteracting() || placementActive() ? 'Finish or cancel the current action first.' : command?.reason?.() ?? unavailableReason(command?.id ?? '');
      button.setAttribute('aria-description', button.title);
    }
    const searchButton = document.querySelector<HTMLButtonElement>('#open-command-search');
    if (searchButton) {
      searchButton.disabled = isInteracting() || placementActive();
      const key = keysFor('command-search')[0];
      searchButton.title = searchButton.disabled ? 'Finish or cancel the current action first.' : `Search commands${key ? ` · ${key}` : ''}`;
      searchButton.setAttribute('aria-description', searchButton.title);
    }
    panelLayout?.sync();
  };
  for (const button of actionButtons) button.onclick = () => {
    const command = actions.get(button.dataset.sceneCommand!);
    if (!command || isInteracting() || placementActive() || command.enabled && !command.enabled()) return;
    workspaceUI?.close(); renderer.domElement.focus({ preventScroll: true }); command.run(); syncPalette();
  };
  const commandSearch = createCommandSearch({
    getCommands: () => [...sceneCommands, ...buttonCommands()],
    // (Nor over the open marking menu, as it does not open over Search: a box would open from Search on top of it.)
    canOpen: () => !isInteracting() && !placementActive() && !markingMenu?.isOpen && !document.querySelector('dialog[open]:not(#command-search):not(#settings)'),
    restoreFocus: () => renderer.domElement.focus({ preventScroll: true }),
    onOpen: () => { workspaceUI?.close(); panelLayout?.closeFloating(); },
  });
  // Right-click the viewport, or hold its key (X) and flick: the marking menu,
  // as configured in Settings → Interface.
  const allCommands = () => [...sceneCommands, ...buttonCommands()];
  markingMenu = createMarkingMenu({
    canvas: renderer.domElement,
    getTree: () => {
      const commands = allCommands();
      return buildMarkingMenu(getInterfaceConfig().markingMenu, id => commands.find(command => command.id === id)?.label);
    },
    getKey: () => heldKey('marking-menu'),
    rightClick: () => getInterfaceConfig().markingMenu.rightClick,
    getCommands: allCommands,
    canOpen: () => !isInteracting() && !placementActive() && !commandSearch.isOpen && !document.querySelector('dialog[open]:not(#settings)'),
    restoreFocus: () => renderer.domElement.focus({ preventScroll: true }),
    onOpen: () => { workspaceUI?.close(); panelLayout?.closeFloating(); },
    onUnavailable: text => { document.querySelector('#status')!.textContent = text; },
  });
  // Layout edit mode and the Customize dialogs (Settings → Interface).
  const shortcutCommands = () => [
    { id: 'command-search', label: 'Search commands', run: () => { renderer.domElement.focus({ preventScroll: true }); commandSearch.open(); } },
    { id: 'cheatsheet', label: 'Hotkey cheatsheet', run: () => customize.openCheatsheet() },
    ...allCommands(),
  ];
  const layoutEditor = createLayoutEditor({ getCommands: shortcutCommands, viewport: document.querySelector<HTMLElement>('#viewport')!,
    report, canRun: () => !isInteracting() && !placementActive(),
    decorate: (command, face) => {
      // Light & environment: a glazed ball in the studio's light, its sheet opening and closing from the pin.
      if (command === 'light') {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 72; canvas.setAttribute('aria-hidden', 'true');
        // (Drawn now: the pin joins the page after.)
        lightPins.add(canvas); face.append(canvas);
        face.closest<HTMLElement>('.floating-shortcut')?.setAttribute('data-opens-sheet', 'light-sheet');
        return true;
      }
      // Clay & glaze: the ceramic new models take, its sheet opening and closing from the pin.
      const preset = CERAMIC_PRESETS.find(entry => command === `ceramic-${entry.id}`);
      if (command === 'ceramic' || preset) {
        const canvas = document.createElement('canvas');
        canvas.setAttribute('aria-hidden', 'true');
        drawCeramicSwatch(canvas, preset ?? activeCeramic, 72);
        if (!preset) { ceramicPins.add(canvas); pinsShow = ceramicKey(activeCeramic); face.closest<HTMLElement>('.floating-shortcut')?.setAttribute('data-opens-sheet', 'ceramic-sheet'); }
        face.append(canvas); return true;
      }
      const shading = command.startsWith('material-') ? command.slice('material-'.length) as Matcap : null;
      // (Esper's own materials only: every object has a toString, but "material-toString" names no material.)
      if (!shading || !Object.hasOwn(materials, shading)) return false;
      face.append(swatch(shading)); return true;
    } });
  // (The cheatsheet's key opens nothing over the open marking menu.)
  const customize = createCustomize({ getCommands: allCommands, settingsContent: document.querySelector<HTMLElement>('#settings-content')!,
    canOpen: () => !isInteracting() && !placementActive() && !markingMenu?.isOpen, restoreFocus: () => renderer.domElement.focus({ preventScroll: true }), report,
    setLayoutEditing: on => layoutEditor.setEditing(on), isLayoutEditing: () => layoutEditor.editing });
  layoutEditor.onEditingChange(() => customize.syncToggle());
  // Keys bound to other commands (Settings → Interface → Hotkeys) run them here. (Not typed in a field or a box, nor
  // while a box that holds the page is open, though the focus has fallen from it to the page, as it does when Hotkeys
  // redraws its rows: a key just bound and tried there is the box's.)
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"])')) return;
    const id = commandFor(event);
    // (The page is asked for a box only by a key bound to one of these commands: every other key passes without.)
    if (!id || HANDLED_COMMANDS.has(id) || boxHoldsPage()) return;
    const command = allCommands().find(entry => entry.id === id);
    if (!command) return;
    event.preventDefault();
    if (isInteracting() || placementActive()) { report('Finish or cancel the current action first.'); return; }
    if (command.enabled && !command.enabled()) { report(`${command.label}: ${command.reason?.() ?? 'not available now'}`); return; }
    command.run(); syncPalette();
  });
  document.querySelector<HTMLButtonElement>('#open-command-search')!.onclick = () => {
    workspaceUI?.close(); panelLayout?.closeFloating(); renderer.domElement.focus({ preventScroll: true }); commandSearch.open();
  };
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-sheet], #show-settings'))) {
    button.addEventListener('click', () => { if (button.id === 'show-settings') workspaceUI?.close(); else panelLayout?.closeFloating(); }, true);
  }
  document.querySelector('[data-panel-toggle="settings"]')?.addEventListener('change', event => {
    if ((event.target as HTMLInputElement).checked) workspaceUI?.close(false);
  });
  syncPalette();
  const syncAfterInput = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    // Native fields commit on input/change after the click or key default.
    // Updating panel checkbox state here would undo its pending user change.
    if (target?.closest('input, select, textarea, [contenteditable]')) return;
    toolContext?.sync(); inspector?.sync(); syncActions();
  };
  window.addEventListener('keydown', syncAfterInput);
  window.addEventListener('click', syncAfterInput);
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
    if (flatShown) return `none over ${flatShown}'s colours`;
    const { frames, done } = ambientOcclusion.refined;
    switch (ambientOcclusion.mode) {
      case 'traced': return ambientOcclusion.still
        ? `ray-traced, ${ambientOcclusion.tracedScale === 1 ? 'full' : 'half'} resolution · ${frames} ray${frames === 1 ? '' : 's'} a pixel${done ? '' : `, refining${ambientOcclusion.tracedRays > 1 ? ` (${ambientOcclusion.tracedRays} a frame)` : ''}`}`
        : 'ray-traced, carried along as the view moves';
      case 'field': return ambientOcclusion.tracesMoving ? 'read from the distance field while shapes change'
        : 'read from the distance field while moving (ray-traced moving frames came too slowly at this resolution)';
      case 'screen': return 'screen space (meshes are drawn)';
      default: return 'off while moving';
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
      Math.round(bytes / 1048576)} of ${limit / 1048576} MB held${crispShown ? ` · Crisp edges on ${crispShown === shown.length ? (crispShown > 1 ? 'all' : 'it') : `${crispShown} of them`} (two values a texel)` : ''}`;
  };
  const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[values.length >> 1] : NaN;
  // What Stats → Performance says of the resolution while moving. With Matrix's colours or Analysis's on screen
  // under Auto: their own level (moving-resolution.ts), which starts at full for each scene, and where it has been
  // lowered, by what, and whether it can come back. (A scene just switched to them has drawn no moving frame yet,
  // and is at full.)
  const movingResolutionSaid = () => {
    if (!flatShown || motionMode === 'full') return sharperActive() ? `${Math.round(Math.max(motion.movingScale, sharper.scale) * 100)}% (adapting)` : `${Math.round(motion.movingScale * 100)}%`;
    const lowered = sharper.flat ? sharper.lowered : null, percent = Math.round((sharper.flat ? sharper.scale : 1) * 100);
    if (!lowered) return `${percent}% while moving (${flatShown}: full until frames come late)`;
    // (Said plainly: the frame did not fit. It took more than the share of a frame that is left for it.)
    const why = lowered.by === 'card' ? `frames took too long on the graphics card: ${lowered.ms.toFixed(1)} ms, more than ${Math.round(LOWER_ABOVE * 100)}% of a ${(sharper.budget ?? 0).toFixed(1)} ms frame` : 'frames came late';
    const back = !gpuTimer.supported ? 'a step up is tried now and then as you start to move: this browser does not time the graphics card'
      : !sharperMoving ? 'a step up is tried now and then as you start to move: Sharper while moving is off' : 'full is tried again as you start to move';
    return `${percent}% while moving (${flatShown}: lowered from full, ${why}; ${back})`;
  };
  // What Stats → Display says of Matrix's look along a pull at each pixel (the View panel's tick; sdf-raymarch.ts matrixHeld).
  const MATRIX_RAY_SAID: Record<string, string> = { ready: ', the piece that is out looked along at each pixel',
    waiting: ', its look at each pixel being got ready (the check\'s cells meanwhile)', unavailable: ', its look at each pixel not to be had here (the check\'s cells)' };
  const hud = createHUD({ viewport, button: document.querySelector<HTMLButtonElement>('#hud-toggle')!,
    // (The size basis changed: the Matrix line says the mother mould's size at the mould's size, so it is said again.)
    basisChanged: () => matrixPreview.sizeChanged(),
    models: () => objects.filter(mesh => mesh.visible && isObjectVisible(mesh, objects) && !isLocator(mesh) && !isModifier(mesh) && mesh.userData.kind !== 'null'),
    timings: () => {
      const interval = median(frameTimes.map(frame => frame.interval)), script = median(frameTimes.map(frame => frame.script));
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
        ['Helper threads', `${helpersFor(helperChoice, cores)} beside the main worker (${helperChoice === null ? 'Auto' : 'chosen'}) · ${cores} threads here`],
        // What Matrix's last checks took on its own worker and helpers (matrix-preview.ts).
        ...(matrixPreview.readout() ? [['Matrix check', matrixPreview.readout()!] as [string, string]] : []),
        ['Display', sdfDisplayOn() ? `SDF shapes on the GPU · ${drawn} group${drawn === 1 ? '' : 's'} drawn${compiledAllowed && compiledSDF ? '' : ' by the general shader'}${meshedLine()}${surfaceAnalysis.enabled ? ', analysed per pixel' : matrixPreview.shading() ? `, coloured by Matrix${MATRIX_RAY_SAID[viewport.dataset.matrixRay ?? 'off'] ?? ''}` : ''}`
          : pureSDF && sdfDisplayProblem ? `meshes for this session (${sdfDisplayProblem})` : 'meshes (Settings → Troubleshooting)'],
        // How converted meshes' grids came to the page this session (grid-store.ts).
        ...(gridCounts().stored + gridCounts().converted ? [['Converted meshes', `${gridCounts().stored} read from this browser · ${gridCounts().converted} converted · display textures ${volumeTextures.report().stored} read, ${volumeTextures.report().built} built${keepGrids ? '' : ' · converting afresh (Settings)'}`] as [string, string]] : []),
        // What the last project opened took, to compare machines by.
        ...(opening ? [['Last project opened', openingReadout(opening)] as [string, string]] : []),
        // Where the GPU draws a converted mesh: what it is drawn from.
        ...(volumesShown.size ? [['To SDF display', volumeReadout()] as [string, string]] : []),
        // Where the graphics card looks for the converted meshes it draws: within the few boxes that hug each
        // form (volume-parts.ts; Settings → Troubleshooting), or within the one box about each, as before.
        ...(volumesShown.size ? [['To SDF boxes', volumeBoxes ? `searched within ${volumeBoxes} tighter boxes in all` : tightVolumes ? 'each searched within its one box' : 'each searched within its one box (tighter boxes are off in Settings)'] as [string, string]] : []),
        ['Triangles', Math.round(sdf.triangles).toLocaleString()],
        // What lights the glazes and matcaps when a light or the environment changes.
        ['Surfaces lit by', paintSaid],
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
  hudShown = () => hud.visible;
  let settleTimer: ReturnType<typeof setTimeout> | undefined, scriptMs = 0;
  // Whether the last frame was a moving one drawn sharper than Auto's resolution, the last frame's resolution, and
  // whether it was a moving one.
  let sharpened = false, drawnScale = 1, movedLast = false;
  // How frames of flat colours are followed (moving-resolution.ts): told afresh each frame.
  const flatFollowed = { climbs: false, script: 0 };
  // Frames drawn at rest since the last moving one, while flat colours are shown (for tests).
  let restFrames = 0;
  // Frames while moving, for the Stats readout: the time between consecutive
  // moving frames and this thread's script time in each.
  const frameTimes: { interval: number; script: number }[] = [];
  let lastMovingFrame: number | null = null;
  renderLoop = createRenderLoop(time => {
    const frameStarted = performance.now();
    const unchanged = !sceneChanged;
    sceneChanged = false;
    const cameraChanged = view.update();
    // A due panel sync updates the scene first.
    if (paletteDue) syncPalette(); else modifiers.update();
    hud.update();
    selection.releaseRemoved(objects);
    selection.update();
    workplane.update(view.camera);
    tools.update();
    cylinderHandles.update();
    latticeHandles.update();
    curveEditor.update();
    polygonEditor.update();
    selectionModes.setActive(!sceneBusy && tools.tool === 'select' && !placementActive());
    toolContext?.sync();
    geometryResources.sync(objects);
    // A moving view may be drawn at a lower resolution; once still, a full frame.
    const moving = cameraChanged || hasActiveGesture() || sliderDragging();
    if (moving) {
      if (lastMovingFrame !== null && time - lastMovingFrame < 250) {
        frameTimes.push({ interval: time - lastMovingFrame, script: scriptMs });
        if (frameTimes.length > 60) frameTimes.shift();
      }
      lastMovingFrame = time;
    } else lastMovingFrame = null;
    // (A frame that traced its occlusion on probation is not Auto's to judge
    // by: tracing found too slow then leaves the resolution as it was.)
    // (Nor is one drawn sharper than Auto's resolution: sharper frames found too slow step back by themselves.)
    // (Nor a frame of flat colours, Matrix's or Analysis's: those have a level of their own, below, kept for the
    // scene and no longer. What Auto learns is stored, and a heavy Matrix scene must not leave every later one soft.)
    const flatFrames = flatShown !== null;
    const motionFrame = motion.frame(time, moving, scriptMs, !ambientOcclusion.probation() && !sharpened && !flatFrames);
    // Under Auto the resolution while moving follows the frames themselves (moving-resolution.ts), told of every
    // frame so that it knows the display's pace.
    // - Sharper while moving: the frames Auto draws below full resolution, at the step the card's time allows.
    // - Frames of flat colours (as the last frame drawn was): at full, as they always were, until frames come late
    //   (by the card's time, or by the frames' own where the page's work does not account for it: this loop's script
    //   in the frame before, and what the page did outside it since, pageWork above); then a step lower, and back up
    //   with Sharper while moving on and the card timed, or else a step tried now and then as a gesture begins.
    //   Full and Smoothest stay as chosen.
    const adapting = sharperActive() && !flatFrames, following = adapting || (flatFrames && motionMode !== 'full');
    flatFollowed.climbs = sharperMoving && gpuTimer.supported; flatFollowed.script = pageWork.take(scriptMs);
    const step = motionMode !== 'full' ? sharper.frame(time, moving, motion.movingScale, flatFrames ? flatFollowed : null) : 1;
    // (Moving, or stopped a moment ago and not yet settled: at rest every frame is full.)
    if (flatFrames) { if (moving || motionFrame.settleIn !== undefined) motionFrame.scale = flatMovingScale(motionMode, motionFrame.scale, step); }
    else if (adapting && motionFrame.scale < 1) motionFrame.scale = step;
    sharpened = adapting && moving && motionFrame.scale > motion.movingScale;
    clearTimeout(settleTimer);
    if (motionFrame.settleIn !== undefined) settleTimer = setTimeout(invalidate, motionFrame.settleIn);
    // Script time before drawing: a draw call can block when the GPU is behind,
    // which must count as a slow GPU, not as slow script.
    scriptMs = performance.now() - frameStarted;
    // Mesh Master or the Hollower open: its own scene, with this camera; the scene waits.
    const mastered = meshMaster.showing ? '1' : '0', hollowed = hollower.showing ? '1' : '0';
    if (viewport.dataset.meshMaster !== mastered) viewport.dataset.meshMaster = mastered;
    if (viewport.dataset.hollower !== hollowed) viewport.dataset.hollower = hollowed;
    if (meshMaster.showing || hollower.showing) {
      if (raymarch.shown) raymarch.hide();
      renderer.setRenderTarget(null);
      if (meshMaster.showing) renderer.render(meshMaster.scene, view.camera);
      else { hollower.frame(view.camera); renderer.render(hollower.scene, view.camera); }
      return moving;
    }
    // While a primitive group changes under a gesture, and after it until its
    // finished mesh is shown, the GPU preview draws it instead (if chosen).
    // The GPU display of SDF shapes (`pure`) draws every group it can, still
    // or moving, and with Analysis on colours it by each pixel's exact normal;
    // what it draws is not meshed (meshlessModels). (The drag preview,
    // for when meshes are drawn, leaves Analysis to the meshes, whose colours
    // follow triangles.)
    let previewed: PreviewGroup[] = [], refining = false, rayRows = '';
    const pure = sdfDisplayOn();
    // (Matrix colours only the GPU display; it checks edits while that draws.)
    // (Off for the session where it stood down: Draw meshes is no cure then, a reload is. With Draw meshes on as
    // well, turning it off comes first, as Stats → Display says.)
    matrixPreview.setAvailable(pure, pureSDF && sdfDisplayProblem ? sdfDisplayProblem : undefined); matrixPreview.observe();
    volumesShown.clear(); volumesWaiting = false;
    if (pure || gpuPreview.checked && !sdfDisplayProblem && !surfaceAnalysis.enabled && (meshingBusy() || previewing && sdf.busy)) {
      const moving = new Set<THREE.Mesh>(withDescendants(selected, objects).filter(isSDF)), drawn = pure ? new Set<THREE.Mesh>(objects.filter(isSDF)) : moving;
      // A lattice or Field being changed changes the shapes it bends.
      const bending = new Set<THREE.Mesh>(selected.filter(mesh => mesh.userData.kind === 'lattice' || mesh.userData.kind === 'field'));
      if (bending.size) for (const mesh of objects) if (isSDF(mesh) && deformers(mesh, objects).some(modifier => bending.has(modifier))) moving.add(mesh);
      const active = selected[selected.length - 1], marked = new Set(selected);
      // (A render shows no selection.)
      const selection = (mesh: THREE.Mesh) => renderMode.active ? 0 : mesh === active ? 2 : marked.has(mesh as ModelMesh) ? 1 : 0;
      // Shapes in groups no preview draws (converted meshes until their textures are ready, too many deformers).
      // (Not a converted mesh whose textures are being made: it waits.)
      volumeTextures.frame();
      const regroup = () => {
        const undrawable = new Set<THREE.Mesh>(), why: string[] = [];
        const sources = drawn.size ? sdfPreviewShapes(objects, drawn, undrawable, previewVolume, undefined, why) : [];
        const groups = sources.map(source => {
          if (!source) return null;
          const program = previewProgram(wasm, source), group = previewGroup(source, program, selection, raymarch.warps, raymarch.roomy, tightVolumes);
          // (A group of cutters alone has nothing to draw, and nothing to say.)
          if (!group && source.shapes.some(shape => shape.solid)) why.push(previewRefusal(source, program, raymarch.warps, raymarch.roomy) ?? 'the graphics card cannot draw it');
          return group;
        });
        return { undrawable, sources, groups, shortcuts: groups.map(group => group && group.shortcuts.slice()), why };
      };
      // The display's groups are the last frame's while the scene, the
      // looks and the selection are as they were (preview-memo.ts): a view
      // that only turns, or rests and refines, groups nothing again. Not
      // with a converted mesh in the scene (its textures arrive later, and
      // asking for them here is what has them made), nor for the drag
      // preview's groups (what moves).
      let regrouped = false;
      const keeps = pure && !objects.some(mesh => mesh.userData.kind === 'sdf-volume');
      let kept = keeps ? previewGroups.get(objects, [renderMode.active, raymarch.warps, ...selected], () => { regrouped = true; return regroup(); }) : regroup();
      // (Asked to check: groups kept from an earlier frame are compared with ones made now; any difference is
      // said, and the fresh ones drawn.)
      if (checkGroups && keeps) viewport.dataset.groupsFrames = String(Number(viewport.dataset.groupsFrames ?? 0) + 1);
      if (checkGroups && keeps && !regrouped) {
        // (As they are before they are drawn: drawing turns a box's plane back into a box while the view is close.)
        kept.groups.forEach((group, i) => { if (group) group.shortcuts.set(kept.shortcuts[i]!); });
        const fresh = regroup(), differ = groupsDiffer(kept, fresh);
        if (differ) { console.error(`The display's kept groups are not the scene's: ${differ}`); previewGroups.clear(); kept = fresh; }
        viewport.dataset.groupsChecked = String(Number(viewport.dataset.groupsChecked ?? 0) + 1);
      }
      const { undrawable, sources, groups, shortcuts } = kept;
      if (pure) meshedWhy = kept.why;
      // (Drawing them turns a box's plane back into a box while the view is close: show.)
      groups.forEach((group, i) => { if (group) group.shortcuts.set(shortcuts[i]!); });
      previewed = groups.flatMap(group => group ?? []);
      // (A converted mesh asked for its textures in a group then left to its mesh, mirrored unlike the rest of it
      // or one of more than the card draws together, is not drawn here: not among those shown, which Stats and
      // Options speak of. Matrix's look along a pull, below, judges every one asked for, as it did.)
      const asked = [...volumesShown.values()], shownShapes = new Set(previewed.flatMap(group => group.shapes.map(mesh => mesh.uuid)));
      for (const id of volumesShown.keys()) if (!shownShapes.has(id)) volumesShown.delete(id);
      // What it cannot draw is meshed (meshlessModels), from the next frame,
      // asked for when that changes; what waits for its textures shows the
      // mesh it has meanwhile (its import, at first).
      if (pure) {
        // (A group of cutters alone has nothing to draw.)
        const cannot = new Set([...undrawable, ...sources.flatMap((source, i) => source && !groups[i] && source.shapes.some(shape => shape.solid)
          ? source.shapes.map(shape => shape.mesh) : [])]);
        if (cannot.size !== undrawn.size || [...cannot].some(mesh => !undrawn.has(mesh))) { undrawn = cannot; invalidate(); }
      }
      // A gesture makes no drag meshes while every group it changes is drawn here.
      previewHolds = pure
        ? moving.size > 0 && ![...moving].some(mesh => undrawable.has(mesh))
          && sources.every((source, i) => groups[i] || !source?.shapes.some(shape => moving.has(shape.mesh)))
        : groups.length > 0 && previewed.length === groups.length;
      const camera = view.camera, rows = Math.max(1, renderer.domElement.height * motionFrame.scale);
      const pixel = camera instanceof THREE.PerspectiveCamera ? 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom / rows
        : (camera.top - camera.bottom) / camera.zoom / rows;
      // (For Matrix's ray along a pull, which sees one group's shapes: whether that one group is the whole form,
      // with nothing left to a mesh or waiting for its textures, and every converted mesh drawn from its own
      // textures as fine as it is stored: sdf-raymarch.ts matrixRayWhole. A group of cutters alone draws nothing.)
      matrixLook.whole = matrixRayWhole(previewed.length, sources.every((source, i) => !!source && (!!groups[i] || !source.shapes.some(shape => shape.solid))), asked);
      // (Matrix's stripes and dots are measured in the canvas's pixels: how many of them each pixel drawn covers.)
      matrixLook.pixels = renderer.domElement.height / rows;
      // (The rows the rays' width is reckoned for: for tests, beside the pixels the frame is drawn at, below.)
      rayRows = String(Math.round(rows));
      if (viewport.dataset.rayRows !== rayRows) viewport.dataset.rayRows = rayRows;
      // The outline is about 1.5 CSS pixels wide, as selection.ts draws it.
      raymarch.show(previewed, pixel, renderMode.active ? 0 : 1.5 * rows / Math.max(1, renderer.domElement.clientHeight),
        camera instanceof THREE.PerspectiveCamera ? camera.getWorldPosition(new THREE.Vector3()) : undefined,
        renderMode.active ? null : matrixPreview.shading() ?? (surfaceAnalysis.enabled ? surfaceAnalysis.shading : null));
    } else if (raymarch.shown) raymarch.hide();
    if (!previewed.length) previewHolds = false;
    previewing = previewed.length > 0;
    const matrixShown = previewing && !renderMode.active && !!matrixPreview.shading();
    // (What a moving frame's cost follows besides the view: the picture's size, how many shapes are drawn and
    // how. When that changes, the resolution while moving starts from Auto's again; Matrix's and Analysis's, from full.)
    // (Matrix's piece that is out, looked along at each pixel, is more work for its pixels: sdf-raymarch.ts
    // matrixHeld. That is not part of the key: it comes and goes as a piece is taken out and put back, and a heavy
    // scene that had stepped down would start at full, and stutter, each time. The frames themselves say if it costs more.)
    const matrixRay = matrixShown ? raymarch.matrixRay : 'off';
    if (motionMode !== 'full') sharper.scene(renderer.domElement.width * 16384 + renderer.domElement.height, flatSceneKey({
      objects: objects.length, shapes: previewed.reduce((count, group) => count + group.shapes.length, 0),
      analysis: surfaceAnalysis.enabled, matrix: matrixShown, render: renderMode.active, motionOcclusion: motionAO.checked, matrixRay }));
    // (Whether that look is drawn, still being compiled, or not to be had here: for Stats and for tests.)
    if (viewport.dataset.matrixRay !== matrixRay) viewport.dataset.matrixRay = matrixRay;
    // (A selected model no longer drawn here gets its mesh's outline with the next frame: selection.ts.)
    const drawnNow = new Set(previewed.flatMap(group => group.solids));
    if (selected.some(mesh => gpuDrawn.has(mesh) && !drawnNow.has(mesh))) invalidate();
    gpuDrawn = drawnNow;
    if (viewport.dataset.gpuPreview !== String(previewed.length)) viewport.dataset.gpuPreview = String(previewed.length);
    // (Converted meshes drawn from a grid held for other settings, their own on its way: for tests.)
    for (const id of volumesHeld) if (!objects.some(mesh => mesh.uuid === id)) volumesHeld.delete(id);
    if (viewport.dataset.volumesHeld !== String(volumesHeld.size)) viewport.dataset.volumesHeld = String(volumesHeld.size);
    // (Grids read from the ones kept in this browser, and grids converted, this session: for tests.)
    const { stored: gridsStored, converted: conversionsRun } = gridCounts();
    if (viewport.dataset.gridsStored !== String(gridsStored)) viewport.dataset.gridsStored = String(gridsStored);
    if (viewport.dataset.conversionsRun !== String(conversionsRun)) viewport.dataset.conversionsRun = String(conversionsRun);
    // (Their display textures read back from this browser, and built, this session: for tests.)
    const { stored: texturesStored, built: texturesBuilt } = volumeTextures.report();
    if (viewport.dataset.texturesStored !== String(texturesStored)) viewport.dataset.texturesStored = String(texturesStored);
    if (viewport.dataset.texturesBuilt !== String(texturesBuilt)) viewport.dataset.texturesBuilt = String(texturesBuilt);
    // (Which nodes of their grids the converted meshes are drawn from: every one (1), every second (2) and so
    // on, the coarsest of them, once each is drawn from its own textures; nothing while one waits for them, or
    // none is drawn: for tests.) Detail says where one is drawn coarser than it is stored (options.ts): it is
    // brought up to date when that changes for any of them, or they settle.
    let coarsest = 0, settled = volumesShown.size > 0 && !volumesWaiting, coarse = '';
    for (const [id, shown] of volumesShown) {
      coarsest = Math.max(coarsest, shown.volume.stride); settled &&= shown.own;
      if (shown.own && shown.volume.stride > 1) coarse += `${id} ${shown.volume.stride} `;
    }
    const stride = settled ? String(coarsest) : undefined;
    if (viewport.dataset.volumeStride !== stride || coarse !== volumesCoarse) {
      if (stride) viewport.dataset.volumeStride = stride; else delete viewport.dataset.volumeStride;
      volumesCoarse = coarse; objectOptions?.sync();
    }
    // (How many converted meshes are drawn from their own textures with Crisp edges, two values a texel: for tests.)
    const crispDrawn = String([...volumesShown.values()].filter(shown => shown.own && shown.volume.crisp).length);
    if (viewport.dataset.volumeCrisp !== crispDrawn) viewport.dataset.volumeCrisp = crispDrawn;
    // (How many converted meshes are shaded smooth by the graphics card, their Smooth shading tick: for tests.)
    let smoothCount = 0;
    for (const group of previewed) for (let i = 0; i < group.count; i++) if (group.head[i * 4] >= 6 && group.sizes[i * 4 + 1] > .5) smoothCount++;
    const smoothDrawn = String(smoothCount);
    if (viewport.dataset.volumeSmooth !== smoothDrawn) viewport.dataset.volumeSmooth = smoothDrawn;
    // (How many tighter boxes the converted meshes drawn are searched within, all told; 0: their one box each. For Stats and tests.)
    volumeBoxes = previewed.reduce((sum, group) => sum + group.partCulls, 0);
    if (viewport.dataset.volumeBoxes !== String(volumeBoxes)) viewport.dataset.volumeBoxes = String(volumeBoxes);
    const compiledShown = String(previewed.length ? raymarch.compiled : 0);
    if (viewport.dataset.gpuCompiled !== compiledShown) viewport.dataset.gpuCompiled = compiledShown;
    // Categorical analysis colors bypass AO; its existing settings are retained.
    // Analysis shows solid surfaces: no edges over them.
    wireOverlay.update(display.rendered, !surfaceAnalysis.enabled && !matrixShown);
    light?.syncView(!moving);
    boards?.sync();
    // On the graphics card, the whole frame or (the next frames, in turn) one
    // of its stages, as the card times one stretch at a time (Stats).
    // (While the resolution while moving adapts, every other moving frame is timed whole: what it follows.)
    // (A frame just after a gesture, drawn as the moving ones are until the view has been still a moment
    // (motion-quality.ts), is not one at rest: timed apart, under a label Stats does not read. Flat colours at
    // full resolution are the frame at rest itself, nothing drawn after them: still.)
    const settling = !moving && motionFrame.settleIn !== undefined && !(!renderMode.active && (surfaceAnalysis.enabled || matrixShown) && motionFrame.scale === 1);
    const kind = moving ? 'moving' : settling ? 'settling' : 'still', turn = gpuFrames++, whole = following && moving && turn % 2 === 0;
    const stage = gpuTimer.supported && !whole ? GPU_STAGES[turn % GPU_STAGES.length] : null;
    if (stage) ambientOcclusion.time({ stage, label: `${kind} ${stage}`, timer: gpuTimer });
    // (A moving frame after another, at the resolution of the frame before it, is the adapting resolution's to
    // judge by: not a gesture's first, which carries what the rest left to do (a flat one is at full like the
    // frame at rest before it, so the resolution alone would not tell it), nor a step's first, which also sizes its buffers.)
    // (A flat frame's resolution goes below zero, to be told from an ordinary frame's when its time comes back.)
    else gpuTimer.begin(kind, following && moving && movedLast && motionFrame.scale === drawnScale ? (flatFrames ? -motionFrame.scale : motionFrame.scale) : undefined);
    drawnScale = motionFrame.scale; movedLast = moving;
    // With Guides off, they sit out the draws (guides-view.ts).
    const guidesHidden = hideGuideObjects(objects);
    try {
      display.render(() => {
        // (The frame's own updates may have changed the scene too: they ask for a frame.)
        refining = unchanged && !sceneChanged && occludedLast && !moving;
        // With no mesh drawn, every surface is the GPU display's: it reads the
        // occlusion from the distance field (world space) as it draws.
        const worldSpace = previewed.length > 0 && !display.rendered.some(drawsSurface);
        const still = !moving && motionFrame.settleIn === undefined;
        flatShown = null;
        // A render: refining at rest, the display's own frame while moving.
        if (renderMode.active) {
          renderMode.frame(view.camera, { still, worldSpace, moving: () => ambientOcclusion.render(view.camera, motionFrame.scale, motionFrame.ao, still, refining, worldSpace, moving) });
          renderBar.sync();
          const samples = String(renderMode.samples);
          if (viewport.dataset.renderSamples !== samples) viewport.dataset.renderSamples = samples;
          if (viewport.dataset.renderPhase !== renderMode.phase) viewport.dataset.renderPhase = renderMode.phase;
          // (Which pass is done, and with how many samples: for tests.)
          const done = renderMode.phase === 'done' ? `${renderMode.pass}:${renderMode.samples}` : '';
          if (viewport.dataset.renderDone !== done) viewport.dataset.renderDone = done;
          occludedLast = true;
          return;
        }
        // Analysis's colours are flat, and Matrix's as they are: no occlusion or shadows over them (and none to
        // pay for). Their frames are drawn at the frame's resolution (renderFlat): every pixel while moving until
        // frames come late, then fewer (above), with rays as wide as those pixels (`rows` above); and every pixel
        // once at rest, after which nothing asks for another frame.
        if (surfaceAnalysis.enabled || matrixShown) {
          // (Stopped a moment ago, and the moving frames were full already: this frame is the frame at rest, with
          // nothing to add to it, so no second one is drawn a moment later.)
          if (!moving && motionFrame.scale === 1 && motionFrame.settleIn !== undefined) clearTimeout(settleTimer);
          if (surfaceAnalysis.enabled) surfaceAnalysis.render(scene, view.camera, () => ambientOcclusion.renderFlat(view.camera, motionFrame.scale));
          else ambientOcclusion.renderFlat(view.camera, motionFrame.scale);
          flatShown = surfaceAnalysis.enabled ? 'Analysis' : 'Matrix'; occludedLast = false;
          return;
        }
        ambientOcclusion.render(view.camera, motionFrame.scale, motionFrame.ao, still, refining, worldSpace, moving);
        // How this frame's occlusion is made (for tests): ray-traced through
        // the shapes, read from their distance field, or screen space.
        const occlusionMode = ambientOcclusion.mode, occlusionStill = String(ambientOcclusion.still);
        if (viewport.dataset.occlusion !== occlusionMode) viewport.dataset.occlusion = occlusionMode;
        if (viewport.dataset.occlusionStill !== occlusionStill) viewport.dataset.occlusionStill = occlusionStill;
        // And how far a still view's has refined: the frames it adds up, and whether it is done.
        const { frames, done } = ambientOcclusion.refined;
        if (viewport.dataset.occlusionFrames !== String(frames)) viewport.dataset.occlusionFrames = String(frames);
        if (viewport.dataset.occlusionDone !== String(done)) viewport.dataset.occlusionDone = String(done);
        // And a still view's shadows of a room's lights: the refining frames drawn so far.
        const shadowsRefined = String(ambientOcclusion.shadowRefinement.frames);
        if (viewport.dataset.shadowsRefined !== shadowsRefined) viewport.dataset.shadowsRefined = shadowsRefined;
        const tracedScale = String(ambientOcclusion.tracedScale);
        if (viewport.dataset.occlusionScale !== tracedScale) viewport.dataset.occlusionScale = tracedScale;
        occludedLast = true;
        // (Every shape of a group drawn here, its cutters too: a shape just set to
        // cut still holds the piece it was last meshed with, where meshes are kept
        // (Stats open, snapping), until the mesher is done with the scene again,
        // and it stood over the cut for as long: display-snapshots.ts render.)
      }, previewed.flatMap(group => group.shapes));
    } finally {
      for (const object of guidesHidden) object.visible = true;
      if (stage) ambientOcclusion.time(null); else gpuTimer.end();
    }
    // (What this frame drew the scene into, in pixels: the canvas's own, or fewer while moving. And the same,
    // with its rays' rows, of the last frame drawn while the view moved, which stays to be read once it rests. For tests.)
    const { width: drawnWidth, height: drawnHeight } = ambientOcclusion.drawn, framePixels = `${drawnWidth}x${drawnHeight}`;
    if (viewport.dataset.framePixels !== framePixels) viewport.dataset.framePixels = framePixels;
    if (moving && viewport.dataset.movingPixels !== framePixels) viewport.dataset.movingPixels = framePixels;
    if (moving && rayRows && viewport.dataset.movingRayRows !== rayRows) viewport.dataset.movingRayRows = rayRows;
    // (And how many frames have been drawn at rest since the last moving one, while flat colours are shown: for tests.)
    restFrames = moving ? 0 : restFrames + 1;
    if (flatShown && viewport.dataset.flatRestFrames !== String(restFrames)) viewport.dataset.flatRestFrames = String(restFrames);
    // (A frame that sent a converted mesh's new textures to the GPU: whether it took them, asked once.)
    volumeTextures.drawn(volumeRefused);
    // (The first frame since a project was opened with nothing of it still on its way.)
    if (opening && opening.opened !== undefined && opening.drawn === undefined && opening.fence === undefined && !sceneBusy && !sdf.busy && !volumesWaiting
      && ![...displayConversions.values()].includes(true) && [...volumesShown.values()].every(shown => shown.own)) watchOpening(opening);
    // Whether the last frame asked for by the occlusion's refinement alone
    // reused the scene image (for tests; other frames leave it as it was).
    const reused = ambientOcclusion.reused ? '1' : '0';
    if (refining && viewport.dataset.sceneReused !== reused) viewport.dataset.sceneReused = reused;
    return moving;
  }, undefined, renderer.domElement);
  view.setInvalidate(invalidate);
  for (const event of ['pointerdown', 'pointerup', 'pointercancel', 'wheel', 'keyup', 'click', 'input', 'change', 'drop', 'focusout']) {
    window.addEventListener(event, invalidate, { capture: true, passive: true });
  }
  // Every key's keydown asks for a frame, but a held modifier's repeats: they change nothing (pointer-frames.ts).
  window.addEventListener('keydown', event => { if (keyWantsFrame(event)) invalidate(); }, { capture: true, passive: true });
  // A pointer's moves ask for a frame with a button held, and over the view while something there follows the
  // pointer (a shape being placed, a curve, a polygon or a line cut being drawn): not while it merely crosses
  // the view, the panels, the sheets and the pins (pointer-frames.ts). The gizmo asks for its own as the handle
  // under the pointer changes (tools.ts).
  const pointerFrames = createPointerFrames();
  window.addEventListener('pointermove', event => {
    if (pointerFrames.wants({ overView: event.target === renderer.domElement, buttons: event.buttons, follows: placementActive() })) invalidate();
  }, { capture: true, passive: true });
  document.querySelector('#status')!.textContent = 'Drag to orbit · Shift snaps to a view · Right-drag to pan · Scroll to zoom · Right-click or hold X for the menu';
  // The gizmo's drag-only helpers (axis lines, start and end markers) used to
  // compile their shaders the moment a drag began, a visible stall on the first
  // drag. Compile them while the app is idle, again when AO is switched.
  warmGizmo();
}

/** The graphics adapter's name, as the browser reports it ("Intel(R) Iris(R) Xe Graphics"). */
function graphicsName(renderer: THREE.WebGLRenderer): string {
  try {
    const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    // ANGLE wraps it as "ANGLE (vendor, renderer, driver)", the renderer
    // with a device id and an API: "Intel(R) Iris(R) Xe Graphics (0x9A49) Direct3D11 vs_5_0 ps_5_0".
    const inner = /^ANGLE \((.*)\)$/.exec(name)?.[1], parts = inner?.split(', ');
    const described = parts ? parts[parts.length > 1 ? 1 : 0] : name;
    const cleaned = described.replace(/^ANGLE Metal Renderer: /, '').replace(/ \(0x[0-9a-f]+\)/gi, '').replace(/ (?:Direct3D|OpenGL|vs_)\S*.*$/, '').trim();
    return cleaned.slice(0, 80) || 'unknown';
  } catch { return 'unknown'; }
}

main().catch((error: unknown) => {
  console.error(error);
  document.querySelector('#status')!.textContent = `Unable to start: ${error instanceof Error ? error.message : String(error)}`;
});
