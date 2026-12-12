import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { DEFAULT_SDF, isSDF, normalizeSDF, sdfSeed, sdfDistanceScale, sdfGroups, meshSDF, createSDF, sdfFieldAt } = await load('sdf');
const close = (actual, expected, tolerance = 1e-10) => assert(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
function primitive(kind = 'sphere', x = 0, blend = .25, id) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: `sdf-${kind}`, sdf: { blend }, shading: 'white' };
  mesh.position.x = x;
  if (id) mesh.uuid = id;
  return mesh;
}

// A tiny Wasm-shaped fixture exercises copying, ownership, frames, caching, and
// cleanup without requiring a generated .wasm file in the JavaScript test suite.
// Actual signed distances and triangulation have focused Rust tests.
function wasmFixture() {
  const memory = new WebAssembly.Memory({ initial: 4 });
  const calls = [], freed = [], released = [];
  let resultCount = 0;
  const wasm = {
    memory,
    sdf_alloc: () => 4,
    sdf_free: (pointer, count) => { freed.push([pointer, count]); },
    sdf_build: (pointer, count, boundsPointer, step) => {
      calls.push({ count, step, data: Array.from(new Float32Array(memory.buffer, pointer, count * 19)),
        bounds: Array.from(new Float32Array(memory.buffer, boundsPointer, 6)) });
      const triangles = [];
      for (let owner = 0; owner < count; owner++) for (const point of [[-.1, 0, 0], [.1, 0, 0], [0, .1, 0]]) {
        triangles.push(...point, 0, 0, 1, owner);
      }
      resultCount = triangles.length;
      new Float32Array(memory.buffer, 16384, resultCount).set(triangles);
      return 16384;
    },
    sdf_result_count: () => resultCount,
    sdf_result_free: (pointer, count) => {
      released.push([pointer, count]);
      new Float32Array(memory.buffer, pointer, count).fill(99);
    },
  };
  return { wasm, calls, freed, released };
}

test('SDF blend normalization is bounded and immutable; only explicit SDF kinds blend', () => {
  const input = { blend: 2 };
  assert.deepEqual(normalizeSDF(input), { ...input, operation: 'union' });
  assert.notEqual(normalizeSDF(input), input);
  assert.equal(input.blend, 2);
  assert.deepEqual(normalizeSDF(), DEFAULT_SDF);
  assert.deepEqual(normalizeSDF({ blend: Infinity }), DEFAULT_SDF);
  assert.deepEqual(normalizeSDF({ blend: NaN }), DEFAULT_SDF);
  assert.equal(normalizeSDF({ blend: -1 }).blend, 0);
  assert.equal(normalizeSDF({ blend: 1e9 }).blend, 1000);
  for (const kind of ['sphere', 'cube', 'cone']) assert(isSDF(primitive(kind)));
  for (const kind of ['sphere', 'cube', 'cylinder', 'stl', 'instance', 'field']) {
    const mesh = new THREE.Mesh(); mesh.userData.kind = kind; assert.equal(isSDF(mesh), false);
  }
  const seed = sdfSeed();
  assert.equal(seed.getAttribute('position').count, 0);
  assert.equal(seed.getAttribute('normal').count, 0);
});

test('SDF distance scale is rotation invariant for uniform, nonuniform, and mirrored transforms', () => {
  const rotations = [new THREE.Matrix4(), new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(.3, 1.4, -.7))];
  for (const rotation of rotations) for (const axes of [[2, 2, 2], [2, .3, 4], [-2, .3, 4], [.01, .01, .01]]) {
    const forward = rotation.clone().multiply(new THREE.Matrix4().makeScale(...axes));
    close(sdfDistanceScale(forward.invert()), Math.min(...axes.map(Math.abs)));
  }
});

test('SDF distance scale handles affine shear with the minimum singular value', () => {
  for (const shear of [-3, -.4, .4, 3]) {
    const forward = new THREE.Matrix4().set(1, shear, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    const expected = 2 / (Math.sqrt(shear * shear + 4) + Math.abs(shear));
    close(sdfDistanceScale(forward.clone().invert()), expected);
    const rotated = new THREE.Matrix4().makeRotationX(.7).multiply(forward).multiply(new THREE.Matrix4().makeRotationY(.4));
    close(sdfDistanceScale(rotated.invert()), expected);
  }
});

test('SDF grouping keeps distant objects independent and joins transitive blend neighborhoods deterministically', () => {
  const a = primitive('sphere', 0, .5, 'a'), b = primitive('sphere', 2.4, .5, 'b');
  const c = primitive('sphere', 4.8, .5, 'c'), far = primitive('cone', 1000, .25, 'far');
  const ordinary = new THREE.Mesh(new THREE.BoxGeometry()); ordinary.userData.kind = 'cube';
  const groups = sdfGroups([c, far, ordinary, a, b]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.find(group => group.length === 3).map(entry => entry.mesh), [a, b, c]);
  assert.deepEqual(groups.find(group => group.length === 1).map(entry => entry.mesh), [far]);
  a.userData.sdf.blend = b.userData.sdf.blend = c.userData.sdf.blend = 0;
  assert.equal(sdfGroups([a, b, c]).length, 3);
  far.scale.setScalar(100); far.position.x = 1e6;
  const cube = primitive('cube'), cone = primitive('cone');
  const single = sdfGroups([cube])[0][0];
  close(single.bounds.max.x, 1 / Math.sqrt(3));
  assert.deepEqual(sdfGroups([cone])[0][0].bounds.max.toArray(), [.75, 1, .75]);
  const singular = primitive(); singular.scale.y = 0;
  const invalid = primitive(); invalid.matrixAutoUpdate = false; invalid.matrix.elements[0] = NaN; invalid.matrixWorldNeedsUpdate = true;
  assert.equal(sdfGroups([singular, invalid]).length, 0, 'invalid transforms never enter a sampling grid');
});

test('SDF Wasm buffers are copied and released; component-local frames retain placement far from the origin', () => {
  const { wasm, calls, freed, released } = wasmFixture();
  const mesh = primitive('sphere', 1e8); mesh.position.set(1e8, -2e8, 3e8); mesh.scale.setScalar(2);
  const output = meshSDF(wasm, [mesh]);
  const geometry = output.get(mesh), positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
  assert.equal(calls.length, 1); assert.equal(freed.length, 1); assert.equal(released.length, 1);
  close(positions.getX(0), -.2, 1e-6); close(positions.getX(1), .2, 1e-6); close(positions.getY(2), .2, 1e-6);
  assert.equal(normals.getZ(0), 1);
  assert(calls[0].data.slice(3).every(Number.isFinite));
  close(calls[0].data[3], 2); close(calls[0].data[15], 0, 1e-6);
  assert(calls[0].bounds.every(value => Math.abs(value) < 1), 'grid samples use normalized component coordinates');
  assert.equal(mesh.geometry.getAttribute('position').count, 0, 'analytic seed is not replaced or mutated');
});

test('SDF mesh ownership and mirrored winding preserve finite selectable surface buffers', () => {
  const { wasm } = wasmFixture();
  const a = primitive('sphere', 0, .25, 'a'), b = primitive('cube', .2, .25, 'b');
  // (Mirrored and scaled alike: its record stays the legacy one this stand-in takes.)
  a.scale.set(-2, 2, 2); a.rotation.set(.2, .4, .1);
  const output = meshSDF(wasm, [b, a]);
  for (const mesh of [a, b]) {
    const geometry = output.get(mesh), positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
    assert.equal(positions.count, 3); assert.equal(normals.count, 3);
    const vertices = [0, 1, 2].map(i => new THREE.Vector3().fromBufferAttribute(positions, i));
    const cross = vertices[1].clone().sub(vertices[0]).cross(vertices[2].clone().sub(vertices[0]));
    assert(cross.dot(new THREE.Vector3().fromBufferAttribute(normals, 0)) > 0, 'outward local winding agrees with local normals');
    assert([...positions.data.array].every(Number.isFinite));
    close(new THREE.Vector3().fromBufferAttribute(normals, 0).length(), 1, 1e-6);
  }
  const singular = primitive(); singular.scale.set(0, 0, 0);
  const empty = meshSDF(wasm, [singular]).get(singular);
  assert.equal(empty.getAttribute('position').count, 0); assert.equal(empty.getAttribute('normal').count, 0);
});

test('SDF manager caches idle and unaffected components, rebuilds restored identities, and releases obsolete output', () => {
  const { wasm, calls } = wasmFixture();
  const a = primitive('sphere', 0, .25, 'a'), b = primitive('cone', 20, .25, 'b'), objects = [a, b];
  const system = createSDF(wasm, objects); system.update();
  const firstA = system.geometry(a), firstB = system.geometry(b);
  let disposedA = 0, disposedB = 0;
  firstA.addEventListener('dispose', () => disposedA++); firstB.addEventListener('dispose', () => disposedB++);
  system.update(); a.name = 'Renamed'; a.material.wireframe = true; a.userData.pivot = { position: [3, 4, 5] }; system.update();
  assert.equal(calls.length, 2, 'selection, pivot, and appearance changes do not remesh');
  assert.equal(system.geometry(a), firstA); assert.equal(system.geometry(b), firstB);
  a.position.y = .4; system.update();
  assert.equal(calls.length, 3); assert.equal(disposedA, 1); assert.equal(disposedB, 0);
  assert.equal(system.geometry(b), firstB, 'a distant primitive retains its cached buffer');
  const restored = primitive('sphere', 0, .25, 'a'); restored.position.y = .4; objects[0] = restored; system.update();
  assert.equal(calls.length, 4); assert.equal(system.geometry(a), undefined); assert(system.geometry(restored));
  objects.splice(1, 1); system.update();
  assert.equal(disposedB, 1); assert.equal(system.geometry(b), undefined);
  const output = system.geometry(restored); let released = 0; output.addEventListener('dispose', () => released++);
  objects.length = 0; system.update(); assert.equal(released, 1);
});

test('SDF sampling failures release Wasm input and provide safe empty surfaces', () => {
  const { wasm, freed } = wasmFixture();
  wasm.sdf_build = () => 0; wasm.sdf_result_count = () => 0;
  const mesh = primitive();
  assert.throws(() => meshSDF(wasm, [mesh]), /sampling/); assert.equal(freed.length, 1);
  const errors = [], system = createSDF(wasm, [mesh], message => errors.push(message));
  system.update();
  assert.equal(errors.length, 1); assert.match(errors[0], /SDF:/);
  assert.equal(system.geometry(mesh).getAttribute('position').count, 0);
  assert.equal(system.geometry(mesh).getAttribute('normal').count, 0);
});

test('a synchronous SDF failure retains its last good geometry; a successful empty Boolean result clears it', () => {
  const { wasm } = wasmFixture(), mesh = primitive(), errors = [], system = createSDF(wasm, [mesh], error => errors.push(error));
  system.update(); const original = system.geometry(mesh); let disposed = 0;
  original.addEventListener('dispose', () => disposed++);
  mesh.position.x = 1; wasm.sdf_build = () => 0; wasm.sdf_result_count = () => 0;
  system.update(); assert.equal(system.geometry(mesh), original); assert.equal(disposed, 0); assert.equal(errors.length, 1);
  system.update(); assert.equal(errors.length, 1);
  wasm.sdf_result_status = () => 0; system.retry(); system.update();
  assert.equal(system.geometry(mesh).getAttribute('position').count, 0); assert.equal(disposed, 1); system.dispose();
});

test('a connected shape of more shapes than the mesher takes is refused with their number, not with advice about detail', () => {
  // The real module refuses it (rust/src/sdf.rs MAX_OBJECTS): the fixture above would not.
  const real = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
  // Rows of sixteen balls that overlap their neighbours: one connected shape.
  const beads = count => Array.from({ length: count }, (_, i) => {
    const bead = primitive('sphere', (i % 16) * 1.5, .1, `bead-${String(i).padStart(3, '0')}`);
    bead.position.z = Math.floor(i / 16) * 1.5; return bead;
  });
  assert.throws(() => meshSDF(real, beads(257), { resolution: 1 }), error => {
    assert.match(error.message, /At most 256 shapes can meet in one connected SDF shape \(this one has 257\)/);
    assert.doesNotMatch(error.message, /detail/i, 'lowering the detail would not help');
    return true;
  });
  // The live mesher reports the same, and keeps what it had.
  const errors = [], crowd = beads(257), system = createSDF(real, crowd, message => errors.push(message));
  system.update();
  assert.equal(errors.length, 1); assert.match(errors[0], /^SDF: At most 256 shapes .*this one has 257/); system.dispose();
  // So does the field Panels read, when asked.
  const field = sdfFieldAt(real, crowd, crowd);
  assert.throws(() => field(new Float32Array(3)), /At most 256 shapes .*this one has 257/);
  // At the limit it meshes as before (a coarse drag preview, to keep this quick).
  const full = meshSDF(real, beads(256), { resolution: 1 }, undefined, 3, true);
  assert.equal(full.size, 256); assert([...full.values()].every(geometry => geometry.getAttribute('position').count > 0));
  full.forEach(geometry => geometry.dispose());
});
