import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { selectionRect, rectContains, rectIntersects, pointInLasso, lassoIntersectsRect, brushWeight, strokeDistance, mergeWeightedSelection } = await load('selection-math');

test('marquee supports every drag direction, boundary points, and crossing object bounds', () => {
  const rect = selectionRect({ x: 50, y: 80 }, { x: 10, y: 20 });
  assert.deepEqual(rect, { left: 10, top: 20, right: 50, bottom: 80 });
  assert(rectContains(rect, { x: 10, y: 20 }));
  assert(!rectContains(rect, { x: 9, y: 20 }));
  assert(rectIntersects(rect, { left: 40, right: 60, top: 70, bottom: 90 }));
  assert(!rectIntersects(rect, { left: 60, right: 70, top: 70, bottom: 90 }));
});
test('lasso handles concave polygons and includes its edge without selecting a concave gap', () => {
  const polygon = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 4 }, { x: 4, y: 4 }, { x: 4, y: 10 }, { x: 0, y: 10 }];
  assert(pointInLasso({ x: 2, y: 8 }, polygon));
  assert(pointInLasso({ x: 4, y: 8 }, polygon));
  assert(!pointInLasso({ x: 8, y: 8 }, polygon));
  assert(!pointInLasso({ x: 1, y: 1 }, polygon.slice(0, 2)));
  assert(lassoIntersectsRect(polygon, { left: 3, top: 3, right: 6, bottom: 6 }));
  assert(!lassoIntersectsRect(polygon, { left: 6, top: 6, right: 9, bottom: 9 }));
});
test('brush falloff has full inner weight, smooth fractional edge weight, and zero outside', () => {
  assert.equal(brushWeight(0, 100, .75), 1);
  assert.equal(brushWeight(25, 100, .75), 1);
  assert(Math.abs(brushWeight(62.5, 100, .75) - .5) < 1e-12);
  assert.equal(brushWeight(100, 100, .75), 0);
  assert.equal(brushWeight(99, 100, 0), 1);
  assert.equal(brushWeight(10, 0), 0);
  assert.equal(brushWeight(Infinity, 100), 0);
});
test('paint stroke selection fills gaps between pointer samples and hits visible object bounds', () => {
  const stroke = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
  assert.equal(strokeDistance({ x: 50, y: 20 }, stroke), 20);
  assert.equal(strokeDistance({ x: 50, y: 20 }, stroke, { left: 45, right: 55, top: -10, bottom: 10 }), 0);
  assert.equal(strokeDistance({ x: 50, y: 30 }, stroke, { left: 45, right: 55, top: 20, bottom: 40 }), 20);
  assert.equal(strokeDistance({ x: 3, y: 4 }, [{ x: 0, y: 0 }]), 5);
  assert.equal(strokeDistance({ x: 0, y: 0 }, []), Infinity);
});
test('weighted selection replacement, additive painting, and subtraction preserve predictable weights', () => {
  const existing = [{ id: 'a', weight: .8 }, { id: 'b', weight: .3 }];
  const hits = [{ id: 'b', weight: .6 }, { id: 'c', weight: 1 }];
  assert.deepEqual(mergeWeightedSelection(existing, hits, 'replace'), hits);
  assert.deepEqual(mergeWeightedSelection(existing, hits, 'add'), [{ id: 'a', weight: .8 }, { id: 'b', weight: .6 }, { id: 'c', weight: 1 }]);
  assert.deepEqual(mergeWeightedSelection(existing, hits, 'subtract'), [{ id: 'a', weight: .8 }]);
  assert.deepEqual(mergeWeightedSelection([], [{ id: 'a', weight: NaN }, { id: 'b', weight: 0 }], 'replace'), []);
});

// Box, Lasso and Paint select as they are dragged (src/selection-modes.ts, createSelectionModes), on a stand-in
// view 800 by 600 pixels: an orthographic camera, a hundred pixels to a unit, the origin at (400, 300).
const { createSelectionModes } = await load('selection-modes');
function dragging() {
  const listeners = { window: new Map(), viewport: new Map(), canvas: new Map() };
  const on = map => (type, listener) => { if (!map.has(type)) map.set(type, []); map.get(type).push(listener); };
  const node = () => ({ attributes: {}, style: {}, dataset: {}, children: [], hidden: false,
    setAttribute(name, value) { this.attributes[name] = String(value); }, getAttribute(name) { return this.attributes[name] ?? null; },
    append(...nodes) { this.children.push(...nodes); }, cloneNode: () => node() });
  globalThis.window = { addEventListener: on(listeners.window) };
  globalThis.document = { createElement: node, createElementNS: node, querySelector: () => null };
  globalThis.Element ??= class {};
  const box = () => ({ left: 0, top: 0, width: 800, height: 600 }), captured = new Set();
  const viewport = { ...node(), addEventListener: on(listeners.viewport), getBoundingClientRect: box };
  const canvas = { parentElement: viewport, addEventListener: on(listeners.canvas), getBoundingClientRect: box, focus() {},
    setPointerCapture: id => captured.add(id), hasPointerCapture: id => captured.has(id), releasePointerCapture: id => captured.delete(id) };
  const camera = new THREE.OrthographicCamera(-4, 4, 3, -3, .1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const chosen = [], navigation = [];
  const modes = createSelectionModes(canvas, () => camera, {
    // (One at (200, 200) on the screen, one at (600, 500).)
    getCandidates: () => [{ id: 'inside', position: new THREE.Vector3(-2, 1, 0) }, { id: 'outside', position: new THREE.Vector3(2, -2, 0) }],
    onSelect: (hits, operation) => chosen.push({ hits, operation }), canSelect: () => true, setNavigation: enabled => navigation.push(enabled) });
  const fire = (map, type, event) => { for (const listener of map.get(type) ?? []) listener({ preventDefault() {}, stopImmediatePropagation() {}, target: canvas, button: 0, isPrimary: true, ...event }); };
  return { modes, chosen, navigation, captured,
    down: (id, x, y, target = canvas) => fire(listeners.viewport, 'pointerdown', { pointerId: id, clientX: x, clientY: y, target }),
    move: (id, x, y) => fire(listeners.window, 'pointermove', { pointerId: id, clientX: x, clientY: y }),
    up: (id, x, y) => fire(listeners.window, 'pointerup', { pointerId: id, clientX: x, clientY: y }),
    // (The browser lets a pointer's capture go: after a release, a touch's own as much as one asked for.)
    lose: id => { captured.delete(id); fire(listeners.canvas, 'lostpointercapture', { pointerId: id }); } };
}

test('a Box select dragged with one finger is not cancelled when a second finger lifts and its capture goes', () => {
  const view = dragging();
  view.modes.setMode('marquee');
  view.down(1, 100, 100); view.move(1, 300, 300);
  // A thumb taps the view meanwhile: its press is the view's, and its capture (the browser's own, for a touch) goes when it lifts.
  view.up(2, 500, 400); view.lose(2);
  assert.equal(view.modes.interacting, true, 'the box is still being drawn');
  view.up(1, 300, 300);
  assert.deepEqual(view.chosen, [{ hits: [{ id: 'inside', weight: 1 }], operation: 'replace' }], 'what the box holds is selected on release');
  assert.deepEqual(view.navigation, [false, true]);
});

test('a Box select may begin on a point of a Cage\'s, as on a Lattice\'s: the press is the box\'s, not the point\'s', () => {
  const view = dragging();
  view.modes.setMode('marquee');
  for (const [overlay, expected] of [['.cage-handles', true], ['.lattice-handles', true], ['.other-overlay', false]]) {
    const point = Object.assign(new globalThis.Element(), { closest: selector => selector.split(',').map(part => part.trim()).includes(overlay) ? {} : null });
    view.down(1, 100, 100, point);
    assert.equal(view.modes.interacting, expected, overlay);
    view.up(1, 100, 100);
  }
});

test('a selection drag whose own pointer is taken away (its capture lost with no release) is cancelled as before', () => {
  const view = dragging();
  view.modes.setMode('lasso');
  view.down(1, 100, 100); view.move(1, 300, 120); view.move(1, 300, 300);
  view.lose(1);
  assert.equal(view.modes.interacting, false);
  assert.deepEqual(view.chosen, [], 'nothing selected'); assert.deepEqual(view.navigation, [false, true], 'the view is handed back');
  // A release after it changes nothing.
  view.up(1, 300, 300);
  assert.deepEqual(view.chosen, []);
});
