import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Soft selection on a Cage (src/cage-soft.ts, docs/soft-selection.md): the weight a point near what is chosen moves
// by, and the Inspector's row. Its flow on the page (B, the reach dragged, a drag that carries points along, Undo) is
// in scripts/cage-handles.test.mjs.
//
// Wrong versions each seen failing here (27 December): a curve that is not 1 at what is chosen or not 0 at the reach,
// or that rises on the way out; Sharp and Dome taken for each other; a distance to the line through a stretch and not
// to the stretch; a face with no diagonals; a chosen or a pinned point carried along; a weight below the least kept;
// the weakest stretch's weight taken where a stronger is as near; a reach that can be dragged to nothing; a row that
// writes over a reach being typed, or that switches soft selection off when a reach is typed.

const { SOFT_CURVES, SOFT_LEAST_WEIGHT, SOFT_REACH_LEAST, softWeight, distanceToStretch, softCore, softPoints, softReach, softReachDragged } = await load('cage-soft');

test('every curve is 1 at what is chosen, 0 from the reach on, and never rises on the way out; each has its own shape', () => {
  for (const curve of SOFT_CURVES) {
    assert.equal(softWeight(0, 10, curve), 1, curve);
    assert.equal(softWeight(-1, 10, curve), 1, curve);
    assert.equal(softWeight(10, 10, curve), 0, curve);
    assert.equal(softWeight(25, 10, curve), 0, curve);
    let last = 1;
    for (let d = 0; d <= 10; d += .25) { const w = softWeight(d, 10, curve); assert.ok(w <= last + 1e-12 && w >= 0 && w <= 1, `${curve} at ${d}: ${w}`); last = w; }
  }
  // Half way out: Dome carries most, Smooth and Linear half, Sharp a quarter.
  assert.deepEqual(SOFT_CURVES.map(curve => Number(softWeight(5, 10, curve).toFixed(4))), [.5, .5, .25, .866]);
  // Smooth is level at both ends (the Field's own curve); Linear is not.
  assert.ok(1 - softWeight(.5, 10, 'smooth') < .002 && softWeight(9.5, 10, 'smooth') < .002);
  assert.ok(Math.abs(softWeight(.5, 10, 'linear') - .95) < 1e-12);
  // No reach, or a reach that is no number: only what is chosen.
  assert.deepEqual([softWeight(0, 0), softWeight(1, 0), softWeight(1, NaN), softWeight(NaN, 10)], [1, 0, 0, 0]);
});

test('the distance to a stretch is to the stretch itself, its ends included, and to a point where it has no length', () => {
  const a = [0, 0, 0], b = [10, 0, 0];
  assert.equal(distanceToStretch([5, 3, 0], a, b), 3);
  assert.equal(distanceToStretch([-4, 3, 0], a, b), 5, 'beyond its start: to the start');
  assert.equal(distanceToStretch([13, 0, 4], a, b), 5, 'beyond its end: to the end');
  assert.equal(distanceToStretch([3, 4, 0], a, a), 5, 'a point');
});

test('what is chosen, as stretches: a point by itself, an edge end to end, a face by its sides and both diagonals', () => {
  assert.deepEqual(softCore([[4]]), [{ a: 4, b: 4, weight: 1 }]);
  assert.deepEqual(softCore([[1, 2]], [.5]), [{ a: 1, b: 2, weight: .5 }]);
  const face = softCore([[0, 1, 2, 3]]).map(({ a, b }) => `${a}-${b}`);
  assert.deepEqual(face, ['0-1', '0-2', '0-3', '1-2', '1-3', '2-3']);
});

test('the points carried along: those within the reach, none chosen and none pinned, each by the most any stretch gives it', () => {
  // Six points in a row, 10 apart; one off the row.
  const places = [[0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0], [40, 0, 0], [50, 0, 0], [20, 5, 0]];
  const on = { on: true, reach: 25, curve: 'linear' };
  const from2 = softPoints(places, softCore([[2]]), new Set([2]), on);
  assert.deepEqual(from2.ids, [0, 1, 3, 4, 6]);
  assert.deepEqual(from2.weights.map(w => Number(w.toFixed(3))), [.2, .6, .6, .2, .8]);
  // Off, or nothing chosen: none.
  assert.deepEqual(softPoints(places, softCore([[2]]), new Set([2]), { ...on, on: false }), { ids: [], weights: [] });
  assert.deepEqual(softPoints(places, [], new Set(), on), { ids: [], weights: [] });
  // A pinned point stays; a point at the reach's very end, or with next to no weight, is left out.
  assert.deepEqual(softPoints(places, softCore([[2]]), new Set([2]), on, new Set([1, 6])).ids, [0, 3, 4]);
  assert.deepEqual(softPoints(places, softCore([[2]]), new Set([2]), { ...on, reach: 20 }).ids, [1, 3, 6]);
  assert.deepEqual(softPoints(places, softCore([[2]]), new Set([2]), { ...on, reach: 10 + 10 * SOFT_LEAST_WEIGHT / 2 }).ids, [6]);
  // An edge from 1 to 3: a point beside its middle is as near as the edge is, not as its ends are.
  const edge = softPoints(places, softCore([[1, 3]]), new Set([1, 3]), on);
  assert.deepEqual([edge.ids, edge.weights.map(w => Number(w.toFixed(3)))], [[0, 2, 4, 5, 6], [.6, 1, .6, .2, .8]]);
  // Two chosen points of unequal weight (Paint's): the point between them takes the more it can get.
  const two = softPoints(places, softCore([[0], [4]], [1, .5]), new Set([0, 4]), on);
  assert.deepEqual([two.ids, two.weights.map(w => Number(w.toFixed(3)))], [[1, 2, 3, 5, 6], [.6, .2, .3, .3, .175]]);
  // A place the surface does not have takes no part.
  const holed = [...places]; holed[1] = undefined;
  assert.deepEqual(softPoints(holed, softCore([[2]]), new Set([2]), on).ids, [0, 3, 4, 6]);
});

test('the reach dragged with B held grows and shrinks by what the hand travels, and never to nothing', () => {
  assert.equal(softReachDragged(20, 50, .2), 30);
  assert.equal(softReachDragged(20, -50, .2), 10);
  assert.equal(softReachDragged(20, -500, .2), SOFT_REACH_LEAST);
  assert.equal(softReachDragged(20, 50, NaN), 20);
  assert.deepEqual([softReach(0), softReach(NaN, 7), softReach(5)], [SOFT_REACH_LEAST, 7, 5]);
});

test('the Inspector\'s Soft row shows the settings, leaves a reach being typed alone, and passes each change on', async () => {
  const element = id => ({ id, hidden: false, title: '', value: '', checked: false, textContent: '', options: id === 'cage-soft-curve' ? [1] : undefined });
  const parts = Object.fromEntries(['cage-soft', 'cage-soft-on', 'cage-soft-reach', 'cage-soft-curve', 'cage-soft-count'].map(id => [`#${id}`, element(id)]));
  const root = { querySelector: selector => parts[selector], activeElement: null };
  const { createCageSoftView } = await load('cage-soft-view');
  const set = [], show = createCageSoftView(root, patch => set.push(patch));
  const row = parts['#cage-soft'], on = parts['#cage-soft-on'], reach = parts['#cage-soft-reach'], curve = parts['#cage-soft-curve'], count = parts['#cage-soft-count'];
  show(null);
  assert.equal(row.hidden, true);
  show({ on: false, reach: 0, curve: 'smooth', carried: 0 });
  assert.deepEqual([row.hidden, on.checked, reach.value, curve.value, count.textContent], [false, false, '', 'smooth', '']);
  show({ on: true, reach: 30.7123456, curve: 'sharp', carried: 12 });
  assert.deepEqual([on.checked, reach.value, curve.value, count.textContent], [true, '30.71', 'sharp', '12 more points']);
  show({ on: true, reach: 30, curve: 'sharp', carried: 1 });
  assert.equal(count.textContent, '1 more point');
  show({ on: true, reach: 30, curve: 'sharp', carried: 0 });
  assert.equal(count.textContent, 'none in reach');
  // A reach being typed is not written over.
  root.activeElement = reach; reach.value = '4';
  show({ on: true, reach: 30, curve: 'sharp', carried: 0 });
  assert.equal(reach.value, '4');
  root.activeElement = null;
  // The changes: the tick; a reach typed, which switches soft selection on; a reach that is none, ignored; the curve.
  on.checked = false; on.onchange();
  reach.value = '45'; reach.onchange();
  reach.value = '-3'; reach.onchange(); reach.value = 'x'; reach.onchange();
  curve.value = 'dome'; curve.onchange(); curve.value = 'wobbly'; curve.onchange();
  assert.deepEqual(set, [{ on: false }, { reach: 45, on: true }, { curve: 'dome' }]);
  // Without the row (a page that has none), nothing is shown and nothing breaks.
  createCageSoftView({ querySelector: () => null }, () => {})({ on: true, reach: 1, curve: 'smooth', carried: 0 });
});
