import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { DEFAULT_RADIAL, normalizeRadial, radialGeometry, radialVertexBudgetExceeded, RADIAL_VERTEX_LIMIT } = await load('radial');
const close = (a, b, epsilon = 1e-5) => assert(Math.abs(a - b) < epsilon, `${a} != ${b}`);
const vectorClose = (a, b, epsilon = 1e-5) => assert(a.distanceTo(b) < epsilon, `${a.toArray()} != ${b.toArray()}`);

test('radial options normalize counts and finite nonnegative radii', () => {
  assert.deepEqual(normalizeRadial(), DEFAULT_RADIAL);
  assert.deepEqual(normalizeRadial({ count: 3.7, radius: 0 }), { count: 4, radius: 0 });
  assert.deepEqual(normalizeRadial({ count: -1, radius: -2 }), { count: 2, radius: 0 });
  assert.deepEqual(normalizeRadial({ count: 500, radius: 1e6 }), { count: 64, radius: 10_000 });
  assert.deepEqual(normalizeRadial({ count: NaN, radius: Infinity }), DEFAULT_RADIAL);
});

test('radial copies occupy an evenly spaced XZ ring with the requested radius', () => {
  const source = new THREE.BoxGeometry(.2, .4, .6);
  const output = radialGeometry(source, new THREE.Matrix4(), new THREE.Matrix4(), { count: 8, radius: 2 });
  const positions = output.getAttribute('position'), normals = output.getAttribute('normal');
  assert.equal(positions.count, source.getAttribute('position').count * 8);
  assert.equal(output.index.count, source.index.count * 8);
  for (let copy = 0; copy < 8; copy++) {
    const transform = new THREE.Matrix4().makeRotationY(copy * Math.PI / 4)
      .multiply(new THREE.Matrix4().makeTranslation(2, 0, 0));
    for (let i = 0; i < source.index.count; i++) {
      const index = source.index.getX(i);
      const expected = new THREE.Vector3().fromBufferAttribute(source.getAttribute('position'), index).applyMatrix4(transform);
      vectorClose(new THREE.Vector3().fromBufferAttribute(positions, output.index.getX(copy * source.index.count + i)), expected);
      close(new THREE.Vector3().fromBufferAttribute(normals, output.index.getX(copy * source.index.count + i)).length(), 1);
    }
  }
});

test('radius offset retains child pose and radius zero rotates its existing offset', () => {
  const source = new THREE.BoxGeometry(.2, .4, .6);
  const model = new THREE.Matrix4().makeTranslation(3, 1, 0);
  for (const radius of [0, 2]) {
    const output = radialGeometry(source, model, new THREE.Matrix4(), { count: 4, radius });
    const positions = output.getAttribute('position');
    for (let copy = 0; copy < 4; copy++) {
      const center = new THREE.Vector3();
      for (let i = 0; i < source.index.count; i++) center.add(new THREE.Vector3().fromBufferAttribute(positions, output.index.getX(copy * source.index.count + i)).applyMatrix4(model));
      center.divideScalar(source.index.count);
      vectorClose(center, new THREE.Vector3(3 + radius, 1, 0).applyMatrix4(new THREE.Matrix4().makeRotationY(copy * Math.PI / 2)));
    }
  }
});

test('common affine parent motion preserves radial local geometry and smooth normals', () => {
  const source = new THREE.BoxGeometry(.5, .6, .7);
  const original = source.getAttribute('position').array.slice();
  const originalNormals = source.getAttribute('normal').array.slice();
  const model = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), new THREE.Quaternion().setFromEuler(new THREE.Euler(.2, .5, -.3)), new THREE.Vector3(2, .5, -1));
  const radial = new THREE.Matrix4().compose(new THREE.Vector3(2, 3, 4), new THREE.Quaternion().setFromEuler(new THREE.Euler(-.3, .4, .7)), new THREE.Vector3(1.3, .7, 1.1));
  const ancestor = new THREE.Matrix4().set(-.8, .4, 0, 3, 0, 2, .3, -4, 0, 0, .6, 1, 0, 0, 0, 1);
  const before = radialGeometry(source, model, radial, DEFAULT_RADIAL);
  const after = radialGeometry(source, ancestor.clone().multiply(model), ancestor.clone().multiply(radial), DEFAULT_RADIAL);
  for (const attribute of ['position', 'normal']) {
    const a = before.getAttribute(attribute), b = after.getAttribute(attribute);
    for (let i = 0; i < a.count; i++) vectorClose(new THREE.Vector3().fromBufferAttribute(a, i), new THREE.Vector3().fromBufferAttribute(b, i));
  }
  assert.deepEqual(source.getAttribute('position').array, original);
  assert.deepEqual(source.getAttribute('normal').array, originalNormals);
});

test('missing normals are generated; empty, singular, nonfinite and excessive arrays preserve their input', () => {
  const source = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  const output = radialGeometry(source, new THREE.Matrix4(), new THREE.Matrix4(), DEFAULT_RADIAL);
  assert.equal(output.getAttribute('normal').count, 3 * 8);
  assert(output.getAttribute('normal').array.every(Number.isFinite));
  const empty = new THREE.BufferGeometry();
  assert.equal(radialGeometry(empty, new THREE.Matrix4(), new THREE.Matrix4(), DEFAULT_RADIAL), empty);
  assert.equal(radialGeometry(source, new THREE.Matrix4().makeScale(0, 1, 1), new THREE.Matrix4(), DEFAULT_RADIAL), source);
  const invalid = new THREE.Matrix4(); invalid.elements[0] = NaN;
  assert.equal(radialGeometry(source, new THREE.Matrix4(), invalid, DEFAULT_RADIAL), source);
  const vertices = Math.ceil((RADIAL_VERTEX_LIMIT / 8 + 1) / 3) * 3;
  const huge = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3));
  assert(radialVertexBudgetExceeded(huge, DEFAULT_RADIAL));
  assert.equal(radialGeometry(huge, new THREE.Matrix4(), new THREE.Matrix4(), DEFAULT_RADIAL), huge);
});
