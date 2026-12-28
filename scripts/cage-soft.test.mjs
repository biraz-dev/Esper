import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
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
  const set = [], show = createCageSoftView(root, patch => set.push(patch), () => set.push('done'));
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
  // After the tick and the list the page is told it is done (it gives the focus back to the view, so that B works
  // at once); Enter in the reach's box likewise, and the browser then tells the change as the focus leaves.
  on.checked = false; on.onchange();
  reach.value = '45'; reach.onchange();
  reach.value = '-3'; reach.onchange(); reach.value = 'x'; reach.onchange();
  curve.value = 'dome'; curve.onchange(); curve.value = 'wobbly'; curve.onchange();
  let prevented = 0;
  reach.onkeydown({ key: 'Enter', preventDefault() { prevented++; } }); reach.onkeydown({ key: '4', preventDefault() { prevented++; } });
  assert.deepEqual([set, prevented], [[{ on: false }, 'done', { reach: 45, on: true }, { curve: 'dome' }, 'done', 'done', 'done'], 1]);
  // Without the row (a page that has none), nothing is shown and nothing breaks.
  createCageSoftView({ querySelector: () => null }, () => {})({ on: true, reach: 1, curve: 'smooth', carried: 0 });
});

test('a share of a turn: the same axis and centre, the angle times the weight, the distance from the axis kept; a scale or a move has no share', async () => {
  const { turnOf, turnShare, turnShareAbout, turnFollowed, turnMemory } = await load('turn-share');
  const axis = new THREE.Vector3(1, 2, -1).normalize(), angle = 2.2, centre = new THREE.Vector3(3, -4, 5);
  const linear = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationAxis(axis, angle));
  const read = turnOf(linear);
  assert.ok(read && read.axis.distanceTo(axis) < 1e-9 && Math.abs(read.angle - angle) < 1e-9);
  // (An angle past a half turn is read as the shorter way round the other way.)
  const long = turnOf(new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationAxis(axis, 4)));
  assert.ok(long.axis.distanceTo(axis.clone().negate()) < 1e-9 && Math.abs(long.angle - (2 * Math.PI - 4)) < 1e-9);
  const identity = new THREE.Matrix3(), scale = new THREE.Matrix3().set(2, 0, 0, 0, 2, 0, 0, 0, 2), mirror = new THREE.Matrix3().set(-1, 0, 0, 0, 1, 0, 0, 0, 1);
  assert.deepEqual([turnOf(identity), turnOf(scale), turnOf(mirror), turnShare(scale, .5)], [null, null, null, null]);
  const partOf = share => new THREE.Matrix4().setFromMatrix3(share);
  assert.ok(partOf(turnShare(linear, .25)).elements.every((value, i) => Math.abs(value - new THREE.Matrix4().makeRotationAxis(axis, angle / 4).elements[i]) < 1e-9));
  // About a centre, with a slide along the axis as well.
  const about = (turn, slide) => new THREE.Matrix4().makeTranslation(...centre.clone().addScaledVector(axis, slide).toArray()).multiply(new THREE.Matrix4().makeRotationAxis(axis, turn))
    .multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
  const point = new THREE.Vector3(7, 1, -2), fromAxis = at => at.clone().sub(centre).projectOnPlane(axis).length();
  for (const weight of [0, .3, .5, 1]) {
    const share = turnShareAbout(about(angle, 1.5), weight), moved = point.clone().applyMatrix4(share);
    assert.ok(moved.distanceTo(point.clone().applyMatrix4(about(angle * weight, 1.5 * weight))) < 1e-9, `at ${weight}`);
    assert.ok(Math.abs(fromAxis(moved) - fromAxis(point)) < 1e-9);
  }
  // (The straight way would have drawn it inward: this is what the share is for.)
  assert.ok(fromAxis(point.clone().lerp(point.clone().applyMatrix4(about(angle, 0)), .5)) < .6 * fromAxis(point));
  // A half turn (no cotangent to speak of) and a tiny one.
  for (const turn of [Math.PI, 1e-4]) assert.ok(point.clone().applyMatrix4(turnShareAbout(about(turn, 0), .5)).distanceTo(point.clone().applyMatrix4(about(turn / 2, 0))) < 1e-7, String(turn));
  assert.deepEqual([turnShareAbout(new THREE.Matrix4().makeTranslation(1, 2, 3), .5), turnShareAbout(new THREE.Matrix4().makeScale(2, 2, 2), .5)], [null, null]);
});

// A turn followed (GitHub's review of pull request #21: a share read from the matrix leapt across the axis past a half
// turn). Wrong versions each seen to fail here or in cage-handles.test.mjs's gizmo test: the handle's share, or the
// control point's, read without the gesture's memory; a whole turn taken for no turn; the other way round not seen;
// whole turns not counted; the centre forgotten at a whole turn; nothing remembered; no axis at a whole turn.
test('a gesture\'s turn is followed past a half turn and past whole ones, either way round: a carried point never leaps across the axis or snaps home', async () => {
  const { turnFollowed, turnShare, turnShareAbout, turnMemory } = await load('turn-share');
  const axis = new THREE.Vector3(2, -1, 3).normalize(), centre = new THREE.Vector3(-6, 2, 9), point = new THREE.Vector3(4, 4, -1);
  const matrix = turn => new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationAxis(axis, turn));
  const about = turn => new THREE.Matrix4().makeTranslation(centre.x, centre.y, centre.z).multiply(new THREE.Matrix4().makeRotationAxis(axis, turn)).multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
  for (const way of [1, -1]) {
    // The hand goes round by 25 degrees a frame, to two and a quarter turns, and back by 40 a frame to where it began.
    const step = 25 * Math.PI / 180, back = 40 * Math.PI / 180, turns = [];
    for (let turn = step; turn < 4.5 * Math.PI; turn += step) turns.push(way * turn);
    turns.push(way * 2 * Math.PI, way * 4 * Math.PI);   // (Whole turns exactly, where the matrix shows none.)
    turns.sort((a, b) => way * (a - b));
    for (let turn = turns.at(-1) - way * back; way * turn > 1e-6; turn -= way * back) turns.push(turn);
    turns.push(0);
    const gesture = {}, held = {}, memory = turnMemory(gesture);
    assert.equal(turnMemory(gesture), memory, 'one memory a gesture');
    let passedHalf = 0, whole = 0;
    for (const turn of turns) {
      const followed = turnFollowed(matrix(turn), memory);
      if (turn === 0) { assert.ok(followed && Math.abs(followed.angle) < 1e-9, 'back where it began: no turn left'); continue; }
      assert.ok(followed, `a turn at ${turn}`);
      // The same turn as the hand's: the same axis and angle, or both the other way round.
      const sign = Math.sign(followed.axis.dot(axis));
      assert.ok(Math.abs(followed.axis.dot(axis)) > 1 - 1e-9 && Math.abs(sign * followed.angle - turn) < 1e-7, `${turn}: followed as ${sign * followed.angle}`);
      // A point at 0.3 goes 0.3 of that angle about the same centre, wherever the hand has come to.
      const share = turnShareAbout(about(turn), .3, turnMemory(held));
      assert.ok(share, `a share at ${turn}`);
      assert.ok(point.clone().applyMatrix4(share).distanceTo(point.clone().applyMatrix4(about(.3 * turn))) < 1e-6, `${turn}: the point at 0.3 of it`);
      const linear = turnShare(matrix(turn), .3, turnMemory(held));
      assert.ok(new THREE.Matrix4().setFromMatrix3(linear).elements.every((value, i) => Math.abs(value - new THREE.Matrix4().makeRotationAxis(axis, .3 * turn).elements[i]) < 1e-7));
      if (Math.abs(turn) > Math.PI) passedHalf++;
      if (Math.abs(Math.abs(turn) / (2 * Math.PI) - Math.round(Math.abs(turn) / (2 * Math.PI))) < 1e-12) whole++;
    }
    assert.ok(passedHalf > 10 && whole >= 2, `${passedHalf} past a half turn, ${whole} whole turns`);
    // Back where it began, the share is none: the point stays (the page then takes the straight way, which is no way).
    assert.equal(turnShareAbout(about(0), .3, turnMemory(held)), null);
  }
  // Without a memory, as before: the shorter way round.
  assert.ok(Math.abs(turnFollowed(matrix(4)).angle - (2 * Math.PI - 4)) < 1e-9);
});

test('along the cage: a finger is walked up and not jumped across to the next; every weight is the curve at the shortest way over the faces', async () => {
  const { softAlong } = await load('cage-soft'), { cageLinks } = await load('cage-parts');
  const { hand } = await import('./cage-hand.mjs');
  const { record, at } = hand(5), links = cageLinks(record), tip = at.left.at(-1)[0], place = id => record.verts[id];
  const straight = softPoints(record.verts, softCore([[tip]]), new Set([tip]), { on: true, reach: 3, curve: 'linear' });
  assert.ok(at.right.at(-1).some(id => straight.ids.includes(id)), 'straight through space the other tip goes along');
  const along = softPoints(record.verts, softCore([[tip]]), new Set([tip]), { on: true, reach: 3, curve: 'linear', along: true }, new Set(), links);
  assert.ok(along.ids.length > 6); assert.ok(!at.right.flat().some(id => along.ids.includes(id)), 'and none of the other finger does along the form');
  // Held to every pair's shortest way, by Floyd's sums; from a face, from two weights, by each falloff.
  const n = record.verts.length, d = record.verts.map((_, i) => record.verts.map((_, j) => i === j ? 0 : links[i].includes(j) ? Math.hypot(...place(i).map((v, k) => v - place(j)[k])) : Infinity));
  for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) d[i][j] = Math.min(d[i][j], d[i][k] + d[k][j]);
  for (const curve of SOFT_CURVES) for (const reach of [.7, 3, 40]) for (const seeds of [[[tip, 1]], [[tip, 1], [at.right[2][1], .5]]]) {
    const got = softAlong(record.verts, links, seeds.map(([id, weight]) => ({ a: place(id), b: place(id), weight })), reach, curve);
    got.forEach((weight, id) => assert.ok(Math.abs(weight - Math.max(...seeds.map(([seed, whole]) => whole * softWeight(d[seed][id], reach, curve)))) < 1e-9, `${curve} ${reach} ${id}`));
  }
  assert.equal(softAlong(record.verts, links, [], 3, 'smooth').some(weight => weight), false);
  // Fingers that touch: a point of the other that stands at the same place begins nothing.
  const { record: shut, at: their } = hand(5, 0), end = their.left.at(-1)[1], twin = their.right.at(-1)[0], place_ = shut.verts[end];
  assert.deepEqual(place_, shut.verts[twin]);
  for (const id of [end, twin]) { const got = softAlong(shut.verts, cageLinks(shut), [{ a: place_, b: place_, weight: 1, ends: [id, id] }], 2, 'smooth'); assert.deepEqual([got[end], got[twin]], id === end ? [1, 0] : [0, 1]); }
});
