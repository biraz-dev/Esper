import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Soft selection's Strength (src/soft-strength.ts). Its flow on a Cage is in cage-handles.test.mjs; through the page,
// with the gizmo, a dragged handle, B and the boxes, in scripts/browser/soft-strength.spec.mjs.
const { shareOfMove, shareOfChange, setSoftStrength, softStrength, softStrengthDragged, softDragWay, strengthSaid, strengthLook } = await load('soft-strength');
const about = (at, matrix) => new THREE.Matrix4().makeTranslation(...at).multiply(matrix).multiply(new THREE.Matrix4().makeTranslation(...at.map(v => -v)));
const near = (one, other, by = 1e-9) => one.elements.forEach((value, i) => assert.ok(Math.abs(value - other.elements[i]) < by, `${one.elements}\nis not\n${other.elements}`));

test('a share of the hand\'s change: of a move its length, of a turn its angle about the same line, of a scale its growth about the same point; the whole is the change itself', () => {
  const move = new THREE.Matrix4().makeTranslation(10, -4, 2), at = [30, 5, -8], axis = new THREE.Vector3(1, 2, -1).normalize();
  assert.equal(shareOfChange(move, 1, {}), move);
  near(shareOfChange(move, .1, {}), new THREE.Matrix4().makeTranslation(1, -.4, .2));
  near(shareOfChange(about(at, new THREE.Matrix4().makeRotationAxis(axis, 1.2)), .25, {}), about(at, new THREE.Matrix4().makeRotationAxis(axis, .3)));
  near(shareOfChange(about(at, new THREE.Matrix4().makeScale(3, 1, .5)), .5, {}), about(at, new THREE.Matrix4().makeScale(2, 1, .75)));
  near(shareOfChange(new THREE.Matrix4(), .3, {}), new THREE.Matrix4());
});

test('a turn is followed past half a turn and past a whole one, and back to where it began', () => {
  const gesture = {}, at = [30, 5, -8], turn = angle => about(at, new THREE.Matrix4().makeRotationY(angle));
  let judged = 0;
  for (const angle of [...Array.from({ length: 40 }, (_, i) => i * .2), ...Array.from({ length: 40 }, (_, i) => 7.8 - i * .2), 0]) { near(shareOfChange(turn(angle), .1, gesture), turn(angle * .1), 1e-6); judged++; }
  assert.equal(judged, 81);
});

test('a turn of a tilted gizmo let go at a whole one is a whole one: no part of a turn about an axis that is only rounding', () => {
  // (Of 216 tilts; a limit of 1e-9 on what counts as no turn fails here.)
  let judged = 0;
  for (let k = 0; k < 216; k++) {
    const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler((k % 6) * .7 + .1, (Math.floor(k / 6) % 6) * .7 + .2, Math.floor(k / 36) * .7 + .3)), at = [12, 7, -31], gesture = {};
    const start = new THREE.Matrix4().compose(new THREE.Vector3(...at), tilt, new THREE.Vector3(1, 1, 1)), undo = start.clone().invert(), axis = new THREE.Vector3(0, 0, 1);
    const pose = angle => new THREE.Matrix4().compose(new THREE.Vector3(...at), new THREE.Quaternion().setFromAxisAngle(axis, angle).multiply(tilt), new THREE.Vector3(1, 1, 1)).multiply(undo);
    for (let step = 1; step <= 24; step++) {
      near(shareOfChange(pose(step * Math.PI / 12), .5, gesture), about(at, new THREE.Matrix4().makeRotationAxis(axis, step * Math.PI / 24)), 1e-4); judged++;
    }
  }
  assert.equal(judged, 216 * 24);
});

test('a move that turns as it goes (Surface snap, Align normal) goes its share straight, and turns its share about itself', () => {
  const size = new THREE.Vector3(1, 1, 1), from = new THREE.Matrix4().compose(new THREE.Vector3(5, 0, 0), new THREE.Quaternion(), size);
  const to = new THREE.Matrix4().compose(new THREE.Vector3(105, 0, 0), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), size);
  for (const share of [.1, .5, 1]) {
    const pose = shareOfMove(from, to, share).multiply(from), want = new THREE.Matrix4().compose(new THREE.Vector3(5 + 100 * share, 0, 0), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), share * Math.PI / 2), size);
    near(pose, want);
  }
});

test('the strength: whole percents from 1 to 100; a drag up raises it and sideways is the reach\'s; said only below the whole', () => {
  assert.equal(softStrength(), 1); assert.equal(strengthSaid(), ''); assert.equal(strengthLook(), 1);
  assert.equal(setSoftStrength(.254), true); assert.equal(softStrength(), .25); assert.equal(setSoftStrength(.25), false); assert.equal(strengthSaid(), ' · Strength 25%');
  setSoftStrength(0); assert.equal(softStrength(), .01); setSoftStrength(7); assert.equal(softStrength(), 1); setSoftStrength(NaN); assert.equal(softStrength(), 1);
  assert.deepEqual([softStrengthDragged(1, -100), softStrengthDragged(.5, 20), softStrengthDragged(.5, 900), softStrengthDragged(.5, -900)], [.5, .6, 1, .01]);
  assert.deepEqual([softDragWay(3, -3), softDragWay(-9, 4), softDragWay(4, -9)], [null, 'reach', 'strength']);
});
