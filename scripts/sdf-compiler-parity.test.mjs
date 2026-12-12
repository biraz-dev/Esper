import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { executeSDFJob } = await load('sdf-job-executor');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
// Exact opt-level=s baseline output: compiler tuning must not change geometry.
// Updated when analytic vertices moved to the field's exact zeros (sharp-edge work),
// and when exact fields took a shorter, one-sided normal step (2026-11-01:
// normals only; positions and topology unchanged).
const expected = {
  "torus-pair": "f57ab556facb59f2dc63725069b3a91a09e9f519cf32281903b3fc3678786beb",
  "three": "c140c9517dd004e47fd098e6b64dcaa52f0818471d5daeae5aa45d779f806643",
  "pair": "063fe6e01ca144270e68623c4b3dbf2eac1f2341b3bd5592a10ca5a65827e43e",
  "sphere": "d91f5313cca050a1ecacec8c9772430086fd028214ae121dcd5e08c39cd21964"
};
for (const [fixture, hash] of Object.entries(expected)) test(`compiler profile preserves ${fixture} positions, normals and topology`, () => {
  const count = fixture === 'sphere' ? 1 : fixture === 'three' ? 3 : 2;
  const job = { objects: Array.from({ length: count }, (_, i) => ({ id: 'obj' + i,
    kind: fixture === 'torus-pair' ? 'sdf-torus' : 'sdf-sphere',
    matrix: new THREE.Matrix4().makeTranslation(i * .8, 0, 0).toArray(),
    parameters: { blend: .25, operation: 'union' } })), settings: { resolution: 1, decimation: 0 }, indexed: true };
  const actual = createHash('sha256');
  for (const buffer of executeSDFJob(wasm, job)) {
    actual.update(new Uint8Array(buffer.vertices.buffer, buffer.vertices.byteOffset, buffer.vertices.byteLength));
    if (buffer.index) actual.update(new Uint8Array(buffer.index.buffer, buffer.index.byteOffset, buffer.index.byteLength));
  }
  assert.equal(actual.digest('hex'), hash);
});
