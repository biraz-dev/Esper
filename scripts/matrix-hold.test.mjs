import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// What is set on a form holds to the shape it was set on (src/matrix-hold.ts):
// moved, turned or scaled, the shape takes its pulls, paint and seams along.
const { carried } = await load('matrix-hold');
const { normalizePins, pullsKey } = await load('matrix-pins');

const identity = new THREE.Matrix4().toArray();
const near = (a, b, message) => { assert.equal(a.length, b.length, message); a.forEach((v, k) => assert(Math.abs(v - b[k]) < 1e-9, `${message ?? ''} ${a} against ${b}`)); };
const pins = () => ({ parting: [0, 0, 1],
  pieces: [{ direction: [1, 0, 0], anchor: [2, 0, 0], hold: { on: 'ball', at: identity } }, { direction: [0, 1, 0], anchor: [0, 5, 0] }],
  paint: [{ role: 2, radius: .5, points: [1, 0, 0, 1, 1, 0], hold: { on: 'ball', at: identity } }, { role: 0, radius: .5, points: [9, 9, 9], hold: { on: 'box', at: identity } }, { role: 0, radius: .25, points: [3, 3, 3] }],
  seams: [{ points: [0, 1, 0, 0, 2, 0], hold: { on: 'ball', at: identity } }] });

test('nothing moved: the same pins; a shape moved: what holds to it goes with it, and nothing else does', () => {
  const start = pins();
  assert.equal(carried(start, () => identity), start);
  // The ball moved 10 along x: its pull's arrow, its stroke and its seam move; the box's stroke, and what holds to nothing, stay.
  const moved = new THREE.Matrix4().makeTranslation(10, 0, 0).toArray();
  const after = carried(start, id => id === 'ball' ? moved : identity);
  near(after.pieces[0].anchor, [12, 0, 0]); near(after.pieces[0].direction, [1, 0, 0]);
  assert.deepEqual(after.pieces[1], start.pieces[1]);
  near(after.paint[0].points, [11, 0, 0, 11, 1, 0]);
  assert.equal(after.paint[0].radius, .5);
  assert.equal(after.paint[1], start.paint[1]);
  assert.equal(after.paint[2], start.paint[2]);
  near(after.seams[0].points, [10, 1, 0, 10, 2, 0]);
  assert.deepEqual(after.parting, [0, 0, 1]);
  // Each remembers where the shape stands now: asked again, nothing moves.
  near(after.paint[0].hold.at, moved);
  assert.equal(carried(after, id => id === 'ball' ? moved : identity), after);
  // The check's key follows the places, not the holds.
  assert.notEqual(pullsKey(after), pullsKey(start));
  assert.equal(pullsKey(start), pullsKey({ ...start, paint: start.paint.map(({ hold, ...stroke }) => stroke) }));
});

test('a shape turned and scaled turns its pull and scales its brush; one that is gone takes what was set on it with it', () => {
  const start = pins();
  // A quarter turn about z, twice the size, about the origin.
  const turned = new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(2, 2, 2)).toArray();
  const after = carried(start, id => id === 'ball' ? turned : identity);
  near(after.pieces[0].direction, [0, 1, 0]);
  near(after.pieces[0].anchor, [0, 4, 0]);
  near(after.paint[0].points, [0, 2, 0, -2, 2, 0]);
  near([after.paint[0].radius], [1]);
  near(after.seams[0].points, [-2, 0, 0, -4, 0, 0]);
  // From there, moved again: the move is from where it last stood, not from the start.
  const again = new THREE.Matrix4().makeTranslation(0, 0, 3).multiply(new THREE.Matrix4().fromArray(turned)).toArray();
  near(carried(after, id => id === 'ball' ? again : identity).pieces[0].anchor, [0, 4, 3]);
  // The box deleted: its stroke goes with it; the rest is as it was.
  const gone = carried(start, id => id === 'ball' ? identity : null);
  assert.equal(gone.paint.length, start.paint.length - 1);
  assert.equal(gone.paint[0], start.paint[0]);
  assert.deepEqual(gone.pieces, start.pieces);
  assert.equal(carried(gone, id => id === 'ball' ? identity : null), gone);
  // The ball deleted as well: its pull, with the paint for it, and its seam go too. Nothing is left that held to either.
  const none = carried(start, () => null);
  assert.equal(none.pieces.some(pin => pin.hold), false);
  assert.equal((none.paint ?? []).some(stroke => stroke.hold), false);
  assert.equal((none.seams ?? []).some(seam => seam.hold), false);
  assert(none.pieces.length < start.pieces.length);
});

test('holds are read with the pins: a shape\'s id and its place, sixteen numbers', () => {
  const read = normalizePins({ pieces: [{ direction: [1, 0, 0], anchor: [0, 0, 0], hold: { on: 'a-1_B', at: identity } }, { direction: [1, 0, 0], anchor: [0, 0, 0], hold: { on: 'bad id!', at: identity } }],
    paint: [{ role: 2, radius: 1, points: [0, 0, 0], hold: { on: 'x', at: identity.slice(0, 15) } }, { role: 2, radius: 1, points: [0, 0, 0], hold: { on: 'x', at: identity } }],
    seams: [{ points: [0, 0, 0, 1, 0, 0], hold: { on: 'x', at: identity.map((v, k) => k === 3 ? NaN : v) } }, { points: [0, 0, 0, 1, 0, 0], hold: { on: 'y', at: identity } }] });
  assert.deepEqual(read.pieces.map(pin => pin.hold?.on), ['a-1_B', undefined]);
  assert.deepEqual(read.paint.map(stroke => stroke.hold?.on), [undefined, 'x']);
  assert.deepEqual(read.seams.map(seam => seam.hold?.on), [undefined, 'y']);
  assert.deepEqual(read.seams[1].hold.at, identity);
});

test('a shape squashed flat for a moment does not flatten what holds to it: it waits, and goes on when the shape has its sizes again', () => {
  const start = pins();
  const flat = new THREE.Matrix4().makeScale(1, 1, 0).toArray();
  // Flat: nothing is carried, and the holds are kept.
  assert.equal(carried(start, id => id === 'ball' ? flat : identity), start);
  // Back to its size, and moved: carried from where it stood before it was flat.
  const back = new THREE.Matrix4().makeTranslation(0, 0, 5).toArray();
  const after = carried(start, id => id === 'ball' ? back : identity);
  near(after.paint[0].points, [1, 0, 5, 1, 1, 5]);
  assert.equal(after.paint[0].radius, .5);
  near(after.pieces[0].direction, [1, 0, 0]);
  // Mirrored, and stretched unevenly: points follow; a pull keeps its length of one.
  const uneven = new THREE.Matrix4().makeScale(-2, 1, 3).toArray(), mirrored = carried(start, id => id === 'ball' ? uneven : identity);
  near(mirrored.paint[0].points, [-2, 0, 0, -2, 1, 0]);
  near(mirrored.pieces[0].direction, [-1, 0, 0]);
  assert(mirrored.paint[0].radius > 0);
});

test('the pulls that go with their shapes are told, by the parts they played: those after them move down one', () => {
  const start = { pieces: [{ direction: [0, 1, 0], anchor: [1, 0, 0] }, { direction: [1, 0, 0], anchor: [2, 0, 0], hold: { on: 'ball', at: identity } }, { direction: [0, 0, 1], anchor: [3, 0, 0] }],
    paint: [{ role: 4, radius: .5, points: [3, 0, 0] }] };
  const gone = [], after = carried(start, id => id === 'ball' ? null : identity, gone);
  assert.deepEqual(gone, [3]);
  assert.deepEqual(after.pieces.map(pin => pin.anchor), [[1, 0, 0], [3, 0, 0]]);
  assert.equal(after.paint[0].role, 3);
  // Moved, not gone: none told.
  const moved = [], shifted = carried(start, () => new THREE.Matrix4().makeTranslation(0, 1, 0).toArray(), moved);
  assert.deepEqual(moved, []); assert.equal(shifted.pieces.length, 3);
});
