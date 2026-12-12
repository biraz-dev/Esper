import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { scaleMagnitude } = await load('scale-math');
const { applyTransform, captureTransform } = await load('group-transform');
const { applyChannels, channelValues } = await load('channel-math');

test('uniform size is finite for mirrors, collapsed axes and mixed scales', () => {
  for (const axes of [[-1, 1, 1], [0, 1, 1], [0, 0, 0], [-2, 0, 8], [1e-100, 1e100, 1]]) {
    const size = scaleMagnitude(new THREE.Vector3(...axes));
    assert(size > 0 && Number.isFinite(size));
  }
  assert.equal(scaleMagnitude(new THREE.Vector3(-2, 2, 2)), 2);
});

test('finite uniform scaling preserves reflection and zero axes without corrupting transforms', () => {
  for (const axes of [[-1, 1, 1], [0, 1, 1], [0, -2, 1], [0, 0, 0]]) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry()); mesh.scale.set(...axes); mesh.rotation.set(.3, .4, .5);
    const start = captureTransform(mesh), factor = 2 / scaleMagnitude(mesh.scale);
    const delta = new THREE.Matrix4().makeScale(factor, factor, factor);
    applyTransform(start, delta); mesh.updateWorldMatrix(true, false);
    assert([...mesh.matrix.elements, ...mesh.scale.toArray(), ...mesh.quaternion.toArray()].every(Number.isFinite));
    const expected = delta.clone().multiply(start.matrix);
    mesh.matrix.elements.forEach((value, i) => assert(Math.abs(value - expected.elements[i]) < 1e-10));
  }
});

test('singular objects retain finite channels while moving and rotating, and reject invalid deltas', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry()); mesh.scale.set(0, -2, 1);
  const start = captureTransform(mesh), delta = new THREE.Matrix4().makeRotationZ(.7).setPosition(1, 2, 3);
  applyTransform(start, delta); const actual = mesh.matrix.toArray();
  assert([...actual, ...mesh.quaternion.toArray()].every(Number.isFinite));
  const invalid = new THREE.Matrix4().makeScale(Infinity, 1, 1); applyTransform(captureTransform(mesh), invalid);
  assert.deepEqual(mesh.matrix.toArray(), actual);
});

test('a mirrored object can collapse, scale, then restore an axis through Channels', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry()); mesh.userData.kind = 'cube';
  applyChannels([mesh], [mesh], { sx: -1 });
  applyChannels([mesh], [mesh], { sx: 0 });
  assert.equal(Math.abs(channelValues(mesh).sx), 0);
  applyTransform(captureTransform(mesh), new THREE.Matrix4().makeScale(1.5, 1.5, 1.5));
  assert.equal(Math.abs(channelValues(mesh).sx), 0);
  applyChannels([mesh], [mesh], { sx: 1 });
  assert(Math.abs(mesh.matrix.determinant()) > 1);
  assert.equal(channelValues(mesh).sx, 1);
});
