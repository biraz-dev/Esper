import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

const { exportSTL } = await load('stl');
const { fieldGeometry, normalizeField } = await load('field');
function triangles(geometry) {
  const p = geometry.getAttribute('position'), count = geometry.index?.count ?? p.count;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const vertex = geometry.index?.getX(i) ?? i;
    positions.set([p.getX(vertex), p.getY(vertex), p.getZ(vertex)], i * 3);
  }
  return positions;
}
const exported = mesh => {
  const data = exportSTL([mesh]);
  return stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
};
function snapshot(geometry) {
  const attributes = Object.values(geometry.attributes);
  if (geometry.index) attributes.push(geometry.index);
  return attributes.map(attribute => {
    const array = attribute.isInterleavedBufferAttribute ? attribute.data.array : attribute.array;
    return { attribute, array, values: array.slice() };
  });
}
function unchanged(geometry, state) {
  const current = [...Object.values(geometry.attributes), ...(geometry.index ? [geometry.index] : [])];
  assert.equal(current.length, state.length);
  current.forEach((attribute, i) => assert.equal(attribute, state[i].attribute));
  state.forEach(({ array, values }) => assert.deepEqual(array, values));
}

test('a mirrored parent exports an indexed Field result outward without changing live source buffers or resources', () => {
  const source = new THREE.BoxGeometry(2, 2, 2);
  const geometry = fieldGeometry(source, new THREE.Matrix4(), normalizeField({ radius: 3, translation: [.2, .1, 0] }));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()), parent = new THREE.Group();
  mesh.rotation.set(.2, -.3, .1); mesh.position.set(.2, .3, -.1); mesh.scale.set(1.2, .8, 1.1);
  parent.rotation.set(-.1, .4, -.2); parent.position.set(3, -2, 1); parent.scale.set(-1.5, 2, .5); parent.add(mesh);
  const before = snapshot(geometry), sourceBefore = snapshot(source), material = mesh.material;
  let disposals = 0;
  geometry.addEventListener('dispose', () => disposals++); material.addEventListener('dispose', () => disposals++);
  mesh.updateWorldMatrix(true, false);
  const positions = exported(mesh), result = meshStatistics(positions, 0), local = meshStatistics(triangles(geometry), 0);
  const expectedVolume = local.signedVolume * Math.abs(mesh.matrixWorld.determinant());
  assert.equal(result.triangles, geometry.index.count / 3); assert.equal(result.nonManifoldEdges, 0);
  assert.equal(result.degenerateTriangles, 0); assert(Math.abs(result.signedVolume - expectedVolume) < 2e-5);
  unchanged(geometry, before); unchanged(source, sourceBefore);
  assert.equal(mesh.geometry, geometry); assert.equal(mesh.material, material); assert.equal(mesh.parent, parent);
  assert.equal(disposals, 0);
  geometry.dispose(); source.dispose(); material.dispose();
});

test('mirrored nonindexed interleaved positions retain every triangle and leave shared shading data untouched', () => {
  const source = new THREE.BoxGeometry(2, 2, 2).toNonIndexed(), p = source.getAttribute('position'), n = source.getAttribute('normal');
  const packed = new Float32Array(p.count * 6);
  for (let i = 0; i < p.count; i++) packed.set([p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i)], i * 6);
  const buffer = new THREE.InterleavedBuffer(packed, 6), geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()); mesh.scale.set(-2, .5, 1);
  mesh.position.set(4, 2, -3); mesh.rotation.set(.1, .3, -.2);
  const before = snapshot(geometry), result = meshStatistics(exported(mesh), 0);
  assert.equal(result.triangles, 12); assert.equal(result.nonManifoldEdges, 0); assert.equal(result.degenerateTriangles, 0);
  assert(Math.abs(result.signedVolume - 8) < 1e-5); unchanged(geometry, before);
  assert.equal(geometry.index, null); assert.equal(geometry.getAttribute('position').data, buffer);
  geometry.dispose(); source.dispose(); mesh.material.dispose();
});

test('mirrored indexed exports retain high vertex IDs rather than truncating to sixteen bits', () => {
  const positions = new Float32Array(65_539 * 3); positions.set([0, 0, 0, 1, 0, 0, 0, 1, 0], 65_536 * 3);
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3))
    .setIndex(new THREE.BufferAttribute(new Uint32Array([65_536, 65_537, 65_538]), 1));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()); mesh.scale.x = -1;
  const before = snapshot(geometry);
  assert.deepEqual(exported(mesh), new Float32Array([-1, 0, 0, 0, 0, 0, 0, 1, 0]));
  unchanged(geometry, before); geometry.dispose(); mesh.material.dispose();
});

test('mirrored triangle soups retain vertices after the sixteen-bit index boundary', () => {
  const positions = new Float32Array(65_538 * 3);
  for (let i = 0; i < positions.length; i += 9) positions.set([0, 0, 0, 1, 0, 0, 0, 1, 0], i);
  positions.set([10, 0, 0, 11, 0, 0, 10, 1, 0], positions.length - 9);
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()); mesh.scale.x = -1;
  const output = exported(mesh);
  assert.equal(output.length, positions.length);
  assert.deepEqual(output.slice(-9), new Float32Array([-11, 0, 0, -10, 0, 0, -10, 1, 0]));
  assert.equal(geometry.index, null); geometry.dispose(); mesh.material.dispose();
});
