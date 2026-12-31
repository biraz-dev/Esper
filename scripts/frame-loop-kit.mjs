// The page's own frame over a scene, without a browser: the stretches of src/main.ts that bring the scene's surfaces up to date
// and set the blue boxes of buried shapes, group the shapes, leave to their meshes those the display cannot draw, hold the
// forms whose meshes have not come, and have the display draw; that keep a scene and put it back, as Undo does; and that say
// how large a shape is. They run with the page's own modules around them (the display on a stand-in graphics card,
// display-page.mjs; the mesher, whose helper's answers the test gives; the shapes' surfaces, and the meshes on show). So a test
// can ask after every frame what stands on the screen, and as what. (All of it main.ts's own text, not calls written to be like
// its own. Without the one that gives the shapes the surfaces the mesher made, the kit told of a form lost from the screen that
// the page never lost: with no mesh on show for it, a shape is drawn as itself, by the surface it had last. And its own Undo
// left out the two updates that the page's selections make in one, and showed at once what the page shows with its mesh.)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { standInCard } from './display-page.mjs';

const { createRaymarchPreview, matrixLook, matrixRayWhole, previewGroup, previewProgram, previewRefusal } = await load('sdf-raymarch');
const { isSDF, sdfPreviewShapes, sdfSeed } = await load('sdf'), { withDescendants } = await load('hierarchy'), { deformers } = await load('sdf-deformation');
const { isCage, isGridShape } = await load('grid-shape'), { createPreviewMemo, groupsDiffer } = await load('preview-memo'), { createHeldGroups } = await load('held-groups');
const { copiedModels } = await load('scatter'), { createModifiers, sourceGeometry } = await load('modifiers'), { createProgressiveSDF } = await load('progressive-sdf'), { createDisplaySnapshots } = await load('display-snapshots'), { applyObjectVisibility, isObjectVisible } = await load('object-visibility');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state'), { setupSDFGuide, updateSDFGuide, colorSDFGuide, disposeSDFGuide } = await load('sdf-guide'), { sdfAssemblies } = await load('sdf-scope'), { createWholeFields } = await load('whole-fields');
const { setupLocator, isLocator } = await load('locator'), { setupModifier, disposeModifierDisplay, isModifier, isCurve } = await load('modifier-objects'), { configureAffineBounds } = await load('affine-bounds'), { createGeometryResources } = await load('geometry-resources'), { createProgramKeeper } = await load('program-keeper');
const { createWireOverlay, loadWire, setWireDisplay } = await load('wire-display'), { DEFAULT_CERAMIC, parseCeramic } = await load('ceramic'), { normalizeSDF } = await load('sdf'), { primitiveBounds } = await load('sdf-primitives'), { cageBounds } = await load('cage-volumes');
export const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
export const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'), tools = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8');
/** A stretch of main.ts, or of a piece of it, by the text at its two ends, as the browser runs it. */
export function cut(from, to, source = main) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start > 0 && end > start && source.indexOf(from, start + 1) < 0, `main.ts holds "${from.trim()}", once`);
  return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^"use strict";/, '');
}
const UPDATE = cut('  const modifiers = { update() {', '  // Cages\' grids come from the cage helper');
const SCENE = cut('  function captureScene() {', '  function updateObjectCount() {');
// (How large a shape is: for F, for a new Shell's wall, and for Box, Lasso and Paint, whose tool is handed what it asks.)
const SIZES = [cut('  const shownBare = ', '  let meshlessModels = '), cut('  const frameDisplayed = ', '  // What framing all frames:'), cut('  function shellShapeBounds(', '  // SDFs that only cut: cutters, and'), cut('  function worldBounds(', '  // A new null named `name` holding'),
  cut('  setSelectionModes(createSelectionModes(', '\n  function cycleSelection()', tools)].join('\n');
const VOLUME = cut('  const previewVolume = (mesh: THREE.Mesh, reach: number, near?: readonly [number, number]) => {', '  // A converted mesh drawn without a mesh, whose textures need a grid the');
const FRAME = cut('    let previewed: PreviewGroup[] = [], refining = false, rayRows = \'\';', '    const matrixShown = previewing');
const ASK = cut('  const volumesRefused = ', '  const previewVolume = ');
const MESHLESS = cut('  cardDraws = mesh => ', '  watchShaderErrors(');

const matcap = new THREE.Texture(), look = () => new THREE.MeshMatcapMaterial({ matcap });
let made = 0;
const placed = (mesh, position, parent) => { mesh.uuid = `object-${String(made++).padStart(5, '0')}`; mesh.userData.parentId = parent?.uuid ?? null; mesh.position.fromArray(position); mesh.updateMatrixWorld(); return mesh; };
export const ball = (position, { parent, blend = .2, operation = 'union' } = {}) => { const mesh = new THREE.Mesh(sdfSeed(), look()); mesh.userData = { kind: 'sdf-sphere', shading: 'white', sdf: { radius: .5, blend, operation } }; return placed(mesh, position, parent); };
/** A converted mesh, a unit box, with textures of its own (where they lie: what they hold is nobody's business here). Until it
 * is meshed it has its import to show, the box; a Cage has nothing. */
export function converted(position, { parent, blend = .2 } = {}) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), look());
  mesh.userData = { kind: 'sdf-volume', shading: 'white', sdf: { operation: 'union', blend }, volume: { voxelSize: .05, bandVoxels: 4 } };
  return placed(mesh, position, parent);
}
const helper = (kind, parent, position, data) => { const mesh = new THREE.Mesh(new THREE.BufferGeometry(), look()); mesh.userData = { kind, shading: 'white', ...data }; return placed(mesh, position, parent); };
export const group = (parent, position = [0, 0, 0]) => helper('null', parent, position, { displayScale: [1, 1, 1] });
export const field = (parent, position = [0, 0, 0]) => helper('field', parent, position, { fieldTargets: null, field: { radius: 2, strength: 1, translation: [0, .3, 0], rotation: [0, 0, 0], scale: [1, 1, 1], flow: true } });
/** A linked copy of a shape, or of a group with all it holds: a mesh in either display. */
export const linked = (source, position) => helper('instance', undefined, position, { displayScale: [1, 1, 1], instanceSourceId: source.uuid });
/** A Symmetry, far to the left: what is put into it stands on its other side too, and none of it is cut away by its plane. */
export const mirror = () => helper('symmetry', undefined, [-1000, 0, 0], {});
/** What a surface shows: how many pieces that were made (a triangle each, which lies flat: `answer`), and whether an import, a box. */
const shows = geometry => { const at = geometry.getAttribute('position'), all = at?.count ?? 0; let flat = 0; for (let i = 0; i < all; i++) flat += Math.abs(at.getZ(i)) < .1; return { made: flat / 3, imported: all > flat }; };
const texture = size => { const made = new THREE.Data3DTexture(new Uint16Array(size ** 3), size, size, size); made.format = THREE.RedFormat; made.type = THREE.HalfFloatType; made.needsUpdate = true; return made; };
export const grid = (size = 4) => ({ near: texture(2), far: texture(size), nearOrigin: new THREE.Vector3(-.6, -.6, -.6), nearSpacing: .05, nearCounts: new THREE.Vector3(25, 25, 25),
  farOrigin: new THREE.Vector3(-1, -1, -1), farSpacing: .2, farCounts: new THREE.Vector3(size, size, size), band: .2, threshold: .15, cap: 1, stride: 1 });

/**
 * A page over `objects` (a list the test goes on to change). `links(name)`: whether one of the display's programs links on the card
 * (display-page.mjs, whose other settings `of` may hold too). `between`: whether they are built between the frames; else each is
 * in the frame that first draws with it.
 */
export function openScene(objects, { between = true, links = () => true, ...of } = {}) {
  const clock = { now: 1000 }, card = standInCard({ clock, linkMs: 0, drawMs: 0, links, samplers: true, ...of }), due = [];
  const renderer = new THREE.WebGLRenderer({ canvas: card.canvas, context: card.gl }), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1.6, .1, 100), target = new THREE.WebGLRenderTarget(8, 8, { type: THREE.HalfFloatType, samples: 4 });
  renderer.setPixelRatio(1); renderer.setSize(640, 400, false); camera.position.set(0, 0, 8); camera.updateMatrixWorld();
  // (Drawn with a program that does not link, a form costs the page the display: main.ts watchShaderErrors, standDown.)
  const fell = []; renderer.debug.onShaderError = (gl, program) => { fell.push(program.name); };
  let asked = 0, state;
  const invalidate = () => { asked++; };
  const later = (run, ms) => { const entry = { run, at: clock.now + ms }; due.push(entry); return () => { const at = due.indexOf(entry); if (at >= 0) due.splice(at, 1); }; };
  const preview = createRaymarchPreview(scene, renderer, { between, later, now: () => clock.now, onCompiled: invalidate, quiet: () => !state.moving, bends: () => state.soft, grids: () => objects.filter(isGridShape).length });
  // The mesher's jobs, answered when the test says (a triangle for each shape); those that only warm a drag up are left aside.
  const requests = [], grids = new Map(), runner = { run: (job, key) => new Promise((resolve, reject) => { if (key.includes(':live:')) requests.push({ job, key, resolve, reject }); }),
    cancel(key) { for (const request of requests.splice(0)) if (request.key === key) request.reject(new DOMException('cancelled', 'AbortError')); else requests.push(request); } };
  const letGo = createProgramKeeper(renderer), sdf = createProgressiveSDF({}, objects, () => {}, runner, invalidate), meshModifiers = createModifiers(objects, () => {}, sdf.geometry, sdf.sharedEvaluation, letGo), display = createDisplaySnapshots(scene, objects, meshModifiers.frames);
  const geometryResources = createGeometryResources(), wireOverlay = createWireOverlay(letGo), framed = [];
  const volumeTextures = { frame() {}, sent: [], drawn(refusal) { const sent = volumeTextures.sent.splice(0); if (sent.length) volumeTextures.answers.push(refusal(sent)); }, answers: [] };
  // (The textures of larger forms that were sent, as main.ts takes them to ask after them; and how many forms a frame asks for.)
  let given = 0;
  const atlases = [], raymarch = Object.create(preview, { takeAtlases: { value() { const sent = preview.takeAtlases(); atlases.push(...sent); return sent; } }, show: { value(groups, ...how) { given = groups.length; return preview.show(groups, ...how); } } });
  state = {
    THREE, wasm, objects, selected: [], moving: false, soft: false, still: true, light: null, sdf, raymarch, renderer, gl: card.gl, invalidate, heldGroups: createHeldGroups(), cageDrawn() {},
    sdfDisplayOn: () => !state.sdfDisplayProblem && state.pureSDF, sdfDisplayProblem: '', pureSDF: true, gpuPreview: { checked: false }, surfaceAnalysis: { enabled: false }, matrixPreview: { setAvailable() {}, observe() {}, shading: () => null },
    meshingBusy: () => state.moving, previewing: false, previewHolds: false, volumesShown: new Map(), gridsAsked: new Set(), volumesWaiting: false, volumeTextures, tightVolumes: true, meshedWhy: [], undrawn: new Set(),
    renderMode: { active: false }, previewGroups: createPreviewMemo(), checkGroups: false, viewport: { dataset: {}, setAttribute() {} }, view: { camera, frameObjects: boxes => framed.push(...boxes) }, motionFrame: { scale: 1 }, matrixLook: { ...matrixLook }, ambientOcclusion: { straight: () => false },
    volumeFor(mesh) { if (!grids.has(mesh.uuid)) grids.set(mesh.uuid, grid()); const volume = grids.get(mesh.uuid); return volume && { volume, own: true }; },
    meshlessModels: () => new Set(), cardDraws: () => false, copiedModels, hudShown: () => false, snapping: null,
    withDescendants, isSDF, deformers, sdfPreviewShapes, previewProgram, previewGroup, previewRefusal, isGridShape, isCage, groupsDiffer, matrixRayWhole,
    // (An update's, and an Undo's. A selection syncs the page's panels, and that begins with an update.)
    applyObjectVisibility, isObjectVisible, meshModifiers, display, sdfAssemblies, updateSDFGuide, sceneBusy: false, syncingPalette: false, objectOptions: null, inspector: null, alignmentControls: null, outliner: { sync() {} }, tools: { setSelected() {}, tool: 'select' }, componentTargets: () => [], visibleSelected: () => state.selected.filter(({ visible }) => visible), document: { querySelector: () => null },
    selection: { release() {}, invalidateSurfaceHover() {}, select(value) { for (const mesh of state.selected) colorSDFGuide(mesh, false); state.selected = value ? [value].flat() : []; for (const mesh of state.selected) colorSDFGuide(mesh, true, mesh === state.selected.at(-1)); page.update(); } },
    scene, letGo, captureSceneObjects, restoreSceneObject, shadingMaterial: look, activeShading: 'white', activeCeramic: { ...DEFAULT_CERAMIC }, spawnScale: 1, parseCeramic, DEFAULT_CERAMIC, setWireDisplay, loadWire, configureAffineBounds, setupLocator, setupModifier, setupSDFGuide, disposeModifierDisplay, disposeSDFGuide,
    wholeFields: createWholeFields(objects), latticeHandles: null, cageHandles: null, curveEditor: null, polygonEditor: null, pivotEditor: null, updateObjectCount() {}, pruneCeramics() {}, drawCeramicPins() {}, geometryResources, projectSession: null,
    normalizeSDF, cageBounds, sourceGeometry, primitiveBounds, isModifier, isLocator, isCurve, setSelectionModes() {}, createSelectionModes: (canvas, from, modes) => { state.modes = modes; }, getSelected: () => state.selected,
  };
  // (What main.ts names is looked up among these; one that none of them is stops the test, by its name.)
  const names = new Proxy(state, { has: (_, name) => typeof name === 'string' && !(name in globalThis), set: (own, name, value) => { own[name] = value; return true; }, get: (own, name) => { if (typeof name === 'string' && !(name in own)) throw new ReferenceError(`main.ts's frame reads ${name}, which frame-loop-kit.mjs does not have`); return own[name]; } });
  const { frame, ask, modifiers, captureScene, restoreScene, frameDisplayed, shellShapeBounds } = new Function('names', `with (names) { ${MESHLESS}\n${VOLUME}\n${ASK}\n${UPDATE}\n${SCENE}\n${SIZES}
    return { frame() { ${FRAME}\nreturn previewed; }, ask: askTextures, modifiers, captureScene, restoreScene, frameDisplayed, shellShapeBounds }; }`)(names);
  sdf.setDrawn(() => state.meshlessModels());
  // (What a test puts into the list is entered into the scene as the page enters it, main.ts registerObject, and what it takes out
  // of the list leaves the scene, removeObjects.)
  const entered = new Set(), enter = () => {
    for (const mesh of entered) if (!objects.includes(mesh)) { disposeModifierDisplay(mesh); disposeSDFGuide(mesh); mesh.removeFromParent(); entered.delete(mesh); }
    for (const mesh of objects) if (!entered.has(mesh)) { configureAffineBounds(mesh); setupLocator(mesh, card.canvas); setupModifier(mesh, card.canvas); setupSDFGuide(mesh, card.canvas); scene.add(mesh); entered.add(mesh); }
  };
  const boxed = mesh => mesh.children.some(({ name, visible, geometry }) => name === 'SDF operand guide' && visible && !!geometry.getAttribute('position')?.count);
  const page = {
    objects, state, sdf, display, preview, card, renderer, scene, requests, grids, fell, atlases,
    /** How many frames have been asked for since this was last read. */
    get asked() { const all = asked; asked = 0; return all; },
    /** The surfaces brought up to date with the scene, as each frame begins and as the page's commands and selections do. */
    update() { enter(); modifiers.update(); },
    /** A frame, and what its promises do after it: what the card drew in it (each group with its shapes), of how many it was asked
     * for (`given`), and what stands on the screen as a mesh, made by the mesher or, until then, imported; `copies`: of
     * how many shapes each linked one shows what was made; `boxed`: the shapes with a blue box round them, as buried. */
    async frame() {
      asked = 0; given = 0; page.update(); geometryResources.sync(objects);
      const groups = frame(), hidden = new Set(groups.flatMap(({ shapes }) => shapes));
      wireOverlay.update(display.rendered, true); renderer.setRenderTarget(target); display.render(() => renderer.render(scene, camera), [...hidden]); renderer.setRenderTarget(null); ask();
      const shown = objects.filter(mesh => isSDF(mesh) && mesh.visible && !hidden.has(mesh)), look = mesh => shows(display.surface(mesh).geometry);
      page.last = { groups, given, meshes: shown.filter(mesh => look(mesh).made), imports: shown.filter(mesh => look(mesh).imported), copies: new Map(objects.filter(mesh => mesh.userData.kind === 'instance' && mesh.visible).map(mesh => [mesh.uuid, look(mesh).made])), held: groups.filter(({ held }) => held), solids: groups.flatMap(({ solids }) => solids), boxed: objects.filter(mesh => mesh.visible && boxed(mesh)) };
      await page.settle(); return page.last;
    },
    /** How large each shape on show is taken to be: by F, which frames it (`framed`), by a new Shell, for its wall, and by Box, Lasso and Paint (`picked`). */
    sizes() {
      const picked = new Map(state.modes.getCandidates().map(({ id, bounds }) => [id, bounds])), shapes = objects.filter(mesh => isSDF(mesh) && mesh.visible); framed.length = 0; frameDisplayed(shapes);
      return shapes.map((mesh, i) => ({ mesh, framed: framed[i].isBox3 ? framed[i] : new THREE.Box3().setFromObject(framed[i]), shelled: shellShapeBounds(mesh), picked: picked.get(mesh.uuid) }));
    },
    /** The scene as the page's history keeps it. */
    keep: () => captureScene(),
    /** A scene that was kept put back, or this one: each object made anew under the id it had, as Undo and Redo do; `another`: it is
     * another project's, opened. */
    restore(another = false, kept = captureScene()) { enter(); entered.clear(); restoreScene(kept, another); for (const mesh of objects) entered.add(mesh); },
    /** The mesher's helper answers what it was asked, and what that lets the mesher ask. `none(id)`: whether a shape comes out
     * without a surface (cut away whole). */
    async answer(none = () => false) { for (const { job, resolve } of requests.splice(0)) resolve(job.objects.map(({ id }) => ({ id, limited: false, index: null, vertices: new Float32Array(none(id) ? [] : [0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) }))); await page.settle(); },
    /** It answers that it cannot make them, as where a Detail asks for more than it can hold. */
    async fail() { for (const { reject } of requests.splice(0)) reject(new Error('more than it can hold')); await page.settle(); },
    async settle() { for (let turn = 0; turn < 60; turn++) await Promise.resolve(); },
    /** The queue's timers, as time passes with no frame. */
    pass(ms = 60_000) { const until = clock.now + ms; for (;;) { const next = due.reduce((first, entry) => !first || entry.at < first.at ? entry : first, null); if (!next || next.at > until) break; due.splice(due.indexOf(next), 1); clock.now = Math.max(clock.now, next.at); next.run(); } clock.now = until; },
    dispose() { sdf.dispose(); meshModifiers.dispose(); display.dispose(); wireOverlay.dispose?.(); preview.dispose(); renderer.dispose(); },
  };
  return page;
}
