import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { decimateSDF } = await load('sdf-decimate');
function buffer(geometry, ownership = () => 0) {
  if (geometry.index) geometry = geometry.toNonIndexed();
  const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
  const data = new Float32Array(position.count * 7);
  for (let i = 0; i < position.count; i += 3) {
    const owner = ownership([0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, i + k)));
    for (let j = 0; j < 3; j++) data.set([
      position.getX(i + j), position.getY(i + j), position.getZ(i + j),
      normal.getX(i + j), normal.getY(i + j), normal.getZ(i + j), owner,
    ], (i + j) * 7);
  }
  return data;
}
const key = (data, offset) => [data[offset], data[offset + 1], data[offset + 2]].join(',');
function edges(data) {
  const result = new Map();
  for (let i = 0; i < data.length; i += 21) {
    const points = [0, 7, 14].map(k => key(data, i + k));
    for (let k = 0; k < 3; k++) {
      const a = points[k], b = points[(k + 1) % 3], id = [a, b].sort().join('|');
      const entry = result.get(id) ?? { count: 0, direction: 0, owners: new Set() };
      entry.count++; entry.direction += a < b ? 1 : -1; entry.owners.add(data[i + 6]); result.set(id, entry);
    }
  }
  return result;
}
function volume(data) {
  let total = 0;
  for (let i = 0; i < data.length; i += 21) {
    const a = new THREE.Vector3().fromArray(data, i), b = new THREE.Vector3().fromArray(data, i + 7), c = new THREE.Vector3().fromArray(data, i + 14);
    total += a.dot(b.cross(c)) / 6;
  }
  return total;
}
function closed(data) {
  assert([...edges(data).values()].every(edge => edge.count === 2 && edge.direction === 0), 'closed, consistently wound two-manifold edges');
  assert(volume(data) > 0);
  for (let i = 0; i < data.length; i += 7) assert(Math.abs(Math.hypot(data[i + 3], data[i + 4], data[i + 5]) - 1) < 1e-5);
}

test('SDF decimation reduces closed surfaces without changing the sampled input or outward winding', () => {
  const original = buffer(new THREE.IcosahedronGeometry(1, 6)), snapshot = original.slice();
  closed(original);
  const result = decimateSDF(original, .5);
  assert(result.length <= original.length * .55, 'removes approximately half the triangles');
  assert.notEqual(result, original); assert.deepEqual(original, snapshot);
  closed(result);
  assert(volume(result) > volume(original) * .92, 'conservative endpoint collapses retain form');
  const points = new Set(Array.from({ length: original.length / 7 }, (_, i) => key(original, i * 7)));
  for (let i = 0; i < result.length; i += 7) assert(points.has(key(result, i)), 'simplification uses sampled endpoints');
});

test('higher SDF decimation targets monotonically remove more triangles', () => {
  const original = buffer(new THREE.IcosahedronGeometry(1, 5));
  const results = [.2, .5, .8].map(amount => decimateSDF(original, amount));
  assert(results[0].length < original.length);
  assert(results[1].length <= results[0].length); assert(results[2].length <= results[1].length);
  results.forEach(closed);
});

test('tiny valid facets stay fixed while safe neighboring regions still simplify', () => {
  const s = 1e-8, a = [0, 0, 0], b = [s, 0, 0], c = [0, s, 0], d = [0, 0, 1];
  const needle = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([
    ...a, ...c, ...b, ...a, ...b, ...d, ...a, ...d, ...c, ...b, ...c, ...d,
  ], 3));
  needle.computeVertexNormals();
  const tiny = buffer(needle), sphere = buffer(new THREE.IcosahedronGeometry(1, 5).translate(3, 0, 0));
  const original = new Float32Array(tiny.length + sphere.length);
  original.set(tiny); original.set(sphere, tiny.length);
  const snapshot = original.slice(), result = decimateSDF(original, .5);
  assert(result.length < original.length * .6, 'a tiny facet does not disable useful simplification');
  assert.deepEqual(result.subarray(0, tiny.length), tiny, 'small protected feature remains unchanged');
  assert.deepEqual(original, snapshot); closed(result);
});

test('SDF decimation protects shared material-owner seams instead of producing cracks between object pieces', () => {
  const original = buffer(new THREE.IcosahedronGeometry(1, 6), triangle => triangle.reduce((sum, p) => sum + p.x, 0) >= 0 ? 0 : 1);
  const seams = [...edges(original)].filter(([, edge]) => edge.owners.size === 2).map(([key]) => key).sort();
  const result = decimateSDF(original, .6);
  assert(result.length < original.length);
  assert.deepEqual([...edges(result)].filter(([, edge]) => edge.owners.size === 2).map(([key]) => key).sort(), seams);
  assert.deepEqual(new Set(Array.from({ length: result.length / 21 }, (_, i) => result[i * 21 + 6])), new Set([0, 1]));
  for (let i = 0; i < result.length; i += 21) assert(result[i + 6] === result[i + 13] && result[i + 6] === result[i + 20]);
  closed(result);
});

test('SDF decimation keeps sharp cube creases and open-border positions fixed', () => {
  const cube = buffer(new THREE.BoxGeometry(2, 2, 2, 8, 8, 8)), result = decimateSDF(cube, .8);
  assert(result.length < cube.length / 2); closed(result);
  assert(Math.abs(volume(result) - 8) < 1e-5);
  for (let i = 0; i < result.length; i += 7) assert([0, 1, 2].some(axis => Math.abs(result[i + axis]) === 1));
  const plane = buffer(new THREE.PlaneGeometry(2, 2, 8, 8));
  const boundary = data => [...edges(data)].filter(([, edge]) => edge.count === 1).map(([key]) => key).sort();
  const simplified = decimateSDF(plane, .6);
  assert(simplified.length < plane.length); assert.deepEqual(boundary(simplified), boundary(plane));
});

test('zero, invalid, tiny and degenerate SDF decimation inputs safely keep their original buffers', () => {
  const data = buffer(new THREE.IcosahedronGeometry(1, 1));
  for (const amount of [0, -1, NaN, Infinity]) assert.equal(decimateSDF(data, amount), data);
  const tiny = buffer(new THREE.TetrahedronGeometry()); assert.equal(decimateSDF(tiny, .9), tiny);
  const invalid = data.slice(); invalid[0] = NaN; assert.equal(decimateSDF(invalid, .5), invalid);
  const malformed = new Float32Array(30); assert.equal(decimateSDF(malformed, .5), malformed);
  const degenerate = new Float32Array(21 * 10); assert.equal(decimateSDF(degenerate, .5), degenerate);
});
