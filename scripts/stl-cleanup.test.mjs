import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { binarySTL, boxTriangles, meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';
const { cleanSDFSTL } = await load('stl-cleanup');
const { exportSTL } = await load('stl');
const asView = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const positionsOf = data => stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
function seamCube() {
  const positions = boxTriangles(2, 2, 2);
  // Ownership fragments take independent Float32 local→world paths. Only one
  // face lands a single representable step away from its shared neighbors.
  for (let i = 0; i < 18; i += 3) if (positions[i] === 1) positions[i] = 1 + 2 ** -23;
  return positions;
}
function mesh(positions, generated = false) {
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals(); geometry.userData.sdfSmoothNormals = generated;
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
}
function closed(data) {
  const stats = meshStatistics(positionsOf(data), 0);
  assert.equal(stats.nonManifoldEdges, 0, 'Output coordinates themselves form a closed surface, without fuzzy validation.');
  assert.equal(stats.degenerateTriangles, 0);
  return stats;
}

test('STL cleanup closes one-ULP ownership seams without changing its input and regenerates unit normals', () => {
  const raw = binarySTL(seamCube()), original = Buffer.from(raw), output = cleanSDFSTL(asView(raw));
  const stats = closed(output);
  assert.equal(stats.triangles, 12); assert(Math.abs(stats.signedVolume - 8) < 1e-5);
  assert.deepEqual(raw, original);
  for (let face = 0; face < 12; face++) {
    const offset = 84 + face * 50;
    const normal = [0, 4, 8].map(axis => output.getFloat32(offset + axis, true));
    assert(Math.abs(Math.hypot(...normal) - 1) < 1e-6);
  }
});

test('Float32-scale cleanup removes collapsed microfacets at a distant transform while keeping the solid closed', () => {
  const cube = boxTriangles(2, 2, 2);
  for (let i = 0; i < cube.length; i += 3) cube[i] += 50;
  const positions = new Float32Array(cube.length + 18); positions.set(cube);
  positions.set([51, 0, 0, 51, 2 ** -23, 0, 51, 0, 2 ** -23,
    51, 0, 0, 51, 0, 0, 51, 0, 0], cube.length);
  const output = cleanSDFSTL(asView(binarySTL(positions))), stats = closed(output);
  assert.equal(stats.triangles, 12); assert.equal(output.byteLength, 84 + 12 * 50);
  assert.equal(output.getUint32(80, true), 12);
  assert(Math.abs(stats.signedVolume - 8) < 1e-6);
});

test('precision welding preserves nearby distinct solids separated by more than output ULPs', () => {
  const a = boxTriangles(2, 2, 2), b = boxTriangles(2, 2, 2);
  for (let i = 0; i < b.length; i += 3) b[i] += 2.00001;
  const positions = new Float32Array(a.length + b.length); positions.set(a); positions.set(b, a.length);
  const output = cleanSDFSTL(asView(binarySTL(positions)));
  assert.equal(closed(output).triangles, 24);
  const vertices = positionsOf(output), unique = new Set();
  for (let i = 0; i < vertices.length; i += 3) unique.add(vertices.subarray(i, i + 3).join(','));
  assert.equal(unique.size, 16);
});

test('only generated export faces are cleaned, including mirrored models, and live geometry is immutable', () => {
  const generated = mesh(seamCube(), true), original = generated.geometry.getAttribute('position').array.slice();
  generated.scale.set(-2, 1, .5); generated.rotation.z = .23;
  assert(Math.abs(closed(exportSTL([generated])).signedVolume - 8) < 1e-5);
  assert.deepEqual(generated.geometry.getAttribute('position').array, original);
  const ordinary = mesh(new Float32Array([2, 2, 2, 2, 2, 2, 2, 2, 2]));
  const ordinaryData = exportSTL([ordinary]);
  assert.equal(ordinaryData.getUint32(80, true), 1, 'Ordinary mesh export keeps its existing semantics.');
  const mixed = exportSTL([generated, ordinary]);
  assert.equal(mixed.getUint32(80, true), 13);
  assert.deepEqual(new Uint8Array(mixed.buffer).slice(-50), new Uint8Array(ordinaryData.buffer).slice(-50));
  generated.geometry.dispose(); generated.material.dispose(); ordinary.geometry.dispose(); ordinary.material.dispose();
});

test('output precision cleanup preserves closed microscopic generated solids', () => {
  const positions = boxTriangles(2e-8, 2e-8, 2e-8);
  const input = asView(binarySTL(positions)), output = cleanSDFSTL(input), stats = closed(output);
  assert.equal(stats.triangles, 12);
  assert(stats.signedVolume > 0);
  for (const dimension of stats.dimensions) assert(Math.abs(dimension / 2e-8 - 1) < 1e-6);
  assert.deepEqual(positionsOf(output), positions, 'No fixed scene-unit tolerance may erase a small valid solid.');
});

test('a distant generated object cannot erase an independent microscopic origin object', () => {
  const tiny = mesh(boxTriangles(2e-8, 2e-8, 2e-8), true), far = mesh(boxTriangles(2, 2, 2), true); far.position.x = 1e6;
  const output = exportSTL([tiny, far]), stats = closed(output), vertices = positionsOf(output);
  assert.equal(stats.triangles, 24);
  const near = Array.from({ length: vertices.length / 9 }, (_, face) => vertices.subarray(face * 9, face * 9 + 9))
    .filter(face => Math.max(...Array.from(face, Math.abs)) < 1);
  assert.equal(near.length, 12);
  assert(near.some(face => face[0] !== face[3]));
  tiny.geometry.dispose(); tiny.material.dispose(); far.geometry.dispose(); far.material.dispose();
});

test('generated STL cleanup preflights its allocation budget before allocating vertex scratch arrays', () => {
  const data = new DataView(new ArrayBuffer(84 + 1_000_000 * 50)); data.setUint32(80, 1_000_000, true);
  assert.throws(() => cleanSDFSTL(data), /128 MiB budget/);
});

test('the mesh worker writes Export STL\'s file byte for byte, from surfaces gathered on the page', async () => {
  const { stlSurfaces } = await load('stl');
  const { executeMeshTask } = await load('mesh-job');
  // A generated surface (cleaned after), a mirrored plain one under a moved
  // parent, and an indexed one.
  const generated = mesh(seamCube(), true), mirrored = mesh(boxTriangles(1, 2, 3)), parent = new THREE.Group();
  parent.position.set(4, -1, 2); parent.rotation.set(.2, .4, .1); parent.add(mirrored); mirrored.scale.set(-1, 1, 1);
  const indexed = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 2, 2, 1, 3), new THREE.MeshBasicMaterial());
  indexed.position.set(-3, 0, 0);
  for (const object of [parent, indexed, generated]) object.updateMatrixWorld(true);
  const meshes = [generated, mirrored, indexed], expected = exportSTL(meshes, 256);
  const { stl } = executeMeshTask({ kind: 'stl', surfaces: stlSurfaces(meshes, 256), memoryLimitMB: 256 });
  assert.ok(Buffer.from(stl.buffer, stl.byteOffset, stl.byteLength).equals(Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)));
  // The surfaces are copies: the scene's own arrays are not moved away.
  const [surface] = stlSurfaces([generated], 256);
  assert.notEqual(surface.positions.buffer, generated.geometry.getAttribute('position').array.buffer);
});
