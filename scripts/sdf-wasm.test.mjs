import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Test the actual browser ABI, not just native Rust or a Wasm-shaped fixture.
// A stale generated file would otherwise hide float-width/allocation regressions.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const { instance } = await WebAssembly.instantiate(readFileSync(new URL('../rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm', import.meta.url)));
const wasm = instance.exports;
const { meshSDF, createSDF, sdfSeed } = await load('sdf');
const { createModifiers, sourceGeometry } = await load('modifiers');
const { normalizeField } = await load('field');

function primitive(kind = 'sphere', position = [0, 0, 0], blend = .25, id) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: `sdf-${kind}`, sdf: { blend }, shading: 'white' };
  mesh.position.fromArray(position);
  if (id) mesh.uuid = id;
  return mesh;
}
function bounds(geometry) { geometry.computeBoundingBox(); return geometry.boundingBox; }
function validSurface(geometry) {
  const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
  assert(positions.count > 0); assert.equal(positions.count % 3, 0); assert.equal(normals.count, positions.count);
  for (let i = 0; i < positions.count; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(positions, i), n = new THREE.Vector3().fromBufferAttribute(normals, i);
    assert(p.toArray().every(Number.isFinite));
    assert(Math.abs(n.length() - 1) < 2e-5, 'finite unit normals cross the real Wasm boundary');
  }
}
function signedVolume(geometry) {
  const positions = geometry.getAttribute('position');
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let volume = 0;
  for (let i = 0; i < positions.count; i += 3) {
    a.fromBufferAttribute(positions, i); b.fromBufferAttribute(positions, i + 1); c.fromBufferAttribute(positions, i + 2);
    volume += a.dot(b.cross(c)) / 6;
  }
  return volume;
}

test('real Wasm float allocation, meshing, and freeing remain valid across repeated calls', () => {
  for (let iteration = 0; iteration < 9; iteration++) {
    const input = wasm.sdf_alloc(19), limits = wasm.sdf_alloc(6);
    assert(input); assert(limits);
    let result = 0, count = 0;
    try {
      // These are deliberately Float32 writes. An incorrectly inferred f64
      // allocator can appear correct in native tests while corrupting this ABI.
      new Float32Array(wasm.memory.buffer, input, 19).set([iteration % 3, .25, 1, ...new THREE.Matrix4().elements]);
      new Float32Array(wasm.memory.buffer, limits, 6).set([-1.3, -1.3, -1.3, 1.3, 1.3, 1.3]);
      result = wasm.sdf_build(input, 1, limits, .15); count = wasm.sdf_result_count();
      assert(result); assert(count > 0); assert.equal(count % 21, 0);
      const values = new Float32Array(wasm.memory.buffer, result, count).slice();
      assert(values.every(Number.isFinite));
      for (let i = 0; i < values.length; i += 7) {
        assert(Math.abs(Math.hypot(values[i + 3], values[i + 4], values[i + 5]) - 1) < 2e-5);
        assert.equal(values[i + 6], 0);
      }
    } finally {
      if (result) wasm.sdf_result_free(result, count);
      wasm.sdf_free(input, 19); wasm.sdf_free(limits, 6);
    }
  }
});

test('real SDF sphere, cube, and capped cone have expected bounds, normals, and outward volume', () => {
  const cases = [
    ['sphere', [-1, -1, -1], [1, 1, 1], 4 * Math.PI / 3],
    ['cube', Array(3).fill(-1 / Math.sqrt(3)), Array(3).fill(1 / Math.sqrt(3)), 8 / (3 * Math.sqrt(3))],
    ['cone', [-.75, -1, -.75], [.75, 1, .75], Math.PI * .75 ** 2 * 2 / 3],
  ];
  for (const [kind, low, high, expectedVolume] of cases) {
    const mesh = primitive(kind), geometry = meshSDF(wasm, [mesh]).get(mesh);
    try {
      validSurface(geometry);
      const box = bounds(geometry);
      box.min.toArray().forEach((value, axis) => assert(Math.abs(value - low[axis]) < .04));
      box.max.toArray().forEach((value, axis) => assert(Math.abs(value - high[axis]) < .04));
      assert(Math.abs(signedVolume(geometry) - expectedVolume) < expectedVolume * .06, `${kind} encloses the expected outward volume`);
    } finally { geometry.dispose(); }
  }
});

test('real smooth union creates a bridge across a small gap; zero blend preserves the gap', () => {
  for (const blend of [0, .5]) {
    const meshes = [primitive('sphere', [0, 0, 0], blend, 'a'), primitive('sphere', [2.05, 0, 0], blend, 'b')];
    const surfaces = meshSDF(wasm, meshes);
    let touchesCenterPlane = 0;
    try {
      for (const [mesh, geometry] of surfaces) {
        validSurface(geometry);
        const positions = geometry.getAttribute('position');
        for (let i = 0; i < positions.count; i += 3) {
          const xs = [0, 1, 2].map(offset => positions.getX(i + offset) + mesh.position.x);
          if (Math.min(...xs) <= 1.025 + 1e-5 && Math.max(...xs) >= 1.025 - 1e-5) touchesCenterPlane++;
        }
      }
      if (blend === 0) assert.equal(touchesCenterPlane, 0, 'hard union keeps two disconnected spheres');
      else assert(touchesCenterPlane > 0, 'positive blend produces a continuous connecting surface');
    } finally { surfaces.forEach(geometry => geometry.dispose()); }
  }
});

test('real mirrored and rotated SDF geometry keeps outward local winding and smooth normals', () => {
  const mesh = primitive('sphere', [3, -2, 5]); mesh.scale.set(-1.7, .8, 1.2); mesh.rotation.set(.3, -.6, .4);
  const geometry = meshSDF(wasm, [mesh]).get(mesh);
  try {
    validSurface(geometry);
    assert(signedVolume(geometry) > 3.8, 'negative object scale must not reverse local geometry winding');
    const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
    for (let i = 0; i < positions.count; i += 3) {
      a.fromBufferAttribute(positions, i); b.fromBufferAttribute(positions, i + 1); c.fromBufferAttribute(positions, i + 2);
      n.fromBufferAttribute(normals, i);
      assert(b.sub(a).cross(c.sub(a)).dot(n) >= -1e-8, 'face winding agrees with its normal before Three handles reflection');
    }
  } finally { geometry.dispose(); }
});

test('real nonuniform and sheared SDF transforms preserve the implicit sphere surface', () => {
  for (const shear of [0, .7]) {
    const mesh = primitive();
    mesh.matrixAutoUpdate = false;
    mesh.matrix.set(2, shear, 0, 4, 0, .6, .15, -3, 0, 0, 1.3, 2, 0, 0, 0, 1);
    mesh.matrixWorldNeedsUpdate = true;
    const geometry = meshSDF(wasm, [mesh]).get(mesh);
    try {
      validSurface(geometry);
      const positions = geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        const radius = new THREE.Vector3().fromBufferAttribute(positions, i).length();
        assert(radius > .97 && radius < 1.001, 'meshing transformed distance estimates preserves the analytic zero surface');
      }
      const box = bounds(geometry);
      for (const value of [...box.min.toArray(), ...box.max.toArray()]) assert(Math.abs(Math.abs(value) - 1) < .04);
      assert(Math.abs(signedVolume(geometry) - 4 * Math.PI / 3) < .2);
    } finally { geometry.dispose(); }
  }
});

test('real generated SDF surfaces remain non-destructive when a field is applied and removed', () => {
  const mesh = primitive(), seed = mesh.geometry;
  const field = new THREE.Mesh(sdfSeed());
  field.userData = { kind: 'field', parentId: mesh.uuid, fieldTargets: null,
    field: normalizeField({ radius: 3, translation: [0, .4, 0] }) };
  const objects = [mesh, field], system = createSDF(wasm, objects), modifiers = createModifiers(objects, () => {}, system.geometry);
  system.update();
  const generated = system.geometry(mesh), original = generated.getAttribute('position').data.array.slice();
  modifiers.update();
  assert.equal(sourceGeometry(mesh), seed, 'history retains the empty analytic seed');
  assert.notEqual(mesh.geometry, generated, 'field produces separate derived geometry');
  assert.deepEqual(generated.getAttribute('position').data.array, original, 'deformation never edits the SDF output');
  const deformedBox = bounds(mesh.geometry);
  assert(deformedBox.min.y > -1 && deformedBox.max.y > 1, 'positive field translation changes the visible shape');
  objects.pop(); system.update(); modifiers.update();
  assert.equal(mesh.geometry, generated, 'removing the field restores the original generated surface');
  assert.equal(sourceGeometry(mesh), seed);
  assert.equal(seed.getAttribute('position').count, 0);
  assert.deepEqual(generated.getAttribute('position').data.array, original);
  objects.length = 0; system.update(); modifiers.update();
});

test('real disconnected tiny and large SDFs retain their own sampling grids far from the origin', () => {
  const tiny = primitive('sphere', [1e5, -2e5, 3e5], 1000, 'a'); tiny.scale.setScalar(.001);
  const large = primitive('cube', [-1e6, 2e6, -3e6], .25, 'b'); large.scale.setScalar(1000);
  const surfaces = meshSDF(wasm, [tiny, large]);
  try {
    for (const [mesh, geometry] of surfaces) {
      validSurface(geometry);
      const box = bounds(geometry), extent = mesh === tiny ? 1 : 1 / Math.sqrt(3);
      for (const value of [...box.min.toArray(), ...box.max.toArray()]) assert(Math.abs(Math.abs(value) - extent) < .04);
    }
    assert(signedVolume(surfaces.get(tiny)) > 3.8, 'a large blend on a lone tiny object does not erase its surface');
  } finally { surfaces.forEach(geometry => geometry.dispose()); }
});
