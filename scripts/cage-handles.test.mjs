import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// A Cage's points as the page shows them (src/cage-handles.ts, docs/cage-in-esper.md section 4), on a stand-in page:
// select the Cage and its points show, on its surface (where the cage helper found their places) or, with Points on
// surface off, as the control cage; Click and Shift-click pick them, and Box, Lasso and Paint as main-tools.ts hands
// them over; a point dragged is one Undo step, and Undo brings back the grid it had, to the byte; Escape cancels the
// drag, then returns to the whole cage, though not while a box holds the page nor typed in a field.

/** Stand-in page elements, enough for the points to be built, placed and pressed (as scripts/point-editors.test.mjs's). */
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.parentElement = null; this.dataset = {}; this.attributes = {}; this.listeners = {};
    this.hidden = false; this.disabled = false; this.textContent = '';
    this.style = { cssText: '', setProperty(name, value) { this[name] = value; } };
    const captured = new Set();
    this.setPointerCapture = id => captured.add(id); this.hasPointerCapture = id => captured.has(id); this.releasePointerCapture = id => captured.delete(id);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  prepend(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.unshift(node); } }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  cloneNode() { return new Element(this.tagName.toLowerCase()); }
  closest() { return null; }
  contains(node) { for (let each = node; each; each = each.parentElement) if (each === this) return true; return false; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  focus() {}
}
const windowListeners = {};
let holding = null;
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!holding });
globalThis.Element = Element;
globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), querySelector: () => null };
globalThis.window = { addEventListener(type, listener) { (windowListeners[type] ??= []).push(listener); } };
/** Sends an event to the window's listeners: what they did with it. */
const fire = (type, event) => {
  const calls = { prevented: 0, stopped: 0 };
  for (const listener of windowListeners[type] ?? []) {
    listener({ preventDefault() { calls.prevented++; }, stopImmediatePropagation() { calls.stopped++; }, stopPropagation() {}, target: { closest: () => null },
      button: 0, isPrimary: true, ...event });
  }
  return calls;
};

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { createCageHandles, cageOuterEdges } = await load('cage-handles');
const { cagePartPoints, cageOuterFaces } = await load('cage-parts');
const { cagePointWorld } = await load('cage-edit');
const { cageForm } = await load('cage-forms');
const { cageSlid } = await load('cage-tools');
const { newCageMesh } = await load('cage-record');
const { isCage } = await load('grid-shape');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageBuilt, cageDragging, cageGridKey } = await load('cage-volumes');
const { cageDetailOf } = await load('cage-record');
const { createHistory } = await load('history');
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { createSelectionModes } = await load('selection-modes');
const { mergeWeightedSelection } = await load('selection-math');
const { captureTransform } = await load('group-transform');
const { applyWeightedTransform } = await load('transform-math');
const { cageForm: formOf, cageFieldsOf, setCageFieldScene, softFieldShown, SOFT_FIELD_NAMES } = await load('cage-fields');
const { patchField } = await load('field');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const material = new THREE.MeshMatcapMaterial();
const settle = () => new Promise(resolve => setImmediate(resolve));

// Looking straight down at the floor: world +X to the right, +Z down the screen; 800 by 600 pixels.
const camera = new THREE.PerspectiveCamera(50, 800 / 600, .1, 1000);
camera.position.set(0, 120, 0); camera.up.set(0, 0, -1); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
const onScreen = at => { const p = at.clone().project(camera); return [(p.x + 1) / 2 * 800, (1 - p.y) / 2 * 600]; };
const buttons = parent => parent.children.flatMap(child => [...(child.tagName === 'BUTTON' ? [child] : []), ...buttons(child)]);
const press = (dot, extra = {}) => ({ button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, shiftKey: false, altKey: false,
  clientX: parseFloat(dot.style.left), clientY: parseFloat(dot.style.top), preventDefault() {}, stopPropagation() {}, ...extra });
const hash = built => createHash('sha256').update(built.grid).digest('hex').slice(0, 16);
/** How far each dot shown is from where `expected` puts its point on the screen, the farthest, in pixels. */
const farthestDot = (dot, ids, expected) => Math.max(...ids.map(id => {
  const [x, y] = expected(id);
  return Math.hypot(parseFloat(dot(id).style.left) - x, parseFloat(dot(id).style.top) - y);
}));

// A passage of a page file (main.ts, main-tools.ts), cut out of it and run on the stand-in page.
const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function passage(file, from, to) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return js(source.slice(start, end));
}

// (Whether a command of the owner's has the key pressed: hotkeys.ts commandFor, as main-tools.ts asks it.)
let keyTaken = false;
// (Whether the page lets the handles be edited and shows them: main-tools.ts canEdit and isVisible.)
let editable = true, visible = true;
// (The page made last: the handles of the pages before it are out of sight, and so hear no key.)
let live = null;
// (Whether an edit is open on the page, a slider held: main-tools.ts hands the handles its history's `editing`.)
let editingNow = false;
/** A page with one Cage selected, its grid come, and its points out. `history`: Undo over the scene, as main.ts's. */
async function cagePage(form = 'box', edit = (record, wanted) => Promise.resolve().then(() => builder.edit(record, wanted)), slide = undefined, fields = false) {
  clearCageGrids();
  const scene = { objects: [newCageMesh(typeof form === 'string' ? cageForm(form) : form, material, 'white')] }, log = { starts: 0, changes: 0, ends: 0, moved: 0, chosen: 0, said: [], asked: [], slides: [], steps: 0, shown: undefined };
  const cage = () => scene.objects[0], mine = live = {};
  // (The Fields that stand under a Cage are found in the page's objects: cage-fields.ts.)
  setCageFieldScene(() => scene.objects);
  setCageGridMaker({ build: (model, pixel) => builder.build(model, pixel) }, () => cageShown(cage()));
  assert.deepEqual(await cagesSettled(scene.objects), []);
  const viewport = new Element('div'), canvas = new Element('canvas'); viewport.append(canvas);
  const capture = () => ({ objects: captureSceneObjects(scene.objects), defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const history = createHistory(capture, state => { scene.objects = state.objects.map(row => restoreSceneObject(row, material)); }, sceneHistoryKey);
  // (As main.ts hands them over: its beginTransform and endTransform, with the scene asked again on each change.)
  const editor = createCageHandles({ canvas, getCamera: () => camera, getSelected: () => log.noCage ? null : cage(),
    onStart: () => { log.starts++; editor.beginTransform(); history.begin(); },
    onChange: () => { log.changes++; cageShown(cage()); },
    onEnd: () => { log.ends++; editor.endTransform(); history.commit(); },
    setNavigation(enabled) { log.navigation = enabled; }, canEdit: () => editable, isVisible: () => visible && live === mine, onSelectionChange: () => log.chosen++, onMoved: () => log.moved++,
    isKeyFree: () => !keyTaken,
    // (The tools as main-tools.ts hands them over: the helper's edit of a copy, a step of the history, the footer, the row.)
    // (`slide`: the rails a Slide asks the helper for, on pages that have the slider.)
    tools: { edit: (record, wanted) => { log.asked.push(wanted); return edit(structuredClone(record), wanted); },
      ...(slide ? { slide: (record, edges) => { log.slides.push(edges); return slide(structuredClone(record), edges); } } : {}),
      step: change => { log.steps++; history.begin(); change(); history.commit(); }, say: words => log.said.push(words), show: state => { log.shown = state; }, showSoft: state => { log.soft = state; log.softTold = (log.softTold ?? 0) + 1; }, tinted: () => { log.tinted = (log.tinted ?? 0) + 1; }, editing: () => editingNow, fieldTint: () => log.fieldTint ?? null,
      // (A soft move kept as a Field, as main-tools.ts makes one: under the Cage, named for its kind and numbered.)
      ...(fields ? { fields: {
        leave: (owner, made) => {
          const field = new THREE.Mesh();
          made.matrix.decompose(field.position, field.quaternion, field.scale); field.updateMatrixWorld(true);
          const name = SOFT_FIELD_NAMES[made.kind];
          field.name = `${name} ${scene.objects.filter(object => object.name.startsWith(name)).length + 1}`;
          field.userData = { kind: 'field', shading: 'white', parentId: owner.uuid, field: made.data, fieldTargets: null };
          scene.objects.push(field);
          return field;
        },
        join: (field, data, matrix) => { field.userData.field = data; matrix.decompose(field.position, field.quaternion, field.scale); field.updateMatrixWorld(true); log.joined = (log.joined ?? 0) + 1; },
      } } : {}) } });
  editor.update();
  const dot = id => buttons(viewport).find(button => button.dataset.cagePoint === String(id));
  const shown = () => buttons(viewport).filter(button => !button.hidden).map(button => Number(button.dataset.cagePoint));
  return { scene, cage, editor, history, log, viewport, canvas, dot, shown };
}

test('select a Cage and its points show where its surface has them, those facing the view; Points on surface off, the control cage', async () => {
  const { cage, editor, dot, shown, viewport, log } = await cagePage();
  const built = cageBuilt(cage()), record = cage().userData.cage;
  // Looking down on the Rounded box: its four upper points face the view, the four beneath do not.
  const upper = record.verts.flatMap((point, id) => point[1] > 0 ? [id] : []);
  assert.deepEqual([upper.length, record.verts.length], [4, 8]);
  assert.deepEqual(shown(), upper);
  // Each where its place on the surface shows on the screen (the Cage stands at the origin, unturned, at scale 1).
  const place = id => onScreen(new THREE.Vector3(...built.points.subarray(3 * id, 3 * id + 3)).applyMatrix4(cage().matrixWorld));
  assert.ok(farthestDot(dot, upper, place) < 1e-6, `${farthestDot(dot, upper, place)} px off`);
  // Moved, scaled and turned over, as any shape may be: the dots go with it, and the four that were beneath now face the view.
  cage().position.set(10, 0, -5); cage().scale.setScalar(1.5); cage().quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
  cage().updateMatrixWorld(); editor.update();
  const lower = record.verts.flatMap((point, id) => point[1] < 0 ? [id] : []);
  assert.deepEqual(shown(), lower);
  assert.ok(farthestDot(dot, lower, place) < 1e-6, `${farthestDot(dot, lower, place)} px off`);
  cage().position.set(0, 0, 0); cage().scale.setScalar(1); cage().quaternion.identity(); cage().updateMatrixWorld(); editor.update();
  assert.deepEqual(shown(), upper);
  // Off: every point shows where it is, the cage drawn between them: the box's twelve edges.
  editor.setOnSurface(false); editor.update();
  const all = record.verts.map((_, id) => id), control = id => onScreen(cagePointWorld(cage(), record, id));
  assert.deepEqual(shown(), all);
  assert.ok(farthestDot(dot, all, control) < 1e-6, `${farthestDot(dot, all, control)} px off`);
  const lines = viewport.children.flatMap(child => child.children).find(child => child.tagName === 'SVG')?.children ?? [];
  assert.equal(lines.filter(line => line.getAttribute('visibility') === 'visible').length, 12);
  assert.equal(cageOuterEdges(record).length, 12);
  // Points chosen go where their points now show: the gizmo with them.
  editor.selectPoints([upper[0]]);
  assert.ok(editor.targets[0].position.distanceTo(cagePointWorld(cage(), record, upper[0])) < 1e-9);
  const moved = log.moved;
  editor.setOnSurface(true);
  assert.equal(log.moved, moved + 1, 'the gizmo told');
  assert.ok(editor.targets[0].position.distanceTo(new THREE.Vector3(...built.points.subarray(3 * upper[0], 3 * upper[0] + 3))) < 1e-9);
});

test('Click and Shift-click pick points; Escape returns to the whole cage, though not while a box holds the page nor typed in a field', async () => {
  const { editor, dot, shown, log } = await cagePage();
  const [a, b] = shown();
  dot(a).onpointerdown(press(dot(a))); fire('pointerup', { pointerId: 1 });
  assert.deepEqual(editor.selection.indices, [a]);
  dot(b).onpointerdown(press(dot(b), { shiftKey: true }));
  assert.deepEqual(editor.selection.indices, [a, b]);
  assert.equal(editor.targets.length, 2);
  assert.ok(editor.targets.every(point => point.userData.cagePoint !== undefined && point.userData.componentOrientation), 'the gizmo\'s targets');
  dot(a).onpointerdown(press(dot(a), { shiftKey: true }));
  assert.deepEqual(editor.selection.indices, [b], 'Shift-click again lets it go');
  assert.equal(log.starts, 0, 'clicks change nothing of the Cage');
  holding = { open: true };
  fire('keydown', { key: 'Escape' });
  assert.deepEqual(editor.selection.indices, [b], 'the box\'s Escape');
  holding = null;
  fire('keydown', { key: 'Escape', target: { closest: selector => selector.includes('input') ? {} : null } });
  assert.deepEqual(editor.selection.indices, [b], 'typed in a field');
  fire('keydown', { key: 'Escape' });
  assert.equal(editor.selection, null, 'back to the whole cage');
  assert.deepEqual([editor.targets.length, editor.summary], [0, 'Whole cage']);
});

test('the palette says how many points are chosen, and how many of those are pinned (Twin horns\' base), which stay put', async () => {
  const { cage, editor } = await cagePage('horns');
  const pins = cage().userData.cage.pins, free = cage().userData.cage.verts.findIndex((_, id) => !pins.includes(id));
  editor.selectPoints([free]);
  assert.equal(editor.summary, '1 point selected');
  editor.selectPoints([free, pins[0]]);
  assert.equal(editor.summary, '2 points selected (1 pinned, which stays put)');
  editor.selectPoints([free, pins[0], pins[1]]);
  assert.equal(editor.summary, '3 points selected (2 pinned, which stay put)');
});

test('a point dragged in the view\'s plane is one Undo step, by the drag chain; Undo brings back the grid it had, to the byte', async () => {
  const { cage, dot, shown, log, history } = await cagePage('curl');
  const before = cage().userData.cage, settled = hash(cageBuilt(cage()));
  const id = shown()[0], from = press(dot(id));
  dot(id).onpointerdown(from);
  for (const step of [10, 20, 30]) {
    fire('pointermove', { pointerId: 1, clientX: from.clientX + step, clientY: from.clientY });
    await settle();
    assert.equal(cageDragging(cage()), true, 'the drag chain');
  }
  // A held Ctrl+Shift (the cut tools' key) does not take the drag away: the drag keeps its keys.
  const held = fire('keydown', { key: 'Shift', ctrlKey: true, shiftKey: true });
  assert.deepEqual([held.stopped > 0, cageDragging(cage())], [true, true]);
  fire('pointerup', { pointerId: 1, clientX: from.clientX + 30, clientY: from.clientY });
  assert.deepEqual([log.starts, log.ends], [1, 1]);
  assert.equal(cageDragging(cage()), false);
  const after = cage().userData.cage;
  assert.ok(after !== before && after.verts[id] !== before.verts[id] && after.freeform === true);
  // Moved along the screen's x, which is the world's x: its point by 30 pixels' worth at its depth.
  const moved = cagePointWorld(cage(), after, id).sub(cagePointWorld(cage(), before, id));
  assert.ok(moved.x > 0 && Math.abs(moved.y) < 1e-9 && Math.abs(moved.z) < 1e-9, moved.toArray().join(' '));
  assert.deepEqual(await cagesSettled([cage()]), []);
  const dragged = hash(cageShown(cage()).built);
  assert.ok(dragged !== settled && !cageShown(cage()).built.preview, 'settled after the release');
  // One step.
  assert.equal(history.canUndo, true);
  history.undo();
  assert.equal(history.canUndo, false, 'one step');
  assert.ok(JSON.stringify(cage().userData.cage) === JSON.stringify(before), 'the cage it had');
  assert.equal(hash(cageShown(cage()).built), settled, 'the grid it had, at once');
  // Made again from nothing, the same bytes: the Cage's grid is its record's alone.
  clearCageGrids();
  assert.deepEqual(await cagesSettled([cage()]), []);
  assert.equal(hash(cageShown(cage()).built), settled, 'built again, the same');
  history.redo();
  assert.deepEqual(await cagesSettled([cage()]), []);
  assert.equal(hash(cageShown(cage()).built), dragged);
});

test('Escape during a drag puts the Cage back, with no Undo step; the gizmo\'s gesture likewise when it is cancelled', async () => {
  const { cage, editor, dot, shown, log, history } = await cagePage('curl');
  const before = cage().userData.cage, id = shown()[0], from = press(dot(id));
  dot(id).onpointerdown(from);
  fire('pointermove', { pointerId: 1, clientX: from.clientX + 25, clientY: from.clientY });
  await settle();
  assert.ok(cage().userData.cage !== before);
  fire('keydown', { key: 'Escape' });
  assert.ok(cage().userData.cage === before, 'the very record it had');
  assert.equal(editor.interacting, false);
  assert.equal(cageDragging(cage()), false);
  assert.equal(history.canUndo, false, 'no step');
  assert.deepEqual(editor.selection.indices, [id], 'the point still chosen: a second Escape lets it go');
  // The gizmo (tools.ts): begin, move the targets, cancel (main.ts's cancel), then end.
  log.starts++; editor.beginTransform(); history.begin();
  editor.targets[0].position.x += 9; editor.targets[0].updateMatrix(); editor.applyTransforms();
  assert.ok(cage().userData.cage !== before);
  editor.cancelTransform(); editor.endTransform(); history.commit();
  assert.ok(cage().userData.cage === before);
  assert.equal(history.canUndo, false);
  // And one that is not cancelled is a step.
  editor.beginTransform(); history.begin();
  editor.targets[0].position.x += 9; editor.targets[0].updateMatrix(); editor.applyTransforms();
  editor.endTransform(); history.commit();
  assert.equal(history.canUndo, true);
});

test('the Scale slider (Point scale) scales a Cage\'s chosen points about their middle, by the drag chain, in one Undo step', async () => {
  const { cage, editor, history } = await cagePage();
  editor.setOnSurface(false);
  const record = cage().userData.cage, [a, b] = [0, 7], world = (r, id) => cagePointWorld(cage(), r, id);
  editor.selectPoints([a, b]);
  const apart = world(record, a).distanceTo(world(record, b)), middle = world(record, a).add(world(record, b)).multiplyScalar(.5);
  const slider = new Element('input'), listeners = {};
  slider.addEventListener = (type, listener) => { (listeners[type] ??= []).push(listener); };
  // (tools.ts's scaleSelection as it scales points chosen: about their middle, each through applyWeightedTransform.)
  const tools = { sync() {}, scaleSelection(factor) {
    const origin = editor.targets.reduce((sum, target) => sum.add(target.position), new THREE.Vector3()).divideScalar(editor.targets.length);
    const delta = new THREE.Matrix4().makeTranslation(origin.x, origin.y, origin.z).multiply(new THREE.Matrix4().makeScale(factor, factor, factor))
      .multiply(new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z));
    for (const target of editor.targets) applyWeightedTransform(captureTransform(target), delta);
  } };
  const scope = { slider, window: { addEventListener() {} }, history, commitEdit: () => history.commit(), cageHandles: editor, softSpot: null, sceneBusy: false, sliding: false,
    selected: [cage()], tools, applyComponents: () => editor.applyTransforms(), uniformScale: 1, spawnScale: 1, syncPalette() {} };
  new Function(...Object.keys(scope), passage('main.ts', '  slider.disabled = false;', '  // The modelling tools, from the cylinder handles'))(...Object.values(scope));
  for (const listener of listeners.pointerdown) listener({ pointerId: 3 });
  slider.value = '1.5'; slider.oninput();
  assert.equal(cageDragging(cage()), true, 'the drag chain, while the slider is held');
  for (const listener of listeners.change) listener();
  assert.equal(cageDragging(cage()), false);
  const after = cage().userData.cage, now = world(after, a).add(world(after, b)).multiplyScalar(.5);
  const ratio = world(after, a).distanceTo(world(after, b)) / apart;
  assert.ok(Math.abs(ratio - 1.5) < 1e-9 && now.distanceTo(middle) < 1e-9, `${ratio} apart as they were, the middle ${now.distanceTo(middle)} mm off`);
  history.undo();
  assert.deepEqual([history.canUndo, JSON.stringify(cage().userData.cage) === JSON.stringify(record)], [false, true], 'one step');
});

test('the Inspector names a Cage\'s chosen points as it names a Lattice\'s', async () => {
  const { createInspector } = await load('inspector');
  const saved = globalThis.document, found = new Map();
  const make = tag => Object.assign(new Element(tag), { querySelector: element, insertBefore(node) { this.append(node); } });
  function element(selector) { if (!found.has(selector)) found.set(selector, make('div')); return found.get(selector); }
  globalThis.document = { createElement: make, querySelector: element, getElementById: () => null };
  try {
    const cage = newCageMesh(cageForm('box'), material, 'white'), point = new THREE.Mesh();
    point.userData.cagePoint = 3;
    let targets = [cage];
    const inspector = createInspector({ getSelected: () => [cage], getTargets: () => targets, isBusy: () => false });
    const name = element('#inspector-name');
    assert.deepEqual([name.textContent, name.disabled], [cage.name, false]);
    targets = [point, point]; inspector.sync();
    assert.deepEqual([name.textContent, name.disabled], ['2 cage points', true]);
    // Edges or faces chosen (stage 2): named as what was picked, not as the points that move.
    for (const target of [point]) target.userData.cageChosen = { part: 'face', count: 1 };
    targets = [point, point, point, point]; inspector.sync();
    assert.equal(name.textContent, '1 cage face');
    point.userData.cageChosen = { part: 'edge', count: 3 }; inspector.sync();
    assert.equal(name.textContent, '3 cage edges');
    delete point.userData.cageChosen;
    targets = [point]; inspector.sync();
    assert.equal(name.textContent, '1 cage point');
  } finally { globalThis.document = saved; }
});

test('Box, Lasso and Paint pick a Cage\'s points as they pick a Lattice\'s; Paint\'s weights move them softly with the gizmo', async () => {
  const { cage, editor, dot, shown, canvas, viewport } = await cagePage();
  const objects = [cage()], picked = [];
  let modes;
  const scope = {
    THREE, createSelectionModes, mergeWeightedSelection, isCage, objects,
    setSelectionModes: value => { modes = value; }, getSelectionModes: () => modes,
    renderer: { domElement: canvas }, view: { camera, setNavigationEnabled() {} },
    getSelected: () => [cage()], visibleSelected: () => [cage()], getCageHandles: () => editor,
    getLatticeHandles: () => null, getCurveEditor: () => null, getPolygonEditor: () => null, isCurve: () => false,
    latticeCount: () => 0, latticePoint: () => new THREE.Vector3(), worldBounds: () => new THREE.Box3(),
    sdf: { drawn: new Set() }, display: { selectionCandidate: mesh => ({ id: mesh.uuid, position: new THREE.Vector3() }) },
    selection: { select: meshes => picked.push(meshes) }, tools: { tool: 'select' },
    isSceneBusy: () => false, isInteracting: () => false, placementActive: () => false,
  };
  new Function(...Object.keys(scope), passage('main-tools.ts', '  setSelectionModes(createSelectionModes(renderer.domElement', '\n  function cycleSelection()'))(...Object.values(scope));
  const drag = (path, more = {}) => {
    const [first, ...rest] = path;
    for (const listener of viewport.listeners.pointerdown ?? []) {
      listener({ pointerId: 7, clientX: first[0], clientY: first[1], button: 0, isPrimary: true, altKey: false, target: canvas, preventDefault() {}, stopImmediatePropagation() {}, ...more });
    }
    for (const [x, y] of rest) fire('pointermove', { pointerId: 7, clientX: x, clientY: y, target: canvas, ...more });
    const [x, y] = path[path.length - 1];
    fire('pointerup', { pointerId: 7, clientX: x, clientY: y, target: canvas, ...more });
  };
  const at = id => [parseFloat(dot(id).style.left), parseFloat(dot(id).style.top)];
  const points = shown(), left = points.filter(id => at(id)[0] < 400), right = points.filter(id => at(id)[0] > 400);
  assert.deepEqual([left.length, right.length], [2, 2], 'two on each side of the view');
  // Box: the left half of the view; then Shift adds the right half; Ctrl takes the left away again.
  modes.setMode('marquee');
  drag([[1, 1], [400, 599]]);
  assert.deepEqual([...editor.selection.indices].sort(), [...left].sort());
  drag([[400, 1], [799, 599]], { shiftKey: true });
  assert.deepEqual([...editor.selection.indices].sort(), [...points].sort());
  drag([[1, 1], [400, 599]], { ctrlKey: true });
  assert.deepEqual([...editor.selection.indices].sort(), [...right].sort());
  // Lasso: a triangle about one point alone.
  modes.setMode('lasso');
  const [x0, y0] = at(left[0]);
  drag([[x0 - 20, y0 - 20], [x0 + 20, y0 - 20], [x0, y0 + 25], [x0 - 20, y0 - 20]]);
  assert.deepEqual(editor.selection.indices, [left[0]]);
  // Paint: a dab 30 pixels from a point (the brush 48 across its edge, full within 12) chooses it in part.
  modes.setMode('paint');
  drag([[x0 + 30, y0], [x0 + 30, y0]]);
  const { indices, weights } = editor.selection;
  assert.ok(indices.length === 1 && indices[0] === left[0] && weights[0] > 0 && weights[0] < 1, `${indices} at ${weights}`);
  assert.deepEqual(picked, [], 'no object chosen instead');
  // The gizmo moves a point chosen in part by its part of the move (tools.ts: applyWeightedTransform), and its control
  // point with it.
  const record = cage().userData.cage, id = left[0], before = cagePointWorld(cage(), record, id);
  editor.beginTransform();
  const start = captureTransform(editor.targets[0]);
  applyWeightedTransform(start, new THREE.Matrix4().makeTranslation(10, 0, 0));
  editor.applyTransforms();
  const moved = cagePointWorld(cage(), cage().userData.cage, id).sub(before);
  editor.endTransform();
  assert.ok(Math.abs(moved.x - 10 * weights[0]) < 1e-9 && Math.abs(moved.y) < 1e-9 && Math.abs(moved.z) < 1e-9, moved.toArray().join(' '));
});

// The editor against a slow helper (each grid answered 40 ms late) with the point moved every 10 ms: the drag asks
// for its newest pose only, one at a time, and each pose that comes is shown while the point still moves. Seen
// failing on a wrong editor that starts the drag again with each move (startCageDrag in apply, a reviewer's
// mutant): 18 of 20 poses asked for and none shown before the release, where the editor asks for 5 and shows 4.
// Edges and faces (stage 2; cage-parts.ts). 1, 2 and 3 choose what is picked, as in the lab; an edge's and a face's
// handle is at its middle on the surface; what is chosen moves its points.
// Seen failing on: handles at an edge's first place instead of its middle; a face moving only its first point; the
// keys taken in a field, under a box, with Ctrl held and where a command has them; a part's choice kept when another
// part is picked; edges drawn that face away; a chosen face's outline missing a side; Undo's choice put back as points;
// a refused key swallowed all the same; the keys taken with Alt, Meta or Shift held, while the page is busy or the
// handles out of sight; an edge with a place missing left undrawn, and a face beside it unfilled; a choice kept of
// edges the cage no longer has.
/** The handles of a kind that show ('cageEdge', 'cageFace'), by number, and one of them. */
const partsShown = (viewport, kind) => buttons(viewport).filter(button => !button.hidden && button.dataset[kind] !== undefined).map(button => Number(button.dataset[kind]));
const partHandle = (viewport, kind, id) => buttons(viewport).find(button => button.dataset[kind] === String(id));
const drawn = (parent, tag) => parent.children.flatMap(child => [...(child.tagName === tag && child.attributes.visibility === 'visible' ? [child] : []), ...drawn(child, tag)]);
const spot = at => { const [x, y] = onScreen(at); return `${x.toFixed(1)},${y.toFixed(1)}`; };

test('2 and 3 pick a Cage\'s edges and faces, 1 its points again: each has a handle at its middle on the surface, and what is chosen moves its points', async () => {
  const { cage, editor, shown, viewport, log } = await cagePage();
  const built = cageBuilt(cage()), record = cage().userData.cage, { along } = built.parts;
  const upper = record.verts.flatMap((point, id) => point[1] > 0 ? [id] : []);
  const edges = cageOuterEdges(record), faces = cageOuterFaces(record);
  const topEdges = edges.flatMap((edge, e) => edge.every(id => upper.includes(id)) ? [e] : []), topFace = faces.findIndex(ids => ids.every(id => upper.includes(id)));
  assert.deepEqual([edges.length, faces.length, topEdges.length, topFace >= 0], [12, 6, 4, true]);
  const world = (array, i) => new THREE.Vector3(...array.subarray(3 * i, 3 * i + 3)).applyMatrix4(cage().matrixWorld);
  assert.equal(editor.part, 'point');
  // Not typed in a field, nor under a box that holds the page, nor with Ctrl, nor where a command has the key.
  // The key is then left alone, for whoever it belongs to: neither taken nor stopped. Nor while the page is busy, nor
  // while the handles are out of sight.
  const refused = [];
  refused.push(fire('keydown', { key: '2', target: { closest: selector => selector.includes('input') ? {} : null } }));
  holding = { open: true }; refused.push(fire('keydown', { key: '2' })); holding = null;
  for (const held of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) refused.push(fire('keydown', { key: '2', [held]: true }));
  keyTaken = true; refused.push(fire('keydown', { key: '2' })); keyTaken = false;
  editable = false; refused.push(fire('keydown', { key: '2' })); editable = true;
  visible = false; refused.push(fire('keydown', { key: '2' })); visible = true;
  assert.equal(editor.part, 'point');
  assert.deepEqual(refused.map(calls => calls.prevented + calls.stopped), refused.map(() => 0));
  // 2: edges. The four upper edges face the view; each handle at its edge's middle place.
  editor.selectPoints([upper[0]]);
  const taken = fire('keydown', { key: '2' });
  assert.deepEqual([editor.part, editor.selection, taken.prevented > 0], ['edge', null, true], 'the points chosen are let go');
  editor.update();
  assert.deepEqual([partsShown(viewport, 'cagePoint'), partsShown(viewport, 'cageEdge')], [[], topEdges]);
  const edgeHandle = e => partHandle(viewport, 'cageEdge', e);
  for (const e of topEdges) {
    const [x, y] = onScreen(world(built.parts.edges, along * e + (along >> 1)));
    assert.ok(Math.hypot(parseFloat(edgeHandle(e).style.left) - x, parseFloat(edgeHandle(e).style.top) - y) < 1e-6, `edge ${e}`);
    assert.equal(edgeHandle(e).attributes['aria-label'], `Cage edge ${e + 1}`);
  }
  const [a, b] = topEdges;
  edgeHandle(a).onpointerdown(press(edgeHandle(a))); fire('pointerup', { pointerId: 1 });
  assert.deepEqual([editor.selection.part, editor.selection.items, [...editor.selection.indices].sort(), editor.summary], ['edge', [a], [...edges[a]].sort(), '1 edge selected']);
  assert.equal(editor.targets.length, 2);
  assert.deepEqual(editor.targets.map(point => point.userData.cageChosen), [{ part: 'edge', count: 1 }, { part: 'edge', count: 1 }]);
  edgeHandle(b).onpointerdown(press(edgeHandle(b), { shiftKey: true }));
  const two = [...new Set([...edges[a], ...edges[b]])].sort();
  assert.deepEqual([editor.selection.items, [...editor.selection.indices].sort(), editor.summary, editor.targets.length], [[a, b], two, '2 edges selected', two.length]);
  // The outer edges drawn along the surface, those facing the view, each from its lower point's place to its higher's; the two chosen marked.
  editor.update();
  const curves = drawn(viewport, 'POLYLINE');
  assert.equal(curves.length, 4);
  assert.deepEqual(curves.map(curve => curve.attributes.points.split(' ').length), [along, along, along, along]);
  assert.deepEqual(curves.map(curve => [curve.attributes.points.split(' ')[0], curve.attributes.points.split(' ')[along - 1]].join(' ')).sort(),
    topEdges.map(e => `${spot(world(built.points, edges[e][0]))} ${spot(world(built.points, edges[e][1]))}`).sort());
  assert.equal(curves.filter(curve => curve.attributes['data-chosen'] === 'true').length, 2);
  edgeHandle(a).onpointerdown(press(edgeHandle(a), { shiftKey: true }));
  assert.deepEqual(editor.selection.items, [b], 'Shift-click again lets it go');
  // 3: faces. The upper face alone faces the view; chosen, it is filled, around its four edges on the surface.
  fire('keydown', { key: '3' });
  assert.deepEqual([editor.part, editor.selection], ['face', null]);
  editor.update();
  assert.deepEqual([partsShown(viewport, 'cageEdge'), partsShown(viewport, 'cageFace')], [[], [topFace]]);
  const faceHandle = partHandle(viewport, 'cageFace', topFace), [fx, fy] = onScreen(world(built.parts.faces, topFace));
  assert.ok(Math.hypot(parseFloat(faceHandle.style.left) - fx, parseFloat(faceHandle.style.top) - fy) < 1e-6);
  assert.ok(Math.hypot(fx - 400, fy - 300) < 2, 'the upper face\'s middle, at the middle of the view');
  assert.equal(drawn(viewport, 'POLYGON').length, 0);
  faceHandle.onpointerdown(press(faceHandle)); fire('pointerup', { pointerId: 1 });
  assert.deepEqual([editor.selection.items, [...editor.selection.indices].sort(), editor.summary, editor.targets.length], [[topFace], [...upper].sort(), '1 face selected', 4]);
  editor.update();
  const fills = drawn(viewport, 'POLYGON');
  assert.equal(fills.length, 1);
  const outline = fills[0].attributes.points.split(' ');
  assert.equal(outline.length, 4 * (along - 1));
  for (const id of upper) assert.ok(outline.includes(spot(world(built.points, id))), `corner ${id}`);
  // (In order around it: no two places in a row far apart, as a side left out or run backwards would leave them.)
  const xy = outline.map(text => text.split(',').map(Number)), side = Math.hypot(xy[0][0] - xy[along - 1][0], xy[0][1] - xy[along - 1][1]);
  xy.forEach((at, i) => { const next = xy[(i + 1) % xy.length]; assert.ok(Math.hypot(at[0] - next[0], at[1] - next[1]) < .6 * side, `the outline jumps at ${i}`); });
  assert.deepEqual([drawn(viewport, 'POLYLINE').length, drawn(viewport, 'POLYLINE').filter(curve => curve.attributes['data-chosen'] === 'true').length], [4, 0]);
  assert.equal(log.starts, 0, 'clicks change nothing of the Cage');
  // Escape returns to the whole cage; 1 to its points.
  fire('keydown', { key: 'Escape' });
  assert.deepEqual([editor.selection, editor.summary, editor.part], [null, 'Whole cage', 'face']);
  fire('keydown', { key: '1' });
  editor.update();
  editor.selectPoints([upper[0]]);
  assert.equal(editor.targets[0].userData.cageChosen, undefined, 'points chosen are named as points');
  editor.clearSelection(); editor.update();
  assert.deepEqual([editor.part, shown(), partsShown(viewport, 'cagePoint'), partsShown(viewport, 'cageFace'), drawn(viewport, 'POLYLINE').length], ['point', upper, upper, [], 0]);
});

test('a face dragged moves its four points and an edge its two, each drag one Undo step', async () => {
  const { cage, editor, viewport, log, history } = await cagePage();
  const record = cage().userData.cage, upper = record.verts.flatMap((point, id) => point[1] > 0 ? [id] : []);
  const edges = cageOuterEdges(record), faces = cageOuterFaces(record);
  const pull = async (kind, id) => {
    editor.update();
    const handle = partHandle(viewport, kind, id), from = press(handle), before = cage().userData.cage;
    handle.onpointerdown(from);
    for (const step of [10, 20, 30]) { fire('pointermove', { pointerId: 1, clientX: from.clientX + step, clientY: from.clientY }); await settle(); }
    fire('pointerup', { pointerId: 1, clientX: from.clientX + 30, clientY: from.clientY });
    const after = cage().userData.cage;
    return before.verts.map((point, i) => after.verts[i].map((value, axis) => value - point[axis]));
  };
  editor.setPart('face');
  const top = faces.findIndex(ids => ids.every(id => upper.includes(id)));
  const moved = await pull('cageFace', top), dx = moved[upper[0]][0];
  assert.ok(dx > 1e-3, `${dx}`);
  moved.forEach((delta, id) => assert.ok(delta.every((value, axis) => Math.abs(value - (upper.includes(id) && axis === 0 ? dx : 0)) < 1e-9), `point ${id} moved ${delta}`));
  assert.deepEqual([log.starts, log.ends], [1, 1]);
  history.undo(); await cagesSettled([cage()]); cageShown(cage());
  assert.deepEqual(cage().userData.cage.verts, record.verts);
  editor.setPart('edge'); editor.update();
  const edge = edges.findIndex(ids => ids.every(id => upper.includes(id)));
  const pulled = await pull('cageEdge', edge), ex = pulled[edges[edge][0]][0];
  assert.ok(ex > 1e-3);
  pulled.forEach((delta, id) => assert.ok(delta.every((value, axis) => Math.abs(value - (edges[edge].includes(id) && axis === 0 ? ex : 0)) < 1e-9), `point ${id} moved ${delta}`));
  assert.deepEqual([log.starts, log.ends], [2, 2]);
});

test('Points on surface off, an edge\'s and a face\'s handle is midway between its control points, a chosen edge\'s line marked and a chosen face filled', async () => {
  const { cage, editor, viewport } = await cagePage();
  const record = cage().userData.cage, edges = cageOuterEdges(record), faces = cageOuterFaces(record);
  const middle = ids => ids.reduce((sum, id) => sum.add(cagePointWorld(cage(), record, id)), new THREE.Vector3()).divideScalar(ids.length);
  editor.setOnSurface(false); editor.setPart('edge'); editor.update();
  assert.deepEqual(partsShown(viewport, 'cageEdge'), edges.map((_, e) => e));
  edges.forEach((ids, e) => {
    const handle = partHandle(viewport, 'cageEdge', e), [x, y] = onScreen(middle(ids));
    assert.ok(Math.hypot(parseFloat(handle.style.left) - x, parseFloat(handle.style.top) - y) < 1e-6, `edge ${e}`);
  });
  editor.select([5]); editor.update();
  const lines = drawn(viewport, 'LINE');
  assert.deepEqual([lines.length, lines.map(line => line.attributes['data-chosen']).filter(mark => mark === 'true').length, lines[5].attributes['data-chosen']], [12, 1, 'true']);
  assert.equal(drawn(viewport, 'POLYLINE').length, 0, 'the control cage\'s own lines stand for the edges');
  // Faces: the upper and the lower one's middles are one spot on the screen, and share the nearer one's handle.
  editor.setPart('face'); editor.update();
  const top = faces.findIndex(ids => ids.every(id => record.verts[id][1] > 0)), bottom = faces.findIndex(ids => ids.every(id => record.verts[id][1] < 0));
  assert.deepEqual(partsShown(viewport, 'cageFace'), faces.map((_, f) => f).filter(f => f !== bottom));
  const shared = partHandle(viewport, 'cageFace', top);
  assert.deepEqual([shared.dataset.stack, shared.attributes['aria-label']], ['2', `Cage faces ${[bottom, top].map(f => f + 1).join(', ')}`]);
  const side = faces.findIndex((_, f) => f !== top && f !== bottom), handle = partHandle(viewport, 'cageFace', side);
  handle.onpointerdown(press(handle)); fire('pointerup', { pointerId: 1 });
  editor.update();
  const fills = drawn(viewport, 'POLYGON');
  assert.equal(fills.length, 1);
  assert.deepEqual(fills[0].attributes.points.split(' '), faces[side].map(id => spot(cagePointWorld(cage(), record, id))));
  assert.equal(drawn(viewport, 'LINE').filter(line => line.attributes['data-chosen'] === 'true').length, 0);
});

test('Box, Select all and Undo take a Cage\'s edges and faces as its points: by their numbers, each point weighed by the most its parts weigh', async () => {
  const { cage, editor, canvas, viewport } = await cagePage();
  const record = cage().userData.cage, edges = cageOuterEdges(record), faces = cageOuterFaces(record), objects = [cage()];
  let modes;
  const scope = {
    THREE, createSelectionModes, mergeWeightedSelection, isCage, objects,
    setSelectionModes: value => { modes = value; }, getSelectionModes: () => modes,
    renderer: { domElement: canvas }, view: { camera, setNavigationEnabled() {} },
    getSelected: () => [cage()], visibleSelected: () => [cage()], getCageHandles: () => editor,
    getLatticeHandles: () => null, getCurveEditor: () => null, getPolygonEditor: () => null, isCurve: () => false,
    latticeCount: () => 0, latticePoint: () => new THREE.Vector3(), worldBounds: () => new THREE.Box3(),
    sdf: { drawn: new Set() }, display: { selectionCandidate: mesh => ({ id: mesh.uuid, position: new THREE.Vector3() }) },
    selection: { select() {} }, tools: { tool: 'select' },
    isSceneBusy: () => false, isInteracting: () => false, placementActive: () => false,
  };
  new Function(...Object.keys(scope), passage('main-tools.ts', '  setSelectionModes(createSelectionModes(renderer.domElement', '\n  function cycleSelection()'))(...Object.values(scope));
  const drag = (path, more = {}) => {
    const [first, ...rest] = path;
    for (const listener of viewport.listeners.pointerdown ?? []) {
      listener({ pointerId: 7, clientX: first[0], clientY: first[1], button: 0, isPrimary: true, altKey: false, target: canvas, preventDefault() {}, stopImmediatePropagation() {}, ...more });
    }
    for (const [x, y] of rest) fire('pointermove', { pointerId: 7, clientX: x, clientY: y, target: canvas, ...more });
    const [x, y] = path[path.length - 1];
    fire('pointerup', { pointerId: 7, clientX: x, clientY: y, target: canvas, ...more });
  };
  editor.setPart('edge'); editor.update();
  const x = e => parseFloat(partHandle(viewport, 'cageEdge', e).style.left), shownEdges = partsShown(viewport, 'cageEdge');
  const left = shownEdges.filter(e => x(e) < 390), right = shownEdges.filter(e => x(e) > 410);
  assert.deepEqual([shownEdges.length, left.length, right.length], [4, 1, 1]);
  modes.setMode('marquee');
  drag([[1, 1], [390, 599]]);
  assert.deepEqual([editor.selection.items, [...editor.selection.indices].sort()], [left, [...edges[left[0]]].sort()]);
  drag([[410, 1], [799, 599]], { shiftKey: true });
  assert.deepEqual([[...editor.selection.items].sort(), editor.selection.indices.length, editor.chosen.map(({ id }) => id).sort()], [[...left, ...right].sort(), 4, [...left, ...right].map(String).sort()]);
  // Every edge; and weights, each point's the most its edges have.
  editor.selectAll();
  assert.deepEqual([editor.selection.items.length, editor.selection.indices.length, editor.summary], [12, 8, '12 edges selected']);
  const first = 0, second = edges.findIndex((edge, e) => e !== first && edge.some(id => edges[first].includes(id)));
  editor.select([first, second], [.25, 1]);
  const weights = Object.fromEntries(editor.targets.map(point => [point.userData.cagePoint, point.userData.selectionWeight]));
  assert.deepEqual(weights, Object.fromEntries([...new Set([...edges[first], ...edges[second]])].map(id => [id, edges[second].includes(id) ? 1 : .25])));
  assert.deepEqual([editor.selection.itemWeights, editor.chosen], [[.25, 1], [{ id: String(first), weight: .25 }, { id: String(second), weight: 1 }]]);
  // What Undo keeps, put back: the part picked with it. A choice of points kept from before edges and faces, as points.
  const kept = editor.selection;
  editor.setPart('face'); editor.selectAll();
  assert.deepEqual([editor.selection.part, editor.selection.items.length, editor.summary], ['face', 6, '6 faces selected']);
  editor.restore(kept);
  assert.deepEqual([editor.part, editor.selection], ['edge', kept]);
  editor.restore({ id: cage().uuid, indices: [2, 3], weights: [1, .5] });
  assert.deepEqual([editor.part, editor.selection], ['point', { id: cage().uuid, indices: [2, 3], weights: [1, .5] }]);
  editor.restore({ ...kept, part: 'face', items: [1], itemWeights: [.5] });
  assert.deepEqual([editor.part, editor.selection.items, [...editor.selection.indices].sort(), editor.selection.weights], ['face', [1], [...faces[1]].sort(), [.5, .5, .5, .5]]);
  editor.selectPoints([0]);
  assert.deepEqual([editor.part, editor.selection], ['point', { id: cage().uuid, indices: [0], weights: [1] }]);
});

// Beside a junction (the lab's Crossing, whose branches run into each other) the surface lacks some places of some
// edges. Such an edge still has its handle where its middle is, and is drawn about its middle as far as the surface has
// it; a face with such a side is filled by the places its sides have.
test('an edge that lacks places where branches run together is drawn about its middle, and a face beside it is filled; edges a cage no longer has are let go', async () => {
  const crossing = JSON.parse(readFileSync(new URL('../cage/examples/crossing.esper', import.meta.url), 'utf8')).model;
  const { cage, editor, viewport } = await cagePage(crossing);
  const record = cage().userData.cage, { along, edges: rows } = cageBuilt(cage()).parts, middle = along >> 1;
  const has = (e, i) => Number.isFinite(rows[3 * (along * e + i)]);
  const broken = cageOuterEdges(record).flatMap((_, e) => has(e, middle) && !Array.from({ length: along }, (_, i) => has(e, i)).every(Boolean) ? [e] : []);
  assert.ok(broken.length > 0, 'Crossing has such edges');
  const every = (parent, tag) => parent.children.flatMap(child => [...(child.tagName === tag ? [child] : []), ...every(child, tag)]);
  editor.setPart('edge');
  // Turned each way in turn, until one of them faces the view.
  const turns = [[0, 0, 0], [Math.PI, 0, 0], [Math.PI / 2, 0, 0], [-Math.PI / 2, 0, 0], [0, 0, Math.PI / 2], [0, 0, -Math.PI / 2]];
  let seen = 0, filled = 0;
  for (const turn of turns) {
    cage().rotation.set(...turn); cage().updateMatrixWorld(); editor.setPart('edge'); editor.update();
    const shown = partsShown(viewport, 'cageEdge'), curves = every(viewport, 'POLYLINE');
    for (const e of broken.filter(edge => shown.includes(edge))) {
      let run = 1; for (let i = middle - 1; i >= 0 && has(e, i); i--) run++; for (let i = middle + 1; i < along && has(e, i); i++) run++;
      assert.deepEqual([curves[e].attributes.visibility, curves[e].attributes.points.split(' ').length], ['visible', run], `edge ${e}`);
      assert.ok(run < along);
      seen++;
    }
    // A face with a broken side, its handle showing: chosen, it is filled.
    editor.setPart('face'); editor.update();
    const faces = cageOuterFaces(record), offered = partsShown(viewport, 'cageFace');
    const beside = offered.find(f => faces[f].some((a, i) => { const b = faces[f][(i + 1) % 4]; return broken.includes(cageOuterEdges(record).findIndex(([x, y]) => x === Math.min(a, b) && y === Math.max(a, b))); }));
    if (beside === undefined) continue;
    editor.select([beside]); editor.update();
    const fills = drawn(viewport, 'POLYGON');
    assert.equal(fills.length, 1, `face ${beside}`);
    assert.ok(fills[0].attributes.points.split(' ').length >= 3);
    filled++;
  }
  assert.ok(seen > 0 && filled > 0, `${seen} such edges seen, ${filled} such faces filled`);
  // The cage's cells changed under a choice of faces (an Undo of another kind of edit, say): let go, not left
  // pointing at faces it no longer has.
  editor.setPart('face'); editor.selectAll();
  assert.ok(editor.selection.items.length > 6);
  cage().userData.cage = cageForm('box'); editor.update();
  assert.deepEqual([editor.selection, editor.part], [null, 'face']);
});

test('dragged against a slow helper, a Cage asks for its newest pose one at a time and shows each as it comes', async () => {
  const { cage, dot, shown } = await cagePage('curl');
  let asked = 0;
  setCageGridMaker({ build: (model, pixel) => {
    if (pixel) asked++;
    return new Promise(resolve => setTimeout(resolve, 40)).then(() => builder.build(model, pixel));
  } }, () => cageShown(cage()));
  const id = shown()[0], from = press(dot(id)), poses = new Set();
  dot(id).onpointerdown(from);
  for (let step = 1; step <= 20; step++) {
    fire('pointermove', { pointerId: 1, clientX: from.clientX + step * 2, clientY: from.clientY });
    // (The display asks once a frame.)
    const now = cageShown(cage());
    if (now?.built.preview) poses.add(now.key);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const moving = { asked, shown: poses.size };
  fire('pointerup', { pointerId: 1, clientX: from.clientX + 40, clientY: from.clientY });
  assert.deepEqual(await cagesSettled([cage()]), []);
  assert.ok(moving.asked <= 10 && moving.shown >= 2, `${moving.asked} of 20 poses asked for while the point moved, ${moving.shown} shown`);
});

// The Cage's tools (src/cage-tools.ts; the tools themselves in scripts/cage-tools.test.mjs): their keys, their steps
// and what is chosen after. Wrong versions each seen failing here: the keys heard while points are picked; a key
// heard though a command has it, in a field, or while the page is busy; a tool's key swallowed where the part has no
// such tool; a second tool begun while one is at work; the cage that comes back put in place though the Cage changed
// meanwhile; the step left out (no Undo), or two steps for one tool; the old faces left chosen; a crease that also
// kept the guide; Shift+E that only ever creased, never smoothed again. For the review's mends: a cage put in place
// while a handle or the gizmo is held, or an edit is open; "changed meanwhile" said though only the page was busy, or
// over the footer when another shape is selected; a join called new faces; a second press saying nothing.
const toolKey = (key, extra = {}) => fire('keydown', { key: key.at(-1), shiftKey: key.startsWith('Shift+'), ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...extra });
const taken = calls => calls.prevented > 0 && calls.stopped > 0;

test('Shift+E extrudes the chosen faces and I insets them, each one Undo step with its new faces chosen; the keys are left alone where they are not the tools\'', async () => {
  const { cage, editor, log, history } = await cagePage();
  const record = cage().userData.cage, before = JSON.stringify(record), upper = record.verts.flatMap((point, id) => point[1] > 0 ? [id] : []);
  const top = cageOuterFaces(record).findIndex(ids => ids.every(id => upper.includes(id)));
  // Points picked: the keys are no tool's.
  editor.selectPoints([upper[0]]);
  assert.equal(editor.toolsState, null);
  for (const key of ['Shift+E', 'I', 'L']) assert.equal(taken(toolKey(key)), false, `${key} while points are picked`);
  // Faces picked, one chosen.
  fire('keydown', { key: '3' }); editor.select([top]);
  assert.deepEqual(editor.toolsState, { part: 'face', chosen: 1, tools: [{ tool: 'extrude' }, { tool: 'inset' }], working: false });
  // Left alone, for whoever they belong to: a key that is no tool of faces; E without Shift (Scale); with Ctrl, Alt or Meta; a key
  // held down; typed in a field; under a box that holds the page; where a command has the key; while the page is busy or the
  // handles are out of sight.
  const refused = [toolKey('L'), toolKey('E'), toolKey('Shift+L')];
  for (const held of ['ctrlKey', 'metaKey', 'altKey']) refused.push(toolKey('Shift+E', { [held]: true }), toolKey('I', { [held]: true }));
  refused.push(toolKey('I', { repeat: true }), toolKey('I', { target: { closest: selector => selector.includes('input') ? {} : null } }));
  holding = { open: true }; refused.push(toolKey('I')); holding = null;
  keyTaken = true; refused.push(toolKey('I'), toolKey('Shift+E')); keyTaken = false;
  editable = false; refused.push(toolKey('I')); editable = true;
  visible = false; refused.push(toolKey('I')); visible = true;
  assert.deepEqual(refused.map(calls => calls.prevented + calls.stopped), refused.map(() => 0));
  assert.deepEqual([log.asked.length, log.said.length, log.steps], [0, 0, 0]);
  // Shift+E: asked of the helper, by the face's points. While it is at work nothing else is begun.
  assert.equal(taken(toolKey('Shift+E')), true);
  assert.deepEqual([log.asked, log.said], [[{ kind: 'extrude', faces: [cageOuterFaces(record)[top]] }], ['Extrude · Working']]);
  assert.deepEqual([editor.toolsState.working, editor.toolsState.tools.map(tool => tool.refusal)], [true, ['A tool is at work', 'A tool is at work']]);
  assert.equal(log.shown.working, true, 'the row is told');
  assert.equal(taken(toolKey('I')), true, 'the key is the tools\' still');
  assert.equal(log.said.at(-1), 'Inset · Another tool is still at work');
  editor.useTool('extrude'); editor.setCrease(1);
  assert.equal(log.asked.length, 1);
  assert.equal(cage().userData.cage, record, 'nothing is changed until the cage comes back');
  await settle(); await settle();
  // The cage that came back, in one step; its new face chosen, ready to move.
  const extruded = cage().userData.cage;
  assert.deepEqual([extruded.cells.length, extruded.verts.length, log.steps, log.shown.working], [2, 12, 1, false]);
  assert.deepEqual([editor.part, editor.selection.items.length, editor.summary], ['face', 1, '1 face selected']);
  assert.ok(cageOuterFaces(extruded)[editor.selection.items[0]].every(id => id >= 8), 'the cap, of the new points');
  assert.equal(log.said.at(-1), 'Extrude · 1 new face chosen · W moves it · Ctrl+Z undoes');
  // I: the new face inset, its face within chosen.
  assert.equal(taken(toolKey('I')), true);
  assert.deepEqual(log.asked[1], { kind: 'inset', faces: [cageOuterFaces(extruded)[editor.selection.items[0]]], amount: .25 });
  await settle(); await settle();
  const inset = cage().userData.cage;
  assert.ok(inset.cells.length > 2 && inset.verts.length > 12);
  assert.deepEqual([log.steps, editor.selection.items.length, log.said.at(-1)], [2, 1, 'Inset · 1 new face chosen · W moves it · Ctrl+Z undoes']);
  assert.ok(cageOuterFaces(inset)[editor.selection.items[0]].every(id => id >= 12), 'the face within');
  // Undo, twice: the extruded cage, then the box as it was. No third step.
  history.undo();
  assert.equal(JSON.stringify(cage().userData.cage), JSON.stringify(extruded));
  history.undo();
  assert.equal(JSON.stringify(cage().userData.cage), before);
  assert.equal(history.canUndo, false);
  // With none chosen the key is the tool's, and the footer says what it lacks.
  editor.clearSelection();
  assert.equal(taken(toolKey('I')), true);
  assert.deepEqual([log.said.at(-1), log.asked.length], ['Inset: choose one or more faces first', 2]);
});

test('a cage that comes back after the Cage has changed is not put in place, and a refusal is said: a folded cell plainly, the rest in the lab\'s words', async () => {
  let answer;
  const { scene, cage, editor, log, history, viewport } = await cagePage('box', () => new Promise((resolve, reject) => { answer = { resolve, reject }; }));
  const record = cage().userData.cage;
  editor.setPart('face'); editor.select([0]);
  const made = builder.edit(record, { kind: 'extrude', faces: [cageOuterFaces(record)[0]] });
  // The Cage's record changed while the helper worked (an Undo, a Junction blend typed): nothing is done.
  editor.useTool('extrude');
  const changed = { ...record, blend: .5 }; cage().userData.cage = changed;
  answer.resolve(made); await settle();
  assert.equal(cage().userData.cage, changed);
  assert.deepEqual([log.steps, history.canUndo, log.said.at(-1), editor.toolsState.working], [0, false, 'Extrude · The Cage changed meanwhile, so nothing was done · Try again', false]);
  // The page busy when it comes (a command at work): nothing is done either.
  editor.useTool('extrude'); editable = false;
  answer.resolve(made); await settle(); editable = true;
  assert.deepEqual([cage().userData.cage, log.steps], [changed, 0]);
  assert.equal(log.said.at(-1), 'Extrude · The page was busy when the new cage came, so nothing was done · Try again');
  // Refused by the helper: said, the Cage as it was, and the tools free again.
  editor.useTool('inset');
  answer.reject(new Error('This cell would collapse.')); await settle();
  assert.equal(log.said.at(-1), 'Inset · The cage is folded or squeezed flat here, and the tool cannot follow it · Pull its points apart a little, or choose elsewhere');
  editor.useTool('extrude');
  answer.reject(new Error('A cage can have at most 64 cells.')); await settle();
  assert.equal(log.said.at(-1), 'Extrude · A cage can have at most 64 cells.');
  assert.deepEqual([cage().userData.cage, log.steps, editor.toolsState.working, log.asked.length], [changed, 0, false, 4]);
  // A drag begun on a handle when it comes, a gesture of the gizmo's, or an edit open on the page (a slider held): the
  // page is busy, and nothing is done; a step then would close the other edit early.
  const busy = 'Extrude · The page was busy when the new cage came, so nothing was done · Try again';
  const again = builder.edit(changed, { kind: 'extrude', faces: [cageOuterFaces(changed)[0]] });
  editor.update();
  const handle = buttons(viewport).find(button => !button.hidden && button.dataset.cageFace !== undefined);
  editor.useTool('extrude'); handle.onpointerdown(press(handle));
  answer.resolve(again); await settle(); fire('pointerup', { pointerId: 1 });
  assert.deepEqual([log.said.at(-1), cage().userData.cage, log.steps], [busy, changed, 0], 'a handle held');
  editor.select([0]); editor.useTool('extrude'); log.said.push('-'); editor.beginTransform();
  answer.resolve(again); await settle(); editor.cancelTransform(); editor.endTransform();
  assert.deepEqual([log.said.at(-1), cage().userData.cage, log.steps], [busy, changed, 0], 'the gizmo held');
  editor.useTool('extrude'); log.said.push('-'); editingNow = true;
  answer.resolve(again); await settle();
  assert.deepEqual([log.said.at(-1), cage().userData.cage, log.steps], [busy, changed, 0], 'a slider held');
  // With an edit open, a tool is not begun, and a crease is not made.
  editor.useTool('extrude');
  assert.deepEqual([log.said.at(-1), log.asked.length], ['Finish the active operation first', 7]);
  editor.setPart('edge'); editor.select([0]); editor.setCrease(1);
  assert.deepEqual([cage().userData.cage, log.steps], [changed, 0]);
  editingNow = false; editor.setPart('face'); editor.select([0]);
  // Another shape selected when it comes (or this one made anew by Undo): nothing done, and nothing said over the
  // footer's own line.
  editor.useTool('extrude'); log.said.push('the footer\'s own line');
  const mine = scene.objects[0]; scene.objects[0] = newCageMesh(cageForm('curl'), material, 'white');
  answer.resolve(again); await settle();
  assert.deepEqual([log.said.at(-1), mine.userData.cage, scene.objects[0].userData.cage.cells.length, log.steps], ['the footer\'s own line', changed, cageForm('curl').cells.length, 0]);
  scene.objects[0] = mine; editor.select([0]);
  assert.equal(editor.toolsState.working, false);
  // An Extrude that met the cage and was joined to it says so, and calls nothing new.
  editor.useTool('extrude');
  answer.resolve({ ...again, joined: true }); await settle();
  assert.deepEqual([log.said.at(-1), log.steps], ['Extrude · The new cell met the cage and was joined to it · 1 face of the join chosen · Ctrl+Z undoes', 1]);
  history.undo();
  const back = cage().userData.cage; editor.setPart('face'); editor.select([0]);
  editor.useTool('extrude');
  answer.resolve({ ...builder.edit(back, { kind: 'extrude', faces: [cageOuterFaces(back)[0]] }), chosen: [], joined: true }); await settle();
  assert.deepEqual([log.said.at(-1), editor.selection], ['Extrude · The new cell met the cage and was joined to it · Ctrl+Z undoes', null]);
  history.undo();
  // And when it does come to the Cage as asked: in place.
  const last = cage().userData.cage; editor.setPart('face'); editor.select([0]);
  editor.useTool('extrude');
  answer.resolve(builder.edit(last, { kind: 'extrude', faces: [cageOuterFaces(last)[0]] })); await settle();
  assert.deepEqual([cage().userData.cage.cells.length, cage().userData.cage.blend, log.said.at(-1)], [2, .5, 'Extrude · 1 new face chosen · W moves it · Ctrl+Z undoes']);
});

test('Shift+E creases the chosen edges, and smooths them again where all are creased; the box sets a crease between; L cuts a loop across one edge and chooses the ring', async () => {
  const { scene, cage, editor, log, history, viewport } = await cagePage();
  const record = cage().userData.cage, upper = record.verts.flatMap((point, id) => point[1] > 0 ? [id] : []);
  const edges = cageOuterEdges(record), topEdges = edges.flatMap((edge, e) => edge.every(id => upper.includes(id)) ? [e] : []);
  const key = e => [...edges[e]].sort((a, b) => a - b).join('/'), [a, b] = topEdges;
  fire('keydown', { key: '2' });
  assert.deepEqual(editor.toolsState.tools, [{ tool: 'crease', refusal: 'Crease: choose one or more edges first' }, { tool: 'loop', refusal: 'Loop cut cuts across one edge · Choose one edge' }]);
  editor.select([a, b]);
  assert.deepEqual(editor.toolsState, { part: 'edge', chosen: 2, crease: 0, tools: [{ tool: 'crease' }, { tool: 'loop', refusal: 'Loop cut cuts across one edge · Choose one edge' }], working: false });
  // Shift+E: both creased, in one step, with nothing asked of the helper; the record is a new one, its guide dropped.
  cage().userData.cage = { ...record, frozen: { verts: record.verts } };
  const guided = cage().userData.cage;
  assert.equal(taken(toolKey('Shift+E')), true);
  const creased = cage().userData.cage;
  assert.deepEqual([creased.creases[key(a)], creased.creases[key(b)], Object.keys(creased.creases).length, 'frozen' in creased, 'frozen' in guided], [1, 1, Object.keys(record.creases).length + 2, false, true]);
  assert.deepEqual([log.steps, log.asked.length, log.said.at(-1), editor.toolsState.crease], [1, 0, 'Crease · 2 edges at 1', 1]);
  assert.deepEqual(editor.selection.items, [a, b], 'the edges stay chosen');
  // The creased edges are marked where they are drawn: two of the four that face the view.
  cageShown(cage()); await cagesSettled(scene.objects); editor.update();
  const curves = drawn(viewport, 'POLYLINE');
  assert.deepEqual([curves.length, curves.filter(curve => curve.attributes['data-creased'] === 'true').length, curves.filter(curve => curve.attributes['data-creased'] === 'true' && curve.attributes['data-chosen'] === 'true').length], [4, 2, 2]);
  // One let go: the box is asked for a half on the other alone; then the two differ, and Shift+E creases both fully.
  editor.select([a]); editor.setCrease(.5);
  assert.deepEqual([cage().userData.cage.creases[key(a)], cage().userData.cage.creases[key(b)], log.steps, log.said.at(-1)], [.5, 1, 2, 'Crease · 1 edge at 0.5']);
  editor.setCrease(.5);
  assert.equal(log.steps, 2, 'the crease it has is no step');
  editor.select([a, b]);
  assert.equal('crease' in editor.toolsState, false, 'they differ');
  toolKey('Shift+E');
  assert.deepEqual([cage().userData.cage.creases[key(a)], cage().userData.cage.creases[key(b)], log.steps], [1, 1, 3]);
  // All creased: Shift+E smooths them again, written as no crease at all.
  toolKey('Shift+E');
  assert.deepEqual([key(a) in cage().userData.cage.creases, key(b) in cage().userData.cage.creases, log.steps, log.said.at(-1)], [false, false, 4, 'Crease · 2 edges at 0, smooth again']);
  // Each a step: four Undos bring the guided cage back.
  for (let i = 0; i < 4; i++) history.undo();
  assert.deepEqual([JSON.stringify(cage().userData.cage), history.canUndo], [JSON.stringify(guided), false]);
  // L with two chosen says why not; with one, the ring comes back chosen, in one step. (On the box itself: the guide
  // above was a stand-in, which the lab would not read.)
  cage().userData.cage = structuredClone(record);
  editor.setPart('edge'); editor.select([a, b]);
  assert.equal(taken(toolKey('L')), true);
  assert.deepEqual([log.said.at(-1), log.asked.length], ['Loop cut cuts across one edge · Choose one edge', 0]);
  assert.equal(taken(toolKey('I')), false, 'Inset is no tool of edges');
  editor.select([a]);
  const stepsBefore = log.steps;
  assert.equal(taken(toolKey('L')), true);
  assert.deepEqual(log.asked, [{ kind: 'loop', edge: edges[a], at: .5 }]);
  await settle(); await settle();
  const cut = cage().userData.cage, ring = editor.selection.items;
  assert.deepEqual([cut.cells.length, cut.verts.length, log.steps - stepsBefore, editor.part], [2, 12, 1, 'edge']);
  assert.equal(ring.length, 4);
  for (const e of ring) assert.ok(cageOuterEdges(cut)[e].every(id => id >= 8), 'between the new points');
  assert.equal(log.said.at(-1), 'Loop cut · 4 new edges chosen · W moves them · Ctrl+Z undoes');
  assert.deepEqual(editor.toolsState.tools[1], { tool: 'loop', refusal: 'Loop cut cuts across one edge · Choose one edge' }, 'with the ring chosen, Loop cut waits for one edge');
});

// The Slide slider (cage-tools.ts, Slide; the helper's side is in scripts/cage-slide.test.mjs). Wrong versions each
// seen failing here (27 December): a pose drawn from the pose before and not from the record the slide began with; a
// step opened at each move, or never closed; the rails asked for at every move; a slide begun inside an open edit; a
// merge asked for short of the end, or with the wrong side; a merged cage put in place of a Cage that changed while
// it was made; a refused merge leaving the loop squeezed at the end; the slide's poses left at the sharp level. For
// the review's mends (27 December): a slide not counted as a gesture, or counted before its step is open; a handle,
// or 1, 2 and 3, taken under a slide; a slider heard while its merge is made; a merge asked for what is chosen at the
// letting go; a pose left on a Cage that is the slide's no longer; edges chosen among faces; Escape not heard.

/** A Rounded box with a Loop cut across its first edge: the ring's four points are 8 to 11. */
const cutBox = () => builder.edit(cageForm('box'), { kind: 'loop', edge: [...cageOuterEdges(cageForm('box'))[0]], at: .5 }).model;
const railsOf = (record, edges) => Promise.resolve().then(() => builder.edit(record, { kind: 'slide', edges }));
const ringOf = record => cageOuterEdges(record).flatMap((edge, e) => edge.every(id => id >= 8) ? [e] : []);

test('the Slide slider moves the loop through the chosen edge, each pose from where the slide began, in one Undo step with the loop chosen', async () => {
  const { cage, editor, log, history, viewport } = await cagePage(cutBox(), undefined, railsOf);
  const record = cage().userData.cage, before = JSON.stringify(record), edges = cageOuterEdges(record), ring = ringOf(record);
  assert.equal(ring.length, 4);
  // Points picked: no slider, and nothing slid.
  editor.slideTo(40);
  assert.deepEqual([log.slides.length, log.said.length, editor.toolsState], [0, 0, null]);
  // Edges picked, none chosen: off, and said so.
  fire('keydown', { key: '2' });
  assert.deepEqual(editor.toolsState.slide, { refusal: 'Slide: choose an edge first', sliding: false });
  editor.slideTo(40);
  assert.deepEqual([log.slides.length, log.said.at(-1)], [0, 'Slide: choose an edge first']);
  editor.select([ring[0]]);
  assert.deepEqual(editor.toolsState.slide, { sliding: false });
  // Not while the page is busy, nor inside an edit that is open.
  editable = false; editor.slideTo(40); editable = true;
  editingNow = true; editor.slideTo(40); editingNow = false;
  assert.deepEqual([log.slides.length, log.said.slice(-2), log.starts], [0, ['Finish the active operation first', 'Finish the active operation first'], 0]);
  // The first move asks the helper for the rails, once; meanwhile nothing else is begun, and the newest stand counts.
  editor.slideTo(30);
  assert.deepEqual([log.slides, log.said.at(-1), log.starts], [[[edges[ring[0]]]], 'Slide · Working', 0]);
  assert.deepEqual([editor.toolsState.slide, editor.toolsState.tools.map(tool => tool.refusal), log.shown.slide], [{ sliding: true }, ['A tool is at work', 'A tool is at work'], { sliding: true }]);
  editor.slideTo(60);
  toolKey('L'); editor.setCrease(1);
  assert.deepEqual([cage().userData.cage, log.said.at(-1), log.asked.length, log.steps], [record, 'Loop cut · Another tool is still at work', 0, 0]);
  assert.equal(editor.interacting, false, 'no step is open until the rails have come');
  await settle(); await settle();
  assert.equal(editor.interacting, true, 'an open slide is a gesture to the page');
  const { rails } = await railsOf(record, [edges[ring[0]]]);
  assert.deepEqual([log.starts, log.ends, log.slides.length], [1, 0, 1]);
  assert.deepEqual(cage().userData.cage.verts, cageSlid(record, rails, 60).verts);
  assert.deepEqual([[...editor.selection.items].sort((a, b) => a - b), cageDragging(cage())], [ring, true], 'the whole loop is chosen, and its poses are a drag\'s');
  assert.match(log.said.at(-1), /^Slide · \+60% of the way to the next loop/);
  // (The slide moves no handle: the gizmo's own pass over the targets, should the page make one, leaves its pose alone.)
  editor.applyTransforms();
  assert.deepEqual(cage().userData.cage.verts, cageSlid(record, rails, 60).verts);
  // Under a slide nothing else is begun: 1, 2 and 3 are not taken, and a handle pressed and dragged moves nothing.
  fire('keydown', { key: '3' });
  const other = buttons(viewport).find(button => !button.hidden && button.dataset.cageEdge !== undefined && !ring.includes(Number(button.dataset.cageEdge)));
  other.onpointerdown(press(other));
  fire('pointermove', { pointerId: 1, clientX: parseFloat(other.style.left) + 30, clientY: parseFloat(other.style.top) });
  fire('pointerup', { pointerId: 1 });
  assert.deepEqual([editor.part, [...editor.selection.items].sort((a, b) => a - b), log.starts, cage().userData.cage.verts], ['edge', ring, 1, cageSlid(record, rails, 60).verts]);
  // Each further move: a pose from the record the slide began with, with nothing more asked.
  editor.slideTo(-40);
  assert.deepEqual(cage().userData.cage.verts, cageSlid(record, rails, -40).verts);
  assert.match(log.said.at(-1), /^Slide · -40% of the way/);
  // At an end the pose stops short, and the footer says what letting go does there.
  editor.slideTo(100);
  assert.deepEqual([cage().userData.cage.verts, log.said.at(-1)], [cageSlid(record, rails, 95).verts, 'Slide · Let go here to merge the loop into the one it has reached']);
  // Let go short of an end: the loop stays there. One step, nothing asked of the helper but the rails.
  editor.slideTo(-40); editor.slideTo(-40, true);
  assert.deepEqual([log.starts, log.ends, log.slides.length, log.asked.length, cageDragging(cage()), editor.toolsState.slide, editor.interacting], [1, 1, 1, 0, false, { sliding: false }, false]);
  assert.deepEqual([cage().userData.cage.verts, log.said.at(-1)], [cageSlid(record, rails, -40).verts, 'Slide · 4 edges slid -40% of the way to the next loop · Ctrl+Z undoes']);
  assert.deepEqual(['frozen' in cage().userData.cage, cage().userData.cage.freeform], [false, true]);
  history.undo();
  assert.deepEqual([JSON.stringify(cage().userData.cage), history.canUndo], [before, false]);
  // Let go at the middle again, or Escape during a slide: the loop is back where it was, with no step, the loop still chosen.
  for (const back of [page => page.editor.slideTo(0, true), () => fire('keydown', { key: 'Escape', target: { closest: selector => selector.includes('input') ? {} : null } })]) {
    const page = await cagePage(cutBox(), undefined, railsOf), start = page.cage().userData.cage;
    fire('keydown', { key: '2' }); page.editor.select([ringOf(start)[0]]);
    page.editor.slideTo(70);
    await settle(); await settle();
    assert.notEqual(page.cage().userData.cage, start);
    back(page);
    assert.deepEqual([page.cage().userData.cage, page.log.starts, page.log.ends, page.history.canUndo, page.editor.toolsState.slide, page.editor.selection.items.length, page.editor.interacting],
      [start, 1, 1, false, { sliding: false }, 4, false]);
    assert.equal(page.log.said.at(-1), 'Slide · The loop is back where it was');
  }
});

test('a slider let go before the rails came still slides; a plan refused, or a Cage changed meanwhile, does nothing and says so', async () => {
  const first = await cagePage(cutBox(), undefined, railsOf);
  let record = first.cage().userData.cage;
  fire('keydown', { key: '2' }); first.editor.select([ringOf(record)[0]]);
  first.editor.slideTo(50, true);
  assert.deepEqual([first.log.starts, first.cage().userData.cage], [0, record]);
  await settle(); await settle();
  const { rails } = await railsOf(record, [cageOuterEdges(record)[ringOf(record)[0]]]);
  assert.deepEqual([first.log.starts, first.log.ends, first.log.said.at(-1)], [1, 1, 'Slide · 4 edges slid +50% of the way to the next loop · Ctrl+Z undoes']);
  assert.deepEqual(first.cage().userData.cage.verts, cageSlid(record, rails, 50).verts);
  // The helper refuses the plan: a folded cell said plainly, no step.
  const second = await cagePage(cutBox(), undefined, () => Promise.reject(new Error('This cell would collapse.')));
  record = second.cage().userData.cage;
  second.editor.setPart('edge'); second.editor.select([ringOf(record)[0]]);
  second.editor.slideTo(50);
  await settle(); await settle();
  assert.deepEqual([second.log.starts, second.cage().userData.cage, second.editor.toolsState.slide], [0, record, { sliding: false }]);
  assert.match(second.log.said.at(-1), /^Slide · The cage is folded or squeezed flat here/);
  // The Cage changed before the rails came, or the page became busy: nothing is done.
  // (Or faces were picked meanwhile: the loop's numbers are edges', and are not chosen among the faces.)
  for (const meanwhile of [page => { page.cage().userData.cage = { ...page.cage().userData.cage }; }, () => { editable = false; }, () => { editingNow = true; }, page => page.editor.setPart('face')]) {
    const page = await cagePage(cutBox(), undefined, railsOf);
    record = page.cage().userData.cage;
    page.editor.setPart('edge'); page.editor.select([ringOf(record)[0]]);
    page.editor.slideTo(50);
    meanwhile(page);
    const held = page.cage().userData.cage;
    await settle(); await settle();
    editable = true; editingNow = false;
    assert.deepEqual([page.log.starts, page.cage().userData.cage, page.editor.toolsState?.slide ?? { sliding: false }, page.editor.selection?.items ?? []], [0, held, { sliding: false }, page.editor.part === 'face' ? [] : [ringOf(record)[0]]]);
    assert.equal(page.log.said.at(-1), 'Slide · The Cage changed or the page was busy meanwhile, so nothing was done · Try again');
    // (And the slider works again.)
    page.editor.setPart('edge'); page.editor.select([ringOf(record)[0]]);
    page.editor.slideTo(20);
    assert.equal(page.log.slides.length, 2);
  }
});

test('let go at either end, the slid loop is merged into the one it reached, in the slide\'s own Undo step; a merge refused puts the loop back', async () => {
  for (const [end, side] of [[100, 1], [-97, -1]]) {
    const { cage, editor, log, history } = await cagePage(cutBox(), undefined, railsOf);
    const record = cage().userData.cage, before = JSON.stringify(record), ring = ringOf(record);
    fire('keydown', { key: '2' }); editor.select([ring[1]]);
    editor.slideTo(end / 2);
    await settle(); await settle();
    // Short of the end nothing is merged; at it, the helper is asked, with the loop and the side, the step still open.
    // (The loop the helper planned for is what is merged, whatever is chosen by then: here an edge of the box's own.)
    const planned = [...editor.selection.items].map(item => [...cageOuterEdges(record)[item]].sort((a, b) => a - b).join('/')).sort();
    editor.select([cageOuterEdges(record).findIndex(edge => edge.every(id => id < 8))]);
    editor.slideTo(end); editor.slideTo(end, true);
    assert.deepEqual([log.asked.length, log.asked[0].kind, log.asked[0].side, log.asked[0].edges.map(edge => [...edge].sort((a, b) => a - b).join('/')).sort(), log.ends], [1, 'merge', side, planned, 0]);
    assert.deepEqual([log.said.at(-1), editor.toolsState.working, editor.toolsState.slide], ['Slide · Merging the loop into the one it has reached', true, { sliding: true, refusal: 'A tool is at work' }]);
    // While the merge is made the slider is deaf: a move draws nothing and says nothing, and a letting go short of
    // the end neither drops the merge nor asks a second.
    const posed = cage().userData.cage, said = log.said.length;
    editor.slideTo(10); editor.slideTo(10, true); editor.slideTo(end, true);
    assert.deepEqual([log.asked.length, cage().userData.cage, log.said.length, log.ends], [1, posed, said, 0]);
    await settle(); await settle();
    const merged = cage().userData.cage;
    assert.deepEqual([merged.verts.length, merged.cells.length, log.starts, log.ends, editor.toolsState.working, editor.toolsState.slide], [8, 1, 1, 1, false, { sliding: false }]);
    assert.deepEqual([editor.selection.items.length, log.said.at(-1)], [4, 'Slide · The loop was merged into the one it reached: 4 points fewer, the form as it was · Ctrl+Z undoes']);
    // One step for the slide and its merge: Undo brings the cut box back, Redo the merged one.
    history.undo();
    assert.deepEqual([JSON.stringify(cage().userData.cage), history.canUndo], [before, false]);
    history.redo();
    assert.equal(cage().userData.cage.verts.length, 8);
  }
  // A plain box's edge is no loop: it slides, and at the end its merge is refused and it is put back, with no step.
  const { cage, editor, log, history } = await cagePage('box', undefined, railsOf);
  const record = cage().userData.cage;
  fire('keydown', { key: '2' }); editor.select([0]);
  editor.slideTo(-100);
  await settle(); await settle();
  assert.notEqual(cage().userData.cage, record);
  editor.slideTo(-100, true);
  await settle(); await settle();
  assert.deepEqual([cage().userData.cage, log.starts, log.ends, history.canUndo], [record, 1, 1, false]);
  assert.equal(log.said.at(-1), 'Slide · Only a whole loop can be merged with the next · This one stops part way round the cage · The loop is back where it was');
  // A Cage that changed while its merge was made keeps what it has: the merged cage is not put in its place.
  const late = await cagePage(cutBox(), undefined, railsOf);
  const cut = late.cage().userData.cage;
  late.editor.setPart('edge'); late.editor.select([ringOf(cut)[0]]);
  late.editor.slideTo(100);
  await settle(); await settle();
  late.editor.slideTo(100, true);
  const other = { ...late.cage().userData.cage };
  late.cage().userData.cage = other;
  await settle(); await settle();
  assert.deepEqual([late.cage().userData.cage, late.log.ends, late.editor.toolsState.slide, late.editor.toolsState.working], [other, 1, { sliding: false }, false]);
  // A Cage that is the slide's no longer when its merge comes (faces picked meanwhile; another shape selected, on the
  // page) but still shows the slide's pose is put back as it was before the slide, with no step: not left squeezed.
  const left = await cagePage(cutBox(), undefined, railsOf), began = left.cage().userData.cage;
  left.editor.setPart('edge'); left.editor.select([ringOf(began)[0]]);
  left.editor.slideTo(-100);
  await settle(); await settle();
  left.editor.slideTo(-100, true);
  left.editor.setPart('face');
  await settle(); await settle();
  assert.deepEqual([left.cage().userData.cage, left.log.ends, left.history.canUndo, left.editor.interacting], [began, 1, false, false]);
});

// Soft selection (src/cage-soft.ts, docs/soft-selection.md, stage 1: the transform tool). For the review's mends
// (27 December) these too: a carried point turned the straight way, in its handle or in its control point; Paint's
// weights given the share of the angle; weights measured again under a gesture, at every frame, on a new record
// only or a new grid only, or without the gizmo told; a repeat of B taken for a new press; B taken with a modifier
// held or under a box, or switching under a box at its release; a reach drag not ended by a move with no button, a
// pointer taken away or B let go, or begun by another button or finger, or leaving the view unable to turn; Points
// on surface switched with the old weights kept; the Inspector's row not told while nothing is chosen. Wrong versions each seen
// failing here (27 December): the carried points counted as chosen (in what Undo keeps, in what Box and Paint add
// to, in the palette's count); weights measured between control points and not the places shown; a drag that moves
// the carried points whole, or not at all; weights not measured again after a move; pinned points carried; B taken
// in a field; B's drag also switching soft selection off as the key is let go; a reach dragged that the gizmo is
// never told of, or measured from the last move and not from where the drag began; any pointer dragging the reach,
// or a press outside the view beginning it; B standing aside for a command that has the key elsewhere, or working
// while nothing may be edited; the Inspector's name counting all that move; an edge's reach measured from its ends alone.
const { softWeight, softPoints, softCore, distanceToStretch, SOFT_REACH_SHARE } = await load('cage-soft');
const softKey = (type, extra = {}) => fire(type, { key: 'b', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...extra });
const tapB = () => { const down = softKey('keydown'); softKey('keyup'); return down; };

test('B switches soft selection: the points within the reach of what is chosen are carried along by their weights, a drag moves them so in one Undo step, and the weights are then measured afresh', async () => {
  const { cage, editor, dot, shown, log, history } = await cagePage('curl');
  const record = cage().userData.cage, id = shown()[0];
  editor.select([id]);
  assert.deepEqual([editor.soft, editor.targets.length], [{ on: false, reach: 0, curve: 'smooth', field: true, carried: 0 }, 1]);
  // B, though a command has the key elsewhere (the Mood Board's): while a Cage's points show it is theirs.
  keyTaken = true;
  assert.equal(taken(tapB()), true);
  keyTaken = false;
  const box = new THREE.Box3(); record.verts.forEach((_, i) => box.expandByPoint(cagePointWorld(cage(), record, i)));
  const size = box.getSize(new THREE.Vector3()), reach = SOFT_REACH_SHARE * Math.max(size.x, size.y, size.z);
  assert.ok(editor.soft.on && Math.abs(editor.soft.reach - reach) < 1e-9 && editor.soft.carried > 3, JSON.stringify(editor.soft));
  assert.match(log.said.at(-1), /^Soft selection · Reach [\d.]+ mm · \d+ more points move with what is chosen/);
  // The targets: the chosen point first, then those carried, each marked and weighed by its distance from the chosen
  // point's place (the places the handles show at), by the Smooth curve.
  const weighed = () => { const [first, ...rest] = editor.targets; return rest.map(point => [point.userData.cagePoint, point.userData.selectionWeight, softWeight(point.position.distanceTo(first.position), editor.soft.reach, editor.soft.curve)]); };
  const targets = editor.targets, carried = targets.slice(1);
  assert.deepEqual([targets.length, targets[0].userData.cagePoint, targets[0].userData.selectionSoft, carried.every(point => point.userData.selectionSoft === true)], [1 + editor.soft.carried, id, undefined, true]);
  for (const [, weight, expected] of weighed()) assert.ok(weight > 0 && weight < 1 && Math.abs(weight - expected) < 1e-9, `${weight} against ${expected}`);
  // (Not measured between the control points, which lie off the surface.)
  assert.ok(carried.some(point => Math.abs(point.userData.selectionWeight - softWeight(cagePointWorld(cage(), record, point.userData.cagePoint).distanceTo(cagePointWorld(cage(), record, id)), reach)) > .01));
  // What is chosen is still the one point: to Box and Paint, to Undo, to the palette and to the Inspector's name.
  assert.deepEqual(editor.chosen, [{ id: String(id), weight: 1 }]);
  assert.deepEqual([editor.selection.indices, editor.selection.weights], [[id], [1]]);
  assert.equal(editor.summary, `1 point selected · soft: ${carried.length} more points move with it`);
  assert.deepEqual(targets[0].userData.cageChosen, { part: 'point', count: 1 });
  // Their handles are tinted by their weights, and are not shown as chosen.
  const one = carried.find(point => !dot(point.userData.cagePoint).hidden) ?? carried[0], handle = dot(one.userData.cagePoint);
  assert.deepEqual([handle.dataset.soft, handle.getAttribute?.('aria-pressed') ?? handle.attributes['aria-pressed'], Number(handle.style.getPropertyValue?.('--selection-weight') ?? handle.style['--selection-weight'])],
    ['true', 'false', one.userData.selectionWeight]);
  assert.equal(dot(id).dataset.soft, 'false');
  // A drag of the chosen point: each carried point goes its weight's share of the way, the rest stay.
  const weights = new Map(carried.map(point => [point.userData.cagePoint, point.userData.selectionWeight]));
  const from = press(dot(id));
  dot(id).onpointerdown(from);
  fire('pointermove', { pointerId: 1, clientX: from.clientX + 30, clientY: from.clientY });
  await settle();
  fire('pointerup', { pointerId: 1, clientX: from.clientX + 30, clientY: from.clientY });
  const after = cage().userData.cage, move = i => cagePointWorld(cage(), after, i).sub(cagePointWorld(cage(), record, i));
  const whole = move(id);
  assert.ok(whole.length() > 1);
  record.verts.forEach((_, i) => {
    if (i === id) return;
    const share = weights.get(i);
    if (share === undefined) assert.equal(after.verts[i], record.verts[i], `point ${i} stays`);
    else assert.ok(move(i).distanceTo(whole.clone().multiplyScalar(share)) < 1e-9, `point ${i} by ${share}`);
  });
  assert.deepEqual([log.starts, log.ends, history.canUndo], [1, 1, true]);
  // Once the new form has come, the weights go by the new places.
  // (A frame before the settled form has come: the record is another, and the gizmo is told once. Then the grid alone
  // is another, and it is told once more: a frame at rest after it measures nothing.)
  const released = log.chosen, drawn = cageBuilt(cage());
  editor.update(); editor.update();
  assert.equal(log.chosen, released + 1, 'a new record');
  assert.deepEqual(await cagesSettled([cage()]), []);
  assert.ok(cageBuilt(cage()) !== drawn, 'the settled form is another grid');
  const told = log.chosen;
  editor.update();
  editor.update(); editor.update();
  assert.equal(log.chosen, told + 1);
  const again = weighed();
  assert.ok(again.length > 0 && again.some(([i, weight]) => Math.abs(weight - (weights.get(i) ?? 0)) > 1e-6), 'measured afresh');
  for (const [, weight, expected] of again) assert.ok(Math.abs(weight - expected) < 1e-9);
  assert.deepEqual(editor.chosen, [{ id: String(id), weight: 1 }]);
  history.undo();
  assert.deepEqual([JSON.stringify(cage().userData.cage) === JSON.stringify(record), history.canUndo], [true, false]);
  // B again: off, and only what is chosen moves.
  editor.select([id]);
  tapB();
  assert.deepEqual([editor.soft.on, editor.soft.carried, editor.targets.length, log.said.at(-1)], [false, 0, 1, 'Soft selection off · Only what is chosen moves']);
  assert.equal(editor.summary, '1 point selected');
});

test('B held and dragged in the view sets the reach, the gizmo told when it is let go; the Inspector sets reach and curve; B is left alone in a field', async () => {
  const { cage, editor, shown, log, canvas, viewport } = await cagePage('curl');
  // With nothing chosen yet, B still switches it, the Inspector's row is told, and the footer says what to do.
  tapB();
  assert.deepEqual([editor.soft.on, log.soft?.on, log.soft?.carried, editor.targets.length], [true, true, 0, 0]);
  assert.match(log.said.at(-1), /^Soft selection · Reach [\d.]+ mm · Choose points, edges or faces: those near them will move too/);
  tapB();
  assert.deepEqual([editor.soft.on, log.soft.on], [false, false]);
  const id = shown()[0];
  editor.select([id]);
  editor.setSoft({ on: true, reach: 20 });
  const narrow = editor.soft.carried, told = log.chosen;
  // B down, the pointer pressed in the view and dragged to the right: the reach grows by what the hand travels.
  softKey('keydown');
  const down = fire('pointerdown', { target: canvas, pointerId: 7, clientX: 300, clientY: 200 });
  assert.deepEqual([taken(down), log.navigation], [true, false], 'the view does not turn');
  // (The key repeats while it is held: that is no new press, and the drag is still a drag when B is let go.)
  assert.equal(taken(softKey('keydown', { repeat: true })), true);
  const moved = fire('pointermove', { pointerId: 7, clientX: 400, clientY: 200 });
  assert.ok(taken(moved) && editor.soft.reach > 20 && editor.soft.carried >= narrow, JSON.stringify(editor.soft));
  const wide = editor.soft.reach;
  assert.match(log.said.at(-1), /^Soft selection · Reach [\d.]+ mm · \d+ more points? within it$/);
  assert.equal(log.chosen, told, 'the gizmo is not told at every move');
  fire('pointermove', { pointerId: 7, clientX: 350, clientY: 200 });
  assert.ok(editor.soft.reach < wide && editor.soft.reach > 20, 'from where the drag began, not from the last move');
  assert.ok(Math.abs((wide - 20) - 2 * (editor.soft.reach - 20)) < 1e-9, 'by the pixels travelled');
  // Another pointer is not the drag's.
  const at = editor.soft.reach;
  fire('pointermove', { pointerId: 9, clientX: 900, clientY: 200 });
  assert.equal(editor.soft.reach, at);
  fire('pointerup', { pointerId: 7, clientX: 350, clientY: 200 });
  assert.deepEqual([log.chosen, log.navigation, log.soft.reach], [told + 1, true, editor.soft.reach], 'told once, as the pointer is let go; the view turns again; the row has the reach');
  softKey('keyup');
  assert.equal(editor.soft.on, true, 'a drag is no tap: soft selection stays on');
  assert.equal(editor.targets.length, 1 + editor.soft.carried);
  // With soft selection off, B's drag switches it on.
  editor.setSoft({ on: false });
  softKey('keydown'); fire('pointerdown', { target: canvas, pointerId: 7, clientX: 300, clientY: 200 }); fire('pointerup', { pointerId: 7 }); softKey('keyup');
  assert.equal(editor.soft.on, true);
  // A press that is not in the view (the Inspector, say) is left alone.
  softKey('keydown');
  assert.equal(taken(fire('pointerdown', { target: { closest: () => null }, pointerId: 7, clientX: 300, clientY: 200 })), false);
  softKey('keyup');
  assert.equal(editor.soft.on, false, 'a tap after all');
  // The reach drag ends where its button was let go unheard (a move with none held), where its pointer is taken away,
  // and where B is let go first; and it is begun by the first button of the first pointer only, and by a press on a
  // handle as on the view.
  const ends = [() => fire('pointermove', { pointerId: 7, clientX: 380, clientY: 200, buttons: 0 }), () => fire('pointercancel', { pointerId: 7 }), () => softKey('keyup')];
  for (const end of ends) {
    editor.setSoft({ on: true, reach: 20 });
    softKey('keydown'); fire('pointerdown', { target: viewport.children.find(child => child !== canvas) ?? canvas, pointerId: 7, clientX: 300, clientY: 200 });
    fire('pointermove', { pointerId: 7, clientX: 340, clientY: 200, buttons: 1 });
    const set = editor.soft.reach;
    assert.ok(set > 20 && log.navigation === false);
    end();
    fire('pointermove', { pointerId: 7, clientX: 500, clientY: 200, buttons: 1 });
    assert.deepEqual([editor.soft.reach, log.navigation], [set, true]);
    softKey('keyup');
    assert.equal(editor.soft.on, true);
  }
  for (const other of [{ button: 2 }, { isPrimary: false }]) {
    softKey('keydown');
    assert.equal(taken(fire('pointerdown', { target: canvas, pointerId: 7, clientX: 300, clientY: 200, ...other })), false);
    softKey('keyup');
    editor.setSoft({ on: true });
  }
  // With Ctrl, Alt, Meta or Shift held, B is another key; under a box that holds the page it is the box's, and a box
  // that opens during the press keeps soft selection as it was when B is let go.
  for (const held of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) assert.equal(taken(softKey('keydown', { [held]: true })), false, held);
  softKey('keyup');
  assert.equal(editor.soft.on, true);
  holding = { open: true };
  assert.equal(taken(softKey('keydown')), false);
  softKey('keyup');
  holding = null;
  softKey('keydown'); holding = { open: true }; softKey('keyup'); holding = null;
  assert.equal(editor.soft.on, true, 'nothing switched under a box');
  // The Inspector's row: reach and curve.
  editor.setSoft({ on: true, reach: 15, curve: 'linear' });
  const first = editor.targets[0], linear = editor.targets.slice(1).map(point => [point.userData.selectionWeight, softWeight(point.position.distanceTo(first.position), 15, 'linear')]);
  assert.ok(linear.length > 0 && linear.every(([weight, expected]) => Math.abs(weight - expected) < 1e-9));
  assert.equal(editor.setSoft({ reach: 15 }), false, 'nothing changed');
  // B typed in a field is the field's; and while nothing may be edited it is left alone.
  assert.equal(taken(softKey('keydown', { target: { closest: selector => selector.includes('input') ? {} : null } })), false);
  softKey('keyup');
  assert.equal(editor.soft.on, true);
  editable = false;
  assert.equal(taken(softKey('keydown')), false);
  softKey('keyup');
  editable = true;
  assert.equal(editor.soft.on, true);
});

test('soft selection from edges and faces is measured from their own stretches; pinned points are never carried', async () => {
  const { cage, editor } = await cagePage('horns');
  const record = cage().userData.cage, pins = new Set((record.pins ?? []).map(Number));
  assert.ok(pins.size > 0);
  editor.setPart('edge');
  // An edge that touches no pinned point, with a reach that takes in the whole cage.
  const edges = cageOuterEdges(record), edge = edges.findIndex(ids => ids.every(i => !pins.has(i)));
  editor.select([edge]);
  editor.setSoft({ on: true, reach: 10_000 });
  const targets = editor.targets, firm = targets.filter(point => !point.userData.selectionSoft), carried = targets.filter(point => point.userData.selectionSoft);
  assert.deepEqual(firm.map(point => point.userData.cagePoint).sort((a, b) => a - b), [...edges[edge]].sort((a, b) => a - b));
  assert.equal(carried.length, record.verts.length - 2 - pins.size, 'every point but the edge\'s own and the pinned');
  assert.ok(carried.every(point => !pins.has(point.userData.cagePoint)));
  assert.deepEqual(firm[0].userData.cageChosen, { part: 'edge', count: 1 });
  assert.match(editor.summary, /^1 edge selected · soft: \d+ more points move with it$/);
  // A smaller reach: each carried point's weight is by its distance from the edge's stretch, not from its ends.
  editor.setSoft({ reach: 30, curve: 'linear' });
  const [a, b] = editor.targets.filter(point => !point.userData.selectionSoft).map(point => point.position.toArray());
  let beside = 0;
  for (const point of editor.targets.filter(point => point.userData.selectionSoft)) {
    const at = point.position.toArray(), expected = softWeight(distanceToStretch(at, a, b), 30, 'linear');
    assert.ok(Math.abs(point.userData.selectionWeight - expected) < 1e-9);
    if (softWeight(Math.min(Math.hypot(at[0] - a[0], at[1] - a[1], at[2] - a[2]), Math.hypot(at[0] - b[0], at[1] - b[1], at[2] - b[2])), 30, 'linear') < expected - 1e-6) beside++;
  }
  assert.ok(beside > 0, 'some point lies nearer the edge\'s middle than either of its ends');
  // Faces: the points of a chosen face move whole, and the rest go by the face's stretches.
  editor.setPart('face');
  const faces = cageOuterFaces(record), face = faces.findIndex(ids => ids.every(i => !pins.has(i)));
  editor.select([face]);
  const whole = editor.targets.filter(point => !point.userData.selectionSoft).map(point => point.userData.cagePoint);
  assert.deepEqual([...whole].sort((x, y) => x - y), [...faces[face]].sort((x, y) => x - y));
  assert.ok(editor.soft.on && editor.soft.carried > 0, 'soft selection stays on from part to part');
});

test('the gizmo turns each carried point by its share of the angle, about what is chosen, and scales it by its share; the weights hold through a gesture and follow Points on surface', async () => {
  const { cage, editor, shown, log } = await cagePage('curl');
  const record = cage().userData.cage, id = shown()[0];
  editor.select([id]);
  editor.setSoft({ on: true, reach: 30 });
  const targets = editor.targets, carried = targets.slice(1), pivot = targets[0].position.clone();
  assert.ok(carried.length > 2 && carried.some(point => point.userData.selectionWeight > .2 && point.userData.selectionWeight < .8));
  const world = (model, i) => cagePointWorld(cage(), model, i);
  const about = (matrix) => new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z).multiply(matrix).multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
  const gesture = delta => {
    cage().userData.cage = record; editor.update();
    const now = editor.targets;
    editor.beginTransform();
    for (const target of now) applyWeightedTransform(captureTransform(target), delta);
    // (A frame during the gesture measures nothing again: the targets the gesture began with are the ones it moves.)
    editor.update();
    assert.equal(editor.targets, now, 'the same targets through the gesture');
    editor.applyTransforms();
    const moved = cage().userData.cage;
    editor.endTransform();
    return { moved, weights: new Map(now.map(target => [target.userData.cagePoint, target.userData.selectionWeight])), places: new Map(now.map(target => [target.userData.cagePoint, target.position.clone()])) };
  };
  // A quarter turn about the world's y through the chosen point's place.
  const axis = new THREE.Vector3(0, 1, 0), angle = Math.PI / 2, fromAxis = at => at.clone().sub(pivot).projectOnPlane(axis).length();
  const before = new Map(targets.map(target => [target.userData.cagePoint, target.position.clone()]));
  const turned = gesture(about(new THREE.Matrix4().makeRotationAxis(axis, angle)));
  let judged = 0;
  for (const [i, weight] of turned.weights) {
    const share = about(new THREE.Matrix4().makeRotationAxis(axis, angle * weight));
    // The handle: its share of the angle about the pivot, as far from the axis as it was.
    const place = turned.places.get(i), was = before.get(i);
    assert.ok(place.distanceTo(was.clone().applyMatrix4(share)) < 1e-9, `handle ${i} at ${weight}`);
    assert.ok(Math.abs(fromAxis(place) - fromAxis(was)) < 1e-9, `handle ${i} keeps its distance from the axis`);
    // Its control point likewise.
    assert.ok(world(turned.moved, i).distanceTo(world(record, i).applyMatrix4(share)) < 1e-9, `point ${i} at ${weight}`);
    if (weight > .2 && weight < .8 && fromAxis(was) > 1) judged++;
  }
  assert.ok(judged > 0, 'some carried point at a middling weight, off the axis');
  // One gesture turned on, frame by frame, past a half turn to a whole one: each carried point goes its share of the
  // angle the hand has come to, its handle and its control point alike. It never leaps across the axis as the gizmo
  // passes a half turn, and at a whole turn, where the gizmo's own change is none, it stands at its share of one.
  {
    cage().userData.cage = record; editor.update();
    const now = editor.targets, starts = now.map(target => captureTransform(target)), was = new Map(now.map(target => [target.userData.cagePoint, target.position.clone()]));
    const weights = new Map(now.map(target => [target.userData.cagePoint, target.userData.selectionWeight]));
    editor.beginTransform();
    for (const degrees of [40, 80, 120, 160, 200, 240, 280, 320, 360]) {
      const turn = degrees * Math.PI / 180, delta = degrees === 360 ? new THREE.Matrix4() : about(new THREE.Matrix4().makeRotationAxis(axis, turn));
      for (const start of starts) applyWeightedTransform(start, delta);
      editor.applyTransforms();
      for (const [i, weight] of weights) {
        const share = about(new THREE.Matrix4().makeRotationAxis(axis, turn * weight));
        assert.ok(now.find(target => target.userData.cagePoint === i).position.distanceTo(was.get(i).clone().applyMatrix4(share)) < 1e-6, `handle ${i} at ${weight}, ${degrees} degrees`);
        assert.ok(world(cage().userData.cage, i).distanceTo(world(record, i).applyMatrix4(share)) < 1e-6, `point ${i} at ${weight}, ${degrees} degrees`);
      }
    }
    editor.cancelTransform(); editor.endTransform();
  }
  // Scaled by 2 about the pivot: each goes its weight's share of the straight way out.
  const scaled = gesture(about(new THREE.Matrix4().makeScale(2, 2, 2)));
  for (const [i, weight] of scaled.weights) {
    const was = world(record, i), whole = was.clone().applyMatrix4(about(new THREE.Matrix4().makeScale(2, 2, 2)));
    assert.ok(world(scaled.moved, i).distanceTo(was.clone().lerp(whole, weight)) < 1e-9, `point ${i} scaled at ${weight}`);
  }
  // Paint's own weights (a chosen point at half strength, soft selection off) still go the straight way in a turn.
  cage().userData.cage = record; editor.setSoft({ on: false }); editor.update();
  const other = shown().find(each => each !== id);
  editor.select([id, other], [1, .5]);
  const painted = editor.targets.find(target => target.userData.cagePoint === other), from = painted.position.clone();
  const centre = editor.targets[0].position.clone().lerp(from, 1 / 3), half = new THREE.Matrix4().makeTranslation(centre.x, centre.y, centre.z)
    .multiply(new THREE.Matrix4().makeRotationAxis(axis, angle)).multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
  editor.beginTransform();
  for (const target of editor.targets) applyWeightedTransform(captureTransform(target), half);
  assert.ok(painted.position.distanceTo(from.clone().lerp(from.clone().applyMatrix4(half), .5)) < 1e-9, 'Paint\'s weight: the straight way');
  editor.cancelTransform(); editor.endTransform();
  // Points on surface switched: the weights are measured again between the places then shown.
  cage().userData.cage = record; editor.update();
  editor.select([id]);
  editor.setSoft({ on: true, reach: 30 });
  const onSurface = new Map(editor.targets.slice(1).map(target => [target.userData.cagePoint, target.userData.selectionWeight]));
  editor.setOnSurface(false);
  const first = editor.targets[0], off = editor.targets.slice(1);
  assert.ok(first.position.distanceTo(world(record, id)) < 1e-9, 'at its control point');
  for (const target of off) assert.ok(Math.abs(target.userData.selectionWeight - softWeight(target.position.distanceTo(first.position), 30)) < 1e-9);
  assert.ok(off.some(target => Math.abs(target.userData.selectionWeight - (onSurface.get(target.userData.cagePoint) ?? 0)) > 1e-3) || off.length !== onSurface.size, 'measured afresh');
  editor.setOnSurface(true);
  // Measured again when the record alone is another (an Undo, a tool); the grid alone is in the first of these tests.
  editor.update();
  const told = log.chosen;
  cage().userData.cage = { ...cage().userData.cage };
  editor.update();
  assert.equal(log.chosen, told + 1, 'a new record');
});

// The gradient on the clay (src/soft-tint.ts). Wrong versions each seen to fail this test: nothing told at a frame, or
// none while the handles are hidden; no frame asked of the page, or one at every frame; hidden handles keeping the
// tint; the falloff told as Smooth; the overlay not told how the display had it; a stretch left where it was chosen
// through a move; a stretch's weight not its own (every one told whole); the reach as it first was; a side two
// faces share told twice, at the lighter weight, or counted once only when both run it the same way.
test('the display is told what to tint: the chosen points\' places as stretches, the reach and the falloff, following a drag, and nothing once soft selection is off', async () => {
  const { softTint, SOFT_CURVE_INDEX } = await load('soft-tint');
  const { cage, editor, shown, log, viewport, canvas } = await cagePage('curl');
  const stretch = (tint, i = 0) => [...tint.stretches.slice(7 * i, 7 * i + 7)], near = (a, b) => a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) < 1e-4);
  try {
    // (A test before this one may have left a tint in the holder, which this page's first frame took away.)
    const id = shown()[0];
    editor.select([id]); editor.update();
    const base = log.tinted ?? 0;
    editor.update();
    assert.deepEqual([softTint.tint, log.tinted ?? 0], [null, base], 'nothing while soft selection is off');
    editor.setSoft({ on: true, reach: 20, curve: 'sharp' }); editor.update();
    // One point: one stretch, both ends its place, at its weight.
    const one = softTint.tint, place = editor.targets[0].position.toArray();
    assert.ok(one && one.object === cage() && one.reach === 20 && one.curve === SOFT_CURVE_INDEX.sharp && one.stretches.length === 7);
    assert.ok(near(stretch(one), [...place, ...place, 1]));
    assert.equal(log.tinted, base + 1, 'the page draws a frame');
    // Frames at rest tell nothing new: the same tint, and no frame asked.
    editor.update(); editor.update();
    assert.deepEqual([softTint.tint, log.tinted], [one, base + 1]);
    // The reach and the falloff: told, a frame each.
    editor.setSoft({ reach: 30 }); editor.update();
    editor.setSoft({ curve: 'dome' }); editor.update();
    assert.deepEqual([softTint.tint.reach, softTint.tint.curve, log.tinted], [30, SOFT_CURVE_INDEX.dome, base + 3]);
    // Through a gizmo's move the stretch goes with the chosen point's target.
    editor.beginTransform();
    editor.targets[0].position.x += 5;
    editor.update();
    assert.ok(near(stretch(softTint.tint), [place[0] + 5, place[1], place[2], place[0] + 5, place[1], place[2], 1]), 'it follows the move');
    assert.equal(log.tinted, base + 4);
    editor.cancelTransform(); editor.endTransform(); editor.update();
    // An edge: a stretch from end to end. The carried points are no part of it.
    editor.setPart('edge'); editor.update();
    const edge = 0;
    editor.select([edge]); editor.update();
    const ends = editor.targets.filter(target => target.userData.selectionSoft !== true).map(target => target.position.toArray());
    assert.equal(ends.length, 2); assert.equal(softTint.tint.stretches.length, 7);
    assert.ok(near(stretch(softTint.tint), [...ends[0], ...ends[1], 1]) || near(stretch(softTint.tint), [...ends[1], ...ends[0], 1]));
    // Two faces that share a side: that side is one stretch, so eleven in all (each face four sides and two diagonals).
    editor.setPart('face'); editor.update();
    const faces = cageOuterFaces(cage().userData.cage), pair = faces.flatMap((one, i) => faces.slice(i + 1).map((other, j) => [i, i + 1 + j, one.filter(id => other.includes(id)).length])).find(([, , shared]) => shared === 2);
    assert.ok(pair && faces[pair[0]].length === 4 && faces[pair[1]].length === 4, 'two four-sided faces with a side in common');
    // (Every such pair of the form: the two faces run their common side one way or the other.)
    const pairs = faces.flatMap((one, i) => faces.slice(i + 1).map((other, j) => [i, i + 1 + j, one.filter(id => other.includes(id))])).filter(([i, j, shared]) => shared.length === 2 && faces[i].length === 4 && faces[j].length === 4);
    assert.ok(pairs.length > 8);
    for (const [i, j, shared] of pairs) {
      editor.select([i, j], [.5, 1]); editor.update();
      assert.equal(softTint.tint.stretches.length / 7, 11, `faces ${i} and ${j}`);
      // The side they share is told at the heavier face's weight; the lighter face's own sides at its own.
      const firmAt = new Map(editor.targets.filter(target => target.userData.selectionSoft !== true).map(target => [target.userData.cagePoint, target.position.toArray()]));
      const weightOf = (a, b) => { for (let k = 0; k < 11; k++) { const each = stretch(softTint.tint, k); if (near(each.slice(0, 6), [...firmAt.get(a), ...firmAt.get(b)]) || near(each.slice(0, 6), [...firmAt.get(b), ...firmAt.get(a)])) return each[6]; } };
      assert.equal(weightOf(shared[0], shared[1]), 1, 'the common side, at the heavier');
      const own = faces[i].filter(id => !shared.includes(id));
      assert.equal(weightOf(own[0], own[1]), .5, 'the lighter face\'s own side');
    }
    // Paint's weights on chosen points: each stretch at its point's own.
    editor.setPart('point'); editor.update();
    const [first, second] = shown();
    editor.select([first, second], [1, .25]); editor.update();
    assert.deepEqual([...Array(2)].map((_, k) => stretch(softTint.tint, k)[6]).sort(), [.25, 1]);
    editor.setPart('edge'); editor.update(); editor.select([edge]); editor.update();
    // Nothing chosen, soft selection off, the handles hidden: nothing to tint, a frame each time it goes.
    editor.select([]); editor.update();
    assert.equal(softTint.tint, null);
    editor.select([edge]); editor.update();
    assert.ok(softTint.tint);
    visible = false; editor.update();
    assert.equal(softTint.tint, null, 'the handles hidden');
    visible = true; editor.update();
    assert.ok(softTint.tint);
    const told = log.tinted;
    editor.setSoft({ on: false }); editor.update();
    assert.deepEqual([softTint.tint, log.tinted], [null, told + 1]);
    // How the display had it is on the overlay, for a test to wait on.
    const { softTintShown } = await load('soft-tint');
    softTintShown('ready');
    assert.equal(viewport.children.find(child => child !== canvas).dataset.softTint, 'ready');
    softTintShown('off');
    assert.equal(viewport.children.find(child => child !== canvas).dataset.softTint, 'off');
  } finally { softTint.tint = null; softTint.shown = 'off'; visible = true; }
});

// A soft move kept as a Field (src/cage-fields.ts; the sums alone are in scripts/cage-fields.test.mjs).
test('a soft move leaves a Field under the Cage that holds it: the Cage\'s own points stay, the next nudge of the same kind joins it, another kind leaves its own, and each is one Undo step', async () => {
  const { scene, cage, editor, history, shown, log } = await cagePage('curl', undefined, undefined, true);
  // (Points on surface off: the weights are then measured between the same places whether the points move or a
  // Field is left, so the two forms can be held against each other.)
  editor.setOnSurface(false); editor.update();
  const record = cage().userData.cage, id = shown()[0];
  editor.select([id]);
  editor.setSoft({ on: true, reach: 30 });
  assert.equal(log.soft.field, true, 'a Field, to begin with');
  const world = (model, i) => cagePointWorld(cage(), model, i);
  const apart = (one, other) => Math.max(...one.verts.map((_, i) => world(one, i).distanceTo(world(other, i))));
  // A gesture as the gizmo makes one, as a step of the history (main.ts beginTransform and endTransform).
  const gesture = (delta, during = () => {}) => {
    editor.update();
    history.begin(); editor.beginTransform();
    for (const target of editor.targets) applyWeightedTransform(captureTransform(target), delta);
    editor.applyTransforms(); during();
    editor.endTransform(); history.commit();
    editor.update();
  };
  const pivot = () => editor.targets[0].position.clone();
  const about = (at, matrix) => new THREE.Matrix4().makeTranslation(at.x, at.y, at.z).multiply(matrix).multiply(new THREE.Matrix4().makeTranslation(-at.x, -at.y, -at.z));
  const lift = new THREE.Matrix4().makeTranslation(0, 12, 0);

  // What the same move does to the points themselves (Leaves: Moved points), to hold the Field's form against.
  editor.setSoft({ field: false });
  assert.match(log.said.at(-1), /moves the points themselves/);
  gesture(lift);
  const moved = cage().userData.cage;
  assert.ok(moved !== record && apart(moved, record) > 11.9 && scene.objects.length === 1, 'the points moved, nothing left behind');
  history.undo(); editor.update();
  assert.ok(apart(cage().userData.cage, record) < 1e-12);
  const own = cage().userData.cage;
  editor.select([id]); editor.setSoft({ field: true });
  assert.match(log.said.at(-1), /leaves a Field/);

  // The same move, kept as a Field. While it is dragged the form already shows it, and nothing is in the scene yet.
  const carried = editor.targets.length - 1;
  assert.ok(carried > 2);
  gesture(lift, () => {
    assert.equal(cage().userData.cage, own, 'the Cage\'s own record, through the drag');
    assert.ok(apart(formOf(cage()), moved) < 1e-6, `the form shows the move as it is dragged: ${apart(formOf(cage()), moved)}`);
    assert.equal(scene.objects.length, 1);
  });
  assert.equal(cage().userData.cage, own, 'and after it');
  assert.equal(scene.objects.length, 2);
  const field = scene.objects[1];
  assert.deepEqual([field.name, field.userData.kind, field.userData.parentId, field.userData.fieldTargets], ['Soft move 1', 'field', cage().uuid, null]);
  assert.deepEqual([field.userData.field.radius, field.userData.field.soft.curve, field.userData.field.soft.core.length], [30, 'smooth', 7]);
  assert.ok(apart(formOf(cage()), moved) < 1e-6, 'the form is the moved one');
  assert.match(log.said.at(-1), /^Soft move 1 · A Field under .* holds this move/);
  // The handles stand where the form has the points, the chosen one still chosen, the carried measured afresh.
  assert.equal(editor.targets[0].userData.cagePoint, id);
  assert.ok(editor.targets[0].position.distanceTo(world(formOf(cage()), id)) < 1e-9 || editor.onSurface);
  // The grid asked for is the form's: what is drawn, exported and baked has the move in it.
  await cagesSettled(scene.objects);
  assert.equal(cageShown(cage()).key, cageGridKey(formOf(cage()), cageDetailOf(cage())), 'the grid shown is the form\'s');
  assert.notEqual(cageShown(cage()).key, cageGridKey(own, cageDetailOf(cage())), 'not the Cage\'s own record\'s');

  // One more move: it joins the Field. No new object, the two moves added.
  gesture(new THREE.Matrix4().makeTranslation(5, 0, -3));
  assert.equal(scene.objects.length, 2); assert.equal(log.joined, 1);
  assert.deepEqual(scene.objects[1].userData.field.translation.map(value => +value.toFixed(9)), [5, 12, -3]);
  assert.match(log.said.at(-1), /^Soft move 1 · This nudge joined it/);
  assert.ok(world(formOf(cage()), id).distanceTo(world(own, id).add(new THREE.Vector3(5, 12, -3))) < 1e-6);

  // A turn: another kind, so a Field of its own after the first.
  gesture(about(pivot(), new THREE.Matrix4().makeRotationY(.6)));
  assert.deepEqual(scene.objects.map(object => object.name).slice(1), ['Soft move 1', 'Soft turn 1']); assert.equal(log.joined, 1);
  assert.ok(Math.abs(Math.abs(scene.objects[2].userData.field.rotation[1]) - .6 * 180 / Math.PI) < 1e-6);
  // And one more turn about the same point joins that one.
  gesture(about(pivot(), new THREE.Matrix4().makeRotationY(.3)));
  assert.equal(scene.objects.length, 3); assert.equal(log.joined, 2);
  assert.ok(Math.abs(Math.abs(scene.objects[2].userData.field.rotation[1]) - .9 * 180 / Math.PI) < 1e-6, `${scene.objects[2].userData.field.rotation}`);
  // A move after the turn does not go back into the first Field: a new one.
  gesture(lift);
  assert.deepEqual(scene.objects.map(object => object.name).slice(1), ['Soft move 1', 'Soft turn 1', 'Soft move 2']);

  // Each nudge was one Undo step: five back, and the Cage is as it began, with no Field.
  const counts = [];
  for (let i = 0; i < 5; i++) { history.undo(); editor.update(); counts.push(scene.objects.length); }
  assert.deepEqual(counts, [3, 3, 2, 2, 1]);
  assert.ok(apart(formOf(cage()), record) < 1e-12);
  history.redo(); editor.update();
  assert.equal(scene.objects.length, 2); assert.ok(apart(formOf(cage()), moved) < 1e-6, 'Redo brings the Field back');
});

test('a soft move let go of with Escape leaves no Field; a new reach or another choice does not join the last Field; a point moved under a Field goes where the hand put it', async () => {
  const { scene, cage, editor, history, shown, log } = await cagePage('curl', undefined, undefined, true);
  const record = cage().userData.cage, [id, other] = shown();
  const world = (model, i) => cagePointWorld(cage(), model, i);
  const gesture = (delta, end = 'end') => {
    editor.update();
    history.begin(); editor.beginTransform();
    for (const target of editor.targets) applyWeightedTransform(captureTransform(target), delta);
    editor.applyTransforms();
    // (Escape as the page does it, tools.ts cancelPointGesture: cancelled, laid out once more, and ended.)
    if (end === 'cancel') { editor.cancelTransform(); editor.applyTransforms(); editor.endTransform(); } else { editor.endTransform(); }
    history.commit();
    editor.update();
  };
  const lift = new THREE.Matrix4().makeTranslation(0, 12, 0);
  editor.select([id]); editor.setSoft({ on: true, reach: 30 });
  // Escape in the middle: the preview is gone with it.
  gesture(lift, 'cancel');
  assert.equal(scene.objects.length, 1); assert.equal(formOf(cage()), record); assert.equal(cage().userData.cage, record);

  gesture(lift);
  assert.equal(scene.objects.length, 2);
  // (Points on surface is on here: the handles stand on the surface, the Field measures from the points' own
  // places, so the chosen point moves whole.)
  assert.equal(editor.onSurface, true);
  assert.ok(world(formOf(cage()), id).distanceTo(world(record, id).add(new THREE.Vector3(0, 12, 0))) < 1e-6, 'the chosen point moves whole');
  // Another reach: the next move leaves a Field of its own.
  editor.setSoft({ reach: 20 });
  gesture(lift);
  assert.equal(scene.objects.length, 3); assert.equal(log.joined, undefined);
  assert.deepEqual(scene.objects.slice(1).map(field => field.userData.field.radius), [30, 20]);
  // The same again joins; then another point chosen does not.
  gesture(lift);
  assert.equal(scene.objects.length, 3); assert.equal(log.joined, 1);
  editor.select([other]); gesture(lift);
  assert.equal(scene.objects.length, 4); assert.equal(log.joined, 1);
  // A Field changed by hand since (its data another object) is not joined either.
  scene.objects[3].userData.field = patchField(scene.objects[3].userData.field, { ty: 6 });
  gesture(lift);
  assert.equal(scene.objects.length, 5);

  // Soft selection off, a point moved under those Fields: it shows where the hand put it, and no Field is left.
  editor.setSoft({ on: false }); editor.select([id]); editor.update();
  const before = cage().userData.cage, was = editor.targets[0].position.clone(), fields = scene.objects.length;
  const shownBefore = world(formOf(cage()), id);
  gesture(new THREE.Matrix4().makeTranslation(3, -2, 4));
  assert.equal(scene.objects.length, fields);
  assert.notEqual(cage().userData.cage, before, 'the Cage\'s own record took the move');
  assert.ok(world(formOf(cage()), id).distanceTo(shownBefore.clone().add(new THREE.Vector3(3, -2, 4))) < 1e-6, 'the point shows where it was put');
  assert.ok(editor.targets[0].position.distanceTo(was.clone().add(new THREE.Vector3(3, -2, 4))) < 1e-6 || editor.onSurface);
  // Only that point's own place changed in the record.
  assert.deepEqual(cage().userData.cage.verts.flatMap((at, i) => at !== before.verts[i] ? [i] : []), [id]);

  // A hidden Field takes no part: the form is as without it, and the handles go there.
  const all = formOf(cage());
  for (const field of cageFieldsOf(cage())) field.userData.hidden = true;
  editor.update();
  assert.equal(formOf(cage()), cage().userData.cage);
  assert.ok(world(all, id).distanceTo(world(formOf(cage()), id)) > 5);
});

test('a soft Field that is selected shows its reach on its Cage, where it has moved what was chosen; dragged by the gizmo, its Cage is drawn as a drag draws it', async () => {
  const page = await cagePage('curl', undefined, undefined, true), { scene, cage, editor, history, shown, log } = page;
  const id = shown()[0];
  editor.setOnSurface(false); editor.update();
  editor.select([id]); editor.setSoft({ on: true, reach: 30 });
  const at = cagePointWorld(cage(), cage().userData.cage, id);
  history.begin(); editor.beginTransform();
  for (const target of editor.targets) applyWeightedTransform(captureTransform(target), new THREE.Matrix4().makeTranslation(0, 12, 0));
  editor.applyTransforms(); editor.endTransform(); history.commit(); editor.update();
  const field = scene.objects[1], told = softFieldShown(field);
  // Its stretches in the world, moved as the Field moves what was chosen: the point's place after the lift.
  assert.deepEqual([told.stretches.length, told.reach, told.curve], [1, 30, 'smooth']);
  assert.ok(new THREE.Vector3(...told.stretches[0].a).distanceTo(at.clone().add(new THREE.Vector3(0, 12, 0))) < 1e-9);
  assert.equal(told.stretches[0].weight, 1);
  // Half the strength: half the weight shown. A Field scaled to twice its size reaches twice as far.
  field.userData.field = patchField(field.userData.field, { strength: .5 });
  assert.equal(softFieldShown(field).stretches[0].weight, .5);
  field.scale.setScalar(2); field.updateMatrixWorld(true);
  assert.equal(softFieldShown(field).reach, 60);
  field.scale.setScalar(1); field.updateMatrixWorld(true);
  assert.equal(softFieldShown({ userData: { kind: 'field', field: patchField({}, {}) }, updateWorldMatrix() {}, matrixWorld: new THREE.Matrix4() }), null, 'a plain Field shows none');

  // The Field selected in place of the Cage (the page's getSelected then gives the handles no Cage): the display
  // is told the Field's tint, as the page hands it over, and nothing once it is let go of.
  const { softTint } = await load('soft-tint');
  const whole = softFieldShown(field), tint = { object: cage(), stretches: new Float32Array([...whole.stretches[0].a, ...whole.stretches[0].b, whole.stretches[0].weight]), reach: whole.reach, curve: 0 };
  editor.setSoft({ on: false }); editor.update();
  assert.equal(softTint.tint, null);
  log.fieldTint = tint; editor.update();
  assert.equal(softTint.tint, tint, 'the selected Field\'s');
  // The gizmo takes the Field: its Cage is drawn as a drag draws it until the Field is let go, or the gesture is.
  log.noCage = true; editor.update();
  assert.equal(softTint.tint, tint, 'with no Cage selected, still the Field\'s');
  assert.equal(cageDragging(cage()), false);
  editor.beginTransform(); assert.equal(cageDragging(cage()), true, 'dragged');
  editor.endTransform(); assert.equal(cageDragging(cage()), false, 'let go');
  editor.beginTransform(); editor.cancelTransform(); assert.equal(cageDragging(cage()), false, 'cancelled');
  // With nothing of the kind selected, a gesture elsewhere starts no drag of any Cage.
  log.fieldTint = null; editor.update();
  assert.equal(softTint.tint, null, 'let go of: nothing');
  editor.beginTransform(); assert.equal(cageDragging(cage()), false); editor.endTransform();
  log.noCage = false;
});

test('a gesture that moves nothing leaves no Field and joins none: the last Field is as it was, and nothing is said', async () => {
  const { scene, cage, editor, history, shown, log } = await cagePage('curl', undefined, undefined, true);
  const id = shown()[0];
  editor.select([id]); editor.setSoft({ on: true, reach: 30 });
  const gesture = delta => {
    editor.update();
    history.begin(); editor.beginTransform();
    for (const target of editor.targets) applyWeightedTransform(captureTransform(target), delta);
    editor.applyTransforms();
    editor.endTransform(); history.commit();
    editor.update();
  };
  // Nothing moved, with no Field yet: none is made.
  const said = log.said.length;
  gesture(new THREE.Matrix4());
  assert.deepEqual([scene.objects.length, log.said.length], [1, said]);
  gesture(new THREE.Matrix4().makeTranslation(0, 12, 0));
  assert.equal(scene.objects.length, 2);
  const field = scene.objects[1], data = field.userData.field, form = formOf(cage()), words = log.said.length;
  // Nothing moved, with a Field to join: it keeps its very data, the form is the same object, no word of a join.
  gesture(new THREE.Matrix4());
  assert.equal(field.userData.field, data, 'the Field as it was');
  assert.equal(formOf(cage()), form);
  assert.deepEqual([scene.objects.length, log.said.length], [2, words]);
  // And the next real nudge still joins it.
  gesture(new THREE.Matrix4().makeTranslation(3, 0, 0));
  assert.equal(scene.objects.length, 2);
  assert.deepEqual(field.userData.field.translation.map(value => Math.round(value * 1e6) / 1e6), [3, 12, 0]);
  assert.match(log.said.at(-1), /This nudge joined it/);
});

test('what the session\'s review found in the Field left behind: Escape after a long turn, a value typed, turns that join on the surface, what must hold for a join, and the cage drawn from the form', async () => {
  const page = await cagePage('curl', undefined, undefined, true), { scene, cage, editor, history, shown, log, viewport } = page;
  const record = cage().userData.cage, [id, other] = shown();
  const world = (model, i) => cagePointWorld(cage(), model, i);
  const apart = (one, another) => Math.max(...one.verts.map((_, i) => world(one, i).distanceTo(world(another, i))));
  const about = (at, matrix) => new THREE.Matrix4().makeTranslation(at.x, at.y, at.z).multiply(matrix).multiply(new THREE.Matrix4().makeTranslation(-at.x, -at.y, -at.z));
  const names = () => scene.objects.slice(1).map(object => object.name);
  const begun = () => { editor.update(); history.begin(); editor.beginTransform(); return editor.targets.map(target => captureTransform(target)); };
  const ended = () => { editor.endTransform(); history.commit(); editor.update(); };
  const gesture = delta => { const starts = begun(); for (const start of starts) applyWeightedTransform(start, delta); editor.applyTransforms(); ended(); };
  const clear = () => { while (scene.objects.length > 1) scene.objects.pop(); cage().userData.cage = record; editor.update(); };
  const lift = new THREE.Matrix4().makeTranslation(0, 12, 0);

  // Escape after a turn past half a turn, in the page's order (the targets put back, cancelled, laid out once more,
  // ended): no Field, the Cage's own points as they were. (A turn's memory read the unturned points as a whole turn:
  // a "Soft turn" of 360 degrees was left, and with Moved points the record was 9 mm off.)
  for (const field of [true, false]) {
    editor.select([id, other]); editor.setSoft({ on: true, reach: 30, field });
    const starts = begun(), pivot = editor.targets[0].position.clone().add(editor.targets[1].position).multiplyScalar(.5);
    for (let degrees = 20; degrees <= 200; degrees += 20) {
      for (const start of starts) applyWeightedTransform(start, about(pivot, new THREE.Matrix4().makeRotationY(degrees * Math.PI / 180)));
      editor.applyTransforms();
    }
    assert.ok(apart(formOf(cage()), record) > 1, 'turned');
    editor.cancelTransform();
    assert.equal(formOf(cage()), record, 'at Escape itself the form is the Cage\'s own again');
    editor.applyTransforms(); ended();
    assert.deepEqual([names(), cage().userData.cage === record, formOf(cage()) === record], [[], true, true], `Leaves ${field ? 'A Field' : 'Moved points'}: nothing is left of it`);
  }
  // Dragged out and back to where it began, in one gesture: the Field of the steps before is not kept.
  editor.select([id]); editor.setSoft({ on: true, reach: 30, field: true });
  let there = begun();
  for (const delta of [lift, new THREE.Matrix4()]) { for (const start of there) applyWeightedTransform(start, delta); editor.applyTransforms(); }
  ended();
  assert.deepEqual([names(), formOf(cage()) === record], [[], true], 'out and back: nothing');
  // What is chosen whole each going its own way, the carried points along with the first: no one move, no Field.
  editor.select([id, other]);
  there = begun();
  there.forEach((start, i) => applyWeightedTransform(start, i === 1 ? new THREE.Matrix4().makeTranslation(0, 5, 0) : lift));
  editor.applyTransforms(); ended();
  assert.deepEqual(names(), [], 'two chosen points moved by different amounts');
  assert.ok(Math.abs(world(formOf(cage()), id).y - world(record, id).y - 12) < 1e-6 && Math.abs(world(formOf(cage()), other).y - world(record, other).y - 5) < 1e-6, 'each where it was put');
  clear();
  editor.setSoft({ field: true });

  // A value typed in a Position box sets each chosen point to it (channel-math.ts), and moves no carried point:
  // that is no one move, so no Field is left and the points themselves go where they were typed.
  editor.setOnSurface(false); editor.update();
  editor.select([id, other]);
  let starts = begun();
  const gap = world(record, id).sub(world(record, other)).toArray().map(Math.abs), axis = gap.indexOf(Math.max(...gap));
  const typed = [world(record, id).setComponent(axis, 40), world(record, other).setComponent(axis, 40)];
  assert.ok(gap[axis] > .5, 'the two stand apart along the axis typed at');
  editor.targets.filter(target => target.userData.selectionSoft !== true).forEach((target, i) => { target.position.copy(typed[i]); });
  editor.applyTransforms(); ended();
  assert.deepEqual(names(), [], 'two points typed to one height: no Field');
  assert.ok(world(formOf(cage()), id).distanceTo(typed[0]) < 1e-6 && world(formOf(cage()), other).distanceTo(typed[1]) < 1e-6, 'both where they were typed');
  clear();
  editor.select([id]);
  assert.ok(editor.targets.length > 2, 'points are carried');
  starts = begun();
  editor.targets[0].position.y += 9; editor.applyTransforms(); ended();
  assert.deepEqual(names(), [], 'one point typed: the carried points did not come, so no Field');
  assert.equal(formOf(cage()).verts.filter((at, i) => at !== record.verts[i]).length, 1, 'and it alone moved');
  clear();

  // The same change in a Field and in Moved points, about a pivot off to one side: a turn and a scale, with two
  // points chosen and with an edge. What is chosen goes whole, and the forms agree.
  const aside = new THREE.Vector3(14, -6, 9);
  for (const part of ['point', 'edge']) {
    for (const [name, change] of [['turn', new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(.3, 1, -.2).normalize(), .8)], ['scale', new THREE.Matrix4().makeScale(1.6, 1.6, 1.6)]]) {
      const forms = {};
      for (const field of [false, true]) {
        clear(); editor.setPart(part); editor.update();
        editor.select(part === 'point' ? [id, other] : [0]); editor.setSoft({ on: true, reach: 30, field });
        const chosen = editor.targets.filter(target => target.userData.selectionSoft !== true);
        assert.ok(chosen.length >= 1 && editor.targets.length > chosen.length, `${part}: chosen and carried`);
        const delta = about(chosen[0].position.clone().add(aside), change);
        gesture(delta);
        forms[field] = formOf(cage());
        assert.deepEqual(names(), field ? [`Soft ${name} 1`] : [], `${part}, ${name}`);
      }
      assert.ok(apart(forms.false, record) > 1);
      assert.ok(apart(forms.true, forms.false) < 1e-6, `${part}, ${name}: the Field's form is ${apart(forms.true, forms.false)} mm from the moved points'`);
    }
  }
  clear(); editor.setPart('point'); editor.update();

  // A second Field under a first (the reach changed, so it does not join) against Moved points under the first:
  // both measure from where the form has the points, not from the Cage's own record.
  const under = {};
  for (const field of [false, true]) {
    clear(); editor.select([id]); editor.setSoft({ on: true, reach: 30, field: true });
    gesture(new THREE.Matrix4().makeTranslation(20, 0, 8));
    editor.setSoft({ reach: 22, field });
    gesture(lift);
    under[field] = formOf(cage());
    assert.deepEqual(names(), field ? ['Soft move 1', 'Soft move 2'] : ['Soft move 1']);
  }
  assert.ok(apart(under.true, under.false) < 1e-5, `under a Field: ${apart(under.true, under.false)} mm apart`);

  // Paint's weights on what is chosen are the stretches' weights, and the move is read from a point chosen whole.
  clear(); editor.select([id, other], [.5, 1]); editor.setSoft({ on: true, reach: 30, field: true });
  gesture(lift);
  assert.deepEqual(names(), ['Soft move 1']);
  const painted = scene.objects[1].userData.field;
  assert.deepEqual([painted.soft.core[6], painted.soft.core[13], painted.translation.map(value => +value.toFixed(9))], [.5, 1, [0, 12, 0]]);

  // With Points on surface on, the handles and the gizmo stand on the surface, which shifts with every nudge: the
  // second turn is about a line a little beside the first, and still joins (the Field goes to stand where the two
  // are one turn). The carried weights are measured between the cage's own points.
  clear(); editor.setOnSurface(true); editor.update();
  editor.select([id]); editor.setSoft({ on: true, reach: 30, field: true });
  for (const point of editor.targets.slice(1)) {
    const expected = softWeight(world(record, point.userData.cagePoint).distanceTo(world(record, id)), 30, 'smooth');
    assert.ok(Math.abs(point.userData.selectionWeight - expected) < 1e-9, 'a carried weight, between the points\' own places');
  }
  assert.ok(editor.targets[0].position.distanceTo(world(record, id)) > .5, 'the handle stands on the surface, off the point');
  // (This page's stand-in surface does not shift as a real one does, by a millimetre or so in the review's runs:
  // the later turns are set that far aside by hand.)
  const turnAt = (aside = new THREE.Vector3()) => about(editor.targets[0].position.clone().add(aside), new THREE.Matrix4().makeRotationY(.4));
  gesture(turnAt());
  const stood = scene.objects[1].position.clone(), before = world(formOf(cage()), id);
  const second = turnAt(new THREE.Vector3(1.5, 0, .8));
  gesture(second);
  assert.ok(world(formOf(cage()), id).distanceTo(before.applyMatrix4(second)) < 1e-6, 'the chosen point went where the second turn took it');
  gesture(turnAt(new THREE.Vector3(-.9, 0, 1.1)));
  assert.deepEqual(names(), ['Soft turn 1'], 'three turns on the surface: one Field');
  assert.ok(Math.abs(Math.abs(scene.objects[1].userData.field.rotation[1]) - 1.2 * 180 / Math.PI) < 1e-6);
  assert.ok(scene.objects[1].position.distanceTo(stood) > 1e-3, 'which went to stand where the turns are one');
  const scaleAt = (aside = new THREE.Vector3()) => about(editor.targets[0].position.clone().add(aside), new THREE.Matrix4().makeScale(1.3, 1.3, 1.3));
  gesture(scaleAt()); gesture(scaleAt(new THREE.Vector3(1.2, -.7, .5)));
  assert.deepEqual(names(), ['Soft turn 1', 'Soft scale 1'], 'and two scales: one more');

  // What must hold for a join, each alone: the falloff, the Field where it stood, the Cage's own points, and the
  // Field being the last under the Cage. (The reach, the choice and the Field's data are held in the test above.)
  const fresh = () => { clear(); editor.setOnSurface(false); editor.update(); editor.select([id]); editor.setSoft({ on: true, reach: 30, curve: 'smooth', field: true }); gesture(lift); assert.deepEqual(names(), ['Soft move 1']); };
  fresh(); gesture(lift); assert.deepEqual(names(), ['Soft move 1'], 'nothing changed: it joins');
  // (A nudge and its opposite leave the Field holding nothing; the next still joins it, by what it was made as.)
  fresh(); gesture(lift.clone().invert());
  assert.deepEqual([names(), scene.objects[1].userData.field.translation.map(value => +value.toFixed(9))], [['Soft move 1'], [0, 0, 0]]);
  gesture(lift); assert.deepEqual([names(), scene.objects[1].userData.field.translation.map(value => +value.toFixed(9))], [['Soft move 1'], [0, 12, 0]]);
  fresh(); editor.setSoft({ curve: 'sharp' }); gesture(lift); assert.deepEqual(names(), ['Soft move 1', 'Soft move 2'], 'another falloff');
  fresh(); scene.objects[1].position.x += 3; scene.objects[1].updateMatrixWorld(true); gesture(lift); assert.deepEqual(names(), ['Soft move 1', 'Soft move 2'], 'the Field moved by hand');
  fresh(); cage().userData.cage = { ...cage().userData.cage }; gesture(lift); assert.deepEqual(names(), ['Soft move 1', 'Soft move 2'], 'the Cage\'s own record changed');
  fresh();
  const later = new THREE.Mesh(); later.name = 'Soft scale 9';
  later.userData = { kind: 'field', parentId: cage().uuid, fieldTargets: null, field: patchField({ ...scene.objects[1].userData.field }, { sx: 1.1, tx: 0, ty: 0, tz: 0 }) };
  scene.objects.push(later); gesture(lift);
  assert.deepEqual(names(), ['Soft move 1', 'Soft scale 9', 'Soft move 2'], 'another Field stands after it');

  // Points on surface off: the cage's lines and the edges' handles are the form's, as the points' are.
  clear(); editor.setOnSurface(false); editor.update();
  const lines = () => JSON.stringify(drawn(viewport, 'LINE').map(line => [line.attributes.x1, line.attributes.y1, line.attributes.x2, line.attributes.y2]));
  const wires = lines();
  assert.ok(drawn(viewport, 'LINE').length > 4);
  editor.select([id]); editor.setSoft({ on: true, reach: 30, field: true });
  gesture(new THREE.Matrix4().makeTranslation(25, 0, 10));
  assert.equal(cage().userData.cage, record);
  assert.notEqual(lines(), wires, 'the lines follow the Field\'s move');
  editor.setPart('edge'); editor.update();
  const middleOf = (model, e) => { const [a, b] = cagePartPoints(record, 'edge', e); return onScreen(world(model, a).add(world(model, b)).multiplyScalar(.5)); };
  const shift = e => Math.hypot(...middleOf(formOf(cage()), e).map((value, k) => value - middleOf(record, e)[k]));
  const edge = partsShown(viewport, 'cageEdge').reduce((a, b) => shift(a) >= shift(b) ? a : b), handle = partHandle(viewport, 'cageEdge', edge);
  const formMiddle = middleOf(formOf(cage()), edge), ownMiddle = middleOf(record, edge);
  const from = ([x, y]) => Math.hypot(parseFloat(handle.style.left) - x, parseFloat(handle.style.top) - y);
  assert.ok(Math.hypot(formMiddle[0] - ownMiddle[0], formMiddle[1] - ownMiddle[1]) > .5, 'the edge was moved by the Field');
  assert.ok(from(formMiddle) < 1e-6, `an edge's handle at the middle of the form's edge: ${from(formMiddle)} px off (${from(ownMiddle)} px from the Cage's own)`);
});

test('Surface: a soft drag leaves a Field that goes along the cage and holds the same form; a nudge joins it, one in the other mode does not', async () => {
  const { cage, scene, editor, history, log } = await cagePage('horns', undefined, undefined, true), { softFieldFrame } = await load('cage-fields');
  editor.setOnSurface(false); editor.update();
  const own = cage().userData.cage, id = own.verts.reduce((best, at, i) => at[1] > own.verts[best][1] ? i : best, 0);
  editor.select([id]); editor.setSoft({ on: true, reach: 45 });
  const volume = editor.soft.carried; editor.setSoft({ along: true });
  assert.ok(editor.soft.carried > 2 && editor.soft.carried <= volume); assert.match(log.said.at(-1), /^Soft selection · Surface/);
  const gesture = delta => { editor.update(); history.begin(); editor.beginTransform(); for (const target of editor.targets) applyWeightedTransform(captureTransform(target), delta); editor.applyTransforms(); editor.endTransform(); history.commit(); editor.update(); };
  const apart = (one, other) => Math.max(...one.verts.map((at, i) => cagePointWorld(cage(), one, i).distanceTo(cagePointWorld(cage(), other, i)))), lift = new THREE.Matrix4().makeTranslation(3, 9, -4);
  editor.setSoft({ field: false }); gesture(lift); const moved = cage().userData.cage; assert.ok(apart(moved, own) > 9); history.undo(); editor.update();
  editor.select([id]); editor.setSoft({ field: true }); gesture(lift);
  const field = () => scene.objects[1], along = field().userData.field.soft.along;
  assert.deepEqual(along.ends, [id, id]); assert.deepEqual(along.frame, softFieldFrame(cage(), field().matrixWorld));
  assert.ok(apart(formOf(cage()), moved) < 1e-6, `${apart(formOf(cage()), moved)} mm from the plain move`);
  gesture(new THREE.Matrix4().makeTranslation(0, 2, 0)); assert.deepEqual([scene.objects.length, log.joined], [2, 1]); assert.deepEqual(field().userData.field.soft.along.ends, [id, id]);
  editor.setSoft({ along: false }); gesture(lift); assert.deepEqual([scene.objects.length, log.joined], [3, 1]); assert.equal('along' in scene.objects[2].userData.field.soft, false);
});

test('Strength: with B held a drag up or down sets it, and one sideways the reach alone; a handle then goes that share of the hand\'s way and what goes along its share of that; nudges at two strengths join', async () => {
  const { cage, scene, editor, history, log, canvas, dot, shown } = await cagePage('curl', undefined, undefined, true), { softStrength, setSoftStrength } = await load('soft-strength');
  try {
    const id = shown()[0]; editor.select([id]); editor.setSoft({ on: true, reach: 30 }); editor.update();
    const hold = (dx, dy) => {
      const at = (type, x, y, buttons = 1) => fire(type, { target: canvas, pointerId: 7, buttons, clientX: 300 + x, clientY: 200 + y });
      softKey('keydown'); at('pointerdown', 0, 0); at('pointermove', dx / 2, dy / 2); at('pointermove', dx, dy); at('pointerup', dx, dy, 0); softKey('keyup');
    };
    hold(3, 120); assert.equal(softStrength(), .4); assert.equal(editor.soft.reach, 30); assert.equal(editor.soft.on, true); assert.match(log.said.at(-1), /^Soft selection · Strength 40%/);
    hold(40, 6); assert.equal(softStrength(), .4); assert.ok(editor.soft.reach > 30); editor.setSoft({ reach: 30 }); assert.match(log.said.at(-1), /Reach 30\.0 mm · Strength 40% ·/);
    const pull = () => {
      editor.update(); const start = press(dot(id));
      dot(id).onpointerdown(start);
      for (const type of ['pointermove', 'pointerup']) fire(type, { ...start, clientX: start.clientX + 30, clientY: start.clientY - 20 });
      return scene.objects[1].userData.field.translation;
    };
    setSoftStrength(1); const whole = pull(); history.undo(); editor.update(); editor.select([id]);
    setSoftStrength(.1); editor.update(); const tenth = pull(); assert.ok(Math.hypot(...whole) > 1);
    tenth.forEach((value, k) => assert.ok(Math.abs(value - whole[k] / 10) < 1e-6 * Math.hypot(...whole), `${tenth} is not a tenth of ${whole}`));
    setSoftStrength(.5); pull(); assert.equal(scene.objects.length, 2, 'the same Field'); assert.equal(log.joined, 1); assert.equal(scene.objects[1].userData.field.strength, 1);
  } finally { setSoftStrength(1); }
});
