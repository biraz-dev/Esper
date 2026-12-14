import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { page, sphere, group, wasm, normalizeSDF } from './slice-kit.mjs';
import { own, sdfFieldAt, sdfFormParts, JUST_INSIDE } from './slice-search-kit.mjs';

// A Slice's other piece is cut from the same shape as the first, whatever the tool (the owner, 14 December: choice A of
// docs/slice-pieces-apart.md). The first piece is the form less what is inside the cutter; the other piece is the form
// kept inside a copy of that same cutter, standing in the same place: Intersect, with Hard edge ticked so that its face
// is as flat as the first's.
//
// A Line slice used to cut its other piece with a second box set against the first from the line's other side. Each box
// was worked out in its own frame, and they could disagree about the cut in the last bit: on the cut, inside the form,
// a sample could be in neither piece (the search counted 4,350 such samples in 6,400 scenes), and between the pieces
// there was then a sheet of nothing. One box cannot disagree with itself. And what lies beyond the box's reach is in
// the first piece alone: a Line slice no longer doubles a far shape of a shared group.
//
// In the Scene list the other side's cutter is named as a Circle's or a Poly's is: "Line cut 1 · keeps" (it was
// "Line cut 1 · other side" while it was a box of its own on the other side).
const named = (objects, name) => objects.find(object => object.name === name);
const placed = object => [object.position.toArray(), object.quaternion.toArray(), object.scale.toArray()];
const fieldOf = (objects, points) => sdfFieldAt(wasm, sdfFormParts(objects), objects)(points);
/** A ball of radius 1 at (`x`, 0.13, -0.07), sliced by a line drawn from `start` to `end` on the screen. */
function sliced(start, end, x = .21) {
  const ball = sphere(x, 'Ball'); ball.position.set(x, .13, -.07); ball.updateMatrixWorld();
  const objects = [ball], tools = page(objects);
  tools.selection.select([ball]);
  tools.cut(tools.pixel(...start), tools.pixel(...end));
  return { objects, tools, ball, other: named(objects, 'Ball · other side'), cutter: named(objects, 'Line cut 1'), twin: named(objects, 'Line cut 1 · keeps') };
}

test('a Line slice\'s other piece is cut by the same box in the same place, set to keep what is inside it, with Hard edge', () => {
  const { objects, ball, other, cutter, twin, tools } = sliced([.2, 2], [.35, -2]);
  assert.ok(other && cutter && twin, tools.reports.at(-1));
  assert.deepEqual(cutter.userData.sdf, normalizeSDF({ blend: 0, operation: 'subtract', hardCut: true, width: 2, height: 2, depth: 2 }));
  assert.deepEqual(twin.userData.sdf, normalizeSDF({ blend: 0, operation: 'intersect', hardCut: true, hardEdge: true, width: 2, height: 2, depth: 2 }));
  assert.deepEqual(placed(twin), placed(cutter), 'the same place, turn and size');
  assert.deepEqual(twin.userData.pivot, cutter.userData.pivot, 'its manipulator on the same cutting face');
  assert.equal(cutter.userData.parentId, ball.uuid); assert.equal(twin.userData.parentId, other.uuid);
  assert.equal(objects.length, 4);
});

test('a Circle slice and a Poly slice are made as before: the same shape, kept inside, with Hard edge', () => {
  for (const [draw, name] of [[tools => tools.circle(tools.pixel(0, 0), 40), 'Circle cut 1'], [tools => tools.polygon([tools.pixel(-.4, -.4), tools.pixel(.4, -.4), tools.pixel(0, .5)]), 'Polygon cut 1']]) {
    const ball = sphere(0, 'Ball'), objects = [ball], tools = page(objects);
    tools.selection.select([ball]); draw(tools);
    const cutter = named(objects, name), twin = named(objects, `${name} · keeps`);
    assert.ok(cutter && twin && named(objects, 'Ball · inside'), tools.reports.at(-1));
    assert.deepEqual(twin.userData.sdf, normalizeSDF({ ...cutter.userData.sdf, operation: 'intersect', hardEdge: true }));
    assert.deepEqual(placed(twin), placed(cutter));
  }
});

test('on a Line slice\'s cut no sample of the form is left in neither piece: lines drawn every way, the whole cut face sampled', () => {
  let onCut = 0, inside = 0, lost = 0, exact = 0;
  const said = [];
  // Lines upright, level, and at slopes that put the box askew to every axis, through a ball off the middle.
  for (const [start, end] of [[[.2, 2], [.35, -2]], [[-.6, 2], [.9, -2]], [[2, .4], [-2, -.3]], [[-2, 1.1], [2, -.8]], [[.5, 2], [.5, -2]], [[-.31, -2], [.44, 2]]]) {
    const { objects, cutter, tools } = sliced(start, end);
    assert.ok(cutter, tools.reports.at(-1));
    // The cutting face is the box's side at x = -1 in its own frame: a grid of points on it, as single-precision numbers.
    cutter.updateMatrixWorld();
    const points = [];
    for (let i = -60; i <= 60; i++) for (let j = -60; j <= 60; j++) points.push(...new THREE.Vector3(-1, i / 60 * .3, j / 60 * .3).applyMatrix4(cutter.matrixWorld).toArray().map(Math.fround));
    const at = Float32Array.from(points);
    // (The form: the ball as it was, alone.)
    const ball = sphere(0, 'Ball'); ball.position.set(.21, .13, -.07); ball.updateMatrixWorld();
    const form = fieldOf([ball], at), together = fieldOf(objects, at), box = own(cutter, at);
    for (let i = 0; i < form.length; i++) {
      if (!(form[i] < 0)) continue;
      inside++;
      if (Math.abs(box[i]) <= 1e-5) onCut++;
      if (box[i] === 0) { exact++; if (together[i] !== JUST_INSIDE && said.length < 6) said.push(`a sample exactly on the cut reads ${together[i]} together`); }
      if (!(together[i] < 0)) { lost++; if (said.length < 6) said.push(`a sample on the cut inside the ball (${form[i]}) reads ${together[i]} together, the box ${box[i]}`); }
    }
  }
  assert.deepEqual(said, [], `${lost} of ${inside} samples inside the form are in neither piece`);
  // (The grid lies on the cut, and some of it exactly: the test means something.)
  assert.ok(inside >= 10000 && onCut === inside && exact >= 100, `${inside} samples inside the form, ${onCut} on the cut, ${exact} exactly`);
});

test('a far shape of a shared group, beyond the box\'s reach, stays in the first piece alone: a Line slice doubles nothing', () => {
  // Three balls in a group: two side by side, the third far off on the side the line keeps. The line is drawn across
  // the two; the cutter goes into the group they share, and its box is sized for what the line reaches.
  for (const side of [-1, 1]) {
    const left = sphere(-.6, 'Left'), right = sphere(.6, 'Right'), far = sphere(0, 'Far'); far.position.set(0, side * 60, 0); far.updateMatrixWorld();
    const set = group('Set', [left, right, far]), objects = [set, left, right, far], tools = page(objects);
    tools.selection.select([left, right]);
    // Level through both balls, from left to right or back, so that the far ball is on the side that is kept.
    tools.cut(tools.pixel(side * 3, .1), tools.pixel(-side * 3, .1));
    const other = named(objects, 'Set · other side'), cutter = named(objects, 'Line cut 1');
    assert.ok(other && cutter, tools.reports.at(-1));
    assert.equal(cutter.userData.parentId, set.uuid, 'the cutter is in the group the three share');
    // Samples in the far ball.
    const points = [];
    for (let i = 0; i < 200; i++) points.push(Math.fround(Math.sin(i) * .5), Math.fround(side * 60 + Math.cos(i * 1.7) * .5), Math.fround(Math.sin(i * 2.3) * .5));
    const at = Float32Array.from(points), box = own(cutter, at);
    assert.ok(box.every(value => value > 0), 'the box does not reach the far ball');
    const branch = root => objects.filter(object => { for (let node = object; node; node = objects.find(parent => parent.uuid === node.userData.parentId)) if (node === root) return true; return false; });
    const first = fieldOf(branch(set), at), second = fieldOf(branch(other), at);
    assert.ok(first.every(value => value < 0), 'the far ball is in the first piece');
    assert.ok(second.every(value => !(value < 0)), `the far ball is not in the other piece too (${second.filter(value => value < 0).length} of 200 samples are)`);
  }
});
