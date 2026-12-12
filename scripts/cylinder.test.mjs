import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { DEFAULT_CYLINDER, normalizeCylinderParameters, getCylinderParameters, createCylinderGeometry } = await load('cylinder');

test('cylinder parameter limits preserve cone tips and fit independent bevels', () => {
  const original = { ...DEFAULT_CYLINDER, topRadius: 0, height: .2, topBevel: 3, bottomBevel: 3, facets: 4.4, sweep: 180 };
  const p = normalizeCylinderParameters(original);
  assert.equal(p.topRadius, 0); assert.equal(p.topBevel, 0);
  assert.equal(p.bottomBevel, .2 * .45); assert.equal(p.facets, 4); assert.equal(p.sweep, 180);
  assert.equal(original.topBevel, 3, 'normalization does not mutate stored snapshots');
  const bounded = normalizeCylinderParameters({ topRadius: 0, bottomRadius: 0, height: -1, facets: 1000, sweep: 500 });
  assert(bounded.bottomRadius > 0); assert.equal(bounded.height, .01); assert.equal(bounded.facets, 128); assert.equal(bounded.sweep, 360);
  assert.deepEqual(normalizeCylinderParameters({ topRadius: NaN, height: Infinity }), DEFAULT_CYLINDER);
  const tiny = normalizeCylinderParameters({ topRadius: 1e-100, bottomRadius: 1e-100 });
  assert.equal(tiny.topRadius, .0001); assert.equal(tiny.bottomRadius, .0001);
});

test('cylinder metadata is per object and geometry copies Wasm before releasing the buffer', () => {
  const mesh = new THREE.Mesh(); mesh.userData = { kind: 'cylinder', cylinder: { ...DEFAULT_CYLINDER } };
  const p = getCylinderParameters(mesh); p.height = 3;
  assert.equal(getCylinderParameters(mesh).height, DEFAULT_CYLINDER.height);
  assert.equal(getCylinderParameters(new THREE.Mesh()), null);
  const memory = new WebAssembly.Memory({ initial: 1 });
  const source = new Float32Array([0,0,0, 0,0,1, 1,0,0, 0,0,1, 0,1,0, 0,0,1]);
  let freed = 0;
  const wasm = {
    memory, cylinder_float_count: () => source.length,
    cylinder_create: () => { new Float32Array(memory.buffer, 4, source.length).set(source); return 4; },
    cylinder_free: (pointer, count) => { assert.equal(pointer, 4); assert.equal(count, source.length); new Float32Array(memory.buffer, pointer, count).fill(99); freed++; },
  };
  const geometry = createCylinderGeometry(wasm, DEFAULT_CYLINDER);
  assert.equal(freed, 1); assert.equal(geometry.getAttribute('position').getX(0), 0);
  assert.equal(geometry.getAttribute('position').getX(1), 1);
  assert.equal(geometry.getAttribute('normal').getZ(2), 1);
  assert.throws(() => createCylinderGeometry({ ...wasm, cylinder_create: () => 0 }, DEFAULT_CYLINDER), /Rust/);
});
