import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Draw on surface as it is drawn with (src/surface-draw.ts, createSurfaceDraw), on a stand-in canvas and window.
const listeners = { window: new Map(), canvas: new Map() };
const on = (map) => (type, listener) => { if (!map.has(type)) map.set(type, []); map.get(type).push(listener); };
globalThis.window = { addEventListener: on(listeners.window) };
// (The box that holds the page while one is open, opened with showModal: the page's `dialog:modal`.)
let holding = null;
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever `holding` says so.)
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!holding });
globalThis.document = { querySelector: () => null };
const { createSurfaceDraw } = await load('surface-draw');

function tool() {
  listeners.window.clear(); listeners.canvas.clear();
  const captured = new Set(), events = [], navigation = [], placed = [], said = [];
  const canvas = { clientWidth: 900, clientHeight: 600, addEventListener: on(listeners.canvas), focus() {},
    classList: { add() {}, remove() {} }, hasPointerCapture: id => captured.has(id),
    setPointerCapture: id => captured.add(id), releasePointerCapture: id => captured.delete(id) };
  const button = { setAttribute() {} };
  const camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const object = new THREE.Object3D();
  const draw = createSurfaceDraw({ canvas, button, getCamera: () => camera,
    surfaceAt: () => ({ point: new THREE.Vector3(0, 0, 1), worldNormal: new THREE.Vector3(0, 0, 1), object }),
    canStart: () => true,
    place: frame => { placed.push(frame); return { resize: size => events.push(['resize', size]), commit: size => events.push(['commit', size]), cancel: () => events.push(['cancel']) }; },
    onActiveChange() {}, setNavigation: enabled => navigation.push(enabled), report: text => said.push(text) });
  // (One event for every listener, the mouse's unless it says otherwise: what they did with it is read back.)
  const fire = (type, event) => {
    const sent = { preventDefault() { sent.prevented = true; }, stopImmediatePropagation() { sent.stopped = true; }, pointerId: 1, isPrimary: true, ...event };
    for (const listener of listeners.canvas.get(type) ?? []) listener(sent);
    return sent;
  };
  // The browser takes the capture away (as it does after a release, or when something else takes the pointer).
  const lose = id => { captured.delete(id); fire('lostpointercapture', { pointerId: id }); };
  // A key as the window's listeners hear it (typed on the page unless `target` says where): what they did with it.
  const key = (name, target = { tagName: 'BODY', closest: () => null }) => {
    const sent = { key: name, target, preventDefault() { sent.prevented = true; }, stopImmediatePropagation() { sent.stopped = true; } };
    for (const listener of listeners.window.get('keydown') ?? []) listener(sent);
    return sent;
  };
  return { draw, events, navigation, placed, said, fire, lose, captured, key };
}

test('a press that loses its pointer mid-drag is taken back and hands the view its turning again', () => {
  const { draw, events, navigation, fire, lose } = tool();
  draw.begin();
  fire('pointerdown', { button: 0, clientX: 400, clientY: 300 });
  fire('pointermove', { clientX: 460, clientY: 300 });
  assert.equal(draw.drawing, true);
  assert.deepEqual(navigation, [false], 'the view is held while the drag sizes the shape');
  lose(1);
  assert.equal(draw.drawing, false, 'no drag is left waiting for a release that will not come');
  assert.deepEqual(navigation, [false, true], 'the view turns again');
  assert.deepEqual(events.map(([name]) => name), ['resize', 'cancel'], 'the shape is taken back, as when the press is cancelled');
  assert.equal(draw.active, true, 'the tool stays out for the next shape');
});

test('a release ends a drag as before: the capture lost after it changes nothing', () => {
  const { draw, events, navigation, fire, lose } = tool();
  draw.begin();
  fire('pointerdown', { button: 0, clientX: 400, clientY: 300 });
  fire('pointermove', { clientX: 460, clientY: 300 });
  fire('pointerup', { clientX: 460, clientY: 300 });
  lose(1);
  assert.deepEqual(events.map(([name]) => name), ['resize', 'commit']);
  assert.deepEqual(navigation, [false, true]);
  // Another pointer's lost capture leaves a drag alone.
  fire('pointerdown', { button: 0, clientX: 400, clientY: 300 });
  lose(2);
  assert.equal(draw.drawing, true);
});

test('a second finger that lands on the form while the first turns the view (a pinch begun beside the form) places nothing: it is the view\'s', () => {
  const { draw, events, navigation, placed, fire } = tool();
  draw.begin();
  // (The first finger pressed on nothing: the view's, which turns by it. This one comes next.)
  const second = fire('pointerdown', { button: 0, pointerId: 2, isPrimary: false, pointerType: 'touch', clientX: 400, clientY: 300 });
  assert.equal(second.stopped, undefined, 'handed on to the view, for its pinch');
  assert.equal(draw.drawing, false); assert.equal(placed.length, 0, 'no shape under the second finger');
  fire('pointermove', { pointerId: 2, pointerType: 'touch', clientX: 480, clientY: 300 });
  fire('pointerup', { pointerId: 2, pointerType: 'touch', clientX: 480, clientY: 300 });
  assert.deepEqual(events, []); assert.deepEqual(navigation, [], 'the view is not held');
  // A first finger, a pen or the mouse places one, as before.
  for (const [id, pointerType] of [[3, 'touch'], [4, 'pen'], [1, 'mouse']]) {
    assert.equal(fire('pointerdown', { button: 0, pointerId: id, pointerType, clientX: 400, clientY: 300 }).stopped, true);
    assert.equal(draw.drawing, true, `${pointerType}: a shape is placed`);
    fire('pointerup', { pointerId: id, pointerType, clientX: 400, clientY: 300 });
  }
  assert.equal(placed.length, 3); assert.equal(draw.active, true);
});

test('Escape while a box that holds the page is open (Hotkeys, its rows redrawn under the focus) is the box\'s: the tool stays out; with none open, Escape puts it away as before', () => {
  const { draw, said, key } = tool();
  draw.begin();
  holding = { open: true };
  try {
    const escape = key('Escape');
    assert.deepEqual([escape.prevented, escape.stopped], [undefined, undefined], 'nothing keeps the box open');
    assert.equal(draw.active, true, 'the tool stays out');
  } finally { holding = null; }
  assert.deepEqual(said, []);
  const escape = key('Escape');
  assert.deepEqual([escape.prevented, escape.stopped], [true, true]);
  assert.equal(draw.active, false);
  assert.deepEqual(said, ['Draw on surface is off.']);
});
