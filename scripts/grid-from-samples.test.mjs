import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';

// A Cage's grid of distances in a converted mesh's form (rust/src/volume/samples.rs),
// made through the geometry module as the cage helper makes it: each node where the
// cage engine put it, in millimetres, its values kept as they are (the header says so,
// and the field reads them near the surface as they are: rust/src/field.rs).

const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));

/** A ball of `radius` about `centre`, sampled x fastest at `dims` nodes from `origin`, `spacing` apart. */
function ball(radius, centre, dims, origin, spacing) {
  const values = new Float32Array(dims[0] * dims[1] * dims[2]);
  for (let k = 0, n = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) for (let i = 0; i < dims[0]; i++, n++) {
    const p = [i, j, k].map((c, axis) => origin[axis] + spacing * c - centre[axis]);
    values[n] = Math.hypot(...p) - radius;
  }
  return values;
}

test('a cage grid made by the geometry module holds each node in millimetres, its values kept', () => {
  const dims = [11, 9, 7], origin = [-0.5, -0.4, -0.3], spacing = 0.1, scale = 25;
  const values = ball(0.25, [0.02, -0.01, 0.03], dims, origin, spacing);
  const grid = nano.gridFromSamples(values, dims, origin, spacing, scale);
  const header = new DataView(grid.buffer, grid.byteOffset, grid.byteLength);
  assert.equal(header.getUint32(28, true), 1, 'its values are kept');
  const [minX, minY, minZ, maxX, maxY, maxZ, voxel, band] = nano.meta(grid);
  assert.ok(Math.abs(voxel - 2.5) < 1e-6 && Math.abs(band - 32.5) < 1e-5, `voxel ${voxel}, band ${band}`);
  // Every node lies within the band of so small a ball: the grid is held whole.
  const box = [minX, minY, minZ, maxX, maxY, maxZ], expected = [...origin.map(o => o * scale), ...origin.map((o, a) => (o + spacing * dims[a]) * scale)];
  assert.ok(box.every((value, i) => Math.abs(value - expected[i]) < 1e-4), `${box} for ${expected}`);
  const points = new Float32Array(values.length * 3);
  for (let k = 0, n = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) for (let i = 0; i < dims[0]; i++, n++) {
    points.set([i, j, k].map((c, axis) => (origin[axis] + spacing * c) * scale), n * 3);
  }
  const read = nano.sample(grid, points);
  let wrong = 0;
  for (let n = 0; n < values.length; n++) if (Math.abs(read[n] - values[n] * scale) > 1e-4) wrong++;
  assert.equal(wrong, 0, 'nodes read wrong');
});

test('samples that make no grid are refused with a reason', () => {
  const dims = [4, 4, 4], values = ball(0.1, [0.15, 0.15, 0.15], dims, [0, 0, 0], 0.1);
  assert.throws(() => nano.gridFromSamples(values.subarray(1), dims, [0, 0, 0], 0.1, 25), /not a grid of distances/);
  assert.throws(() => nano.gridFromSamples(new Float32Array(64).fill(9), dims, [0, 0, 0], 0.1, 25), /holds no surface/);
  assert.ok(nano.gridFromSamples(values, dims, [0, 0, 0], 0.1, 25).byteLength > 128);
});
