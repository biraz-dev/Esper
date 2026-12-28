import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Soft selection's Strength (src/soft-strength.ts). Its flow on a Cage is in cage-handles.test.mjs; through the page,
// with the gizmo, a dragged handle, B and the boxes, in scripts/browser/soft-spot.spec.mjs.
const { shareOfChange, setSoftStrength, softStrength, softStrengthDragged, softDragWay, strengthSaid, strengthLook } = await load('soft-strength');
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

test('the strength: whole percents from 1 to 100; a drag up raises it and sideways is the reach\'s; said only below the whole', () => {
  assert.equal(softStrength(), 1); assert.equal(strengthSaid(), ''); assert.equal(strengthLook(), 1);
  assert.equal(setSoftStrength(.254), true); assert.equal(softStrength(), .25); assert.equal(setSoftStrength(.25), false); assert.equal(strengthSaid(), ' · Strength 25%');
  setSoftStrength(0); assert.equal(softStrength(), .01); setSoftStrength(7); assert.equal(softStrength(), 1); setSoftStrength(NaN); assert.equal(softStrength(), 1);
  assert.deepEqual([softStrengthDragged(1, -100), softStrengthDragged(.5, 20), softStrengthDragged(.5, 900), softStrengthDragged(.5, -900)], [.5, .6, 1, .01]);
  assert.deepEqual([softDragWay(3, -3), softDragWay(-9, 4), softDragWay(4, -9)], [null, 'reach', 'strength']);
});
