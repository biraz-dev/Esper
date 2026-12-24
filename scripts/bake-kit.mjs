// Bake SDF as the page runs it, for the tests of what a bake takes and hides (scripts/slice-bake-piece.test.mjs,
// scripts/bake-children.test.mjs, scripts/bake-cuts-kept.test.mjs): main-bake.ts's own code (bakeSubject, collectExport,
// stowForm, the Hollower's form, bakeSDFObject, bakeLine, bakeRefusal, the Bake SDF command), with the helpers main.ts hands it (registerObject, cuttingSDFs, worldBounds, groupUnder,
// rootCutters, cuttersNear) and main-files.ts's slicedSolids, its meshing and conversion done here as the helper
// workers do them (Export STL's meshing: slice-export-kit.mjs exportedSTL). With no GPU display: no textures asked.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { objectNumbers } from './object-numbers.mjs';
import { wasm, isSDF, normalizeSDF, withDescendants, parentOf, reparent, sdfJobObjects, volumeFieldAt, createVolumeKernel } from './slice-kit.mjs';
import { exportedSTL, stlTriangles } from './slice-export-kit.mjs';

const { sdfFormParts } = await load('sdf');
const { sdfAssemblies, sdfShells, sdfScopeGroups, sdfPiecesApart, sdfScopeReaches, sdfAssemblyReaches } = await load('sdf-scope');
const { sdfOperationCode, sdfCutReach } = await load('sdf');
const { scopedModifiers, bendsOf, keepingBends, changedBendsLine } = await load('sdf-deformation');
const { resolveInstanceSources, instanceModels } = await load('instances');
const { panelRefusal, panelRefused } = await load('panel-refusal');
const { outOfMemory } = await load('worker-stop');
const { isObjectHidden, isObjectVisible, setObjectsHidden, applyObjectVisibility, cagesComing, cagesAwaited, cagesLeftOut, cageFormless, cagesFormless, cageRefused, cageUnmade,
  eyeClosed, formsAwaited, formsComingSaid, formsComingWhen } = await load('object-visibility');
const { isGridShape, isCage } = await load('grid-shape');
const { cageAwaited, cageBounds, cageBuilt, cageGuessBounds, cagesSettled, cageTroubled } = await load('cage-volumes');
const { exportCages, exportObjects, exportSDFSources, shellForm, onePieceAtATime, slicedSolidCount } = await load('export-selection');
const { isLocator, createLocatorGeometry } = await load('locator');
const { isModifier } = await load('modifier-objects');
const { sourceGeometry } = await load('modifiers');
const { primitiveBounds } = await load('sdf-primitives');
const { configureAffineBounds } = await load('affine-bounds');
const { normalizeVolumeSettings, MAX_VOLUME_MEMORY_MB } = await load('volume-types');
const { hollowVoxelSize, bakeTriangleRefusal, bakeVoxelSize, bakeWall, formatLength, BAKE_WALL_VOXELS, bakeFailure } = await load('hollower');
const { weldPositions } = await load('mesh-data');
const { prepareVolumeConversion } = await load('volume-conversion');
const { VOLUME_DETAIL_PRESETS, volumeDetailId } = await load('volume-quality');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeVolumeJob } = await load('volume');

const kernel = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
const volumes = createVolumeKernel(new WebAssembly.Instance(kernel).exports);
const runner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(wasm, volumes, job) : executeSDFJob(wasm, job); } };
const between = (from, to, file = 'main.ts') => {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} holds "${from.trim()}"`);
  return source.slice(start, end);
};
const bakeJS = ts.transpileModule([
  between('  function registerObject(', '  // A new object out of view says so'),
  between('  function cuttingSDFs() {', '  // Escape ends a waiting Pick'),
  between('  function worldBounds(', '  // Make Panels and Make blocks (main-make.ts).'),
  between('  function rootCutters() {', '  // Bake SDF, and the host given'),
  between('  async function slicedSolids(', '  exportButton.onclick', 'main-files.ts'),
  between('  const listed = (meshes', '  // Mesh Master (mesh-master-panel.ts)', 'main-bake.ts'),
  between('  let panelSubject: BakeSubject | null = null', '  function holdForPanel()', 'main-bake.ts'),
  between('  function holdForPanel()', '  function meshFromTriangles(', 'main-bake.ts'),
  between('  const stowedOf = ', '  // `stow`: the baked mesh stands in for the Hollower\'s form', 'main-bake.ts'),
  between('  const bakeCancelled = ', '  // Why the Bake SDF command cannot take a form', 'main-bake.ts'),
  between('  // Why the Bake SDF command cannot take a form', '  // The bake\'s own mesh detail', 'main-bake.ts'),
  between('  // The bake\'s own mesh detail', '  const panelHost = {', 'main-bake.ts'),
  between('  const panelHost = {', '  // Mesh Master: fewer triangles', 'main-bake.ts'),
  between('  const hollower = createHollowerPanel({', "  document.querySelector<HTMLButtonElement>('#hollower')", 'main-bake.ts'),
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const { MESHER_LIMIT } = await load('hollower');
// The window's keydown handler up to where it turns to the keymap: the Escape that stops the work under way
// (main-arrange.ts), as scripts/slice-export-page.test.mjs takes it.
const escapeJS = (() => {
  const source = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8'), opening = "  window.addEventListener('keydown', event => {\n";
  const start = source.lastIndexOf(opening, source.indexOf('getGeometryCommand()!.abort();')), end = source.indexOf('    const target = event.target as HTMLElement;', start);
  assert.ok(start >= 0 && end > start, 'main-arrange.ts still opens a keydown handler with the Escape that stops the work under way');
  return ts.transpileModule(`function escapeKey(event) {\n${source.slice(start + opening.length, end)}}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
})();

/** The bake around `objects`: `bake(chosen, { wall })` bakes what Export STL writes of what a bake of `chosen` takes, as
 * drawn (nothing chosen: the scene's form), as the Bake SDF command does; with a wall, the Hollower opened on `chosen`
 * and its Bake SDF, as its host runs them (collectExport, then bakeSDFObject stowing the Hollower's form). Its record,
 * and its line. (The command's refusal is not asked first: `refusal`.) `subject(chosen, hiding)`: what such a bake would
 * stand for (bakeSubject), worked out before anything is meshed. `refusal(chosen)`: why the Bake SDF command would not
 * take it (bakeRefusal; null: it would). `collect(chosen, hollowing)`: what Mesh Master (or with `hollowing`, the
 * Hollower) is opened on. `command(chosen)`: the Bake SDF command on `chosen`, as a key runs it, and its last line (all
 * it said: `reports`; the work under way, which Escape stops: `work`; each time it held the scene or let it go: `busy`).
 * `escape(event)`: Escape pressed, as the page's own key handler takes it (main-arrange.ts). `choose(chosen)`: the
 * selection changed to `chosen`, as a row clicked in the Scene list changes it while a command waits. `cancelBake()`:
 * main-bake.ts's. `panels(chosen)`: the hosts main-bake.ts gives Mesh Master (`meshMaster`) and the Hollower
 * (`hollower`), opened on `chosen`. `selectionSTL`, where given, takes the place of Export STL's meshing of what is
 * chosen (a stand-in that fails as the page does out of memory, say). */
export function bakery(objects, { selectionSTL: meshed } = {}) {
  const reports = [], busy = [];
  const work = { volumeConversionKey: null, conversionRepairing: false, meshOperation: null, ioVersion: 0, exporting: false, slicing: false, baking: null, cancelFileRead: undefined };
  // (Export STL's meshing of what is chosen, as drawn, at the detail asked for: main-files.ts selectionSTL.)
  const selectionSTL = meshed ?? (async (chosen, meshing = { resolution: 2 }) => (await exportedSTL(objects, chosen, { resolution: meshing.resolution ?? 2, apart: false })).stl);
  const deps = { isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, setSceneBusy: on => busy.push(on), report: message => reports.push(message), MESHER_LIMIT,
    THREE, objects, isSDF, normalizeSDF, sdfAssemblies, sdfShells, sdfScopeGroups, sdfPiecesApart, isObjectVisible, selectionSTL, stlTriangles,
    onePieceAtATime, slicedSolidCount, isGridShape, isCage, cageAwaited, cageBounds, cageBuilt, cageGuessBounds, cagesSettled, cageTroubled, cagesComing, cagesAwaited, cagesLeftOut, cageFormless, cagesFormless, cageRefused, cageUnmade,
    eyeClosed, formsAwaited, formsComingSaid, formsComingWhen,
    isObjectHidden, setObjectsHidden, applyObjectVisibility, exportCages, exportObjects, exportSDFSources, shellForm, isLocator, isModifier, sourceGeometry, primitiveBounds,
    configureAffineBounds, withDescendants, parentOf, reparent, normalizeVolumeSettings, MAX_VOLUME_MEMORY_MB, hollowVoxelSize, bakeTriangleRefusal, bakeVoxelSize,
    bakeWall, formatLength, BAKE_WALL_VOXELS, bakeFailure, weldPositions, prepareVolumeConversion, VOLUME_DETAIL_PRESETS, volumeDetailId,
    objectNumbers: objectNumbers(), setupLocator() {}, setupModifier() {}, setupSDFGuide() {}, setWireDisplay() {},
    scene: { add() {} }, frameDisplayed() {}, framedAll() {}, renderer: { domElement: {} }, updateObjectCount() {}, modifiers: { update() {} },
    beginEdit() {}, commitEdit() {}, shadingMaterial: () => new THREE.MeshBasicMaterial(), modelMaterial: () => new THREE.MeshBasicMaterial(),
    activeShading: 'white', getActiveShading: () => 'white', geometries: { null: createLocatorGeometry() }, spawnScale: 1, NULL_SIZE: 25,
    sdfDisplayOn: () => false, volumeTextures: null, volumeSourcePositions: null, volumeDescriptor: null, volumeAsk: null, work,
    sdf: { meshing: { resolution: 2, decimation: 0 } }, sdfWorker: runner, sdfScopeReaches, sdfAssemblyReaches, sdfOperationCode, sdfCutReach, scopedModifiers,
    // (What stowForm keeps of a Field or Lattice beside what it hides, and the key its footer names: sdf-deformation.ts.)
    bendsOf, keepingBends, changedBendsLine, keysFor: id => id === 'undo' ? ['Ctrl+Z'] : [],
    resolveInstanceSources, instanceModels, panelRefusal, panelRefused, outOfMemory,
    // (The panels' hosts: what they hand on as they are made, and the Hollower's made as it is.)
    module: null, invalidate() {}, activeMatcap: () => null, bakeTriangles() {}, downloadSTL() {}, createHollowerPanel: host => host };
  const scope = new Function(...Object.keys(deps), `
    let selected = [];
    const getSelected = () => selected, selection = { select(chosen) { selected = !chosen ? [] : Array.isArray(chosen) ? [...chosen] : [chosen]; } };
    ${bakeJS}
    return { choose: chosen => { selected = [...chosen]; }, bakeSubject, collectExport, bakeSDFObject, bakeLine, bakeRefusal, bakeSDFCommand, cancelBake, panelHost,
      hollowerHost: hollower,
      hollowerBake: (positions, wall) => bakeSDFObject(positions, panelSubject, { cancelled: false, panel: true },
        { wall, suffix: 'hollow', bakedIn: panelOwn, stowing: panelForm, stowed: made => panelStowed ??= made }) };`)(...Object.values(deps));
  return {
    reports, work, busy,
    async command(chosen = []) { scope.choose(chosen); await scope.bakeSDFCommand(); return reports.at(-1); },
    escape(event = { key: 'Escape', repeat: false, target: {}, preventDefault() {} }) {
      const escapeKey = new Function('getGeometryCommand', 'getMatrixPreview', 'getStopPanels', 'work', 'cancelBake', 'meshWorker', 'sdfWorker', 'report', 'boxHoldsPage',
        `${escapeJS}\nreturn escapeKey;`)(() => null, () => ({ making: false }), () => null, work, scope.cancelBake, { cancel() {} }, runner, message => reports.push(message), () => false);
      escapeKey(event);
    },
    cancelBake() { scope.cancelBake(); },
    choose(chosen = []) { scope.choose(chosen); },
    panels(chosen = []) { scope.choose(chosen); return { meshMaster: scope.panelHost, hollower: scope.hollowerHost }; },
    subject(chosen = [], hiding = true) { scope.choose(chosen); return scope.bakeSubject(hiding); },
    refusal(chosen = []) { scope.choose(chosen); return scope.bakeRefusal(scope.bakeSubject()); },
    async collect(chosen = [], hollowing = false) { scope.choose(chosen); return scope.collectExport(hollowing); },
    async bake(chosen = [], { wall } = {}) {
      scope.choose(chosen);
      if (wall !== undefined) {
        // (The Hollower: opened on the selection, then its Bake SDF of the form it shows.)
        const { positions } = await scope.collectExport(true), done = await scope.hollowerBake(positions, wall);
        return { ...done, line: scope.bakeLine(done) };
      }
      const subject = scope.bakeSubject();
      // (What Export STL writes of the selection as drawn, at the bake's own detail, as the bake asks for it.)
      const positions = stlTriangles(await selectionSTL(subject.chosen));
      const done = await scope.bakeSDFObject(positions, subject, { cancelled: false, panel: false }, { suffix: 'baked', stowing: () => subject.form });
      return { ...done, line: scope.bakeLine(done) };
    },
  };
}

/** The form at `points` (three numbers each), as the helper workers work it out (hidden shapes left out; converted shapes
 * from their grids). */
export function formAt(objects, points) {
  for (const mesh of objects) mesh.updateMatrixWorld(true);
  const models = sdfFormParts(objects).filter(isSDF);
  return volumeFieldAt(wasm, createVolumeKernel(new WebAssembly.Instance(kernel).exports),
    { objects: sdfJobObjects(models, objects), quality: 'export', indexed: false, settings: { resolution: 2, decimation: 0 } }, points, 0);
}

/** How many of `points` lie inside the form. */
export const inside = (objects, points) => formAt(objects, points).reduce((count, value) => count + (value < 0 ? 1 : 0), 0);
