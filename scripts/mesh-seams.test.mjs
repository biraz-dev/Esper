import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { boxTriangles, meshStatistics } from './volume-experiment-fixtures.mjs';

const { stitchBoundarySeams, stitchTriangleSeams } = await load('mesh-seams');
function boundaries(faces) {
  const edges = new Map();
  for (const face of faces) for (let i = 0; i < 3; i++) {
    const a = face[i], b = face[(i + 1) % 3], key = [a, b].sort((a, b) => a - b).join(',');
    const edge = edges.get(key) ?? { a, b, count: 0 }; edge.count++; edges.set(key, edge);
  }
  return [...edges.values()].filter(edge => edge.count === 1).map(({ a, b }) => [a, b]);
}

test('seam proposal joins only reversed boundary endpoints and leaves input metadata untouched', () => {
  const points = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1e-7, 1, 0, 1e-7, 1, -1, 0];
  const faces = [[0, 1, 2], [4, 3, 5]], originalPoints = points.slice(), originalFaces = structuredClone(faces);
  const result = stitchBoundarySeams(points, faces, boundaries(faces), 1e-6);
  assert.equal(result.weldedVertices, 2);
  assert.equal(result.mapping[3], 0); assert.equal(result.mapping[4], 1);
  assert.deepEqual(points, originalPoints); assert.deepEqual(faces, originalFaces);
  const sameDirection = [[0, 1, 2], [3, 4, 5]];
  assert.equal(stitchBoundarySeams(points, sameDirection, boundaries(sameDirection), 1e-6).mapping, undefined);
});

test('ambiguous precision matches are refused without choosing an arbitrary neighbor', () => {
  const points = [0, 0, 0, 1, 0, 0, 0, 1, 0,
    0, 0, 1e-7, 1, 0, 1e-7, 1, -1, 0, 0, 0, 2e-7, 1, 0, 2e-7, 1, -2, 0];
  const faces = [[0, 1, 2], [4, 3, 5], [7, 6, 8]], result = stitchBoundarySeams(points, faces, boundaries(faces), 1e-6);
  assert.equal(result.mapping, undefined); assert.equal(result.weldedVertices, 0);
  assert.match(result.warning, /ambiguous/);
});

test('a seam proposal cannot collapse an existing tiny edge or duplicate faces', () => {
  const points = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1e-7, 1, 0, 1e-7, 1, -1, 0, -.1, .1, 0];
  const faces = [[0, 1, 2], [4, 3, 5], [0, 3, 6]], result = stitchBoundarySeams(points, faces, boundaries(faces), 1e-6);
  assert.equal(result.mapping, undefined); assert.equal(result.weldedVertices, 0);
  assert.match(result.warning, /collapse|small existing feature/);
  const duplicatePoints = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1e-7, 1, 0, 1e-7, 0, 1, 1e-7];
  const duplicateFaces = [[0, 1, 2], [4, 3, 5]], duplicate = stitchBoundarySeams(duplicatePoints, duplicateFaces, boundaries(duplicateFaces), 1e-6);
  assert.equal(duplicate.mapping, undefined); assert.equal(duplicate.weldedVertices, 0);
  assert.match(duplicate.warning, /duplicate/);
});

test('a seam proposal cannot flatten an existing narrow triangle', () => {
  const points = [0, 0, 0, 1, 0, 0, .5, 0, 0, 0, 1e-8, 0, 1, 1e-8, 0, 0, -1, 0];
  const faces = [[0, 1, 5], [4, 3, 2]], result = stitchBoundarySeams(points, faces, boundaries(faces), 1e-6);
  assert.equal(result.mapping, undefined); assert.equal(result.weldedVertices, 0);
  assert.match(result.warning, /flatten|reverse/);
});

test('seam matching and validation have a bounded operation budget', () => {
  const points = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1e-7, 1, 0, 1e-7, 1, -1, 0];
  const faces = [[0, 1, 2], [4, 3, 5]], result = stitchBoundarySeams(points, faces, boundaries(faces), 1e-6, 1);
  assert.equal(result.mapping, undefined); assert.equal(result.weldedVertices, 0);
  assert.match(result.warning, /work budget/);
});

test('position-only stitching preserves vertex order, indexing, and unrelated attributes', () => {
  const positions = boxTriangles(2, 2, 2);
  for (let i = 0; i < 18; i += 3) if (positions[i] === 1) positions[i] += 2 ** -23;
  const before = positions.slice(), index = Uint16Array.from({ length: positions.length / 3 }, (_, i) => i), originalIndex = index.slice();
  const normals = Float32Array.from(positions, (_, i) => i / positions.length), originalNormals = normals.slice();
  const output = stitchTriangleSeams(positions, index);
  assert.equal(output.positions.length, positions.length); assert.notEqual(output.positions, positions);
  assert(output.weldedVertices > 0);
  assert.equal(meshStatistics(output.positions, 0).nonManifoldEdges, 0);
  for (let i = 0; i < positions.length; i++) assert(Math.abs(output.positions[i] - positions[i]) <= 2 ** -23);
  assert.deepEqual(positions, before); assert.deepEqual(index, originalIndex); assert.deepEqual(normals, originalNormals);
  const unchanged = boxTriangles(2, 2, 2);
  assert.equal(stitchTriangleSeams(unchanged).positions, unchanged, 'Closed source buffers require no copy or normalization.');
});

test('position-only stitching refuses malformed data and oversized work without mutating source', () => {
  const positions = boxTriangles(2, 2, 2), before = positions.slice();
  const invalid = stitchTriangleSeams(positions, new Uint32Array([0, 1, 10000]));
  assert.equal(invalid.positions, positions); assert.match(invalid.warning, /index/);
  const incomplete = new Float32Array(8);
  assert.equal(stitchTriangleSeams(incomplete).positions, incomplete);
  const oversized = new Float32Array(200_000 * 9), bounded = stitchTriangleSeams(oversized);
  assert.equal(bounded.positions, oversized); assert.match(bounded.warning, /memory budget/);
  const sparse = new Float32Array(15_999_999), sparseResult = stitchTriangleSeams(sparse, new Uint16Array([0, 1, 2]));
  assert.equal(sparseResult.positions, sparse); assert.match(sparseResult.warning, /memory budget/);
  assert.deepEqual(positions, before);
});
