import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// What leaves Esper takes the care that makes it print ready (sharpening's
// holds, its print check of changed triangles, its needle refusal and the
// rest: rust/src/sharp.rs Options::export); the view the owner works in
// must not change or slow down for it. A settled preview of a converted
// mesh meets a primitive at a crisp crease here, by a hard cut, an added
// cube and an unmarked cutter with no blend: each must be what the kernel
// of 13 December (main at d2797a0, before that care) gave, to the byte.
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, clearVolumeCaches } = await load('volume');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));

// A ball of radius 10, and one hollowed to a wall of 2 (a second ball
// inside, turned inward), converted at 0.2.
const ball = (radius, inward) => {
  const out = Float32Array.from(new THREE.IcosahedronGeometry(radius, 24).getAttribute('position').array);
  if (inward) for (let i = 0; i < out.length; i += 9) for (let k = 0; k < 3; k++) [out[i + 3 + k], out[i + 6 + k]] = [out[i + 6 + k], out[i + 3 + k]];
  return out;
};
const solid = ball(10), outer = ball(10), inner = ball(8, true);
const hollow = new Float32Array(outer.length + inner.length); hollow.set(outer); hollow.set(inner, outer.length);
const settings = { voxelSize: 0.2, previewVoxelSize: 0.4, exportVoxelSize: 0.2, bandVoxels: 4, memoryLimitMB: 2048 };
const grids = { solid: nano.convert(solid, settings, true), hollow: nano.convert(hollow, settings, true) };
const converted = kind => ({ id: kind, kind: 'sdf-volume', matrix: new THREE.Matrix4().toArray(), parameters: { blend: 0, operation: 'union' },
  volume: { source: { key: `settled-preview-${kind}`, positions: kind === 'solid' ? solid : hollow, grid: grids[kind] }, fields: [], settings } });
const cube = (id, position, turn, parameters) => ({ id, kind: 'sdf-cube',
  matrix: new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...turn)).setPosition(...position).toArray(),
  parameters: { blend: 0, operation: 'union', width: 20, height: 20, depth: 20, ...parameters } });
const hard = { operation: 'subtract', hardCut: true };
const cuts = [cube('c1', [0, 16.3, 0.4], [0.31, 0, 0.17], hard), cube('c2', [15.7, 0.2, 0.3], [0, 0.23, 0.41], hard),
  cube('c3', [0.3, -0.2, -16.1], [0.13, 0.37, 0], hard)];
// Each scene, and its settled preview's hash from main's kernel.
const scenes = {
  'hollow, 1 hard cut': [[converted('hollow'), cuts[0]], '4cee40660cb307b3'],
  'hollow, 2 hard cuts': [[converted('hollow'), ...cuts.slice(0, 2)], 'f54a97db1988bf22'],
  'hollow, 3 hard cuts': [[converted('hollow'), ...cuts], 'ccdbe13e8c2b9c9e'],
  'ball and an added cube, no cut': [[converted('solid'), cube('a', [9, 3.1, 2.3], [0.2, 0.3, 0.1], { width: 8, height: 8, depth: 8 })], '4f2be89e4b07970b'],
  'ball and an unmarked cutter with no blend': [[converted('solid'), cube('u', [0, 15.2, 0.3], [0.27, 0, 0.11], { operation: 'subtract' })], 'f546bfd4636fce43'],
  'ball alone': [[converted('solid')], '09c3184c826827c6'],
};
const hash = buffers => createHash('sha256').update(Buffer.concat(buffers.flatMap(b => [Buffer.from(b.id),
  Buffer.from(b.vertices.buffer, b.vertices.byteOffset, b.vertices.byteLength),
  b.index ? Buffer.from(b.index.buffer, b.index.byteOffset, b.index.byteLength) : Buffer.alloc(0)]))).digest('hex').slice(0, 16);

for (const [name, [objects, expected]] of Object.entries(scenes)) {
  test(`a settled preview is meshed as before the export's care: ${name}`, () => {
    clearVolumeCaches();
    const job = { objects, quality: 'preview', settings: { resolution: 2, decimation: 0 }, indexed: true };
    assert.equal(hash(executeVolumeJob(rust, nano, job)), expected);
  });
}
