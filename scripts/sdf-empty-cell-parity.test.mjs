import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'pipe' });
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
// Baseline b3da189 Wasm output: protect exact positions, normals, winding and
// zero ties while moving pure coordinate work behind empty-cell rejection.
// These are numerical fixtures, not a claim that sub-grid features are resolved.
const fixtures = [
  ['sparse-sphere', 13608, 'f9cd6807d3eb1f8f09241b9be70cd6dd6ec1b9db7f199788f7a8237a9bc93d95'],
  ['grid-plane', 10878, '59b173579e407d6d1a5ff01610c2b6992dc580ceb888cecd3d836ba387625053'],
  ['thin-box', 9912, '52a30ee7a88924f1e3ab16da9fc58cb9d8a3ba664fa4b7b5c89172fd405260fa'],
  ['empty', 0, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
];
for (const [name, expectedCount, expectedHash] of fixtures) test(`empty-cell work preserves baseline ${name} sample extraction bytes`, () => {
  const n = 17, values = new Float32Array(n ** 3); let i = 0;
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const p = [x, y, z].map(v => -4 + v * .5);
    values[i++] = name === 'sparse-sphere' ? Math.hypot(...p) - 1.125 : name === 'grid-plane' ? p[1]
      : name === 'thin-box' ? Math.max(Math.abs(p[0]) - 1.25, Math.abs(p[1]) - .25, Math.abs(p[2]) - 1.25) : 1;
  }
  const input = wasm.sdf_alloc(values.length), bounds = wasm.sdf_alloc(6); let output = 0, count = 0;
  try {
    new Float32Array(wasm.memory.buffer, input, values.length).set(values);
    new Float32Array(wasm.memory.buffer, bounds, 6).set([-4, -4, -4, 4, 4, 4]);
    output = wasm.sdf_mesh_samples(input, n, n, n, bounds); count = wasm.sdf_result_count();
    assert.equal(wasm.sdf_result_status(), 0); assert.equal(count, expectedCount);
    const bytes = output ? new Uint8Array(wasm.memory.buffer, output, count * 4) : new Uint8Array();
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedHash);
  } finally {
    if (output) wasm.sdf_result_free(output, count);
    wasm.sdf_free(input, values.length); wasm.sdf_free(bounds, 6);
  }
});
