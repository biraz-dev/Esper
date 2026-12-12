import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const { meshSDF, sdfSeed, normalizeSDFMeshing } = await load('sdf');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;

function tiltedCube() {
  const mesh = new THREE.Mesh(sdfSeed()); mesh.uuid = 'cube'; mesh.rotation.set(.3, .4, .5);
  mesh.userData = { kind: 'sdf-cube', sdf: { blend: 0, operation: 'union' } }; mesh.updateMatrixWorld(true);
  return mesh;
}
const positions = (surfaces) => [...surfaces.values()].map(g => Array.from(g.getAttribute('position').array));

test('fast drag is kept only when turned on', () => {
  assert.deepEqual(normalizeSDFMeshing({ resolution: 2, decimation: 0 }), { resolution: 2, decimation: 0 });
  assert.deepEqual(normalizeSDFMeshing({ resolution: 2, decimation: 0, fastDrag: false }), { resolution: 2, decimation: 0 });
  assert.deepEqual(normalizeSDFMeshing({ resolution: 2, decimation: 0, fastDrag: true }), { resolution: 2, decimation: 0, fastDrag: true });
});

test('fast drag skips crease sharpening in drag previews only, and settled meshes stay sharp', () => {
  const cube = tiltedCube();
  const settled = positions(meshSDF(wasm, [cube], { resolution: 1 }));
  // The setting alone does not change a settled mesh.
  assert.deepEqual(positions(meshSDF(wasm, [cube], { resolution: 1, fastDrag: true })), settled);
  const sharpDrag = positions(meshSDF(wasm, [cube], { resolution: 1 }, undefined, 2, true));
  const fastDrag = positions(meshSDF(wasm, [cube], { resolution: 1, fastDrag: true }, undefined, 2, true));
  assert.notDeepEqual(fastDrag, sharpDrag, 'the fast preview is the unsharpened mesh');
  // Sharpening is back on for the next settled mesh.
  assert.deepEqual(positions(meshSDF(wasm, [cube], { resolution: 1 })), settled);
});
