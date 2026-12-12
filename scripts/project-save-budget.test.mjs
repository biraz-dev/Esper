import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { encodeProject, decodeProject, PROJECT_FILE_LIMIT } = await load('project');
function object(id, geometry) {
  return { id, parentId: null, name: id, kind: 'stl', shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().toArray(), matrixAutoUpdate: true, geometry, position: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1],
    displayScale: null, cylinder: null, lattice: null, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null };
}
const scene = objects => ({ objects, selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
  defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
function report() {
  return Object.fromEntries([...['inputTriangles','outputTriangles','weldedVertices','removedInvalid','removedDegenerate','removedDuplicates',
    'flippedFaces','filledHoles','addedTriangles','boundaryEdges','nonManifoldEdges','inconsistentEdges','unresolvedHoles'].map(key => [key, 0]),
    ['tolerance', 1e-7], ['closed', true], ['changed', false], ['warnings', []]]);
}
// Count-only fixtures exercise the gate without allocating near-limit buffers.
// A sentinel stops the existing index validation before packed arrays allocate.
function counted(vertices, indices = 0) {
  const geometry = new THREE.BufferGeometry(); let reads = 0;
  for (const name of ['position', 'normal']) {
    const attribute = new THREE.BufferAttribute(new Float32Array(9), 3); attribute.count = vertices;
    attribute.getComponent = () => { reads++; throw Error('unexpected component read'); };
    geometry.setAttribute(name, attribute);
  }
  const array = { length: indices, *[Symbol.iterator]() { throw Error('passed preflight'); } };
  geometry.setIndex(new THREE.BufferAttribute(array, 1));
  return { geometry, reads: () => reads };
}

test('oversized unique source and repair payloads reject before reading or packing geometry', () => {
  const a = counted(4_400_000), b = counted(4_400_000);
  for (const objects of [[object('a', a.geometry), object('b', b.geometry)],
    [{ ...object('a', a.geometry), repair: { originalGeometry: b.geometry, report: report() } }]]) {
    assert.throws(() => encodeProject(scene(objects)), /256 MB project-file limit/);
    assert.equal(a.reads() + b.reads(), 0);
  }
  a.geometry.dispose(); b.geometry.dispose();
});

test('payload gate is strict at the limit and counts shared geometry only once', () => {
  const half = PROJECT_FILE_LIMIT / 64, a = counted(half), b = counted(half);
  assert.throws(() => encodeProject(scene([object('a', a.geometry), object('b', b.geometry)])), /passed preflight/);
  b.geometry.getAttribute('position').count++; b.geometry.getAttribute('normal').count++;
  assert.throws(() => encodeProject(scene([object('a', a.geometry), object('b', b.geometry)])), /256 MB project-file limit/);
  const shared = counted(4_400_000);
  assert.throws(() => encodeProject(scene(Array.from({ length: 5 }, (_, i) => object(`shared${i}`, shared.geometry)))), /passed preflight/);
  assert.equal(a.reads() + b.reads() + shared.reads(), 0);
  a.geometry.dispose(); b.geometry.dispose(); shared.geometry.dispose();
});

test('payload gate accounts for Uint32 index output rather than source index width', () => {
  const indexed = counted(5_000_000, 21_000_000);
  assert.throws(() => encodeProject(scene([object('indexed', indexed.geometry)])), /256 MB project-file limit/);
  assert.equal(indexed.reads(), 0); indexed.geometry.dispose();
});

test('valid interleaved shared geometry and repair originals preserve packed values and deduplication', () => {
  const source = new THREE.BufferGeometry(), data = new THREE.InterleavedBuffer(new Float64Array([
    0,0,0, 0,0,1, 99,99, 1,0,0, 0,0,1, 99,99, 0,1,0, 0,0,1, 99,99]), 8);
  source.setAttribute('position', new THREE.InterleavedBufferAttribute(data, 3, 0));
  source.setAttribute('normal', new THREE.InterleavedBufferAttribute(data, 3, 3));
  source.setIndex(new THREE.BufferAttribute(new Uint16Array([0,1,2]), 1));
  const original = source.clone(), input = scene([object('a', source), object('b', source),
    { ...object('c', source), repair: { originalGeometry: original, report: report() } }]);
  const text = encodeProject(input), json = JSON.parse(text), restored = decodeProject(text);
  assert.equal(json.geometries.length, 2); assert.equal(encodeProject(input), text);
  assert.equal(json.geometries[0].positions, Buffer.from(new Float32Array([0,0,0,1,0,0,0,1,0]).buffer).toString('base64'));
  assert.equal(json.geometries[0].index, Buffer.from(new Uint32Array([0,1,2]).buffer).toString('base64'));
  assert.equal(restored.scene.objects[0].geometry, restored.scene.objects[1].geometry);
  assert.notEqual(restored.scene.objects[2].repair.originalGeometry, restored.scene.objects[0].geometry);
  restored.scene.objects[0].geometry.dispose(); restored.scene.objects[2].repair.originalGeometry.dispose(); source.dispose(); original.dispose();
});
