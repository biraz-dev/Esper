import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import * as THREE from 'three';

const source = await readFile(new URL('../src/affine-bounds.ts', import.meta.url), 'utf8');
const threeUrl = new URL('../node_modules/three/build/three.module.js', import.meta.url).href;
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  .replace(/from ['"]three['"]/, `from '${threeUrl}'`);
const { configureAffineBounds } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

function shearedMesh(geometry = new THREE.SphereGeometry(1, 64, 32)) {
  const mesh = new THREE.Mesh(geometry);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.set(1, 1.5, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  mesh.updateMatrixWorld(true);
  return mesh;
}
const extremityRay = () => new THREE.Raycaster(new THREE.Vector3(1.75, 0.875, 3), new THREE.Vector3(0, 0, -1));

test('a sheared mesh remains raycastable near its stretched extremity without geometry edits', () => {
  const mesh = shearedMesh();
  const positions = mesh.geometry.getAttribute('position');
  const vertices = positions.array.slice();
  assert.equal(extremityRay().intersectObject(mesh, false).length, 0, 'ordinary sphere bound misses this visible point');
  const sphere = mesh.geometry.boundingSphere.clone();
  const matrix = mesh.matrixWorld.clone();
  configureAffineBounds(mesh);
  assert(extremityRay().intersectObject(mesh, false).length > 0);
  assert.deepEqual(mesh.geometry.getAttribute('position').array, vertices);
  assert.equal(mesh.geometry.getAttribute('position'), positions);
  assert(mesh.geometry.boundingSphere.equals(sphere));
  assert(mesh.matrixWorld.equals(matrix));
  // A plane just beyond the ordinary bound still intersects the actual mesh.
  const frustum = new THREE.Frustum(
    new THREE.Plane(new THREE.Vector3(2, 1, 0).normalize(), -1.9),
    ...Array.from({ length: 5 }, () => new THREE.Plane(new THREE.Vector3(1, 0, 0), 100)),
  );
  assert(frustum.intersectsObject(mesh), 'frustum sphere also retains the stretched extremity');
});

test('bounds configuration preserves ordinary scales, normal transforms, and shared geometry', () => {
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.Mesh(geometry);
  mesh.rotation.set(0.4, -0.3, 0.2);
  mesh.scale.set(2, 3, 4);
  mesh.updateMatrixWorld(true);
  const matrix = mesh.matrixWorld.clone();
  const expectedNormal = new THREE.Vector3(1, 2, 3).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(matrix));
  configureAffineBounds(mesh);
  assert(Math.abs(mesh.matrixWorld.getMaxScaleOnAxis() - 4) < 1e-12);
  assert(mesh.matrixWorld.equals(matrix));
  const actualNormal = new THREE.Vector3(1, 2, 3).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld));
  assert(actualNormal.distanceTo(expectedNormal) < 1e-12);
  const other = new THREE.Mesh(geometry);
  assert.equal(mesh.geometry, other.geometry);
  const configured = mesh.matrixWorld;
  configureAffineBounds(mesh);
  assert.equal(mesh.matrixWorld, configured, 'repeated installation reuses the matrix');
});

test('cloned and restored affine meshes can reinstall conservative bounds', () => {
  const original = shearedMesh();
  configureAffineBounds(original);
  const clone = original.clone(false);
  const restored = new THREE.Mesh(original.geometry);
  restored.matrixAutoUpdate = false;
  restored.matrix.fromArray(original.matrix.toArray());
  for (const mesh of [clone, restored]) {
    configureAffineBounds(mesh);
    mesh.updateMatrixWorld(true);
    assert.equal(mesh.geometry, original.geometry);
    assert(extremityRay().intersectObject(mesh, false).length > 0);
  }
});
