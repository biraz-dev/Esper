import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { DEFAULT_FIELD, normalizeField, patchField, fieldWeight, fieldGeometry } = await load('field');
const close = (a, b, epsilon = 1e-6) => assert(Math.abs(a - b) < epsilon, `${a} != ${b}`);
const vecClose = (a, b, epsilon = 1e-6) => assert(a.distanceTo(b) < epsilon, `${a.toArray()} != ${b.toArray()}`);
function geometry(points, normal = [0, 0, 1]) {
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute(Array.from({ length: points.length / 3 }, () => normal).flat(), 3));
}

test('field quintic falloff is full at center, half at half-radius, and smoothly zero at boundary', () => {
  assert.equal(fieldWeight(0, 2), 1); close(fieldWeight(1, 2), .5);
  assert.equal(fieldWeight(2, 2), 0); assert.equal(fieldWeight(3, 2), 0);
  assert.equal(fieldWeight(Infinity, 2), 0); assert.equal(fieldWeight(0, 0), 0);
  const epsilon = 1e-4;
  assert((1 - fieldWeight(epsilon, 1)) / epsilon < 1e-5);
  assert(fieldWeight(1 - epsilon, 1) / epsilon < 1e-5);
});

test('translation is full at center, attenuated at known radius, zero outside, and source immutable', () => {
  const source = geometry([0, 0, 0, .5, 0, 0, 1, 0, 0, 2, 0, 0]);
  const originals = source.getAttribute('position').array.slice();
  const parameters = normalizeField({ radius: 1, translation: [0, 2, 0] });
  const result = fieldGeometry(source, new THREE.Matrix4(), parameters);
  const p = result.getAttribute('position');
  close(p.getY(0), 2); close(p.getY(1), 1); close(p.getY(2), 0); close(p.getY(3), 0);
  assert.deepEqual(source.getAttribute('position').array, originals);
  assert.notEqual(result, source);
  assert.equal(fieldGeometry(source, new THREE.Matrix4(), DEFAULT_FIELD), source);
  assert.equal(fieldGeometry(source, new THREE.Matrix4(), { ...parameters, strength: 0 }), source);
  const outside = geometry([2, 0, 0, 3, 0, 0, 2, 1, 0]);
  assert.equal(fieldGeometry(outside, new THREE.Matrix4(), parameters), outside);
});

test('rotation, scale, and strength evaluate one weighted endpoint about the field origin', () => {
  const source = geometry([.5, 0, 0, 0, .5, 0, 0, 0, .5]);
  const parameters = normalizeField({ radius: 1, translation: [1, 2, 3], rotation: [0, 0, 90], scale: [2, .5, 1], strength: .8 });
  const transform = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2)), new THREE.Vector3(2, .5, 1));
  const result = fieldGeometry(source, new THREE.Matrix4(), parameters);
  for (let i = 0; i < 3; i++) {
    const original = new THREE.Vector3().fromBufferAttribute(source.getAttribute('position'), i);
    const expected = original.clone().lerp(original.clone().applyMatrix4(transform), .4);
    vecClose(new THREE.Vector3().fromBufferAttribute(result.getAttribute('position'), i), expected);
  }
});

test('field normals follow the analytic Jacobian measured by numerical surface tangents', () => {
  const center = new THREE.Vector3(.2, .3, .1), tangentA = new THREE.Vector3(1, 0, 0), tangentB = new THREE.Vector3(0, 1, 0);
  const source = geometry([...center.toArray(), ...center.clone().addScaledVector(tangentA, 1e-4).toArray(), ...center.clone().addScaledVector(tangentB, 1e-4).toArray()]);
  const parameters = normalizeField({ radius: 1.5, translation: [.2, -.3, .4], rotation: [10, -15, 20], scale: [1.3, .7, 1.1] });
  const result = fieldGeometry(source, new THREE.Matrix4(), parameters), p = result.getAttribute('position');
  const a = new THREE.Vector3().fromBufferAttribute(p, 1).sub(new THREE.Vector3().fromBufferAttribute(p, 0));
  const b = new THREE.Vector3().fromBufferAttribute(p, 2).sub(new THREE.Vector3().fromBufferAttribute(p, 0));
  const expected = a.cross(b).normalize(), actual = new THREE.Vector3().fromBufferAttribute(result.getAttribute('normal'), 0);
  assert(expected.dot(actual) > .9999, `${expected.toArray()} != ${actual.toArray()}`);
});

test('full mirrored/sheared frame maps displacement correctly without changing model pose', () => {
  const frame = new THREE.Matrix4().set(-1.2, .3, 0, .2, 0, .8, .2, -.1, 0, 0, 1.1, .1, 0, 0, 0, 1);
  const inverse = frame.clone().invert();
  const localPoints = [new THREE.Vector3(), new THREE.Vector3(.3, 0, 0), new THREE.Vector3(0, .4, 0)];
  const source = geometry(localPoints.flatMap(point => point.clone().applyMatrix4(inverse).toArray()));
  const copy = frame.clone(), parameters = normalizeField({ radius: 1, translation: [.2, -.1, .3] });
  const result = fieldGeometry(source, frame, parameters);
  localPoints.forEach((point, i) => {
    const expected = point.clone().addScaledVector(new THREE.Vector3(.2, -.1, .3), fieldWeight(point.length(), 1)).applyMatrix4(inverse);
    vecClose(new THREE.Vector3().fromBufferAttribute(result.getAttribute('position'), i), expected);
  });
  assert(frame.equals(copy));
  assert(result.getAttribute('normal').array.every(Number.isFinite));
});

test('field parameters and degenerate transforms stay finite, independent, and safe', () => {
  const patched = patchField(normalizeField(), { tx: 2, ry: 45, sz: -1, radius: 3, strength: .4 });
  assert.deepEqual(patched.translation, [2, 0, 0]); assert.deepEqual(patched.rotation, [0, 45, 0]); assert.deepEqual(patched.scale, [1, 1, -1]);
  assert.equal(patched.radius, 3); assert.equal(patched.strength, .4); assert.deepEqual(DEFAULT_FIELD.translation, [0, 0, 0]);
  const invalid = normalizeField({ radius: NaN, strength: 2, translation: [Infinity, 1, NaN], scale: [1, 0, -1] });
  assert.equal(invalid.strength, 1); assert.deepEqual(invalid.translation, [0, 1, 0]);
  const source = geometry([0, 0, 0, .1, 0, 0, 0, .1, 0]);
  assert.equal(fieldGeometry(source, new THREE.Matrix4().makeScale(0, 1, 1), patched), source);
  const collapsed = fieldGeometry(source, new THREE.Matrix4(), normalizeField({ scale: [0, 0, 0] }));
  assert(collapsed.getAttribute('position').array.every(Number.isFinite)); assert(collapsed.getAttribute('normal').array.every(Number.isFinite));
  assert.equal(fieldGeometry(new THREE.BufferGeometry(), new THREE.Matrix4(), patched).getAttribute('position'), undefined);
});
