import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { createGeometryResources } = await load('geometry-resources');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');

test('shared geometry is released only after its last live object, while immutable arrays remain available', () => {
  const geometry = new THREE.BoxGeometry(), positions = geometry.getAttribute('position').array.slice();
  const a = new THREE.Mesh(geometry), b = new THREE.Mesh(geometry), resources = createGeometryResources();
  let releases = 0; geometry.addEventListener('dispose', () => releases++);
  resources.sync([a, b]); resources.sync([b]); assert.equal(releases, 0);
  resources.sync([]); assert.equal(releases, 1);
  assert.deepEqual(geometry.getAttribute('position').array, positions);
  resources.sync([a]); resources.dispose(); assert.equal(releases, 2);
});

test('scene snapshots preserve editable sources, parent links, reflection and exact affine matrices', () => {
  const parent = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshMatcapMaterial());
  parent.userData = { kind: 'cube', shading: 'gold' };
  const child = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  child.userData = { kind: 'sdf-sphere', shading: 'white', parentId: parent.uuid, sdf: { blend: .3, operation: 'subtract' } };
  child.matrixAutoUpdate = false; child.matrix.set(-1, .4, 0, 3, 0, 2, 0, 4, 0, 0, 1, 5, 0, 0, 0, 1);
  child.matrix.decompose(child.position, child.quaternion, child.scale);
  const rows = captureSceneObjects([parent, child]), restored = restoreSceneObject(rows[1], child.material.clone());
  assert.equal(restored.geometry, child.geometry); assert.equal(restored.userData.parentId, parent.uuid);
  assert(restored.matrix.equals(child.matrix)); assert.equal(restored.matrixAutoUpdate, false);
  restored.userData.sdf.blend = 10; assert.equal(rows[1].sdf.blend, .3);
});
