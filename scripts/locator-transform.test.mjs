import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { captureTransform, applyTransform, captureScaleGroup, applyScaleGroup } = await load('group-transform');
const { createLocatorGeometry, setupLocator, getLocatorDisplayScale } = await load('locator');
const { withDescendants, reparent } = await load('hierarchy');
const close = (actual, expected) => assert(actual.distanceTo(expected) < 1e-8, `${actual.toArray()} != ${expected.toArray()}`);
function locator() {
  const object = new THREE.Mesh(createLocatorGeometry());
  object.userData = { kind: 'null', displayScale: [2, 3, 4] };
  setupLocator(object);
  return object;
}
function matrix(object) { object.updateMatrix(); return object.matrix.clone(); }
function scaleAt(pivot, factors) {
  return new THREE.Matrix4().makeTranslation(...pivot.toArray())
    .multiply(new THREE.Matrix4().makeScale(...factors.toArray()))
    .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}

test('scaling a selected null changes only its display and never scales or moves its children', () => {
  const parent = locator(), child = new THREE.Mesh(new THREE.BoxGeometry());
  parent.position.set(2, 4, 6); child.position.set(5, 8, 10);
  const objects = [parent, child]; reparent([child], parent, objects);
  const parentMatrix = matrix(parent), childMatrix = matrix(child);
  const start = captureScaleGroup([parent], objects);
  for (const factor of [3, 4]) {
    const factors = new THREE.Vector3(factor, 1, 1);
    applyScaleGroup(start, scaleAt(parent.position, factors), factors);
    close(getLocatorDisplayScale(parent), new THREE.Vector3(2 * factor, 3, 4));
    close(parent.children[0].scale, getLocatorDisplayScale(parent));
    assert(matrix(parent).equals(parentMatrix)); assert(matrix(child).equals(childMatrix));
    close(parent.scale, new THREE.Vector3(1, 1, 1));
  }
});

test('explicitly selecting a model child of a null scales that model while the null remains display-only', () => {
  const parent = locator(), child = new THREE.Mesh(new THREE.BoxGeometry()), leaf = new THREE.Mesh(new THREE.BoxGeometry());
  const other = new THREE.Mesh(new THREE.BoxGeometry());
  parent.position.set(-2, 0, 0); child.position.set(2, 0, 0); leaf.position.set(3, 0, 0);
  const objects = [parent, child, leaf, other]; reparent([child], parent, objects); reparent([leaf], child, objects);
  const pivot = parent.position.clone().add(child.position).multiplyScalar(.5), factors = new THREE.Vector3(2, 1, 1);
  applyScaleGroup(captureScaleGroup([parent, child], objects), scaleAt(pivot, factors), factors);
  close(parent.position, new THREE.Vector3(-2, 0, 0)); close(parent.scale, new THREE.Vector3(1, 1, 1));
  close(getLocatorDisplayScale(parent), new THREE.Vector3(4, 3, 4));
  close(child.position, new THREE.Vector3(4, 0, 0)); close(leaf.position, new THREE.Vector3(6, 0, 0));
  close(child.scale, factors); close(leaf.scale, factors); close(other.scale, new THREE.Vector3(1, 1, 1));
});

test('a scaled model branch carries null pivots without geometric scale or changing their display', () => {
  const parent = new THREE.Mesh(new THREE.BoxGeometry()), child = locator(), leaf = new THREE.Mesh(new THREE.BoxGeometry());
  parent.position.set(1, 0, 0); child.position.set(2, 1, 3); child.rotation.set(.2, .4, .7); leaf.position.set(3, 2, 4);
  const objects = [parent, child, leaf]; reparent([child], parent, objects); reparent([leaf], child, objects);
  const start = captureScaleGroup([parent], objects), factors = new THREE.Vector3(3, .5, 2);
  const delta = scaleAt(parent.position, factors), expectedPosition = child.position.clone().applyMatrix4(delta);
  const positions = Array.from(leaf.geometry.getAttribute('position').array);
  applyScaleGroup(start, delta, factors);
  close(child.position, expectedPosition); close(child.scale, new THREE.Vector3(1, 1, 1));
  assert(Math.abs(child.quaternion.length() - 1) < 1e-10); assert.equal(child.matrixAutoUpdate, true);
  close(getLocatorDisplayScale(child), new THREE.Vector3(2, 3, 4));
  assert.deepEqual(Array.from(leaf.geometry.getAttribute('position').array), positions);
  const leafStart = start.transforms.find(value => value.mesh === leaf);
  leaf.updateMatrix();
  assert(leaf.matrix.elements.every((value, i) => Math.abs(value - delta.clone().multiply(leafStart.matrix).elements[i]) < 1e-8));
});

test('null translation and rotation carry descendants once while preserving display dimensions', () => {
  const parent = locator(), child = new THREE.Mesh(new THREE.BoxGeometry());
  parent.position.set(2, 1, 3); parent.rotation.set(.2, -.5, .7); child.position.set(5, -1, 4);
  const objects = [parent, child]; reparent([child], parent, objects);
  const starts = withDescendants([parent, child], objects).map(captureTransform);
  const delta = new THREE.Matrix4().makeTranslation(3, -4, 2).multiply(new THREE.Matrix4().makeRotationY(.8));
  for (const start of starts) applyTransform(start, delta);
  for (const start of starts) {
    start.mesh.updateMatrix(); const expected = delta.clone().multiply(start.matrix);
    assert(start.mesh.matrix.elements.every((value, i) => Math.abs(value - expected.elements[i]) < 1e-8));
  }
  close(parent.scale, new THREE.Vector3(1, 1, 1));
  close(getLocatorDisplayScale(parent), new THREE.Vector3(2, 3, 4));
});
