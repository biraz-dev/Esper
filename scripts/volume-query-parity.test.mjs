import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
// Baseline bytes for multi-level BVH ties, thin shells and near/far queries.
const expected = {
  "0.0001/false": "e06cad7245e9150ced2ca2feb755d2a6049e6f87fe4e36fc6be9b90355112480",
  "0.0001/true": "78412a0a225209d8f099d0d6024c4a0bd061982f91a3ea3bce74b4c86e10358e",
  "1/false": "aab466ee229288cb6e56d9ae6ee8e8f20874a7531f679f1e1973b34de495a543",
  "1/true": "3cc23fb9b176c04e666d1a7da0af643f5d550509142823658773e61fd87cd59d",
  "10000/false": "db24ebc4f6f5c060962109bcd2ec86a80536dc333197a89bbf2211e51f447b34",
  "10000/true": "940cb654f4c84554de463e3609cefc8c3b45d062952d5e1ebc895e398e1a3bb8"
};
for (const scale of [1e-4, 1, 1e4]) for (const thin of [false, true]) {
  test(`exact extended queries preserve scale ${scale}, thin ${thin}`, () => {
    const source = boxTriangles(), triangles = new Float32Array(source.length * 5);
    for (let k = 0; k < 5; k++) for (let i = 0; i < source.length; i += 3) {
      const j = k * source.length + i;
      triangles[j] = (source[i] + k * 14) * scale;
      triangles[j + 1] = source[i + 1] * scale;
      triangles[j + 2] = source[i + 2] * (thin ? .05 : 1) * scale;
    }
    const grid = nano.convert(triangles, { voxelSize: .25 * scale, bandVoxels: 4, memoryLimitMB: 512 });
    const points = [];
    for (let x = -10; x <= 70; x += 2) for (let y = -8; y <= 8; y += 2) {
      for (const z of [-8, -3, -.15, 0, .15, 3, 8]) points.push(x * scale, y * scale, z * scale);
    }
    const queries = new Float32Array(points), hash = values => createHash('sha256').update(values).digest('hex');
    const gridHash = hash(grid), meshHash = hash(triangles);
    assert.equal(hash(nano.sampleExtended(grid, queries, triangles, 512)), expected[`${scale}/${thin}`]);
    const memory = nano.memoryBytes;
    assert.throws(() => nano.sampleExtended(grid, queries, triangles, 0), /budget/i);
    for (let repeat = 0; repeat < 3; repeat++) {
      assert.equal(hash(nano.sampleExtended(grid, queries, triangles, 512)), expected[`${scale}/${thin}`]);
      assert.equal(nano.memoryBytes, memory, 'repeated queries reuse the allocated Wasm heap');
    }
    assert.equal(hash(grid), gridHash); assert.equal(hash(triangles), meshHash);
  });
}
