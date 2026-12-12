import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Matrix4, Quaternion, Euler, Vector3 } from 'three';
import { load } from './load-typescript.mjs';

// Output hashes of 96 analytic SDF jobs (random primitives, blends,
// subtraction, mirrored transforms, two meshing qualities, indexed or not),
// stored in sdf-golden.json. Regenerate with UPDATE_SDF_GOLDEN=1 only for a
// change that alters geometry on purpose.
const fixture = new URL('./sdf-golden.json', import.meta.url);
const { executeSDFJob } = await load('sdf-job-executor');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;

function compute() {
  let seed = 5;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const kinds = ['sdf-sphere', 'sdf-cube', 'sdf-cone', 'sdf-cylinder', 'sdf-torus', 'sdf-polygon'];
  const lines = [];
  for (let trial = 0; trial < 24; trial++) {
    const objects = Array.from({ length: 1 + Math.floor(r() * 3) }, (_, i) => {
      const s = new Vector3(.5 + r(), .5 + r(), .5 + r()); if (r() < .3) s.x *= -1;
      const matrix = new Matrix4().compose(new Vector3(r() - .5, r() - .5, r() - .5), new Quaternion().setFromEuler(new Euler(r() * 3, r() * 3, r() * 3)), s);
      return { id: 'o' + i, kind: kinds[Math.floor(r() * kinds.length)], matrix: matrix.toArray(),
        parameters: { blend: r() * .3, operation: i && r() < .3 ? 'subtract' : 'union', bevel: r() * .1 } };
    });
    for (const settings of [{ resolution: 1, decimation: 0 }, { resolution: 2, decimation: .5 }]) for (const indexed of [false, true]) {
      try {
        const out = executeSDFJob(wasm, { objects, settings, indexed });
        lines.push(createHash('sha256').update(Buffer.concat(out.flatMap(b => [Buffer.from(b.id),
          Buffer.from(b.vertices.buffer, b.vertices.byteOffset, b.vertices.byteLength),
          b.index ? Buffer.from(b.index.buffer, b.index.byteOffset, b.index.byteLength) : Buffer.alloc(0),
          Buffer.from(String(b.limited) + (b.limitReason ?? ''))]))).digest('hex').slice(0, 16));
      } catch (error) { lines.push(`refused: ${error.message.slice(0, 50)}`); }
    }
  }
  return lines;
}

test('analytic SDF output matches the stored golden hashes', () => {
  const actual = compute();
  if (process.env.UPDATE_SDF_GOLDEN || !existsSync(fixture)) { writeFileSync(fixture, JSON.stringify(actual, null, 1) + '\n'); return; }
  const expected = JSON.parse(readFileSync(fixture, 'utf8'));
  actual.forEach((line, i) => assert.equal(line, expected[i],
    `job ${i}: output changed. If intended, regenerate with UPDATE_SDF_GOLDEN=1 and explain the change.`));
});
