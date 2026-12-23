import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// `npm run wasm` builds the cage engine (cage/, the lab's crate) as a module of its own beside
// Esper's: src/generated/cage.wasm with WebAssembly SIMD and cage-plain.wasm without, both
// without the engine's optional project parts. Esper's own module stays without SIMD.
const root = new URL('../', import.meta.url);
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const module = name => new WebAssembly.Module(readFileSync(new URL(`src/generated/${name}`, root)));

// The features a module was compiled with, from the "target_features" section Rust writes.
function features(compiled) {
  const [section] = WebAssembly.Module.customSections(compiled, 'target_features');
  const bytes = new Uint8Array(section);
  let at = 0;
  const number = () => {
    let value = 0, shift = 0, byte;
    do { byte = bytes[at++]; value |= (byte & 0x7f) << shift; shift += 7; } while (byte & 0x80);
    return value;
  };
  const used = new Set();
  for (let count = number(); count > 0; count--) {
    const prefix = String.fromCharCode(bytes[at++]), length = number();
    const name = new TextDecoder().decode(bytes.subarray(at, at + length));
    at += length;
    if (prefix === '+') used.add(name);
  }
  return used;
}

test('npm run wasm builds the cage engine with SIMD and plain, and Esper keeps its own without', () => {
  const simd = module('cage.wasm'), plain = module('cage-plain.wasm');
  assert.equal(features(simd).has('simd128'), true);
  assert.equal(features(plain).has('simd128'), false);
  assert.equal(features(module('sphere.wasm')).has('simd128'), false);
  for (const [name, compiled] of [['cage.wasm', simd], ['cage-plain.wasm', plain]]) {
    const calls = new Set(WebAssembly.Module.exports(compiled).map(entry => entry.name));
    // The calls a drag and its settled grid need, as the lab's page makes them, and the
    // true-distance pass's (cage/true_distance.rs), the depth it keeps beside the surface and how
    // many values there it reads itself among them.
    const missing = ['memory', 'input_ptr', 'junction_input', 'prepare', 'prepare_for_view', 'prepare_exact_edit',
      'field', 'grid_size', 'grid_spacing', 'orbit_distances', 'chart_indices', 'chart_vertices', 'project_charts',
      'project_contact_charts', 'subdivision_plan', 'subdivision_evaluate', 'grid_origin', 'true_distances',
      'true_distance_kept', 'true_distance_replaced',
    ].filter(call => !calls.has(call));
    assert.equal(missing.join(', '), '', `${name} lacks calls`);
    // Without the project parts: none of the calls only they bring (Signed Extrude's, for one).
    assert.equal(calls.has('inward_begin'), false, `${name} has the project parts`);
  }
});
