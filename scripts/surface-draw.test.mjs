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

// Centre or Base (the owner's choice of 12 December): how a shape drawn on a surface sits there. Centre, the
// default, is as it has always been: its middle at the press, half sunk in. Base lifts it along the surface's
// normal (the shape's own +Y, as the frame turns it) until the lowest point of its own box touches the surface.
const { surfacePosition, createSurfaceRestChoice, SURFACE_REST_KEY } = await load('surface-draw');
const { primitiveBounds } = await load('sdf-primitives');
const { quaternionFromNormal } = await load('workplane-frame');

test('Centre leaves a drawn shape where it was put, its middle on the surface; Base sits each shape On surface draws on it', () => {
  const normal = new THREE.Vector3(.3, .8, -.5).normalize();
  const frame = { position: new THREE.Vector3(1, -2, .5), orientation: quaternionFromNormal(normal) };
  for (const shape of ['sphere', 'cube', 'cone', 'cylinder', 'torus']) {
    const kind = `sdf-${shape}`, local = primitiveBounds(kind, {});
    for (const size of [.05, 1, 3.5]) {
      // Centre: exactly the press, as before.
      assert.deepEqual(surfacePosition(frame, size, local.min.y, 'centre').toArray(), frame.position.toArray(), `${shape}: Centre is the press`);
      // Base: the shape's box, turned and sized as drawn, reaches the surface's plane and no further.
      const position = surfacePosition(frame, size, local.min.y, 'base');
      const matrix = new THREE.Matrix4().compose(position, frame.orientation, new THREE.Vector3().setScalar(size));
      let lowest = Infinity, highest = -Infinity;
      for (let corner = 0; corner < 8; corner++) {
        const point = new THREE.Vector3(corner & 1 ? local.max.x : local.min.x, corner & 2 ? local.max.y : local.min.y, corner & 4 ? local.max.z : local.min.z).applyMatrix4(matrix);
        const height = point.sub(frame.position).dot(normal);
        lowest = Math.min(lowest, height); highest = Math.max(highest, height);
      }
      assert.ok(Math.abs(lowest) < 1e-9 * Math.max(1, size), `${shape} at ${size}: its base touches the surface (${lowest})`);
      assert.ok(Math.abs(highest - size * (local.max.y - local.min.y)) < 1e-9 * Math.max(1, size), `${shape} at ${size}: all of it stands out of the surface`);
      // Moved only along the normal: still over the press.
      const moved = position.clone().sub(frame.position);
      assert.ok(moved.clone().cross(normal).length() < 1e-9 * Math.max(1, size), `${shape}: straight up from the press`);
    }
  }
});

// A stand-in for the page's elements: enough for the choice's buttons.
function element(tag) {
  const made = { tagName: tag.toUpperCase(), children: [], attributes: {}, hidden: false, textContent: '', title: '', id: '', className: '', type: '',
    setAttribute(name, value) { made.attributes[name] = String(value); }, getAttribute(name) { return made.attributes[name] ?? null; },
    append(...items) { made.children.push(...items); }, onclick: null };
  return made;
}
function choice(stored, { failing = false } = {}) {
  const kept = new Map(stored === undefined ? [] : [[SURFACE_REST_KEY, stored]]), said = [];
  const storage = failing ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
    : { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  const saved = globalThis.document;
  globalThis.document = { querySelector: () => null, createElement: element };
  const container = element('div');
  try { return { made: createSurfaceRestChoice({ container, storage, report: text => said.push(text) }), container, kept, said }; }
  finally { globalThis.document = saved; }
}
const buttons = group => group.children.filter(child => child.tagName === 'BUTTON');

test('the Centre / Base choice starts at Centre, is shown only while the tool is out, and is remembered', () => {
  const { made, container, kept, said } = choice(undefined);
  assert.equal(made.rest, 'centre', 'Centre by default: nothing changes until it is chosen');
  const [group] = container.children;
  assert.equal(group.id, 'surface-draw-rest');
  assert.equal(group.hidden, true, 'put away while the tool is');
  made.setShown(true); assert.equal(group.hidden, false);
  const [centre, base] = buttons(group);
  assert.deepEqual([centre.textContent, base.textContent], ['Centre', 'Base']);
  assert.deepEqual([centre.getAttribute('aria-pressed'), base.getAttribute('aria-pressed')], ['true', 'false']);
  base.onclick();
  assert.equal(made.rest, 'base');
  assert.deepEqual([centre.getAttribute('aria-pressed'), base.getAttribute('aria-pressed')], ['false', 'true']);
  assert.equal(kept.get(SURFACE_REST_KEY), 'base', 'kept for the next visit');
  assert.match(said.at(-1), /^Draw on surface · Base/);
  centre.onclick();
  assert.equal(made.rest, 'centre'); assert.equal(kept.get(SURFACE_REST_KEY), 'centre');
  assert.match(said.at(-1), /^Draw on surface · Centre/);
  made.setShown(false); assert.equal(group.hidden, true);
});

test('the choice kept from before is read back; anything else, or no storage, is Centre', () => {
  assert.equal(choice('base').made.rest, 'base');
  assert.equal(choice('centre').made.rest, 'centre');
  assert.equal(choice('sideways').made.rest, 'centre');
  const blocked = choice(undefined, { failing: true });
  assert.equal(blocked.made.rest, 'centre');
  // Chosen with no storage: still chosen for this visit.
  buttons(blocked.container.children[0])[1].onclick();
  assert.equal(blocked.made.rest, 'base');
});
