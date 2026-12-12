import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

const { createVolumeKernel } = await load('volume-kernel');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { defaultVolumeSettings } = await load('volume-types');

test('a four GiB aggregate allowance is capped before crossing the native WASM32 ABI', () => {
  const memory = new WebAssembly.Memory({ initial: 1 }), calls = [], released = [];
  const positions = boxTriangles(2, 2, 2), original = positions.slice();
  const expected = Uint8Array.from({ length: 32 }, (_, i) => i);
  new Uint8Array(memory.buffer, 1024, expected.length).set(expected);
  const cpu = createVolumeKernel({ memory,
    nv_alloc: () => 32,
    nv_free: (pointer, bytes) => released.push([pointer, bytes]),
    nv_from_mesh: (_pointer, _triangles, _voxelSize, _band, maxBytes) => { calls.push(maxBytes); return 1024; },
    nv_result_size: () => expected.length,
    nv_status: () => 0,
  });
  const settings = { ...defaultVolumeSettings(2), memoryLimitMB: 4096 };
  const grid = cpu.convert(positions, settings);
  assert.deepEqual(calls, [2 * 1024 ** 3], 'Four GiB must never become zero through a 32-bit native byte argument.');
  assert.deepEqual(grid, expected); assert.deepEqual(positions, original);
  assert.deepEqual(released, [[1024, expected.length], [32, positions.byteLength]]);
});

test('a four GiB allowance still converts a real NanoVDB source without reserving four GiB', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
  const wasm = await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
  const cpu = createVolumeKernel(wasm), positions = boxTriangles(2, 2, 2), original = positions.slice();
  const settings = { voxelSize: .125, bandVoxels: 4, previewVoxelSize: .25, exportVoxelSize: .125, memoryLimitMB: 4096 };
  const grid = cpu.convert(positions, settings);
  assert.equal(new DataView(grid.buffer, grid.byteOffset, grid.byteLength).getBigUint64(0, true), 0x0000000131474a53n);
  const distances = cpu.sample(grid, new Float32Array([0, 0, 0, 1.25, 0, 0]));
  assert(distances[0] < 0); assert(distances[1] > 0);
  assert(cpu.memoryBytes < 128 * 1024 ** 2, 'The allowance remains a ceiling, not a reservation.');
  assert.deepEqual(positions, original);
});

test('distance-query limits admit Extra Fine-sized sources while preserving the native byte ceiling', () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  let next = 32, allocations = 0, observed;
  const cpu = createVolumeKernel({ memory,
    nv_alloc(bytes) {
      allocations++;
      const pointer = next; next += Math.ceil(bytes / 32) * 32;
      const pages = Math.ceil(next / 65_536) - memory.buffer.byteLength / 65_536;
      if (pages > 0) memory.grow(pages);
      return pointer;
    },
    nv_free() {},
    nv_sample_extended(_grid, _gridBytes, _triangles, triangleCount, _points, count, output, maxBytes) {
      observed = { triangleCount, maxBytes };
      new Float32Array(memory.buffer, output, count).fill(.5);
      return 0;
    },
  });
  const grid = new Uint8Array(32), positions = new Float32Array([0, 0, 0]);
  const triangles = new Float32Array(534_000 * 9);
  assert.throws(() => cpu.sampleExtended(grid, positions, triangles, 128), /budget/);
  assert.equal(allocations, 0, 'Insufficient query headroom is rejected before uploading large buffers.');
  assert.deepEqual(cpu.sampleExtended(grid, positions, triangles, 4096), new Float32Array([.5]));
  assert.deepEqual(observed, { triangleCount: 534_000, maxBytes: 2 * 1024 ** 3 });
});
