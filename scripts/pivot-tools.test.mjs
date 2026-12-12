import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { isComponent, applyWeightedTransform } = await load('transform-math');
const { captureTransform } = await load('group-transform');
const { withDescendants } = await load('hierarchy');

test('pivot edit targets move and rotate independently and remain cancelable components', () => {
  const model = new THREE.Mesh(new THREE.BoxGeometry());
  const child = new THREE.Mesh(new THREE.BoxGeometry());
  child.userData.parentId = model.uuid;
  model.position.set(2, 1, -3); child.position.set(4, 2, -3);
  const proxy = new THREE.Mesh(new THREE.BufferGeometry());
  proxy.userData.pivotOwner = model.uuid;
  proxy.position.copy(model.position);
  assert(isComponent(proxy));
  const group = withDescendants([proxy], [model, child]);
  assert.deepEqual(group, [proxy], 'a pivot owner is not a scene hierarchy link');
  const snapshot = captureTransform(proxy);
  const source = model.geometry.getAttribute('position').array.slice();
  const delta = new THREE.Matrix4().makeTranslation(1, 2, 3).multiply(new THREE.Matrix4().makeRotationZ(.4));
  applyWeightedTransform(snapshot, delta);
  assert(proxy.position.distanceTo(new THREE.Vector3(2, 1, -3).applyMatrix4(delta)) < 1e-8);
  assert(Math.abs(proxy.rotation.z - .4) < 1e-8);
  assert.deepEqual(model.position.toArray(), [2, 1, -3]);
  assert.deepEqual(child.position.toArray(), [4, 2, -3]);
  assert.deepEqual(model.geometry.getAttribute('position').array, source);
  applyWeightedTransform(snapshot, new THREE.Matrix4());
  assert(proxy.position.distanceTo(new THREE.Vector3(2, 1, -3)) < 1e-8);
  assert(Math.abs(proxy.rotation.z) < 1e-8);
});
