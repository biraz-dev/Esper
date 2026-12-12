import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Read Cargo's completed artifact rather than the copied browser asset: another
// Wasm test process may refresh that asset while these tests start.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync('cargo', ['build', '--manifest-path', 'rust/Cargo.toml', '--target', 'wasm32-unknown-unknown', '--release', '--locked'],
  { cwd: root, stdio: 'pipe' });
const { instance } = await WebAssembly.instantiate(readFileSync(new URL('../rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm', import.meta.url)));
const wasm = instance.exports;
const { meshSDF, createSDF, sdfSeed, sdfGroups, normalizeSDFMeshing } = await load('sdf');
const { createModifiers, sourceGeometry } = await load('modifiers');
const { sliceSDF } = await load('sdf-slice');
const { normalizeField, fieldGeometry } = await load('field');

function primitive(kind = 'sphere', position = [0, 0, 0], operation = 'union', blend = 0) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: `sdf-${kind}`, shading: 'white', sdf: { operation, blend } };
  mesh.position.fromArray(position);
  return mesh;
}
const dispose = surfaces => surfaces.forEach(geometry => geometry.dispose());
const count = surfaces => [...surfaces.values()].reduce((sum, geometry) => sum + geometry.getAttribute('position').count / 3, 0);
function volume(surfaces) {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let sum = 0;
  for (const [mesh, geometry] of surfaces) {
    mesh.updateWorldMatrix(true, false);
    const positions = geometry.getAttribute('position');
    for (let i = 0; i < positions.count; i += 3) {
      a.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(positions, i + 1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(positions, i + 2).applyMatrix4(mesh.matrixWorld);
      sum += a.dot(b.cross(c)) / 6;
    }
  }
  return sum;
}
function finite(surfaces) {
  for (const geometry of surfaces.values()) {
    const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
    assert.equal(p.count % 3, 0); assert.equal(n.count, p.count);
    for (let i = 0; i < p.count; i++) {
      assert([p.getX(i), p.getY(i), p.getZ(i)].every(Number.isFinite));
      assert(Math.abs(Math.hypot(n.getX(i), n.getY(i), n.getZ(i)) - 1) < 2e-5);
    }
  }
}
function closedSingle(geometry) {
  const positions = geometry.getAttribute('position'), edges = new Map();
  const key = i => [positions.getX(i), positions.getY(i), positions.getZ(i)].join(',');
  for (let i = 0; i < positions.count; i += 3) {
    const points = [key(i), key(i + 1), key(i + 2)];
    for (let j = 0; j < 3; j++) {
      const a = points[j], b = points[(j + 1) % 3], id = [a, b].sort().join('|');
      assert.notEqual(a, b);
      const edge = edges.get(id) ?? { count: 0, direction: 0 };
      edge.count++; edge.direction += a < b ? 1 : -1; edges.set(id, edge);
    }
  }
  assert(edges.size > 0);
  assert([...edges.values()].every(edge => edge.count === 2 && edge.direction === 0), 'closed, consistently wound mesh');
}
function lensVolume(r, R, distance) {
  return Math.PI * (R + r - distance) ** 2 *
    (distance ** 2 + 2 * distance * r - 3 * r ** 2 + 2 * distance * R + 6 * r * R - 3 * R ** 2) / (12 * distance);
}

test('real SDF subtract/intersect produce closed target-owned surfaces with inward cavity normals', () => {
  const source = primitive(), cutter = primitive('sphere', [.65, 0, 0], 'subtract'); cutter.scale.setScalar(.5);
  const overlap = lensVolume(.5, 1, .65), unitSphere = 4 * Math.PI / 3;
  for (const operation of ['subtract', 'intersect']) {
    cutter.userData.sdf.operation = operation;
    const surfaces = meshSDF(wasm, [cutter, source]);
    try {
      finite(surfaces); closedSingle(surfaces.get(source));
      assert.equal(surfaces.get(cutter).getAttribute('position').count, 0, 'operators do not own output walls');
      const expected = operation === 'subtract' ? unitSphere - overlap : overlap;
      assert(Math.abs(volume(surfaces) - expected) < .04, `${operation} has the expected closed solid volume`);
      if (operation === 'subtract') {
        const geometry = surfaces.get(source), p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
        let checked = 0;
        for (let i = 0; i < p.count; i++) {
          const position = new THREE.Vector3().fromBufferAttribute(p, i);
          const inward = cutter.position.clone().sub(position);
          if (position.length() > .8 || Math.abs(inward.length() - .5) > .005) continue;
          assert(inward.normalize().dot(new THREE.Vector3().fromBufferAttribute(n, i)) > .9);
          checked++;
        }
        assert(checked > 10, 'samples include the cut cavity wall');
      }
    } finally { dispose(surfaces); }
  }
});

test('real empty SDF Boolean results are valid while invalid Wasm input reports an error status', () => {
  const source = primitive(), cutter = primitive('sphere', [0, 0, 0], 'subtract'); cutter.scale.setScalar(2);
  let surfaces = meshSDF(wasm, [source, cutter]);
  assert.equal(count(surfaces), 0); assert.equal(wasm.sdf_result_status(), 0); dispose(surfaces);
  cutter.userData.sdf.operation = 'intersect'; cutter.position.x = 10;
  surfaces = meshSDF(wasm, [source, cutter]);
  assert.equal(count(surfaces), 0); assert.equal(wasm.sdf_result_status(), 0); dispose(surfaces);
  const input = wasm.sdf_alloc(25);
  try {
    new Float32Array(wasm.memory.buffer, input, 25).set([99, 0, 1, ...new THREE.Matrix4().elements, -2, -2, -2, 2, 2, 2]);
    assert.equal(wasm.sdf_build(input, 1, input + 19 * 4, .2), 0);
    assert.equal(wasm.sdf_result_count(), 0); assert.equal(wasm.sdf_result_status(), 1);
  } finally { wasm.sdf_free(input, 25); }
});

test('global SDF operators constrain distant positive components without joining their sampling bounds', () => {
  const a = primitive(), b = primitive('sphere', [1000, 0, 0]);
  const clip = primitive('cube', [500, .8, 0], 'intersect'); clip.scale.set(2000, 1, 4);
  const objects = [a, b, clip], groups = sdfGroups(objects);
  assert.equal(groups.length, 2); assert(groups.every(group => group.length === 2));
  const calls = [];
  const tracked = { ...wasm, sdf_build: (input, amount, limits, step) => {
    calls.push(Array.from(new Float32Array(wasm.memory.buffer, limits, 6)));
    return wasm.sdf_build(input, amount, limits, step);
  } };
  for (const operation of ['intersect', 'subtract']) {
    clip.userData.sdf.operation = operation;
    const surfaces = meshSDF(tracked, objects);
    try {
      finite(surfaces);
      for (const object of [a, b]) {
        const geometry = surfaces.get(object), positions = geometry.getAttribute('position');
        closedSingle(geometry); assert(positions.count > 0);
        geometry.computeBoundingBox(); const box = geometry.boundingBox;
        if (operation === 'intersect') assert(box.min.y > .2 && box.max.y > .99);
        else assert(box.min.y < -.99 && box.max.y < .25);
      }
      const left = volume(new Map([[a, surfaces.get(a)]])), right = volume(new Map([[b, surfaces.get(b)]]));
      assert(Math.abs(left - right) < .01, 'same operator clips both distant solids consistently');
      assert(left > 1 && left < 3);
    } finally { dispose(surfaces); }
  }
  assert.equal(calls.length, 4);
  assert(calls.every(box => [0, 1, 2].every(axis => box[axis + 3] - box[axis] < 2)), 'each normalized grid bounds only its own positive component');
});

test('hard SDF slice returns complementary closed sides after a soft intersection without changing source definitions', () => {
  const source = primitive('sphere', [0, 0, 0], 'union', .4);
  // Coincident additive spheres have a genuine smooth union (radius 1.1 at
  // k=.4), with one stable owner so each complete side can be checked exactly.
  const second = primitive('sphere', [0, 0, 0], 'union', .4);
  source.uuid = 'source-a'; second.uuid = 'source-b';
  const clip = primitive('sphere', [.8, 0, 0], 'intersect', .25); clip.scale.setScalar(1.15);
  const cutter = primitive('sphere', [.35, 0, 0], 'union', 100); cutter.scale.setScalar(.65);
  const targets = [source, second, clip], definitions = JSON.stringify([...targets, cutter].map(mesh => mesh.userData));
  const base = meshSDF(wasm, targets), outside = meshSDF(wasm, targets, {}, { cutter, inside: false });
  const inside = meshSDF(wasm, targets, {}, { cutter, inside: true });
  try {
    for (const surfaces of [base, outside, inside]) { finite(surfaces); closedSingle(surfaces.get(source)); assert(volume(surfaces) > 0); }
    assert(Math.abs(volume(outside) + volume(inside) - volume(base)) < .04, 'slice pieces partition the original clipped solid');
    assert.equal(JSON.stringify([...targets, cutter].map(mesh => mesh.userData)), definitions);
    assert.equal(source.geometry.getAttribute('position').count, 0);
    assert.equal(cutter.geometry.getAttribute('position').count, 0);
  } finally { dispose(base); dispose(outside); dispose(inside); }
});

test('SDF resolution levels monotonically increase sampling detail and keep analytic definitions intact', () => {
  assert.deepEqual(normalizeSDFMeshing({ resolution: 99, decimation: 99 }), { resolution: 4, decimation: .9 });
  assert.deepEqual(normalizeSDFMeshing({ resolution: NaN, decimation: Infinity }), { resolution: 2, decimation: 0 });
  const source = primitive(), seed = source.geometry, definition = JSON.stringify(source.userData), counts = [];
  for (const resolution of [1, 2, 3, 4]) {
    const surfaces = meshSDF(wasm, [source], { resolution });
    try {
      finite(surfaces); counts.push(count(surfaces));
      assert(Math.abs(volume(surfaces) - 4 * Math.PI / 3) < .04);
    } finally { dispose(surfaces); }
  }
  assert(counts.every((value, i) => !i || value > counts[i - 1]), `${counts} increase with requested resolution`);
  assert.equal(source.geometry, seed); assert.equal(seed.getAttribute('position').count, 0);
  assert.equal(JSON.stringify(source.userData), definition);
});

test('SDF decimation reduces actual sampled triangles while preserving closed winding and volume', () => {
  const source = primitive(), original = meshSDF(wasm, [source]);
  const reduced = meshSDF(wasm, [source], { decimation: .5 });
  try {
    finite(reduced); closedSingle(reduced.get(source));
    assert(count(reduced) < count(original) * .75, 'real sampled sphere has useful simplification');
    assert(volume(reduced) > volume(original) * .96, 'conservative simplification retains the form');
    assert.equal(source.geometry.getAttribute('position').count, 0);
  } finally { dispose(original); dispose(reduced); }
});

test('SDF interactive preview temporarily reduces quality and restores requested meshing without baking the source', () => {
  const source = primitive(), objects = [source], seed = source.geometry, definition = JSON.stringify(source.userData);
  const system = createSDF(wasm, objects), modifiers = createModifiers(objects, () => {}, system.geometry);
  system.setMeshing({ resolution: 2, decimation: .15 });
  assert(system.update()); modifiers.update(); const detailed = system.triangles;
  assert.equal(sourceGeometry(source), seed);
  assert.equal(system.update(true), false, 'an unrelated gesture keeps the existing full-quality mesh');
  source.position.x = .1;
  assert(system.update(true)); modifiers.update(); const preview = system.triangles;
  assert(preview < detailed); assert.equal(system.update(true), false);
  assert.deepEqual(system.meshing, { resolution: 2, decimation: .15 });
  assert(system.update(false)); modifiers.update(); assert.equal(system.triangles, detailed);
  assert.equal(sourceGeometry(source), seed); assert.equal(seed.getAttribute('position').count, 0);
  assert.equal(JSON.stringify(source.userData), definition);
  objects.length = 0; system.update(); modifiers.update();
});

test('live SDF display indexing reduces buffers while preserving every sampled triangle and field result', () => {
  const source = primitive(), objects = [source], raw = meshSDF(wasm, objects, { resolution: 3 }).get(source);
  const system = createSDF(wasm, objects); system.setMeshing({ resolution: 3 }); system.update();
  const display = system.geometry(source), expanded = display.toNonIndexed();
  try {
    assert(display.index); assert(display.getAttribute('position').count < raw.getAttribute('position').count / 2);
    assert.equal(display.index.count, raw.getAttribute('position').count);
    assert.equal(system.triangles, raw.getAttribute('position').count / 3);
    const bytes = display.getAttribute('position').data.array.byteLength + display.index.array.byteLength;
    assert(bytes < raw.getAttribute('position').data.array.byteLength * .5, 'indexed positions/normals plus indices use under half the triangle-soup storage');
    for (const name of ['position', 'normal']) {
      const a = raw.getAttribute(name), b = expanded.getAttribute(name);
      for (let i = 0; i < a.count; i++) for (const axis of ['X', 'Y', 'Z']) assert.equal(a[`get${axis}`](i), b[`get${axis}`](i));
    }
    const field = normalizeField({ radius: 3, translation: [0, .3, 0] });
    const expected = fieldGeometry(raw, new THREE.Matrix4(), field), derived = fieldGeometry(display, new THREE.Matrix4(), field).toNonIndexed();
    for (let i = 0; i < expected.getAttribute('position').count; i++) {
      assert.equal(expected.getAttribute('position').getY(i), derived.getAttribute('position').getY(i));
    }
    expected.dispose(); derived.dispose();
  } finally { raw.dispose(); expanded.dispose(); system.dispose(); }
});

test('SDF slice bake returns two independent outward world-space meshes for a mirrored affine target', () => {
  const source = primitive('sphere', [2, 3, -1]); source.scale.set(-1.5, .8, 1.2); source.rotation.set(.2, .5, -.3);
  source.updateWorldMatrix(true, false);
  const cutter = primitive('sphere', new THREE.Vector3(.6, 0, 0).applyMatrix4(source.matrixWorld).toArray());
  cutter.quaternion.copy(source.quaternion); cutter.scale.copy(source.scale).multiplyScalar(.75);
  const seed = source.geometry, materials = [source.material, cutter.material], definition = JSON.stringify([source.userData, cutter.userData]);
  let materialDisposals = 0; materials.forEach(material => material.addEventListener('dispose', () => materialDisposals++));
  const base = meshSDF(wasm, [source]);
  const pieces = sliceSDF(wasm, [source], cutter, [source, cutter], { resolution: 1, decimation: 0 });
  const identity = new THREE.Mesh(sdfSeed());
  try {
    for (const geometry of pieces) {
      finite(new Map([[identity, geometry]])); closedSingle(geometry);
      assert(volume(new Map([[identity, geometry]])) > 0);
      assert(geometry.boundingBox.min.x > 0, 'positions include the original world-space translation');
    }
    const splitVolume = pieces.reduce((sum, geometry) => sum + volume(new Map([[identity, geometry]])), 0);
    assert(Math.abs(splitVolume - Math.abs(volume(base))) < .12, 'mirrored pieces partition the transformed original solid');
    assert.notEqual(pieces[0], pieces[1]);
    assert.notEqual(pieces[0].getAttribute('position').data, pieces[1].getAttribute('position').data);
    const other = pieces[1].getAttribute('position').data.array.slice();
    const position = pieces[0].getAttribute('position'), initial = position.getX(0);
    position.setX(0, initial + 1); assert.deepEqual(pieces[1].getAttribute('position').data.array, other); position.setX(0, initial);
    assert.equal(source.geometry, seed); assert.equal(seed.getAttribute('position').count, 0);
    assert.equal(source.material, materials[0]); assert.equal(cutter.material, materials[1]); assert.equal(materialDisposals, 0);
    assert.equal(JSON.stringify([source.userData, cutter.userData]), definition);
  } finally { pieces.forEach(geometry => geometry.dispose()); dispose(base); }
});

test('SDF slice bake applies an existing field exactly once and leaves live geometry, parameters, and materials unchanged', () => {
  const source = primitive(), cutter = primitive('sphere', [.5, 0, 0], 'subtract'); cutter.scale.setScalar(.75);
  const field = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  field.userData = { kind: 'field', parentId: source.uuid, fieldTargets: null,
    field: normalizeField({ radius: 3, translation: [0, .4, 0] }) };
  const objects = [source, field], seed = source.geometry, system = createSDF(wasm, objects);
  const modifiers = createModifiers(objects, () => {}, system.geometry); system.update(); modifiers.update();
  const live = source.geometry, liveData = live.getAttribute('position').array.slice();
  const context = [source, cutter, field], data = JSON.stringify(context.map(mesh => mesh.userData));
  const materials = context.map(mesh => mesh.material);
  const pieces = sliceSDF(wasm, [source], cutter, context, { resolution: 1, decimation: 0 });
  const raw = [false, true].map(inside => meshSDF(wasm, [source], { resolution: 1, decimation: 0 }, { cutter, inside }));
  const expected = raw.map(surfaces => fieldGeometry(surfaces.get(source), new THREE.Matrix4(), field.userData.field));
  try {
    for (let side = 0; side < 2; side++) {
      const positions = pieces[side].getAttribute('position'), reference = expected[side].getAttribute('position');
      assert.equal(positions.count, reference.count); closedSingle(pieces[side]);
      for (let i = 0; i < positions.count; i++) for (const axis of ['X', 'Y', 'Z']) {
        assert(Math.abs(positions[`get${axis}`](i) - reference[`get${axis}`](i)) < 1e-6, 'field is evaluated once from the implicit source');
      }
    }
    assert.equal(source.geometry, live); assert.deepEqual(live.getAttribute('position').array, liveData);
    assert.equal(sourceGeometry(source), seed); assert.equal(seed.getAttribute('position').count, 0);
    assert.equal(JSON.stringify(context.map(mesh => mesh.userData)), data);
    context.forEach((mesh, i) => assert.equal(mesh.material, materials[i]));
  } finally {
    pieces.forEach(geometry => geometry.dispose()); expected.forEach(geometry => geometry.dispose()); raw.forEach(dispose);
    objects.length = 0; system.update(); modifiers.update();
  }
});

test('SDF slice rejects missing overlap and invalid additive targets without changing scene inputs', () => {
  const source = primitive(), cutter = primitive('sphere', [10, 0, 0]);
  const scene = new THREE.Scene(); scene.add(source, cutter);
  const geometry = source.geometry, material = source.material, children = [...scene.children];
  const parameters = JSON.stringify([source.userData, cutter.userData]);
  let sourceDisposals = 0; geometry.addEventListener('dispose', () => sourceDisposals++);
  assert.throws(() => sliceSDF(wasm, [source], cutter, [source, cutter], { resolution: 1, decimation: 0 }), /cross the target surface/);
  const nonAdditive = primitive('sphere', [0, 0, 0], 'intersect');
  assert.throws(() => sliceSDF(wasm, [nonAdditive], cutter, [nonAdditive, cutter], { resolution: 1, decimation: 0 }), /additive SDF targets/);
  const ordinary = new THREE.Mesh(new THREE.BoxGeometry()); ordinary.userData.kind = 'cube';
  assert.throws(() => sliceSDF(wasm, [source], ordinary, [source, ordinary], { resolution: 1, decimation: 0 }), /cutting SDF last/);
  assert.equal(source.geometry, geometry); assert.equal(source.material, material); assert.equal(sourceDisposals, 0);
  assert.equal(source.geometry.getAttribute('position').count, 0); assert.equal(source.parent, scene);
  assert.deepEqual(scene.children, children); assert.equal(JSON.stringify([source.userData, cutter.userData]), parameters);
  ordinary.geometry.dispose(); ordinary.material.dispose();
});
