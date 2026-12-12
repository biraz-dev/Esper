import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { createLocatorGeometry, setupLocator, setLocatorDisplayScale, getLocatorDisplayScale, colorLocator } = await load('locator');

function locator() {
  const object = new THREE.Mesh(createLocatorGeometry());
  object.userData.kind = 'null';
  setupLocator(object);
  return object;
}

test('locator strokes remain selectable after rotation, display resizing, and camera zoom', () => {
  const object = locator();
  object.position.set(1, 2, 0); object.rotation.z = Math.PI / 4;
  setLocatorDisplayScale(object, new THREE.Vector3(3, .5, 1));
  const glyph = object.children[0]; glyph.updateWorldMatrix(true, false);
  const hitPoint = new THREE.Vector3(.35, 0, 0).applyMatrix4(glyph.matrixWorld);
  for (const distance of [5, 30]) for (const ortho of [false, true]) {
    const camera = ortho ? new THREE.OrthographicCamera(-3, 3, 3, -3, .01, 100)
      : new THREE.PerspectiveCamera(45, 1, .01, 100);
    camera.position.set(hitPoint.x, hitPoint.y, distance); camera.lookAt(hitPoint); camera.updateMatrixWorld();
    const pointer = hitPoint.clone().project(camera);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(pointer.x, pointer.y + 3 / 400), camera);
    assert.equal(raycaster.intersectObject(object, false)[0]?.object, object, 'three pixels from visible stroke hits');
    raycaster.setFromCamera(new THREE.Vector2(pointer.x, pointer.y + 20 / 400), camera);
    assert.equal(raycaster.intersectObject(object, false).length, 0, 'twenty pixels away misses');
  }
});

test('locator display survives a childless clipboard clone and provides framing bounds without surfaces', () => {
  const object = locator();
  setLocatorDisplayScale(object, new THREE.Vector3(4, 2, .5));
  const copy = object.clone(false); setupLocator(copy);
  assert.equal(copy.geometry.getAttribute('position').count, 0);
  assert.equal(copy.children.length, 1);
  assert.deepEqual(getLocatorDisplayScale(copy).toArray(), [4, 2, .5]);
  setLocatorDisplayScale(copy, new THREE.Vector3(2, 3, 4));
  assert.deepEqual(getLocatorDisplayScale(object).toArray(), [4, 2, .5]);
  assert.deepEqual(copy.scale.toArray(), [1, 1, 1]);
  const bounds = new THREE.Box3().setFromObject(copy);
  assert.deepEqual(bounds.getSize(new THREE.Vector3()).toArray(), [2, 3, 4]);
  const original = copy.children[0].material;
  colorLocator(copy, true); const selected = copy.children[0].material;
  colorLocator(copy, true, true); assert.notEqual(copy.children[0].material, selected);
  colorLocator(copy, false); assert.equal(copy.children[0].material, original);
});
