import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';
import { load } from './load-typescript.mjs';

// Output hashes of volume jobs over drags, primitives, Booleans, two volumes,
// rigid moves, a Field deformer, export and simplification, stored in
// volume-golden.json. Speed work must leave them unchanged; a change that
// alters geometry on purpose regenerates them with UPDATE_VOLUME_GOLDEN=1
// and says so in its commit.
const fixture = new URL('./volume-golden.json', import.meta.url);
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
const settings = { voxelSize: 2 / 96, previewVoxelSize: 2 / 48, exportVoxelSize: 2 / 96, bandVoxels: 4, memoryLimitMB: 2048 };
const grid = nano.convert(positions, settings, true);
const suz = (id = 'suzanne', matrix = new Matrix4(), fields = []) => ({ id, kind: 'sdf-volume', matrix: matrix.toArray(),
  parameters: { blend: .25, operation: 'union' }, volume: { source: { key: 'golden-suzanne', positions, grid }, fields, settings } });
const prim = (id, kind, matrix, parameters) => ({ id, kind, matrix: matrix.toArray(), parameters: { blend: .25, operation: 'union', ...parameters } });
const at = (x, y = .1, z = .2, s = 1) => new Matrix4().makeScale(s, s, s).setPosition(x, y, z);
const field = translation => ({ id: 'f', matrix: new Matrix4().toArray(),
  data: { radius: 1.2, strength: .6, translation: [translation, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
const scenes = {
  'small sphere drag': k => [suz(), prim('b', 'sdf-sphere', at(-.95 + k * .02, .1, 0, .35), {})],
  'big sphere drag': k => [suz(), prim('b', 'sdf-sphere', at(-1.1 + k * .02, .1, 0, 1), {})],
  'subtract': k => [suz(), prim('s', 'sdf-sphere', at(.25 + k * .01, .17, .62, .15), { operation: 'subtract', blend: .1 })],
  'intersect': k => [suz(), prim('i', 'sdf-cube', at(k * .03, 0, 0, 1.4), { operation: 'intersect', blend: .05, width: 1, height: 1, depth: 1 })],
  'primitives': k => [suz(), prim('t', 'sdf-torus', at(.6, -.3 + k * .02, 0, .5), { majorRadius: .7, tubeRadius: .25 }),
    prim('c', 'sdf-cone', at(-.7, .3, k * .02, .6), { bottomRadius: .5, topRadius: .1, height: 1, bevel: .05 }),
    prim('p', 'sdf-cube', at(0, -.8, k * .02, .5), { width: 1, height: .5, depth: 1, bevel: .1 })],
  'hard cut': k => [suz(), prim('h', 'sdf-cube', at(.6 + k * .01, 0, 0, 1), { operation: 'subtract', hardCut: true, width: 1, height: 2, depth: 2 })],
  'two volumes': k => [suz(), suz('suz2', at(.9 + k * .02, .2, 0, .8))],
  'lone moved': k => [suz('lone', new Matrix4().makeRotationY(k * .1).setPosition(k * .05, 0, 0))],
  'field deformed': k => [suz('suzanne', new Matrix4(), [field(.1 + k * .02)]), prim('b', 'sdf-sphere', at(-.9, .1, 0, .3), {})],
};
const hash = buffers => createHash('sha256').update(Buffer.concat(buffers.flatMap(b => [Buffer.from(b.id),
  Buffer.from(b.vertices.buffer, b.vertices.byteOffset, b.vertices.byteLength),
  b.index ? Buffer.from(b.index.buffer, b.index.byteOffset, b.index.byteLength) : Buffer.alloc(0)]))).digest('hex').slice(0, 16);

function compute() {
  const result = {};
  for (const [name, make] of Object.entries(scenes)) {
    clearVolumeCaches();
    const line = [];
    for (let k = 0; k < 4; k++) {
      const variants = k === 3 ? [['preview', 0], ['export', 0], ['preview', .5]] : k === 2 ? [['preview', 0], ['preview', .8]] : [['preview', 0]];
      for (const [quality, decimation] of variants) {
        const job = { objects: make(k), quality, settings: { resolution: 1, decimation }, indexed: true };
        try { line.push(hash(executeVolumeJob(rust, nano, job))); } catch (error) { line.push(`refused: ${error.message.slice(0, 60)}`); }
      }
    }
    result[name] = line;
  }
  return result;
}

test('volume job output matches the stored golden hashes', () => {
  const actual = compute();
  if (process.env.UPDATE_VOLUME_GOLDEN || !existsSync(fixture)) {
    writeFileSync(fixture, JSON.stringify(actual, null, 2) + '\n');
    return;
  }
  const expected = JSON.parse(readFileSync(fixture, 'utf8'));
  for (const name of Object.keys(scenes)) assert.deepEqual(actual[name], expected[name],
    `${name}: output changed. If intended, regenerate with UPDATE_VOLUME_GOLDEN=1 and explain the change.`);
});
