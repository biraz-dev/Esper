import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { rotationSnapForRatio, dragScaleFactor, scaleOutward, SCALE_DOUBLING_PX, applyWeightedTransform, isComponent } = await load('transform-math');
const { captureTransform } = await load('group-transform');
const close = (a, b) => assert(a.distanceTo(b) < 1e-9, `${a.toArray()} != ${b.toArray()}`);

test('rotation dial has 1° inner, 15° outer, and fractional far bands', () => {
  assert.equal(rotationSnapForRatio(.5), Math.PI / 180);
  assert.equal(rotationSnapForRatio(1), Math.PI / 180);
  assert.equal(rotationSnapForRatio(1.1), Math.PI / 12);
  assert.equal(rotationSnapForRatio(1.65), Math.PI / 12);
  assert.equal(rotationSnapForRatio(1.7), null);
  assert.equal(rotationSnapForRatio(Infinity), null);
  assert.equal(rotationSnapForRatio(NaN), null);
});

test('scale handles grow with the pointer\'s travel outward: calm, symmetric, never mirrored', () => {
  // Outward is from the gizmo's centre through the grab, either side of it.
  assert.deepEqual(scaleOutward({ x: 100, y: 100 }, { x: 180, y: 100 }, 'X'), { x: 1, y: 0 });
  assert.deepEqual(scaleOutward({ x: 100, y: 100 }, { x: 100, y: 40 }, 'Y'), { x: 0, y: -1 });
  // The centre handle (and a grab on the centre) grows up and to the right.
  const diagonal = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
  assert.deepEqual(scaleOutward({ x: 100, y: 100 }, { x: 103, y: 100 }, 'XYZ'), diagonal);
  assert.deepEqual(scaleOutward({ x: 100, y: 100 }, { x: 104, y: 103 }, 'X'), diagonal);
  const right = { x: 1, y: 0 }, start = { x: 180, y: 100 };
  assert.equal(SCALE_DOUBLING_PX, 200);
  assert.equal(dragScaleFactor(start, { x: 380, y: 100 }, right), 2, 'doubling takes 200 px');
  assert.equal(dragScaleFactor(start, { x: -20, y: 100 }, right), .5, 'and halving the same back');
  assert.equal(dragScaleFactor(start, { x: 180, y: 160 }, right), 1, 'sideways travel does nothing');
  // One pixel is a third of a percent, wherever the handle was grabbed.
  assert(Math.abs(dragScaleFactor(start, { x: 181, y: 100 }, right) - 1.0035) < 1e-4);
  // Through the centre and beyond keeps shrinking: never negative, so no mirror.
  assert.equal(dragScaleFactor(start, { x: -2000, y: 100 }, right), .01);
  assert.equal(dragScaleFactor(start, { x: NaN, y: 100 }, right), 1);
});

test('paint falloff blends component world positions without changing ordinary object transforms', () => {
  for (const kind of ['latticePoint', 'cagePoint', 'curvePoint']) {
    const point = new THREE.Mesh(); point.userData[kind] = 0; point.userData.selectionWeight = .25;
    point.position.set(1, 2, 3);
    const start = captureTransform(point);
    const delta = new THREE.Matrix4().makeTranslation(4, -8, 2);
    assert(isComponent(point)); applyWeightedTransform(start, delta);
    close(point.position, new THREE.Vector3(2, 0, 3.5));
    applyWeightedTransform(start, delta);
    close(point.position, new THREE.Vector3(2, 0, 3.5)); // Absolute gesture snapshot, no accumulation.
  }
  const object = new THREE.Mesh(); object.userData.selectionWeight = .25;
  const start = captureTransform(object);
  applyWeightedTransform(start, new THREE.Matrix4().makeTranslation(4, 0, 0));
  close(object.position, new THREE.Vector3(4, 0, 0));
});

test('weighted rotation and scale interpolate from the original component, including zero weight', () => {
  const point = new THREE.Mesh(); point.userData.latticePoint = 2; point.position.set(2, 0, 0);
  const start = captureTransform(point);
  point.userData.selectionWeight = .5;
  applyWeightedTransform(start, new THREE.Matrix4().makeRotationZ(Math.PI / 2));
  close(point.position, new THREE.Vector3(1, 1, 0));
  applyWeightedTransform(start, new THREE.Matrix4().makeScale(3, 1, 1));
  close(point.position, new THREE.Vector3(4, 0, 0));
  point.userData.selectionWeight = 0;
  applyWeightedTransform(start, new THREE.Matrix4().makeScale(3, 3, 3));
  close(point.position, new THREE.Vector3(2, 0, 0));
});
