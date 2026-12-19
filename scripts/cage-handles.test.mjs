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
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  cloneNode() { return new Element(this.tagName.toLowerCase()); }
  closest() { return null; }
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
const { cagePointWorld } = await load('cage-edit');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { isCage } = await load('grid-shape');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageBuilt, cageDragging } = await load('cage-volumes');
const { createHistory } = await load('history');
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { createSelectionModes } = await load('selection-modes');
const { mergeWeightedSelection } = await load('selection-math');
const { captureTransform } = await load('group-transform');
const { applyWeightedTransform } = await load('transform-math');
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

/** A page with one Cage selected, its grid come, and its points out. `history`: Undo over the scene, as main.ts's. */
async function cagePage(form = 'box') {
  clearCageGrids();
  const scene = { objects: [newCageMesh(cageForm(form), material, 'white')] }, log = { starts: 0, changes: 0, ends: 0, moved: 0, chosen: 0 };
  const cage = () => scene.objects[0];
  setCageGridMaker({ build: (model, pixel) => builder.build(model, pixel) }, () => cageShown(cage()));
  assert.deepEqual(await cagesSettled(scene.objects), []);
  const viewport = new Element('div'), canvas = new Element('canvas'); viewport.append(canvas);
  const capture = () => ({ objects: captureSceneObjects(scene.objects), defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const history = createHistory(capture, state => { scene.objects = state.objects.map(row => restoreSceneObject(row, material)); }, sceneHistoryKey);
  // (As main.ts hands them over: its beginTransform and endTransform, with the scene asked again on each change.)
  const editor = createCageHandles({ canvas, getCamera: () => camera, getSelected: () => cage(),
    onStart: () => { log.starts++; editor.beginTransform(); history.begin(); },
    onChange: () => { log.changes++; cageShown(cage()); },
    onEnd: () => { log.ends++; editor.endTransform(); history.commit(); },
    setNavigation() {}, canEdit: () => true, isVisible: () => true, onSelectionChange: () => log.chosen++, onMoved: () => log.moved++ });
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
  const scope = { slider, window: { addEventListener() {} }, history, commitEdit: () => history.commit(), cageHandles: editor, sceneBusy: false, sliding: false,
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
