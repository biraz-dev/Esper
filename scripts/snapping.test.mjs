import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { snapToWorkplaneGrid, alignToSurface, worldSurfaceNormal } = await load('snap-math');
const close = (a, b, tolerance = 1e-8) => assert(a.distanceTo(b) < tolerance, `${a.toArray()} != ${b.toArray()}`);

test('grid snapping rounds in the translated/rotated workplane frame without changing its pose', () => {
  const workplane = { position: new THREE.Vector3(3, -2, 4), orientation: new THREE.Quaternion().setFromEuler(new THREE.Euler(.4, .7, -.2)) };
  const local = new THREE.Vector3(1.22, -.77, .49);
  const input = local.clone().applyQuaternion(workplane.orientation).add(workplane.position);
  const before = input.clone();
  const result = snapToWorkplaneGrid(input, workplane);
  close(result.clone().sub(workplane.position).applyQuaternion(workplane.orientation.clone().invert()), new THREE.Vector3(1, -1, .5));
  close(input, before);
  close(workplane.position, new THREE.Vector3(3, -2, 4));
  close(snapToWorkplaneGrid(input, workplane, 0), input);
});

test('normal alignment follows world +Y while retaining the start tangent and remaining right handed', () => {
  const initial = new THREE.Quaternion().setFromEuler(new THREE.Euler(.2, .8, -.4));
  for (const normal of [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 2, -3).normalize()]) {
    const rotation = alignToSurface(initial, normal);
    close(new THREE.Vector3(0, 1, 0).applyQuaternion(rotation), normal);
    const expectedX = new THREE.Vector3(1, 0, 0).applyQuaternion(initial);
    expectedX.addScaledVector(normal, -expectedX.dot(normal)).normalize();
    close(new THREE.Vector3(1, 0, 0).applyQuaternion(rotation), expectedX);
    const matrix = new THREE.Matrix4().makeRotationFromQuaternion(rotation);
    assert(Math.abs(matrix.determinant() - 1) < 1e-8);
  }
});

test('normal alignment handles pole directions and invalid/degenerate normals', () => {
  const initial = new THREE.Quaternion();
  for (const normal of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0)]) {
    const result = alignToSurface(initial, normal);
    assert(result.toArray().every(Number.isFinite));
    close(new THREE.Vector3(0, 1, 0).applyQuaternion(result), normal);
  }
  assert(alignToSurface(initial, new THREE.Vector3()).equals(initial));
  assert(alignToSurface(initial, new THREE.Vector3(NaN, 0, 0)).equals(initial));
});

test('surface normals use inverse transpose through rotated, nonuniform and mirrored parents', () => {
  const parent = new THREE.Group(); parent.rotation.set(.4, .7, -.2); parent.scale.set(-2, .7, 3);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry()); mesh.rotation.z = .4; parent.add(mesh); mesh.updateWorldMatrix(true, false);
  const local = new THREE.Vector3(0, 1, 0);
  const expected = local.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld));
  const hit = { object: mesh, point: new THREE.Vector3(), face: { normal: local }, normal: local.clone().negate() };
  close(worldSurfaceNormal(hit), expected);
  assert.equal(worldSurfaceNormal({ object: mesh, point: new THREE.Vector3() }), null);
});
