import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Matrix4 } from 'three';
import { load } from './load-typescript.mjs';

// Settled and export jobs take exact distances near a volume's surface
// (rust/src/field.rs `Plan::exact_near`); drag previews keep the grid's
// trilinear estimate. Samples of the two kinds share a cache, keyed apart:
// a settle after a drag must match a settle from cold caches.
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, clearVolumeCaches } = await load('volume');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const suzanne = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
const packed = new Float32Array(suzanne.buffer.slice(suzanne.byteOffset, suzanne.byteOffset + suzanne.byteLength));
const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
const positions = repairMesh({ positions: raw }).positions;
const settings = { voxelSize: 2 / 64, previewVoxelSize: 2 / 64, exportVoxelSize: 2 / 64, bandVoxels: 4, memoryLimitMB: 2048 };
const grid = nano.convert(positions, settings, true);
const objects = x => [
  { id: 's', kind: 'sdf-volume', matrix: new Matrix4().toArray(), parameters: { blend: .2, operation: 'union' },
    volume: { source: { key: 'exact-near-suzanne', positions, grid }, fields: [], settings } },
  { id: 'b', kind: 'sdf-sphere', matrix: new Matrix4().makeScale(.4, .4, .4).setPosition(x, .1, 0).toArray(), parameters: { blend: .2, operation: 'union' } }];
const run = (x, extra) => executeVolumeJob(rust, nano, { objects: objects(x), quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true, ...extra });
const hash = buffers => createHash('sha256').update(Buffer.concat(buffers.map(b => Buffer.from(b.vertices.buffer, b.vertices.byteOffset, b.vertices.byteLength)))).digest('hex');

test('a settle after a drag matches a settle from cold caches', () => {
  clearVolumeCaches();
  const cold = hash(run(-1));
  clearVolumeCaches();
  for (const x of [-1.1, -1.05, -1]) run(x, { interactive: 2 });
  assert.equal(hash(run(-1)), cold);
});

test('a drag after a settle matches a drag from cold caches', () => {
  clearVolumeCaches();
  const cold = hash(run(-1, { interactive: 2 }));
  clearVolumeCaches();
  run(-1);
  assert.equal(hash(run(-1, { interactive: 2 })), cold);
});
