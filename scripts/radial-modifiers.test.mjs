import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { createModifiers, sourceGeometry } = await load('modifiers');
const { reparent, withDescendants } = await load('hierarchy');
const { captureTransform, applyTransform } = await load('group-transform');
const { DEFAULT_RADIAL, radialGeometry } = await load('radial');
const { symmetryGeometry } = await load('modifier-math');
function helper(kind) {
  const object = new THREE.Mesh(new THREE.BufferGeometry());
  object.userData = { kind };
  if (kind === 'radial') object.userData.radial = { ...DEFAULT_RADIAL };
  return object;
}
function compareGeometry(a, b) {
  for (const key of ['position', 'normal']) {
    const first = a.getAttribute(key), second = b.getAttribute(key);
    const corners = a.index?.count ?? first.count;
    assert.equal(corners, b.index?.count ?? second.count);
    for (let i = 0; i < corners; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(first, a.index?.getX(i) ?? i);
      const q = new THREE.Vector3().fromBufferAttribute(second, b.index?.getX(i) ?? i);
      assert(p.distanceTo(q) < 1e-5, `${key} at ${i}: ${p.toArray()} != ${q.toArray()}`);
    }
  }
}

test('radial affects all descendant model branches, caches idle results, and restores detached/deleted branches', () => {
  const radial = helper('radial'), branch = helper('null');
  const a = new THREE.Mesh(new THREE.BoxGeometry(.4, .5, .6)), b = new THREE.Mesh(new THREE.BoxGeometry(.2, .3, .4));
  const outside = new THREE.Mesh(new THREE.BoxGeometry());
  const objects = [radial, branch, a, b, outside], originals = [a.geometry, b.geometry, outside.geometry];
  reparent([a, branch], radial, objects); reparent([b], branch, objects);
  const system = createModifiers(objects); system.update();
  for (const [i, mesh] of [a, b].entries()) {
    assert.equal(mesh.geometry.index.count, originals[i].index.count * 8);
    assert.equal(sourceGeometry(mesh), originals[i]);
  }
  assert.equal(outside.geometry, originals[2]);
  const cached = a.geometry; system.update(); assert.equal(a.geometry, cached);
  reparent([branch], null, objects); system.update();
  assert.equal(b.geometry, originals[1]); assert.equal(a.geometry, cached);
  reparent([branch], radial, objects); system.update();
  assert.equal(b.geometry.index.count, originals[1].index.count * 8);
  reparent([a, branch], null, objects); objects.splice(objects.indexOf(radial), 1); system.update();
  assert.equal(a.geometry, originals[0]); assert.equal(b.geometry, originals[1]);
  assert.equal(outside.geometry, originals[2]);
});

test('radial count/radius and source primitive changes invalidate evaluated geometry without baking copies', () => {
  const radial = helper('radial'), mesh = new THREE.Mesh(new THREE.BoxGeometry(.4, .5, .6));
  const source = mesh.geometry, original = source.getAttribute('position').array.slice();
  const objects = [radial, mesh], system = createModifiers(objects);
  reparent([mesh], radial, objects); system.update(); const before = mesh.geometry;
  radial.userData.radial = { count: 3, radius: 4 }; system.update();
  assert.notEqual(mesh.geometry, before);
  assert.equal(mesh.geometry.index.count, source.index.count * 3);
  compareGeometry(mesh.geometry, radialGeometry(source, mesh.matrixWorld, radial.matrixWorld, radial.userData.radial));
  assert.deepEqual(source.getAttribute('position').array, original);
  const edited = new THREE.BoxGeometry(.8, .2, .3); mesh.geometry = edited; system.update();
  assert.equal(sourceGeometry(mesh), edited);
  assert.equal(mesh.geometry.index.count, edited.index.count * 3);
  reparent([mesh], null, objects); system.update(); assert.equal(mesh.geometry, edited);
});

test('nested symmetry evaluates before its radial ancestor and common affine motion preserves local results', () => {
  const holder = helper('null'), radial = helper('radial'), symmetry = helper('symmetry');
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(.4, .5, .6));
  mesh.position.set(.2, .1, -.1); mesh.rotation.set(.2, -.3, .4); mesh.scale.set(-1, .7, 1.4);
  radial.position.set(-.3, .2, .4); radial.rotation.set(.2, .4, -.3);
  symmetry.position.set(.1, 0, 0); symmetry.rotation.z = .15;
  const source = mesh.geometry, originals = source.getAttribute('position').array.slice();
  const objects = [holder, radial, symmetry, mesh];
  reparent([radial], holder, objects); reparent([symmetry], radial, objects); reparent([mesh], symmetry, objects);
  const system = createModifiers(objects); system.update();
  const frame = symmetry.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
  const symmetric = symmetryGeometry(source, frame);
  const expected = radialGeometry(symmetric, mesh.matrixWorld, radial.matrixWorld, radial.userData.radial);
  compareGeometry(mesh.geometry, expected);
  const before = mesh.geometry.clone();
  const delta = new THREE.Matrix4().set(-.8, .4, 0, 3, 0, 2, .3, -4, 0, 0, .6, 1, 0, 0, 0, 1);
  for (const start of withDescendants([holder], objects).map(captureTransform)) applyTransform(start, delta);
  system.update(); compareGeometry(mesh.geometry, before);
  assert.deepEqual(source.getAttribute('position').array, originals);
  reparent([mesh], null, objects); system.update(); assert.equal(mesh.geometry, source);
});
