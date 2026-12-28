import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// One action, one undo step, and Undo puts back exactly what was there: main.ts's own code for it, run without WebGL
// (as command-readiness.test.mjs and relief.test.mjs run it), the part between two markers with its free names
// given stand-ins.
const { createHistory } = await load('history');
const { normalizeScatter } = await load('scatter');
const { keptSet, addKeptWhenFree, keptSaid, mouldScale, keptNamed } = await load('matrix-kept');
const { isLocator } = await load('locator');
const { withDescendants } = await load('hierarchy');
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
function mainPart(from, to) {
  const start = mainSource.indexOf(from), end = mainSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `main.ts still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return ts.transpileModule(mainSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
// The same from one of the pieces cut out of main.ts (docs/main-ts-split.md).
function piecePart(file, from, to) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

// The page's selection and a Scatter's (or an instance's) waiting Pick, with Create → SDF shape: main.ts's selection
// callback, main-create.ts's setScatterTarget, main.ts's registerObject and main-create.ts's addSDF. The selection stands in for selection.ts's, whose select()
// tells main at once, as this one does.
function pickingPage() {
  const objects = [], reports = [], keydown = [];
  // (The box that holds the page while one is open, opened with showModal: the page's `dialog:modal`.)
  const boxes = { holding: null };
  const dependencies = {
    THREE, objects, normalizeScatter, report: text => reports.push(text),
    createSelection: (all, canvas, camera, onSelect) => ({ select: value => onSelect(value ? Array.isArray(value) ? [...new Set(value)] : [value] : []) }),
    renderer: { domElement: {} }, view: { camera: {} }, display: {}, gpuDrawn: new Set(), raymarch: { picks: false }, meshlessModels: () => new Set(),
    workplane: { position: new THREE.Vector3(), orientation: new THREE.Quaternion(), cancel() {}, pick: () => false, hover() {}, placing: false },
    isInteracting: () => false, finishDrawing() {}, isCurve: () => false, curveEditor: null, latticeHandles: null, cageHandles: null, softSpot: null, polygonEditor: null, pivotEditor: null,
    tools: { setSelected() {} }, syncPalette() {}, outliner: { sync() {} }, modifiers: { update() {} },
    // (What the page's files ask, src/box-presses.ts: whether a box holds the page.)
    document: { activeElement: null, querySelector: () => ({ textContent: '' }) }, boxHoldsPage: () => !!boxes.holding,
    window: { addEventListener: (type, listener) => { if (type === 'keydown') keydown.push(listener); } },
    objectNumbers: { 'sdf-sphere': 0 }, isSDF: mesh => String(mesh.userData.kind).startsWith('sdf-'),
    configureAffineBounds() {}, setupLocator() {}, setupModifier() {}, setupSDFGuide() {}, scene: { add() {} }, applyObjectVisibility() {},
    updateObjectCount() {}, frameDisplayed() {}, framedAll() {}, spawnScale: 1, getSpawnScale: () => 1, NULL_SIZE: 25, outOfView: () => false,
    newSDF: shape => { const mesh = new THREE.Mesh(); mesh.userData = { kind: `sdf-${shape}`, sdf: {} }; return mesh; },
  };
  const js = [mainPart('  // Picking an instance\'s source:', '  const outliner = createOutliner('),
    piecePart('main-create.ts', '  function setInstanceSource(', '  function addInstance() {'),
    mainPart('  // Escape ends a waiting Pick', '  function selectAll('),
    mainPart('  function registerObject(', '  // A new object out of view says so'),
    piecePart('main-create.ts', '  function addSDF(shape: SDFShape) {', '  function addPolygon(')].join('\n');
  const page = new Function(...Object.keys(dependencies), `let selected = [], history = null, creatingCurve = false;
    // (As main.ts hands it to main-create.ts.)
    const beginEdit = () => history?.begin();
    function visibleSelected() { return selected.filter(mesh => mesh.visible); }
    function commitEdit() { history?.commit(); }
    ${js}
    return { objects, selection, addSDF, get selected() { return selected; }, get picking() { return pickingInstance; },
      /** Pick, pressed in the Inspector (main.ts onPickInstanceSource). */
      pressPick(instance) { pickingInstance = pickingInstance ? null : instance; },
      useHistory(value) { history = value; } };`)(...Object.values(dependencies));
  /** A box that holds the page opened (the rename box, Hotkeys), or none. */
  page.hold = box => { boxes.holding = box; };
  /** A key typed at `target`, as the window's listeners hear it: whether one prevented it or stopped it there. */
  page.key = (key, target) => {
    const calls = { prevented: 0, stopped: 0 };
    const event = { key, target, preventDefault() { calls.prevented++; }, stopImmediatePropagation() { calls.stopped++; } };
    for (const listener of keydown) { if (calls.stopped) break; listener(event); }
    return calls;
  };
  return page;
}

/** Undo history over what these tests look at: the objects, the Scatter's surface and the selection. */
function sceneHistory(page, scatter) {
  const known = new Map();
  return createHistory(() => {
    for (const mesh of page.objects) known.set(mesh.uuid, mesh);
    return { objects: page.objects.map(mesh => mesh.uuid), target: scatter.userData.scatter.targetId, selected: page.selected.map(mesh => mesh.uuid) };
  }, state => {
    page.objects.splice(0, page.objects.length, ...state.objects.map(id => known.get(id)));
    scatter.userData.scatter = normalizeScatter({ ...scatter.userData.scatter, targetId: state.target });
    page.selection.select(state.selected.map(id => known.get(id)));
  }, state => JSON.stringify(state));
}

test('A Scatter\'s waiting Pick is not taken by a shape Create adds: the shape is selected, the Scatter keeps its surface, and Undo and Redo put back exactly what was there', () => {
  const page = pickingPage();
  const ball = new THREE.Mesh(), scatter = new THREE.Mesh();
  ball.name = 'Ball'; ball.userData = { kind: 'sdf-sphere', sdf: {} };
  scatter.name = 'Scatter 1'; scatter.userData = { kind: 'scatter', scatter: normalizeScatter() };
  page.objects.push(ball, scatter);
  page.selection.select([scatter]);
  const history = sceneHistory(page, scatter);
  page.useHistory(history);
  // Pick pressed ("Click the surface to scatter over · Esc cancels"), then Create → SDF Sphere instead.
  page.pressPick(scatter);
  page.addSDF('sphere');
  const sphere = page.objects.at(-1);
  assert.equal(sphere.name, 'SDF Sphere 1');
  assert.deepEqual(page.selected.map(mesh => mesh.name), ['SDF Sphere 1'], 'the new shape is selected, as any new shape is');
  assert.equal(scatter.userData.scatter.targetId, null, 'no surface was clicked: the Scatter covers nothing new');
  assert.equal(page.picking, null, 'the waiting Pick ends there, as Delete ends it');
  assert.equal(history.editing, false);
  // One step: Undo takes the shape away and puts the selection back; Redo brings back the shape, selected.
  history.undo();
  assert.deepEqual(page.objects.map(mesh => mesh.name), ['Ball', 'Scatter 1']);
  assert.deepEqual(page.selected.map(mesh => mesh.name), ['Scatter 1']);
  assert.equal(scatter.userData.scatter.targetId, null);
  assert.equal(history.canUndo, false, 'one step');
  history.redo();
  assert.deepEqual(page.objects.map(mesh => mesh.name), ['Ball', 'Scatter 1', 'SDF Sphere 1']);
  assert.deepEqual(page.selected.map(mesh => mesh.name), ['SDF Sphere 1']);
  assert.equal(scatter.userData.scatter.targetId, null);
  // A Pick that is answered by a click (in the view or the Scene list) still sets the surface, in a step of its own,
  // and the Scatter stays selected.
  page.selection.select([scatter]);
  page.pressPick(scatter);
  page.selection.select([ball]);
  assert.equal(scatter.userData.scatter.targetId, ball.uuid);
  assert.deepEqual(page.selected.map(mesh => mesh.name), ['Scatter 1']);
  assert.equal(page.picking, null);
  history.undo();
  assert.equal(scatter.userData.scatter.targetId, null, 'Undo takes the surface back');
  assert.deepEqual(page.objects.map(mesh => mesh.name), ['Ball', 'Scatter 1', 'SDF Sphere 1'], 'and only the surface');
});

test('An instance\'s waiting Pick goes on past the Escape that closes a box holding the page (the rename box, opened by Enter); from the view, Escape ends it as before', () => {
  const page = pickingPage();
  const ball = new THREE.Mesh(), instance = new THREE.Mesh();
  ball.name = 'Ball'; ball.userData = { kind: 'sdf-sphere', sdf: {} };
  instance.name = 'Instance 1'; instance.userData = { kind: 'instance' };
  page.objects.push(ball, instance);
  page.selection.select([instance]);
  // Pick pressed ("Click the object or group to instance · Esc cancels"), then Enter in the view: the rename box opens for
  // the instance. Escape in its Name field, on the box itself, or on the page (the focus fallen from a box to it) is the
  // box's: nothing takes it from the box, which the browser closes, or from the listeners after this one (Hotkeys').
  page.pressPick(instance);
  page.hold({ open: true });
  for (const [where, target] of [["the rename box's Name field", { tagName: 'INPUT' }], ['the box itself', { tagName: 'DIALOG' }], ['the page', { tagName: 'BODY' }]]) {
    assert.deepEqual(page.key('Escape', target), { prevented: 0, stopped: 0 }, `Escape from ${where}`);
    assert.equal(page.picking, instance, `Escape from ${where}: the Pick still waits`);
  }
  // The box closed: the Pick answered by a click, as before.
  page.hold(null);
  page.selection.select([ball]);
  assert.equal(page.picking, null);
  assert.equal(instance.userData.instanceSourceId, ball.uuid);
  // With no box open, Escape from the view ends a waiting Pick, and is the Pick's alone, as before.
  page.pressPick(instance);
  assert.deepEqual(page.key('Escape', {}), { prevented: 0, stopped: 1 });
  assert.equal(page.picking, null);
  assert.equal(instance.userData.instanceSourceId, ball.uuid, 'nothing picked');
});

// Make blocks (docs/matrix-blocks.md, step 5): main-make.ts's makeBlocks, with Matrix's preview standing in for the one
// that makes the solids (two blocks of a ball, as the worker would give them) and the real matrix-kept.ts adding them.
function makeBlocksPage() {
  const objects = [], reports = [];
  const square = () => {
    const box = new THREE.BoxGeometry(10, 10, 10);
    return { positions: Float32Array.from(box.getAttribute('position').array), index: Uint32Array.from(box.index.array) };
  };
  const made = { kind: 'blocks', step: 1, detail: 'normal', timings: {},
    solids: [0, 1].map(piece => ({ piece, ...square(), meshed: 12, triangles: 12, passes: true, problems: {}, volume: 1000, why: 0, parted: 0, failed: '' })) };
  const matrixPreview = { making: false, dragging: false, cancelMake() {}, makeState: () => ({ ready: true, doubt: [], key: 'shown' }),
    make: async () => ({ made, signature: 'shown', scale: 1, cut: null, as: null }), stillShows: () => true, halvesStale: () => false, madeUnlike: () => false };
  const dependencies = {
    THREE, objects, reports, report: text => reports.push(text), isInteracting: () => false,
    getMatrixPreview: () => matrixPreview,
    matrixParts: () => objects.slice(0, 1), sdfAddingParts: parts => parts, parentOf: () => null,
    sdfSolidBounds: () => new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20)),
    MILLIMETRES: { mm: 1 }, environment: { units: 'mm' }, getHud: () => ({ basis: 'wet' }), STANDARD_104: { shrinkage: .07 }, mouldScale,
    keptSet, addKeptWhenFree, keptSaid, keptNamed, isLocator, withDescendants,
    // (main.ts's worldBounds for the meshes and nulls a set holds: a mesh's surface in world space, a null's position.)
    worldBounds: mesh => { mesh.updateWorldMatrix(true, false); const box = mesh.geometry?.boundingBox ?? (mesh.geometry?.computeBoundingBox(), mesh.geometry?.boundingBox);
      return box && !box.isEmpty() ? box.clone().applyMatrix4(mesh.matrixWorld) : new THREE.Box3().setFromPoints([new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld)]); },
    geometries: { null: new THREE.BufferGeometry() }, shadingMaterial: () => new THREE.MeshBasicMaterial(),
    modelMaterial: () => new THREE.MeshBasicMaterial(), getActiveShading: () => 'white', getSpawnScale: () => 1, NULL_SIZE: 25,
    applyObjectVisibility() {}, updateObjectCount() {}, modifiers: { update() {} },
  };
  return new Function(...Object.keys(dependencies), `let selected = [], history = null;
    // (As main.ts hands them to main-make.ts.)
    const beginEdit = () => history?.begin(), getHistory = () => history;
    const selection = { select(value) { selected = value ? Array.isArray(value) ? [...new Set(value)] : [value] : []; } };
    function commitEdit() { history?.commit(); }
    // (As main.ts's: named, added, and selected unless told not to.)
    function registerObject(mesh, frame, name, notify = true) { if (name) mesh.name = name; objects.push(mesh); if (notify) selection.select(mesh); }
    ${piecePart('main-make.ts', '  let makeAsked = \'\', makeWaiting = false;', '  return { getStopPanels: () => stopPanels')}
    return { objects, reports, selection, makeBlocks, get selected() { return selected; }, useHistory(value) { history = value; } };`)(...Object.values(dependencies));
}

test('Make blocks: Undo puts back the selection there was before, and Redo selects the set again, as just after it was made', async () => {
  const page = makeBlocksPage(), known = new Map(), names = list => list.map(mesh => mesh.name);
  const form = new THREE.Mesh(); form.name = 'Ball'; form.userData = { kind: 'sdf-sphere', sdf: {} };
  page.objects.push(form);
  page.selection.select([form]);
  const history = createHistory(() => {
    for (const mesh of page.objects) known.set(mesh.uuid, mesh);
    return { objects: page.objects.map(mesh => mesh.uuid), selected: page.selected.map(mesh => mesh.uuid) };
  }, state => {
    page.objects.splice(0, page.objects.length, ...state.objects.map(id => known.get(id)));
    page.selection.select(state.selected.map(id => known.get(id)));
  }, state => JSON.stringify(state));
  page.useHistory(history);
  await page.makeBlocks();
  assert.match(page.reports.at(-1), /^Make blocks · Ball · blocks: 2 blocks, /);
  assert.deepEqual(names(page.objects), ['Ball', 'Ball · blocks', 'Ball · blocks · Piece 1', 'Ball · blocks · Piece 2']);
  assert.deepEqual(names(page.selected), ['Ball · blocks'], 'the set is selected once made');
  assert.equal(history.editing, false);
  history.undo();
  assert.deepEqual(names(page.objects), ['Ball'], 'one Undo takes the whole set away');
  assert.deepEqual(names(page.selected), ['Ball'], 'and puts back what was selected');
  assert.equal(history.canUndo, false, 'one step');
  history.redo();
  assert.deepEqual(names(page.objects), ['Ball', 'Ball · blocks', 'Ball · blocks · Piece 1', 'Ball · blocks · Piece 2']);
  assert.deepEqual(names(page.selected), ['Ball · blocks'], 'Redo selects the set again, as just after it was made');
});

// Opening a project (Open, Restore, an earlier version) is one undo step, and it brings the file's mesh detail and
// workplane with its scene (no units: Esper is millimetres, and a file's units from before are left aside). main.ts's
// undo history and its project session's capture and restore, run with stand-ins for the page around them: the
// scene is a name, and Settings, the mesher and the workplane keep only what these read and set.
const { createWholeFields } = await load('whole-fields');
const { boardHistoryKey, boardHistoryMemory } = await load('image-boards');
const { NO_PINS, normalizePins, hasPins, pinsKey } = await load('matrix-pins');
function openingPage() {
  const scene = { name: 'my pot' }, environment = {};
  let meshing = { resolution: 2, decimation: 0 };
  const position = new THREE.Vector3(), orientation = new THREE.Quaternion();
  const dependencies = {
    THREE, createHistory, boardHistoryKey, boardHistoryMemory, NO_PINS, normalizePins, hasPins, pinsKey, boards: null, cageHandles: null, softSpot: null, wholeFields: createWholeFields([]),
    captureScene: () => ({ name: scene.name }), restoreScene: state => { scene.name = state.name; }, sceneHistoryKey: state => state.name,
    environment, settings: { setState: patch => { Object.assign(environment, patch); } },
    sdf: { get meshing() { return { ...meshing }; }, setMeshing: patch => { meshing = { ...meshing, ...patch }; }, whenIdle: async () => {} },
    workplane: { position, orientation, restore: (at, turned) => { position.fromArray(at); orientation.fromArray(turned).normalize(); } },
    createProjectSession: options => ({ ...options, scheduleRecovery() {} }),
    syncActions() {}, invalidate() {}, report() {}, setSceneBusy() {}, openingStep() {}, refineFrame() {},
    objects: [], meshlessModels: () => new Set(), modifiers: { update() {} }, frameDisplayed() {}, framedAll: () => [],
  };
  const page = new Function(...Object.keys(dependencies), `let projectSession = null;
    ${mainPart('  type SceneState = ReturnType<typeof captureScene>;', '  let geometryCommand: AbortController | null = null;')}
    ${mainPart('  history = createHistory<HistoryState>(', '  document.querySelector<HTMLButtonElement>(\'#reset\')!.onclick')}
    ${mainPart('  projectSession = createProjectSession({', '  // A still view\'s occlusion refines over a few frames; it asks for them.')}
    return { history, session: projectSession, commitEdit };`)(...Object.values(dependencies));
  const rounded = values => values.map(value => Math.round(value * 1e6) / 1e6 + 0);
  return {
    history: page.history,
    /** An edit (one undo step): the scene renamed. */
    edit(name) { page.history.begin(); scene.name = name; page.commitEdit(); },
    /** The mesh detail, Set workplane: settings, no undo step. */
    setMeshing(patch) { meshing = { ...meshing, ...patch }; },
    placeWorkplane(at, turned = [0, 0, 0, 1]) { position.fromArray(at); orientation.fromArray(turned); },
    open: file => page.session.restore(file),
    /** What the page has now; and what its autosave and Save write of them. */
    now: () => ({ scene: scene.name, detail: [meshing.resolution, meshing.decimation],
      workplane: [rounded(position.toArray()), rounded(orientation.toArray())] }),
    saved: () => page.session.capture().extras,
  };
}
// (`units`, as a file from before Esper was millimetres may hold: left aside.)
const fileOf = (name, units, [resolution, decimation], [at, turned]) => ({ scene: { name }, extras: { units, meshing: { resolution, decimation }, workplane: { position: at, orientation: turned } } });
const MINE = { detail: [2, 0], workplane: [[0, 0, 0], [0, 0, 0, 1]] };
const TILTED = [[5, 1, 0], [0, 0, 0.707107, 0.707107]];

test('Undo after opening a project brings back the mesh detail and the workplane there were before it, and Redo the file\'s', async () => {
  const page = openingPage();
  page.edit('my pot, thrown');
  // Opened by mistake: a file saved in cm before Esper was millimetres, at Very high, its workplane raised and turned.
  await page.open(fileOf('the opened file', 'cm', [4, 0.3], TILTED));
  const FILE = { detail: [4, 0.3], workplane: TILTED };
  assert.deepEqual(page.now(), { scene: 'the opened file', ...FILE }, 'opened: the file\'s');
  page.history.undo();
  assert.deepEqual(page.now(), { scene: 'my pot, thrown', ...MINE }, 'the opening undone: my pot, at Medium, on the floor');
  assert.deepEqual(page.saved(), { workplane: { position: [0, 0, 0], orientation: [0, 0, 0, 1] }, meshing: { resolution: 2, decimation: 0 }, images: undefined, hiddenRule: 1 },
    'and so are the autosave and Save');
  page.history.undo();
  assert.deepEqual(page.now(), { scene: 'my pot', ...MINE }, 'an undo within my own work leaves them');
  page.history.redo(); page.history.redo();
  assert.deepEqual(page.now(), { scene: 'the opened file', ...FILE }, 'redone: the file\'s again');
  // Within the opened project, an edit made and the detail changed: Undo back past the
  // opening, and Redo, bring each side's back as it was left.
  page.edit('the opened file, trimmed');
  page.setMeshing({ resolution: 3 });
  page.history.undo();
  assert.deepEqual(page.now(), { scene: 'the opened file', ...FILE, detail: [3, 0.3] }, 'an undo within the opened project leaves them');
  page.history.undo();
  assert.deepEqual(page.now(), { scene: 'my pot, thrown', ...MINE });
  page.history.redo();
  assert.deepEqual(page.now(), { scene: 'the opened file', ...FILE, detail: [3, 0.3] }, 'redone: as the opened project was left');
  // Undone again, and another project opened in its place: its undo brings back mine, and its redo its own.
  page.history.undo();
  await page.open(fileOf('another file', 'in', [1, 0], [[0, 2, 0], [0, 0, 0, 1]]));
  const ANOTHER = { detail: [1, 0], workplane: [[0, 2, 0], [0, 0, 0, 1]] };
  assert.deepEqual(page.now(), { scene: 'another file', ...ANOTHER });
  assert.equal(page.history.canRedo, false, 'the first file\'s redo is gone');
  page.history.undo();
  assert.deepEqual(page.now(), { scene: 'my pot, thrown', ...MINE });
  page.history.redo();
  assert.deepEqual(page.now(), { scene: 'another file', ...ANOTHER });
});

test('Within one project, Undo and Redo leave the mesh detail and the workplane as they were last set: they are settings, not edits', async () => {
  const page = openingPage();
  page.edit('my pot, thrown');
  page.setMeshing({ resolution: 3, decimation: 0.2 }); page.placeWorkplane([0, 4, 0]);
  page.edit('my pot, trimmed');
  const SET = { detail: [3, 0.2], workplane: [[0, 4, 0], [0, 0, 0, 1]] };
  page.history.undo(); page.history.undo();
  assert.deepEqual(page.now(), { scene: 'my pot', ...SET });
  page.history.redo(); page.history.redo();
  assert.deepEqual(page.now(), { scene: 'my pot, trimmed', ...SET });
  // A file from before the detail and the workplane were saved leaves them as they are; undone, too.
  await page.open({ scene: { name: 'an old file' }, extras: {} });
  assert.deepEqual(page.now(), { scene: 'an old file', ...SET });
  page.history.undo();
  assert.deepEqual(page.now(), { scene: 'my pot, trimmed', ...SET });
});
