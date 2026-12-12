import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { exportSTL } = await load('stl');
const { stitchTriangleSeams } = await load('mesh-seams');
const { sliceSDFAsync } = await load('sdf-slice');
const { defaultVolumeSettings } = await load('volume-types');

test('a generated STL above the old cleanup limit exports with the requested allowance', () => {
  const faces = 700_000, positions = new Float32Array(faces * 9), triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  // Repeated valid faces isolate cleanup allocation from surface complexity.
  for (let i = 0; i < positions.length; i += 9) positions.set(triangle, i);
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.userData.sdfSmoothNormals = true;
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  try {
    assert.throws(() => exportSTL([mesh]), /128 MiB budget/);
    const output = exportSTL([mesh], 256);
    assert.equal(output.getUint32(80, true), faces);
    assert.equal(output.byteLength, 84 + faces * 50);
    for (const face of [0, faces - 1]) {
      assert.equal(output.getFloat32(84 + face * 50 + 8, true), 1);
      const values = Array.from({ length: 9 }, (_, i) => output.getFloat32(84 + face * 50 + 12 + i * 4, true));
      assert.deepEqual(values, triangle);
    }
    assert.equal(geometry.getAttribute('position').array, positions);
    assert.deepEqual(Array.from(positions.subarray(-9)), triangle);
  } finally { geometry.dispose(); mesh.material.dispose(); }
});

test('seam stitching respects a larger allowance without changing inactive indexed vertices', () => {
  const positions = new Float32Array(15_999_999), index = new Uint16Array([0, 1, 2]);
  positions.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.match(stitchTriangleSeams(positions, index).warning, /memory budget/);
  const allowed = stitchTriangleSeams(positions, index, 256);
  assert.equal(allowed.positions, positions); assert.equal(allowed.warning, undefined);
  assert.equal(allowed.weldedVertices, 0);
  assert.deepEqual(Array.from(positions.subarray(0, 9)), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.match(stitchTriangleSeams(positions, index, NaN).warning, /memory budget/);
  assert.match(stitchTriangleSeams(positions, index, -1).warning, /memory budget/);
});

test('Slice applies a volume allowance to high-detail seam stitching and preserves corner normals', async () => {
  // A valid closed worker surface above the original 128 MiB topology estimate.
  // Geometry evaluation itself is covered by actual NanoVDB/Rust tests.
  const surface = new THREE.BoxGeometry(2, 2, 2, 130, 130, 130).toNonIndexed();
  const p = surface.getAttribute('position'), n = surface.getAttribute('normal'), packed = new Float32Array(p.count * 6);
  for (let i = 0; i < p.count; i++) packed.set([p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i)], i * 6);
  const target = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
  target.userData = { kind: 'sdf-volume', volume: { ...defaultVolumeSettings(2), memoryLimitMB: 512 }, sdf: { blend: 0, operation: 'union' } };
  const cutter = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  cutter.userData = { kind: 'sdf-cube', sdf: { blend: 0, operation: 'union' } };
  const runner = { async run() { return [{ id: target.uuid, vertices: packed, index: null, limited: false }]; } };
  let pieces = [];
  try {
    pieces = await sliceSDFAsync([target], cutter, [target, cutter], { resolution: 1, decimation: 0 }, runner);
    assert.equal(pieces.length, 2);
    for (const piece of pieces) {
      assert.equal(piece.getAttribute('position').count, p.count);
      const normals = piece.getAttribute('normal');
      for (const i of [0, p.count - 1]) assert.deepEqual([normals.getX(i), normals.getY(i), normals.getZ(i)], [n.getX(i), n.getY(i), n.getZ(i)]);
      assert.deepEqual(piece.boundingBox.getSize(new THREE.Vector3()).toArray(), [2, 2, 2]);
    }
    assert.equal(target.userData.kind, 'sdf-volume');
  } finally {
    pieces.forEach(piece => piece.dispose()); surface.dispose();
    for (const mesh of [target, cutter]) { mesh.geometry.dispose(); mesh.material.dispose(); }
  }
});
