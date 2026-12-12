import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

const { arrayCost, arrayGeometry, ARRAY_BYTE_LIMIT, ARRAY_VERTEX_LIMIT } = await load('array-geometry');
const { radialGeometry, radialArrayCost, DEFAULT_RADIAL } = await load('radial');
const { curveGeometry, curveArrayCost, circleData } = await load('curve-geometry');
const { meshSDF, sdfSeed, standIn } = await load('sdf');
const { indexSDFGeometry } = await load('sdf-buffers');
const { exportSTL } = await load('stl');
const { createModifiers } = await load('modifiers');
const { reparent } = await load('hierarchy');
const identity = new THREE.Matrix4();

test('default-detail Rust SDF sphere supports all eight Radial and Circle copies without reducing triangles', async () => {
  // Use the compiled browser kernel; run npm run wasm before focused checks.
  const wasm = (await WebAssembly.instantiate(await readFile(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-sphere', sdf: { operation: 'union', blend: .25 } };
  const raw = meshSDF(wasm, [mesh]).get(mesh), indexed = indexSDFGeometry(raw);
  const triangles = raw.getAttribute('position').count / 3;
  assert(triangles > 2_000_000 / 24, 'The fixture reproduces the former default eight-copy failure');
  assert(triangles > 80_000, 'Keep the real default surface detail');
  for (const source of [raw, indexed]) {
    const sourcePositions = source.getAttribute('position').array.slice();
    for (const [estimate, output] of [
      [radialArrayCost(source, DEFAULT_RADIAL), radialGeometry(source, identity, identity, DEFAULT_RADIAL)],
      [curveArrayCost(source, circleData()), curveGeometry(source, identity, identity, circleData())],
    ]) {
      assert.equal(estimate.exceeded, false); assert(estimate.maxCopies >= 8);
      assert(estimate.outputVertices <= ARRAY_VERTEX_LIMIT); assert(estimate.outputBytes <= ARRAY_BYTE_LIMIT);
      assert.notEqual(output, source); assert(output.index);
      assert.equal(output.index.count / 3, triangles * 8, 'No copies or triangles are silently discarded');
      assert.equal(output.getAttribute('position').count, indexed.getAttribute('position').count * 8);
      assert(output.index.array instanceof Uint32Array, 'Large copies retain indices beyond 65,535');
      assert(output.index.array.every(index => index < output.getAttribute('position').count));
      assert(output.getAttribute('position').array.every(Number.isFinite));
      assert(output.getAttribute('normal').array.every(Number.isFinite));
      output.dispose();
    }
    assert.deepEqual(source.getAttribute('position').array, sourcePositions, 'Source geometry is immutable');
  }
  raw.dispose(); indexed.dispose(); mesh.geometry.dispose(); mesh.material.dispose();
});

test('exact array indexing preserves flat normal seams, mirrored outward winding and closed STL output', () => {
  const indexed = new THREE.BoxGeometry(1, 2, 3), raw = indexed.toNonIndexed();
  const original = raw.getAttribute('position').array.slice(), originalNormals = raw.getAttribute('normal').array.slice();
  raw.userData = { label: 'ordinary mesh' };
  const estimate = arrayCost(raw, 2);
  assert.equal(estimate.sourceVertices, 24, 'Coincident corners with different flat normals stay separate');
  const geometry = arrayGeometry(raw, 2, (copy, transform) => transform.makeScale(-1, 1, 1).setPosition(copy * 3, 0, 0));
  assert.equal(geometry.getAttribute('position').count, 48); assert.equal(geometry.index.count, 72);
  assert.deepEqual(raw.userData, { label: 'ordinary mesh' }, 'Indexing does not turn an ordinary mesh into an SDF');
  assert.deepEqual(geometry.userData, raw.userData);
  for (let i = 0; i < geometry.getAttribute('normal').count; i++) {
    const n = new THREE.Vector3().fromBufferAttribute(geometry.getAttribute('normal'), i);
    assert(Math.abs(n.length() - 1) < 1e-6);
  }
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()), bytes = exportSTL([mesh]);
  const stats = meshStatistics(stlTriangles(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)), 0);
  assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
  assert.equal(stats.triangles, 24); assert.equal(stats.signedVolume, 12);
  assert.deepEqual(raw.getAttribute('position').array, original); assert.deepEqual(raw.getAttribute('normal').array, originalNormals);
  indexed.dispose(); raw.dispose(); geometry.dispose(); mesh.material.dispose();
});

test('array byte preflight bounds index-heavy copies before allocation', () => {
  const source = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  source.setIndex(new THREE.BufferAttribute(new Uint16Array(1_000_002), 1));
  const estimate = arrayCost(source, 64);
  assert(estimate.outputVertices < ARRAY_VERTEX_LIMIT, 'Unique vertex count alone cannot bound triangle indices');
  assert(estimate.outputBytes > ARRAY_BYTE_LIMIT); assert.equal(estimate.exceeded, true);
  assert(estimate.maxCopies > 0 && estimate.maxCopies < 64);
  assert.equal(arrayGeometry(source, 64, (_copy, transform) => transform.identity()), source);
  assert.equal(arrayCost(source, estimate.maxCopies).exceeded, false);
  assert.equal(arrayCost(source, estimate.maxCopies + 1).exceeded, true);
  source.dispose();
});

test('nested arrays retain shared vertices and the complete multiplied topology', () => {
  const source = new THREE.BoxGeometry(.2, .3, .4);
  const first = radialGeometry(source, identity, identity, DEFAULT_RADIAL);
  const second = curveGeometry(first, identity, identity, circleData());
  assert.equal(second.getAttribute('position').count, source.getAttribute('position').count * 64);
  assert.equal(second.index.count, source.index.count * 64);
  assert.equal(second.getAttribute('normal').count, second.getAttribute('position').count);
  assert.equal(curveArrayCost(first, circleData()).exceeded, false);
  source.dispose(); first.dispose(); second.dispose();
});

test('array preparation observes source attribute revisions without mutating or retaining stale triangles', () => {
  const box = new THREE.BoxGeometry(), raw = box.toNonIndexed();
  assert.equal(arrayCost(raw, 2).sourceVertices, 24);
  const position = raw.getAttribute('position'); position.setX(1, position.getX(1) + .125); position.needsUpdate = true;
  assert.equal(arrayCost(raw, 2).sourceVertices, 25);
  const output = arrayGeometry(raw, 2, (_copy, transform) => transform.identity());
  const p = output.getAttribute('position');
  assert.equal(p.getX(output.index.getX(1)), position.getX(1));
  assert.deepEqual(raw.userData, {});
  box.dispose(); raw.dispose(); output.dispose();
});

for (const kind of ['radial', 'circle']) test(`${kind} capacity feedback survives cached evaluations, updates with copies, and clears when detached`, () => {
  const source = new THREE.BoxGeometry(), mesh = new THREE.Mesh(source, new THREE.MeshBasicMaterial());
  const modifier = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  modifier.userData = kind === 'radial' ? { kind, radial: { ...DEFAULT_RADIAL } } : { kind, curve: circleData() };
  const unrelated = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  const objects = [mesh, modifier, unrelated], system = createModifiers(objects);
  if (kind === 'radial') reparent([mesh], modifier, objects); else reparent([modifier], mesh, objects);
  system.update();
  const initial = system.arrayCost(modifier), output = mesh.geometry;
  assert(initial); assert.equal(initial.requestedCopies, 8); assert.equal(initial.exceeded, false);
  assert.equal(initial.outputVertices, source.getAttribute('position').count * 8);
  unrelated.name = 'Renamed unrelated object'; system.update();
  assert.equal(mesh.geometry, output, 'The unchanged model correctly reuses its evaluated buffers');
  assert.deepEqual(system.arrayCost(modifier), initial, 'Cached model evaluation still contributes its array feedback');
  if (kind === 'radial') modifier.userData.radial.count = 4; else modifier.userData.curve.copies = 4;
  system.update();
  assert.equal(system.arrayCost(modifier).requestedCopies, 4);
  assert.equal(system.arrayCost(modifier).outputVertices, initial.outputVertices / 2);
  assert.equal(system.arrayCost(modifier).outputIndices, initial.outputIndices / 2);
  if (kind === 'radial') reparent([mesh], null, objects); else reparent([modifier], null, objects);
  system.update();
  assert.equal(system.arrayCost(modifier), undefined, 'Detached arrays have no stale source-capacity feedback');
  assert.equal(mesh.geometry, source);
  objects.length = 0; system.update();
  for (const object of [mesh, modifier, unrelated]) { object.geometry.dispose(); object.material.dispose(); }
});

test("a group's stand-in for a model's mesh is the mesh's own buffers, and gives them back untouched", () => {
  // No copy: a sculpt's buffers are tens of megabytes, and a copy would go to the graphics card again.
  const source = new THREE.BoxGeometry(1, 2, 3);
  source.addGroup(0, 6, 1); source.computeBoundingBox(); source.computeBoundingSphere(); source.userData.note = 'kept';
  const shown = standIn(source);
  assert.notEqual(shown, source);
  for (const name of ['position', 'normal', 'uv']) assert.equal(shown.getAttribute(name), source.getAttribute(name), name);
  assert.equal(shown.index, source.index);
  assert.deepEqual(shown.groups, source.groups);
  assert.deepEqual(shown.drawRange, source.drawRange);
  assert.equal(shown.userData, source.userData);
  assert(shown.boundingBox.equals(source.boundingBox) && shown.boundingBox !== source.boundingBox);
  assert(shown.boundingSphere.equals(source.boundingSphere) && shown.boundingSphere !== source.boundingSphere);
  // three.js frees the card's buffers of every attribute a disposed geometry still holds (its listener is added
  // when the geometry is first drawn, after this one's): disposed, the stand-in holds none of the model's.
  let held = null;
  shown.addEventListener('dispose', () => { held = [Object.keys(shown.attributes).length, shown.index]; });
  shown.dispose();
  assert.deepEqual(held, [0, null]);
  assert(source.getAttribute('position') && source.getAttribute('normal') && source.index);
});
