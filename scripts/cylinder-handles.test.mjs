import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { getCylinderHandlePositions } = await load('cylinder-handles');
const { DEFAULT_CYLINDER } = await load('cylinder');

test('cylinder radius and bevel handles anchor to cap profiles within partial sweeps', () => {
  for (const sweep of [1, 90, 180, 270, 360]) for (const cameraAngle of [0, 60, 180, 300]) {
    const p = { ...DEFAULT_CYLINDER, topRadius: .8, bottomRadius: 1.2, topBevel: .1, bottomBevel: .2, sweep };
    const angle = cameraAngle * Math.PI / 180;
    const positions = getCylinderHandlePositions(p, new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)));
    for (const [key, radius, height] of [
      ['topRadius', p.topRadius - p.topBevel, p.height / 2],
      ['bottomRadius', p.bottomRadius - p.bottomBevel, -p.height / 2],
      ['topBevel', p.topRadius - p.topBevel, p.height / 2],
      ['bottomBevel', p.bottomRadius - p.bottomBevel, -p.height / 2],
    ]) {
      const point = positions[key];
      assert(Math.abs(Math.hypot(point.x, point.z) - radius) < 1e-10);
      assert.equal(point.y, height);
      const angle = (Math.atan2(point.z, point.x) * 180 / Math.PI + 360) % 360;
      assert(angle <= sweep + 1e-8, `${key} at ${angle} outside ${sweep}`);
    }
  }
});

test('full-cylinder zero-bevel controls remain distinct and transform with the whole affine object', () => {
  const p = { ...DEFAULT_CYLINDER };
  const positions = getCylinderHandlePositions(p);
  assert(positions.topRadius.distanceTo(positions.topBevel) > p.topRadius);
  assert(positions.bottomRadius.distanceTo(positions.bottomBevel) > p.bottomRadius);
  assert(positions.height.y > p.height / 2);
  assert(positions.facets.y < -p.height / 2);
  assert(Math.hypot(positions.sweep.x, positions.sweep.z) > p.topRadius);
  const matrix = new THREE.Matrix4().compose(new THREE.Vector3(2, 3, 4),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(.3, .5, .2)), new THREE.Vector3(2, .5, 3));
  matrix.premultiply(new THREE.Matrix4().set(1, .4, 0, 0, 0, 1, .2, 0, 0, 0, 1, 0, 0, 0, 0, 1));
  const inverse = matrix.clone().invert();
  for (const position of Object.values(positions)) {
    assert(position.clone().applyMatrix4(matrix).applyMatrix4(inverse).distanceTo(position) < 1e-10);
  }
});
