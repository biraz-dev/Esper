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
globalThis.window = { addEventListener(type, listener, options) { (listeners[type] ??= []).push({ listener, capture: options === true || !!options?.capture }); } };
let holding = false;
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && holding });
/** Sends an event to the window's listeners, those on its way down first, then `atView` (what the canvas's own do),
 * then those on its way up: whether one of them kept it to itself. */
const fire = (type, event = {}) => {
  let stopped = false;
  const { atView, ...rest } = event, told = { preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() { stopped = true; }, target: { closest: () => null }, button: 0, buttons: 1, isPrimary: true, pointerId: 1, ...rest };
  for (const capture of [true, false]) {
    if (!capture && !stopped) atView?.();
    for (const each of listeners[type] ?? []) if (!stopped && each.capture === capture) each.listener(told);
  }
  return stopped;
};

const { createSoftSpot, plainField } = await load('soft-spot');
const { pixelAt } = await load('hand-pull');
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
  const group = new THREE.Mesh(); group.name = 'Group 1'; group.updateMatrixWorld(true);
  const viewport = new Element('div'), canvas = new Element('canvas'); viewport.append(canvas);
  const put = (field, matrix) => { matrix.decompose(field.position, field.quaternion, field.scale); field.updateMatrixWorld(true); };
  const spot = createSoftSpot({ canvas, getCamera: () => camera, getSelected: () => live === mine && !Array.isArray(selected) ? selected : null, getCrowd: () => live === mine && Array.isArray(selected) ? selected : null,
    gather: () => log.refuse ? { refused: log.refuse } : (log.gathers = (log.gathers ?? 0) + 1, log.was = selected, selected = group, spot.clearSelection(false), { said: 'Group 1 holds them', only: log.only ?? null, undo() { log.gathers--; selected = log.was; spot.clearSelection(false); } }), sizeOf: () => 50,
    onStart: () => { log.starts++; spot.beginTransform(); }, onChange: () => {}, onEnd: () => { log.ends++; spot.endTransform(); },
    setNavigation: on => { log.navigation = on; }, canEdit: () => log.editable, isVisible: () => true, isKeyFree: () => !log.rebound, onTake: () => log.takes++, onOn: () => log.ons++, place: (object, at, way, pressed) => log.place?.(at, way, pressed) ?? { at, way }, holds: object => object === group ? [group, shape, other] : [object, inner], shapes: { roots: () => live !== mine ? [] : Array.isArray(selected) ? selected : [selected], marks: () => [], set() {}, shown: () => new Map(), begin() {}, apply() {}, cancel() {}, end() {}, active: false, softens: false }, onSelectionChange: () => log.chosen++, redraw: () => {}, say: words => log.said.push(words),
    show: state => { log.shown = state; },
    surfaceAt: () => log.clay ?? null, canPress: () => !log.boxing,
    fields: {
      make(owner, made, only) { const field = new THREE.Mesh(); field.name = `${SOFT_FIELD_NAMES[made.kind]} ${list.length + 1}`; field.userData = { kind: 'field', parentId: owner.uuid, field: made.data, fieldTargets: only?.map(each => each.uuid) ?? null }; put(field, made.matrix); list.push(field); return field; },
      set(field, data, matrix) { field.userData.field = data; put(field, matrix); },
      drop(field) { list.splice(list.indexOf(field), 1); },
      kept: () => log.kept++, tooMany: () => log.many || list.length > 3 ? log.why ?? 'This form is bent in more ways than the graphics card draws' : null, last: field => log.last && list.at(-1) === field,
    } });
  const button = viewport.children.at(-1).children.find(child => child.tagName === 'BUTTON'), [, disc, ring] = viewport.children.at(-1).children[0].children;
  const press = (at = [29, 0, 0], object = shape, way = new THREE.Quaternion()) => spot.pick(() => ({ object, point: new THREE.Vector3(...at), way }));
  /** A gesture as the gizmo makes one: the target laid out in steps, then let go. */
  const nudge = (...steps) => { spot.beginTransform(); for (const step of steps) { step(spot.targets[0]); spot.applyTransforms(); } spot.endTransform(); };
  return { spot, log, shape, other, inner, group, list, canvas, button, ring, disc, press, nudge, select: object => { selected = object; } };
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

// What the display makes ready for (sdf-raymarch.ts bends): a pull may leave its first Field at any moment, and a group's
// first Field needs programs of its own.
test('it says when a pull would bend clay: with Soft on, one shape or several chosen; not in Object mode, nor with nothing chosen', () => {
  const { spot, shape, other, select } = page(), bends = () => spot.bends;
  assert.equal(bends(), false, 'Soft is off'); spot.set({ on: true }); assert.equal(bends(), true, 'before any spot is chosen');
  select([shape, other]); assert.equal(bends(), true, 'pulled together, in a group'); spot.set({ way: 'object' }); assert.equal(bends(), false, 'shapes moved whole');
  spot.set({ way: 'volume' }); select(null); assert.equal(bends(), false); select(shape); spot.set({ on: false }); assert.equal(bends(), false);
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

test('a press on the clay dragged on pulls it in one go; a click still only chooses the spot; the view keeps every other drag', () => {
  const { spot, list, log, shape, other, canvas } = page(), per = pixelAt(camera, new THREE.Vector3(4, 0, 0), 600);
  const clay = (object = shape, way = new THREE.Quaternion()) => ({ object, point: new THREE.Vector3(4, 0, 0), way });
  const down = extra => fire('pointerdown', { target: canvas, clientX: 420, clientY: 300, ...extra }), move = (x, y, extra) => fire('pointermove', { target: canvas, clientX: x, clientY: y, ...extra });
  /** A drag that must be the view's own: nothing of it is kept from it, and nothing is pulled. */
  const views = (why, extra) => { down(extra); const kept = move(470, 300); fire('pointerup', { target: canvas, clientX: 470, clientY: 300 }); assert.deepEqual([kept, log.starts, spot.targets.length], [false, 0, 0], why); };
  log.clay = clay(); views('Soft is off');
  spot.set({ on: true });
  log.clay = null; views('off the form'); log.clay = clay(other); views('another shape'); log.clay = clay();
  for (const key of ['altKey', 'shiftKey', 'ctrlKey', 'metaKey']) views(key, { [key]: true });
  spot.set({ way: 'object' }); views('whole shapes'); spot.set({ way: 'volume' });
  views('another button', { button: 2 }); views('a press on something over the view', { target: { closest: () => null } });
  log.boxing = true; views('Box, Lasso or Paint'); log.boxing = false; log.editable = false; views('a handle of the gizmo has the press'); log.editable = true;
  // A second finger before the clay has moved: the view's pinch.
  down(); fire('pointerdown', { target: canvas, isPrimary: false, pointerId: 2 }); assert.equal(move(470, 300), false); assert.equal(log.starts, 0); fire('pointerup');
  // A click's own tremble is kept from the view, and the click chooses the spot as it did.
  let stopped = 0; const hold = { stopPropagation() { stopped++; } };
  down(); move(422, 301, hold); assert.equal(stopped, 1); fire('pointerup');
  assert.deepEqual([log.starts, list.length], [0, 0]); assert.equal(spot.pick(() => log.clay), true); assert.equal(spot.targets.length, 1);
  // Dragged on: the spot where the press was, under the hand, and a Field.
  spot.clearSelection(); down(); move(430, 300, hold); assert.equal(log.navigation, false); assert.equal(spot.interacting, true);
  move(460, 280);
  // (Brought back to where it began, the release is no click: the view asks as the press ends.)
  let clicked = null; fire('pointerup', { ...hold, atView() { clicked = spot.pick(() => clay()); } }); assert.equal(clicked, true);
  assert.equal(stopped, 2, 'the release goes on to the view, which counts the fingers that are down');
  assert.deepEqual([log.starts, log.ends, list.length, list[0].name, log.navigation], [1, 1, 1, 'Soft move 1', true]);
  near(list[0].position.toArray(), [4, 0, 0], 1e-6, 'the ball about the press'); near(spot.targets[0].position.toArray(), [4 + 40 * per, 20 * per, 0], 1e-4);
  // The mouse's moves are the page's again, with no press between; also where the release was missed.
  assert.equal(stopped, 2); move(500, 300, { ...hold, buttons: 0 }); assert.equal(stopped, 2);
  // Escape takes it out, and the rest of that pointer's way does not turn the view.
  down(); move(460, 300); assert.equal(list.length, 2); fire('keydown', { key: 'Escape' }); assert.equal(list.length, 1);
  move(500, 300, hold); assert.equal(stopped, 3); assert.equal(list.length, 1); move(500, 300, { ...hold, buttons: 0 }); assert.equal(stopped, 3); fire('pointerup');
  down(); assert.equal(spot.pick(() => clay()), true); near(spot.targets[0].position.toArray(), [4, 0, 0], 1e-6, 'and the next press is a press again');
});

test('the fourth Field, past what the display draws bent, is told of with the way on; the third is not', () => {
  const { spot, press, nudge, log, list } = page(); spot.set({ on: true });
  for (const n of [1, 2, 3, 4]) { press([n, 0, 0]); nudge(by(0, 1, 0)); assert.equal(list.length, n); assert.equal(/shows as a mesh.*Bake SDF/.test(log.said.at(-1)), n === 4, `${n}`); }
});

// The form then stands as it was, under the hand, until its mesh has come (held-groups.ts), so the reason is said as the pull
// begins, and taken back where nothing is left of the pull. (Wrong versions seen to fail here: said only as the hand lets go, as
// until 31 December; said again with each pose; left standing after Escape, or after the hand came back; said for a pull whose
// Field the display draws; for one that joins a Field that is there, whose form is a mesh already.)
test('a pull that takes the form off the display says so at its first move, once; one that comes to nothing takes it back', () => {
  const { spot, press, nudge, log, list } = page(), WHY = 'A bent form is drawn live with up to 5 Cages or converted meshes', at = 'Soft move 1 · ' + WHY + ': it goes on as a mesh, coarser and without the gradient', none = 'Soft selection · Nothing pulled · Ball is as it was';
  /** What is said from here on, with each step of a gesture. */
  const said = step => { const from = log.said.length; step(); return log.said.slice(from); }, begin = () => { spot.beginTransform(); by(5, 0, 0)(spot.targets[0]); spot.applyTransforms(); }, on = x => { by(x, 0, 0)(spot.targets[0]); spot.applyTransforms(); };
  spot.set({ on: true }); press(); assert.deepEqual(said(begin), [], 'the display draws it'); assert.deepEqual(said(() => on(1)), []); spot.cancelTransform(); assert.deepEqual(said(() => spot.endTransform()), [], 'and there is nothing to take back');
  log.many = true; log.why = WHY; press();
  assert.deepEqual(said(begin), [at]); assert.deepEqual(said(() => { on(1); on(1); }), [], 'once'); assert.deepEqual(said(() => on(-7)), [], 'the hand back where it began'); assert.equal(list.length, 0); assert.deepEqual(said(() => spot.endTransform()), [none]);
  assert.deepEqual(said(begin), [at]); spot.cancelTransform(); assert.deepEqual(said(() => spot.endTransform()), [none], 'Escape'); assert.equal(list.length, 0);
  assert.deepEqual(said(begin), [at]); const [last, ...more] = said(() => spot.endTransform()); assert.match(last, /^Soft move 1 · A bent form is drawn live .*: it shows as a mesh.*Bake SDF/); assert.deepEqual([more, list.length], [[], 1]);
  assert.deepEqual(said(() => nudge(by(1, 0, 0))).length, 1, 'the next joins it, and only its end is told of'); assert.match(log.said.at(-1), /This nudge joined it/); assert.equal(list.length, 1);
});

test('Straight out: the clay goes along its normal only, by the hand along it; seen end on, by the hand up the screen; under a mirror, as shown', () => {
  const { spot, log, shape, canvas } = page(), per = pixelAt(camera, new THREE.Vector3(4, 0, 0), 600);
  const facing = (x, y, z) => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(x, y, z).normalize());
  const pull = (way, x, y) => { log.clay = { object: shape, point: new THREE.Vector3(4, 0, 0), way }; spot.clearSelection();
    fire('pointerdown', { target: canvas, clientX: 420, clientY: 300 }); fire('pointermove', { target: canvas, clientX: 420 + x, clientY: 300 + y }); fire('pointerup');
    return spot.targets[0].position.toArray(); };
  spot.set({ on: true, pull: 'normal' }); assert.equal(log.shown.pull, 'normal');
  near(pull(facing(1, 0, 0), 40, 25), [4 + 40 * per, 0, 0], .02); near(pull(facing(1, 0, 0), -40, 0), [4 - 40 * per, 0, 0], .02);
  near(pull(facing(0, 0, 1), 5, -40), [4, 0, 40 * per], 1e-4, 'facing the eye'); near(pull(facing(0, 0, 1), 0, 40), [4, 0, -40 * per], 1e-4);
  const [x, y, z] = pull(facing(1, 0, 1), 30, 0); assert.ok(x > 4 && Math.abs(y) < 1e-6 && Math.abs(x - 4 - z) < 1e-6, 'aslant');
  // Pushed in where the surface nearly faces the eye, it goes on evenly and never comes back out of the other side.
  for (const lean of [10, 15, 24, 30, 40]) {
    const way = facing(Math.sin(lean * Math.PI / 180), 0, Math.cos(lean * Math.PI / 180)); let last = 0;
    for (const hand of [50, 100, 200, 400, 440]) { const at = lean < 20 ? pull(way, 0, hand) : pull(way, -hand, 0), gone = Math.hypot(at[0] - 4, at[1], at[2]); assert.ok(at[2] < 0 && gone > last && gone <= 2.01 * hand * per, `${lean} degrees, ${hand} pixels: ${gone}`); last = gone; }
  }
  // The clay taken hold of is the other side's: what is shown goes with the hand, and that the other way.
  const flip = new THREE.Matrix3().set(-1, 0, 0, 0, 1, 0, 0, 0, 1);
  log.place = (at, way) => ({ at: at.clone().applyMatrix3(flip), way, flip });
  near(pull(facing(1, 0, 0), 40, 0), [-4 - 40 * per, 0, 0], .02); spot.set({ pull: 'free' });
  near(pull(facing(1, 0, 0), 40, -10), [-4 - 40 * per, 10 * per, 0], 1e-4);
  log.place = () => 'no hold here'; const starts = log.starts;
  log.clay = { object: shape, point: new THREE.Vector3(4, 0, 0), way: null }; spot.clearSelection();
  fire('pointerdown', { target: canvas, clientX: 420, clientY: 300 }); let stopped = 0; fire('pointermove', { target: canvas, clientX: 460, clientY: 300, stopPropagation() { stopped++; } }); fire('pointerup');
  assert.deepEqual([stopped, log.starts, spot.targets.length, log.said.at(-1)], [1, starts, 0, 'no hold here']);
});

test('several shapes chosen: a pull on one takes them together in a group, whose Field holds it; one that comes to nothing leaves them as they were', () => {
  const { spot, list, log, shape, other, group, canvas, select } = page(), many = [shape, other];
  const down = () => fire('pointerdown', { target: canvas, clientX: 420, clientY: 300 }), move = x => fire('pointermove', { target: canvas, clientX: x, clientY: 300 });
  log.clay = { object: other, point: new THREE.Vector3(4, 0, 0), way: new THREE.Quaternion() }; select(many);
  spot.set({ on: true }); assert.deepEqual([log.shown.way, log.shown.spots, log.shown.several, log.shown.reach], ['volume', true, true, 17.5]); assert.match(log.said.at(-1), /pull them together/);
  assert.equal(spot.pick(() => log.clay), false, 'a click chooses the one shape'); assert.equal(spot.tint, null);
  down(); move(460); fire('pointerup');
  assert.deepEqual([log.gathers, log.starts, log.ends, list.length, list[0].userData.parentId], [1, 1, 1, 1, group.uuid]); assert.match(log.said.at(-1), /^Soft move 1 · Group 1 holds them$/);
  // The next pull is on the group.
  down(); move(440); fire('pointerup'); assert.deepEqual([log.gathers, list.length], [1, 2]);
  const none = why => { assert.deepEqual([log.gathers, list.length], [1, 2], why); assert.equal(log.was, many, why); assert.equal(spot.targets.length, 0, why); assert.equal(log.navigation, true, why); };
  const nothing = 'Soft selection · Nothing pulled · The shapes are as they were';
  select(many); down(); move(460); fire('keydown', { key: 'Escape' }); fire('pointerup'); none('Escape'); assert.equal(log.said.at(-1), nothing);
  down(); move(460); move(420); fire('pointerup'); none('brought back to where it began'); assert.equal(log.said.at(-1), nothing);
  // (Asked of the shape pressed, before there is a group, whose name would say nothing to anyone once it is gone.)
  const asked = []; log.place = (at, way, pressed) => { asked.push([pressed, log.gathers]); return 'no hold here'; };
  down(); move(460); fire('pointerup'); none('no Field would take hold'); assert.deepEqual([log.said.at(-1), asked], ['no hold here', [[other, 1]]]); log.place = undefined;
  log.refuse = 'Ball cannot go'; down(); assert.equal(move(460), false); fire('pointerup'); none('refused'); assert.match(log.said.at(-1), /Ball cannot go/); log.refuse = undefined;
  down(); select([shape]); move(460); fire('pointerup'); assert.deepEqual([log.gathers, list.length], [1, 2], 'the selection changed under the press');
  // Object is still there to be asked for.
  select(many); spot.set({ way: 'object' }); assert.equal(log.shown.way, 'object'); down(); move(460); fire('pointerup'); assert.equal(log.gathers, 1);
  // Drawn as a mesh from now on: that is said first, within the first 100 letters, where no window cuts it, and the group after it.
  const full = page(); full.log.clay = { ...log.clay, object: full.other }; full.log.many = true; full.select([full.shape, full.other]); full.spot.set({ on: true });
  fire('pointerdown', { target: full.canvas, clientX: 420, clientY: 300 }); fire('pointermove', { target: full.canvas, clientX: 460, clientY: 300 }); fire('pointerup');
  const line = full.log.said.at(-1); assert.match(line, /^Soft move 1 · This form is bent in more ways than the graphics card draws: .* · Group 1 holds them$/); assert.ok(line.indexOf('it shows as a mesh') + 'it shows as a mesh'.length <= 100, line);
});

test('a group that holds others beside the shapes chosen: the pulls bend those chosen, and show their gradient, until another of it is pressed or the group is chosen again', () => {
  const { spot, list, log, shape, other, group, canvas, select } = page(), targets = () => list.at(-1).userData.fieldTargets;
  const pull = object => { log.clay = { object, point: new THREE.Vector3(4, 0, 0), way: new THREE.Quaternion() }; fire('pointerdown', { target: canvas, clientX: 420, clientY: 300 }); fire('pointermove', { target: canvas, clientX: 460, clientY: 300 }); fire('pointerup'); };
  select([shape, new THREE.Mesh()]); log.only = [shape]; spot.set({ on: true });
  pull(shape); assert.deepEqual([list.length, targets(), spot.tint.holds.includes(shape), spot.tint.holds.includes(other)], [1, [shape.uuid], true, false]);
  // The next pull too, and after an Undo, which makes every shape anew with its id; the frames between change nothing.
  spot.update(); pull(shape); assert.deepEqual([list.length, targets()], [2, [shape.uuid]]);
  const kept = spot.selection; spot.clearSelection(false); spot.restore(kept); assert.equal(spot.tint.holds.includes(other), false);
  // An Undo past the group and a Redo: frames were drawn while there was no group, and the spot is still of those chosen
  // (the review of 30 December: Undo kept the place alone, and the next pull bent the other too). Wrong versions tried: kept
  // without `only`; restored without it; restored after the spot is told, whose gradient is the group's for a frame.
  select([shape, new THREE.Mesh()]); spot.clearSelection(false); spot.update(); select(group); spot.clearSelection(false); spot.restore(kept);
  assert.equal(spot.tint.holds.includes(other), false, 'after a Redo'); spot.update(); assert.equal(spot.tint.holds.includes(other), false);
  pull(shape); assert.deepEqual([list.length, targets()], [3, [shape.uuid]]); list.pop();
  // Pressed on the other: all the group holds is meant, from then on.
  pull(other); assert.deepEqual([list.length, targets(), spot.tint.holds.includes(other)], [3, null, true]); pull(shape); assert.equal(targets(), null);
  // (Undo back to before that press: those chosen again; Redo: all it holds.)
  const all = spot.selection; spot.restore(kept); assert.equal(spot.tint.holds.includes(other), false); spot.restore(all); assert.equal(spot.tint.holds.includes(other), true);
  // The group let go of and chosen again is the group: all it holds.
  const again = page(); again.log.only = [again.shape]; again.select([again.shape, new THREE.Mesh()]); again.spot.set({ on: true }); again.log.clay = { ...log.clay, object: again.shape };
  const draw = () => { fire('pointerdown', { target: again.canvas, clientX: 420, clientY: 300 }); fire('pointermove', { target: again.canvas, clientX: 460, clientY: 300 }); fire('pointerup'); return again.list.at(-1).userData.fieldTargets; };
  assert.deepEqual(draw(), [again.shape.uuid]); again.select(again.other); again.spot.update(); again.select(again.group); again.spot.update(); assert.equal(draw(), null);
});

test('the ring while B is dragged: its inside is as solid as the strength, thinning outwards by the falloff; empty once B is let go', () => {
  const { spot, press, disc, ring, canvas } = page(); spot.set({ on: true }); press([4, 0, 0]); spot.update();
  fire('keydown', { key: 'b' }); fire('pointerdown', { target: canvas, clientX: 100, clientY: 100 }); spot.update();
  assert.deepEqual([ring.style.display, disc.style.display, disc.attributes['fill-opacity']], ['', '', '1.000']);
  assert.deepEqual(['cx', 'cy', 'r'].map(name => disc.attributes[name]), ['cx', 'cy', 'r'].map(name => ring.attributes[name]));
  fire('pointermove', { clientX: 100, clientY: 200 }); spot.update(); assert.equal(disc.attributes['fill-opacity'], '0.500');
  fire('pointermove', { clientX: 100, clientY: 900 }); spot.update(); assert.equal(disc.attributes['fill-opacity'], '0.010', 'the least strength');
  fire('pointermove', { clientX: 100, clientY: 100 }); fire('pointerup'); fire('keyup', { key: 'b' }); spot.update(); assert.equal(disc.style.display, 'none');
  const stops = disc.parentElement.children[0].children[0].children.map(stop => Number(stop.attributes['stop-opacity']));
  assert.deepEqual([stops[0], stops.at(-1)], [1, 0]); assert.ok(stops.every((value, i) => !i || value < stops[i - 1]));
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
  const from = source.indexOf('  function spotPlace('), to = source.indexOf('  const boxOf = ', from);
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

test('which shapes chosen together are pulled as one: two or more with clay among them; never a Cage with its own Fields, which is one Cage', async () => {
  const { readFileSync } = await import('node:fs'), ts = (await import('typescript')).default;
  const source = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8');
  const from = source.indexOf('  const spotCrowd = () => {'), to = source.indexOf('  // A Field bends the clay before any Symmetry', from);
  assert.ok(from > 0 && to > from);
  const needs = { ...await load('hierarchy'), ...await load('locator'), ...await load('modifier-objects'), ...await load('grid-shape'), ...await load('sdf') };
  const { isCage, isLocator, isModifier, isSDF, normalizeSDF, topmost, withDescendants } = needs, parts = { isCage, isLocator, isModifier, isSDF, normalizeSDF, topmost, withDescendants };
  const row = (kind, parent = null, sdf = null) => { const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); mesh.userData = { kind, parentId: parent?.uuid ?? null, ...sdf ? { sdf } : {} }; return mesh; };
  const crowd = (objects, chosen) => new Function(...Object.keys(parts), 'objects', 'getSelected',
    `${ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}; return spotCrowd();`)(...Object.values(parts), objects, () => chosen);
  const ball = row('sdf-sphere', null, { operation: 'union' }), cutter = row('sdf-sphere', null, { operation: 'subtract' }), second = row('sdf-cube', null, { operation: 'intersect' });
  const cage = row('sdf-cage', null, { operation: 'union' }), bend = row('field', cage), set = row('null'), held = row('sdf-sphere', set, { operation: 'union' }), field = row('field', set), all = [ball, cutter, second, cage, bend, set, held, field];
  assert.equal(isCage(cage), true);
  for (const [what, chosen, pulled] of [['one alone', [ball], false], ['a ball and a Cage', [ball, cage], true], ['a ball and its cutter', [ball, cutter], true], ['cutters alone', [cutter, second], false],
    ['a Cage with its own Field', [cage, bend], false], ['that and a ball', [cage, bend, ball], true], ['a group with all it holds', [set, held, field], true], ['a ball and a Field that stands beside it', [ball, field], false]])
    assert.deepEqual(crowd(all, chosen), pulled ? chosen : null, what);
  ball.visible = false; assert.equal(crowd(all, [ball, cage]), null, 'one of them hidden');
});
