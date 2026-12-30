import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { read } from './soft-tint-read.mjs';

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
// (Those that listen on an event's way down hear it before those that wait for its way up, whichever were added first.)
const capturing = new WeakSet();
globalThis.window = { addEventListener(type, listener, options) {
  if (options === true || options?.capture) capturing.add(listener);
  const list = windowListeners[type] ??= [];
  list.push(listener); list.sort((a, b) => Number(capturing.has(b)) - Number(capturing.has(a)));
} };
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
const { cagePartPoints, cagePartsPoints, cageOuterFaces, cagePartKey } = await load('cage-parts');
const { cagePointWorld } = await load('cage-edit');
const { cageForm } = await load('cage-forms');
const { cageSlid } = await load('cage-tools');
const { cageMirror, cageTwinParts, cageTwinned } = await load('cage-symmetry');
const { newCageMesh } = await load('cage-record');
const { isCage } = await load('grid-shape');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageBuilt, cageDragging, cageGridKey } = await load('cage-volumes');
const { cageDetailOf } = await load('cage-record');
const { pixelAt } = await load('hand-pull');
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
/** The footer's own say, as the page has it (main-tools.ts), each line that it writes put at the end of `said`. */
const sayInto = said => new Function('document', `return ${passage('main-tools.ts', '(words, instead) => {', ',\n')}`)({ querySelector: () => ({ get textContent() { return said.at(-1) ?? ''; }, set textContent(words) { said.push(words); } }) });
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
      ...(slide ? { slide: (record, edges, twins) => { log.slides.push(edges); return slide(structuredClone(record), edges, twins); } } : {}),
      step: change => { log.steps++; history.begin(); change(); history.commit(); }, say: sayInto(log.said), show: state => { log.shown = state; }, showSoft: state => { log.soft = state; log.softTold = (log.softTold ?? 0) + 1; }, showSymmetry: state => { log.symmetry = state; }, tinted: () => { log.tinted = (log.tinted ?? 0) + 1; }, editing: () => editingNow,
      // (The clay under a place of the page, and whether a press there is for choosing: a test says.)
      clayAt: (x, y) => log.clayAt?.(x, y) ?? null, canPress: () => log.canPress ?? true, scales: () => !!log.scales, fieldTint: () => log.fieldTint ?? null,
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
  dot(b).onpointerdown(press(dot(b), { shiftKey: true })); fire('pointerup', { pointerId: 1 });
  assert.deepEqual(editor.selection.indices, [a, b]);
  assert.equal(editor.targets.length, 2);
  assert.ok(editor.targets.every(point => point.userData.cagePoint !== undefined && point.userData.componentOrientation), 'the gizmo\'s targets');
  // (Shift-clicked again it is let go of, as the button is: the press may yet be dragged on.)
  dot(a).onpointerdown(press(dot(a), { shiftKey: true })); assert.deepEqual(editor.selection.indices, [a, b]);
  fire('pointerup', { pointerId: 1 });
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
  // With Symmetry on, what is taken out goes with its twin, by which it would still be lit and would move; what is added brings none.
  const { twins } = cageMirror(cage().userData.cage, 'x'), across = left.map(id => twins[id]); assert.ok(across.every(id => id >= 0 && !left.includes(id)));
  editor.setSymmetry({ axis: 'x', on: true }); editor.selectAll(); drag([[1, 1], [400, 599]], { ctrlKey: true });
  const kept = () => [...editor.selection.indices].sort(); assert.deepEqual(kept(), cage().userData.cage.verts.map((_, id) => id).filter(id => !left.includes(id) && !across.includes(id)).sort());
  editor.select([]); drag([[1, 1], [400, 599]], { shiftKey: true }); assert.deepEqual(kept(), [...left].sort());
  editor.select(across); drag([[1, 1], [400, 599]], { ctrlKey: true }); assert.equal(editor.selection, null, 'lit alone, not chosen'); editor.setSymmetry({ on: false }); editor.select(right);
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
  edgeHandle(b).onpointerdown(press(edgeHandle(b), { shiftKey: true })); fire('pointerup', { pointerId: 1 });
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
  edgeHandle(a).onpointerdown(press(edgeHandle(a), { shiftKey: true })); fire('pointerup', { pointerId: 1 });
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

// A click on the clay itself (the owner's word of 30 December: "select a face by clicking on any part of the face's
// surface"), as main.ts hands it over from selection.ts: the model clicked, the place, and the press.
// Seen failing on: the place read in the world instead of the Cage's own space; Shift letting the Cage itself go on a
// miss; a face taken by its number while the grid shown is of other cells; edges picked where no line is drawn.
test('a click anywhere on a face chooses it, and one on an edge\'s line that edge; Shift adds it or takes it out, and a miss with Shift changes nothing', async () => {
  const { cage, editor, viewport, log } = await cagePage();
  // (Moved, turned and scaled, as any shape may be.)
  cage().position.set(12, -4, 7); cage().scale.setScalar(1.5); cage().quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), .4); cage().updateMatrixWorld(); editor.update();
  const record = cage().userData.cage, faces = cageOuterFaces(record), edges = cageOuterEdges(record), { skin } = cageBuilt(cage());
  // A place of a face near one of its corners, far from its handle.
  const clay = f => new THREE.Vector3(...skin.at.subarray(3 * skin.charts[skin.side ** 2 * f + skin.side + 1])).applyMatrix4(cage().matrixWorld);
  const click = (at, more = {}) => editor.pickOn(cage(), at, { clientX: 0, clientY: 0, shiftKey: false, ...more }), shift = { shiftKey: true };
  const items = () => editor.selection?.items ?? [];
  // Points picked: a click on the clay is the page's, as before; but with Shift it does not let go of the Cage (whose
  // points show, and are what is being Shift-clicked), nor of the points chosen.
  assert.deepEqual([click(clay(0)), click(clay(0), shift)], [false, true]);
  editor.selectPoints([1, 2]);
  assert.deepEqual([click(clay(0)), click(clay(0), shift), editor.selection.indices], [false, true, [1, 2]]);
  editor.setPart('face'); editor.update();
  for (let f = 0; f < faces.length; f++) { assert.equal(click(clay(f)), true); assert.deepEqual([items(), [...editor.selection.indices].sort()], [[f], [...faces[f]].sort()], `face ${f}`); }
  click(clay(0)); click(clay(3), shift); click(clay(4), shift); assert.deepEqual(items(), [0, 3, 4]);
  click(clay(3), shift); assert.deepEqual(items(), [0, 4]); click(clay(4)); assert.deepEqual(items(), [4]);
  // (Paint's weights stay with the faces that had them.)
  editor.select([1, 2], [.25, .5]); click(clay(5), shift); click(clay(1), shift); assert.deepEqual([items(), editor.selection.itemWeights], [[2, 5], [.5, 1]]);
  // Another shape's clay, no clay, and clay far from the Cage's own (a mirrored copy's): the page's; with Shift, nothing.
  const other = new THREE.Vector3(500, 0, 0), press = (model, at, shiftKey) => editor.pickOn(model, at, { clientX: 0, clientY: 0, shiftKey });
  assert.deepEqual([press(new THREE.Mesh(), clay(0), false), press(null, undefined, false), press(cage(), other, false), press(cage(), other, true)], [false, false, false, true]);
  editable = false; assert.equal(click(clay(0)), true); editable = true; visible = false; assert.equal(click(clay(0)), false); visible = true;
  assert.deepEqual(items(), [2, 5], 'none of these chose anything');
  // The cells changed and their grid not yet come: the click is let go by, whether the faces are more, fewer, or as many in another order.
  const more = builder.edit(record, { kind: 'extrude', faces: [faces[0]] }).model, turned = { ...record, cells: record.cells.map(cell => [1, 0, 3, 2, 5, 4, 7, 6].map(slot => cell[slot])) };
  assert.ok(cageOuterFaces(turned).some((ids, f) => cagePartPoints(record, 'face', f).some(id => !ids.includes(id))));
  // (Or fewer: an Extrude just undone, its form still on show.)
  for (const next of [more, turned, { ...record, cells: [] }]) {
    cage().userData.cage = next; const f = cageOuterFaces(turned).findIndex((ids, i) => faces[i].some(id => !ids.includes(id)));
    assert.equal(click(clay(f)), true); assert.deepEqual(items(), [2, 5]);
  }
  cage().userData.cage = record;
  // Edges: by the lines as they are drawn, on the surface and, with Points on surface off, between the control points.
  editor.setPart('edge'); let judged = 0;
  for (const on of [true, false]) {
    editor.setOnSurface(on); editor.update();
    const lines = on ? drawn(viewport, 'POLYLINE').map(line => line.attributes.points.split(' ').map(place => place.split(',').map(Number))) : drawn(viewport, 'LINE').map(({ attributes: a }) => [[+a.x1, +a.y1], [+a.x2, +a.y2]]);
    for (const line of lines) {
      // (A third of the way along it, a few pixels to the side.)
      const i = Math.floor((line.length - 1) / 3), [from, to] = [line[i], line[i + 1]], x = from[0] + (to[0] - from[0]) / 3, y = from[1] + (to[1] - from[1]) / 3, long = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const others = Math.min(...lines.filter(each => each !== line).flatMap(each => each.map(place => Math.hypot(place[0] - x, place[1] - y))));
      if (others < 16 || long < 1) continue;
      assert.equal(click(clay(0), { clientX: x - 3 * (to[1] - from[1]) / long, clientY: y + 3 * (to[0] - from[0]) / long }), true);
      editor.update(); judged++;
      const marked = drawn(viewport, on ? 'POLYLINE' : 'LINE').filter(each => each.attributes['data-chosen'] === 'true');
      assert.deepEqual([items().length, marked.length, on ? marked[0].attributes.points : marked[0].attributes.x1], [1, 1, on ? line.map(place => place.map(value => value.toFixed(1)).join(',')).join(' ') : line[0][0].toFixed(1)]);
    }
  }
  assert.ok(judged > 8, `${judged} edges`);
  const [kept] = items();
  assert.deepEqual([click(clay(0), { clientX: 790, clientY: 590, shiftKey: true }), items(), click(clay(0), { clientX: 790, clientY: 590 })], [true, [kept], false], 'beside no line');
  assert.equal(log.starts, 0, 'clicks change nothing of the Cage'); editor.setOnSurface(true);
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
const railsOf = (record, edges, twins) => Promise.resolve().then(() => builder.edit(record, { kind: 'slide', edges, ...(twins ? { twins } : {}) }));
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

test('let go at either end, the slid loop is merged into the one it reached, in the slide\'s own Undo step; where it cannot be, it stays short of the end', async () => {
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
  // A plain box's edge is no loop: it slides, and is said to go no farther than this while the hand is at the end. Let go
  // there it stays, short of the end, in its Undo step: no merge is asked.
  const { cage, editor, log, history } = await cagePage('box', undefined, railsOf);
  const record = cage().userData.cage;
  fire('keydown', { key: '2' }); editor.select([0]);
  editor.slideTo(-100);
  await settle(); await settle();
  assert.equal(log.said.at(-1), 'Slide · -95% of the way to the next loop · This is as far as it goes: a loop that stops part way round the cage is not merged');
  const farthest = cage().userData.cage;
  assert.notEqual(farthest, record);
  editor.slideTo(-100, true);
  await settle(); await settle();
  assert.deepEqual([same(cage().userData.cage, farthest), log.asked.length, log.starts, log.ends, history.canUndo, editor.toolsState.slide], [true, 0, 1, 1, true, { sliding: false }]);
  assert.equal(log.said.at(-1), 'Slide · 1 edge slid -95% of the way to the next loop · Ctrl+Z undoes');
  history.undo(); assert.equal(JSON.stringify(cage().userData.cage), JSON.stringify(record));
  // One that the helper refuses all the same, though it did not say so before, is put back where it began, with no step.
  const back = await cagePage('box', undefined, async (...asked) => ({ ...await railsOf(...asked), stops: undefined })), whole = back.cage().userData.cage;
  back.editor.setPart('edge'); back.editor.select([0]); back.editor.slideTo(-100);
  await settle(); await settle();
  assert.notEqual(back.cage().userData.cage, whole);
  back.editor.slideTo(-100, true);
  await settle(); await settle();
  assert.deepEqual([back.cage().userData.cage, back.log.asked.length, back.log.starts, back.log.ends, back.history.canUndo], [whole, 1, 1, 1, false]);
  assert.equal(back.log.said.at(-1), 'Slide · Only a whole loop can be merged with the next · This one stops part way round the cage · The loop is back where it was');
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

// Shift+drag on a Cage's chosen faces (the owner, 30 December: "If you select a face on a cage and hold Shift+drag it
// should do an extrude with move and rotate, if you hold Shift+drag with scale, it should do an inset command."): the
// gesture. Its sums are held in cage-pull.test.mjs, and the opened cells in cage-tools.test.mjs.
/** Lets the stand-in helper answer, and what waits for the page's next turn have it. */
const answered = async () => { for (let i = 0; i < 4; i++) await settle(); await new Promise(resolve => setTimeout(resolve)); await settle(); };
/** The gizmo pressed with Shift held, as tools.ts and main.ts have it: told of the pull, the gesture begun, the targets
 * moved from where they began, and let go or taken back. `to`: what the hand has done, and how far the pointer has gone. */
function shiftGizmo({ editor, history, cage }, way) {
  const now = { far: 0, factor: 1 };
  editor.holdPull({ way, far: () => now.far, factor: () => now.factor });
  editor.beginTransform(); history.begin();
  const start = editor.targets.map(target => captureTransform(target));
  const lay = delta => { for (const each of start) applyWeightedTransform(each, delta); editor.applyTransforms(); cageShown(cage()); editor.update(); };
  return {
    to(delta, far = 40, factor = 1) { Object.assign(now, { far, factor }); lay(delta); },
    end() { editor.endTransform(); history.commit(); editor.update(); },
    escape() { editor.cancelTransform(); lay(new THREE.Matrix4()); editor.endTransform(); history.commit(); editor.update(); },
  };
}
const travel = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
const about = (at, matrix) => travel(at.x, at.y, at.z).multiply(matrix).multiply(travel(-at.x, -at.y, -at.z));
/** The face of the points `ids`, by its number. */
const faceOf = (record, ids) => cageOuterFaces(record).findIndex(face => face.length === ids.length && face.every(id => ids.includes(id)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The Rounded box's upper face, and its points. */
const topOf = record => { const ids = record.verts.flatMap((at, id) => at[1] > 0 ? [id] : []); return { ids, face: faceOf(record, ids) }; };
/** Where each new point of `model` stands, in the world, beside the place `due(id)` of the point of `record` it left:
 * the farthest any is off, each paired with the nearest, in millimetres. */
function endsOff(mesh, record, model, ids, due) {
  const ends = model.verts.flatMap((_, id) => id >= record.verts.length ? [cagePointWorld(mesh, model, id)] : []), wanted = ids.map(due);
  assert.equal(ends.length, ids.length, 'an end for each point of the faces');
  return Math.max(...wanted.map(at => Math.min(...ends.map(end => end.distanceTo(at)))), ...ends.map(end => Math.min(...wanted.map(at => at.distanceTo(end)))));
}

// Seen failing on: the cells asked for only as the gizmo is let go; the pull left waiting for the hand's next move
// when the cells come; the ends moved from the handles' places and not from the points'; the points left moved too; the
// old face still chosen afterwards; a step for the cells and one for the move; the next pull's cells not asked ahead.
test('the gizmo\'s Move with Shift held pulls a new cell out of a chosen face, its end where the hand takes it, in one Undo step; its new face is chosen then, and the next pull starts at once', async () => {
  const page = await cagePage(), { cage, editor, history, log } = page;
  // (Moved, turned and scaled, as any shape may be.)
  cage().position.set(12, -4, 7); cage().scale.setScalar(1.5); cage().quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), .4); cage().updateMatrixWorld(); history.begin(); history.commit(); editor.update();
  const record = cage().userData.cage, before = JSON.stringify(record), { ids, face } = topOf(record), world = id => cagePointWorld(cage(), record, id);
  editor.setPart('face'); editor.select([face]);
  const undo = history.canUndo, pull = shiftGizmo(page, 'translate');
  assert.deepEqual([log.asked, cage().userData.cage === record], [[{ kind: 'open', faces: [cageOuterFaces(record)[face]] }], true], 'asked at the press, and nothing changed by it');
  pull.to(travel(5, 9, -3));
  assert.deepEqual([cage().userData.cage === record, log.said.at(-1)], [true, 'Extrude · Working']);
  await answered();
  // The cells have come: drawn where the hand is, without another move of it.
  const first = cage().userData.cage;
  assert.deepEqual([first.cells.length, first.verts.length, first.freeform, log.said.at(-1)], [2, 12, true, 'Extrude · Let go to keep the new cell, Escape to leave it']);
  assert.ok(endsOff(cage(), record, first, ids, id => world(id).add(new THREE.Vector3(5, 9, -3))) < 1e-9);
  pull.to(travel(1, 20, 2));
  const last = cage().userData.cage;
  assert.ok(endsOff(cage(), record, last, ids, id => world(id).add(new THREE.Vector3(1, 20, 2))) < 1e-9);
  assert.deepEqual(last.verts.slice(0, 8), record.verts, 'the points it left stay');
  assert.deepEqual([cageDragging(cage()), log.steps], [true, 0], 'drawn as a drag is');
  pull.end();
  assert.deepEqual([cage().userData.cage === last, cageDragging(cage()), history.canUndo, undo], [true, false, true, false]);
  const cap = editor.selection.items;
  assert.deepEqual([editor.part, cap.length, cageOuterFaces(last)[cap[0]].every(id => id >= 8)], ['face', 1, true], 'the new face');
  assert.equal(log.said.at(-1), 'Extrude · 1 new face chosen · Shift+drag pulls the next out of it · Ctrl+Z undoes');
  // The next pull's cells were asked for with that: neither Shift going down nor the press asks again, and it starts at once.
  assert.deepEqual(log.asked.slice(1), [{ kind: 'open', faces: [cageOuterFaces(last)[cap[0]]] }]);
  await answered(); fire('keydown', { key: 'Shift' });
  const next = shiftGizmo(page, 'translate');
  next.to(travel(0, 6, 0));
  assert.deepEqual([cage().userData.cage.cells.length, log.asked.length], [3, 2]);
  next.end();
  // Undo, one step each.
  history.undo(); assert.equal(JSON.stringify(cage().userData.cage), JSON.stringify(last));
  history.undo(); assert.deepEqual([JSON.stringify(cage().userData.cage) === before, history.canUndo], [true, false]);
  history.redo(); assert.equal(JSON.stringify(cage().userData.cage), JSON.stringify(last));
});

// Seen failing on: a turn that leaves the new cell flat on the form; one grown out at once, and not by the angle; the
// angle read afresh at each pose, so that a turn past half a turn grows it in again; the angle not followed while the
// cells are waited for.
test('the gizmo\'s Turn with Shift held grows the new cell out as it turns it, past a whole turn too', async () => {
  const page = await cagePage(), { cage, editor, log } = page, record = cage().userData.cage, { ids, face } = topOf(record), world = id => cagePointWorld(cage(), record, id);
  editor.setPart('face'); editor.select([face]);
  const middle = editor.targets.reduce((sum, target) => sum.add(target.position), new THREE.Vector3()).divideScalar(4), axis = new THREE.Vector3(1, 0, 0);
  const pull = shiftGizmo(page, 'rotate'), turned = degrees => about(middle, new THREE.Matrix4().makeRotationAxis(axis, degrees * Math.PI / 180));
  // (Turned on by 250 degrees before the cells come, a little at a time, as a hand does.)
  for (let degrees = 10; degrees <= 250; degrees += 20) pull.to(turned(degrees));
  await answered();
  const { opened } = await builder.edit(record, { kind: 'open', faces: [ids] }), step = new Map(opened.map(each => [each.source, new THREE.Vector3(...each.step).multiplyScalar(25)]));
  // Each point turned about the point it left's own place, as a drag turns it, and out by its share of its first step.
  const due = (degrees, grown) => id => world(id).applyMatrix4(turned(degrees)).addScaledVector(step.get(id), grown);
  const off = (degrees, grown) => endsOff(cage(), record, cage().userData.cage, ids, due(degrees, grown));
  assert.ok(off(250, 1) < 1e-9, `${off(250, 1)} mm off at 250 degrees`);
  for (const [degrees, grown] of [[330, 1], [365, 1], [300, 1], [200, 1], [90, 1], [20, 1], [5, .5], [-5, .5], [-60, 1]]) { pull.to(turned(degrees)); assert.ok(off(degrees, grown) < 1e-9, `${off(degrees, grown)} mm off at ${degrees} degrees`); }
  pull.end();
  assert.deepEqual([cage().userData.cage.cells.length, editor.selection.items.length, log.said.at(-1)], [2, 1, 'Extrude · 1 new face chosen · Shift+drag pulls the next out of it · Ctrl+Z undoes']);
});

// Seen failing on: Escape leaving the opened cage, or the new face chosen; a step for a pull that came to nothing; a
// pull brought back to its press left as a flat cell, and one that goes across its way a cell a hair deep (from half a pixel on:
// the second review of 30 December, a form of 15 cm³ then 23), and no cell for a turn under some eight degrees; one let go before its cells came forgotten, or made with where the
// hand was when it was first asked; made though the Cage, or the choice of a shape, has changed since; a refusal said
// again at each move, or the next press refused without asking.
test('Escape, or the hand back where it pressed, leaves no cell and no Undo step; one let go before its cells come is made as they come, unless the Cage has changed meanwhile; a refusal is said', async () => {
  const waits = [];
  const page = await cagePage('box', () => new Promise((resolve, reject) => waits.push({ resolve, reject }))), { scene, cage, editor, history, log } = page;
  const record = cage().userData.cage, { ids, face } = topOf(record), made = () => builder.edit(record, { kind: 'open', faces: [ids] }), world = id => cagePointWorld(cage(), record, id);
  editor.setPart('face'); editor.select([face]);
  const untouched = what => assert.deepEqual([cage().userData.cage === record, history.canUndo, editor.selection.items, editor.selection.indices.length], [true, false, [face], 4], what);
  // Escape, with the cells there.
  let pull = shiftGizmo(page, 'translate');
  waits.shift().resolve(made()); await answered();
  pull.to(travel(0, 12, 0)); assert.equal(cage().userData.cage.cells.length, 2);
  pull.escape(); untouched('Escape'); assert.equal(log.said.at(-1), 'Extrude cancelled · nothing changed');
  const at = editor.targets.map(target => target.position.clone());
  // The pointer gone far and the gizmo not moved by it, as across its arrow or short of a snap's first step: nothing.
  for (const way of ['translate', 'rotate']) {
    pull = shiftGizmo(page, way); pull.to(way === 'translate' ? travel(0, 12, 0) : about(world(ids[0]), new THREE.Matrix4().makeRotationZ(.4))); assert.equal(cage().userData.cage.cells.length, 2);
    pull.to(way === 'translate' ? travel(0, .01, 0) : new THREE.Matrix4(), 70); assert.equal(log.said.at(-1), 'Extrude · Drag to pull a new cell out of the face'); pull.end(); untouched(`${way}, moved nothing`);
  }
  // Hardly moved by it, by up to four pixels: nothing either. (By their size at the face.)
  const pixel = pixelAt(camera, at[0], 600); pull = shiftGizmo(page, 'translate');
  for (const [px, cells] of [[60, 2], [3.7, 1], [4.4, 2], [-3.7, 1], [2, 1]]) { pull.to(travel(0, px * pixel, 0), 70); assert.equal(cage().userData.cage.cells.length, cells, `${px} pixels`); }
  pull.end(); untouched('by two pixels');
  // A turn grows its cell out by itself, from the first degree on, however little that moves.
  pull = shiftGizmo(page, 'rotate'); for (const [angle, cells] of [[1.5, 2], [0, 1], [-1.5, 2], [0, 1]]) { pull.to(about(at[0], new THREE.Matrix4().makeRotationZ(angle * Math.PI / 180)), 70); assert.equal(cage().userData.cage.cells.length, cells, `${angle} degrees`); }
  pull.end(); untouched('not turned');
  // Back within four pixels of the press, and let go there: nothing. The cells are at hand by now, and nobody asks again.
  pull = shiftGizmo(page, 'translate');
  pull.to(travel(0, 12, 0), 60); assert.equal(cage().userData.cage.cells.length, 2);
  pull.to(travel(0, .4, 0), 4); assert.deepEqual([cage().userData.cage === record, log.said.at(-1)], [true, 'Extrude · Drag to pull a new cell out of the face']);
  assert.deepEqual(editor.selection.items, [face], 'the face chosen, while the hand is still at it');
  pull.to(travel(0, 9, 0), 45); assert.equal(cage().userData.cage.cells.length, 2, 'and out again');
  pull.to(travel(0, .4, 0), 3); pull.end(); untouched('back where it was pressed');
  assert.ok(editor.targets.every((target, i) => target.position.distanceTo(at[i]) < 1e-9), 'the gizmo back with the face');
  assert.equal(waits.length, 0);
  // Let go before the cells have come: made as they come, where the hand was let go, in one step.
  history.begin(); cage().userData.cage = { ...record }; history.commit(); editor.select([]); editor.update(); editor.select([face]);
  const steps = log.steps; pull = shiftGizmo(page, 'translate');
  pull.to(travel(0, 5, 0)); pull.to(travel(3, 14, 0)); pull.end();
  assert.deepEqual([cage().userData.cage.cells.length, log.said.at(-1)], [1, 'Extrude · Working']);
  waits.shift().resolve(made()); await answered();
  assert.deepEqual([cage().userData.cage.cells.length, log.steps - steps, editor.selection.items.length], [2, 1, 1]);
  assert.ok(endsOff(cage(), record, cage().userData.cage, ids, id => world(id).add(new THREE.Vector3(3, 14, 0))) < 1e-9);
  assert.ok(cageOuterFaces(cage().userData.cage)[editor.selection.items[0]].every(id => id >= 8));
  history.undo(); assert.equal(cage().userData.cage.cells.length, 1);
  // Let go early and pressed again before they come: the second says so and comes to nothing, and the first is made once the hand is free, where it was let go.
  for (const end of ['end', 'escape']) {
    waits.length = 0; editor.setPart('face'); cage().userData.cage = { ...record }; editor.update(); editor.select([face]); history.begin(); history.commit();
    const stood = log.steps, one = shiftGizmo(page, 'translate'); one.to(travel(0, 5, 0)); one.end();
    const two = shiftGizmo(page, 'translate'); assert.equal(log.said.at(-1), 'Extrude · The last pull is still being made'); two.to(travel(0, 21, 0));
    assert.equal(waits.length, 1); waits.shift().resolve(made()); await answered(); assert.equal(cage().userData.cage.cells.length, 1, 'the hand is still at it'); two[end](); await answered();
    assert.ok(endsOff(cage(), record, cage().userData.cage, ids, id => world(id).add(new THREE.Vector3(0, 5, 0))) < 1e-9, end); assert.equal(log.steps - stood, 1); history.undo(); assert.equal(cage().userData.cage.cells.length, 1, 'one step');
  }
  // Let go early, and the Cage changed, the page busy, or another shape selected, before they come: nothing is made, and it is said, but for the last.
  const early = async (meanwhile, back = () => {}) => {
    waits.length = 0; editor.setPart('face'); cage().userData.cage = { ...record }; editor.update(); editor.select([face]);
    const pulled = shiftGizmo(page, 'translate'); pulled.to(travel(0, 9, 0)); pulled.end(); log.said.push('-');
    meanwhile(); for (const wait of waits.splice(0)) wait.resolve(made()); await answered(); back();
    return log.said.at(-1);
  };
  const busy = 'Extrude · The Cage changed or the page was busy meanwhile, so nothing was done · Try again', cells = () => cage().userData.cage.cells.length;
  assert.deepEqual([await early(() => { cage().userData.cage = { ...record, blend: .4 }; }), cells()], [busy, 1]);
  assert.deepEqual([await early(() => { editable = false; }, () => { editable = true; }), cells()], [busy, 1]);
  assert.deepEqual([await early(() => { editingNow = true; }, () => { editingNow = false; }), cells()], [busy, 1]);
  assert.deepEqual([await early(() => { editor.setPart('edge'); }), cells()], [busy, 1]);
  assert.deepEqual([await early(() => { cage().position.x += 7; cage().updateMatrixWorld(); }, () => { cage().position.x -= 7; cage().updateMatrixWorld(); }), cells()], [busy, 1], 'the Cage moved');
  // Escape before they come: it is not made.
  let key; assert.equal(await early(() => { key = fire('keydown', { key: 'Escape' }); }), 'Extrude cancelled · nothing changed');
  assert.deepEqual([cells(), taken(key), editor.selection.items], [1, true, [face]]);
  // Another face chosen meanwhile: the pull is made, and that face is chosen still, by whatever number it now has.
  const later = cageOuterFaces(record).findLastIndex((other, f) => f !== face && other.some(id => !ids.includes(id))), theirs = cagePartPoints(record, 'face', later);
  await early(() => { editor.select([later]); }); assert.equal(cells(), 2);
  assert.deepEqual(editor.selection.items.map(item => cagePartPoints(cage().userData.cage, 'face', item).sort()), [[...theirs].sort()]); assert.notEqual(editor.selection.items[0], later, 'by another number');
  const mine = scene.objects[0], other = newCageMesh(cageForm('curl'), material, 'white');
  assert.deepEqual([await early(() => { scene.objects[0] = other; }, () => { scene.objects[0] = mine; }), cells(), other.userData.cage.cells.length], ['-', 1, cageForm('curl').cells.length]);
  // Refused: said once, with the Cage as it is; and the next press asks again.
  waits.length = 0; cage().userData.cage = { ...record }; editor.update(); editor.select([face]); history.begin(); history.commit();
  pull = shiftGizmo(page, 'translate'); pull.to(travel(0, 9, 0));
  for (const wait of waits.splice(0)) wait.reject(new Error('This cell would collapse.')); await answered();
  const why = 'Extrude · The cage is folded or squeezed flat here, and the tool cannot follow it · Pull its points apart a little, or choose elsewhere';
  assert.equal(log.said.at(-1), why); log.said.push('-');
  pull.to(travel(0, 15, 0)); pull.end();
  assert.deepEqual([log.said.at(-1), cells(), editor.selection.items], ['-', 1, [face]]);
  pull = shiftGizmo(page, 'translate'); assert.equal(waits.length, 1, 'asked again');
  waits.shift().resolve(made()); await answered(); pull.to(travel(0, 9, 0)); assert.equal(cells(), 2); pull.end();
  // Let go early, then refused: said as well.
  waits.length = 0; cage().userData.cage = { ...record }; editor.update(); editor.select([face]); pull = shiftGizmo(page, 'translate'); pull.to(travel(0, 9, 0)); pull.end();
  for (const wait of waits.splice(0)) wait.reject(new Error('This cell would collapse.')); await answered();
  assert.deepEqual([log.said.at(-1), cells()], [why, 1]);
});

// Seen failing on: the first pull tried again before the gizmo has heard that it was let go, while it still holds the page,
// and so dropped (the review of 30 December: tools.ts lets go a moment after the gesture is over); Escape in the middle of
// another gesture taking back the pull that waits, that gesture going on; nothing said where other faces were chosen since;
// the pulled faces taken for others because another of them was chosen last, or their twins, and so none chosen; a Cage no
// longer selected as the hand lets go left with the new cell in it. And since the second review of that day: the weights of
// what was chosen since lost; a pull that can no longer be made still in the way of the next, which was refused.
test('a pull that waits for its cells while something else goes on: it is made once the gizmo has let go, Escape is the gesture\'s that is under the hand, and what became of it is said', async () => {
  const waits = [], page = await cagePage('box', (record, wanted) => new Promise(resolve => waits.push(() => resolve(builder.edit(record, wanted))))), { cage, editor, history, log } = page;
  const record = cage().userData.cage, { face } = topOf(record), cells = () => cage().userData.cage.cells.length, answer = async () => { for (const wait of waits.splice(0)) wait(); await answered(); };
  const early = () => { waits.length = 0; editor.setPart('face'); cage().userData.cage = { ...record }; editor.update(); editor.select([face]); const pull = shiftGizmo(page, 'translate'); pull.to(travel(0, 9, 0)); pull.end(); assert.deepEqual([cells(), log.said.at(-1)], [1, 'Extrude · Working']); };
  // The gizmo's own next gesture, the page its own from the press until a moment after it is let go.
  early(); editable = false; const next = gizmo(page); next.to(travel(0, 0, 0)); await answer(); assert.equal(cells(), 1);
  next.end(); for (let i = 0; i < 6; i++) await null; editable = true; await answered(); assert.deepEqual([cells(), log.said.at(-1).split(' · ')[1]], [2, '1 new face chosen']);
  // Escape while the gizmo moves the face: the gizmo's (tools.ts), and the pull is made after it.
  early(); editable = false; const other = gizmo(page); other.to(travel(4, 0, 0)); assert.equal(taken(fire('keydown', { key: 'Escape' })), false); other.escape(); editable = true; await answer(); assert.equal(cells(), 2);
  // Escape while a Box is drawn: the Box's, and the pull is made as its cells come.
  early(); editable = false; assert.equal(taken(fire('keydown', { key: 'Escape' })), false); editable = true; await answer(); assert.equal(cells(), 2);
  // Other faces chosen since: made, those left chosen, by the weights that Paint gave them, and said.
  early(); editor.select([cageOuterFaces(record).findIndex((_, item) => item !== face)]); await answer(); assert.deepEqual([cells(), log.said.at(-1)], [2, 'Extrude · 1 new cell pulled out · Ctrl+Z undoes']);
  early(); const [some, more] = cageOuterFaces(record).flatMap((ids, item) => item === face ? [] : [[item, cagePartKey(ids)]]); editor.select([some[0], more[0]], [.25, 1]); await answer();
  assert.deepEqual([cells(), editor.chosen.map(({ id, weight }) => [cagePartKey(cagePartPoints(cage().userData.cage, 'face', Number(id))), weight])], [2, [[some[1], .25], [more[1], 1]]]);
  // The Cage as it was no longer there (undone, or another one selected): that pull cannot be made, and the next one is.
  for (const what of ['changed', 'another']) {
    early(); if (what === 'changed') cage().userData.cage = { ...record }; else page.scene.objects[0] = newCageMesh(cageForm('box'), material, 'white');
    // (Said so by whatever is begun next: a plain move too, which has nothing to say itself.)
    editor.update(); editor.setPart('face'); editor.select([face]); editor.update(); const hand = gizmo(page); hand.to(travel(0, 2, 0)); hand.escape(); assert.equal(log.said.at(-1), 'Extrude · The Cage changed meanwhile, so nothing was done · Try again', what);
    const pull = shiftGizmo(page, 'translate');
    pull.to(travel(0, 9, 0)); await answer(); pull.to(travel(0, 14, 0)); assert.equal(cells(), 2, what); pull.end(); await answered(); assert.deepEqual([cells(), log.said.at(-1).split(' · ')[1]], [2, '1 new face chosen'], what);
  }
  // The same faces chosen since, the other one last, or their twins on the other side: the new ends of just those are chosen.
  const all = cageOuterFaces(record), middle = item => all[item].reduce((sum, id) => sum + record.verts[id][0], 0) / 4, [left, right] = [0, 1].map(far => all.findIndex((_, item) => far ? middle(item) > .5 : middle(item) < -.5));
  const again = async (first, then) => {
    waits.length = 0; editor.select([]); cage().userData.cage = { ...record }; editor.update(); editor.select(first); const pull = shiftGizmo(page, 'translate'); pull.to(travel(3, 9, 0)); pull.end(); assert.equal(cells(), 1);
    editor.select(then); await answer(); return [cells(), (editor.selection?.items ?? []).map(item => { const now = cage().userData.cage, ids = cagePartPoints(now, 'face', item); return ids.every(id => id >= 8) && Math.round(ids.reduce((sum, id) => sum + now.verts[id][0], 0) / 4) + 0; }), log.said.at(-1).split(' · ').slice(0, 2).join(' · ')];
  };
  const [one, two] = (([a, b]) => middle(a) > middle(b) ? [a, b] : [b, a])([right, face]); assert.deepEqual([one, two], [right, face]);
  assert.deepEqual(await again([one, two], [two, one]), [3, [0, 1], 'Extrude · 2 new faces chosen']);
  editor.setSymmetry({ on: true, axis: 'x' }); assert.deepEqual(await again([right], [left]), [3, [-1], 'Extrude on both sides · 1 new face chosen']); editor.setSymmetry({ on: false });
  // Nothing chosen any more: made, and nothing is chosen.
  assert.deepEqual(await again([face], []), [2, [], 'Extrude · 1 new cell pulled out']);
  // The Cage selected no more as the hand lets go, its new cell in it: it is as it was, as the words say.
  waits.length = 0; editor.select([]); cage().userData.cage = { ...record }; const was = cage().userData.cage; editor.update(); editor.select([face]); history.begin(); history.commit();
  const pull = shiftGizmo(page, 'translate'); await answer(); pull.to(travel(0, 9, 0)); assert.equal(cells(), 2); const undo = history.canUndo;
  log.noCage = true; pull.end(); assert.deepEqual([cage().userData.cage === was, log.said.at(-1), history.canUndo], [true, 'Extrude · The Cage was let go of meanwhile, so nothing was done', undo]); log.noCage = false; editor.update();
});

// Seen failing on: the border drawn on the Cage itself while the hand scales; a border from scaling up; the lines of the
// faces that face away drawn; an Inset by the tool's own quarter whatever the hand said; two steps; lines left on the
// form afterwards; faces that cannot be inset said only as the hand lets go.
test('the gizmo\'s Scale with Shift held insets the chosen face by as much as it scales it down: its outline while the hand is at it, the cut in one Undo step as it lets go', async () => {
  const page = await cagePage(), { cage, editor, history, log, viewport } = page, record = cage().userData.cage, { ids, face } = topOf(record);
  const cuts = () => drawn(viewport, 'POLYLINE').filter(line => line.getAttribute('data-cut') === 'true').map(line => line.getAttribute('points')), whole = new THREE.Matrix4();
  editor.setPart('face'); editor.select([face]);
  let pull = shiftGizmo(page, 'scale');
  pull.to(whole, 3, .98); assert.deepEqual([cuts().length, log.said.at(-1)], [0, 'Inset · Scale the face down to give it a border']);
  pull.to(whole, 40, 1.4); assert.deepEqual([cuts().length, log.said.at(-1)], [0, 'Inset · Scale the face down to give it a border'], 'scaled up: nothing');
  pull.to(whole, 40, .7);
  const narrow = cuts();
  assert.deepEqual([narrow.length, log.said.at(-1), cage().userData.cage === record], [4, 'Inset · A border 15% of the face\'s width on each side · Let go to cut it in, Escape to leave it', true]);
  // (The words are what is drawn: of the top's width, from side to side, the lines leave 70%.)
  const outline = lines => { const xs = lines.flatMap(line => line.split(' ').map(place => Number(place.split(',')[0]))); return Math.max(...xs) - Math.min(...xs); };
  pull.to(whole, 80, .4);
  const wide = cuts(), across = lines => { const xs = lines.flatMap(line => line.split(' ').map(place => Number(place.split(',')[0]))); return Math.max(...xs) - Math.min(...xs); };
  assert.ok(wide.length === 4 && across(wide) < .8 * across(narrow), `${across(wide)} after ${across(narrow)}`);
  // Escape: no lines left, nothing asked but whether it can be done at all.
  pull.escape(); assert.deepEqual([cuts().length, history.canUndo, editor.selection.items, log.asked.map(asked => asked.kind), log.said.at(-1)], [0, false, [face], ['inset'], 'Inset cancelled · nothing changed']);
  // Let go: the cut, by what the hand said, in one step.
  pull = shiftGizmo(page, 'scale'); pull.to(whole, 80, .4); pull.end();
  assert.equal(cuts().length, 0);
  assert.deepEqual(log.asked.at(-1), { kind: 'inset', faces: [cageOuterFaces(record)[face]], amount: .6 });
  await answered(); editor.update();
  const inset = cage().userData.cage;
  assert.deepEqual([same(inset, builder.edit(record, { kind: 'inset', faces: [ids], amount: .6 }).model), log.steps, history.canUndo, editor.selection.items.length], [true, 1, true, 1]);
  assert.equal(log.said.at(-1), 'Inset · 1 new face chosen · W moves it · Ctrl+Z undoes');
  history.undo(); assert.deepEqual([cage().userData.cage.cells.length, history.canUndo], [1, false]);
  // Let go where it is scaled up, or hardly at all: nothing asked.
  editor.setPart('face'); editor.select([face]); const asked = log.asked.length;
  pull = shiftGizmo(page, 'scale'); pull.to(whole, 40, 1.4); pull.end(); await answered();
  assert.deepEqual([log.asked.length - asked, cage().userData.cage.cells.length, history.canUndo], [1, 1, false], 'only whether it can be done');
  // Two faces: one border round both, and none between them. (Seen from above, the side that faces the view alone.)
  const beside = cageOuterFaces(record).findIndex((other, f) => f !== face && other.filter(id => ids.includes(id)).length === 2);
  editor.select([face, beside]); pull = shiftGizmo(page, 'scale'); pull.to(whole, 40, .7);
  assert.deepEqual([cuts().length, log.said.at(-1)], [3, 'Inset · A border 15% of the face\'s width on each side · Let go to cut it in, Escape to leave it']);
  pull.escape();
});

// Seen failing on: a refusal waited for until the cut; the lines drawn all the same; said again at each move.
test('faces that cannot be inset are said while the hand is still scaling, and no border is drawn for them', async () => {
  const page = await cagePage('box', (record, wanted) => wanted.kind === 'inset' ? Promise.reject(new Error('Select one connected region of faces.')) : Promise.resolve(builder.edit(record, wanted)));
  const { cage, editor, log, viewport } = page, { face } = topOf(cage().userData.cage), whole = new THREE.Matrix4();
  editor.setPart('face'); editor.select([face]);
  const pull = shiftGizmo(page, 'scale'); pull.to(whole, 40, .7); await answered(); editor.update();
  const cuts = () => drawn(viewport, 'POLYLINE').filter(line => line.getAttribute('data-cut') === 'true').length;
  assert.deepEqual([log.said.at(-1), cuts()], ['Inset · Select one connected region of faces.', 0]);
  log.said.push('-'); pull.to(whole, 60, .5); assert.deepEqual([log.said.at(-1), cuts()], ['-', 0]);
  pull.end(); await answered();
  assert.deepEqual([log.said.at(-1), log.asked.length, cage().userData.cage.cells.length], ['-', 1, 1], 'and not asked again');
});

// Seen failing on: a chosen face let go at the press, so that a drag pulls nothing; one not chosen left out of the pull, or
// pulled with those chosen still from the last one; its cells asked for with theirs; a press let go without a drag leaving
// a chosen face chosen; the pull's way read from the view and not from the face; the
// drag ended as the faces are numbered anew; the gizmo's targets left behind.
test('a face dragged by its square with Shift held is pulled straight out, or in, a chosen one with the others and another by itself; let go without a drag, Shift adds it or takes it out', async () => {
  const page = await cagePage(), { cage, editor, history, log, viewport } = page;
  // (Tilted, so that the upper face looks to the right of the view as well as up at it.)
  cage().quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 4); cage().updateMatrixWorld(); editor.update(); history.begin(); history.commit();
  const record = cage().userData.cage, { ids, face } = topOf(record), world = id => cagePointWorld(cage(), record, id), faces = cageOuterFaces(record);
  editor.setPart('face'); editor.update();
  const square = f => partHandle(viewport, 'cageFace', f), move = (from, dx, dy = 0) => { fire('pointermove', { pointerId: 1, buttons: 1, clientX: from.clientX + dx, clientY: from.clientY + dy }); cageShown(cage()); editor.update(); };
  const hold = f => { const from = press(square(f), { shiftKey: true }); square(f).onpointerdown(from); return from; }, letGo = (from, dx = 0) => fire('pointerup', { pointerId: 1, clientX: from.clientX + dx, clientY: from.clientY });
  assert.match(square(face).title, /Shift\+drag pulls a new cell out/);
  // Without a drag: added at the press, and taken out as it is let go.
  let from = hold(face); assert.deepEqual(editor.selection.items, [face]); letGo(from); assert.deepEqual([editor.selection.items, log.starts], [[face], 0]);
  from = hold(face); assert.deepEqual(editor.selection.items, [face], 'chosen still: it may be about to be pulled'); move(from, 3); letGo(from, 3);
  assert.deepEqual([editor.selection, log.starts, history.canUndo], [null, 0, false], 'a tremble is no drag');
  // Dragged: not chosen before, it is by the press, and is pulled out along its own first step as the hand goes that way.
  from = hold(face); await answered();
  const unit = new THREE.Vector3(1, 1, 0).normalize(), out = () => {
    const next = cage().userData.cage, ends = next.verts.slice(8).map((_, i) => cagePointWorld(cage(), next, 8 + i)), middle = list => list.reduce((sum, at) => sum.add(at), new THREE.Vector3()).divideScalar(4);
    return middle(ends).sub(middle(ids.map(world)));
  };
  move(from, 50); const far = out();
  assert.ok(far.length() > 5 && far.clone().normalize().distanceTo(unit) < 1e-6, `${far.toArray()}`);
  const said = /^Extrude · ([\d.]+) mm out · Let go to keep the new cell, Escape to leave it$/.exec(log.said.at(-1));
  assert.ok(Math.abs(Number(said?.[1]) - far.length()) < .06, `${log.said.at(-1)}, ${far.length()} mm out`);
  assert.deepEqual([log.starts, log.ends, cageDragging(cage()), editor.interacting], [1, 0, true, true]);
  // The gizmo goes with it: each target as far as its face.
  const gone = editor.targets.reduce((sum, target) => sum.add(target.position), new THREE.Vector3()).divideScalar(4);
  move(from, 100); const more = editor.targets.reduce((sum, target) => sum.add(target.position), new THREE.Vector3()).divideScalar(4).sub(gone);
  assert.ok(out().sub(far).distanceTo(more) < 1e-6 && Math.abs(out().length() - 2 * far.length()) < 1e-6);
  // The other way: in.
  move(from, -30); assert.ok(out().normalize().distanceTo(unit.clone().negate()) < 1e-6); assert.match(log.said.at(-1), /^Extrude · [\d.]+ mm in · /);
  move(from, 60); letGo(from, 60);
  assert.deepEqual([log.starts, log.ends, history.canUndo, cage().userData.cage.cells.length, editor.selection.items.length, editor.interacting], [1, 1, true, 2, 1, false]);
  history.undo(); assert.deepEqual([JSON.stringify(cage().userData.cage) === JSON.stringify(record), history.canUndo], [true, false]);
  // Escape: as it was, the face chosen; the release after it lets go of nothing.
  await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face'); editor.select([face]); editor.update();
  from = hold(face); await answered(); move(from, 40); assert.equal(cage().userData.cage.cells.length, 2);
  fire('keydown', { key: 'Escape' }); letGo(from, 40);
  assert.deepEqual([JSON.stringify(cage().userData.cage) === JSON.stringify(record), history.canUndo, editor.selection.items, editor.interacting], [true, false, [face], false]);
  // Two faces side by side, pulled by one of them: both as far, each its own way, the side between them one.
  editor.update(); const beside = faces.findIndex((other, f) => f !== face && square(f) && !square(f).hidden && other.filter(id => ids.includes(id)).length === 2);
  from = hold(beside); assert.deepEqual(editor.selection.items, [face, beside]); letGo(from); assert.deepEqual(editor.selection.items, [face, beside]);
  from = hold(beside); assert.deepEqual(editor.selection.items, [face, beside]); await answered(); move(from, 50, 50);
  const both = cage().userData.cage; assert.deepEqual([both.cells.length, both.verts.length], [3, 14]);
  assert.ok(both.verts.slice(8).every((_, i) => record.verts.every((_, id) => cagePointWorld(cage(), both, 8 + i).distanceTo(world(id)) > 4)), 'neither is flat');
  letGo(from); assert.deepEqual([editor.selection.items.length, log.said.at(-1)], [2, 'Extrude · 2 new faces chosen · Shift+drag pulls the next out of them · Ctrl+Z undoes']);
  // One that is not chosen, while another is (the last pull's, as a rule): it alone, its cells asked for at the press.
  history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face'); editor.select([face]); editor.update(); await answered();
  from = hold(beside); assert.deepEqual(log.asked.at(-1).faces.map(cagePartKey), [cagePartKey(faces[beside])]); await answered(); const asked = log.asked.length; move(from, 50, 50);
  const alone = cage().userData.cage; assert.deepEqual([alone.cells.length, alone.verts.length, editor.selection.items.length, log.asked.length], [2, 12, 1, asked]);
  assert.ok(faces[beside].every(id => alone.cells[1].includes(id)), 'out of that one');
  letGo(from, 50); assert.deepEqual([editor.selection.items.length, log.said.at(-1)], [1, 'Extrude · 1 new face chosen · Shift+drag pulls the next out of it · Ctrl+Z undoes']);
  // One that looks straight at the eye shows no way across the screen: up is out, and the footer says so while the hand has not gone far.
  const flat = await cagePage(), upper = topOf(flat.cage().userData.cage); flat.editor.setPart('face'); flat.editor.select([upper.face]); flat.editor.update(); await answered();
  const dot = partHandle(flat.viewport, 'cageFace', upper.face), at = press(dot, { shiftKey: true }), go = (dx, dy) => { fire('pointermove', { pointerId: 1, buttons: 1, clientX: at.clientX + dx, clientY: at.clientY + dy }); cageShown(flat.cage()); flat.editor.update(); };
  dot.onpointerdown(at); await answered(); go(0, -40); assert.match(flat.log.said.at(-1), /^Extrude · [\d.]+ mm out · /); go(0, 40); assert.match(flat.log.said.at(-1), /^Extrude · [\d.]+ mm in · /);
  for (const [dx, dy] of [[0, 0], [60, 0]]) { go(dx, dy); assert.deepEqual([flat.log.said.at(-1), flat.cage().userData.cage.cells.length], ['Extrude · Drag up to pull a new cell out of the face, down to push in', 1], `${dx} across`); }
  fire('pointerup', { pointerId: 1, clientX: at.clientX + 60, clientY: at.clientY }); assert.deepEqual([flat.history.canUndo, flat.editor.interacting], [false, false]);
});

// Seen failing on: the way out taken from the middle of the whole Cage, which in a limb may be into it (the second review of 30
// December: 17 of the horned form's 50 faces, so that a face dragged outward was pushed in); from the middle of the face's own
// cell; as its surface faces, which put two more in, and sent the rest another way than once the cells had come; and by the
// order of its points alone, which on a cage turned over as a whole is the wrong way round.
test('a face dragged by its square before its cells have come goes as it does once they have: out as the hand goes out, in a limb too, on a cage turned over too, with Points on surface on and off', async () => {
  const eye = [camera.position.clone(), camera.up.clone()], over = { ...cageForm('horns'), verts: cageForm('horns').verts.map(([x, y, z]) => [-x, y, z]), freeform: true }; delete over.frozen; let judged = 0, turned = 0, aslant = 0;
  for (const [form, from, surface] of [['horns', [0, 30, 115], false], ['horns', [70, 60, 80], false], ['horns', [-90, 40, 60], false], ['horns', [-90, 40, 60], true], ['handle', [70, 60, 80], true], [over, [70, 60, 80], true], [over, [-90, 40, 60], false]]) {
    camera.position.set(...from); camera.up.set(0, 1, 0); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    const at = place => { const on = place.clone().project(camera); return new THREE.Vector2((on.x + 1) / 2 * 800, (1 - on.y) / 2 * 600); }, name = typeof form === 'string' ? form : 'horns turned over', ends = [];
    // (A page for each: the cells once come are kept for the face they are of.)
    for (const late of [false, true]) {
      const waits = [], page = await cagePage(form, (record, wanted) => new Promise(resolve => waits.push(() => resolve(builder.edit(record, wanted))))), { cage, editor, viewport } = page, record = cage().userData.cage; editor.setOnSurface(surface); editor.setPart('face'); editor.update();
      const middle = ids => ids.reduce((sum, id) => sum.add(cagePointWorld(cage(), record, id)), new THREE.Vector3()).divideScalar(ids.length), whole = middle(record.verts.map((_, id) => id)), { faceNormals } = cageBuilt(cage()).parts;
      const come = async () => { assert.equal(waits.length, 1); waits.pop()(); await answered(); };
      for (const [face, ids] of cageOuterFaces(record).entries()) {
        const square = partHandle(viewport, 'cageFace', face); if (!square || square.hidden || square.dataset.stack) continue;
        const out = builder.edit(record, { kind: 'open', faces: [[...ids]] }).opened.reduce((sum, { step }) => sum.add(new THREE.Vector3(...step)), new THREE.Vector3()).normalize(), way = at(middle(ids).add(out)).sub(at(middle(ids))); if (way.length() < 3) continue;
        const down = press(square, { shiftKey: true }), go = way.normalize().multiplyScalar(40); square.onpointerdown(down); if (!late) await come();
        fire('pointermove', { pointerId: 1, buttons: 1, clientX: down.clientX + go.x, clientY: down.clientY + go.y }); if (late) await come();
        const now = cage().userData.cage, end = now.verts.slice(record.verts.length).map((_, i) => cagePointWorld(cage(), now, record.verts.length + i)); assert.equal(end.length, 4);
        const gone = end.reduce((sum, place) => sum.add(place), new THREE.Vector3()).divideScalar(4).sub(middle(ids)).dot(out); assert.ok(gone > 1, `face ${face} of ${name} from ${from}: ${gone} mm out`);
        fire('keydown', { key: 'Escape' }); fire('pointerup', { pointerId: 1, clientX: down.clientX, clientY: down.clientY }); assert.equal(cage().userData.cage, record); editor.select([]); editor.update();
        if (!late) { ends[face] = end; continue; }
        if (out.dot(middle(ids).sub(whole)) < 0) turned++; if (surface && out.angleTo(new THREE.Vector3().fromArray(faceNormals, 3 * face)) > .1) aslant++;
        const apart = Math.max(...end.map((place, k) => place.distanceTo(ends[face][k]))); assert.ok(apart < 1e-6, `face ${face} of ${name} from ${from}: ${apart} mm from where it goes with its cells there`); judged++;
      }
    }
  }
  camera.position.copy(eye[0]); camera.up.copy(eye[1]); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  assert.ok(judged > 60 && turned > 3 && aslant > 10, `${judged} judged, ${turned} in a limb, ${aslant} whose surface faces another way`);
});

// The keys are kept off by `interacting` (main-arrange.ts, which leaves every key alone while a gesture is under way); the
// menu's Undo by another finger, or by a pen while the hand is at it, is not.
// Seen failing on: the pull's cage put into the Cage that Undo made; a step for it; the gesture left open.
test('Undo in the middle of a pull takes back the step before it, and the pull comes to nothing: by a face\'s square and by the gizmo, before its cells have come and after; the next one is pulled as ever', async () => {
  for (const way of ['square', 'gizmo']) for (const early of [true, false]) {
    const page = await cagePage(), { cage, editor, history, log, viewport } = page, before = JSON.stringify(cage().userData.cage);
    // (A step to take back: one corner moved.)
    history.begin(); cage().userData.cage = { ...cage().userData.cage, verts: cage().userData.cage.verts.map((at, id) => id ? at : at.map(value => 1.2 * value)) }; history.commit(); await cagesSettled([cage()]); cageShown(cage());
    const { face } = topOf(cage().userData.cage), start = () => {
      editor.setPart('face'); editor.select([face]); editor.update();
      if (way === 'gizmo') { const pull = shiftGizmo(page, 'translate'); return { to: far => pull.to(travel(0, far, 0)), end: () => pull.end() }; }
      const dot = partHandle(viewport, 'cageFace', face), at = press(dot, { shiftKey: true }); dot.onpointerdown(at);
      return { to(far) { fire('pointermove', { pointerId: 1, buttons: 1, clientX: at.clientX, clientY: at.clientY - far }); cageShown(cage()); editor.update(); }, end: () => { fire('pointerup', { pointerId: 1, clientX: at.clientX, clientY: at.clientY }); editor.update(); } };
    };
    const pull = start(); if (!early) await answered();
    pull.to(20); if (way === 'square') assert.equal(editor.interacting, true); assert.equal(cage().userData.cage.cells.length, early ? 1 : 2);
    history.undo(); editor.update(); const now = () => [JSON.stringify(cage().userData.cage) === before, history.canUndo, cageDragging(cage())];
    assert.deepEqual(now(), [true, false, false], `${way} ${early}`); pull.to(30); await answered(); pull.to(35); assert.deepEqual(now(), [true, false, false], `${way} ${early}: the hand goes on`);
    pull.end(); await answered(); assert.deepEqual([...now(), editor.interacting, editor.selection, log.said.at(-1)], [true, false, false, false, null, way === 'gizmo' ? 'Extrude · The Cage was let go of meanwhile, so nothing was done' : 'Extrude cancelled · nothing changed'], `${way} ${early}: let go`);
    history.redo(); assert.notEqual(JSON.stringify(cage().userData.cage), before, 'and Redo has it'); history.undo(); await cagesSettled([cage()]); cageShown(cage());
    // The next one.
    const next = start(); await answered(); next.to(20); next.end(); await answered(); assert.deepEqual([cage().userData.cage.cells.length, history.canUndo, editor.selection.items.length], [2, true, 1], `${way} ${early}: the next, ${log.said.at(-1)}`);
  }
});

// Seen failing on: any face of the Cage's clay pulled, chosen or not; a pull begun under Box, Lasso or Paint, by the
// gizmo's own press, or with Ctrl held; the view turned by the first pixels; the release taken for a click, which would
// let the new face go; the view never told of the release; a second press refused.
test('a chosen face dragged by its own clay with Shift held is pulled as by its square; a press elsewhere is the view\'s, and the end of a pull is no click', async () => {
  const page = await cagePage(), { cage, editor, history, log, canvas } = page;
  cage().quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 4); cage().updateMatrixWorld(); editor.update(); history.begin(); history.commit();
  const record = cage().userData.cage, { face } = topOf(record), { skin } = cageBuilt(cage());
  // A place of a face's clay near one of its corners, and where it is on the page.
  const clay = f => new THREE.Vector3(...skin.at.subarray(3 * skin.charts[skin.side ** 2 * f + skin.side + 1])).applyMatrix4(cage().matrixWorld);
  let under = clay(face); log.clayAt = () => under && { object: cage(), point: under };
  const at = clay(face).project(camera), x = (at.x + 1) / 2 * 800, y = (1 - at.y) / 2 * 600;
  const down = (more = {}) => fire('pointerdown', { pointerId: 5, button: 0, buttons: 1, shiftKey: true, target: canvas, clientX: x, clientY: y, ...more });
  const move = (dx, more = {}) => { let stopped = 0; for (const listener of windowListeners.pointermove) listener({ pointerId: 5, buttons: 1, isPrimary: true, shiftKey: true, clientX: x + dx, clientY: y, target: canvas, preventDefault() {}, stopPropagation() { stopped++; }, stopImmediatePropagation() { stopped++; }, ...more }); cageShown(cage()); editor.update(); return stopped > 0; };
  const up = (more = {}) => { let stopped = 0; for (const listener of windowListeners.pointerup) listener({ pointerId: 5, button: 0, target: canvas, preventDefault() {}, stopPropagation() { stopped++; }, stopImmediatePropagation() { stopped++; }, ...more }); return stopped > 0; };
  const click = () => editor.pickOn(cage(), under, { clientX: x, clientY: y, shiftKey: true });
  editor.setPart('face'); editor.select([face]); editor.update();
  // The view's own: another face's clay, another shape's, none; another button, Ctrl, no Shift; under Box, Lasso or Paint; while the page is busy; points picked.
  const views = what => { down(what?.press); const taken = move(30); up(); assert.deepEqual([taken, log.starts], [false, 0], JSON.stringify(what)); };
  under = clay(faceOf(record, record.verts.flatMap((v, id) => v[1] < 0 ? [id] : []))); views('another face'); under = null; views('no clay'); under = clay(face);
  log.clayAt = () => ({ object: new THREE.Mesh(), point: under }); views('another shape'); log.clayAt = () => under && { object: cage(), point: under };
  views({ press: { button: 2 } }); views({ press: { ctrlKey: true } }); views({ press: { shiftKey: false } }); views({ press: { isPrimary: false } }); views({ press: { target: new Element('div') } });
  log.canPress = false; views('Box'); log.canPress = true; editable = false; views('busy'); editable = true;
  // (Nor where the gizmo has had the press, over the clay: it is the gizmo's pull.)
  const grip = shiftGizmo(page, 'translate'); down(); assert.deepEqual([move(30), log.starts], [false, 0], 'the gizmo\'s'); up(); grip.end(); await answered();
  editor.selectPoints([1]); views('points'); editor.setPart('face'); editor.select([face]); editor.update();
  // A press alone: its tremble turns nothing, and the click takes the face out, as Shift does.
  down(); assert.deepEqual([move(3), log.starts], [true, 0]); assert.equal(up(), false);
  assert.equal(click(), true); assert.equal(editor.selection, null);
  // Dragged along the face, across the way that it goes: up to a few pixels off that, no cell a hair deep.
  editor.select([face]); editor.update(); down(); await answered();
  const way = onScreen(clay(face).add(new THREE.Vector3(1, 1, 0))).map((value, k) => value - [x, y][k]), long = Math.hypot(...way), [u, v] = way.map(value => value / long);
  for (const [off, cells] of [[0, 1], [2, 1], [-2, 1], [6, 2], [1, 1]]) { move(0, { clientX: x + 60 * v + off * u, clientY: y - 60 * u + off * v }); assert.equal(cage().userData.cage.cells.length, cells, `${off} off`); }
  assert.match(log.said.at(-1), /^Extrude · Drag to pull a new cell out of the face/); up(); assert.deepEqual([cage().userData.cage === record, log.ends, editor.selection.items], [true, 1, [face]]); log.starts = log.ends = 0;
  // Dragged: the new cell out of the face, along its first step.
  editor.select([face]); editor.update(); down(); await answered(); assert.equal(move(60), true);
  assert.deepEqual([cage().userData.cage.cells.length, log.starts, editor.interacting, log.navigation], [2, 1, true, false]);
  assert.match(log.said.at(-1), /^Extrude · [\d.]+ mm out · /);
  // Let go: kept, and the view hears of the release; the click that it would be is no click.
  assert.equal(up(), false, 'the view counts the pointers that are down');
  const cap = editor.selection.items; assert.deepEqual([cap.length, log.ends, log.navigation, history.canUndo], [1, 1, true, true]);
  history.undo();
  // (selection.ts asks for the click as the view hears of the release: after the window's listeners on its way down, before those on its way up.)
  await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face'); editor.select([face]); editor.update();
  down(); await answered(); move(60); const chosen = () => editor.selection.items;
  for (const listener of windowListeners.pointerup.filter(each => capturing.has(each))) listener({ pointerId: 5, button: 0, target: canvas, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  const now = chosen(); assert.equal(click(), true); assert.deepEqual([chosen(), now.length], [now, 1], 'the end of the pull lets nothing go');
  up(); assert.equal(editor.pickOn(null, undefined, { clientX: x, clientY: y, shiftKey: false }), false, 'and the next click is a click');
  // A button let go where the page did not hear of it: the next move is no pull.
  history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face'); editor.select([face]); editor.update(); const starts = log.starts;
  down(); assert.deepEqual([move(40, { buttons: 0 }), log.starts - starts], [false, 0]);
  // The face let go by a key between the press and the drag: nothing is pulled, and the view does not turn under the held press either.
  down(); editor.select([]); assert.deepEqual([move(40), log.starts - starts, editor.interacting], [true, 0, false]); up();
});

// Seen failing on: the pull kept when the window loses the focus, when a touch is taken away, or when its capture is; one
// that follows, or is ended by, another pointer; left holding the view; the next pull refused.
test('a pull that the browser breaks off leaves the Cage as it was: the focus lost, a touch taken away, its capture gone; another pointer neither moves it nor ends it', async () => {
  const page = await cagePage(), { cage, editor, history, log, viewport, canvas } = page;
  cage().quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 4); cage().updateMatrixWorld(); editor.update(); history.begin(); history.commit();
  const record = cage().userData.cage, { face } = topOf(record), { skin } = cageBuilt(cage()); editor.setPart('face'); editor.select([face]); editor.update();
  const clay = new THREE.Vector3(...skin.at.subarray(3 * skin.charts[skin.side ** 2 * face + skin.side + 1])).applyMatrix4(cage().matrixWorld), [x, y] = onScreen(clay); log.clayAt = () => ({ object: cage(), point: clay });
  const square = partHandle(viewport, 'cageFace', face), overlay = viewport.children.find(child => child.children.includes(square)), cells = () => cage().userData.cage.cells.length;
  const ways = { 'the focus': () => fire('blur', {}), 'the touch': id => fire('pointercancel', { pointerId: id }), 'the capture': () => { for (const listener of overlay.listeners.lostpointercapture) listener({}); } };
  for (const by of ['square', 'clay']) for (const [name, breakOff] of Object.entries(ways)) {
    const id = by === 'square' ? 1 : 5, move = (dx, pointerId = id) => fire('pointermove', { pointerId, buttons: 1, shiftKey: true, clientX: x + dx, clientY: y, target: canvas });
    if (by === 'square') square.onpointerdown({ ...press(square, { shiftKey: true }), clientX: x, clientY: y }); else fire('pointerdown', { pointerId: id, button: 0, buttons: 1, shiftKey: true, target: canvas, clientX: x, clientY: y });
    await answered(); move(50); const drawnAt = JSON.stringify(cage().userData.cage); assert.deepEqual([cells(), editor.interacting, log.navigation], [2, true, false], `${by}, ${name}`);
    // Another finger: its moves are not the pull's, and it is lifted, or taken away, without ending it.
    move(200, 9); fire('pointerup', { pointerId: 9, target: canvas }); fire('pointercancel', { pointerId: 9 });
    assert.deepEqual([JSON.stringify(cage().userData.cage) === drawnAt, editor.interacting], [true, true], `${by}, another pointer`);
    breakOff(id);
    assert.deepEqual([same(cage().userData.cage, record), history.canUndo, editor.interacting, log.navigation, editor.selection.items, log.said.at(-1), cageDragging(cage())], [true, false, false, true, [face], 'Extrude cancelled · nothing changed', false], `${by}, ${name}`);
    // (The button let go afterwards is no click, and the next pull goes as ever.)
    move(80); fire('pointerup', { pointerId: id, target: canvas }); assert.deepEqual([cells(), editor.selection.items], [1, [face]]);
  }
});

// Seen failing on: "Working" left standing for good, or "Another tool is still at work", said to the next one asked for (the
// second review of 30 December); said over what the footer says by then of something else; nothing said where the Cage is
// selected still.
test('a tool, a pull or a slide whose Cage is let go of while it is at work says so where it still says "Working"; over newer words it says nothing', async () => {
  for (const newer of [false, true, 'another tool']) for (const kind of ['tool', 'pull', 'slide']) {
    const waits = [], wait = () => new Promise(resolve => waits.push(resolve)), page = await cagePage(kind === 'slide' ? cutBox() : 'box', wait, wait), { cage, editor, log } = page;
    const record = cage().userData.cage; editor.setPart(kind === 'slide' ? 'edge' : 'face'); editor.select([kind === 'slide' ? ringOf(record)[0] : topOf(record).face]);
    if (kind === 'tool') editor.useTool('extrude'); else if (kind === 'slide') editor.slideTo(30); else { const pull = shiftGizmo(page, 'translate'); pull.to(travel(0, 9, 0)); pull.end(); }
    const name = kind === 'slide' ? 'Slide' : 'Extrude'; assert.equal(log.said.at(-1), `${name} · Working`);
    if (newer === 'another tool' && kind !== 'pull') { editor.setPart('face'); editor.select([0]); editor.useTool('inset'); assert.equal(log.said.at(-1), 'Inset · Another tool is still at work'); }
    log.noCage = true; editor.syncTools(); if (newer === true) log.said.push('Ball 1 · Position');
    for (const answer of waits.splice(0)) answer(kind === 'slide' ? builder.edit(record, { kind: 'slide', edges: [cageOuterEdges(record)[ringOf(record)[0]]] }) : builder.edit(record, { kind: kind === 'tool' ? 'extrude' : 'open', faces: [topOf(record).ids] }));
    await answered();
    assert.deepEqual([log.said.at(-1), cage().userData.cage === record], [newer === true ? 'Ball 1 · Position' : `${name} · The Cage was let go of meanwhile, so nothing was done`, true], `${kind}, ${newer}`);
  }
});

// Seen failing on: nothing drawn for a face whose middle looks away; its border drawn whole, round the back of the form;
// drawn for a face none of which looks at the eye; only the chosen one and not its twin.
test('a chosen face whose middle looks away is marked as far as it is in sight, its twin too; one that looks away whole is not', async () => {
  const page = await cagePage('horns'), { cage, editor, viewport } = page, record = cage().userData.cage, built = cageBuilt(cage()), { skin, parts } = built, side = skin.side;
  // (Turned over to one side, so that a face and its twin are not seen alike.)
  cage().quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), .5); cage().updateMatrixWorld(); editor.setPart('face'); editor.update();
  const eye = camera.position, faces = cageOuterFaces(record), fills = () => drawn(viewport, 'POLYGON').map(fill => fill.attributes.points.split(' ').map(place => place.split(',').map(Number)));
  const turned = (at, out) => new THREE.Vector3(...eye.toArray()).sub(at).dot(out) <= 0, place = slot => new THREE.Vector3(...skin.at.subarray(3 * skin.charts[slot], 3 * skin.charts[slot] + 3)).applyMatrix4(cage().matrixWorld);
  let part = 0, none = 0;
  faces.forEach((_, f) => {
    if (!turned(new THREE.Vector3(...parts.faces.subarray(3 * f, 3 * f + 3)).applyMatrix4(cage().matrixWorld), new THREE.Vector3(...parts.faceNormals.subarray(3 * f, 3 * f + 3)).applyQuaternion(cage().quaternion))) return;
    // The tiles of its patch that look at the eye (they go round the other way from the form's own facing: the engine's charts).
    const first = side * side * f, seen = [];
    for (let row = 0; row < side - 1; row++) for (let i = 0; i < side - 1; i++) {
      const [a, b, c, d] = [0, 1, side + 1, side].map(more => place(first + side * row + i + more)), out = c.clone().sub(a).cross(d.clone().sub(b));
      if (!turned(a.clone().add(b).add(c).add(d).multiplyScalar(.25), out)) seen.push(...[a, b, c, d].map(onScreen));
    }
    editor.select([f]); editor.update();
    const shown = fills();
    if (!seen.length) { none++; assert.equal(shown.length, 0, `face ${f}`); return; }
    part++; assert.equal(shown.length, 1, `face ${f}`);
    // Every place of the mark is a corner of a tile in sight, and no more than those are drawn.
    assert.ok(shown[0].every(([x, y]) => seen.some(at => Math.hypot(at[0] - x, at[1] - y) < .1)), `face ${f}: only what is in sight`);
    assert.ok(shown[0].length < 4 * (side - 1) || seen.length === 4 * (side - 1) ** 2, `face ${f}: not its whole border`);
  });
  assert.ok(part >= 5 && none >= 5, `${part} in part, ${none} not at all`);
  // With Symmetry, the twin of one that looks at the eye, where it looks away itself but is in sight in part.
  editor.setSymmetry({ on: true }); const twins = cageTwinParts(record, 'face', cageMirror(record, 'x').twins);
  let pairs = 0;
  faces.forEach((_, f) => {
    if (twins[f] < 0 || twins[f] === f) return;
    editor.setSymmetry({ on: false }); editor.select([twins[f]]); editor.update(); const alone = fills();
    editor.select([f]); editor.update(); const one = fills();
    editor.setSymmetry({ on: true }); editor.update(); const both = fills();
    assert.deepEqual([...both].sort(), [...one, ...alone].sort(), `face ${f} and its twin`); if (one.length !== alone.length) pairs++;
  });
  assert.ok(pairs > 0, `${pairs} where only one of the two is in sight`);
});

// Seen failing on: a cell pulled out whatever the tool; the way the hand goes counted, and not how far; the border as wide
// as twice the hand's way, or half; by the face's points and not its width on the surface; cells asked for as Shift goes
// down; the click after it letting the face go; a border left at the press.
test('with Scale the tool in hand, a chosen face dragged with Shift is inset, by its square and by its clay, its border as wide as the hand has gone', async () => {
  const page = await cagePage(), { cage, editor, history, log, canvas, viewport } = page;
  cage().scale.setScalar(1.5); cage().quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), .2); cage().updateMatrixWorld(); editor.update(); history.begin(); history.commit();
  const record = cage().userData.cage, { ids, face } = topOf(record), { skin } = cageBuilt(cage()), undo = history.canUndo;
  log.scales = true; editor.setPart('face'); editor.select([face]); editor.update();
  const square = partHandle(viewport, 'cageFace', face), overlay = viewport.children.find(child => child.children.includes(square));
  const cuts = () => drawn(viewport, 'POLYLINE').filter(line => line.getAttribute('data-cut') === 'true').map(line => line.getAttribute('points').split(' ').map(place => place.split(',').map(Number)));
  // Its square, dragged any way at all: 36 px across, then as far down. (The border on the screen is judged at the face's two sides that run away from the eye least foreshortened: from the middle of a side to the line within it.)
  const from = press(square, { shiftKey: true }); square.onpointerdown(from);
  assert.deepEqual([overlay.hasPointerCapture(1), log.asked.length], [true, 0], 'no cells asked for');
  const move = (dx, dy) => fire('pointermove', { pointerId: 1, buttons: 1, shiftKey: true, clientX: from.clientX + dx, clientY: from.clientY + dy });
  move(3, 0); assert.equal(log.starts, 0); move(36, 0);
  const across = cuts(), said = log.said.at(-1);
  assert.deepEqual([across.length, log.starts, log.asked.map(asked => asked.kind), cage().userData.cage === record], [4, 1, ['inset'], true]);
  assert.match(said, /^Inset · A border \d+% of the face's width on each side · Let go to cut it in, Escape to leave it$/);
  move(0, 36); assert.deepEqual([cuts(), log.said.at(-1)], [across, said], 'as far, another way');
  // How wide it is in the world, by the surface at the middle of each side: the hand's way in millimetres at the face.
  const share = Number(/(\d+)%/.exec(said)[1]) / 100, world = slot => new THREE.Vector3(...skin.at.subarray(3 * skin.charts[slot], 3 * skin.charts[slot] + 3)).applyMatrix4(cage().matrixWorld);
  const last = skin.side - 1, half = last / 2, slot = (i, row) => skin.side * (skin.side * face + row) + i, wide = (world(slot(half, 0)).distanceTo(world(slot(half, last))) + world(slot(0, half)).distanceTo(world(slot(last, half)))) / 2;
  const middle = world(slot(half, half)), pixel = 2 * middle.distanceTo(camera.position) * Math.tan(THREE.MathUtils.degToRad(25)) / 600;
  assert.ok(Math.abs(share * wide - 36 * pixel) < .02 * wide + .05 * 36 * pixel, `${share * wide} mm of border for ${36 * pixel} mm of the hand`);
  // Back at the press nothing is left of it; and out again it is cut as the hand lets go, in one step, by what was said.
  move(2, 1); assert.deepEqual([cuts().length, log.said.at(-1)], [0, 'Inset · Drag to give the face a border']);
  move(0, -50); const drawnLast = cuts(); fire('pointerup', { pointerId: 1 }); editor.update(); assert.equal(cuts().length, 0);
  await answered(); await cagesSettled([cage()]); cageShown(cage()); editor.update();
  const { kind, amount, faces } = log.asked.at(-1); assert.deepEqual([undo, kind, faces.map(each => [...each].sort()), log.steps, history.canUndo], [false, 'inset', [[...ids].sort()], 1, true]);
  assert.ok(same(cage().userData.cage, builder.edit(record, { kind: 'inset', faces: [cageOuterFaces(record)[face]], amount }).model));
  // The new face, on the screen, is where the lines were.
  const now = editor.selection.items, made = cageBuilt(cage()), along = made.parts.along, rows = cageOuterEdges(cage().userData.cage).flatMap((edge, e) => edge.every(id => editor.selection.indices.includes(id)) ? [e] : []);
  assert.deepEqual([now.length, rows.length], [1, 4]);
  const line = drawnLast.flat(), off = Math.max(...rows.map(e => { const [x, y] = onScreen(new THREE.Vector3(...made.parts.edges.subarray(3 * (along * e + (along >> 1)), 3 * (along * e + (along >> 1)) + 3)).applyMatrix4(cage().matrixWorld)); return Math.min(...line.map(at => Math.hypot(at[0] - x, at[1] - y))); }));
  assert.ok(off < 12, `${off} px off the lines`);
  history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face'); editor.select([face]); editor.update(); assert.equal(cage().userData.cage.cells.length, 1);
  // By its clay; Escape leaves it whole; and with another tool in hand the same drag pulls a cell out.
  const clay = new THREE.Vector3(...skin.at.subarray(3 * skin.charts[skin.side ** 2 * face + skin.side + 1])).applyMatrix4(cage().matrixWorld), [x, y] = onScreen(clay); log.clayAt = () => ({ object: cage(), point: clay });
  const down = () => fire('pointerdown', { pointerId: 5, button: 0, buttons: 1, shiftKey: true, target: canvas, clientX: x, clientY: y }), drag = (dx, dy) => fire('pointermove', { pointerId: 5, buttons: 1, shiftKey: true, clientX: x + dx, clientY: y + dy, target: canvas });
  const asked = log.asked.length; down(); assert.equal(log.asked.length, asked); drag(-30, 0); assert.deepEqual([cuts().length, cage().userData.cage.cells.length], [4, 1]);
  fire('keydown', { key: 'Escape' }); fire('pointerup', { pointerId: 5, target: canvas }); editor.update(); assert.deepEqual([cuts().length, log.said.at(-1), editor.selection.items], [0, 'Inset cancelled · nothing changed', [face]]);
  log.scales = false; down(); await answered(); drag(0, -40); assert.deepEqual([cage().userData.cage.cells.length, /^Extrude · /.test(log.said.at(-1))], [2, true]);
  fire('keydown', { key: 'Escape' }); fire('pointerup', { pointerId: 5, target: canvas });
});

// Seen failing on: a chosen point or edge let go of at the press, so that nothing is dragged; never let go of; let go of
// after a drag too; the click and the drag both, for a twin; one not chosen dragged with the others; not added by a click.
test('a point or an edge pressed with Shift: a click adds it or lets it go, a drag moves it as without Shift, a chosen one with the others and another by itself', async () => {
  for (const part of ['point', 'edge']) {
    const page = await cagePage('curl'), { cage, editor, history, viewport, log } = page; editor.setPart(part); editor.update();
    const kind = part === 'point' ? 'cagePoint' : 'cageEdge', [one, two, three] = partsShown(viewport, kind), handle = item => partHandle(viewport, kind, item), items = () => editor.selection?.[part === 'point' ? 'indices' : 'items'] ?? [];
    const drag = (item, dx) => { const at = press(handle(item), { shiftKey: true }); handle(item).onpointerdown(at); if (dx) fire('pointermove', { pointerId: 1, clientX: at.clientX + dx, clientY: at.clientY }); fire('pointerup', { pointerId: 1 }); editor.update(); };
    drag(one); drag(two); assert.deepEqual([items(), log.starts], [[one, two], 0]);
    const before = cage().userData.cage, moved = () => cage().userData.cage.verts.flatMap((at, id) => at.some((x, k) => x !== before.verts[id][k]) ? [id] : []), points = list => cagePartsPoints(before, part, list).ids.sort((a, b) => a - b);
    // One of the two dragged with Shift: both go, and both are chosen still.
    drag(one, 25); assert.deepEqual([items(), moved(), log.starts, history.canUndo], [[one, two], points([one, two]), 1, true], part);
    history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart(part); editor.select([one, two]); editor.update();
    // Another one: by itself. A tremble is a click, which adds one or lets it go.
    drag(three, 25); assert.deepEqual([items(), moved(), log.starts], [[three], points([three]), 2], part);
    drag(one, 3); assert.deepEqual([items(), log.starts], [[three, one], 2]); drag(one, 3); assert.deepEqual([items(), log.starts], [[three], 2]);
  }
  // With Symmetry, the lit twin of the chosen one: a click lets both go; dragged, the choice is on its side.
  const page = await twinPage('point'), { cage, editor, one, other, handle, record, lit } = page;
  const at = () => press(handle(other), { shiftKey: true }); editor.select([one]); editor.update(); assert.deepEqual(lit(), [other]);
  handle(other).onpointerdown(at()); fire('pointerup', { pointerId: 1 }); assert.equal(editor.selection, null);
  editor.select([one]); editor.update(); const from = at(); handle(other).onpointerdown(from); assert.deepEqual(editor.selection.indices, [one]);
  fire('pointermove', { pointerId: 1, clientX: from.clientX + 20, clientY: from.clientY }); fire('pointerup', { pointerId: 1 }); editor.update();
  assert.deepEqual([editor.selection.indices, lit(), alikeMoves(record, cage().userData.cage)], [[other], [one], 2]);
  assert.ok(wayOf(record, cage().userData.cage).get(other)[0] > 0, 'the one under the hand goes the way of the hand');
});

// Seen failing on: the click on nothing beside the outline left to the page, which lets the Cage go; any click on nothing
// taken; taken with points or faces picked; one on another shape.
test('beside the form, on nothing at all, a click near an edge of its outline is on that edge', async () => {
  const { cage, editor, viewport } = await cagePage(); editor.setPart('edge'); editor.update();
  const lines = drawn(viewport, 'POLYLINE').map(line => line.attributes.points.split(' ').map(place => place.split(',').map(Number))), all = lines.flat(), [cx, cy] = [0, 1].map(k => all.reduce((sum, at) => sum + at[k], 0) / all.length);
  const click = (x, y, more = {}, model = null) => editor.pickOn(model, model ? new THREE.Vector3(500, 0, 0) : undefined, { clientX: x, clientY: y, shiftKey: false, ...more });
  // From the outermost place of a line, away from the middle of the form.
  let judged = 0;
  for (const line of lines) {
    const [x, y] = line[line.length >> 1], long = Math.hypot(x - cx, y - cy), out = [(x - cx) / long, (y - cy) / long], spotAt = far => [x + far * out[0], y + far * out[1]], near = at => Math.min(...lines.filter(other => other !== line).flatMap(other => other.map(place => Math.hypot(place[0] - at[0], place[1] - at[1]))));
    if (near(spotAt(6)) < 20) continue;
    editor.select([]); assert.equal(click(...spotAt(6)), true); editor.update(); judged++;
    const marked = drawn(viewport, 'POLYLINE').filter(each => each.attributes['data-chosen'] === 'true'); assert.deepEqual([editor.selection.items.length, marked.length, marked[0].attributes.points.split(' ')[line.length >> 1]], [1, 1, `${x.toFixed(1)},${y.toFixed(1)}`]);
    const mine = editor.selection.items; for (const far of [30, 60]) if (near(spotAt(far)) > 20) assert.deepEqual([click(...spotAt(far)), click(...spotAt(far), { shiftKey: true })], [false, false], 'farther off, the page\'s');
    assert.equal(click(...spotAt(6), {}, new THREE.Mesh()), false, 'another shape\'s clay is that shape\'s');
    assert.equal(click(...spotAt(6), { shiftKey: true }), true); assert.equal(editor.selection, null, 'with Shift it is taken out'); editor.select(mine);
    for (const part of ['point', 'face']) { editor.setPart(part); editor.update(); assert.equal(click(...spotAt(6)), false, part); } editor.setPart('edge'); editor.update();
  }
  assert.ok(judged >= 2, `${judged} lines`);
});

// Seen failing on: the opened cage's own points moved by the hand's way as if no Field stood over them; the cells opened
// on the form and put in the record; the Fields left holding points of the pulled cage after Escape; the points a soft
// selection carries drawn along, or a Field left by the pull; the gradient left on the clay; a point chosen in part moved whole.
for (const along of [false, true]) test(`under a Cage's Fields a pulled face shows where the hand has it, the Fields staying over it; soft selection has no part in a pull; a face chosen in part goes its part of the way (${along ? 'Surface' : 'Volume'})`, async () => {
  const { softTint } = await load('soft-tint');
  const page = await cagePage('box', undefined, undefined, true), { scene, cage, editor, history, log } = page;
  const { ids, face } = topOf(cage().userData.cage), world = (model, id) => cagePointWorld(cage(), model, id);
  // A soft move of an upper point, left as a Field.
  editor.setOnSurface(false); editor.selectPoints([ids[0]]); editor.setSoft({ on: true, reach: 60, along }); editor.update();
  history.begin(); editor.beginTransform();
  for (const target of editor.targets) applyWeightedTransform(captureTransform(target), travel(-6, 8, 2));
  editor.applyTransforms(); editor.endTransform(); history.commit(); editor.update();
  assert.equal(scene.objects.length, 2, 'a Field under it');
  await cagesSettled([cage()]); cageShown(cage());
  const record = cage().userData.cage, field = scene.objects[1], data = field.userData.field, form = formOf(cage());
  assert.ok(ids.some(id => world(form, id).distanceTo(world(record, id)) > 1), 'the Field moves the face\'s points');
  // Soft selection on still: the face chosen alone is pulled, the points it would carry are not, and no Field is left.
  editor.setPart('face'); editor.select([face]); editor.update();
  assert.ok(editor.soft.carried > 0 && softTint.tint, 'points carried, and the gradient on the clay');
  let pull = shiftGizmo(page, 'translate'); await answered();
  assert.equal(editor.softened, false, 'the hand is not softened by the Strength');
  pull.to(travel(2, 15, 1));
  assert.equal(softTint.tint, null, 'no gradient during a pull');
  const lower = record.verts.flatMap((_, id) => ids.includes(id) ? [] : [id]), shows = () => formOf(cage());
  const check = what => {
    assert.ok(endsOff(cage(), form, shows(), ids, id => world(form, id).add(new THREE.Vector3(2, 15, 1))) < 1e-6, `${what}: ${endsOff(cage(), form, shows(), ids, id => world(form, id).add(new THREE.Vector3(2, 15, 1)))} mm off where the hand has it`);
    assert.ok(Math.max(...[...lower, ...ids].map(id => world(shows(), id).distanceTo(world(form, id)))) < 1e-9, `${what}: the points it left`);
  };
  check('during the pull'); assert.equal(scene.objects.length, 2);
  // Escape: the very record and what the Field held.
  pull.escape(); assert.deepEqual([cage().userData.cage === record, scene.objects[1].userData.field === data], [true, true]);
  pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(2, 15, 1)); pull.end(); check('afterwards');
  assert.deepEqual([scene.objects.length, cage().userData.cage.verts.length, scene.objects[1].uuid === field.uuid], [2, 12, true], 'one Field still, over the new cell too');
  history.undo(); assert.deepEqual([JSON.stringify(cage().userData.cage) === JSON.stringify(record), JSON.stringify(scene.objects[1].userData.field) === JSON.stringify(data)], [true, true]);
  editor.setSoft({ on: false }); editor.setOnSurface(true);
  // Chosen in part (Paint): its part of the way, by the gizmo and by the face itself.
  const plain = await cagePage(), own = plain.cage().userData.cage, half = topOf(own), at = id => cagePointWorld(plain.cage(), own, id);
  plain.editor.setPart('face'); plain.editor.select([half.face], [.5]);
  pull = shiftGizmo(plain, 'translate'); await answered(); pull.to(travel(4, 10, 0));
  assert.ok(endsOff(plain.cage(), own, plain.cage().userData.cage, half.ids, id => at(id).add(new THREE.Vector3(2, 5, 0))) < 1e-9);
  pull.end(); assert.deepEqual(plain.editor.selection.itemWeights, [.5], 'and it is chosen in part still');
});

// Seen failing on: a pull begun for edges or points, which no cell can be put on; by the Scale slider or a typed value
// after a press of the gizmo that moved nothing; while a tool is at work; over a slide.
test('Shift going down over chosen faces asks for their cells ahead, once; not while typing, under a box, with points picked or none chosen; with Symmetry their twins\' too, anew for another plane', async () => {
  const page = await cagePage(), { cage, editor, log } = page, shift = (more = {}) => fire('keydown', { key: 'Shift', ...more }), { face } = topOf(cage().userData.cage);
  shift(); editor.selectPoints([1]); shift(); editor.setPart('face'); shift(); editor.select([face]);
  shift({ target: { closest: selector => selector.includes('input') ? {} : null } }); shift({ repeat: true });
  holding = { open: true }; shift(); holding = null; editable = false; shift(); editable = true; visible = false; shift(); visible = true;
  assert.equal(log.asked.length, 0);
  assert.deepEqual([shift(), shift(), log.asked.length], [{ prevented: 0, stopped: 0 }, { prevented: 0, stopped: 0 }, 1], 'asked once, and the key left to whoever else has it');
  editor.select([face === 0 ? 1 : 0]); shift(); assert.equal(log.asked.length, 2, 'another face, asked anew');
  await answered(); assert.deepEqual([cage().userData.cage.cells.length, log.said.length, log.steps], [1, 0, 0], 'and nothing is seen of it');
  // With Symmetry the twin's cells are asked for as well, and those of another plane anew: its twin is another face.
  const record = cage().userData.cage, faces = cageOuterFaces(record), sideOf = [0, 2].map(k => faces.findIndex(ids => ids.every(id => record.verts[id][k] > 0))), twinOf = [0, 2].map(k => faces.findIndex(ids => ids.every(id => record.verts[id][k] < 0)));
  const corner = sideOf[0]; editor.setSymmetry({ axis: 'x', on: true }); editor.select([corner, sideOf[1]]); shift(); shift(); const asked = () => log.asked.at(-1).faces.map(cagePartKey).sort();
  assert.deepEqual([log.asked.length, asked()], [3, [corner, sideOf[1], twinOf[0]].map(item => cagePartKey(faces[item])).sort()]);
  editor.setSymmetry({ axis: 'z' }); shift(); assert.deepEqual([log.asked.length, asked()], [4, [corner, sideOf[1], twinOf[1]].map(item => cagePartKey(faces[item])).sort()], 'the other plane\'s twin');
  editor.setSymmetry({ on: false }); shift(); assert.deepEqual([log.asked.length, asked()], [5, [corner, sideOf[1]].map(item => cagePartKey(faces[item])).sort()], 'and none');
  // A face that lies across both planes is its own twin by either, and its cells are the same: pulled aside once the plane has
  // been changed it goes the way that the new one leaves it, and not the old one's.
  const { ids } = topOf(record); editor.setSymmetry({ axis: 'x', on: true }); editor.select([face]); shift(); await answered(); editor.setSymmetry({ axis: 'z' });
  const pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(4, 10, 7)); pull.end();
  const made = cage().userData.cage, ends = cageOuterFaces(made)[editor.selection.items[0]];
  assert.equal(made.cells.length, 2); const gone = [0, 1, 2].map(k => 25 * (ends.reduce((sum, id) => sum + made.verts[id][k], 0) - ids.reduce((sum, id) => sum + record.verts[id][k], 0)) / 4);
  assert.ok(Math.abs(gone[0] - 4) < 1e-6 && Math.abs(gone[2]) < 1e-6 && gone[1] > 9, `gone by ${gone.map(value => value.toFixed(3)).join(', ')} mm`);
});

test('Shift on the gizmo with points or edges chosen moves them as ever; the Scale slider, a typed value and a tool at work are never a pull', async () => {
  let answer;
  const page = await cagePage('box', (record, wanted) => new Promise(resolve => { answer = () => resolve(builder.edit(record, wanted)); })), { cage, editor, history, log } = page, record = cage().userData.cage, { ids, face } = topOf(record);
  for (const part of ['point', 'edge']) {
    editor.setPart(part); if (part === 'point') editor.selectPoints([ids[0]]); else editor.select([cageOuterEdges(record).findIndex(edge => edge.every(id => ids.includes(id)))]);
    fire('keydown', { key: 'Shift' });
    const pull = shiftGizmo(page, 'translate'); pull.to(travel(0, 7, 0));
    assert.deepEqual([log.asked.length, cage().userData.cage.verts.length], [0, 8], part);
    assert.ok(Math.abs(cagePointWorld(cage(), cage().userData.cage, ids[0]).y - cagePointWorld(cage(), record, ids[0]).y - (editor.selection.indices.includes(ids[0]) ? 7 : 0)) < 1e-9);
    pull.escape(); assert.equal(cage().userData.cage, record);
  }
  // Pressed with Shift, and let go of without the gizmo's gesture; then the slider, which begins one of its own.
  editor.setPart('face'); editor.select([face]);
  editor.holdPull({ way: 'translate', far: () => 40, factor: () => 1 }); fire('pointerup', { pointerId: 1 });
  editor.beginTransform(); history.begin();
  for (const target of editor.targets) applyWeightedTransform(captureTransform(target), travel(0, 7, 0));
  editor.applyTransforms();
  assert.deepEqual([cage().userData.cage.verts.length, cage().userData.cage !== record], [8, true], 'the face moved, and no cell made');
  editor.cancelTransform(); editor.endTransform(); history.commit();
  // A press without Shift after one with it (tools.ts tells of each).
  editor.holdPull({ way: 'translate', far: () => 40, factor: () => 1 }); editor.holdPull(null);
  editor.beginTransform(); editor.endTransform(); assert.equal(history.canUndo, false);
  // A tool at work: said, and nothing pulled; nor is it made when the tool has done.
  await answered(); editor.useTool('inset'); const asked = log.asked.length, pull = shiftGizmo(page, 'translate');
  assert.deepEqual([log.said.at(-1), log.asked.length - asked], ['Extrude · Another tool is still at work', 0]);
  pull.to(travel(0, 9, 0)); assert.equal(cage().userData.cage, record);
  answer(); await answered();
  assert.equal(cage().userData.cage, record, 'the tool\'s cage is not put under the hand either');
  pull.end(); assert.deepEqual([cage().userData.cage === record, history.canUndo], [true, false]);
});

// Symmetry (the owner, 30 December: "Selecting a polygon on side and doing a transform as well as extrusion command should
// let you do two extrudes. Maybe there will be some visual feedback indicator, like when you select the face on one side,
// the other side highlights when symmetry is enabled."): the hand's part of it. Which part is whose twin, what leads, and
// the tools' own work on both sides are held in cage-symmetry.test.mjs.
const KIND = { point: 'cagePoint', edge: 'cageEdge', face: 'cageFace' };
/** The horned Cage with Symmetry on and `part` picked: each part's twin, and one of the right side with its own (`one`,
 * `other`), whose handles both show and whose points are not pinned. */
async function twinPage(part = 'face', { form = 'horns', slide, fields = false } = {}) {
  const page = await cagePage(form, undefined, slide, fields), { editor, cage, viewport } = page;
  // (As main.ts does on every change of the choice: the Inspector's rows are told.)
  assert.equal(editor.setSymmetry({ on: true }), true); editor.setPart(part); editor.syncTools(); editor.update();
  const record = cage().userData.cage, twins = cageTwinParts(record, part, cageMirror(record, 'x').twins), handle = item => partHandle(viewport, KIND[part], item);
  const off = item => cagePartPoints(record, part, item).reduce((sum, id) => sum + record.verts[id][0], 0), free = item => !cagePartPoints(record, part, item).some(id => record.pins?.includes(id));
  const pairs = Array.from(twins).flatMap((twin, item) => off(item) > .1 && twin >= 0 && free(item) && !handle(item).hidden && !handle(twin).hidden ? [[item, twin]] : []);
  assert.ok(pairs.length, 'a pair shows');
  const lit = () => buttons(viewport).filter(button => button.dataset[KIND[part]] !== undefined && button.dataset.twin === 'true').map(button => Number(button.dataset[KIND[part]]));
  return { ...page, record, twins, pairs, one: pairs[0][0], other: pairs[0][1], handle, lit };
}
/** How far each point of the Cage has gone from `record`, in the cage's own units, those that have not left out. */
const wayOf = (record, now) => new Map(now.verts.flatMap((at, id) => { const way = at.map((value, k) => value - (record.verts[id]?.[k] ?? NaN)); return way.some(value => Math.abs(value) > 1e-12) ? [[id, way]] : []; }));
/** Every point that has gone has its twin gone as far in the mirror (both, or neither): how many have. */
function alikeMoves(record, now) {
  const { twins } = cageMirror(record, 'x'), ways = wayOf(record, now);
  for (const [id, [x, y, z]] of ways) { const other = ways.get(twins[id]); assert.ok(other && Math.hypot(other[0] + x, other[1] - y, other[2] - z) < 1e-9, `point ${id} went ${[x, y, z]}, its twin ${other}`); }
  return ways.size;
}
/** The gizmo's gesture without Shift, as main.ts runs one: the targets laid from where they began, and let go. */
function gizmo({ editor, history, cage }) {
  editor.holdPull(null); editor.beginTransform(); history.begin();
  const start = editor.targets.map(target => captureTransform(target));
  const lay = delta => { for (const each of start) applyWeightedTransform(each, delta); editor.applyTransforms(); cageShown(cage()); editor.update(); };
  return { to: lay, end() { editor.endTransform(); history.commit(); editor.update(); }, escape() { editor.cancelTransform(); lay(new THREE.Matrix4()); editor.endTransform(); history.commit(); editor.update(); } };
}

// Seen failing on: a twin not lit on its handle, along its edge or over its face; a twin shown as chosen.
test('Symmetry lights the twin of what is chosen on the other side, for points, edges and faces, and says so; what is chosen stays the one side\'s', async () => {
  for (const [part, svg] of [['point'], ['edge', 'POLYLINE'], ['face', 'POLYGON']]) {
    const { editor, log, viewport, lit, one, other, twins, record, handle } = await twinPage(part);
    assert.equal(log.said.find(words => words.startsWith('Symmetry')), 'Symmetry across X · What you do on one side is done on the other');
    const of = { point: 52, edge: cageOuterEdges(record).length, face: 50 }[part];
    assert.deepEqual([editor.symmetry, log.symmetry], [{ on: true, axis: 'x', part, twins: of, of }, { on: true, axis: 'x', part, twins: of, of }]);
    assert.deepEqual(lit(), []);
    editor.select([one]); editor.update();
    assert.deepEqual([lit(), handle(other).getAttribute('aria-pressed'), handle(one).dataset.twin, handle(one).getAttribute('aria-pressed')], [[other], 'false', 'false', 'true'], part);
    assert.deepEqual([part === 'point' ? editor.selection.indices : editor.selection.items, editor.targets.length], [[one], cagePartPoints(record, part, one).length]);
    assert.equal(editor.summary, `1 ${part} selected · Symmetry: its twin moves too`);
    const drawn = () => viewport.children.flatMap(child => child.children).filter(child => child.tagName === 'SVG').flatMap(child => child.children).filter(shape => shape.tagName === svg && shape.getAttribute('visibility') === 'visible' && shape.getAttribute('data-twin') === 'true');
    if (svg) assert.equal(drawn().length, 1, `${part}: drawn on the other side`);
    // One across the middle is its own twin, and one of each side are each other's: nothing more is lit.
    const across = Array.from(twins).findIndex((twin, item) => twin === item);
    if (across >= 0) { editor.select([across]); editor.update(); assert.deepEqual([lit(), editor.summary], [[], `1 ${part} selected${record.pins.some(id => cagePartPoints(record, part, across).includes(id)) ? editor.summary.slice(11 + part.length, editor.summary.indexOf(' · ')) : ''} · Symmetry: it stays across the middle`]); }
    editor.select([one, other]); editor.update();
    assert.deepEqual([lit(), editor.summary], [[], `2 ${part}s selected`]);
    editor.select([one]); editor.update(); assert.equal(editor.setSymmetry({ on: false }), true); editor.update();
    assert.deepEqual([lit(), log.said.at(-1), editor.summary, log.symmetry.on], [[], 'Symmetry off · Only what you choose changes', `1 ${part} selected`, false]);
    if (svg) assert.equal(drawn().length, 0);
    assert.equal(editor.setSymmetry({ on: false }), false, 'nothing changed, nothing said');
  }
});

// Seen failing on: the move not mirrored.
test('a move, a turn or a scale of one side by the gizmo is done on the other in the mirror, on a Cage that is itself turned and scaled, in one Undo step; Escape puts both back', async () => {
  const page = await twinPage(), { cage, editor, history, one, other, record } = page, middle = () => editor.targets.reduce((sum, target) => sum.add(target.position), new THREE.Vector3()).divideScalar(editor.targets.length);
  cage().position.set(12, -4, 7); cage().scale.setScalar(1.5); cage().quaternion.setFromAxisAngle(new THREE.Vector3(1, 2, 3).normalize(), .7); cage().updateMatrixWorld(); history.begin(); history.commit(); editor.update();
  const undo = history.canUndo, before = JSON.stringify(record), ids = [...cagePartPoints(record, 'face', one), ...cagePartPoints(record, 'face', other)].sort((a, b) => a - b);
  const deltas = () => [travel(5, 9, -3), about(middle(), new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(0, 1, 1).normalize(), .8)), about(middle(), new THREE.Matrix4().makeScale(.5, .5, .5))];
  for (const k of [0, 1, 2]) {
    editor.select([one]); editor.update();
    const delta = deltas()[k], hand = gizmo(page); hand.to(delta); const now = cage().userData.cage;
    assert.deepEqual([[...wayOf(record, now).keys()].sort((a, b) => a - b), alikeMoves(record, now)], [ids, ids.length], `gesture ${k}`);
    // The hand's own side is as without Symmetry.
    hand.escape(); assert.equal(cage().userData.cage, record, 'both sides back'); assert.equal(history.canUndo, undo);
    editor.setSymmetry({ on: false }); const plain = gizmo(page); plain.to(delta); const alone = cage().userData.cage; plain.escape(); editor.setSymmetry({ on: true });
    for (const id of cagePartPoints(record, 'face', one)) assert.deepEqual(now.verts[id], alone.verts[id]);
    assert.equal(wayOf(record, alone).size, 4);
  }
  editor.select([one]); editor.update(); const hand = gizmo(page); hand.to(travel(0, 6, 0)); hand.to(travel(2, 8, 0)); hand.end();
  assert.deepEqual([alikeMoves(record, cage().userData.cage), history.canUndo, editor.selection.items], [8, true, [one]]);
  history.undo(); assert.equal(JSON.stringify(cage().userData.cage), before);
});

// Seen failing on: the hand always taken to be on the right; the side of the one chosen last, whichever is grabbed; the
// side that Paint gave the greater weight leading; the side told by the view and not by the Cage; both new ends held by the
// hand in a pull.
test('with both sides chosen, the side of the one grabbed or chosen last goes with the hand and the other mirrors it', async () => {
  const page = await twinPage(), { cage, editor, one, other, record, handle } = page, right = cagePartPoints(record, 'face', one)[0], left = cagePartPoints(record, 'face', other)[0];
  for (const [list, lead, follow] of [[[one, other], left, right], [[other, one], right, left]]) {
    editor.select(list); editor.update(); const hand = gizmo(page); hand.to(travel(10, 0, 0)); const ways = wayOf(record, cage().userData.cage);
    assert.equal(alikeMoves(record, cage().userData.cage), 8); assert.ok(Math.abs(ways.get(lead)[0] - .4) < 1e-9 && Math.abs(ways.get(follow)[0] + .4) < 1e-9, `${ways.get(lead)}, ${ways.get(follow)}`);
    hand.escape();
  }
  // By its handle: the one that is under the hand, whichever was chosen last.
  editor.select([one, other]); editor.update(); const from = press(handle(one)); handle(one).onpointerdown(from);
  fire('pointermove', { pointerId: 1, buttons: 1, clientX: from.clientX + 40, clientY: from.clientY }); await settle();
  const ways = wayOf(record, cage().userData.cage); assert.ok(ways.get(right)[0] > .01 && ways.get(left)[0] < -.01, `${ways.get(right)}, ${ways.get(left)}`);
  fire('pointerup', { pointerId: 1, clientX: from.clientX + 40, clientY: from.clientY }); assert.equal(alikeMoves(record, cage().userData.cage), 8);
  // Also where Paint gave the other side the greater weight: the hand's own side goes with it, by its own.
  page.history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face'); editor.select([other, one], [1, .5]); editor.update(); const back = cage().userData.cage;
  const painted = gizmo(page); painted.to(travel(10, 0, 0)); const half = wayOf(record, cage().userData.cage);
  assert.equal(alikeMoves(record, cage().userData.cage), 8); assert.ok(Math.abs(half.get(right)[0] - .2) < 1e-9 && Math.abs(half.get(left)[0] + .2) < 1e-9, `${half.get(right)}, ${half.get(left)}`); painted.escape();
  const pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(10, 0, 0)); const pulled = cage().userData.cage, ends = pulled.verts.slice(record.verts.length);
  assert.equal(cageTwinned(cageMirror(pulled, 'x')), pulled.verts.length);
  for (const id of cagePartPoints(record, 'face', one)) assert.ok(ends.some(at => Math.hypot(at[0] - record.verts[id][0] - .2, at[1] - record.verts[id][1], at[2] - record.verts[id][2]) < 1e-9), 'the end on the right half as far as the hand');
  pull.escape(); assert.equal(cage().userData.cage === back, true);
  // A side is the Cage's own, however it is turned: half round, its right is on the left of the view.
  cage().rotation.y = Math.PI; cage().updateMatrixWorld(); editor.update(); editor.select([other, one], [1, .5]); editor.update();
  const round = gizmo(page); round.to(travel(10, 0, 0)); const turned = wayOf(back, cage().userData.cage);
  assert.equal(alikeMoves(back, cage().userData.cage), 8); assert.ok(Math.abs(turned.get(right)[0] + .2) < 1e-9 && Math.abs(turned.get(left)[0] - .2) < 1e-9, `${turned.get(right)}, ${turned.get(left)}`); round.escape();
});

// Seen failing on: the twins judged anew at each pose.
test('a gesture keeps the twins it began with: a pair pushed to the middle plane, where the two meet, and through it goes on in the mirror', async () => {
  const page = await twinPage('point'), { cage, editor, record, twins } = page;
  // The free point nearest the middle, and its twin.
  const one = Array.from(twins).map((twin, id) => id).filter(id => twins[id] >= 0 && record.verts[id][0] > .01 && !record.pins.includes(id)).sort((a, b) => record.verts[a][0] - record.verts[b][0])[0];
  editor.select([one]); editor.update(); const hand = gizmo(page), far = 25 * record.verts[one][0];
  for (const way of [.5, 1, 1.5, 1, .2]) {
    hand.to(travel(-way * far, 0, 0)); const now = cage().userData.cage;
    assert.equal(alikeMoves(record, now), 2, `${way} of the way`); assert.ok(Math.abs(now.verts[one][0] - (1 - way) * record.verts[one][0]) < 1e-9 && Math.abs(now.verts[twins[one]][0] + (1 - way) * record.verts[one][0]) < 1e-9);
  }
  hand.escape(); assert.equal(cage().userData.cage, record);
  // And a side nudged a little, that is the other's twin by a small way only: still followed once the hand has drawn the
  // face so small that it would no longer be.
  const form = structuredClone(cageForm('horns')), nudged = await twinPage('face'), ids = cagePartPoints(form, 'face', nudged.other), over = cageMirror(form, 'x').twins, least = Math.min(...cageOuterEdges(form).filter(edge => edge.some(id => ids.includes(id))).map(([a, b]) => Math.hypot(...form.verts[a].map((value, k) => value - form.verts[b][k]))));
  for (const id of ids) form.verts[id] = form.verts[id].map((value, k) => value + [0, .2 * least, 0][k]);
  const small = await twinPage('face', { form }), face = nudged.one; assert.equal(small.twins[face], nudged.other); small.editor.select([face]); small.editor.update();
  const middle = small.editor.targets.reduce((sum, target) => sum.add(target.position), new THREE.Vector3()).divideScalar(4), pinch = gizmo(small);
  for (const size of [.5, .3, .2]) {
    pinch.to(about(middle, new THREE.Matrix4().makeScale(size, size, size))); const ways = wayOf(small.record, small.cage().userData.cage);
    assert.equal(ways.size, 8, `at ${size}`); for (const id of cagePartPoints(form, 'face', face)) assert.ok(Math.hypot(...ways.get(over[id]).map((value, k) => value - (k ? 1 : -1) * ways.get(id)[k])) < 1e-9);
  }
  pinch.escape();
});

// Seen failing on: a press on a lit twin beginning afresh, or dragging from the other side; the choice crossing at every
// press; Shift+click on a lit twin's clay adding it; one on a pair both chosen letting go of the one alone, which its twin
// then lights (by the handle, or by the clay).
test('a lit twin counts as chosen: pressed, the choice goes over to its side and is dragged from there; Shift+click takes the pair out, and one on neither adds to it', async () => {
  const page = await twinPage(), { cage, editor, log, history, one, other, record, handle, lit, pairs } = page, chosen = () => editor.selection?.items ?? [];
  const click = (item, extra = {}) => { const from = press(handle(item), extra); handle(item).onpointerdown(from); fire('pointerup', { pointerId: 1, clientX: from.clientX, clientY: from.clientY }); editor.update(); };
  editor.select([one]); editor.update(); click(other);
  assert.deepEqual([chosen(), lit(), log.starts], [[other], [one], 0], 'over to the other side');
  // (With what Paint gave it: half of the hand's move there as here. The one pressed is the one chosen last from then.)
  editor.select([one, pairs[1][0]], [.5, 1]); editor.update(); click(other); assert.deepEqual([chosen(), editor.chosen.map(each => each.weight)], [[pairs[1][1], other], [1, .5]], 'and its weight with it');
  editor.select([other]); editor.update();
  click(other); assert.deepEqual([chosen(), lit()], [[other], [one]], 'pressed again, it stays there');
  // Dragged by the one that is lit: that side goes with the hand, the other mirrors it, and the choice stays there.
  const from = press(handle(one)); handle(one).onpointerdown(from); assert.deepEqual(chosen(), [one]);
  fire('pointermove', { pointerId: 1, buttons: 1, clientX: from.clientX + 40, clientY: from.clientY }); await settle(); fire('pointerup', { pointerId: 1, clientX: from.clientX + 40, clientY: from.clientY });
  const ways = wayOf(record, cage().userData.cage);
  assert.equal(alikeMoves(record, cage().userData.cage), 8); assert.ok(ways.get(cagePartPoints(record, 'face', one)[0])[0] > .01); assert.deepEqual([chosen(), log.starts, log.ends], [[one], 1, 1]);
  history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face'); editor.select([one]); editor.update();
  // Two pairs, the second added by its part on the other side, where the choice then goes over whole; Shift+click on the lit one of either takes that pair out.
  const second = pairs.find(([item, twin]) => item !== one && ![item, twin].some(each => handle(each).hidden)); assert.ok(second, 'another pair shows');
  click(second[1], { shiftKey: true }); assert.deepEqual([chosen(), lit().sort((a, b) => a - b)], [[other, second[1]], [one, second[0]].sort((a, b) => a - b)]);
  click(second[0], { shiftKey: true }); assert.deepEqual([chosen(), lit()], [[other], [one]], 'by its lit twin');
  click(other); click(one);
  click(other, { shiftKey: true }); assert.deepEqual([chosen(), lit()], [[], []]);
  // Both of a pair chosen, as Box leaves them: one Shift+click on either lets go of both, as one that is left would light the other still.
  for (const item of [one, other]) {
    editor.select([one, other, second[0]]); editor.update(); assert.deepEqual(chosen(), [one, other, second[0]]);
    click(item, { shiftKey: true }); assert.deepEqual([chosen(), lit()], [[second[0]], [second[1]]], `${item} of a pair both chosen`);
  }
  // By the clay itself, as by the handles: with Shift the lit one's takes the pair out; a plain click chooses it alone.
  const { skin } = cageBuilt(cage()), clay = item => new THREE.Vector3(...skin.at.subarray(3 * skin.charts[skin.side ** 2 * item + skin.side + 1])).applyMatrix4(cage().matrixWorld);
  const onClay = (item, shiftKey) => { assert.equal(editor.pickOn(cage(), clay(item), { clientX: 0, clientY: 0, shiftKey }), true); editor.update(); return chosen(); };
  assert.deepEqual([onClay(one, false), onClay(second[0], true), onClay(second[1], true), onClay(other, true)], [[one], [one, second[0]], [one], []]);
  assert.deepEqual([onClay(one, false), onClay(other, false), lit()], [[one], [other], [one]]);
  editor.select([second[0], other, one]); editor.update(); assert.deepEqual([onClay(other, true), lit()], [[second[0]], [second[1]]]);
  // Points and edges likewise, and a click on one that is neither chosen nor lit begins afresh.
  for (const part of ['point', 'edge']) {
    const each = await twinPage(part), now = () => part === 'point' ? each.editor.selection?.indices ?? [] : each.editor.selection?.items ?? [];
    const hit = (item, extra = {}) => { const at = press(each.handle(item), extra); each.handle(item).onpointerdown(at); fire('pointerup', { pointerId: 1, clientX: at.clientX, clientY: at.clientY }); each.editor.update(); };
    hit(each.one); hit(each.other); assert.deepEqual([now(), each.lit()], [[each.other], [each.one]], part);
    hit(each.one, { shiftKey: true }); assert.deepEqual([now(), each.lit()], [[], []], part);
    hit(each.one); hit(each.pairs[1][0]); assert.deepEqual([now(), each.lit()], [[each.pairs[1][0]], [each.pairs[1][1]]], part);
    each.editor.select([each.one, each.other]); each.editor.update(); hit(each.one, { shiftKey: true }); assert.deepEqual([now(), each.lit()], [[], []], part);
  }
});

// Seen failing on: the choice left on both sides, two corners of the part beside the lit twin then going with the hand and
// two against it (the review of 30 December: every such pair of the horns and of the handle); the choice brought over to
// the side of the first one chosen; its weights left where they were; one of two that are both chosen brought over.
test('parts chosen on either side of the middle come together on the side of the one chosen last: the hand has that side whole, and the other mirrors it', async () => {
  const count = {}, move = [3, 5, 1];
  for (const [form, part] of [['horns', 'face'], ['horns', 'edge'], ['horns', 'point'], ['handle', 'face'], ['handle', 'edge']]) {
    const page = await twinPage(part, { form }), { cage, editor, record, twins, pairs, lit } = page, points = item => cagePartPoints(record, part, item), now = () => part === 'point' ? editor.selection.indices : editor.selection.items;
    count[`${form} ${part}`] = 0;
    for (const [one, other] of pairs.filter((_, i) => !(i % 2))) {
      // Another on the left: beside the lit twin, sharing a corner with it, where there is one; the points have none to share.
      const free = pairs.filter(([, item]) => item !== other), beside = free.find(([, item]) => points(item).some(id => points(other).includes(id)));
      const [there, here] = beside ?? free[0], left = here; if (points(left).some(id => points(one).includes(id))) continue;
      for (const [list, mine] of [[[left, one], [there, one]], [[one, left], [other, left]]]) {
        editor.select(list, [.5, 1]); editor.update();
        assert.deepEqual([now(), lit().sort((a, b) => a - b), editor.chosen.map(each => each.weight)], [mine, mine.map(item => twins[item]).sort((a, b) => a - b), [.5, 1]], `${form} ${part} ${list}`);
        editor.select(list); editor.update(); const hand = gizmo(page); hand.to(travel(...move)); const ways = wayOf(record, cage().userData.cage);
        assert.equal(alikeMoves(record, cage().userData.cage), 2 * new Set(mine.flatMap(points)).size);
        for (const id of mine.flatMap(points)) assert.ok(Math.hypot(...ways.get(id).map((value, k) => value - move[k] / 25)) < 1e-9, `${form} ${part} ${list}: point ${id} went ${ways.get(id)}`);
        hand.escape(); count[`${form} ${part}`]++;
      }
    }
    // Both of a pair chosen, and one more: both stay chosen, and the one more is on the side of the last.
    const [[one, other], [two, twin]] = pairs; editor.select([twin, other, one]); assert.deepEqual(now(), [two, other, one]);
  }
  assert.ok(Object.values(count).every(judged => judged > 3) && count['horns face'] > 10, JSON.stringify(count));
});

// Seen failing on: those points of the face that have twins moving them; the mirror used where no chosen part has a twin; a
// point shared with a part that has one moving alone; a part with no twin going as the hand's mirror image on the hand's side
// too (which way was not looked at: the second review of 30 December).
test('what has no twin moves alone, and is said so: a face with one corner out of place leaves the other side as it is, and beside one that has a twin only that one is done on both', async () => {
  // One corner of a face of the left side pulled out from its middle: the right one's twin is gone, though three of its
  // corners have theirs.
  const { one, other, pairs } = await twinPage(), form = structuredClone(cageForm('horns')), ids = cagePartPoints(form, 'face', other), corner = ids[0];
  form.verts[corner] = form.verts[corner].map((value, k) => value + .6 * (value - ids.reduce((sum, id) => sum + form.verts[id][k], 0) / 4));
  const page = await twinPage('face', { form }), { cage, editor, record, lit } = page, mine = cagePartPoints(record, 'face', one), apart = pairs.find(([item, twin]) => ![item, twin].some(each => cagePartPoints(record, 'face', each).some(id => mine.includes(id) || cagePartPoints(record, 'face', other).includes(id))));
  assert.ok(apart, 'a pair elsewhere');
  const { twins } = cageMirror(record, 'x'); assert.deepEqual(mine.map(id => twins[id] >= 0).sort(), [false, true, true, true]);
  editor.select([one]); editor.update();
  assert.deepEqual([lit(), editor.summary], [[], '1 face selected · Symmetry: no twin on the other side']);
  let hand = gizmo(page); hand.to(travel(3, 5, 1));
  const asTheHand = ways => { for (const id of mine) assert.ok(Math.hypot(...ways.get(id).map((value, k) => value - [3, 5, 1][k] / 25)) < 1e-9, `point ${id} goes ${ways.get(id)}`); };
  assert.deepEqual([...wayOf(record, cage().userData.cage).keys()].sort((a, b) => a - b), [...mine].sort((a, b) => a - b), 'the other side stays'); asTheHand(wayOf(record, cage().userData.cage)); hand.escape();
  editor.select([one, apart[0]]); editor.update();
  assert.deepEqual([lit(), editor.summary], [[apart[1]], '2 faces selected · Symmetry: 1 twin moves too, 1 has no twin and moves alone']);
  hand = gizmo(page); hand.to(travel(3, 5, 1));
  assert.deepEqual([...wayOf(record, cage().userData.cage).keys()].sort((a, b) => a - b), [...mine, ...cagePartPoints(record, 'face', apart[0]), ...cagePartPoints(record, 'face', apart[1])].sort((a, b) => a - b));
  const ways = wayOf(record, cage().userData.cage); asTheHand(ways); for (const id of cagePartPoints(record, 'face', apart[0])) assert.ok(Math.hypot(...ways.get(twins[id]).map((value, k) => value - (k ? 1 : -1) * ways.get(id)[k])) < 1e-9);
  hand.escape();
  // One beside it, that has a twin and shares two of its points: all four of that twin move, and the two that are left alone.
  const beside = Array.from(page.twins).findIndex((twin, item) => { const points = cagePartPoints(record, 'face', item); return twin >= 0 && twin !== item && points.filter(id => mine.includes(id)).length === 2 && !points.some(id => record.pins.includes(id)); });
  assert.ok(beside >= 0); const next = cagePartPoints(record, 'face', beside); editor.select([one, beside]); editor.update(); assert.deepEqual(lit(), [page.twins[beside]]);
  hand = gizmo(page); hand.to(travel(1, 2, 1)); const both = wayOf(record, cage().userData.cage);
  assert.deepEqual([...both.keys()].sort((a, b) => a - b), [...new Set([...mine, ...next, ...next.map(id => twins[id])])].sort((a, b) => a - b));
  for (const id of next) assert.ok(Math.hypot(...both.get(twins[id]).map((value, k) => value - (k ? 1 : -1) * both.get(id)[k])) < 1e-9); hand.escape();
  // The three corners by themselves have theirs.
  editor.setPart('point'); editor.select(mine.filter(id => twins[id] >= 0)); editor.update();
  assert.equal(editor.summary, '3 points selected · Symmetry: 3 twins move too');
});

// Seen failing on: the corners that such a part shares with the lit one taken along by the hand (the second review of 30
// December: 48 of 64 such pairs of the horns and of the handle torn).
test('a part that reaches over the middle and has no twin, chosen with one beside it that has: that one and the lit one across from it go whole', async () => {
  const count = {}, plain = cageForm('horns'), before = cageTwinParts(plain, 'face', cageMirror(plain, 'x').twins);
  for (let id = 0; id < plain.verts.length; id++) {
    // A corner of a face that lies across the plane, taken out of its place: that face has no twin then.
    if (plain.pins?.includes(id) || !Array.from(before).some((twin, item) => twin === item && cagePartPoints(plain, 'face', item).includes(id))) continue;
    const form = structuredClone(plain); form.verts[id] = form.verts[id].map((value, k) => value + (k === 0 ? .4 * Math.sign(value) : k === 1 ? .3 : 0)); form.freeform = true; delete form.frozen;
    const page = await twinPage('face', { form }), { cage, editor, record, twins } = page, points = item => cagePartPoints(record, 'face', item), mirror = cageMirror(record, 'x').twins; if (mirror[id] >= 0) continue;
    const over = Array.from(twins).flatMap((twin, item) => twin < 0 && before[item] === item ? [item] : []), pairs = Array.from(twins).flatMap((twin, item) => twin >= 0 && twin !== item && points(item)[0] !== undefined && record.verts[points(item)[0]][0] > .1 && !points(item).some(point => record.pins?.includes(point)) ? [[item, twin]] : []);
    for (const middle of over) for (const [one, other] of pairs) {
      if (![one, other].some(item => points(item).some(point => points(middle).includes(point)))) continue;
      for (const [list, weights] of [[[middle, one], [1, 1]], [[one, middle], [1, 1]], [[middle, one], [1, .5]]]) {
        editor.select(list, weights); editor.update(); const hand = gizmo(page); hand.to(travel(8, 3, 0)); const ways = wayOf(record, cage().userData.cage), share = weights[list.indexOf(one)]; hand.escape();
        // (Whichever side the hand has: there each corner goes the most that a chosen part gives it, and across from it as its mirror image, however much the one with no twin was to go.)
        const mine = editor.selection.items.includes(one) ? one : other;
        for (const point of points(mine)) {
          const most = points(middle).includes(point) ? Math.max(...weights) : share, due = [8, 3, 0].map(value => most * value / 25), way = ways.get(point) ?? [0, 0, 0], across = ways.get(mirror[point]) ?? [0, 0, 0];
          assert.ok(Math.hypot(...way.map((value, k) => value - due[k])) < 1e-9 && Math.hypot(across[0] + way[0], across[1] - way[1], across[2] - way[2]) < 1e-9, `${list} (${weights}), point ${id} moved out: ${point} went ${way}, not ${due}, its twin ${across}`);
        }
        count[weights.join()] = (count[weights.join()] ?? 0) + 1;
      }
    }
  }
  assert.ok(count['1,1'] >= 20 && count['1,0.5'] >= 10, JSON.stringify(count));
});

// Seen failing on: such a part going as the hand does, the corners it shares with a lit one torn out of that; its turn
// taken as the hand's own; a pull's ends there left to the hand; what a soft selection carries along there left to it; the
// hand's move read only from a part chosen whole; the corners it shares with a lit one led by it, where Paint gave it more.
test('chosen on the far side from the hand, what has no twin goes as the hand\'s mirror image, as the lit parts beside it do: moved, turned, scaled, softly and pulled; a number typed is where it was typed', async () => {
  const { other: stray } = await twinPage(), form = structuredClone(cageForm('horns')), ids = cagePartPoints(form, 'face', stray), corner = ids[0];
  form.verts[corner] = form.verts[corner].map((value, k) => value + .6 * (value - ids.reduce((sum, id) => sum + form.verts[id][k], 0) / 4));
  const page = await twinPage('face', { form }), { cage, editor, history, record } = page, points = item => cagePartPoints(record, 'face', item), { at } = cageMirror(record, 'x'); assert.equal(page.twins[stray], -1);
  const place = (id, now = record) => cagePointWorld(cage(), now, id), flip = new THREE.Matrix4().makeScale(-1, 1, 1).setPosition(2 * 25 * at, 0, 0), across = delta => flip.clone().multiply(delta).multiply(flip);
  // Beside it on its own side, sharing a corner or an edge with it: the twins of what the hand has.
  const beside = Array.from(page.twins).flatMap((twin, item) => twin >= 0 && twin !== item && points(twin).some(id => ids.includes(id)) && !points(item).some(id => record.pins.includes(id)) ? [[item, twin]] : []), tried = { moved: 0, pulled: 0 }; assert.ok(beside.length > 1, `${beside.length} beside it`);
  for (const [mine, twin] of beside) {
    const centre = points(mine).reduce((sum, id) => sum.add(place(id)), new THREE.Vector3()).divideScalar(4), ways = [travel(3, 5, 1), about(centre, new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(.3, 1, .4).normalize(), .5)), about(centre, new THREE.Matrix4().makeScale(1.5, .7, 1.2))];
    editor.setPart('face'); editor.select([stray, mine]); editor.update(); assert.deepEqual([editor.selection.items, page.lit()], [[stray, mine], [twin]]);
    for (const soft of [false, true]) {
      editor.setSoft({ on: soft, reach: 45, curve: 'smooth', field: false }); editor.update();
      for (const [i, delta] of ways.entries()) {
        const hand = gizmo(page); hand.to(delta); const now = cage().userData.cage, off = (id, by) => place(id, now).distanceTo(place(id).applyMatrix4(by));
        const worst = Math.max(...points(mine).map(id => off(id, delta)), ...[...points(twin), ...ids].map(id => off(id, across(delta)))); assert.ok(worst < 1e-6, `${mine}, way ${i}, soft ${soft}: ${worst} mm off`);
        // (Carried along, each goes its share of the way of its own side.)
        if (soft && !i) for (const [id, way] of wayOf(record, now)) {
          const hands = [record.verts[id][0] > at ? 3 : -3, 5, 1], share = way.reduce((sum, value, k) => sum + 25 * value * hands[k], 0) / 35;
          assert.ok(share > 0 && share <= 1 + 1e-9 && Math.hypot(...way.map((value, k) => 25 * value - share * hands[k])) < 1e-6, `point ${id}: ${way.map(value => 25 * value)}`);
        }
        hand.escape(); tried.moved++;
      }
    }
    editor.setSoft({ on: false }); editor.update();
    if (points(twin).filter(id => ids.includes(id)).length !== 2) continue;
    const pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(4, 14, 1)); const made = cage().userData.cage, all = [...new Set([...points(mine), ...points(twin), ...ids])];
    const worst = endsOff(cage(), record, made, all, id => place(id).applyMatrix4(points(mine).includes(id) ? travel(4, 14, 1) : across(travel(4, 14, 1)))); assert.ok(worst < 1e-6, `${mine}: an end ${worst} mm off`);
    pull.escape(); tried.pulled++;
  }
  assert.ok(tried.moved === 6 * beside.length && tried.pulled > 0, JSON.stringify(tried));
  // Paint gave none of them the whole move: each goes its share of it, the one there as the mirror image all the same.
  for (const weights of [[.5, .5], [.25, .5], [1, .5], [.5, .25]]) for (const [mine] of beside) {
    editor.select([stray, mine], weights); editor.update(); const hand = gizmo(page), delta = travel(4, 6, 2); hand.to(delta); const ways = wayOf(record, cage().userData.cage); hand.escape();
    for (const [list, share, x] of [[points(mine), weights[1], 4], [ids.filter(id => !points(page.twins[mine]).includes(id)), weights[0], -4]]) for (const id of list) assert.ok(Math.hypot(...ways.get(id).map((value, k) => 25 * value - share * [x, 6, 2][k])) < 1e-6, `${weights}: point ${id} went ${ways.get(id).map(value => 25 * value)}`);
    tried.painted = (tried.painted ?? 0) + 1;
  }
  assert.equal(tried.painted, 4 * beside.length);
  // Typed: where it says, on whichever side; and the lit one across from there.
  editor.setOnSurface(false); editor.select([stray, beside[0][0]]); editor.update();
  for (const [axis, value] of [[1, 40], [0, 35]]) {
    editor.beginTransform(); history.begin(); for (const target of editor.targets) target.position.setComponent(axis, value); editor.applyTransforms(); editor.endTransform(); history.commit(); cageShown(cage()); editor.update();
    const put = id => place(id, cage().userData.cage).getComponent(axis); assert.ok([...ids, ...points(beside[0][0])].every(id => Math.abs(put(id) - value) < 1e-6), `${axis}: ${ids.map(put)}`);
    assert.ok(points(beside[0][1]).every(id => ids.includes(id) || Math.abs(put(id) - (axis ? value : 2 * 25 * at - value)) < 1e-6), 'the lit one');
  }
});

// Seen failing on: the gesture alone led from the side of the one grabbed, the choice left where it was (the review of 30
// December: with a pair both chosen and another beside it, as Box leaves them, every such part torn); only one that is lit
// bringing the choice over; the one grabbed not the one chosen last, the gizmo then the hand's on the other side.
test('whichever is grabbed, the whole choice is led from its side: a pair both chosen with another beside it, and one that has no twin with one that has, by any of their handles and by the gizmo after that', async () => {
  const drag = async ({ handle, editor }, item, shiftKey = false) => {
    const from = press(handle(item), { shiftKey }); handle(item).onpointerdown(from);
    for (const way of [20, 40]) { fire('pointermove', { pointerId: 1, buttons: 1, shiftKey, clientX: from.clientX + way, clientY: from.clientY }); await settle(); }
    fire('pointerup', { pointerId: 1, clientX: from.clientX + 40, clientY: from.clientY }); editor.update();
  };
  /** The points of `mine` have gone with the hand, along +X, all as far; those of `theirs`, across from them, against it. */
  const led = (record, now, mine, theirs, what) => {
    const ways = wayOf(record, now), long = Math.max(...mine.map(id => ways.get(id)?.[0] ?? 0)); assert.ok(long > .01, `${what}: with the hand`);
    for (const [ids, x] of [[mine, long], [theirs, -long]]) for (const id of ids) assert.ok(Math.hypot((ways.get(id)?.[0] ?? 0) - x, ...(ways.get(id) ?? [0, 0, 0]).slice(1)) < 1e-9, `${what}: point ${id} went ${ways.get(id)}, not ${x}`);
    assert.equal(ways.size, new Set([...mine, ...theirs]).size, what);
  };
  const count = {};
  for (const [form, part] of [['horns', 'face'], ['horns', 'edge'], ['handle', 'edge']]) {
    const page = await twinPage(part, { form }), { cage, editor, history, record, pairs } = page, now = () => editor.selection.items, points = (...items) => [...new Set(items.flatMap(item => cagePartPoints(record, part, item)))]; count[`${form} ${part}`] = 0;
    for (const [one, other] of pairs) for (const [two, twin] of pairs) {
      if (one === two || count[`${form} ${part}`] >= 3 || !points(two).some(id => points(one).includes(id)) || page.handle(other).dataset.stack || page.handle(one).dataset.stack) continue;
      // (With Shift an edge moves as without it.)
      for (const shift of part === 'edge' ? [true, false] : [false]) {
        editor.select([one, other, two]); editor.update(); assert.deepEqual(now(), [one, other, two]);
        await drag(page, other, shift); led(record, cage().userData.cage, points(other, twin), points(one, two), `${form} ${part} ${one} and ${two}, by ${other}${shift ? ' with Shift' : ''}`);
        assert.deepEqual(now(), [one, twin, other], 'the choice on the side of the one grabbed'); history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart(part);
      }
      // (And the gizmo from there; and by the one on the near side.)
      editor.select([one, twin, other]); editor.update(); const hand = gizmo(page); hand.to(travel(10, 0, 0)); led(record, cage().userData.cage, points(other, twin), points(one, two), 'the gizmo'); hand.escape();
      await drag(page, one); led(record, cage().userData.cage, points(one, two), points(other, twin), `${form} ${part} ${one} and ${two}, by ${one}`); assert.deepEqual(now(), [two, other, one]);
      history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart(part); count[`${form} ${part}`]++;
    }
  }
  // One that has no twin, on the left, and beside it there the twin of one on the right: by its own handle, and by that of the
  // other, seen from the front.
  const stood = [camera.position.clone(), camera.up.clone()]; camera.position.set(0, 40, 110); camera.up.set(0, 1, 0); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const { other: stray } = await twinPage(), form = structuredClone(cageForm('horns')), ids = cagePartPoints(form, 'face', stray), corner = ids[0];
  form.verts[corner] = form.verts[corner].map((value, k) => value + .6 * (value - ids.reduce((sum, id) => sum + form.verts[id][k], 0) / 4));
  const page = await twinPage('face', { form }), { cage, editor, history, record, pairs } = page, points = item => cagePartPoints(record, 'face', item), now = () => editor.selection.items; assert.equal(page.twins[stray], -1);
  count.stray = 0;
  for (const [mine, twin] of pairs.filter(([, item]) => points(item).some(id => ids.includes(id))).slice(0, 2)) {
    const right = points(mine), left = [...new Set([...points(twin), ...ids])];
    for (const list of [[mine, stray], [stray, mine]]) for (const [item, order, with_, against] of [[mine, [stray, mine], right, left], [stray, [twin, stray], left, right]]) {
      if (page.handle(item).hidden || page.handle(item).dataset.stack) continue;
      editor.select(list); editor.update(); await drag(page, item); assert.deepEqual(now(), order, `${list}, by ${item}`); led(record, cage().userData.cage, with_, against, `${list}, by ${item}`);
      history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face'); count.stray++;
    }
  }
  camera.position.copy(stood[0]); camera.up.copy(stood[1]); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  assert.ok(Object.values(count).every(judged => judged >= 3), JSON.stringify(count));
});

// Seen failing on: two that a quarter turn brings to one place along the axis taken for a number typed there (the review of
// 30 December: the pose at 90 degrees alone led from the other side, so the ring, which snaps by degrees, leapt).
test('a pair both chosen turned about the middle between them goes on evenly through a quarter turn', async () => {
  let judged = 0;
  for (const [form, part] of [['handle', 'face'], ['horns', 'edge']]) {
    const page = await twinPage(part, { form }), { cage, editor, pairs } = page;
    for (const pair of pairs) for (const turn of ['makeRotationY', 'makeRotationZ']) {
      editor.select(pair); editor.update(); const middle = editor.targets.reduce((sum, target) => sum.add(target.position), new THREE.Vector3()).divideScalar(editor.targets.length), hand = gizmo(page);
      const [before, at, after] = [89, 90, 91].map(degrees => { hand.to(about(middle, new THREE.Matrix4()[turn](degrees * Math.PI / 180))); return cage().userData.cage.verts; });
      const leap = Math.max(...at.map((place, id) => Math.hypot(...place.map((value, k) => value - (before[id][k] + after[id][k]) / 2)))); assert.ok(leap < .01, `${form} ${part} ${pair}, ${turn}: a leap of ${25 * leap} mm`);
      hand.escape(); judged++;
    }
  }
  assert.ok(judged > 20, `${judged} judged`);
});

// Seen failing on: those beyond the plane taken for the hand's mirror image whatever is chosen (the review of 30 December:
// two faces side by side pulled apart, the words saying that neither has a twin).
test('where nothing chosen has a twin Symmetry changes nothing: two side by side, one on each side of the middle, both go with the hand', async () => {
  const page = await cagePage('curl'), { cage, editor } = page, faces = cageOuterFaces(cage().userData.cage), record = cage().userData.cage; let judged = 0;
  editor.setPart('face');
  for (const axis of ['x', 'y']) {
    editor.setSymmetry({ on: true, axis }); editor.update(); const over = 'xyz'.indexOf(axis), mirror = cageMirror(record, axis), twins = cageTwinParts(record, 'face', mirror.twins), off = face => faces[face].reduce((sum, id) => sum + record.verts[id][over] - mirror.at, 0);
    for (let a = 0; a < faces.length; a++) for (let b = 0; b < faces.length; b++) {
      if (twins[a] >= 0 || twins[b] >= 0 || off(a) * off(b) >= 0 || !faces[a].some(id => faces[b].includes(id))) continue;
      editor.select([a, b]); editor.update(); const hand = gizmo(page); hand.to(axis === 'x' ? travel(10, 0, 0) : travel(0, 10, 0)); const ways = wayOf(record, cage().userData.cage);
      assert.equal(ways.size, new Set([...faces[a], ...faces[b]]).size); for (const [id, way] of ways) assert.ok(Math.abs(way[over] - .4) < 1e-9, `${axis} ${a} ${b}: point ${id} went ${way}`);
      assert.equal(editor.summary, '2 faces selected · Symmetry: no twin on the other side'); hand.escape(); judged++;
    }
  }
  assert.ok(judged > 40, `${judged} judged`);
});

// Seen failing on: such a point left to the hand unless a chosen one there has no twin either.
test('what a soft selection carries along on the far side goes as the hand\'s mirror image, a point that has no twin there too', async () => {
  const { other, one } = await twinPage(), form = structuredClone(cageForm('horns')), ids = cagePartPoints(form, 'face', other), corner = ids[0];
  form.verts[corner] = form.verts[corner].map((value, k) => value + .6 * (value - ids.reduce((sum, id) => sum + form.verts[id][k], 0) / 4));
  const page = await twinPage('face', { form }), { cage, editor, record, pairs } = page, { at, twins } = cageMirror(record, 'x'); assert.ok(twins[corner] < 0); let judged = 0;
  for (const [mine] of pairs) {
    editor.select([mine]); editor.setSoft({ on: true, reach: 120, curve: 'smooth', field: false }); editor.update(); const hand = gizmo(page); hand.to(travel(3, 5, 1));
    for (const [id, way] of wayOf(record, cage().userData.cage)) {
      const hands = [record.verts[id][0] > at ? 3 : -3, 5, 1], share = way.reduce((sum, value, k) => sum + 25 * value * hands[k], 0) / 35;
      assert.ok(share > 0 && share <= 1 + 1e-9 && Math.hypot(...way.map((value, k) => 25 * value - share * hands[k])) < 1e-6, `${mine}, point ${id}: ${way.map(value => 25 * value)}`); if (id === corner) judged++;
    }
    hand.escape(); editor.setSoft({ on: false });
  }
  assert.ok(judged > 1, `${judged} judged, ${one}`);
});

// Seen failing on: the one chosen last leading whichever side the number is on, so that the two change places; so too from the
// middle, where both lie in one place, their going as far as each other taken for a drag.
test('a place along the axis typed with both sides chosen is where the ones on that side go, and the others go across from there; a place along the other two is for both', async () => {
  for (const part of ['point', 'edge', 'face']) {
    const page = await twinPage(part), { cage, editor, history, record, one, other } = page, right = cagePartPoints(record, part, one), left = cagePartPoints(record, part, other), place = id => cagePointWorld(cage(), cage().userData.cage, id); editor.setOnSurface(false);
    const type = async (axis, value) => { editor.beginTransform(); history.begin(); for (const target of editor.targets) target.position.setComponent(axis, value); editor.applyTransforms(); editor.endTransform(); history.commit(); cageShown(cage()); editor.update(); };
    for (const [list, x] of [[[one, other], 30], [[other, one], 30], [[one, other], -30], [[other, one], -30]]) {
      editor.setPart(part); editor.select(list); editor.update(); await type(0, x);
      const [there, here] = x > 0 ? [right, left] : [left, right]; assert.ok(there.every(id => Math.abs(place(id).x - x) < 1e-6) && here.every(id => Math.abs(place(id).x + x) < 1e-6), `${part} ${list} at ${x}: ${right.map(id => place(id).x)} and ${left.map(id => place(id).x)}`);
      alikeMoves(record, cage().userData.cage); history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart(part); editor.select(list); editor.update();
      await type(1, 12); assert.ok([...right, ...left].every(id => Math.abs(place(id).y - 12) < 1e-6), `${part} ${list}: both at 12 up`); alikeMoves(record, cage().userData.cage);
      history.undo(); await cagesSettled([cage()]); cageShown(cage());
      // Typed into the middle first, both, and on from there.
      editor.setPart(part); editor.select(list); editor.update(); await type(0, 0); assert.ok([...right, ...left].every(id => Math.abs(place(id).x) < 1e-6)); editor.setPart(part); editor.select(list); editor.update();
      await type(0, x); assert.ok(right.every(id => Math.abs(place(id).x - 30) < 1e-6) && left.every(id => Math.abs(place(id).x + 30) < 1e-6), `${part} ${list} from the middle to ${x}: ${right.map(id => place(id).x)} and ${left.map(id => place(id).x)}`);
      for (let i = 0; i < 2; i++) { history.undo(); await cagesSettled([cage()]); cageShown(cage()); }
    }
  }
});

// Seen failing on: a Field left; the gradient on one side, or told twice with both sides chosen, or mirrored about the
// middle of the space on a Cage whose points stand aside; what is carried along lit on one side.
test('a soft move with Symmetry goes softly on both sides, the points themselves moved and no Field left; the gradient is told on both, and near the middle the side with more of the move leads', async () => {
  const { softTint } = await load('soft-tint');
  const page = await twinPage('face', { fields: true }), { cage, editor, scene, log, one, record, viewport } = page, { twins } = cageMirror(record, 'x');
  try {
    editor.select([one]); editor.setSoft({ on: true, reach: 45, curve: 'smooth' }); editor.update();
    assert.deepEqual([log.soft.mirrored, editor.soft.field], [true, true]);
    const weights = new Map(editor.targets.map(target => [target.userData.cagePoint, target.userData.selectionWeight])), both = [...weights.keys()].filter(id => weights.has(twins[id]));
    assert.ok(both.length >= 2 && [...weights.keys()].some(id => !weights.has(twins[id])), 'it reaches past the middle');
    // Lit on the other side as well: each face carried as its twin is.
    const soft = buttons(viewport).filter(button => button.dataset.cageFace !== undefined && button.dataset.soft === 'true').map(button => Number(button.dataset.cageFace));
    assert.ok(soft.length > 4 && soft.every(item => item === one || page.twins[item] === one || soft.includes(page.twins[item])), 'as much on one side as on the other');
    // The gradient: the stretches of the chosen face, and the same mirrored.
    const count = softTint.tint.stretches.length / 7, rows = Array.from({ length: count }, (_, k) => [...softTint.tint.stretches.slice(7 * k, 7 * k + 7)]);
    const over = ([ax, ay, az, bx, by, bz, w]) => [-ax, ay, az, -bx, by, bz, w], near = (a, b) => a.every((value, k) => Math.abs(value - b[k]) < .05);
    assert.equal(count, 12); assert.ok(rows.every(row => rows.some(each => near(each, over(row)))), 'each stretch has its own across');
    editor.select([one, page.other]); editor.update(); assert.equal(softTint.tint.stretches.length / 7, 12, 'both chosen: each told once'); editor.select([one]); editor.update();
    // A Cage whose points all stand aside: the plane is where they are alike, and the gradient lies about it.
    const aside = await cagePage({ ...structuredClone(record), verts: record.verts.map(([x, y, z]) => [x + .8, y, z]) }); aside.editor.setPart('face'); aside.editor.setSymmetry({ axis: 'x', on: true }); aside.editor.select([one]); aside.editor.setSoft({ on: true, reach: 45, curve: 'smooth' }); aside.editor.update();
    const told = Array.from({ length: softTint.tint.stretches.length / 7 }, (_, k) => [...softTint.tint.stretches.slice(7 * k, 7 * k + 7)]), there = ([ax, ay, az, bx, by, bz, w]) => [2 * 25 * .8 - ax, ay, az, 2 * 25 * .8 - bx, by, bz, w];
    assert.equal(told.length, 12); assert.ok(told.every(row => told.some(each => near(each, there(row)))), 'about the plane of the Cage\'s own points'); aside.editor.setSoft({ on: false }); aside.editor.select([]);
    editor.update();
    const hand = gizmo(page); hand.to(travel(4, 7, -2)); const now = cage().userData.cage, ways = wayOf(record, now);
    assert.ok(alikeMoves(record, now) > 16); assert.equal(scene.objects.length, 1, 'no Field');
    for (const [id, way] of ways) {
      // The hand's way, by the larger of the two weights: straight for the one that leads, mirrored for the other.
      const mine = weights.get(id) ?? 0, theirs = weights.get(twins[id]) ?? 0, share = Math.max(mine, theirs), lead = mine >= theirs ? 1 : -1;
      if (Math.abs(mine - theirs) > .05 * share) assert.ok(Math.hypot(way[0] - lead * share * 4 / 25, way[1] - share * 7 / 25, way[2] + share * 2 / 25) < 1e-6, `point ${id}: ${way} by ${mine} against ${theirs}`);
    }
    hand.end(); assert.deepEqual([scene.objects.length, page.history.canUndo], [1, true]);
    // Symmetry off again: a Field, as ever.
    page.history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setSymmetry({ on: false }); editor.setPart('face'); editor.select([one]); editor.update();
    assert.equal(log.soft.mirrored, undefined); const plain = gizmo(page); plain.to(travel(4, 7, -2)); plain.end(); assert.equal(scene.objects.length, 2);
  } finally { softTint.tint = null; }
});

// Seen failing on: the gradient on the chosen side alone; the lighter of the two sides told; the twins' places not mirrored.
test('along the cage too (Surface) the gradient with Symmetry lies on both sides alike, follows a move there, and is the same with both sides chosen', async () => {
  const { softTint } = await load('soft-tint'), page = await twinPage('face'), { cage, editor, one, other } = page;
  // (Each corner of the clay's triangles, and the place across from it: how many are tinted, and how far apart the two are told.)
  const judged = () => {
    const { triangles } = cageBuilt(cage()), { grid } = softTint.tint, at = new THREE.Vector3(); let tinted = 0, apart = 0, right = 0;
    for (let i = 0; i < triangles.length; i += 9) {
      at.set(triangles[i], triangles[i + 1], triangles[i + 2]).applyMatrix4(cage().matrixWorld); const here = read(grid, at.toArray()), over = read(grid, [-at.x, at.y, at.z]);
      apart = Math.max(apart, Math.abs(here - over)); if (here < .25) { tinted++; if (at.x > 0) right++; }
    }
    return { tinted, right, apart };
  };
  const come = async () => { for (let i = 0; i < 6; i++) await settle(); await cagesSettled([cage()]); cageShown(cage()); editor.update(); };
  try {
    editor.select([one]); editor.setSoft({ on: true, reach: 45, curve: 'smooth', along: true }); editor.update();
    const rest = judged(); assert.ok(rest.tinted > 200 && rest.right > .4 * rest.tinted && rest.right < .6 * rest.tinted && rest.apart < .06, JSON.stringify(rest));
    const hand = gizmo(page); hand.to(travel(9, 12, -4)); await come(); const moved = judged(); assert.ok(moved.tinted > 200 && moved.apart < .06, JSON.stringify(moved)); hand.escape(); await come();
    editor.select([one, other]); editor.update(); const both = judged(); assert.deepEqual([both.tinted, both.right], [rest.tinted, rest.right]);
  } finally { softTint.tint = null; }
});

// Seen failing on: a point only carried along, standing where it did, taken to lead its twin that a number was typed for.
test('a number typed with Symmetry goes for what is chosen and its twin, and nothing that is only carried along', async () => {
  const page = await twinPage('point', { fields: true }), { cage, editor, history, scene, record, pairs } = page, { twins } = cageMirror(record, 'x'), place = id => cagePointWorld(cage(), cage().userData.cage, id);
  editor.setOnSurface(false); editor.update();
  /** Each chosen point set to what is typed for it, as the Position boxes do: no point only carried along is touched. */
  const type = to => { editor.beginTransform(); history.begin(); for (const target of editor.targets) if (target.userData.selectionSoft !== true) target.position.copy(to(target.userData.cagePoint)); editor.applyTransforms(); editor.endTransform(); history.commit(); cageShown(cage()); editor.update(); };
  const [a, b] = pairs[0], was = place(a), wanted = was.clone().add(new THREE.Vector3(3, 8, -5));
  editor.select([a]); editor.setSoft({ on: true, reach: 60, curve: 'smooth' }); editor.update();
  assert.ok(editor.targets.length > 6 && editor.targets.some(target => target.userData.cagePoint === b), 'the reach takes the twin itself in');
  type(() => wanted);
  assert.deepEqual([...wayOf(record, cage().userData.cage).keys()].sort((x, y) => x - y), [a, b].sort((x, y) => x - y)); alikeMoves(record, cage().userData.cage);
  assert.ok(place(a).distanceTo(wanted) < 1e-6 && scene.objects.length === 1, 'where it was typed, and no Field'); history.undo(); await cagesSettled([cage()]); cageShown(cage());
  // A point near the middle that Paint gave little, beside another chosen whole: its twin is carried by more than the point weighs, and still follows it.
  const right = [...twins].map((twin, id) => id).filter(id => twins[id] >= 0 && record.verts[id][0] > .01 && !record.pins?.includes(id)).sort((x, y) => record.verts[x][0] - record.verts[y][0]), near = right[0];
  const beside = right.slice(1).sort((x, y) => place(x).distanceTo(place(near)) - place(y).distanceTo(place(near)))[0];
  editor.setPart('point'); editor.select([near, beside], [.1, 1]); editor.update();
  const carried = editor.targets.find(target => target.userData.cagePoint === twins[near]); assert.ok(carried?.userData.selectionSoft && carried.userData.selectionWeight > .1, 'carried by more');
  const lift = new THREE.Vector3(0, 6, 0), starts = new Map([near, beside].map(id => [id, place(id).add(lift)])); type(id => starts.get(id));
  assert.ok([near, beside].every(id => place(id).distanceTo(starts.get(id)) < 1e-6), 'both where they were typed'); assert.equal(alikeMoves(record, cage().userData.cage), 4);
});

// Seen failing on: the hand's way taken whole, sideways as well; the right side's points leading the left's.
test('what lies across the middle stays there with Symmetry: pushed sideways it does not go, lifted it goes, and scaled it widens on both sides alike', async () => {
  const page = await twinPage('face'), { cage, editor, record, twins } = page;
  const across = Array.from(twins).flatMap((twin, item) => twin === item && !cagePartPoints(record, 'face', item).some(id => record.pins?.includes(id)) ? [item] : []); assert.equal(across.length, 3);
  for (const item of across) {
    editor.select([item]); editor.update(); const ids = cagePartPoints(record, 'face', item), hand = gizmo(page);
    hand.to(travel(12, 7, -3)); const ways = wayOf(record, cage().userData.cage);
    for (const id of ids) assert.ok(Math.hypot(ways.get(id)[0], ways.get(id)[1] - 7 / 25, ways.get(id)[2] + 3 / 25) < 1e-6, `face ${item}, point ${id}: ${ways.get(id)}`);
    hand.to(about(new THREE.Vector3(0, 0, 0), new THREE.Matrix4().makeScale(1.5, 1, 1))); alikeMoves(record, cage().userData.cage); hand.escape();
  }
});

// Seen failing on: cells asked for the chosen face alone, or in the order chosen; the pull on one side, or by the twins from
// before the cells came; pulled by its lit twin from the other side; the new faces' handles not marked; one new cell said
// where there are two.
test('with Shift held a face and its twin are pulled out together: both new cells in one Undo step, the chosen side\'s new face chosen and its twin lit, and the next pull starts at once', async () => {
  const page = await twinPage(), { cage, editor, history, log, one, other, record, handle } = page, before = JSON.stringify(record), axis = way => way.map((value, k) => k ? value : -value);
  editor.select([one]); editor.update(); log.asked.length = 0;
  const faces = [one, other].sort((a, b) => a - b).map(item => cageOuterFaces(record)[item]), pull = shiftGizmo(page, 'translate');
  assert.deepEqual(log.asked, [{ kind: 'open', faces }], 'one request, whichever side is chosen');
  await answered(); pull.to(travel(8, 12, 3));
  const now = cage().userData.cage, fresh = now.verts.map((_, id) => id).slice(record.verts.length), { twins } = cageMirror(now, 'x');
  assert.deepEqual([now.cells.length - record.cells.length, fresh.length, cageTwinned({ twins })], [2, 8, now.verts.length]);
  assert.deepEqual(now.verts.slice(0, record.verts.length), record.verts, 'the points they left stay');
  // The end on the hand's side is where the hand took it, the other where that is mirrored.
  const mine = cagePartPoints(record, 'face', one), at = id => record.verts[id].map((value, k) => value + [8, 12, 3][k] / 25), due = [...mine.map(at), ...mine.map(id => axis(at(id)))];
  for (const place of due) assert.ok(fresh.some(id => Math.hypot(...now.verts[id].map((value, k) => value - place[k])) < 1e-9), `an end at ${place}`);
  assert.equal(log.said.at(-1), 'Extrude · Let go to keep the new cells, Escape to leave them');
  pull.end();
  const cap = editor.selection.items, over = cagePartPoints(now, 'face', cap[0]);
  assert.deepEqual([cap.length, over.every(id => now.verts[id][0] > 0), page.lit().length, log.said.at(-1), history.canUndo], [1, true, 1, 'Extrude on both sides · 1 new face chosen · Shift+drag pulls the next out of it · Ctrl+Z undoes', true]);
  assert.equal(cagePartKey(cagePartPoints(now, 'face', page.lit()[0])), cagePartKey(over.map(id => twins[id])));
  // The next pull has been asked for, of both. A press on the lit one of the other side takes the choice there, and asks
  // for nothing more.
  assert.equal(log.asked.length, 2); assert.equal(log.asked[1].faces.length, 2); await answered(); await cagesSettled([cage()]); cageShown(cage()); editor.update();
  const across = page.lit()[0], square = handle(across); assert.equal(square.hidden, false);
  const from = press(square, { shiftKey: true }); square.onpointerdown(from); await answered();
  fire('pointermove', { pointerId: 1, buttons: 1, clientX: from.clientX - 60, clientY: from.clientY - 20 }); cageShown(cage()); editor.update();
  const twice = cage().userData.cage; assert.deepEqual([twice.cells.length - now.cells.length, log.asked.length], [2, 2]);
  assert.equal(cageTwinned(cageMirror(twice, 'x')), twice.verts.length); assert.match(log.said.at(-1), /^Extrude · [\d.]+ mm out · Let go to keep the new cells, Escape to leave them$/);
  fire('pointerup', { pointerId: 1, clientX: from.clientX - 60, clientY: from.clientY - 20 });
  assert.ok(cagePartPoints(twice, 'face', editor.selection.items[0]).every(id => twice.verts[id][0] < 0), 'the new face of the side pressed');
  history.undo(); assert.equal(JSON.stringify(cage().userData.cage), JSON.stringify(now)); history.undo(); assert.equal(JSON.stringify(cage().userData.cage), before);
});

// Seen failing on: the new points' twins looked for anew, by where they lie (the second review of 30 December: one corner of the
// lit side's new cell stayed on the form, 6 of 13 such pulls of the horns and 8 of 17 of the handle's; a new point has fewer
// edges than the one it left, and so less room to be found in).
test('a face with a corner nudged out of its place, its twin lit all the same, is pulled out on both sides whole', async () => {
  const count = {}, step = { horns: 1, handle: 4 };
  for (const form of ['horns', 'handle']) for (const far of [5, 8]) for (let id = 0; id < cageForm(form).verts.length; id += step[form]) {
    const nudged = structuredClone(cageForm(form)); if (nudged.pins?.includes(id)) continue;
    const way = [Math.sin(7 * id + far), Math.cos(3 * id), Math.sin(id)], long = Math.hypot(...way); nudged.verts[id] = nudged.verts[id].map((value, k) => value + way[k] / long * far / 25); nudged.freeform = true; delete nudged.frozen;
    const { twins } = cageMirror(nudged, 'x'), of = cageTwinParts(nudged, 'face', twins), face = cageOuterFaces(nudged).findIndex((ids, item) => ids.includes(id) && of[item] >= 0 && of[item] !== item); if (face < 0) continue;
    const page = await cagePage(nudged), { cage, editor } = page; editor.setSymmetry({ on: true, axis: 'x' }); editor.setPart('face'); editor.select([face]); editor.update();
    const pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(4, 9, 2)); const now = cage().userData.cage; if (now.verts.length === nudged.verts.length) { pull.escape(); continue; }
    const mine = cagePartPoints(nudged, 'face', face), due = [...mine.map(one => nudged.verts[one].map((value, k) => value + [4, 9, 2][k] / 25)), ...mine.map(one => nudged.verts[twins[one]].map((value, k) => value + [-4, 9, 2][k] / 25))];
    const ends = now.verts.slice(nudged.verts.length), off = Math.max(...due.map(at => Math.min(...ends.map(end => Math.hypot(...end.map((value, k) => value - at[k]))))));
    assert.ok(ends.length === 8 && off < 1e-9, `${form}, point ${id} nudged ${far} mm, face ${face}: an end ${25 * off} mm off`); pull.escape(); count[form] = (count[form] ?? 0) + 1;
  }
  assert.ok(count.horns >= 10 && count.handle >= 8, JSON.stringify(count));
});

// Seen failing on: the choice left on the side it was on, by the square or by the clay, and so the new faces chosen there and
// not under the hand.
test('with a pair both chosen and another beside it, Shift+drag of the one on the far side brings the choice over to it, by its square and by its clay', async () => {
  const page = await twinPage(), { cage, editor, history, log, record, pairs, handle, canvas } = page, points = item => cagePartPoints(record, 'face', item); let judged = 0;
  const found = pairs.flatMap(([one, other]) => pairs.filter(([two]) => two !== one && points(two).some(id => points(one).includes(id))).map(([two, twin]) => ({ one, other, two, twin }))).slice(0, 3);
  const { skin } = cageBuilt(cage()), clay = f => new THREE.Vector3(...skin.at.subarray(3 * skin.charts[skin.side ** 2 * f + (skin.side ** 2 >> 1)])).applyMatrix4(cage().matrixWorld);
  for (const { one, other, two, twin } of found) for (const by of ['square', 'clay']) {
    editor.select([one, other, two]); editor.update(); await answered(); let from, id = 1;
    if (by === 'square') { from = press(handle(other), { shiftKey: true }); handle(other).onpointerdown(from); }
    else {
      const at = clay(other), on = at.clone().project(camera); id = 5; from = { clientX: (on.x + 1) / 2 * 800, clientY: (1 - on.y) / 2 * 600 }; log.clayAt = () => ({ object: cage(), point: at });
      fire('pointerdown', { pointerId: id, button: 0, buttons: 1, isPrimary: true, shiftKey: true, target: canvas, ...from });
    }
    const go = { pointerId: id, buttons: 1, isPrimary: true, shiftKey: true, target: canvas, clientX: from.clientX - 40, clientY: from.clientY - 20 };
    fire('pointermove', go); await answered(); fire('pointermove', go); cageShown(cage()); editor.update(); fire('pointerup', { ...go, button: 0 }); log.clayAt = null; await answered();
    const now = cage().userData.cage, ends = editor.selection.items, near = (at, list) => list.reduce((best, item) => { const way = Math.hypot(...middle(record, item).map((value, k) => value - at[k])); return way < best[1] ? [item, way] : best; }, [-1, Infinity])[0];
    const middle = (of, item) => cagePartPoints(of, 'face', item).reduce((sum, point) => sum.map((value, k) => value + of.verts[point][k] / 4), [0, 0, 0]);
    assert.deepEqual([now.cells.length - record.cells.length, ends.map(item => near(middle(now, item), [one, other, two, twin]))], [4, [one, twin, other]], `${one}, ${other} and ${two}, by the ${by}`);
    assert.ok(ends.every(item => cagePartPoints(now, 'face', item).every(point => point >= record.verts.length))); assert.equal(cageTwinned(cageMirror(now, 'x')), now.verts.length); judged++;
    history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('face');
  }
  assert.ok(judged >= 4, `${judged} judged`);
});

// Seen failing on: an Inset asked for one side, or drawn on one; both sides' new faces chosen.
test('a pull with both sides chosen has each new end on its own side, by the one under the hand; one across the middle stays there; Escape takes both cells back; Scale cuts both borders', async () => {
  const page = await twinPage(), { cage, editor, log, one, other, record, twins, viewport } = page;
  for (const [list, side] of [[[one, other], -1], [[other, one], 1]]) {
    editor.select(list); editor.update(); const pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(10, 5, 0));
    const now = cage().userData.cage, fresh = now.verts.slice(record.verts.length), lead = cagePartPoints(record, 'face', side > 0 ? one : other).map(id => record.verts[id][0]);
    assert.equal(cageTwinned(cageMirror(now, 'x')), now.verts.length); assert.equal(fresh.length, 8);
    const went = fresh.filter(at => Math.sign(at[0]) === side).map(at => at[0]).sort((a, b) => a - b), from = lead.sort((a, b) => a - b); assert.equal(went.length, 4);
    went.forEach((x, k) => assert.ok(Math.abs(x - from[k] - .4) < 1e-9, `${x} from ${from[k]}`));
    pull.escape(); assert.deepEqual([cage().userData.cage === record, editor.selection.items, page.history.canUndo], [true, list, false]);
  }
  // Across the middle: pulled up it goes up, and sideways not at all.
  const across = Array.from(twins).findIndex((twin, item) => twin === item && !cagePartPoints(record, 'face', item).some(id => record.pins.includes(id)));
  editor.select([across]); editor.update(); let pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(10, 5, 0));
  const up = cage().userData.cage; assert.equal(up.verts.length, record.verts.length + 4); assert.equal(cageTwinned(cageMirror(up, 'x')), up.verts.length);
  for (const at of up.verts.slice(record.verts.length)) assert.ok(cagePartPoints(record, 'face', across).some(id => Math.hypot(at[0] - record.verts[id][0], at[1] - record.verts[id][1] - .2, at[2] - record.verts[id][2]) < 1e-9));
  pull.escape();
  // Scale: the borders of both are drawn while the hand is at it, and cut in one step, the chosen side's face chosen.
  editor.select([one]); editor.update(); log.asked.length = 0; pull = shiftGizmo(page, 'scale'); pull.to(new THREE.Matrix4(), 40, .7); await answered(); editor.update();
  const cuts = () => viewport.children.flatMap(child => child.children).filter(child => child.tagName === 'SVG').flatMap(child => child.children).filter(line => line.getAttribute('data-cut') === 'true' && line.getAttribute('visibility') === 'visible').length;
  assert.equal(cuts(), 8, 'four lines on each side');
  assert.deepEqual(log.asked.map(({ kind, faces }) => [kind, faces.map(cagePartKey)]), [['inset', [one, other].map(item => cagePartKey(cageOuterFaces(record)[item]))]]);
  pull.end(); await answered();
  const cut = cage().userData.cage; assert.equal(cageTwinned(cageMirror(cut, 'x')), cut.verts.length); assert.deepEqual([editor.selection.items.length, page.lit().length, log.steps], [1, 1, 1]);
  assert.ok(cagePartPoints(cut, 'face', editor.selection.items[0]).every(id => cut.verts[id][0] > 0)); assert.match(log.said.at(-1), /^Inset on both sides · 1 new face chosen/);
});

// Seen failing on: Crease, or the others, on one side; both sides' new faces chosen.
test('the tools work on both sides, each in one Undo step: Extrude and Inset choose the chosen side\'s new faces, Crease creases both edges, and Loop cut chooses the ring asked for', async () => {
  const page = await twinPage(), { cage, editor, history, log, one, other, record, pairs } = page, two = pairs.find(([item]) => item !== one);
  for (const [tool, words] of [['extrude', /^Extrude on both sides · 2 new faces chosen/], ['inset', /^Inset on both sides · 2 new faces chosen/]]) {
    editor.setPart('face'); editor.select([one, two[1]]); editor.update(); log.asked.length = 0; editor.useTool(tool); assert.equal(log.said.at(-1), `${tool === 'extrude' ? 'Extrude' : 'Inset'} on both sides · Working`);
    // (The two were chosen on either side of the middle: they come together on the side of the one chosen last.)
    assert.deepEqual(log.asked[0].faces, [other, two[1], one, two[0]].map(item => [...cageOuterFaces(record)[item]]), 'those chosen first'); await answered();
    const now = cage().userData.cage, made = editor.selection.items; assert.match(log.said.at(-1), words);
    assert.deepEqual([made.length, page.lit().length, cageTwinned(cageMirror(now, 'x'))], [2, 2, now.verts.length]);
    // Each new face is that of the face it came from, in the order chosen, and on the side that was chosen.
    const middle = (from, item) => cagePartPoints(from, 'face', item).reduce((sum, id) => sum.map((value, axis) => value + from.verts[id][axis] / 4), [0, 0, 0]);
    const near = (at, list) => list.map(item => Math.hypot(...middle(record, item).map((value, axis) => value - at[axis]))).reduce((best, way, i, ways) => way < ways[best] ? i : best, 0);
    assert.deepEqual(made.map(item => near(middle(now, item), [other, two[1], one, two[0]])), [0, 1]);
    assert.ok(made.every(item => middle(now, item)[0] < 0));
    history.undo(); assert.equal(JSON.stringify(cage().userData.cage), JSON.stringify(record)); assert.equal(history.canUndo, false);
  }
  const edges = await twinPage('edge'), { record: horns, one: a, other: b } = edges, key = item => cagePartKey(cageOuterEdges(horns)[item]);
  edges.editor.select([a]); edges.editor.update(); edges.editor.setCrease(.6);
  const creased = edges.cage().userData.cage.creases; assert.deepEqual([creased[key(a)], creased[key(b)], edges.log.said.at(-1), edges.log.steps], [.6, .6, 'Crease on both sides · 1 edge at 0.6', 1]);
  edges.history.undo(); edges.editor.setPart('edge');
  // (An edge whose ring stays on its own side.)
  const single = edges.pairs.find(([item]) => { try { const { model } = builder.edit(horns, { kind: 'loop', edge: [...cageOuterEdges(horns)[item]], at: .5 }); return cageTwinned(cageMirror(model, 'x')) === horns.verts.length; } catch { return false; } });
  assert.ok(single); edges.editor.select([single[0]]); edges.editor.update(); edges.editor.useTool('loop'); await answered();
  const cut = edges.cage().userData.cage, ring = edges.editor.selection.items; assert.equal(cageTwinned(cageMirror(cut, 'x')), cut.verts.length);
  assert.ok(ring.length >= 3 && ring.every(item => cagePartPoints(cut, 'edge', item).every(id => cut.verts[id][0] > 0 && id >= horns.verts.length)), 'the right side\'s ring');
  assert.equal(edges.lit().length, ring.length); assert.match(edges.log.said.at(-1), /^Loop cut on both sides · \d+ new edges chosen/);
  // An edge and its twin both chosen, as a box drawn round the Cage takes them: one loop, the hand's, and its twin's.
  for (const [list, side] of [[[single[1], single[0]], 1], [[single[0], single[1]], -1]]) {
    edges.history.undo(); await cagesSettled([edges.cage()]); cageShown(edges.cage()); edges.editor.setPart('edge'); edges.editor.select(list); edges.editor.update();
    assert.equal(edges.editor.toolsState.tools.find(({ tool }) => tool === 'loop').refusal, undefined); edges.editor.useTool('loop'); await answered();
    const both = edges.cage().userData.cage, made = edges.editor.selection.items; assert.deepEqual([both.verts.length, both.cells.length, made.length, edges.lit().length, cageTwinned(cageMirror(both, 'x'))], [cut.verts.length, cut.cells.length, ring.length, ring.length, both.verts.length]);
    assert.ok(made.every(item => cagePartPoints(both, 'edge', item).every(id => side * both.verts[id][0] > 0)), 'the ring of the side chosen last');
  }
  // Two edges on one side are two loops, still: refused in the words it always has.
  edges.history.undo(); await cagesSettled([edges.cage()]); cageShown(edges.cage()); edges.editor.setPart('edge'); edges.editor.select([edges.pairs[0][0], edges.pairs[1][0]]); edges.editor.update();
  assert.equal(edges.editor.toolsState.tools.find(({ tool }) => tool === 'loop').refusal, 'Loop cut cuts across one edge · Choose one edge');
});

// Seen failing on: the helper not told of the twins; the merge without them; a loop that slides alone still lit over there,
// or not said to; one that is its own twin said to slide alone.
test('Slide takes the loop\'s twin along and merges both; a loop whose other side has none slides on this side alone, and nothing over there is lit; one that would go both ways is refused', async () => {
  const page = await twinPage('edge', { slide: railsOf }), { cage, editor, log, record, pairs } = page;
  // A loop of the right side that slides whole: its first pose, on both sides, and let go at the end, merged on both.
  const planned = item => { try { return builder.edit(record, { kind: 'slide', edges: [[...cageOuterEdges(record)[item]]], twins: Array.from(cageMirror(record, 'x').twins) }); } catch { return null; } };
  const [loop] = pairs.find(([item]) => { const plan = planned(item); if (!plan?.both) return false; try { builder.edit(record, { kind: 'merge', edges: plan.edges, side: 1, twins: Array.from(cageMirror(record, 'x').twins) }); return true; } catch { return false; } });
  editor.select([loop]); editor.update(); editor.slideTo(40); await answered(); editor.update();
  const count = planned(loop).edges.length, slid = cage().userData.cage; assert.equal(alikeMoves(record, slid), planned(loop).rails.length);
  assert.deepEqual([editor.selection.items.length, page.lit().length], [count, count]);
  // The tick and the plane stay as they are while it slides, and it is said: its twin slides by what they were.
  for (const patch of [{ on: false }, { axis: 'z' }]) { assert.equal(editor.setSymmetry(patch), false); assert.deepEqual([editor.symmetry.on, editor.symmetry.axis, log.said.at(-1)], [true, 'x', 'Symmetry stays as it is while a loop slides · Try again when that is done']); }
  editor.slideTo(40, true); assert.equal(log.said.at(-1), `Slide · ${count} edges, and as many on the other side, slid +40% of the way to the next loop · Ctrl+Z undoes`);
  page.history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('edge'); editor.select([loop]); editor.update();
  editor.slideTo(100); await answered(); editor.slideTo(100, true); assert.equal(log.said.at(-1), 'Slide · Merging the loop and its twin into those they have reached'); await answered();
  const merged = cage().userData.cage; assert.equal(cageTwinned(cageMirror(merged, 'x')), merged.verts.length); assert.equal(record.verts.length - merged.verts.length, planned(loop).rails.length);
  assert.match(log.said.at(-1), /^Slide · The loop and its twin were merged into those they reached: \d+ points fewer, the form as it was/);
  // Both chosen, which one press or Ctrl+A may do: the one on the hand's side is asked for, and the other goes as its twin.
  page.history.undo(); await cagesSettled([cage()]); cageShown(cage()); editor.setPart('edge'); const twin = page.twins[loop]; editor.select([loop, twin]); editor.update();
  editor.slideTo(40); await answered(); editor.update(); assert.deepEqual([log.slides.at(-1).length, alikeMoves(record, cage().userData.cage), editor.selection.items.length, page.lit().length], [1, planned(loop).rails.length, count, count]);
  editor.slideTo(0, true);
  // A loop that goes round through the middle is its own twin: it slides as without Symmetry, and nothing is said of it.
  const box = await cagePage(cutBox(), undefined, railsOf), plain = box.cage().userData.cage, ring = ringOf(plain), cutAt = [0, 1, 2].find(k => plain.verts.slice(8).every(at => at[k] === plain.verts[8][k]));
  box.editor.setSymmetry({ axis: 'xyz'[(cutAt + 1) % 3], on: true }); box.editor.setPart('edge'); box.editor.select([ring[0]]); box.editor.update();
  box.editor.slideTo(40); await answered(); box.editor.update(); assert.equal(box.editor.selection.items.length, 4); box.editor.slideTo(40, true);
  assert.equal(box.log.said.at(-1), 'Slide · 4 edges slid +40% of the way to the next loop · Ctrl+Z undoes'); assert.equal(wayOf(plain, box.cage().userData.cage).size, 4);
  // Across the way it slides, its two sides would go opposite ways.
  box.history.undo(); await cagesSettled([box.cage()]); cageShown(box.cage()); box.editor.setSymmetry({ axis: 'xyz'[cutAt] }); box.editor.setPart('edge'); box.editor.select([ring[0]]); box.editor.slideTo(40); await answered();
  assert.match(box.log.said.at(-1), /^Slide · With Symmetry on this loop cannot slide/);
  // The handle, across Y: joined across below and open above.
  const handle = await cagePage('handle', undefined, railsOf), form = handle.cage().userData.cage, mirror = cageMirror(form, 'y'), across = cageTwinParts(form, 'edge', mirror.twins), told = item => { try { return builder.edit(form, { kind: 'slide', edges: [[...cageOuterEdges(form)[item]]], twins: Array.from(mirror.twins) }); } catch (error) { return error.message; } };
  handle.editor.setSymmetry({ axis: 'y', on: true }); handle.editor.setPart('edge'); handle.editor.update();
  const alone = Array.from(across).findIndex((twin, item) => { const plan = told(item); return typeof plan === 'object' && !plan.both && plan.edges.every(ids => !plan.edges.some(each => cagePartKey(each) === cagePartKey(ids.map(id => mirror.twins[id])))); });
  handle.editor.syncTools(); const row = handle.log.symmetry.twins; assert.ok(row > 50, `${row} edges with a twin`);
  handle.editor.select([alone]); handle.editor.slideTo(30); await answered(); handle.editor.update(); handle.editor.syncTools();
  assert.equal(handle.log.symmetry.twins, row, 'the row says of the Cage, not of this loop');
  const lit = () => buttons(handle.viewport).filter(button => button.dataset.cageEdge !== undefined && button.dataset.twin === 'true').length;
  assert.equal(wayOf(form, handle.cage().userData.cage).size, told(alone).rails.length); assert.equal(lit(), 0);
  handle.editor.slideTo(30, true); assert.match(handle.log.said.at(-1), /^Slide · \d+ edges? on this side alone slid \+30%/);
  // Merged into the next at the end, it says so too, before and after.
  const again = () => { handle.history.undo(); handle.editor.setPart('edge'); }, ends = Array.from(across).findIndex((_, item) => { const plan = told(item); return typeof plan === 'object' && !plan.both && !plan.stops?.length && plan.edges.every(ids => !plan.edges.some(each => cagePartKey(each) === cagePartKey(ids.map(id => mirror.twins[id])))); });
  again(); await cagesSettled([handle.cage()]); cageShown(handle.cage()); assert.ok(ends >= 0); handle.editor.select([ends]); handle.editor.slideTo(100); await answered(); assert.equal(handle.log.said.at(-1), 'Slide · Let go here to merge the loop into the one it has reached, on this side alone');
  handle.editor.slideTo(100, true); await answered(); assert.match(handle.log.said.at(-1), /^Slide · The loop was merged into the one it reached, on this side alone: \d+ points fewer, the form as it was · Ctrl\+Z undoes$/);
  handle.history.undo(); await cagesSettled([handle.cage()]); cageShown(handle.cage()); handle.editor.setPart('edge');
  const both = Array.from(across).findIndex((_, item) => typeof told(item) === 'string' && told(item).startsWith('With Symmetry on this loop cannot slide'));
  assert.ok(both >= 0); handle.editor.select([both]); handle.editor.slideTo(30); await answered();
  assert.deepEqual([handle.log.said.at(-1), handle.cage().userData.cage.verts.every((at, id) => at.every((value, k) => value === form.verts[id][k])), handle.editor.interacting], [`Slide · ${told(both)}`, true, false]);
});

// Seen failing on: the words of a loop that meets its twin those of any other; the end where it cannot be merged not said
// before, or its loop taken back there; the two merged each into the other's place.
test('Slide with nothing between a loop and its twin: they come to the middle and become one, and the words say so; a loop that stops part way is said to go no farther, and stays there', async () => {
  // (A loop next to its twin, and the way that takes the two together: the whole ones of the Open handle; on the Rounded box each edge is a loop that stops part way.)
  const pageOf = async name => {
    const page = await cagePage(name, undefined, railsOf), { cage, editor } = page, record = cage().userData.cage, mirror = cageMirror(record, 'x'), outer = cageOuterEdges(record); editor.setSymmetry({ axis: 'x', on: true }); editor.setPart('edge'); editor.update();
    const plans = outer.map(edge => { try { return builder.edit(record, { kind: 'slide', edges: [[...edge]], twins: Array.from(mirror.twins) }); } catch { return null; } });
    for (const way of [1, -1]) { const loop = plans.findIndex(plan => plan?.both && plan.rails.some(rail => rail[way > 0 ? 2 : 0] === mirror.twins[rail[1]]) && !!plan.stops?.includes(way) === (name === 'box')); if (loop >= 0) return { ...page, record, plan: plans[loop], loop, way, sign: way > 0 ? '+' : '-' }; }
    return assert.fail(`no such loop of the ${name}`);
  };
  const { cage, editor, log, record, plan, loop, way, sign } = await pageOf('handle');
  editor.select([loop]); editor.slideTo(40 * way); await answered(); assert.equal(log.said.at(-1), `Slide · ${sign}40% of the way to the middle, where the loop meets its twin · Drag to the end to make them one`);
  editor.slideTo(-40 * way); assert.equal(log.said.at(-1), `Slide · ${way > 0 ? '-' : '+'}40% of the way to the next loop · Drag to ${plan.stops ? 'that end' : 'either end'} to merge the two`);
  editor.slideTo(100 * way); assert.equal(log.said.at(-1), 'Slide · Let go here to merge the loop and its twin into one, half way between them');
  editor.slideTo(100 * way, true); assert.equal(log.said.at(-1), 'Slide · Merging the loop and its twin into one'); await answered();
  const merged = cage().userData.cage, fewer = plan.rails.length / 2; assert.deepEqual([record.verts.length - merged.verts.length, cageTwinned(cageMirror(merged, 'x'))], [fewer, merged.verts.length]);
  assert.equal(log.said.at(-1), `Slide · The loop and its twin were merged into one, half way between them: ${fewer} points fewer, the form as it was · Ctrl+Z undoes`);
  // The one loop that is left goes round in the middle plane.
  assert.ok(editor.selection.indices.every(id => Math.abs(merged.verts[id][0]) < 1e-9), 'in the middle');
  // One that stops part way: said while the hand is at the end, and let go there it stays, near the middle and not through it.
  const part = await pageOf('box'); part.editor.select([part.loop]); part.editor.slideTo(100 * part.way); await answered();
  assert.equal(part.log.said.at(-1), `Slide · ${part.sign}95% of the way to the middle, where the loop meets its twin · This is as far as it goes: a loop that stops part way round the cage is not merged`);
  part.editor.slideTo(100 * part.way, true); await answered();
  assert.match(part.log.said.at(-1), /^Slide · \d+ edges?, and as many on the other side, slid [+-]95% of the way to the middle · Ctrl\+Z undoes$/);
  const stays = part.cage().userData.cage; assert.deepEqual([part.log.asked.length, part.history.canUndo, stays.verts.length, alikeMoves(part.record, stays)], [0, true, part.record.verts.length, part.plan.rails.length]);
  assert.ok([...wayOf(part.record, stays).keys()].every(id => stays.verts[id][0] * part.record.verts[id][0] > 0), 'each on its own side still');
});

// Seen failing on: a pinned twin lit, or said to move; the free one held by it; one pinned itself said to take its twin along; of
// two pinned and both chosen, the other one let go of (the third review of 30 December).
test('a pinned point stays put with Symmetry too: it is not lit as a twin, and the words say that it stays', async () => {
  // Pinned itself, as the four points under Twin horns are, and its twin with it: nothing of Symmetry to say.
  const page = await twinPage('point'), { editor, lit, record } = page, { twins } = cageMirror(record, 'x'), pin = record.pins.find(id => twins[id] !== id);
  editor.selectPoints([pin]); editor.update(); assert.deepEqual([lit(), editor.summary], [[], '1 point selected (1 pinned, which stays put)']);
  // The two both chosen, as Ctrl+A leaves them: a Shift+click on either, or a Ctrl+Box over it, lets go of both, as of any pair. (Of
  // one alone let go of, the other went over to it, and so was the one let go of. By the control points: from here the surface has
  // these looking away.)
  editor.setOnSurface(false); editor.update();
  for (const item of [pin, twins[pin]]) {
    assert.equal(page.handle(item).hidden, false); editor.selectAll(); editor.update(); const from = press(page.handle(item), { shiftKey: true }); page.handle(item).onpointerdown(from); fire('pointerup', { pointerId: 1, clientX: from.clientX, clientY: from.clientY }); editor.update();
    assert.deepEqual(record.verts.map((_, id) => id).filter(id => !editor.selection.indices.includes(id)), [pin, twins[pin]].sort((a, b) => a - b));
    assert.deepEqual(editor.takenOut([{ id: String(item), weight: .5 }]), [item, twins[item]].map(id => ({ id: String(id), weight: .5 })));
  }
  // Free, its twin pinned: it goes alone.
  const { one, other } = page, form = { ...structuredClone(record), pins: [other] }, half = await cagePage(form), marked = () => buttons(half.viewport).filter(button => button.dataset.cagePoint !== undefined && button.dataset.twin === 'true').length;
  half.editor.setSymmetry({ axis: 'x', on: true }); half.editor.selectPoints([one]); half.editor.update();
  assert.deepEqual([marked(), half.editor.summary], [0, '1 point selected · Symmetry: its twin is pinned and stays put']);
  const hand = gizmo(half); hand.to(travel(6, 9, 0)); hand.end(); assert.deepEqual([...wayOf(form, half.cage().userData.cage).keys()], [one]);
  // Beside another whose twin is free: that one's is lit and moves.
  half.history.undo(); await cagesSettled([half.cage()]); cageShown(half.cage()); const third = page.pairs.find(([item, twin]) => ![item, twin].includes(one) && ![item, twin].includes(other))[0];
  half.editor.selectPoints([one, third]); half.editor.update(); assert.deepEqual([marked(), half.editor.summary], [1, '2 points selected · Symmetry: 1 twin moves too, 1 twin is pinned and stays put']);
});

// Seen failing on: a pair in the plane going half as far as the hand; the two parted; a point a little beside the plane kept
// there for good, or taken over it; one in the middle of its own accord moved sideways.
test('points in the middle: two twins typed into the plane go on as two, the one under the hand as far as the hand; one a little beside it is brought in by a typed 0', async () => {
  const page = await twinPage('point'), { cage, editor, history, record, pairs } = page, place = id => cagePointWorld(cage(), cage().userData.cage, id); editor.setOnSurface(false); editor.update();
  const type = to => { editor.beginTransform(); history.begin(); for (const target of editor.targets) target.position.copy(to(target.userData.cagePoint)); editor.applyTransforms(); editor.endTransform(); history.commit(); cageShown(cage()); editor.update(); };
  const [a, b] = pairs[0]; editor.select([a]); editor.update(); type(() => place(a).setX(0));
  assert.deepEqual([a, b].map(id => Math.abs(place(id).x) < 1e-9), [true, true]); assert.ok(place(a).distanceTo(place(b)) < 1e-6, 'one on the other');
  editor.select([a]); editor.update(); assert.equal(editor.summary, '1 point selected · Symmetry: its twin moves too');
  const from = place(a), hand = gizmo(page); hand.to(travel(8, 6, 4)); hand.end();
  assert.ok(place(a).distanceTo(from.clone().add(new THREE.Vector3(8, 6, 4))) < 1e-6 && place(b).distanceTo(from.clone().add(new THREE.Vector3(-8, 6, 4))) < 1e-6, `${place(a).toArray()}, ${place(b).toArray()}`);
  // One of the middle, .4 mm beside it: a drag sideways leaves it where it is, or in the plane, and never past it; a typed 0 brings it in.
  // (A Rounded box cut round its middle: the cut's points are their own twins across the plane it lies in.)
  const off = structuredClone(cutBox()), middle = 8, k = [0, 1, 2].find(axis => off.verts.slice(8).every(at => Math.abs(at[axis]) < 1e-9)), other = (k + 1) % 3, way = (across, along) => travel(...[0, 1, 2].map(axis => axis === k ? across : axis === other ? along : 0)); assert.ok(k >= 0); off.verts[middle][k] = .4 / 25;
  const near = await cagePage(off), at = () => cagePointWorld(near.cage(), near.cage().userData.cage, middle).toArray(); near.editor.setOnSurface(false); near.editor.setSymmetry({ axis: 'xyz'[k], on: true }); near.editor.selectPoints([middle]); near.editor.update();
  assert.equal(near.editor.summary, '1 point selected · Symmetry: it stays across the middle');
  for (const [across, due] of [[9, .4], [-.3, .1], [-9, 0]]) { const drag = gizmo(near); drag.to(way(across, 5)); const now = at(); assert.ok(Math.abs(now[k] - due) < 1e-6 && Math.abs(now[other] - 25 * off.verts[middle][other] - 5) < 1e-6, `${across} mm: at ${now[k]}`); drag.escape(); }
  near.editor.beginTransform(); near.history.begin(); near.editor.targets[0].position.setComponent(k, 0); near.editor.applyTransforms(); near.editor.endTransform(); near.history.commit(); assert.ok(Math.abs(at()[k]) < 1e-9, `${at()}`);
});

// Seen failing on: which of two points in one place leads told by their own numbers (the second review of 30 December: an edge
// at the root of a horn parted, one end going with the hand and the other against it); told so for each part (two side by side
// then part where they join); taken as the rounding leaves them, on a Cage that is turned; with others chosen as well, all of
// them dragged, that taken for a number typed, the two being in one place still (8 of 50 faces of the horns torn); a press where
// both lie taking hold of the one whose handle is on top, chosen or not (dragged on to its own side, it then went through its twin).
test('two twins brought together in the middle and both chosen go apart whole, each to its own side, with one beside them too, by hand and pulled', async () => {
  const count = { edge: 0, face: 0, two: 0, pulled: 0, all: 0, pressed: 0 };
  for (const [form, turned] of [['horns', false], ['horns', true], ['handle', false]]) for (const part of ['edge', 'face']) {
    const plain = cageForm(form), { twins } = cageMirror(plain, 'x'), all = part === 'edge' ? cageOuterEdges(plain) : cageOuterFaces(plain), of = cageTwinParts(plain, part, twins), free = item => of[item] >= 0 && all[item].every(id => plain.verts[id][0] > 1e-6 && !plain.pins?.includes(id));
    for (let item = 0; item < all.length; item += form === 'horns' ? 1 : 5) {
      if (!free(item)) continue;
      const next = all.findIndex((ids, other) => other !== item && free(other) && ids.filter(id => all[item].includes(id)).length === (part === 'edge' ? 1 : 2)), list = next < 0 || item % 2 ? [item] : [item, next];
      const page = await cagePage(plain), { cage, editor } = page; editor.setOnSurface(false); editor.setSymmetry({ axis: 'x', on: true }); editor.setPart(part);
      if (turned) { cage().rotation.set(.3, .8, -.4); cage().scale.setScalar(1.7); cage().position.set(13, -7, 31); cage().updateMatrixWorld(); }
      // Brought there as a typed 0 along the Cage's own axis brings them (each its own way).
      const brought = structuredClone(plain); for (const id of list.flatMap(each => all[each])) for (const one of [id, twins[id]]) brought.verts[one][0] = turned ? 1e-16 * Math.sin(one) : 0; delete brought.frozen; brought.freeform = true;
      cage().userData.cage = brought; editor.update(); const now = cageTwinParts(brought, part, cageMirror(brought, 'x').twins); if (list.some(each => now[each] !== of[each])) continue;
      const wide = new THREE.Vector3(1, 0, 0).transformDirection(cage().matrixWorld).multiplyScalar(8);
      // Pressed there, where both lie, the one that is chosen stays the one.
      const dot = [item, of[item]].map(each => partHandle(page.viewport, part === 'edge' ? 'cageEdge' : 'cageFace', each)).find(button => button && !button.hidden && !button.disabled);
      if (dot?.dataset.stack === '2' && list.length === 1) for (const each of [item, of[item]]) { editor.select([each]); editor.update(); const at = press(dot); dot.onpointerdown(at); fire('pointerup', { ...at }); assert.deepEqual(editor.selection.items, [each]); count.pressed++; }
      for (const chosen of [list.flatMap(each => [each, of[each]]), list.flatMap(each => [of[each], each])]) {
        editor.select(chosen); editor.update(); const hand = gizmo(page); hand.to(travel(...wide.toArray())); const ways = wayOf(brought, cage().userData.cage); hand.escape();
        const mine = new Set(list.flatMap(each => all[each]).map(id => Math.sign(ways.get(id)[0]))); assert.deepEqual([...mine].length, 1, `${form}${turned ? ', turned' : ''}: ${part}s ${chosen}: ${list.map(each => all[each].map(id => ways.get(id)[0].toFixed(2)))}`);
        for (const id of list.flatMap(each => all[each])) assert.ok(Math.abs(ways.get(id)[0] + ways.get(twins[id])[0]) < 1e-9);
        assert.deepEqual([...mine], [1], 'the far side is the hand\'s'); count[list.length > 1 ? 'two' : part]++;
      }
      // All of the Cage chosen, and dragged either way: every part goes whole, its points as far.
      if (item % 3 === 0) for (const by of [1, -1]) {
        editor.selectAll(); editor.update(); const hand = gizmo(page); hand.to(travel(...wide.clone().multiplyScalar(by).toArray())); const ways = wayOf(brought, cage().userData.cage); hand.escape();
        all.forEach((ids, each) => { if (of[each] === each || of[each] < 0 || ids.some(id => plain.pins?.includes(id) || twins[id] === id)) return; const gone = ids.map(id => ways.get(id)?.[0] ?? 0); assert.ok(gone.every(x => Math.abs(x - gone[0]) < 1e-9 && Math.abs(Math.abs(x) - 8 / 25 / (turned ? 1.7 : 1)) < 1e-9), `${form}: ${part} ${each} goes ${gone.map(x => x.toFixed(2))}, all chosen, ${item} and its twin in the middle`); count.all++; });
      }
      if (part !== 'face' || item % 3) continue;
      editor.select(list.flatMap(each => [each, of[each]])); editor.update(); const pull = shiftGizmo(page, 'translate'); await answered(); if (/folded|cannot/.test(page.log.said.at(-1))) { pull.escape(); continue; }
      pull.to(travel(...wide.toArray())); const made = cage().userData.cage; if (made.verts.length === brought.verts.length) { pull.escape(); continue; }
      const ends = made.verts.slice(brought.verts.length).map(at => at[0]); assert.ok(ends.every(x => Math.abs(Math.abs(x) - 8 / 25 / (turned ? 1.7 : 1)) < 1e-6 || Math.abs(x) > .05), `${ends}`);
      assert.equal(ends.filter(x => x > 0).length, ends.length / 2); assert.equal(cageTwinned(cageMirror(made, 'x')), made.verts.length); pull.escape(); count.pulled++;
    }
  }
  assert.ok(count.edge > 20 && count.face > 10 && count.two > 30 && count.pulled > 2 && count.all > 1000 && count.pressed > 10, JSON.stringify(count));
});

// Seen failing on: the halves of the face in the middle going apart with the ears; its points shared with an ear held back.
test('a face across the middle chosen beside an ear stays there, by hand and pulled, while the ears go', async () => {
  const page = await twinPage('face'), { cage, editor, record, twins, pairs } = page, points = item => cagePartPoints(record, 'face', item), pinned = item => points(item).some(id => record.pins.includes(id));
  const across = Array.from(twins).flatMap((twin, item) => twin === item && !pinned(item) ? [item] : []), [ear, lid] = pairs.flatMap(([one]) => across.filter(item => !points(item).some(id => points(one).includes(id))).map(item => [one, item]))[0];
  editor.select([lid, ear]); editor.update(); assert.match(editor.summary, /^2 faces selected · Symmetry: its? ?twin moves too, 1 stays across the middle$|^2 faces selected · Symmetry: 1 twin moves too, 1 stays across the middle$/);
  const hand = gizmo(page); hand.to(travel(10, 6, 0)); const ways = wayOf(record, cage().userData.cage); alikeMoves(record, cage().userData.cage);
  for (const id of points(lid)) assert.ok(Math.abs(ways.get(id)[0]) < 1e-9 && Math.abs(ways.get(id)[1] - 6 / 25) < 1e-9, `point ${id}: ${ways.get(id)}`);
  for (const id of points(ear)) assert.ok(Math.abs(ways.get(id)[0] - 10 / 25) < 1e-9, `the ear, point ${id}: ${ways.get(id)}`);
  hand.escape();
  // One that shares corners with the ear: those go with the ear, and the rest of it stays in the middle.
  const joined = pairs.flatMap(([one]) => across.filter(item => points(item).some(id => points(one).includes(id))).map(item => [one, item])); assert.ok(joined.length > 2, `${joined.length} beside an ear`);
  for (const [one, middle] of joined) {
    editor.select([middle, one]); editor.update(); const both = gizmo(page); both.to(travel(10, 6, 0)); const gone = wayOf(record, cage().userData.cage); alikeMoves(record, cage().userData.cage);
    assert.ok(points(one).every(id => Math.abs(gone.get(id)[0] - 10 / 25) < 1e-9), `ear ${one} beside ${middle}: ${points(one).map(id => gone.get(id)[0])}`); both.escape();
  }
  editor.select([lid, ear]); editor.update();
  // Pulled: new cells out of all three, the middle one's end in the middle.
  const pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(10, 14, 0)); const now = cage().userData.cage, { twins: mirrored } = cageMirror(now, 'x');
  const ends = now.verts.map((_, id) => id).slice(record.verts.length); assert.equal(ends.length, 12);
  assert.deepEqual([cageTwinned({ twins: mirrored }), ends.filter(id => mirrored[id] === id || points(lid).some(from => Math.abs(now.verts[id][0] - record.verts[from][0]) < 1e-9 && Math.abs(now.verts[id][1] - record.verts[from][1] - 14 / 25) < 1e-9)).length], [now.verts.length, 4]);
  pull.escape();
});

// Seen failing on: no plane looked for, or one chosen by hand changed; switched in the middle of a gesture; no better plane
// told; the row, or the lit handles, left as they were when the Cage changes.
test('Symmetry is switched on across the plane that suits the Cage, says where the two sides are not alike, follows a change of the Cage, and is not changed in the middle of a gesture', async () => {
  // The curl is alike across Z alone: the tick finds that; and X, chosen by hand, is said to give nothing, and where to look.
  const curl = await cagePage('curl'), { editor, log } = curl;
  editor.setPart('face');
  assert.equal(editor.setSymmetry({ on: true }), true);
  assert.deepEqual([editor.symmetry, log.said.at(-1)], [{ on: true, axis: 'z', part: 'face', twins: 38, of: 38 }, 'Symmetry across Z · What you do on one side is done on the other']);
  editor.setSymmetry({ axis: 'x', on: true });
  assert.deepEqual([editor.symmetry, log.symmetry, log.said.at(-1)], [{ on: true, axis: 'x', part: 'face', twins: 0, of: 38, better: 'z' }, editor.symmetry, 'Symmetry across X · This Cage\'s two sides are not alike there, so no face has a twin · Across Z they are']);
  editor.select([0]); editor.update(); assert.equal(editor.summary, '1 face selected · Symmetry: no twin on the other side');
  // A Cage pulled about, which is alike nowhere: a plane that gives a few twins is not named as one where the sides are alike.
  const bent = structuredClone(cageForm('horns')); let seed = 7; for (const at of bent.verts) if (at[0] > .1) for (const k of [0, 1, 2]) at[k] += 1.1 * ((seed = (seed * 16807) % 2147483647) / 2147483647 - .5);
  const wild = await cagePage({ ...bent, freeform: true }); wild.editor.setSymmetry({ axis: 'x', on: true }); const few = ['y', 'z'].map(axis => cageTwinned(cageMirror(bent, axis)));
  assert.ok(few.some(count => count > 0) && few.every(count => count < .75 * bent.verts.length), `${few} of ${bent.verts.length} have a twin`); assert.equal(wild.editor.symmetry.better, undefined);
  // Off and on again: the plane that gives twins, not the one that gave none.
  editor.setSymmetry({ on: false }); assert.deepEqual([editor.symmetry.on, editor.symmetry.twins], [false, 0]);
  editor.setSymmetry({ on: true }); assert.equal(editor.symmetry.axis, 'z');
  // On a Cage alike across all three, the last plane chosen stays.
  const box = await cagePage('box'); box.editor.setSymmetry({ axis: 'y', on: true }); box.editor.setSymmetry({ on: false }); box.editor.setSymmetry({ on: true }); assert.equal(box.editor.symmetry.axis, 'y');
  // With soft selection set to leave a Field, it says that none is left now.
  const soft = await cagePage('box', undefined, undefined, true); soft.editor.setSoft({ on: true, reach: 10 }); soft.editor.setSymmetry({ on: true });
  assert.match(soft.log.said.at(-1), / · A soft move then moves the points themselves, and leaves no Field$/);
  // Not in the middle of a gesture; and it goes by the Cage as the gesture found it.
  const page = await twinPage('point'), one = page.one; page.editor.select([one]); page.editor.update();
  const hand = gizmo(page); hand.to(travel(30, 0, 0)); assert.equal(page.editor.setSymmetry({ on: false }), false); assert.equal(page.editor.setSymmetry({ axis: 'z' }), false);
  hand.to(travel(35, 4, 0)); assert.equal(alikeMoves(page.record, page.cage().userData.cage), 2); hand.end();
  // One side moved by itself, so far that it is the other's twin no longer: the row is told as the Cage is next drawn.
  // (By more than a quarter of the longest edge: nearer, it is its twin still, where every face round it agrees.)
  page.editor.setSymmetry({ on: false }); const alone = gizmo(page); alone.to(travel(60, 0, 0)); alone.end(); page.editor.setSymmetry({ on: true }); page.editor.update();
  assert.deepEqual([page.log.symmetry.twins, page.log.symmetry.of, page.log.said.at(-1)], [50, 52, 'Symmetry across X · What you do on one side is done on the other, where they are alike: 50 of 52 points have a twin']);
  page.editor.setSymmetry({ on: false }); page.editor.select([page.other]); const back = gizmo(page); back.to(travel(-60, 0, 0)); back.end(); page.editor.setSymmetry({ on: true });
  assert.equal(page.log.symmetry.twins, 52, 'the other side moved as far: twins again');
  const told = page.log.symmetry; page.cage().userData.cage = structuredClone(page.record); page.editor.update();
  assert.ok(told !== page.log.symmetry, 'the Cage changed from outside: the row is told');
  // And the lit twin goes by it: one whose twin has been moved far off is lit no longer, and is again once that is back.
  page.editor.select([one]); page.editor.update(); assert.deepEqual(page.lit(), [page.other]);
  const apart = structuredClone(page.record); apart.verts[page.other][1] += 3; page.cage().userData.cage = apart; page.editor.update(); assert.deepEqual(page.lit(), []);
  page.cage().userData.cage = structuredClone(page.record); page.editor.update(); assert.deepEqual(page.lit(), [page.other]);
  // No Cage selected: the row is told so, and the tick is still kept.
  page.log.noCage = true; page.editor.syncTools(); assert.equal(page.log.symmetry, null); assert.deepEqual(page.editor.symmetry, { on: true, axis: 'x', part: 'point', twins: 0, of: 0 });
});

test('under a Cage\'s own Fields a move or a pull with Symmetry is mirrored in the Cage\'s points, and the Fields stay over both', async () => {
  const page = await twinPage('face', { fields: true }), { cage, editor, scene, one, other, record } = page;
  // A soft move without Symmetry leaves a Field that bends one side.
  editor.setSymmetry({ on: false }); editor.select([one]); editor.setSoft({ on: true, reach: 30 }); editor.update();
  const first = gizmo(page); first.to(travel(3, 4, 0)); first.end(); assert.equal(scene.objects.length, 2); assert.equal(cage().userData.cage, record, 'the points themselves stay');
  editor.setSoft({ on: false }); editor.setSymmetry({ on: true }); await cagesSettled([cage()]); cageShown(cage()); editor.select([one]); editor.update();
  assert.deepEqual([editor.symmetry.twins, page.lit()], [50, [other]], 'by the Cage\'s own points, which are alike still');
  const hand = gizmo(page); hand.to(travel(0, 6, 2)); const now = cage().userData.cage; hand.end();
  assert.equal(alikeMoves(record, now), 8); assert.equal(scene.objects.length, 2);
  // (The hand has the form: where it lets go is where the form's points are.)
  const shown = formOf(cage()), was = cagePartPoints(record, 'face', one).map(id => cagePointWorld(cage(), shown, id)); assert.ok(was.every(at => Number.isFinite(at.x)));
  await cagesSettled([cage()]); cageShown(cage()); editor.select([one]); editor.update();
  const before = formOf(cage()), pull = shiftGizmo(page, 'translate'); await answered(); pull.to(travel(5, 9, 0));
  const pulled = cage().userData.cage, form = formOf(cage()), ends = form.verts.slice(record.verts.length);
  assert.equal(cageTwinned(cageMirror(pulled, 'x')), pulled.verts.length); assert.equal(ends.length, 8);
  for (const id of cagePartPoints(record, 'face', one)) assert.ok(ends.some(at => Math.hypot(...at.map((value, k) => value - before.verts[id][k] - [5, 9, 0][k] / 25)) < 1e-6), 'the hand\'s end shows where the hand has it');
  pull.end(); assert.equal(scene.objects.length, 2);
});
