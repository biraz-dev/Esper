import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Matrix4 } from 'three';
import { load } from './load-typescript.mjs';

// A deformed primitive beside a volume is sampled as its undeformed twin
// would be: deforming it must not make the whole component (here Suzanne
// and a sphere) many times finer, and so many times slower.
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
const settings = { voxelSize: 2 / 96, previewVoxelSize: 2 / 48, exportVoxelSize: 2 / 96, bandVoxels: 4, memoryLimitMB: 1024 };
const grid = nano.convert(positions, settings, true);
function enclosed({ vertices: v, index }) {
  let volume = 0;
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i], index[i + 1], index[i + 2]].map(k => [v[k * 6], v[k * 6 + 1], v[k * 6 + 2]]);
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return volume;
}
const bytesOf = ({ vertices, index }) => Buffer.concat([Buffer.from(vertices.buffer, vertices.byteOffset, vertices.byteLength),
  ...(index ? [Buffer.from(index.buffer, index.byteOffset, index.byteLength)] : [])]);
function run(quality, deformed) {
  clearVolumeCaches();
  // A small real push (the ball's side nearest the Field's centre rises by
  // at most 0.0065, a sixtieth of its radius): a Field at rest or of no
  // strength bends nothing, and the ball is then meshed as the shape
  // itself, which would test nothing here.
  const sphere = { id: 'ball', kind: 'sdf-sphere', matrix: new Matrix4().makeScale(.4, .4, .4).setPosition(-.9, .1, 0).toArray(), parameters: { blend: .25, operation: 'union' },
    ...(deformed ? { deformation: [{ id: 'field', kind: 'field', matrix: new Matrix4().toArray(), data: { radius: 1.2, strength: 1, translation: [0, .01, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }] } : {}) };
  const out = executeVolumeJob(rust, nano, { quality, settings: { resolution: 1, decimation: 0 }, indexed: true, objects: [
    { id: 'suzanne', kind: 'sdf-volume', matrix: new Matrix4().toArray(), parameters: { blend: .25, operation: 'union' }, volume: { source: { key: 'deformed-test', positions, grid }, fields: [], settings } }, sphere] });
  const ball = out.find(b => b.id === 'ball');
  return { cells: out.find(b => b.volume)?.volume.metrics.cells, ball: enclosed(ball), bytes: bytesOf(ball) };
}

test('a deformed primitive beside a volume samples like its undeformed twin', () => {
  for (const quality of ['preview', 'export']) {
    const twin = run(quality, false), deformed = run(quality, true);
    // The ball is bent, so it is sampled as a deformed primitive (bent,
    // converted to a grid, sampled beside the volume), not meshed as its twin.
    assert(!deformed.bytes.equals(twin.bytes), `${quality}: the ball is bent, not meshed as its twin`);
    assert(deformed.cells <= twin.cells, `${quality}: ${deformed.cells} samples, its twin ${twin.cells}`);
    assert(Math.abs(deformed.ball / twin.ball - 1) < .01, `${quality}: enclosed ${deformed.ball} against ${twin.ball}`);
  }
});

test('a shape a Field\'s sphere misses is meshed as the shape itself, as it is without the Field', () => {
  // A Field bound to two shapes (or set in a group) and moved to push one
  // bends nothing of the other, which was meshed all the same, bent by
  // nothing, converted to a grid and sampled again: three to five times
  // the time, and not the shape's own mesh.
  const push = { id: 'push', kind: 'field', matrix: new Matrix4().makeTranslation(-3, 0, 0).toArray(),
    data: { radius: 1.5, strength: 1, translation: [0, .5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  const ball = { id: 'ball', kind: 'sdf-sphere', matrix: new Matrix4().makeTranslation(-3, 0, 0).toArray(), parameters: { blend: 0, operation: 'union' },
    deformation: [push] };
  const box = bound => ({ id: 'box', kind: 'sdf-cube', matrix: new Matrix4().makeRotationY(.3).setPosition(3, 0, 0).toArray(),
    parameters: { blend: 0, operation: 'union', width: 2, height: 2, depth: 2 }, ...(bound ? { deformation: [push] } : {}) });
  for (const quality of ['preview', 'export']) {
    const mesh = bound => {
      clearVolumeCaches();
      return executeVolumeJob(rust, nano, { quality, settings: { resolution: 2, decimation: 0 }, indexed: true, objects: [ball, box(bound)] });
    };
    const [alone, both] = [mesh(false), mesh(true)];
    const of = (out, id) => bytesOf(out.find(buffer => buffer.id === id));
    assert(of(both, 'box').equals(of(alone, 'box')), `${quality}: the box is its own mesh`);
    assert(of(both, 'ball').equals(of(alone, 'ball')), `${quality}: the ball is bent as before`);
    // Still counted as applied, as before: the page bends neither again.
    assert.deepEqual(both.find(buffer => buffer.id === 'box').appliedModifiers, ['push'], quality);
  }
});
