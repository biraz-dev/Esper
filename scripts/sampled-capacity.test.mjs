import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { meshStatistics } from './volume-experiment-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;

test('the actual WASM sampled mesher accepts a closed sphere above the old four-million-cell ceiling', () => {
  const dims = [169, 165, 149], count = dims.reduce((total, axis) => total * axis, 1);
  const cells = dims.reduce((total, axis) => total * (axis - 1), 1);
  assert(cells > 4_000_000 && cells < 8_000_000);
  const radius = .45;
  const pointer = wasm.sdf_alloc(count), bounds = wasm.sdf_alloc(6);
  assert(pointer); assert(bounds);
  let result = 0, resultCount = 0;
  try {
    new Float32Array(wasm.memory.buffer, bounds, 6).set([-1, -1, -1, 1, 1, 1]);
    const values = new Float32Array(wasm.memory.buffer, pointer, count);
    let offset = 0;
    for (let z = 0; z < dims[2]; z++) for (let y = 0; y < dims[1]; y++) for (let x = 0; x < dims[0]; x++) {
      values[offset++] = Math.hypot(x / (dims[0] - 1) * 2 - 1, y / (dims[1] - 1) * 2 - 1, z / (dims[2] - 1) * 2 - 1) - radius;
    }
    const before = values.slice();
    result = wasm.sdf_mesh_samples(pointer, ...dims, bounds); resultCount = wasm.sdf_result_count();
    assert.equal(wasm.sdf_result_status(), 0); assert(result); assert(resultCount > 0);
    const packed = new Float32Array(wasm.memory.buffer, result, resultCount);
    const positions = new Float32Array(resultCount / 7 * 3);
    for (let i = 0, j = 0; i < packed.length; i += 7, j += 3) {
      positions.set(packed.subarray(i, i + 3), j);
      assert(Math.abs(Math.hypot(packed[i + 3], packed[i + 4], packed[i + 5]) - 1) < 2e-5);
      assert.equal(packed[i + 6], 0);
    }
    const stats = meshStatistics(positions, 0);
    assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
    assert(Math.abs(stats.signedVolume - 4 / 3 * Math.PI * radius ** 3) < .001);
    assert.deepEqual(new Float32Array(wasm.memory.buffer, pointer, count), before, 'Meshing keeps the source samples immutable.');
  } finally {
    if (result && resultCount) wasm.sdf_result_free(result, resultCount);
    wasm.sdf_free(pointer, count); wasm.sdf_free(bounds, 6);
  }
});

test('the actual WASM sampled mesher rejects oversized dimensions before reading input', () => {
  const bounds = wasm.sdf_alloc(6);
  try {
    new Float32Array(wasm.memory.buffer, bounds, 6).set([-1, -1, -1, 1, 1, 1]);
    // Address 1 is deliberately not a valid allocated input. The dimension
    // guard must refuse the grid before constructing or reading its slice.
    assert.equal(wasm.sdf_mesh_samples(1, 202, 202, 202, bounds), 0);
    assert.equal(wasm.sdf_result_status(), 1); assert.equal(wasm.sdf_result_count(), 0);
  } finally { wasm.sdf_free(bounds, 6); }
});
