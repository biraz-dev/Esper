import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A Cage (docs/cage-in-esper.md): its record, the cage lab's model in the
// lab's units, kept whole and its own on the shape, in each copy, snapshot and
// Undo step (src/cage-record.ts, src/scene-state.ts); its row in the Scene
// list; its Junction blend in the Inspector, beside a shape's own Blend and
// Add, Subtract and Intersect.
const { newCageMesh, junctionBlendMM, junctionBlendOf, CAGE_BLEND_LIMIT } = await load('cage-record');
const { isCage, isGridShape, CAGE_KIND, CAGE_MM_PER_UNIT } = await load('grid-shape');
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { createHistory } = await load('history');
const { isSDF, normalizeSDF, sdfSeed, SDF_OPERATIONS, NEW_SDF } = await load('sdf');
const { objectKindIcon } = await load('object-kind');
const { GLYPHS } = await load('graphite-icons');
const { createOptions } = await load('options');

// A cage the lab saved (cage/examples/crossing.esper): its model, as the lab wrote it.
const modelText = JSON.stringify(JSON.parse(readFileSync(new URL('../cage/examples/crossing.esper', import.meta.url), 'utf8')).model);
const record = () => JSON.parse(modelText);
const material = () => new THREE.MeshMatcapMaterial();
// Where two texts first differ, -1 where they do not: a failure says where, not both texts.
const differs = (a, b) => {
  if (a === b) return -1;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};
const ball = () => {
  const mesh = new THREE.Mesh(sdfSeed(), material());
  mesh.userData = { kind: 'sdf-sphere', shading: 'white', sdf: { ...NEW_SDF, radius: 15 } };
  return mesh;
};

test('a new Cage holds its own copy of the record, at Scale 1, with a new shape\'s Blend and Add', () => {
  const given = record(), cage = newCageMesh(given, material(), 'white');
  assert.equal(cage.userData.kind, CAGE_KIND);
  assert.equal(differs(JSON.stringify(cage.userData.cage), modelText), -1);
  given.verts[0][0] = 99;
  assert.notEqual(cage.userData.cage.verts[0][0], 99, 'its own copy');
  assert.deepEqual(cage.userData.sdf, NEW_SDF); assert.notEqual(cage.userData.sdf, NEW_SDF);
  assert.deepEqual([isSDF(cage), isGridShape(cage), isCage(cage), isCage(ball())], [true, true, true, false]);
  // Its frame is the lab's, read at 25 mm a unit; it is placed as any shape is, at Scale 1.
  assert.equal(CAGE_MM_PER_UNIT, 25); assert.deepEqual(cage.scale.toArray(), [1, 1, 1]);
  // Drawn once the cage helper has made its grid: until then, a shape's empty seed.
  assert.equal(cage.geometry.getAttribute('position').count, 0);
});

test('a Cage\'s record is kept whole in snapshots, restores and copies, each its own; no other object carries one', () => {
  const group = new THREE.Mesh(new THREE.BufferGeometry(), material());
  group.userData = { kind: 'null', shading: 'white' };
  const cage = newCageMesh(record(), material(), 'white'), other = ball();
  // In a group, hidden, and cutting: as any shape.
  Object.assign(cage.userData, { parentId: group.uuid, hidden: true, sdf: { ...NEW_SDF, operation: 'subtract' } });
  cage.position.set(10, -20, 30);
  const [, row, plain] = captureSceneObjects([group, cage, other]);
  assert.equal(differs(JSON.stringify(row.cage), modelText), -1);
  assert.notEqual(row.cage, cage.userData.cage, 'a snapshot holds a copy');
  assert.deepEqual([row.parentId, row.hidden, row.sdf.operation, row.position.join()], [group.uuid, true, 'subtract', '10,-20,30']);
  // Kept after a converted mesh's settings, and on a Cage alone: every other object's snapshot, and so its text, is as before.
  const keys = Object.keys(row);
  assert.deepEqual(keys.slice(keys.indexOf('volume')), ['volume', 'cage']);
  assert.equal('cage' in plain, false);
  const restored = restoreSceneObject(row, material());
  assert.equal(differs(JSON.stringify(restored.userData.cage), modelText), -1);
  assert.notEqual(restored.userData.cage, row.cage, 'restored, its own copy');
  assert.deepEqual([restored.userData.kind, restored.userData.parentId, restored.userData.hidden, restored.visible], [CAGE_KIND, group.uuid, true, false]);
  assert.equal('cage' in restoreSceneObject(plain, material()).userData, false);
  // A copy, as main.ts makes one (mesh.clone(false): three.js copies userData through JSON): the same record, its own.
  const copy = cage.clone(false);
  assert.equal(differs(JSON.stringify(copy.userData.cage), modelText), -1);
  assert.notEqual(copy.userData.cage, cage.userData.cage);
});

test('Undo brings a Cage\'s record back exactly, and Redo the edit; an edit of the record alone is a step', () => {
  let objects = [newCageMesh(record(), material(), 'white'), ball()];
  const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
  const capture = () => ({ objects: captureSceneObjects(objects), defaults, selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null });
  const restore = state => { objects = state.objects.map(row => restoreSceneObject(row, material())); };
  const history = createHistory(capture, restore, sceneHistoryKey);
  // A point moved, a crease set, the Junction blend changed, a pin added: each one step.
  const edits = [cage => { cage.verts[3][0] += .125; }, cage => { cage.creases['0/1'] = .5; }, cage => { cage.blend = .32; }, cage => { cage.pins = [2]; }];
  const texts = [JSON.stringify(objects[0].userData.cage)];
  for (const edit of edits) {
    history.begin(); edit(objects[0].userData.cage); history.commit();
    texts.push(JSON.stringify(objects[0].userData.cage));
  }
  assert.equal(new Set(texts).size, edits.length + 1);
  for (let i = edits.length; i > 0; i--) {
    assert.equal(history.canUndo, true, `step ${i}`);
    history.undo();
    assert.equal(differs(JSON.stringify(objects[0].userData.cage), texts[i - 1]), -1, `undo ${i}`);
  }
  assert.equal(history.canUndo, false);
  assert.equal(differs(texts[0], modelText), -1, 'back to the lab\'s own');
  for (let i = 1; i <= edits.length; i++) {
    history.redo();
    assert.equal(differs(JSON.stringify(objects[0].userData.cage), texts[i]), -1, `redo ${i}`);
  }
  // What is restored is a copy: changed afterwards, the step it came from is as it was.
  history.undo(); objects[0].userData.cage.blend = .6; history.redo(); history.undo();
  assert.equal(differs(JSON.stringify(objects[0].userData.cage), texts[edits.length - 1]), -1);
  // An edit that leaves the record as it was is no step.
  history.begin(); history.commit(); history.undo();
  assert.equal(differs(JSON.stringify(objects[0].userData.cage), texts[edits.length - 2]), -1);
});

test('a Cage has its own icon in the Scene list, and says when it cuts', () => {
  const cage = newCageMesh(record(), material(), 'white');
  const shown = () => { const icon = objectKindIcon(cage); return [icon.icon, icon.type, icon.operation, icon.label]; };
  assert.deepEqual(shown(), ['cage', 'primitive', '', 'Cage']);
  assert.ok(Object.hasOwn(GLYPHS, 'cage'));
  assert.equal(GLYPHS.cage.label, 'Cage');
  cage.userData.sdf = { ...NEW_SDF, operation: 'subtract' };
  assert.deepEqual(shown(), ['cage', 'primitive', 'subtract', 'Cage · subtracts']);
  cage.userData.sdf = { ...NEW_SDF, operation: 'union', wall: 4 };
  assert.deepEqual(shown(), ['cage', 'primitive', '', 'Cage · hollow, its own wall']);
});

// The Inspector's changes (main-tools.ts objectOptions.onChange), run on their own, as hard-edge.test.mjs runs them.
const toolsSource = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8');
function inspector(objects) {
  const from = '  setObjectOptions(createOptions({', to = '  setPivotEditor(createPivotEditor(';
  const start = toolsSource.indexOf(from), end = toolsSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  const handed = `const setObjectOptions = value => { objectOptions = value; }, beginEdit = () => history?.begin(), getSelected = () => selected,
    getLatticeHandles = () => latticeHandles, getPickingInstance = () => pickingInstance, setPickingInstance = value => { pickingInstance = value; },
    getProjectSession = () => projectSession;\n`;
  const js = handed + ts.transpileModule(toolsSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let options = null;
  const scope = { objects, selected: [], objectOptions: null, createOptions: given => { options = given; return {}; }, isSDF, isCage, junctionBlendOf, normalizeSDF, SDF_OPERATIONS, THREE,
    isLocator: () => false, updateSDFGuide() {}, colorSDFGuide() {}, outliner: { sync() {} }, modifiers: { update() {} }, syncPalette() {}, commitEdit() {}, cutSDF() {}, makePanelsReady: () => false, updateModifierDisplay() {} };
  new Function(...Object.keys(scope), js)(...Object.values(scope));
  return options;
}

test('the Inspector\'s Junction blend is typed in millimetres and kept in the lab\'s units, its record\'s keys where they were', () => {
  const cage = newCageMesh(record(), material(), 'white'), options = inspector([cage]);
  const before = cage.userData.cage, keys = Object.keys(before).join();
  assert.equal(junctionBlendMM(before), before.blend * 25);
  options.onChange(cage, { junctionBlend: 8 });
  assert.equal(cage.userData.cage.blend, .32);
  assert.equal(Object.keys(cage.userData.cage).join(), keys);
  assert.notEqual(cage.userData.cage, before, 'a new record');
  assert.equal(differs(JSON.stringify(before), modelText), -1, 'the one it replaced as it was');
  // Within the lab's limits: 0 to 0.65 of its units, 16.25 mm.
  for (const [mm, blend] of [[20, CAGE_BLEND_LIMIT], [16.25, .65], [-3, 0], [0, 0], [6, .24]]) {
    options.onChange(cage, { junctionBlend: mm });
    assert.equal(cage.userData.cage.blend, blend, `${mm} mm`);
  }
  assert.deepEqual([junctionBlendMM({ blend: .24 }), junctionBlendMM({ blend: .07 }), junctionBlendOf(6)], [6, 1.75, .24]);
  // Blend and Add, Subtract, Intersect: a shape's own, as on any shape; they leave the record as it is.
  const now = JSON.stringify(cage.userData.cage);
  options.onChange(cage, { blend: 3 }); options.onChange(cage, { operation: SDF_OPERATIONS.indexOf('subtract') });
  assert.deepEqual([cage.userData.sdf.blend, cage.userData.sdf.operation], [3, 'subtract']);
  assert.equal(JSON.stringify(cage.userData.cage), now);
  options.onChange(cage, { operation: SDF_OPERATIONS.indexOf('intersect') });
  assert.equal(cage.userData.sdf.operation, 'intersect');
});

// The Options panel (options.ts) on a stand-in for the page, as command-readiness.test.mjs makes it: each element
// it looks up is made as it is asked for, once (and a label's words are its first child).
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

test('the Options panel\'s Points on surface tick shows a Cage\'s points on its surface or as its control cage: a way of viewing, with no Undo step', () => {
  const page = standInPage();
  try {
    let onSurface = true, selected = [newCageMesh(record(), material(), 'white')];
    const steps = [];
    const panel = createOptions({ getSelected: () => selected, onStart: () => steps.push('start'), onEnd: () => steps.push('end'),
      onChange: () => steps.push('change'), isBusy: () => false, cagePointsOnSurface: { get: () => onSurface, set: on => { onSurface = on; } } });
    const tick = page.element('#cage-points-on-surface');
    panel.sync();
    assert.deepEqual([tick.checked, tick.disabled], [true, false]);
    tick.checked = false; tick.onchange();
    assert.deepEqual([onSurface, tick.checked, steps.length], [false, false, 0]);
    tick.checked = true; tick.onchange();
    assert.deepEqual([onSurface, tick.checked, steps.length], [true, true, 0]);
    selected = [ball()]; panel.sync();
    assert.equal(tick.disabled, true, 'no Cage selected');
  } finally { page.restore(); }
});

test('the Options panel shows a Cage\'s Junction blend in millimetres, while Cages alone are selected', () => {
  const page = standInPage();
  try {
    const cage = newCageMesh(record(), material(), 'white'), twin = newCageMesh({ ...record(), blend: .1 }, material(), 'white'), other = ball();
    let selected = [cage];
    const changes = [], steps = [];
    const panel = createOptions({ getSelected: () => selected, onStart: () => steps.push('start'), onEnd: () => steps.push('end'),
      onChange: (object, patch) => changes.push([object, patch]), isBusy: () => false });
    const section = page.element('#cage-options'), field = page.element('#cage-junction-blend');
    panel.sync();
    assert.deepEqual([section.hidden, field.disabled, field.value], [false, false, String(junctionBlendMM(cage.userData.cage))]);
    selected = [other]; panel.sync();
    assert.deepEqual([section.hidden, field.disabled], [true, true]);
    selected = [cage, other]; panel.sync();
    assert.equal(section.hidden, true, 'not while other shapes are selected with it');
    selected = [cage, twin]; panel.sync();
    assert.deepEqual([section.hidden, field.value, field.placeholder], [false, '', 'Mixed']);
    field.value = '8'; field.onchange();
    assert.deepEqual(changes.map(([object, patch]) => [object === cage ? 'cage' : object === twin ? 'twin' : 'other', patch.junctionBlend]), [['cage', 8], ['twin', 8]]);
    assert.deepEqual(steps, ['start', 'end'], 'one step for the two');
    for (const typed of ['', 'blend', '-1']) { field.value = typed; field.onchange(); }
    assert.equal(changes.length, 2, 'nothing taken that is no blend');
  } finally { page.restore(); }
});
