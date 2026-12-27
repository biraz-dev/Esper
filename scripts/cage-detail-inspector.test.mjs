import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { bakery } from './bake-kit.mjs';

// A Cage's Detail in the Inspector (options.ts, its changes in main-tools.ts, cage-detail.ts): a list of the levels
// for the Cages selected, 'Mixed' where they differ, waiting while a Cage's form at its level is still to come (not for
// a hidden Cage, whose grid is not made for it, nor for one whose form could not be made, which says why); under it the
// grid's step in the scene and the Shell walls that hold there, and a note where a level would show more than it
// exports, or where a Cage was built below its level; a level too fine for one of them refused beforehand, naming it,
// and none changed; one choice one Undo step for all; and a level that could not be made put back (main.ts), as if never
// chosen while it is the last step, and said. And Bake SDF holds a Cage's grid step, as it holds a converted mesh's
// voxels (main-bake.ts).
//
// Seen failing before the change. And on wrong cures: a refusal that changes the Cages that can take the level (only
// the one too fine refused); the list free while the form is coming (a choice judged on the form before); a put back
// made an edit of its own even while it is the last step (its Redo choosing the level that cannot be made again); and
// a Cage's step baked without its scale.

const { createOptions } = await load('options');
const { newCageMesh, cageDetailOf, setCageDetail } = await load('cage-record');
const { cageForm } = await load('cage-forms');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageBuilt, cageDetailChanged, startCageDrag, endCageDrag } = await load('cage-volumes');
const { cageDetailShown, cageDetailRefusalOf, cageDetailKeys } = await load('cage-detail');
const { CAGE_DETAIL_LEVELS, cageDetailPutBackSaid } = await load('volume-quality');
const { isSDF, normalizeSDF, SDF_OPERATIONS, NEW_SDF } = await load('sdf');
const { defaultVolumeSettings } = await load('volume-types');
const { deformationDescriptor } = await load('sdf-deformation');
const { isCage } = await load('grid-shape');
const { junctionBlendOf } = await load('cage-record');
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { createHistory } = await load('history');
const { bakeVoxelSize } = await load('hollower');
const { createProgressiveSDF } = await load('progressive-sdf');

const material = () => new THREE.MeshMatcapMaterial();
const cage = (name, form = 'box') => { const mesh = newCageMesh(cageForm(form), material(), 'white'); mesh.name = name; return mesh; };
/** Lets the promises already settled run their handlers. */
const settled = () => new Promise(resolve => setImmediate(resolve));
/** A settled grid as the helper sends it, for a Cage `across` millimetres each way: its sizes at the three levels
 * (`extra`, Extra fine's nodes, where given), its step and level. */
const built = ({ factor = 1, across = 36.6, extra, short } = {}) => {
  const steps = CAGE_DETAIL_LEVELS.map(level => .4 / level.factor * across / 36.6);
  const sizes = steps.map((step, i) => ({ dims: i === 2 && extra ? extra : [0, 1, 2].map(() => Math.ceil(across / step) + 28), step }));
  return { grid: { byteLength: 64 }, triangles: { byteLength: 0 }, points: new Float32Array(0), normals: new Float32Array(0), voxel: .4 / factor * across / 36.6,
    band: 13, bounds: [-across / 2, -across / 2, -across / 2, across / 2, across / 2, across / 2], factor, preview: false, sizes, ...(short ? { short } : {}) };
};

// The Options panel (options.ts) on a stand-in for the page, as cage-record.test.mjs makes it.
function standInPage() {
  class Element {
    constructor() { Object.assign(this, { dataset: {}, style: {}, attributes: {}, hidden: false, disabled: false, textContent: '', value: '', title: '', firstChild: { textContent: '' } }); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    append() {}
    querySelector(selector) { return found(selector); }
    querySelectorAll() { return []; }
  }
  const elements = new Map(), found = selector => elements.get(selector) ?? elements.set(selector, new Element()).get(selector);
  const saved = { document: globalThis.document, window: globalThis.window };
  Object.assign(globalThis, { document: { createElement: () => new Element(), querySelector: found, activeElement: null }, window: { addEventListener() {} } });
  return { element: found, restore() { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } };
}

// The Inspector's changes (main-tools.ts objectOptions.onChange and the rest it hands createOptions), run on their own,
// as cage-record.test.mjs runs them, on `objects`, an edit a step of `history`. `update`: the page's update, which a
// change runs (main.ts modifiers.update; nothing where none is given).
const toolsSource = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8');
function inspector(objects, history, update = () => {}) {
  const from = '  setObjectOptions(createOptions({', to = '  setPivotEditor(createPivotEditor(';
  const start = toolsSource.indexOf(from), end = toolsSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  const handed = `const setObjectOptions = value => { objectOptions = value; }, beginEdit = () => history?.begin(), getSelected = () => selected,
    getHistory = () => history, getLatticeHandles = () => latticeHandles, getPickingInstance = () => pickingInstance,
    setPickingInstance = value => { pickingInstance = value; }, getProjectSession = () => projectSession;\n`;
  const js = handed + ts.transpileModule(toolsSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let options = null;
  const scope = { objects, selected: [], history, objectOptions: null, createOptions: given => { options = given; return {}; }, deformationDescriptor, isSDF, isCage, junctionBlendOf, normalizeSDF,
    SDF_OPERATIONS, THREE, CAGE_DETAIL_LEVELS, cageDetailOf, setCageDetail, cageDetailChanged, cageDetailShown, cageDetailRefusalOf, cageDetailKeys,
    isLocator: () => false, updateSDFGuide() {}, colorSDFGuide() {}, outliner: { sync() {} }, modifiers: { update }, syncPalette() {}, commitEdit: () => history?.commit(),
    cutSDF() {}, makePanelsReady: () => false, updateModifierDisplay() {} };
  new Function(...Object.keys(scope), js)(...Object.values(scope));
  return options;
}

/** A scene of `meshes` with its history, as main.ts keeps them (an Undo first lets the selection go, the scene still the
 * one before it, which runs the page's update; then it puts new objects in the same list, and selects again those of
 * them that were selected, by their ids: restoreScene), and the Inspector on a stand-in page with `selected`. `update`:
 * the page's update, which the Inspector's changes run too (inspector). */
function scene(meshes, update) {
  const state = { objects: [...meshes], selected: [] };
  const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
  state.history = createHistory(() => ({ objects: captureSceneObjects(state.objects), defaults, selected: state.selected.map(mesh => mesh.uuid), points: null,
    curvePoints: null, polygonPoints: null, editingPivot: null }), saved => {
    state.selected = []; update?.();
    state.objects.splice(0, state.objects.length, ...saved.objects.map(row => restoreSceneObject(row, material())));
    state.selected = saved.selected.map(id => state.objects.find(mesh => mesh.uuid === id)).filter(Boolean);
  }, sceneHistoryKey);
  // (main-tools.ts's own edits and Detail, the rest of what it hands the panel left out, as cage-record.test.mjs makes it.)
  const { onStart, onChange, onEnd, cageDetail } = inspector(state.objects, state.history, update);
  state.panel = createOptions({ getSelected: () => state.selected, isBusy: () => false, onStart, onChange, onEnd, cageDetail });
  return state;
}

// Points, Edges, Faces (stage 2): what is picked on the one Cage selected, as 1, 2 and 3 choose it (cage-handles.ts).
// Seen failing on a control that never shows the choice made by a key, on one free with two Cages selected, and on
// buttons that all set points.
test('the Inspector\'s Points, Edges and Faces show what is picked on the one Cage selected, and choose it', () => {
  const page = standInPage();
  try {
    const one = cage('Cage 1'), two = cage('Cage 2');
    let selected = [one], part = 'point';
    const panel = createOptions({ getSelected: () => selected, isBusy: () => false, onStart() {}, onChange() {}, onEnd() {},
      cagePart: { get: () => part, set: next => { part = next; } } });
    const button = name => page.element(`#cage-part-${name}`), pressed = () => ['point', 'edge', 'face'].map(name => button(name).attributes['aria-pressed']).join(' ');
    panel.sync();
    assert.deepEqual([pressed(), button('edge').disabled], ['true false false', false]);
    button('edge').onclick();
    assert.deepEqual([part, pressed()], ['edge', 'false true false']);
    button('face').onclick();
    assert.deepEqual([part, pressed()], ['face', 'false false true']);
    // Chosen by a key: shown at the next sync.
    part = 'point'; panel.sync();
    assert.equal(pressed(), 'true false false');
    // Several Cages, or none: one Cage's parts are picked at a time.
    selected = [one, two]; panel.sync();
    assert.deepEqual(['point', 'edge', 'face'].map(name => button(name).disabled), [true, true, true]);
    selected = [one]; panel.sync();
    assert.deepEqual(['point', 'edge', 'face'].map(name => button(name).disabled), [false, false, false]);
  } finally { page.restore(); }
});

// An arrow key steps the box while it keeps the focus, and the panel leaves a focused box's text alone: at its most the
// Cage's blend stopped and the box counted on (17.25, 18.25).
// Seen failing on a box left as typed (above its most, and below nothing), and on one set to its most whatever was typed.
test('past its most the Junction blend box says its most, as the Cage takes it', () => {
  const page = standInPage();
  try {
    clearCageGrids();
    setCageGridMaker({ build: (model, pixel, ask) => Promise.resolve(built({ factor: ask?.factor ?? 1 })) });
    const at = scene([cage('Cage 1')]), junction = page.element('#cage-junction-blend');
    at.selected = [at.objects[0]]; at.panel.sync();
    const typed = text => { globalThis.document.activeElement = junction; junction.value = text; junction.onchange(); return [junction.value, at.objects[0].userData.cage.blend]; };
    assert.deepEqual(typed('15.25'), ['15.25', junctionBlendOf(15.25)]);
    assert.deepEqual(typed('16.25'), ['16.25', .65]);
    assert.deepEqual(typed('17.25'), ['16.25', .65]);
    assert.deepEqual(typed('400'), ['16.25', .65]);
    // Under nothing is no blend and is not taken (cage-record.test.mjs): the box says again what the Cage has, where
    // the down arrow, held at 0, counted on below it.
    typed('0'); assert.deepEqual(typed('-1'), ['0', 0]);
    typed('5'); assert.deepEqual(typed('-250'), ['5', .2]);
    assert.deepEqual(typed('3'), ['3', junctionBlendOf(3)]);
  } finally { page.restore(); }
});

// A converted mesh's Smooth shading where a Field bends it: the display lights what a Field bends as before
// (grid-shape.ts smoothLight), and the words under the tick said "Curves are lit smoothly" all the same.
// Seen failing on the words said whatever bends it, and on the Field's words said of an unticked mesh.
test('under a ticked Smooth shading the Inspector says that a Field bends the mesh, where one does, and not that its curves are lit smoothly', () => {
  const page = standInPage();
  try {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20).toNonIndexed(), material());
    mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, volume: { ...defaultVolumeSettings(31), smoothShading: true }, sdf: { ...NEW_SDF } };
    let bent = false;
    const panel = createOptions({ getSelected: () => [mesh], isBusy: () => false, isBent: () => bent, onStart() {}, onChange() {}, onEnd() {} });
    const hint = page.element('#volume-smooth-shading-hint'), said = () => { panel.sync(); return hint.textContent; };
    assert.equal(said(), 'Curves are lit smoothly · The surface is where it was · Off lights them as before');
    bent = true;
    assert.equal(said(), 'A Field bends it, and what a Field bends is lit as flat facets · Its curves are lit smoothly once no Field does');
    mesh.userData.volume = { ...mesh.userData.volume, smoothShading: false };
    assert.equal(said(), 'Curves are lit as flat facets, a grid cell at a time · On lights them smoothly, on screen only');
    // What the page hands the panel (main-tools.ts isBent): a Field under the mesh that moves something bends it; one
    // at rest bends nothing, as none does. (Seen failing on a Field at rest counted, and on none ever counted.)
    const field = new THREE.Mesh(new THREE.BufferGeometry(), material());
    field.userData = { kind: 'field', shading: 'white', parentId: mesh.uuid, field: { translation: [0, 0, .3], radius: 1.25 } };
    field.scale.setScalar(12); field.updateMatrixWorld(); mesh.updateMatrixWorld();
    const objects = [mesh, field], handed = inspector(objects, null);
    assert.equal(handed.isBent(mesh), true);
    field.userData.field = { translation: [0, 0, 0], radius: 1.25 };
    assert.equal(handed.isBent(mesh), false);
    assert.equal(inspector([mesh], null).isBent(mesh), false);
    // A Lattice whose points have moved bends other shapes, but a converted mesh does not take one, and the words
    // name a Field: not counted. (Seen failing on any bend counted.)
    const lattice = new THREE.Mesh(new THREE.BufferGeometry(), material());
    lattice.userData = { kind: 'lattice', shading: 'white', parentId: null, lattice: { offsets: Array.from({ length: 27 }, () => [0, 2, 0]).flat(), targets: [mesh.uuid] } };
    lattice.updateMatrixWorld();
    const latticed = [mesh, lattice];
    assert.equal(deformationDescriptor(mesh, latticed)?.length, 1, 'the Lattice does bend it, as the page reckons bends');
    assert.equal(inspector(latticed, null).isBent(mesh), false);
  } finally { page.restore(); }
});

// The words under the Junction blend (cageLeastRoundNote; CAGE_LEAST_ROUND, 2.8 steps of the grid): on a grid of
// 0.40 mm the least round is 1.12 mm. Nothing at the blend a new Cage has; at 0 and at 1 the words; at 1.1, which is
// within a twentieth of a millimetre, and at 2, nothing; and at Fine, whose step is 0.30 mm and least round 0.84,
// nothing at 1 and the words at 0.5.
// Seen failing on a panel that never shows the note, on one that never hides it again, and on a least round
// reckoned from Balanced's step whatever the grid made (at Fine).
test('under the Junction blend the Inspector says what a blend below the grid\'s least round is drawn as, and nothing at or over it', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    setCageGridMaker({ build: (model, pixel, ask) => Promise.resolve(built({ factor: ask?.factor ?? 1 })) });
    const at = scene([cage('Cage 1')]), list = page.element('#cage-detail'), junction = page.element('#cage-junction-blend'), note = page.element('#cage-junction-note');
    const now = () => at.objects[0];
    const said = async () => { await cagesSettled([now()]); cageShown(now()); await settled(); cageShown(now()); at.panel.sync(); return note.hidden ? null : note.textContent; };
    const typed = async mm => { junction.value = String(mm); junction.onchange(); return said(); };
    at.selected = [now()];
    assert.equal(await said(), null, 'at a new Cage\'s own blend');
    assert.equal(await typed(0), 'Drawn as 1.1 mm, the smallest round this grid shows cleanly');
    assert.equal(await typed(1.1), null);
    assert.equal(await typed(1), 'Drawn as 1.1 mm, the smallest round this grid shows cleanly');
    assert.equal(await typed(2), null);
    list.value = 'fine'; list.onchange();
    assert.equal(await typed(1), null, 'at Fine');
    assert.equal(await typed(.5), 'Drawn as 0.8 mm, the smallest round this grid shows cleanly', 'at Fine');
  } finally { page.restore(); }
});

test('the Inspector\'s Detail list waits for a Cage\'s form, then shows its level and the grid step in the scene; a choice is one Undo step for every Cage selected', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    const waiting = [];
    setCageGridMaker({ build: (model, pixel, ask) => new Promise(resolve => waiting.push(() => resolve(built({ factor: ask?.factor ?? 1 })))) });
    const [one, two] = [cage('Cage 1'), cage('Cage 2')], at = scene([one, two]), list = page.element('#cage-detail'), hint = page.element('#cage-detail-hint');
    at.selected = [one, two];
    cageShown(one); cageShown(two); at.panel.sync();
    assert.deepEqual([list.disabled, hint.textContent], [true, 'Waits for the Cages\' forms'], 'free while the forms are coming');
    waiting.shift()(); await settled();
    cageShown(one); cageShown(two); at.panel.sync();
    assert.deepEqual([list.disabled, list.value, hint.textContent], [false, 'balanced', 'Grid step 0.40 mm · Shell walls from about 1.0 mm hold']);
    // Scaled twice as large, the step in the scene twice as long.
    two.scale.setScalar(2); two.updateMatrixWorld(); at.panel.sync();
    assert.equal(hint.textContent, 'Grid steps 0.40 to 0.80 mm · Shell walls from about 1.9 mm hold on all of them');
    // Fine for both: one step; the list waits again while Fine's grid comes, the Balanced one shown meanwhile.
    list.value = 'fine'; list.onchange();
    assert.deepEqual(at.objects.map(mesh => cageDetailOf(mesh).id), ['fine', 'fine']);
    assert.equal(list.disabled, true);
    assert.equal(cageShown(one).built.factor, 1);
    waiting.shift()(); await settled();
    at.panel.sync();
    assert.deepEqual([list.disabled, list.value, hint.textContent], [false, 'fine', 'Grid steps 0.30 to 0.60 mm · Shell walls from about 1.4 mm hold on all of them']);
    at.history.undo();
    assert.deepEqual(at.objects.map(mesh => cageDetailOf(mesh).id), ['balanced', 'balanced'], 'one Undo for the two');
    assert.equal(at.history.canUndo, false);
  } finally { page.restore(); }
});

test('several Cages show \'Mixed\' where their levels differ, and a level too fine for one of them changes none, naming it', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    // Cage B's pose would hold 18 million samples at Extra fine.
    setCageGridMaker({ build: (model, pixel, ask) => built({ factor: ask?.factor ?? 1, ...(model.verts[0][0] > 1 ? { extra: [300, 300, 200] } : {}) }) });
    const a = cage('Cage A'), b = cage('Cage B');
    b.userData.cage = { ...b.userData.cage, verts: b.userData.cage.verts.map((p, n) => n ? p : [2, p[1], p[2]]) };
    setCageDetail(a, 'fine');
    const at = scene([a, b]), list = page.element('#cage-detail'), note = page.element('#cage-detail-note');
    at.selected = [a, b];
    await cagesSettled([a, b]); cageShown(a); cageShown(b); at.panel.sync();
    assert.deepEqual([list.disabled, list.value, note.hidden], [false, 'mixed', true]);
    list.value = 'extra-fine'; list.onchange();
    assert.deepEqual(at.objects.map(mesh => cageDetailOf(mesh).id), ['fine', 'balanced'], 'a level refused for one changed another');
    assert.equal(at.history.canUndo, false);
    assert.deepEqual([list.value, note.hidden, note.textContent], [
      'mixed', false, 'Extra fine is too fine for Cage B: its grid would hold 18.0 million samples, and a Cage takes 16.8 million. Fine is the finest it can have.']);
    // Said while one of them stays selected; gone once neither is.
    at.selected = [b]; at.panel.sync();
    assert.equal(note.hidden, false);
    at.selected = []; at.panel.sync(); at.selected = [a]; at.panel.sync();
    assert.equal(note.hidden, true);
    // A Cage built below its level says so, and why (as the helper says it after a drag past the limits).
    setCageGridMaker({ build: () => built({ factor: 4 / 3, short: 'at Extra fine this pose would hold 18.0 million samples, and a Cage takes 16.8 million' }) });
    setCageDetail(a, 'extra-fine'); await cagesSettled([a]); cageShown(a); at.panel.sync();
    assert.equal(note.textContent, 'Built at Fine: at Extra fine this pose would hold 18.0 million samples, and a Cage takes 16.8 million.');
  } finally { page.restore(); }
});

test('a Cage shown finer than it exports is told so under Detail, before it is exported', async () => {
  // A long Cage, 190 mm along its longest side: at Extra fine its export comes out coarser, at Fine's step.
  const page = standInPage();
  try {
    clearCageGrids();
    setCageGridMaker({ build: (model, pixel, ask) => ({ ...built({ factor: ask?.factor ?? 1, across: 110 }), bounds: [0, 0, 0, 110, 110, 190] }) });
    const long = cage('Long'), at = scene([long]), note = page.element('#cage-detail-note');
    at.selected = [long];
    setCageDetail(long, 'extra-fine'); await cagesSettled([long]); cageShown(long); at.panel.sync();
    assert.match(note.textContent, /^Extra fine shows more on screen than it exports: this Cage is too bulky for the mesher \(8 million cells\)/);
  } finally { page.restore(); }
});

// main.ts's put back of a level that could not be made, run on its own: taken back as if never chosen while the choice is
// the last step, otherwise an edit of its own; said under Detail, or in the footer where no Cage it speaks of is selected
// (`state.reported`). `update`: the page's update, run after it (none given: nothing).
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const { lazyCageGridMaker, cageTroubled, cageWaiting, cageAwaited, cagesChanged, cagesTaken } = await load('cage-volumes');
const { cageFetchFailed, cageTeller } = await load('cage-fetch');
function putBackOf(state, said, update = () => {}) {
  const from = '  const putCageDetailBack: CageDetailPutBack = (', to = '  const finest = ';
  const start = mainSource.indexOf(from), end = mainSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  const js = ts.transpileModule(`${mainSource.slice(start, end)}\nreturn putCageDetailBack;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const scope = { objects: state.objects, isCage, cageDetailOf, setCageDetail, cageDetailPutBackSaid, cagesChanged, history: state.history,
    commitEdit: () => state.history.commit(), curvePenMark: null, syncActions() {}, modifiers: { update }, invalidate() {}, report: line => { (state.reported ??= []).push(line); },
    objectOptions: { sayCageDetail: (ids, words) => said.push([ids, words]) } };
  return new Function(...Object.keys(scope), js)(...Object.values(scope));
}

test('a level chosen in the Inspector that could not be made is put back as if never chosen, while it is the last step, and said', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    const said = [];
    let state;
    setCageGridMaker({ build: (model, pixel, ask) => { if (ask?.factor === 2) throw new Error('This cell would fold over.'); return built({ factor: ask?.factor ?? 1 }); } },
      undefined, put => putBackOf(state, said)(put));
    const box = cage('Cage 1');
    state = scene([box]);
    const list = page.element('#cage-detail');
    state.selected = [box];
    await cagesSettled([box]); cageShown(box); state.panel.sync();
    list.value = 'extra-fine'; list.onchange();
    assert.equal(cageDetailOf(state.objects[0]).id, 'extra-fine');
    cageShown(state.objects[0]); await settled();
    assert.equal(cageDetailOf(state.objects[0]).id, 'balanced');
    assert.deepEqual([state.history.canUndo, state.history.canRedo], [false, false], 'left as an Undo step, or a Redo');
    assert.deepEqual(said, [[[box.uuid], 'Extra fine could not be made: This cell would fold over. The Cage stays at Balanced.']]);
    // Another edit made since: put back as an edit of its own, the other kept.
    list.value = 'extra-fine'; state.selected = [state.objects[0]]; list.onchange();
    state.history.begin(); state.objects[0].position.x = 5; state.history.commit();
    cageShown(state.objects[0]); await settled();
    assert.deepEqual([cageDetailOf(state.objects[0]).id, state.objects[0].position.x], ['balanced', 5]);
    state.history.undo();
    assert.equal(cageDetailOf(state.objects[0]).id, 'extra-fine', 'the put back no step of its own');
  } finally { page.restore(); }
});

// The put back's words speak of every Cage the level was taken back for. A choice made for several Cages is one step,
// and while it is the last step it is taken back whole as soon as one of them cannot be made: every Cage it was chosen
// for goes back to the level it had. Before, the words spoke of one ("The Cage stays at Balanced." with two chosen,
// the fifth round's verifier), and were kept for that one alone, so they went when it was no longer selected though the
// other still was. Now they say "The Cages stay at Balanced.", or "The Cages stay at the levels they had." where those
// differ, and are kept for all of them. One Cage put back by itself (the choice no longer the last step, the others'
// level made) is still "The Cage".
//
// Seen failing before the change: "The Cage stays at Balanced." said of the first alone, in both cases with several.
// And on wrong cures, each failing here: every Cage of the scene spoken of, or every one that was at the level chosen,
// put back or not (one put back by itself said in the plural, of both); every Cage said to stay at the level of the
// one that could not be made; the words in the plural kept for the first Cage alone; the plural for a list of one;
// and the levels not all looked at (three at two levels, the first two alike, said to stay at one).
test('a level that cannot be made, chosen for several Cages, is said of every Cage it was taken back for: "The Cages stay at …"', async () => {
  const page = standInPage();
  try {
    const why = 'This cell would fold over', wrong = [], expect = (what, got, wanted) => { if (JSON.stringify(got) !== JSON.stringify(wanted)) wrong.push(`${what}: ${JSON.stringify(got)}`); };
    // (The words as their function gives them, for one Cage, for several at one level, and at several.)
    expect('one', cageDetailPutBackSaid('extra-fine', 'fine', `${why}.`), `Extra fine could not be made: ${why}. The Cage stays at Fine.`);
    expect('one, in a list', cageDetailPutBackSaid('extra-fine', ['balanced'], why), `Extra fine could not be made: ${why}. The Cage stays at Balanced.`);
    expect('two at one level', cageDetailPutBackSaid('extra-fine', ['fine', 'fine'], why), `Extra fine could not be made: ${why}. The Cages stay at Fine.`);
    for (const levels of [['balanced', 'balanced', 'fine'], ['fine', 'balanced', 'balanced']]) {
      expect(`three at two levels (${levels.join(', ')})`, cageDetailPutBackSaid('extra-fine', levels, why), `Extra fine could not be made: ${why}. The Cages stay at the levels they had.`);
    }
    // Three Cages of three forms in the scene; `refused(model)`: whether Extra fine cannot be made for that one.
    const inScene = async (refused, body) => {
      clearCageGrids();
      const said = [];
      let state;
      setCageGridMaker({ build: (model, pixel, ask) => { if (ask?.factor === 2 && refused(model)) throw new Error(`${why}.`); return built({ factor: ask?.factor ?? 1 }); } },
        undefined, put => putBackOf(state, said)(put));
      state = scene([cage('Cage 1', 'box'), cage('Cage 2', 'handle'), cage('Cage 3', 'curl')]);
      const list = page.element('#cage-detail');
      const now = () => state.objects, look = async () => { for (const mesh of now()) cageShown(mesh); await settled(); for (const mesh of now()) cageShown(mesh); await settled(); state.panel.sync(); };
      const choose = (cages, level) => { state.selected = cages; state.panel.sync(); list.value = level; list.onchange(); };
      await cagesSettled(now()); await look();
      await body({ state, said, now, look, choose, ids: () => now().map(mesh => mesh.uuid), levels: () => now().map(mesh => cageDetailOf(mesh).id) });
    };
    // Extra fine chosen for the first two, at Balanced both, and it cannot be made: the step is taken back, and the
    // words speak of both, not of the third, which was not chosen.
    await inScene(() => true, async at => {
      at.choose(at.now().slice(0, 2), 'extra-fine');
      assert.deepEqual(at.levels(), ['extra-fine', 'extra-fine', 'balanced']);
      await at.look();
      expect('two chosen at Balanced', [at.levels(), at.said], [['balanced', 'balanced', 'balanced'],
        [[at.ids().slice(0, 2), `Extra fine could not be made: ${why}. The Cages stay at Balanced.`]]]);
      expect('no step left', [at.state.history.canUndo, at.state.history.canRedo], [false, false]);
    });
    // The second at Fine first: each goes back to its own level, and the words say so.
    await inScene(() => true, async at => {
      at.choose([at.now()[1]], 'fine'); await at.look();
      at.choose(at.now().slice(0, 2), 'extra-fine');
      await at.look();
      expect('two chosen, at Balanced and at Fine', [at.levels(), at.said], [['balanced', 'fine', 'balanced'],
        [[at.ids().slice(0, 2), `Extra fine could not be made: ${why}. The Cages stay at the levels they had.`]]]);
    });
    // Extra fine can be made for the second, and another edit is made before the first's refusal comes: the first is
    // put back by itself, an edit of its own, and the words speak of it alone.
    await inScene(model => model.verts.length === cageForm('box').verts.length, async at => {
      at.choose(at.now().slice(0, 2), 'extra-fine');
      at.state.history.begin(); at.now()[2].position.x = 5; at.state.history.commit();
      await at.look();
      expect('one of two put back by itself', [at.levels(), at.said], [['balanced', 'extra-fine', 'balanced'],
        [[at.ids().slice(0, 1), `Extra fine could not be made: ${why}. The Cage stays at Balanced.`]]]);
    });
    // And why, for a command or an export at work that says it of each Cage it reads (cage-volumes.ts cagesTaken): the
    // first's own form was made, the second's was not, and both went back. (The put back answers with every Cage it took
    // a level back for. Wrong versions, each run and failing here: it answers with nothing, or with the one refused.)
    await inScene(model => model.verts.length === cageForm('handle').verts.length, async at => {
      at.choose(at.now().slice(0, 2), 'extra-fine');
      const taken = cagesTaken(at.now()), back = { chosen: 'Extra fine', now: 'Balanced' };
      await at.look();
      expect('what is said of each', taken(), [{ name: 'Cage 1', reason: `${why}.`, back }, { name: 'Cage 2', reason: `${why}.`, back }]);
    });
    assert.equal(wrong.length, 0, wrong.join('\n'));
  } finally { page.restore(); }
});

// A Cage and its duplicate are of one form and share its grids, so a level chosen for the one, and then for the other
// while it is still coming, is asked of the helper once. Where it could not be made it went back for the one that had
// asked alone, and was asked for again, exactly, for the other: at Extra fine many seconds of the helper's work, to be
// refused again. Meanwhile a command that had waited for both went on and said nothing of the other, and an export said
// of it "could not be made ()" (found on 24 December by the reviewer's random scenes, each step a turn of its own). Now
// it goes back for every Cage it was chosen for, the last chosen first, so that no step is left in the history; but not
// for one whose choice a press on it has let go of, which is made as any other (cage-volumes.ts choices). Seen failing
// before the change, both ways. Wrong cures, each run and failing here: gone back for the last chosen alone; the first
// chosen first (two steps left to undo); and gone back for the one pressed on too. And chosen again for the first, back
// at Balanced meanwhile (its eye closed, or its list would wait; a linked copy of it on show asks for its form), it is
// the last choice made: kept in its first place it was taken back after the other's, by edits of their own that left two
// steps more to undo (the last look at pull request #14, 24 December; seen failing before its change; and with it, a
// choice counted as made anew at every look of the page fails here).
test('a level that cannot be made, chosen for a Cage and then for its duplicate, is asked for once and goes back for both', async () => {
  const page = standInPage();
  try {
    const why = 'This cell would fold over.', seen = {}, back = { chosen: 'Extra fine', now: 'Balanced' };
    for (const [name, pressed, again] of [['both'], ['the second pressed on', true], ['the first chosen again', false, true]]) {
      clearCageGrids();
      const said = [], asks = [], waiting = [];
      let state;
      const look = () => { for (const mesh of state?.objects ?? []) cageShown(mesh); };
      setCageGridMaker({ build: (model, pixel, ask) => ask?.factor !== 2 ? built({ factor: 1 }) : new Promise((resolve, reject) => {
        asks.push(ask.exact ? 'exactly' : 'as any other');
        waiting.push(() => ask.exact ? reject(new Error(why)) : resolve(built({ factor: 4 / 3 })));
      }) }, look, put => putBackOf(state, said, look)(put));
      state = scene([cage('Cage 1'), cage('Cage 2')]);
      const [one, two] = state.objects, list = page.element('#cage-detail');
      look(); await settled(); look();
      if (again) one.userData.hidden = true;
      for (const [mesh, level] of [[one, 'extra-fine'], [two, 'extra-fine'], ...again ? [[one, 'balanced'], [one, 'extra-fine']] : []]) {
        state.selected = [mesh]; state.panel.sync(); list.value = level; list.onchange(); look();
      }
      if (pressed) { startCageDrag(two, .01); endCageDrag(two); look(); }
      let left; const taken = cagesTaken([one, two]), wait = cagesSettled([one, two]).then(answer => { left = answer; });
      await settled();
      for (let i = 0; i < 4 && waiting.length; i++) { waiting.shift()(); await settled(); await settled(); }
      await wait;
      seen[name] = { asks, left, taken: taken(), levels: [one, two].map(mesh => cageDetailOf(mesh).id), undo: state.history.mark(), said: said.map(([ids]) => ids.map(id => state.objects.find(mesh => mesh.uuid === id).name).join()) };
    }
    const first = { name: 'Cage 1', reason: why, back }, second = { name: 'Cage 2', reason: why, back };
    assert.deepEqual(seen, {
      both: { asks: ['exactly'], left: [first, second], taken: [first, second], levels: ['balanced', 'balanced'], undo: 0, said: ['Cage 2', 'Cage 1'] },
      'the second pressed on': { asks: ['exactly', 'as any other'], left: [first], taken: [first], levels: ['balanced', 'extra-fine'], undo: 3, said: ['Cage 1'] },
      // (Four: the first's choice, the second's, the first's to Balanced, and the second's put back, its choice no longer the last step.)
      'the first chosen again': { asks: ['exactly'], left: [first, second], taken: [first, second], levels: ['balanced', 'balanced'], undo: 4, said: ['Cage 1', 'Cage 2'] },
    });
  } finally { page.restore(); }
});

// The hint under a Detail list that waits says whose forms it waits for by how many of the Cages selected still wait:
// "Waits for the Cage's form" for one, "Waits for the Cages' forms" for more. Before, it spoke of one Cage's form
// however many waited (the same fault as the put back's words with several chosen).
//
// Seen failing before the change: the singular with two and with three waiting. And on wrong cures: the plural by the
// Cages selected, not by those that wait (failing here: one of two waiting); and those that wait counted with the
// hidden ones and those whose forms could not be made (failing in the tests of those: their lists wait).
test('a waiting Detail list says whether it waits for one Cage\'s form or for several Cages\' forms', async () => {
  clearCageGrids();
  const waiting = [];
  setCageGridMaker({ build: (model, pixel, ask) => new Promise(resolve => waiting.push(() => resolve(built({ factor: ask?.factor ?? 1 })))) });
  const [one, two, three] = [cage('Cage 1', 'box'), cage('Cage 2', 'handle'), cage('Cage 3', 'curl')], all = [one, two, three];
  const hint = cages => { for (const mesh of all) cageShown(mesh); const shown = cageDetailShown(cages, all); return shown.waits ? shown.hint : 'no wait'; };
  const ONE = 'Waits for the Cage\'s form', SEVERAL = 'Waits for the Cages\' forms';
  assert.deepEqual([hint([one]), hint([one, two]), hint(all)], [ONE, SEVERAL, SEVERAL]);
  // The first one's form made: of the first two selected one waits; of all three, two.
  waiting.shift()(); await settled();
  assert.deepEqual([hint([one]), hint([one, two]), hint(all)], ['no wait', ONE, SEVERAL]);
  waiting.shift()(); await settled();
  assert.deepEqual([hint([one, two]), hint(all)], ['no wait', ONE]);
  setCageGridMaker(undefined); clearCageGrids();
});

// Words said under Detail (a level refused, or one put back) speak of the Cages as they were then: they stay while one
// of those Cages stays selected and none of them has changed, and go once one has (pick 12). Kept with them, each Cage's
// grid key, its record's content at its level (cage-detail.ts cageDetailKeys), taken after a put back, which sets the
// level back first (main.ts). Before, they stayed over newer notes for as long as the Cage stayed selected: a refusal of
// Extra fine for a large pose still said after an Undo to a small pose that takes it, or after a drag back to it, and
// said in place of 'Its form could not be made at Balanced (…)' once a Junction blend left the form unmade (the final
// review of 22 December, the scenes its verifier ran). (In the page an Undo selects nothing first, main.ts restoreScene,
// which took the words away under the old rule too; here the scene's history keeps the selection, so its Undo holds the
// keys alone. A drag back and a Junction blend are what the page showed.) Seen failing before the change. And on wrong
// cures, each failing:
// the words dropped only by the Inspector's own changes (not an Undo, nor a drag); the live note said after the said
// words rather than in their place; the record's key alone, not its level (the put back's words kept after an Undo of
// the level they speak of); and the keys of a put back taken before the level was set back (its words gone at once).
test('words said under Detail go once a Cage they speak of changes: an Undo, a drag, a Junction blend, another level', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    // Cage B's large pose (its first point moved out) would hold 18 million samples at Extra fine; a Junction blend of
    // 7.5 mm leaves its form unmade.
    setCageGridMaker({ build: (model, pixel, ask) => {
      if (model.blend === .3 && !pixel) throw new Error('This cell would fold over.');
      return built({ factor: ask?.factor ?? 1, ...(model.verts[0][0] > 1 ? { extra: [300, 300, 200] } : {}) });
    } });
    const b = cage('Cage B'), small = b.userData.cage, large = { ...small, verts: small.verts.map((p, n) => n ? p : [2, p[1], p[2]]) };
    const at = scene([b]), list = page.element('#cage-detail'), note = page.element('#cage-detail-note'), junction = page.element('#cage-junction-blend');
    const now = () => at.objects[0];
    // (The note under the list once the Cage's form has come, as the page shows it: none where it is hidden.)
    const said = async () => { await cagesSettled([now()]); cageShown(now()); await settled(); cageShown(now()); at.panel.sync(); return note.hidden ? null : note.textContent; };
    const dragged = async record => { at.history.begin(); now().userData.cage = record; at.history.commit(); return said(); };
    const refusal = 'Extra fine is too fine for this Cage: its grid would hold 18.0 million samples, and a Cage takes 16.8 million. Fine is the finest it can have.';
    const refused = async () => { list.value = 'extra-fine'; list.onchange(); return said(); };
    at.selected = [b];
    assert.equal(await said(), null);
    assert.equal(await dragged(large), null);
    assert.equal(await refused(), refusal);
    assert.equal(await said(), refusal, 'said while the Cage stays selected, unchanged');
    // An Undo to the small pose (made afresh under the same id, still selected), which takes Extra fine.
    at.history.undo();
    assert.equal(cageDetailRefusalOf([now()], 'extra-fine'), undefined);
    assert.equal(await said(), null, 'a refusal still said after an Undo to a pose that takes the level');
    // Redo: gone it stays gone; refused again, it is said again.
    at.history.redo();
    assert.equal(await said(), null);
    assert.equal(await refused(), refusal);
    // A drag back to the small pose.
    assert.equal(await dragged(small), null, 'a refusal still said after a drag to a pose that takes the level');
    assert.equal(await dragged(large), null);
    assert.equal(await refused(), refusal);
    // Its Junction blend set in the Inspector so that its form cannot be made: the live note in its place.
    junction.value = '7.5'; junction.onchange();
    assert.equal(now().userData.cage.blend, .3);
    assert.equal(await said(), 'Its form could not be made at Balanced (This cell would fold over).');

    // A level put back (main.ts), as if never chosen: said at the level set back, and gone once an Undo changes the
    // level it speaks of.
    clearCageGrids();
    let state;
    const put = { push: ([ids, words]) => state.panel.sayCageDetail(ids, words) };
    setCageGridMaker({ build: (model, pixel, ask) => { if (ask?.factor === 2) throw new Error('This cell would fold over.'); return built({ factor: ask?.factor ?? 1 }); } },
      undefined, back => putBackOf(state, put)(back));
    state = scene([cage('Cage 1')]);
    const shown = async () => { const mesh = state.objects[0]; await cagesSettled([mesh]); cageShown(mesh); await settled(); cageShown(state.objects[0]); await settled();
      state.panel.sync(); return note.hidden ? null : note.textContent; };
    state.selected = [state.objects[0]];
    assert.equal(await shown(), null);
    list.value = 'fine'; list.onchange();
    assert.equal(await shown(), null);
    list.value = 'extra-fine'; list.onchange();
    assert.equal(await shown(), 'Extra fine could not be made: This cell would fold over. The Cage stays at Fine.');
    assert.deepEqual([cageDetailOf(state.objects[0]).id, state.selected[0] === state.objects[0]], ['fine', true]);
    state.history.undo();
    assert.equal(cageDetailOf(state.objects[0]).id, 'balanced');
    assert.equal(await shown(), null, 'a put back still said after an Undo of the level it speaks of');
  } finally { page.restore(); }
});

// The same with two Cages selected, the words naming the second: they speak of every Cage the level was chosen for, so
// they go once any of them changes, whichever comes first in the selection, and stay while one of them stays selected,
// unchanged, beside others. Seen failing on 915d809's rule (the words kept until none of them was selected) and on a wrong
// cure that compares the first Cage's key alone, which the test above lets through (the verifier of 22 December).
test('words said of two Cages go once either changes, the one they name second in the selection', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    // Cage B's large pose (its first point moved out) would hold 18 million samples at Extra fine.
    setCageGridMaker({ build: (model, pixel, ask) => built({ factor: ask?.factor ?? 1, ...(model.verts[0][0] > 1 ? { extra: [300, 300, 200] } : {}) }) });
    const b = cage('Cage B'), small = b.userData.cage, large = { ...small, verts: small.verts.map((p, n) => n ? p : [2, p[1], p[2]]) };
    b.userData.cage = large;
    const at = scene([cage('Cage A'), b, cage('Cage C')]), list = page.element('#cage-detail'), note = page.element('#cage-detail-note');
    const named = name => at.objects.find(mesh => mesh.name === name);
    // (The note under the list once the Cages' forms have come.)
    const said = async () => { await cagesSettled(at.objects); for (const mesh of at.objects) cageShown(mesh); await settled();
      for (const mesh of at.objects) cageShown(mesh); at.panel.sync(); return note.hidden ? null : note.textContent; };
    const select = names => { at.selected = names.map(named); return said(); };
    const dragged = async (name, record) => { at.history.begin(); named(name).userData.cage = record; at.history.commit(); return said(); };
    const refused = async () => { list.value = 'extra-fine'; list.onchange(); return said(); };
    const refusal = 'Extra fine is too fine for Cage B: its grid would hold 18.0 million samples, and a Cage takes 16.8 million. Fine is the finest it can have.';
    assert.equal(await select(['Cage A', 'Cage B']), null);
    assert.equal(await refused(), refusal);
    // Cage B alone dragged back to a pose that takes the level, Cage A first in the selection and unchanged.
    assert.equal(await dragged('Cage B', small), null, 'the words kept after Cage B, which they name, changed');
    assert.equal(await dragged('Cage B', large), null);
    assert.equal(await refused(), refusal);
    // Kept while one of the two stays selected, unchanged, alone or beside a Cage they do not speak of.
    assert.equal(await select(['Cage A']), refusal);
    assert.equal(await select(['Cage A', 'Cage B', 'Cage C']), refusal);
    // Cage A alone dragged: they spoke of it too.
    const moved = named('Cage A').userData.cage;
    assert.equal(await dragged('Cage A', { ...moved, verts: moved.verts.map((p, n) => n ? p : [p[0] * 1.01, p[1], p[2]]) }), null,
      'the words kept after Cage A, which they speak of, changed');
  } finally { page.restore(); }
});

// A hidden Cage takes no part (object-visibility.ts): selected, the Inspector reads what it has and asks for nothing
// (seen failing before: selecting it made its grid, and the list waited for it). Its level can still be chosen. The
// hint promises nothing about when its grid is made, which is not the Inspector's to say: the scene's own form may make
// it at once (sdf.ts describes every shape, hidden ones too: the final review of 22 December, where a hidden Cage's hint
// said its grid was made once it was shown while the cage helper made it then and there). So it says only what is true
// (pick 5): 'Hidden: it takes no part until it is shown' (seen failing on the old words). A Cage whose form could not be
// made at its level (here Extra fine) keeps its list free and says why, so that a lower level can be chosen (seen
// failing before: 'Waits for the Cage's form' for good, the list greyed). Also failing on six wrong cures: hidden judged
// as the display judges it, by isObjectHidden (which counts a Cage whose form is still coming as hidden too, freeing the
// list while it comes); only the Cage's own eye looked at, not a hidden group's above it; main-tools.ts not handing the
// scene's objects; the refusal of a level still asking for a hidden Cage's grid; the grid read without asking but the
// list still waiting for a hidden Cage's; and the list free for a form that could not be made, but the old words.
test('a hidden Cage selected makes no grid for the Inspector, and its Detail can still be chosen', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    let asked = 0;
    setCageGridMaker({ build: (model, pixel, ask) => { asked++; return built({ factor: ask?.factor ?? 1 }); } });
    const group = new THREE.Mesh(new THREE.BufferGeometry(), material());
    group.name = 'Group'; group.userData = { kind: 'null', shading: 'white', parentId: null, hidden: true };
    const [own, held] = [cage('Cage 1'), cage('Cage 2', 'curl')];
    own.userData.hidden = true; held.userData.parentId = group.uuid;
    const at = scene([group, own, held]), list = page.element('#cage-detail'), hint = page.element('#cage-detail-hint');
    for (const selected of [[own], [held], [own, held]]) {
      at.selected = selected; at.panel.sync(); await settled(); at.panel.sync();
      assert.equal(asked, 0, 'a grid made for the Inspector');
      assert.deepEqual([list.disabled, hint.textContent], [false, selected.length > 1 ? 'Hidden: they take no part until they are shown' : 'Hidden: it takes no part until it is shown']);
    }
    at.selected = [own];
    list.value = 'fine'; list.onchange();
    assert.equal(cageDetailOf(own).id, 'fine');
    await settled();
    assert.equal(asked, 0);
    // Shown again: its grid made at the level chosen (the display asks for it, cageShown), and spoken of.
    delete own.userData.hidden;
    cageShown(own); await settled(); at.panel.sync();
    assert.deepEqual([asked, cageShown(own)?.built.factor, list.disabled, hint.textContent], [1, 4 / 3, false, 'Grid step 0.30 mm · Shell walls from about 0.7 mm hold']);
  } finally { page.restore(); }
});

// A hidden Cage selected with others whose forms could not be made (so that no grid is spoken of) is named, as the note
// names a Cage, and the hint is singular or plural by the hidden ones, not by those selected. Before, the plural went by
// how many were selected: 'Hidden: they take no part until they are shown' beside "Cage B's form could not be made at
// Balanced (…)", Cage B on show (the verifier of 22 December). Seen failing before the change. And on wrong cures, each
// failing here: the plural by the hidden ones, unnamed ('Hidden: it takes no part…' of two selected: which?); the first
// Cage selected named, hidden or not; and only the first hidden one named.
test('a hidden Cage selected with one on show whose form could not be made is named, and the hint follows the hidden ones', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    // (Cage B's Junction blend leaves its form unmade.)
    setCageGridMaker({ build: (model, pixel, ask) => { if (model.blend === .3) throw new Error('This cell would fold over.'); return built({ factor: ask?.factor ?? 1 }); } });
    const [a, b, c] = [cage('Cage A'), cage('Cage B'), cage('Cage C')];
    a.userData.hidden = true; c.userData.hidden = true;
    b.userData.cage = { ...b.userData.cage, blend: .3 };
    const at = scene([a, b, c]), list = page.element('#cage-detail'), hint = page.element('#cage-detail-hint'), note = page.element('#cage-detail-note');
    cageShown(b); await settled(); await settled();
    const read = selected => { at.selected = selected; at.panel.sync(); return [list.disabled, hint.textContent, note.hidden ? null : note.textContent]; };
    const failed = 'Cage B\'s form could not be made at Balanced (This cell would fold over).';
    assert.deepEqual(read([a, b]), [false, 'Cage A is hidden: it takes no part until it is shown', failed]);
    assert.deepEqual(read([b, a]), [false, 'Cage A is hidden: it takes no part until it is shown', failed]);
    assert.deepEqual(read([a, b, c]), [false, 'Cage A and Cage C are hidden: they take no part until they are shown', failed]);
    // Every one selected hidden: as before.
    assert.deepEqual(read([c, a]), [false, 'Hidden: they take no part until they are shown', null]);
    assert.deepEqual(read([a]), [false, 'Hidden: it takes no part until it is shown', null]);
  } finally { page.restore(); }
});

// A hidden Cage's hint stays for as long as it is hidden (the lead's pick), the step of the grids made beside it. The
// scene's own form has a hidden Cage's grid made at once (sdf.ts describes every shape), and before, the hidden words
// showed only until then, 0.1 to 0.3 s in the page; then the hint was the grid's step alone, as for a Cage on show. And
// a hidden Cage selected beside one on show whose grid was made was never said to be hidden. Now the hidden words come
// first whenever a Cage selected is hidden, and the step follows where a grid is made: 'Hidden: it takes no part until
// it is shown · Grid step 0.40 mm · Shell walls from about 1.0 mm hold'. The Inspector still asks for nothing for a
// hidden Cage.
//
// Seen failing before the change: the step alone once the grid was made, and beside a Cage on show. And on wrong
// cures, each failing here: the hidden words only until a grid is made (as before); in place of the step, not before
// it; after the step; only where every Cage selected is hidden; the hidden Cages' grids left out of the step; and
// the hidden ones named once the step follows, though every one selected is hidden.
test('a hidden Cage\'s hint stays while it is hidden, with the grid\'s step beside it once a grid is made', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    let asked = 0;
    setCageGridMaker({ build: (model, pixel, ask) => { asked++; return built({ factor: ask?.factor ?? 1 }); } });
    const [a, b, c] = [cage('Cage A', 'box'), cage('Cage B', 'handle'), cage('Cage C', 'curl')];
    a.userData.hidden = true; c.userData.hidden = true;
    const at = scene([a, b, c]), hint = page.element('#cage-detail-hint');
    const read = selected => { at.selected = selected; at.panel.sync(); return hint.textContent; };
    const STEP = 'Grid step 0.40 mm · Shell walls from about 1.0 mm hold', ONE = 'Hidden: it takes no part until it is shown', wrong = [];
    const expect = (what, got, wanted) => { if (JSON.stringify(got) !== JSON.stringify(wanted)) wrong.push(`${what}: ${JSON.stringify(got)}`); };
    expect('hidden, no grid made', [read([a]), asked], [ONE, 0]);
    // Cage B, on show, has its grid made: Cage A beside it is still said to be hidden.
    cageShown(b); await settled();
    expect('hidden beside a Cage on show whose grid is made', read([a, b]), `Cage A is hidden: it takes no part until it is shown · ${STEP}`);
    // The scene's form has the hidden Cages' grids made (as the display asks for them, cageShown): the words stay, the
    // step beside them, and the Inspector has asked for nothing.
    cageShown(a); cageShown(c); await settled();
    const made = asked;
    expect('hidden, its grid made', read([a]), `${ONE} · ${STEP}`);
    expect('two hidden, their grids made', read([a, c]), `Hidden: they take no part until they are shown · ${STEP}`);
    expect('hidden beside a Cage on show, all grids made', read([a, b]), `Cage A is hidden: it takes no part until it is shown · ${STEP}`);
    expect('two hidden beside a Cage on show', read([a, b, c]), `Cage A and Cage C are hidden: they take no part until they are shown · ${STEP}`);
    // Scaled twice as large, the hidden one's step is spoken of with the others'.
    a.scale.setScalar(2); a.updateMatrixWorld();
    expect('a hidden Cage\'s step among the steps', read([a, b]), 'Cage A is hidden: it takes no part until it is shown · Grid steps 0.40 to 0.80 mm · Shell walls from about 1.9 mm hold on all of them');
    a.scale.setScalar(1); a.updateMatrixWorld();
    expect('nothing asked for by the Inspector', asked - made, 0);
    // Shown again: the hidden words go.
    delete a.userData.hidden;
    expect('shown again', read([a]), STEP);
    expect('shown again, beside one still hidden', read([a, c]), `Cage C is hidden: it takes no part until it is shown · ${STEP}`);
    assert.equal(wrong.length, 0, wrong.join('\n'));
  } finally { page.restore(); }
});

// Several hidden Cages selected beside others are named as the page names several elsewhere (object-visibility.ts
// namesOf: two at most, then how many more), so that the hint stays short under the list: 'Cage A and 2 more are
// hidden: they take no part until they are shown'. Before, every one was named ('Cage A, Cage C and Cage D are
// hidden'), and no test had more than two hidden, so that a join that only ever said 'and' passed every test.
//
// Seen failing before the change: every one named, with three hidden and with four. And on wrong cures, each failing
// here: a join that only ever says 'and' ('Cage A and Cage C and Cage D'); 'and 3 more' of three, the one named counted
// too; and two named before how many more ('Cage A, Cage C and 1 more').
test('three or more hidden Cages selected beside others are named two at most, then how many more', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    // (Cage B's Junction blend leaves its form unmade, so that no grid is spoken of.)
    setCageGridMaker({ build: (model, pixel, ask) => { if (model.blend === .3) throw new Error('This cell would fold over.'); return built({ factor: ask?.factor ?? 1 }); } });
    const [a, b, c, d, e] = ['Cage A', 'Cage B', 'Cage C', 'Cage D', 'Cage E'].map(name => cage(name));
    for (const mesh of [a, c, d, e]) mesh.userData.hidden = true;
    b.userData.cage = { ...b.userData.cage, blend: .3 };
    const at = scene([a, b, c, d, e]), hint = page.element('#cage-detail-hint');
    cageShown(b); await settled(); await settled();
    const read = selected => { at.selected = selected; at.panel.sync(); return hint.textContent; };
    const THEY = 'they take no part until they are shown';
    assert.deepEqual([read([a, b]), read([a, b, c]), read([a, b, c, d]), read([e, d, c, b, a])], ['Cage A is hidden: it takes no part until it is shown',
      `Cage A and Cage C are hidden: ${THEY}`, `Cage A and 2 more are hidden: ${THEY}`, `Cage E and 3 more are hidden: ${THEY}`]);
    // Every one selected hidden: none is named, however many.
    assert.equal(read([a, c, d, e]), `Hidden: ${THEY}`);
    // One with no name among three: named as before, the first of them with a capital.
    a.name = '';
    assert.deepEqual([read([a, b, c]), read([a, b, c, d]), read([c, b, a])], [`A Cage and Cage C are hidden: ${THEY}`, `A Cage and 2 more are hidden: ${THEY}`, `Cage C and a Cage are hidden: ${THEY}`]);
  } finally { page.restore(); }
});

test('a Cage whose form could not be made keeps its Detail list free, says why, and a lower level chosen is made', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    const why = 'the cage engine stopped part way, perhaps for want of memory';
    setCageGridMaker({ build: (model, pixel, ask) => { if ((ask?.factor ?? 1) > 1) throw new Error(why); return built({ factor: ask?.factor ?? 1 }); } });
    const stuck = cage('Cage 1');
    setCageDetail(stuck, 'extra-fine');
    const at = scene([stuck]), list = page.element('#cage-detail'), hint = page.element('#cage-detail-hint'), note = page.element('#cage-detail-note');
    at.selected = [stuck];
    cageShown(stuck); await settled(); at.panel.sync();
    assert.deepEqual([list.disabled, list.value, hint.textContent, note.hidden, note.textContent],
      [false, 'extra-fine', '', false, `Its form could not be made at Extra fine (${why}).`]);
    list.value = 'balanced'; list.onchange();
    cageShown(stuck); await settled(); at.panel.sync();
    assert.deepEqual([cageDetailOf(stuck).id, cageShown(stuck)?.built.factor, list.disabled, hint.textContent, note.hidden],
      ['balanced', 1, false, 'Grid step 0.40 mm · Shell walls from about 1.0 mm hold', true]);
    assert.equal(at.history.canUndo, true, 'the choice an Undo step');
  } finally { page.restore(); }
});

// main.ts's answer as a Cage's grid comes (setCageGridMaker's second argument), run on its own: the scene meshed and
// drawn again, and the Options panel synced, so that a Detail list waiting for that grid answers as it comes, with
// nothing else to sync the panel (in the page, where the scene's mesh did not change, the list waited until a row was
// pressed); but not while a gesture is under way, when what comes is a drag's preview, for which the list waits on.
// `wired`, if given, is told what else main.ts hands setCageGridMaker (the grid maker, and what puts a level back) and
// what the cage helper's client is made with: the Cage's code is imported when the first grid is asked for (the lazy
// grid maker, cage-volumes.ts), here a stand-in for its module that records the arguments of each client it makes. Its
// `update`, if it has one, is the page's update, run as main.ts's answer runs it (none: nothing).
//
// Seen failing before the change (the list still waiting once the form came). And on wrong cures: the panel synced
// for every grid, a drag's previews too; and the Inspector synced instead of the Options panel.
function toldOf(state, gesture, objectOptions, wired = {}) {
  const from = '  const finest = ', to = '  // (Esper is millimetres:';
  const start = mainSource.indexOf(from), end = mainSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  const js = ts.transpileModule(mainSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/\bimport\(/g, 'importModule(');
  let told;
  wired.clients = [];
  const scope = { CAGE_DETAIL_LEVELS, objects: state.objects, isCage, cageDetailOf, bytes: undefined, lazyCageGridMaker, cageFetchFailed, cageTeller, cageTroubled, cageWaiting, cageAwaited,
    importModule: async specifier => ({ createCageClient: (...given) => { wired.clients.push({ specifier, given }); return { build: async (model, pixel, ask) => built({ factor: ask?.factor ?? 1 }) }; } }),
    setCageGridMaker: (maker, onChange, back) => { told = onChange; Object.assign(wired, { maker, back }); }, putCageDetailBack() {}, report() {},
    modifiers: { update: () => wired.update?.() },
    invalidate() {}, hasActiveGesture: gesture, objectOptions, inspector: { sync() {} } };
  wired.putBack = scope.putCageDetailBack;
  new Function(...Object.keys(scope), js)(...Object.values(scope));
  assert.equal(typeof told, 'function');
  return told;
}

test('the Detail list answers as a Cage\'s grid comes, as the page is told of it, and not for a drag\'s previews', async () => {
  const page = standInPage();
  try {
    clearCageGrids();
    const waiting = [];
    let gesture = false, syncs = 0;
    const box = cage('Cage 1'), state = scene([box]), list = page.element('#cage-detail'), hint = page.element('#cage-detail-hint');
    setCageGridMaker({ build: (model, pixel, ask) => new Promise(resolve => waiting.push(() => resolve({ ...built({ factor: ask?.factor ?? 1 }), preview: pixel > 0 }))) },
      toldOf(state, () => gesture, { sync: () => { syncs++; state.panel.sync(); } }));
    state.selected = [box];
    cageShown(box); state.panel.sync();
    assert.deepEqual([list.disabled, hint.textContent], [true, 'Waits for the Cage\'s form']);
    waiting.shift()(); await settled();
    assert.deepEqual([list.disabled, hint.textContent], [false, 'Grid step 0.40 mm · Shell walls from about 1.0 mm hold'], 'still waiting once its form came');
    list.value = 'fine'; list.onchange();
    assert.equal(list.disabled, true);
    waiting.shift()(); await settled();
    assert.deepEqual([list.disabled, list.value, hint.textContent], [false, 'fine', 'Grid step 0.30 mm · Shell walls from about 0.7 mm hold'],
      'still waiting once Fine\'s grid came');
    // Its points dragged: the list waits from the first preview on, which syncs nothing; the settle after it does.
    gesture = true; startCageDrag(box, .01);
    box.userData.cage = { ...box.userData.cage, verts: box.userData.cage.verts.map((point, n) => n ? point : [point[0] + .1, point[1], point[2]]) };
    cageShown(box); state.panel.sync();
    const before = syncs;
    waiting.shift()(); await settled();
    assert.equal(syncs, before, 'synced for a drag\'s preview');
    assert.equal(list.disabled, true);
    gesture = false; endCageDrag(box);
    waiting.shift()(); await settled();
    assert.deepEqual([list.disabled, list.value, hint.textContent], [false, 'fine', 'Grid step 0.30 mm · Shell walls from about 0.7 mm hold'],
      'still waiting once the drag\'s settle came');
    assert.equal(waiting.length, 0);
  } finally { page.restore(); }
});

// main.ts makes the cage helper's client when the Cage's code comes, as the first grid is asked for (the lazy grid
// maker), and gives it, after the geometry module's bytes, whether a helper grown too large may be replaced by a fresh
// one: not while a Cage is at Extra fine, whose next grid would grow it again (cage-requests.ts). And it hands
// setCageGridMaker what puts back a level that could not be made. Run as main.ts wires it. Seen failing on a copy of
// the merge of the lazy Cage code whose client was made without that third argument (where the tests before it, whose
// stand-in read no arguments, pass), and on one that did not hand on the put back. Since the final review of 22
// December it is also told, fourth, whether any Cage is left to want a helper: with none, a helper grown too large is
// let go with none started in its place (cage-requests.ts; seen failing before that change: three arguments).
test('the cage helper\'s client, made as the Cage\'s code comes, is told whether a helper grown too large may be replaced', async () => {
  clearCageGrids();
  const box = cage('Cage 1'), state = { objects: [box] }, wired = {};
  toldOf(state, () => false, { sync() {} }, wired);
  assert.equal(wired.back, wired.putBack, 'what puts a level back not handed to setCageGridMaker');
  assert.equal(wired.clients.length, 0, 'the client made before a grid was asked for');
  await wired.maker.build(structuredClone(box.userData.cage), 0, { factor: 1 });
  assert.deepEqual(wired.clients.map(({ specifier, given }) => [specifier, given.length]), [['./cage-client', 4]], 'the client made otherwise');
  const fresh = wired.clients[0].given[2], wanted = wired.clients[0].given[3];
  assert.equal(typeof fresh, 'function', 'not told whether a helper grown too large may be replaced');
  assert.equal(fresh(), true, 'no fresh helper with no Cage at Extra fine');
  setCageDetail(state.objects[0], 'extra-fine');
  assert.equal(fresh(), false, 'a fresh helper while a Cage is at Extra fine');
  setCageDetail(state.objects[0], 'fine');
  assert.equal(fresh(), true, 'no fresh helper with the Cage at Fine');
  assert.equal(typeof wanted, 'function', 'not told whether any Cage is left');
  assert.equal(wanted(), true, 'no Cage left, with one in the scene');
  const all = state.objects.splice(0);
  assert.equal(wanted(), false, 'a Cage left, with none in the scene');
  state.objects.push(...all);
});

/** The page a Detail choice runs through, each part as it stands: the Inspector's list on a stand-in page and the scene
 * with its history (scene); the page's own meshing on its copies of the scene's objects (progressive-sdf.ts), its helper
 * a stand-in whose jobs `drawn` answers with a triangle each; and, cut out of main.ts, its answer as a grid comes
 * (toldOf) and its put back (putBackOf). The page's update (main.ts modifiers.update) is here what reads Cages in it:
 * the meshing's update, and after it the frames of the scene's shapes, of which one that has no mesh of its own yet, or
 * that cuts, shows its frame, read from the Cage itself (sdf-guide.ts updateSDFGuide, sourceKey). So a change in the
 * Inspector has the meshing look at its copies before anything looks at the Cages themselves, as on the page, unless the
 * meshing is still busy; and a step taken back has the page look once more at the scene as it still stands (scene).
 * Grids are made by `maker`; `said`: what the put back said. */
function wiredPage(meshes, maker) {
  const said = [], requests = [], page = { update() {} };
  const state = scene(meshes, () => page.update());
  const runner = { run: job => new Promise((resolve, reject) => requests.push({ job, resolve, reject })), cancel() {} };
  const meshing = createProgressiveSDF({}, state.objects, () => {}, runner, () => {});
  const framed = mesh => isCage(mesh) && (!meshing.geometry(mesh)?.getAttribute('position')?.count || normalizeSDF(mesh.userData.sdf).operation !== 'union');
  page.update = () => { meshing.update(false); for (const mesh of state.objects) if (framed(mesh)) cageShown(mesh); };
  const objectOptions = { sync: () => state.panel.sync(), sayCageDetail: (ids, words) => { said.push(words); return state.panel.sayCageDetail(ids, words); } };
  const putBack = putBackOf(state, { push: ([ids, words]) => objectOptions.sayCageDetail(ids, words) }, page.update);
  setCageGridMaker(maker, toldOf(state, () => false, objectOptions, { update: page.update }), putBack);
  /** The meshing helper answers what it was sent, until the meshing is at rest. */
  const drawn = async () => {
    for (let round = 0; round < 20 && (requests.length || meshing.busy); round++) {
      for (const { job, resolve } of requests.splice(0)) resolve(job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
        vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) })));
      await settled();
    }
  };
  return { state, said, update: page.update, drawn, dispose: () => meshing.dispose() };
}

// A level chosen in the Inspector is made exactly, or put back and said (cage-volumes.ts cageDetailChanged, main.ts
// putCageDetailBack). On the page that came only in some flows. A change in the Inspector runs the page's update, whose
// meshing looks at its copies of the scene's Cages before anything looks at the Cages themselves, and the change was
// looked up for the object asked about: the copy, for which none was recorded. So the level was asked for as any other,
// built at the level below with its note, the list left at the level chosen and nothing put back (the proofs verifier
// of 22 December, in the browser: the helper's request went with no `exact`, first asked for from the meshing's update;
// no test here handed cageShown another object than the Cage). Only where the Cage itself was looked at first (the
// meshing still busy with an earlier form, its update waiting) was the level put back, and there the page, told of the
// refusal before the level was put back, looked while the change still stood and asked for the level that cannot be
// made a second time. Now a copy asks as the Cage it stands for would (cage-volumes.ts cageShown), and the page looks
// again only once the level is put back. A level set any other way (a project opened at it, here) is still asked for
// as any other, built at the level below and said; and so is one whose choice was let go of by a press on the Cage
// before its grid came (startCageDrag), once the refusal comes.
//
// Seen failing before the change: with the page's meshing looked at first, the level asked for as any other, not
// exactly; with the Cage itself looked at first, asked for exactly twice; and with the choice let go of, never asked
// for exactly. And on wrong cures, each failing here: the choice found for the Cage a copy stands for, but still held to
// the object asked about once the level is refused (nothing put back for the copy, the level asked for a second time by
// the Cage); every level a copy asks for asked exactly (a project opened at Extra fine asked twice); the page still
// told of the refusal before the level is put back (asked for twice, in both flows: the first half of the cure alone);
// and the page not told at all after a refusal (a choice let go of by a press never asked for again). A fifth, the
// refusal told as a form that came, fails cage-trouble.test.mjs; a sixth, the copy handed to what puts the level back,
// fails cage-levels.test.mjs alone (main.ts finds the Cage by the copy's id).
//
// And one more ask was left, found by the browser's check (scripts/browser/cage-detail.spec.mjs: "Extra fine, exactly"
// and then "Extra fine" once more, chosen as soon as the list allowed, with meshes drawn). Taking the choice back, the
// page then made the whole scene anew, as an Undo does: it first let its selection go, the scene still the one before,
// and looked at it; a Cage whose frame shows (its first mesh still being made, or the Cage a cutter) was read itself
// there, at the level refused, its choice forgotten and the refused grid let go of. So it asked for the level once more,
// as any settle: built at the level below for a Cage no longer there, and kept, where a later choice of the level would
// have found it. Now the refused grid stays as one still coming until the level is put back (cage-volumes.ts requested,
// cageShown), and the levels alone go back, on the Cages as they stand (the tests of what else is done meanwhile, below).
// The kit runs the page's update as a step is taken back, and reads the frames in it (scene, wiredPage).
//
// Seen failing before that change: "Extra fine, exactly; Extra fine" asked for, in the second and third orders below.
// And on wrong cures, each failing here: the refused grid let go of at once, as before, with the level put back before
// its choice is forgotten (asked for exactly twice); let go of at once, and only the object that asked kept from
// asking meanwhile (the third order alone: the meshing's copy asked, the Cage's frame looks); let go of in the same
// place, but before the level is put back; never let go of, or kept as a grid that could not be made for good (chosen
// again, the level is never asked for again); let go of only where the level was put back, or only after the page has
// looked again (a choice let go of by a press is never asked for as any other settle: the test after these).
const HELPER_SHORT = 'the cage engine stopped part way, perhaps for want of memory';
/** A cage helper that cannot make Extra fine: asked for exactly it refuses; otherwise it builds at Fine and says so, as
 * the helper's own work does (cage-build.ts). Each grid comes when `answers` is called; `asks`: what was asked for. */
function helperWithoutExtraFine() {
  const asks = [], waiting = [];
  const made = given => ({ ...built(given), grid: new Uint8Array(64), triangles: new Float32Array(0) });
  const maker = { build: (model, pixel, ask) => new Promise((resolve, reject) => {
    const factor = ask?.factor ?? 1, level = CAGE_DETAIL_LEVELS.find(known => known.factor === factor)?.label ?? String(factor);
    asks.push(`${level}${ask?.exact ? ', exactly' : ''}`);
    waiting.push(() => {
      if (factor < 2) resolve(made({ factor }));
      else if (ask.exact) reject(new Error(HELPER_SHORT));
      else resolve(made({ factor: 4 / 3, short: `Extra fine could not be made (${HELPER_SHORT})` }));
    });
  }) };
  /** The helper answers what it was asked, and what it is asked meanwhile (ten grids at most: a level asked for again
   * and again stops there). */
  const answers = async () => { for (let i = 0; i < 10 && waiting.length; i++) { waiting.shift()(); await settled(); await settled(); } };
  return { maker, asks, waiting, answers };
}

// (`busy`: the meshing still at work on the Cage's first form as the level is chosen, so that its update waits and the
// Cage's frame, read from the Cage itself, asks first. `cutter`: the Cage cuts another, so that its frame shows though
// the meshing is at rest and has looked first.)
for (const [first, busy, cutter] of [['the page\'s meshing', false, false], ['the Cage itself', true, false], ['the page\'s meshing, the frame of a Cage that cuts read after it', false, true]]) {
  test(`a level chosen in the Inspector that cannot be made is put back and said, asked for once: ${first} looked at first`, async () => {
    const page = standInPage();
    clearCageGrids();
    const helper = helperWithoutExtraFine(), box = cage('Cage 1'), others = cutter ? [cage('Cage 2', 'handle')] : [];
    if (cutter) box.userData.sdf = { ...box.userData.sdf, operation: 'subtract' };
    for (const mesh of [...others, box]) mesh.updateMatrixWorld();
    const wired = wiredPage([...others, box], helper.maker), { state } = wired, list = page.element('#cage-detail'), note = page.element('#cage-detail-note');
    const asked = () => helper.asks.slice(others.length + 1).join('; '), now = () => state.objects.find(mesh => mesh.uuid === box.uuid);
    try {
      state.selected = [box];
      wired.update(); await helper.answers();
      if (!busy) await wired.drawn();
      state.panel.sync();
      assert.deepEqual([list.disabled, list.value, helper.asks.join('; ')], [false, 'balanced', ['Balanced', ...others.map(() => 'Balanced')].join('; ')]);
      list.value = 'extra-fine'; list.onchange();
      assert.equal(asked(), 'Extra fine, exactly', 'how the level chosen was asked for');
      await helper.answers(); await wired.drawn(); await helper.answers();
      assert.equal(asked(), 'Extra fine, exactly', 'what was asked for in all');
      assert.deepEqual([cageDetailOf(now()).id, list.value, list.disabled, cageShown(now())?.built.factor], ['balanced', 'balanced', false, 1], 'not put back');
      const words = `Extra fine could not be made: ${HELPER_SHORT}. The Cage stays at Balanced.`;
      assert.deepEqual([wired.said.length, wired.said[0], note.hidden, note.textContent], [1, words, false, words]);
      assert.deepEqual([state.history.canUndo, state.history.canRedo, helper.waiting.length], [false, false, 0], 'left as an Undo step, or a Redo, or more asked for');
      // Chosen again, it is asked for again, once and exactly, and put back again.
      state.selected = [now()]; state.panel.sync();
      list.value = 'extra-fine'; list.onchange();
      await helper.answers(); await wired.drawn(); await helper.answers();
      assert.equal(asked(), 'Extra fine, exactly; Extra fine, exactly', 'chosen again: what was asked for in all');
      assert.deepEqual([cageDetailOf(now()).id, list.value, wired.said.length, helper.waiting.length], ['balanced', 'balanced', 2, 0], 'chosen again');
    } finally { wired.dispose(); page.restore(); }
  });
}

// Taken back as if never chosen, a level that cannot be made took more with it: the whole scene was made anew as an Undo
// makes it, though nobody had pressed Undo. What was selected since the choice jumped back to the Cage (Delete then
// deleted the Cage), and an export or a bake waiting for the Cage, or already at work, went on with the wrong objects
// (the review of this mend, 24 December, in the test browser). Only the levels go back now (history.ts rollback's
// `back`), and the helper is told, as of any change of Detail (`tidied`: it may be let go of, grown and no longer
// needed so). And with another edit made meanwhile, its mesh still being made, the meshing's copy of the Cage, still at
// the level refused, asked for it once more, as any settle.
const roundBall = () => {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(5), material());
  mesh.userData = { kind: 'sdf-sphere', shading: 'white', parentId: null, sdf: { blend: 1, operation: 'union', radius: 25 } };
  mesh.name = 'Ball';
  return mesh;
};
for (const meanwhile of ['a ball moved', 'the ball selected', 'nothing selected']) test(`a level that cannot be made is put back to the level the Cage had, asked for once, and nothing done meanwhile goes with it: ${meanwhile}`, async () => {
  const page = standInPage();
  clearCageGrids();
  const helper = helperWithoutExtraFine(), one = cage('Cage 1'), other = roundBall();
  let tidied = 0;
  helper.maker.tidy = () => { tidied++; };
  for (const mesh of [one, other]) mesh.updateMatrixWorld();
  const wired = wiredPage([one, other], helper.maker), { state } = wired, list = page.element('#cage-detail');
  const rest = async () => { for (let i = 0; i < 3; i++) { await helper.answers(); await wired.drawn(); wired.update(); } state.panel.sync(); };
  const now = mesh => state.objects.find(object => object.uuid === mesh.uuid), level = () => cageDetailOf(now(one)).id;
  const choose = id => { state.selected = [now(one)]; state.panel.sync(); list.value = id; list.onchange(); };
  try {
    state.selected = [one]; wired.update(); await rest();
    choose('fine'); await rest(); assert.equal(level(), 'fine');
    const from = helper.asks.length;
    choose('extra-fine');
    state.selected = meanwhile === 'nothing selected' ? [] : [now(other)]; state.panel.sync();
    if (meanwhile === 'a ball moved') { state.history.begin(); now(other).position.x = 90; state.history.commit(); wired.update(); }
    const chosen = state.selected.map(mesh => mesh.name).join(), objects = [...state.objects], tidiedBefore = tidied;
    await rest();
    assert.equal(level(), 'fine', 'not put back to the level it had');
    assert.ok(tidied > tidiedBefore, 'the helper was not told that the level went back');
    assert.equal(helper.asks.slice(from).join('; '), 'Extra fine, exactly', 'what was asked for');
    assert.equal(state.selected.map(mesh => mesh.name).join(), chosen, 'what is selected changed');
    assert.equal(objects.every((mesh, i) => mesh === state.objects[i]), true, 'the scene\'s objects were made anew under whatever was at work on them');
    if (meanwhile === 'a ball moved') assert.equal(now(other).position.x, 90);
    // The Cage not selected, its Detail is not on show: the footer says it, by the Cage's name.
    const footer = [`Cage 1 · Extra fine could not be made: ${HELPER_SHORT}. The Cage stays at Fine.`];
    assert.deepEqual(state.reported, footer, 'what the footer said');
    // Chosen again on purpose, it is asked for again, exactly, and put back again; said under Detail, not in the footer.
    choose('extra-fine'); await rest();
    assert.deepEqual([helper.asks.slice(from).join('; '), level(), list.value], ['Extra fine, exactly; Extra fine, exactly', 'fine', 'fine'], 'chosen again');
    assert.deepEqual(state.reported, footer, 'chosen again with the Cage selected');
  } finally { wired.dispose(); page.restore(); }
});

test('a level kept as built below it, a project opened short of memory, is tried afresh, exactly, once chosen on purpose', async () => {
  const page = standInPage();
  clearCageGrids();
  const helper = helperWithoutExtraFine(), one = cage('Cage 1');
  setCageDetail(one, 'extra-fine'); one.updateMatrixWorld();
  const wired = wiredPage([one], helper.maker), { state } = wired, list = page.element('#cage-detail');
  const rest = async () => { for (let i = 0; i < 3; i++) { await helper.answers(); await wired.drawn(); wired.update(); } state.panel.sync(); };
  const choose = id => { state.selected = [state.objects[0]]; state.panel.sync(); list.value = id; list.onchange(); };
  try {
    state.selected = [one]; wired.update(); await rest();
    assert.deepEqual([helper.asks.join('; '), cageDetailOf(state.objects[0]).id], ['Extra fine', 'extra-fine'], 'opened');
    choose('balanced'); await rest();
    const from = helper.asks.length;
    choose('extra-fine'); await rest();
    assert.deepEqual([helper.asks.slice(from).join('; '), cageDetailOf(state.objects[0]).id, wired.said.length], ['Extra fine, exactly', 'balanced', 1], 'chosen on purpose');
  } finally { wired.dispose(); page.restore(); }
});

test('a level that cannot be made, set otherwise than by a choice in the Inspector, or its choice let go of, is built at the level below and said, the page\'s meshing looking first', async () => {
  const page = standInPage();
  try {
    const below = `Built at Fine: Extra fine could not be made (${HELPER_SHORT}).`;
    // A project opened with its Cage at Extra fine: no choice in the Inspector.
    clearCageGrids();
    let helper = helperWithoutExtraFine(), box = cage('Cage 1');
    box.updateMatrixWorld(); setCageDetail(box, 'extra-fine');
    let wired = wiredPage([box], helper.maker), list = page.element('#cage-detail'), note = page.element('#cage-detail-note');
    try {
      wired.state.selected = [box];
      wired.update(); await helper.answers(); await wired.drawn(); await helper.answers();
      wired.state.panel.sync();
      assert.deepEqual([helper.asks.join('; '), cageDetailOf(wired.state.objects[0]).id, list.value, wired.said.length], ['Extra fine', 'extra-fine', 'extra-fine', 0], 'a project opened at Extra fine');
      assert.deepEqual([note.hidden, note.textContent, cageShown(wired.state.objects[0])?.built.factor], [false, below, 4 / 3], 'a project opened at Extra fine');
    } finally { wired.dispose(); }

    // Extra fine chosen, and before its grid comes the Cage is pressed and let go without a move, which lets go of the
    // choice (startCageDrag): the refusal puts nothing back, and the page looks again, the level asked for as any other.
    clearCageGrids();
    helper = helperWithoutExtraFine(); box = cage('Cage 1'); box.updateMatrixWorld();
    wired = wiredPage([box], helper.maker);
    try {
      wired.state.selected = [box];
      wired.update(); await helper.answers(); await wired.drawn(); wired.state.panel.sync();
      list.value = 'extra-fine'; list.onchange();
      startCageDrag(box, .01); endCageDrag(box);
      await helper.answers(); await wired.drawn(); await helper.answers();
      assert.deepEqual([helper.asks.join('; '), cageDetailOf(wired.state.objects[0]).id, list.value, wired.said.length],
        ['Balanced; Extra fine, exactly; Extra fine', 'extra-fine', 'extra-fine', 0], 'a choice let go of by a press');
      assert.deepEqual([note.hidden, note.textContent, cageShown(wired.state.objects[0])?.built.factor, helper.waiting.length], [false, below, 4 / 3, 0], 'a choice let go of by a press');
    } finally { wired.dispose(); }
  } finally { page.restore(); }
});

test('Bake SDF holds a Cage\'s grid step at its scale, and lowers the bake for it by name where the form is too large', async () => {
  const { createCageBuilder } = await load('cage-build');
  const { cageLab } = await import('../src/generated/cage-scripts.js');
  const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
  clearCageGrids();
  setCageGridMaker(await createCageBuilder({ simd: generated('cage.wasm') }, generated('sphere.wasm'), cageLab()));
  const curl = cage('Curl', 'curl');
  setCageDetail(curl, 'fine'); curl.scale.setScalar(2); curl.updateMatrixWorld();
  await cagesSettled([curl]);
  const step = cageBuilt(curl).voxel, held = bakery([curl]).subject([curl]).held;
  assert.deepEqual([held.name, held.voxel], ['Curl', step * 2], 'the step without its scale');
  const box = new THREE.Box3().setFromArray(cageBuilt(curl).bounds.map(value => value * 2)), extent = box.getSize(new THREE.Vector3()).toArray();
  assert.deepEqual(bakeVoxelSize(extent, held.voxel), { voxel: step * 2, lowered: false }, 'baked at its step where it fits');
  // With a ball 400 mm across beside it, the form is too large for the Curl's step: the bake is lowered, for the Curl.
  assert.equal(bakeVoxelSize([extent[0] + 400, 400, 400], held.voxel).lowered, true);
});
