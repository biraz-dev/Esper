import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BoxGeometry } from 'three';
import { load } from './load-typescript.mjs';

// Exercise the real browser-compatible WASI reactor, including its source-grid
// serialization and memory ABI. Native C++ tests cannot catch these boundaries.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const { instantiateVolumeKernel } = await load('volume-wasi');
const wasm = await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
const cube = new BoxGeometry(2, 2, 2).toNonIndexed();
const triangles = new Float32Array(cube.getAttribute('position').array);
cube.dispose();

function allocFloats(values) {
  const pointer = wasm.nv_alloc(values.length * 4);
  assert(pointer, 'CPU input allocation succeeds');
  new Float32Array(wasm.memory.buffer, pointer, values.length).set(values);
  return pointer;
}
function errorText() {
  const pointer = wasm.nv_error();
  const bytes = new Uint8Array(wasm.memory.buffer);
  let end = pointer;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(pointer, end));
}
function sample(grid, gridBytes, points) {
  const input = allocFloats(points), count = points.length / 3;
  const output = wasm.nv_alloc(count * 4);
  try {
    assert.equal(wasm.nv_sample(grid, gridBytes, input, count, output), 0, errorText());
    return new Float32Array(wasm.memory.buffer, output, count).slice();
  } finally {
    wasm.nv_free(input, points.length * 4);
    wasm.nv_free(output, count * 4);
  }
}
function cubeGrid(run) {
  const input = allocFloats(triangles);
  let grid = 0, bytes = 0;
  try {
    grid = wasm.nv_from_mesh(input, triangles.length / 9, .125, 4, 64 * 1024 ** 2);
    assert(grid, errorText());
    bytes = wasm.nv_result_size();
    assert(bytes > 0);
    run(grid, bytes);
  } finally {
    if (grid) wasm.nv_free(grid, bytes);
    wasm.nv_free(input, triangles.byteLength);
  }
}

test('CPU Wasm stores a genuine signed distance grid with correct signed narrow-band samples', () => {
  cubeGrid((grid, bytes) => {
    assert.equal(grid % 32, 0, 'grid buffers retain their 32-byte alignment');
    assert.equal(new DataView(wasm.memory.buffer).getBigUint64(grid, true), 0x0000000131474a53n);
    const values = sample(grid, bytes, [0, 0, 0, .9, 0, 0, 1, 0, 0, 1.1, 0, 0, 3, 0, 0]);
    const expected = [-.5, -.1, 0, .1, .5];
    values.forEach((value, i) => assert(Math.abs(value - expected[i]) < .002, `${value} should match ${expected[i]}`));
    assert(wasm.nv_peak_bytes() > bytes);
    assert(wasm.memory.buffer.byteLength <= 2048 * 1024 ** 2, 'the reactor obeys its linear-memory ceiling');
  });
});

test('compiled CPU reactor allows two GiB without preallocating the RAM allowance', async () => {
  const binary = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
  let offset = 8, maximum;
  const unsigned = () => {
    let value = 0, shift = 0, byte;
    do { byte = binary[offset++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128);
    return value;
  };
  while (offset < binary.length) {
    const section = binary[offset++], size = unsigned(), end = offset + size;
    if (section === 5) {
      assert.equal(unsigned(), 1); const flags = unsigned(); unsigned();
      assert(flags & 1, 'The WASM memory retains an explicit maximum.'); maximum = unsigned(); break;
    }
    offset = end;
  }
  assert.equal(maximum * 65_536, 2 * 1024 ** 3);
  const { createVolumeKernel } = await load('volume-kernel');
  const cpu = createVolumeKernel(wasm), memoryBefore = cpu.memoryBytes;
  const settings = { voxelSize: .125, bandVoxels: 4, previewVoxelSize: .25, exportVoxelSize: .125, memoryLimitMB: 2048 };
  const grid = cpu.convert(triangles, settings);
  assert(grid.length > 0); assert(cpu.memoryBytes < 128 * 1024 ** 2);
  assert(cpu.memoryBytes - memoryBefore < 32 * 1024 ** 2, 'A small source does not reserve two GiB.');
  const points = new Float32Array([2, 0, 0]);
  assert.throws(() => cpu.sampleExtended(grid, points, triangles, 0), /budget/);
  assert(Math.abs(cpu.sampleExtended(grid, points, triangles, 512)[0] - 1) < .002);
});

test('serialized NanoVDB bytes survive an independent allocation and sample identically', () => {
  cubeGrid((grid, bytes) => {
    const saved = new Uint8Array(wasm.memory.buffer, grid, bytes).slice();
    const copy = wasm.nv_alloc(bytes);
    assert(copy);
    try {
      new Uint8Array(wasm.memory.buffer, copy, bytes).set(saved);
      const points = [.2, -.4, .7, 1.15, .15, -.25, -1.2, -.2, .3];
      assert.deepEqual(sample(copy, bytes, points), sample(grid, bytes, points));
    } finally { wasm.nv_free(copy, bytes); }
  });
});

test('open meshes and conversions exceeding the explicit memory budget fail without trapping', () => {
  const input = allocFloats(triangles);
  try {
    assert.equal(wasm.nv_from_mesh(input, triangles.length / 9 - 1, .125, 4, 64 * 1024 ** 2), 0);
    assert.match(errorText(), /closed|watertight|edge|manifold/i);
    assert.equal(wasm.nv_from_mesh(input, triangles.length / 9, .125, 4, 1024), 0);
    assert.match(errorText(), /memory|budget|limit/i);
  } finally { wasm.nv_free(input, triangles.byteLength); }
  // Rejected work leaves the reactor usable for the next valid operation.
  cubeGrid((grid, bytes) => assert(sample(grid, bytes, [0, 0, 0])[0] < 0));
});


test('CPU distance extension recovers unsaturated distances without changing NanoVDB storage', async () => {
  const { createVolumeKernel } = await load('volume-kernel');
  const cpu = createVolumeKernel(wasm);
  const grid = cpu.convert(triangles, { voxelSize: .05, bandVoxels: 4, previewVoxelSize: .1, exportVoxelSize: .05, memoryLimitMB: 128 });
  const original = grid.slice();
  const points = new Float32Array([0, 0, 0, 1.5, 0, 0, 2, 0, 0, 2, 2, 2, .95, 0, 0, 1.025, 0, 0]);
  const stored = cpu.sample(grid, points), extended = cpu.sampleExtended(grid, points, triangles);
  assert(Math.abs(stored[0] + .2) < .001); assert(Math.abs(stored[1] - .2) < .001);
  const expected = [-1, .5, 1, Math.sqrt(3), -.05, .025];
  extended.forEach((value, index) => assert(Math.abs(value - expected[index]) < .002, `${value} should match ${expected[index]}`));
  assert.equal(extended[4], stored[4]); assert.equal(extended[5], stored[5]);
  assert.deepEqual(grid, original, 'Far-field queries leave the real narrow-band source immutable.');
  assert.throws(() => cpu.sampleExtended(grid, new Float32Array([NaN, 0, 0]), triangles), /finite/);
  assert.throws(() => cpu.sampleExtended(grid, points, triangles.subarray(0, triangles.length - 9)), /closed|edge|manifold/i);
  assert.deepEqual(cpu.sampleExtended(grid, points, triangles), extended, 'Rejected queries release their buffers and leave the reactor usable.');
});

test('oriented CPU occupancy unions overlapping shells, retains distinct coincident crossings, and preserves cavities', async () => {
  const { createVolumeKernel } = await load('volume-kernel');
  const cpu = createVolumeKernel(wasm), settings = { voxelSize: .0625, bandVoxels: 4,
    previewVoxelSize: .125, exportVoxelSize: .0625, memoryLimitMB: 128 };
  const second = triangles.slice();
  for (let i = 0; i < second.length; i += 3) { second[i] += 1; second[i + 2] = second[i + 2] * 1.5 + .5; }
  const overlap = new Float32Array(triangles.length + second.length); overlap.set(triangles); overlap.set(second, triangles.length);
  const original = overlap.slice(), points = new Float32Array([.5, 0, 0, .5, 0, 1.5, -.5, 0, 0, 1.5, 0, 0, 3, 0, 0]);
  for (let reversed = 0; reversed < 2; reversed++) {
    const grid = cpu.convert(overlap, settings), before = grid.slice();
    const values = cpu.sample(grid, points), extended = cpu.sampleExtended(grid, points, overlap);
    for (let i = 0; i < 4; i++) { assert(values[i] < 0); assert(extended[i] < 0); }
    assert(values[4] > 0); assert(Math.abs(extended[4] - 1) < .002);
    assert.deepEqual(grid, before);
    if (!reversed) assert.deepEqual(overlap, original);
    for (let i = 0; i < overlap.length; i += 9) for (let axis = 0; axis < 3; axis++) {
      [overlap[i + 3 + axis], overlap[i + 6 + axis]] = [overlap[i + 6 + axis], overlap[i + 3 + axis]];
    }
  }
  const cavity = triangles.slice(), cosine = Math.cos(.31), sine = Math.sin(.31);
  for (let i = 0; i < cavity.length; i += 3) {
    const x = cavity[i] * .5, y = cavity[i + 1] * .5;
    cavity[i] = x * cosine - y * sine; cavity[i + 1] = x * sine + y * cosine; cavity[i + 2] *= .5;
  }
  for (let i = 0; i < cavity.length; i += 9) for (let axis = 0; axis < 3; axis++) {
    [cavity[i + 3 + axis], cavity[i + 6 + axis]] = [cavity[i + 6 + axis], cavity[i + 3 + axis]];
  }
  const nested = new Float32Array(triangles.length + cavity.length); nested.set(triangles); nested.set(cavity, triangles.length);
  const grid = cpu.convert(nested, settings), values = cpu.sample(grid, new Float32Array([0, 0, 0, .9, 0, 0]));
  assert(values[0] > 0, 'An oppositely wound nested shell remains an empty cavity.');
  assert(values[1] < 0);
});
