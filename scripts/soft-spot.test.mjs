import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Soft selection on a shape that is not a Cage (src/soft-spot.ts, docs/soft-selection.md stage 2): a press on its
// surface chooses a spot, and a move of the spot leaves an ordinary Field under the shape. The page's part (which
// shapes, the Scene list, the gizmo) is stood in for here and walked in scripts/browser/soft-spot.spec.mjs.

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.attributes = {}; this.hidden = false; this.parentElement = null; this.style = {};
    const captured = new Set();
    this.setPointerCapture = id => captured.add(id); this.hasPointerCapture = id => captured.has(id); this.releasePointerCapture = id => captured.delete(id);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  contains(node) { for (let each = node; each; each = each.parentElement) if (each === this) return true; return false; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  focus() {}
}
const listeners = {};
globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), querySelector: () => null };
globalThis.window = { addEventListener(type, listener) { (listeners[type] ??= []).push(listener); } };
let holding = false;
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && holding });
/** Sends an event to the window's listeners: whether one of them kept it to itself. */
const fire = (type, event = {}) => {
  let stopped = false;
  for (const listener of listeners[type] ?? []) {
    if (stopped) break;
    listener({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() { stopped = true; }, target: { closest: () => null }, button: 0, buttons: 1, isPrimary: true, pointerId: 1, ...event });
  }
  return stopped;
};

const { createSoftSpot, plainField, pixelAt } = await load('soft-spot');
const { SOFT_FIELD_NAMES } = await load('cage-fields');
const { fieldGeometry, normalizeField } = await load('field');
const { softTint } = await load('soft-tint');
const { captureSceneObjects } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { createLocatorGeometry } = await load('locator');
const { captureScaleGroup, applyScaleGroup } = await load('group-transform');

const camera = new THREE.PerspectiveCamera(50, 800 / 600, .1, 1000);
camera.position.set(0, 0, 120); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
const near = (one, other, by = 1e-6, what = '') => one.forEach((value, i) => assert.ok(Math.abs(value - other[i]) <= by, `${what} ${one} is not ${other}`));

let live = null;
function page() {
  const mine = live = {}, log = { takes: 0, ons: 0, starts: 0, ends: 0, kept: 0, chosen: 0, said: [], shown: null, editable: true, last: true };
  const shape = new THREE.Mesh(), other = new THREE.Mesh(), inner = new THREE.Mesh(); shape.name = 'Ball'; shape.position.set(4, 0, 0); shape.updateMatrixWorld(true);
  const list = [];
  let selected = shape;
  const viewport = new Element('div'), canvas = new Element('canvas'); viewport.append(canvas);
  const put = (field, matrix) => { matrix.decompose(field.position, field.quaternion, field.scale); field.updateMatrixWorld(true); };
  const spot = createSoftSpot({ canvas, getCamera: () => camera, getSelected: () => live === mine ? selected : null, sizeOf: () => 50,
    onStart: () => { log.starts++; spot.beginTransform(); }, onChange: () => {}, onEnd: () => { log.ends++; spot.endTransform(); },
    setNavigation: on => { log.navigation = on; }, canEdit: () => log.editable, isVisible: () => true, isKeyFree: () => !log.rebound, onTake: () => log.takes++, onOn: () => log.ons++, place: (object, at, way, pressed) => log.place?.(at, way, pressed) ?? { at, way }, holds: object => [object, inner], onSelectionChange: () => log.chosen++, redraw: () => {}, say: words => log.said.push(words),
    show: state => { log.shown = state; },
    fields: {
      make(owner, made) { const field = new THREE.Mesh(); field.name = `${SOFT_FIELD_NAMES[made.kind]} ${list.length + 1}`; field.userData = { kind: 'field', parentId: owner.uuid, field: made.data }; put(field, made.matrix); list.push(field); return field; },
      set(field, data, matrix) { field.userData.field = data; put(field, matrix); },
      drop(field) { list.splice(list.indexOf(field), 1); },
      kept: () => log.kept++, last: field => log.last && list.at(-1) === field,
    } });
  const button = viewport.children.at(-1).children.find(child => child.tagName === 'BUTTON'), ring = viewport.children.at(-1).children[0].children[0];
  const press = (at = [29, 0, 0], object = shape, way = new THREE.Quaternion()) => spot.pick(() => ({ object, point: new THREE.Vector3(...at), way }));
  /** A gesture as the gizmo makes one: the target laid out in steps, then let go. */
  const nudge = (...steps) => { spot.beginTransform(); for (const step of steps) { step(spot.targets[0]); spot.applyTransforms(); } spot.endTransform(); };
  return { spot, log, shape, other, inner, list, button, ring, press, nudge, select: object => { selected = object; } };
}
const by = (x, y, z) => target => { target.position.add(new THREE.Vector3(x, y, z)); };
/** Where the Fields take a point of the world. */
const taken = (list, at) => { let geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(at), 3)); for (const field of list) geometry = fieldGeometry(geometry, field.matrixWorld.clone().invert(), field.userData.field); return [...geometry.attributes.position.array]; };

test('Soft on, a press on the shape chooses a spot; off, on another shape, or on nothing, the press is not its', () => {
  const { spot, log, press, other } = page();
  assert.equal(press(), false, 'Soft is off');
  spot.set({ on: true });
  assert.equal(log.shown.reach, 17.5, 'the reach starts at 35% of the longest side');
  assert.equal(press([1, 0, 0], other), false);
  assert.equal(spot.pick(() => null), false);
  assert.equal(spot.targets.length, 0);
  assert.equal(press(), true);
  near(spot.targets[0].position.toArray(), [29, 0, 0]);
  assert.deepEqual([spot.tint.reach, spot.tint.stretches[0], log.shown.chosen], [17.5, 29, true]);
  log.editable = false; assert.equal(press([20, 0, 0]), false); log.editable = true;
  spot.set({ on: false });
  assert.deepEqual([spot.targets.length, spot.tint, log.shown.chosen], [0, null, false]);
});

test('a move leaves one Field, which takes the spot along with the hand; the next move joins it; a turn leaves its own', () => {
  const { spot, list, press, nudge, log, shape } = page();
  spot.set({ on: true }); press();
  nudge(by(2, 0, 0), by(3, 1, 0));
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].name, list[0].userData.parentId, list[0].userData.field.flow, 'soft' in list[0].userData.field], ['Soft move 1', shape.uuid, true, false]);
  near(list[0].position.toArray(), [29, 0, 0], 1e-6, 'the ball about the spot'); near(taken(list, [29, 0, 0]), [34, 1, 0], 1e-4);
  near(taken(list, [29 - 17.6, 0, 0]), [29 - 17.6, 0, 0], 1e-5, 'past the reach');
  nudge(by(20, -9, 6));
  assert.equal(list.length, 1); near(taken(list, [29, 0, 0]), [54, -8, 6], 1e-3, 'joined');
  assert.match(log.said.at(-1), /This nudge joined it/);
  nudge(target => { target.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), .5); });
  assert.deepEqual(list.map(field => field.name), ['Soft move 1', 'Soft turn 2']);
  near(taken(list, [29, 0, 0]), [54, -8, 6], 1e-3, 'a turn leaves the spot where it stands');
  // A move after the turn is its own again (move, turn, move: three Fields).
  nudge(by(0, 3, 0));
  assert.equal(list.length, 3); assert.equal(log.kept, 4);
});

test('a nudge does not join a Field that was changed, has another after it, or was left by another reach or spot', () => {
  for (const [what, change] of [
    ['changed by hand', p => { p.list[0].userData.field = { ...p.list[0].userData.field, strength: .5 }; }],
    ['moved', p => { p.list[0].position.x += 1; p.list[0].updateMatrixWorld(true); }],
    ['no longer the last', p => { p.log.last = false; }],
    ['another reach', p => p.spot.set({ reach: 9 })],
    ['another spot', p => p.press([4, 25, 0])],
  ]) {
    const p = page(); p.spot.set({ on: true }); p.press(); p.nudge(by(2, 0, 0)); change(p);
    const before = JSON.stringify(p.list[0].userData.field); p.nudge(by(0, 2, 0));
    assert.equal(p.list.length, 2, what); assert.equal(JSON.stringify(p.list[0].userData.field), before, what);
  }
});

test('Escape in the drag, and a hand that comes back to where it began, leave no Field', () => {
  const { spot, list, press, nudge, log } = page();
  spot.set({ on: true }); press();
  nudge(by(5, 0, 0), by(-5, 0, 0));
  assert.deepEqual([list.length, log.kept], [0, 0]);
  spot.beginTransform(); by(5, 0, 0)(spot.targets[0]); spot.applyTransforms();
  assert.equal(list.length, 1, 'in the scene while the hand moves');
  // (The page lays the target out once more after a cancel, then ends the gesture.)
  spot.cancelTransform(); spot.applyTransforms(); spot.endTransform();
  assert.equal(list.length, 0); near(spot.targets[0].position.toArray(), [29, 0, 0]);
  // A joined nudge let go of: the Field as the nudge before left it.
  nudge(by(5, 0, 0)); const kept = structuredClone(list[0].userData.field);
  spot.beginTransform(); by(9, 9, 9)(spot.targets[0]); spot.applyTransforms(); spot.cancelTransform(); spot.endTransform();
  assert.deepEqual(list[0].userData.field, kept); near(spot.targets[0].position.toArray(), [34, 0, 0]);
  nudge(by(1, 0, 0)); assert.equal(list.length, 1, 'and the next still joins');
});

test('the spot dragged by its button: a press alone does nothing, a drag leaves a Field, Escape takes it out', () => {
  const { spot, list, press, button, log } = page();
  spot.set({ on: true }); press([4, 0, 0]); spot.update();
  const x = parseFloat(button.style.left), y = parseFloat(button.style.top);
  const down = () => button.onpointerdown({ button: 0, isPrimary: true, pointerId: 1, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
  down(); fire('pointermove', { clientX: x + 2, clientY: y }); fire('pointerup');
  assert.deepEqual([log.starts, list.length, log.navigation], [0, 0, true]);
  const per = pixelAt(camera, new THREE.Vector3(4, 0, 0), 600);
  down(); fire('pointermove', { clientX: x + 40, clientY: y }); fire('pointerup');
  assert.deepEqual([log.starts, log.ends, list.length], [1, 1, 1]); near(spot.targets[0].position.toArray(), [4 + 40 * per, 0, 0], 1e-4);
  down(); fire('pointermove', { clientX: x + 90, clientY: y }); fire('keydown', { key: 'Escape' });
  assert.equal(log.ends, 2); near(spot.targets[0].position.toArray(), [4 + 40 * per, 0, 0], 1e-4); assert.equal(log.navigation, true);
});

test('B: a tap switches Soft, held with a drag sets the reach; not while a box holds the page, nor typed in a field', () => {
  const { spot, log, press } = page();
  const tap = extra => { const kept = fire('keydown', { key: 'b', ...extra }); fire('keyup', { key: 'b' }); return kept; };
  holding = true; assert.equal(tap(), false); holding = false;
  assert.equal(tap({ target: { closest: () => ({}) } }), false); assert.equal(tap({ ctrlKey: true }), false);
  assert.equal(log.shown?.on ?? false, false);
  assert.equal(tap(), true); assert.equal(log.shown.on, true);
  press([4, 0, 0]);
  fire('keydown', { key: 'b' });
  assert.equal(fire('pointerdown', { target: spotCanvas(spot), clientX: 100, clientY: 100 }), false, 'a press outside the view is not its');
  fire('keyup', { key: 'b' }); assert.equal(log.shown.on, false);
  tap(); assert.equal(log.shown.on, true);
});
/** Something that is not the view. */
const spotCanvas = () => ({ closest: () => null });

test('B held and dragged in the view sets the reach, and letting go leaves Soft on', () => {
  const { spot, log, press, ring } = page();
  spot.set({ on: true }); press([4, 0, 0]);
  const canvas = ring.parentElement.parentElement.parentElement.children[0], per = pixelAt(camera, new THREE.Vector3(4, 0, 0), 600);
  fire('keydown', { key: 'b' });
  assert.equal(fire('pointerdown', { target: canvas, clientX: 100, clientY: 100 }), true);
  fire('pointermove', { clientX: 150, clientY: 100 }); spot.update();
  assert.ok(Math.abs(log.shown.reach - (17.5 + 50 * per)) < 1e-3, `${log.shown.reach}`);
  assert.equal(ring.style.display, '');
  // (Its button let go where the page did not hear of it: the reach stays.)
  const held = log.shown.reach; fire('pointermove', { clientX: 300, clientY: 100, buttons: 0 }); assert.equal(log.shown.reach, held); assert.equal(spot.interacting, false);
  fire('pointerup'); fire('keyup', { key: 'b' });
  assert.deepEqual([log.shown.on, log.navigation], [true, true]);
});

test('the spot is let go when its shape moves or another is selected; Undo puts it back only on its own shape', () => {
  const { spot, press, shape, other, select, ring } = page();
  spot.set({ on: true }); press(); const was = spot.selection;
  spot.update(); assert.equal(spot.targets.length, 1);
  // (The ring stands for the gradient where the display lays none.)
  softTint.shown = 'ready'; spot.update(); assert.equal(ring.style.display, 'none'); softTint.shown = 'off'; spot.update(); assert.equal(ring.style.display, '');
  shape.position.x += 1; shape.updateMatrixWorld(true); spot.update(); assert.equal(spot.targets.length, 0);
  spot.restore(was); near(spot.targets[0].position.toArray(), [29, 0, 0]);
  select(other); assert.equal(spot.targets.length, 0); spot.update(); spot.restore(was); assert.equal(spot.selection, null);
});

test('a scale along a slanted axis, which only a matrix can say, leaves a Field, and the next along it joins', () => {
  const { spot, list, press, nudge } = page();
  const way = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 1, .5).normalize());
  spot.set({ on: true }); press([10, 10, 5], undefined, way);
  // (As the gizmo's own functions lay it out, its axes along the spot's.)
  const pull = target => {
    const turn = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().fromArray(target.userData.componentOrientation)), at = target.position;
    const delta = new THREE.Matrix4().makeTranslation(at.x, at.y, at.z).multiply(turn).multiply(new THREE.Matrix4().makeScale(1, 2, 1)).multiply(turn.clone().invert()).multiply(new THREE.Matrix4().makeTranslation(-at.x, -at.y, -at.z));
    applyScaleGroup(captureScaleGroup([target], [target]), delta, new THREE.Vector3(1, 2, 1));
  };
  nudge(pull); assert.equal(list.length, 1); assert.equal(list[0].userData.field.scale.some(value => Math.abs(value - 2) < 1e-5), true, `${list[0].userData.field.scale}`);
  near(spot.targets[0].userData.componentOrientation, way.toArray(), 1e-6, 'a scale turns nothing');
  nudge(pull); assert.equal(list.length, 1); assert.equal(list[0].userData.field.scale.some(value => Math.abs(value - 4) < 1e-4), true, `${list[0].userData.field.scale}`);
});

test('after a turn the spot faces the way it was turned; Undo brings back its way as well as its place', () => {
  const { spot, press, nudge } = page(), way = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), .4), turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), .7);
  spot.set({ on: true }); press([29, 0, 0], undefined, way); const was = spot.selection;
  nudge(target => { target.quaternion.copy(turn); });
  near(spot.targets[0].userData.componentOrientation, turn.clone().multiply(way).toArray(), 1e-6);
  spot.restore(was); near(spot.targets[0].userData.componentOrientation, way.toArray(), 1e-6);
});

test('Escape lets go of a chosen spot, not while a box holds the page nor typed; a B of another command, or with Shift, is not its', () => {
  const { spot, log, press } = page();
  spot.set({ on: true }); press(); assert.deepEqual([log.takes, log.ons], [1, 1]);
  holding = true; assert.equal(fire('keydown', { key: 'Escape' }), false); holding = false; assert.equal(spot.targets.length, 1);
  assert.equal(fire('keydown', { key: 'Escape', target: { closest: () => ({}) } }), false); assert.equal(spot.targets.length, 1);
  assert.equal(fire('keydown', { key: 'Escape' }), true); assert.equal(spot.targets.length, 0);
  assert.equal(fire('keydown', { key: 'Escape' }), false, 'the next Escape is the page\'s');
  log.rebound = true; assert.equal(fire('keydown', { key: 'b' }), false); log.rebound = false;
  assert.equal(fire('keydown', { key: 'B', shiftKey: true }), false); fire('keyup', { key: 'b' }); assert.equal(log.shown.on, true);
});

test('a press on a shape the group holds is its; the display is told all it bends; where no Field would take hold, words', () => {
  const { spot, log, press, inner, shape } = page();
  spot.set({ on: true }); assert.equal(press([9, 9, 9], inner), true); assert.deepEqual(spot.tint.holds, [shape, inner]);
  log.place = (at, way, pressed) => { log.pressed = pressed; return { at, way }; }; press([9, 9, 9], inner); assert.equal(log.pressed, inner, 'judged by the shape pressed, not the row chosen');
  log.place = at => ({ at: at.clone().setX(-at.x), way: new THREE.Quaternion() }); press(); near(spot.targets[0].position.toArray(), [-29, 0, 0], 1e-6, 'the place it shows');
  log.place = () => 'Not here'; assert.equal(press([1, 2, 3]), true); assert.equal(log.said.at(-1), 'Not here'); near(spot.targets[0].position.toArray(), [-29, 0, 0]);
});

test('a drag cut short (the window left, the selection cleared) takes its Field out; a nudge brought back leaves the joined Field as it was', () => {
  for (const cut of [() => fire('blur'), p => p.spot.clearSelection()]) {
    const p = page(); p.spot.set({ on: true }); p.press([4, 0, 0]); p.spot.update();
    const x = parseFloat(p.button.style.left), y = parseFloat(p.button.style.top);
    p.button.onpointerdown({ button: 0, isPrimary: true, pointerId: 1, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
    fire('pointermove', { clientX: x + 60, clientY: y }); assert.equal(p.list.length, 1); assert.equal(p.spot.interacting, true);
    cut(p); assert.deepEqual([p.list.length, p.spot.interacting, p.log.navigation], [0, false, true]);
  }
  const { spot, list, press, nudge } = page(); spot.set({ on: true }); press(); nudge(by(5, 0, 0)); const kept = structuredClone(list[0].userData.field);
  nudge(by(4, 0, 0), by(-4, 0, 0)); assert.deepEqual(list[0].userData.field, kept);
});

test('a Field that flows saves and opens as one; a plain Field gains nothing', () => {
  const field = data => { const mesh = new THREE.Mesh(createLocatorGeometry()); mesh.userData = { kind: 'field', shading: 'white', parentId: null, field: normalizeField(data), fieldTargets: null }; return mesh; };
  const text = encodeProject({ objects: captureSceneObjects([field(plainField({ ...normalizeField({ radius: 5, translation: [0, 40, 0] }), soft: { core: [1, 2, 3, 1, 2, 3, 1], curve: 'smooth' } })), field({ radius: 5 })]),
    selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const [flowing, plain] = decodeProject(text).scene.objects;
  assert.deepEqual([flowing.field.flow, flowing.field.translation, 'soft' in flowing.field, 'flow' in plain.field], [true, [0, 40, 0], false, false]);
  assert.throws(() => decodeProject(text.replace('"flow":true', '"flow":"yes"')), /field flow/);
});

test('the page\'s own rule for where a spot takes hold: a Symmetry over the shape pressed, also one inside the chosen group, hands it to the other side; what is copied is refused', async () => {
  const { readFileSync } = await import('node:fs'), ts = (await import('typescript')).default;
  const source = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8');
  const from = source.indexOf('  function spotPlace('), to = source.indexOf('  setSoftSpot(createSoftSpot({', from);
  assert.ok(from > 0 && to > from);
  const { previewMirrors } = await load('sdf');
  const row = (kind, parent = null, x = 0) => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); mesh.name = kind; mesh.userData = { kind, parentId: parent?.uuid ?? null };
    mesh.position.x = x; mesh.updateMatrixWorld(true); return mesh;
  };
  const placed = (objects, chosen, pressed, at, out = [1, 0, 0]) => new Function('THREE', 'previewMirrors', 'objects',
    `${ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}; return spotPlace;`)(THREE, previewMirrors, objects)(
    chosen, new THREE.Vector3(...at), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...out)), pressed);
  const facing = held => new THREE.Vector3(0, 1, 0).applyQuaternion(held.way).toArray();
  const group = row('null'), symmetry = row('symmetry', group, 2), ball = row('sdf-sphere', symmetry, 40), all = [group, symmetry, ball];
  for (const chosen of all.filter(each => each !== symmetry)) {
    // (The mirror stands at x 2: what is pressed at -61 is the clay at 65.)
    const held = placed(all, chosen, ball, [-61, 3, 4], [-1, 0, 0]); near(held.at.toArray(), [65, 3, 4], 1e-9, chosen.name); near(facing(held), [1, 0, 0], 1e-9);
    near(placed(all, chosen, ball, [65, 3, 4]).at.toArray(), [65, 3, 4]);
  }
  // Two, one in the other: the outer one's side first, then the inner one's.
  const outer = row('symmetry', null, 100), inner = row('symmetry', outer, 120), deep = row('sdf-sphere', inner, 130);
  near(placed([outer, inner, deep], deep, deep, [90, 0, 0]).at.toArray(), [130, 0, 0], 1e-9);
  for (const kind of ['radial', 'scatter']) {
    const top = row('null'), copies = row(kind, top), shape = row('sdf-sphere', copies);
    for (const chosen of [top, shape]) assert.match(placed([top, copies, shape], chosen, shape, [1, 0, 0]), /is repeated by a Radial, a Scatter or a path/);
  }
});
