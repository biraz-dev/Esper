import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { indexSDFGeometry, sdfBuffer, sdfGeometry } = await load('sdf-buffers');

test('SDF indexing shares exact positions/normals without changing triangles, winding or source buffers', () => {
  const original = new THREE.PlaneGeometry().toNonIndexed(), before = original.getAttribute('position').array.slice();
  const result = indexSDFGeometry(original);
  assert.equal(result.getAttribute('position').count, 4); assert.equal(result.index.count, 6);
  const restored = result.toNonIndexed();
  for (const attribute of ['position', 'normal']) {
    assert.deepEqual(Array.from(restored.getAttribute(attribute).array), Array.from(original.getAttribute(attribute).array));
  }
  assert.deepEqual(original.getAttribute('position').array, before);
  assert.equal(result.userData.sdfSmoothNormals, true); original.dispose(); result.dispose(); restored.dispose();
});

test('SDF indexing preserves sharp normal seams and never welds nearby disconnected positions', () => {
  const cube = new THREE.BoxGeometry().toNonIndexed(), indexed = indexSDFGeometry(cube);
  assert.equal(indexed.getAttribute('position').count, 24, 'cube corners retain their distinct face normals');
  const points = [0,0,0, 1,0,0, 0,1,0, 1e-10,0,0, 1,0,0, 0,1,0];
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(Array(6).fill([0,0,1]).flat(), 3));
  const separate = indexSDFGeometry(geometry); assert.equal(separate.getAttribute('position').count, 4);
  assert.notEqual(separate.index.getX(0), separate.index.getX(3));
  [cube, indexed, geometry, separate].forEach(item => item.dispose());
});

test('compact SDF worker buffers restore indexed geometry and metadata', () => {
  const geometry = indexSDFGeometry(new THREE.PlaneGeometry().toNonIndexed()); geometry.userData.sdfLimited = true;
  geometry.userData.sdfLimitReason = 'Simplification skipped: reduce detail first.';
  geometry.userData.appliedModifiers = ['field-source', 'lattice-source'];
  const packed = sdfBuffer('source', geometry), restored = sdfGeometry(packed);
  assert.equal(packed.id, 'source'); assert(packed.vertices instanceof Float32Array); assert(packed.index instanceof Uint16Array);
  assert.equal(restored.index.count, geometry.index.count); assert.equal(restored.getAttribute('position').count, 4);
  assert(restored.userData.sdfSmoothNormals); assert(restored.userData.sdfLimited);
  assert.equal(restored.userData.sdfLimitReason, geometry.userData.sdfLimitReason);
  assert.deepEqual(restored.userData.appliedModifiers, ['field-source', 'lattice-source']);
  assert.notEqual(restored.userData.appliedModifiers, packed.appliedModifiers);
  assert.equal(sdfGeometry({ id: 'empty', vertices: new Float32Array(), index: null, limited: false }).getAttribute('position').count, 0);
  geometry.dispose(); restored.dispose();
});

test('SDF result boundary rejects incomplete, nonfinite and out-of-range geometry before adoption', () => {
  const valid = { id: 'shape', vertices: new Float32Array([0,0,0,0,0,1, 1,0,0,0,0,1, 0,1,0,0,0,1]), index: null, limited: false };
  const bad = [
    { ...valid, vertices: new Float32Array(7) },
    { ...valid, vertices: new Float32Array(12) },
    { ...valid, vertices: Float32Array.from(valid.vertices, (v,i) => i===0 ? NaN : v) },
    { ...valid, vertices: Float32Array.from(valid.vertices, (v,i) => i===5 ? Infinity : v) },
    { ...valid, index: new Uint32Array([0,1,3]) },
    { ...valid, index: new Uint16Array([0,1]) },
    { ...valid, appliedModifiers: 7, volume: { appliedModifiers: [], source: { key: 'key', grid: new Uint8Array() } } },
    { ...valid, volume: { appliedModifiers: [], source: null } },
  ];
  for (const buffer of bad) assert.throws(() => sdfGeometry(buffer), /invalid SDF geometry/i);
  for (const index of [null,new Uint16Array([0,1,2]),new Uint32Array([0,1,2])]) {
    const geometry=sdfGeometry({...valid,index}); assert.equal(geometry.getAttribute('position').data.array,valid.vertices);geometry.dispose();
  }
  const empty=sdfGeometry({...valid,vertices:new Float32Array(),index:null});assert.equal(empty.getAttribute('position').count,0);empty.dispose();
});
