import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The dots dragged on the view (lattice points, a cylinder's handles, a
// curve's and a polygon's points) sit over the canvas, not in it. A finger
// dragging one is the page's to pan or zoom unless the dot says otherwise
// (touch-action), as the canvas, the view cube and the Scene list rows do:
// the browser then takes the touch away a few pixels in (pointercancel),
// and the point jumps back to where it was.

/** Stand-in page elements, enough for the handle overlays to be built, placed and pressed. */
const element = tag => ({
  tagName: tag.toUpperCase(), children: [], dataset: {}, attributes: {}, hidden: false, disabled: false, namespaceURI: 'http://www.w3.org/2000/svg',
  style: { cssText: '', setProperty(name, value) { this[name] = value; } },
  setAttribute(name, value) { this.attributes[name] = String(value); }, getAttribute(name) { return this.attributes[name] ?? null; },
  append(...nodes) { this.children.push(...nodes); }, remove() {}, addEventListener() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  captured: new Set(), setPointerCapture(id) { this.captured.add(id); }, hasPointerCapture(id) { return this.captured.has(id); }, releasePointerCapture(id) { this.captured.delete(id); },
});
globalThis.document = { createElement: element, createElementNS: (_, tag) => element(tag) };
const windowListeners = {};
globalThis.window = { addEventListener(type, listener) { (windowListeners[type] ??= []).push(listener); } };
/** Sends an event to the window's listeners (the handles follow a drag there). */
const fire = (type, event) => { for (const listener of windowListeners[type] ?? []) listener({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...event }); };
const viewport = element('div');
const canvas = { ...element('canvas'), parentElement: viewport, clientWidth: 800, clientHeight: 600, focus() {} };
const camera = new THREE.PerspectiveCamera(50, 800 / 600, .1, 100);
camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
const buttons = parent => parent.children.flatMap(child => [...(child.tagName === 'BUTTON' ? [child] : []), ...buttons(child)]);
const declares = style => /(^|;)\s*touch-action\s*:\s*none\s*(;|$)/.test(style);

test('a lattice point\'s dot is the finger\'s to drag, not the page\'s to pan or zoom', async () => {
  const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  const rule = css.match(/^\.lattice-handles button \{([^}]*)\}/m);
  assert.ok(rule, 'the lattice dots\' own rule');
  assert.ok(declares(rule[1]), `touch-action: none in it (${rule[1].trim()})`);
});

test('a cylinder\'s handles, and a curve\'s and a polygon\'s points, are the finger\'s to drag', async () => {
  const { createCylinderHandles } = await load('cylinder-handles'), { DEFAULT_CYLINDER } = await load('cylinder');
  const { createCurveEditor } = await load('curve-editor'), { createPolygonEditor } = await load('polygon-editor');
  const nothing = () => {};
  viewport.children = [];
  const cylinder = new THREE.Mesh();
  createCylinderHandles(canvas, () => camera, () => cylinder, () => ({ ...DEFAULT_CYLINDER }), nothing, nothing, nothing, nothing, () => true).update();
  const curve = new THREE.Mesh();
  curve.userData.curve = { points: [[-1, 0, 0], [1, 0, 0]].map(at => ({ position: at, in: [at[0] - .3, 0, 0], out: [at[0] + .3, 0, 0] })), closed: false, copies: 1 };
  const editor = createCurveEditor({ canvas, getCamera: () => camera, getSelected: () => curve, getWorkplane: () => ({ position: new THREE.Vector3(), orientation: new THREE.Quaternion() }),
    onCreate: () => curve, onStart: nothing, onChange: nothing, onEnd: nothing, onSelectionChange: nothing, onDrawingChange: nothing, onDiscard: nothing, setNavigation: nothing, canEdit: () => true });
  editor.update();
  const polygon = new THREE.Mesh();
  polygon.userData.sdf = {};
  const shape = createPolygonEditor({ canvas, getCamera: () => camera, getSelected: () => polygon, getWorkplane: () => ({ position: new THREE.Vector3(), orientation: new THREE.Quaternion() }),
    onCreate: () => polygon, onStart: nothing, onChange: nothing, onEnd: nothing, onSelectionChange: nothing, onDrawingChange: nothing, setNavigation: nothing, canEdit: () => true });
  shape.update();
  const made = buttons(viewport);
  for (const [kind, count] of [['cylinderHandle', 7], ['curvePoint', 6], ['polygonPoint', 3]]) {
    const dots = made.filter(button => kind in button.dataset);
    assert.ok(dots.length >= count, `${kind}: ${dots.length} made`);
    for (const dot of dots) assert.ok(declares(dot.style.cssText), `${kind} ${dot.dataset[kind]}: ${dot.style.cssText}`);
  }
});

// While one finger turns or pinches the view, a second may land on a lattice
// point or a cylinder's handle. Such a finger is left to the view (isPrimary),
// as a curve's and a polygon's dots leave it.
const second = { pointerId: 2, isPrimary: false };
/** A press as the browser sends it, at a dot's place on the screen: the first finger's unless told otherwise. */
const press = (dot, extra = {}) => ({ button: 0, pointerId: 1, pointerType: 'touch', isPrimary: true, shiftKey: false,
  clientX: parseFloat(dot.style.left), clientY: parseFloat(dot.style.top), preventDefault() {}, stopPropagation() {}, ...extra });

test('a second finger landing on a lattice point takes no point and leaves the view alone', async () => {
  const { createLatticeHandles } = await load('lattice-handles');
  viewport.children = [];
  const log = { starts: 0, changes: 0, ends: 0, navigation: [] };
  const lattice = new THREE.Mesh(new THREE.BufferGeometry());
  lattice.userData = { kind: 'lattice', lattice: { offsets: Array(81).fill(0), targets: null } };
  const handles = createLatticeHandles(canvas, () => camera, () => lattice, () => log.starts++, () => log.changes++, () => log.ends++,
    enabled => log.navigation.push(enabled), () => true, () => true, () => {});
  handles.update();
  const point = buttons(viewport).find(button => 'latticePoint' in button.dataset && !button.hidden);
  point.onpointerdown(press(point, second));
  assert.equal(handles.interacting, false, 'no drag');
  assert.equal(handles.selection, null, 'no point chosen');
  fire('pointermove', { ...second, clientX: 0, clientY: 0 }); fire('pointerup', second);
  assert.deepEqual(lattice.userData.lattice.offsets, Array(81).fill(0), 'nothing moved');
  assert.deepEqual(log, { starts: 0, changes: 0, ends: 0, navigation: [] }, 'no edit, and the view keeps turning');
  // The first finger still takes the point and drags it, as before; the mouse and the pen take it too.
  const from = press(point);
  point.onpointerdown(from);
  assert.equal(handles.interacting, true);
  assert.ok(handles.selection?.indices.includes(Number(point.dataset.latticePoint)), 'the point under the finger chosen');
  fire('pointermove', { pointerId: 1, clientX: from.clientX, clientY: from.clientY - 30 }); fire('pointerup', { pointerId: 1 });
  assert.ok(lattice.userData.lattice.offsets.some(value => value !== 0), 'and moved');
  assert.deepEqual(log, { starts: 1, changes: 2, ends: 1, navigation: [false, true] });
  for (const pointerType of ['mouse', 'pen']) {
    point.onpointerdown(press(point, { pointerType }));
    assert.equal(handles.interacting, true, pointerType);
    fire('pointerup', { pointerId: 1 });
  }
});

test('a second finger landing on a cylinder\'s handle changes nothing and leaves the view alone', async () => {
  const { createCylinderHandles } = await load('cylinder-handles'), { DEFAULT_CYLINDER } = await load('cylinder');
  viewport.children = [];
  const log = { starts: 0, patches: [], ends: 0, navigation: [] };
  const cylinder = new THREE.Mesh();
  const handles = createCylinderHandles(canvas, () => camera, () => cylinder, () => ({ ...DEFAULT_CYLINDER }), () => log.starts++,
    (_, patch) => log.patches.push(patch), () => log.ends++, enabled => log.navigation.push(enabled), () => true);
  handles.update();
  const radius = buttons(viewport).find(button => button.dataset.cylinderHandle === 'topRadius');
  radius.onpointerdown(press(radius, second));
  assert.equal(handles.interacting, false, 'no drag');
  fire('pointermove', { ...second, clientX: 0, clientY: 0 }); fire('pointerup', second);
  assert.deepEqual(log, { starts: 0, patches: [], ends: 0, navigation: [] }, 'no edit, and the view keeps turning');
  // The first finger still takes the handle and drags it, as before; the mouse and the pen take it too.
  const from = press(radius);
  radius.onpointerdown(from);
  assert.equal(handles.interacting, true);
  fire('pointermove', { pointerId: 1, clientX: from.clientX + 30, clientY: from.clientY }); fire('pointerup', { pointerId: 1 });
  assert.equal(log.patches.length, 1);
  assert.ok(log.patches[0].topRadius > DEFAULT_CYLINDER.topRadius, `the top radius dragged out: ${log.patches[0].topRadius}`);
  assert.deepEqual([log.starts, log.ends, log.navigation], [1, 1, [false, true]]);
  for (const pointerType of ['mouse', 'pen']) {
    radius.onpointerdown(press(radius, { pointerType }));
    assert.equal(handles.interacting, true, pointerType);
    fire('pointerup', { pointerId: 1 });
  }
});
