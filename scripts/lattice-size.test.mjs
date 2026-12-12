import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

// Lattices of 1 to 6 points a side (rust/src/deform.rs lattice_axis,
// lattice_refit): rest points, bends, resizing and their project format.
const { latticeGeometry, latticeRestPoint, latticeAxisRest, latticeAxisSize } = await load('modifier-math');
const { latticeCount, latticeDivisions, latticePoint, resizeLattice, setupModifier, updateModifierDisplay } = await load('modifier-objects');
const { createLatticePointTargets, applyLatticePointTargets } = await load('lattice-points');
const { encodeProject, decodeProject } = await load('project');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { sdfGeometry } = await load('sdf-buffers');
const { exportSTL } = await load('stl');

function cage(divisions, offsets) {
  const object = new THREE.Mesh(new THREE.BufferGeometry());
  const count = divisions ? divisions[0] * divisions[1] * divisions[2] : 27;
  object.userData = { kind: 'lattice', lattice: { offsets: offsets ?? Array(count * 3).fill(0), targets: null, ...(divisions ? { divisions } : {}) } };
  return object;
}
// Deterministic numbers in -1..1.
function random(seed) {
  let state = seed >>> 0 || 1;
  return () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 2 ** 31 - 1; };
}
const bent = (object, mesh = new THREE.SphereGeometry(.45, 24, 12)) =>
  latticeGeometry(mesh, new THREE.Matrix4(), object.userData.lattice.offsets, latticeDivisions(object));
function largestGap(a, b) {
  const p = a.getAttribute('position').array, q = b.getAttribute('position').array;
  assert.equal(p.length, q.length);
  let gap = 0;
  for (let i = 0; i < p.length; i++) gap = Math.max(gap, Math.abs(p[i] - q[i]));
  return gap;
}

test('rest points: 3x3x3 as before, more points at their B-splines\' Greville points, one point in the middle', () => {
  for (let i = 0; i < 27; i++) {
    const old = new THREE.Vector3(Math.floor(i / 9) / 2 - .5, Math.floor(i / 3) % 3 / 2 - .5, i % 3 / 2 - .5);
    assert.deepEqual(latticeRestPoint(i).toArray(), old.toArray());
    assert.deepEqual(latticeRestPoint(i, [3, 3, 3]).toArray(), old.toArray());
  }
  assert.deepEqual([0, 1].map(i => latticeAxisRest(i, 2)), [-.5, .5]);
  assert.equal(latticeAxisRest(0, 1), 0);
  // Six points: four uniform pieces, so the end pairs sit half a step apart.
  assert.deepEqual(Array.from({ length: 6 }, (_, i) => Math.round((latticeAxisRest(i, 6) * 8 + 4) * 1e9) / 1e9), [0, 1, 3, 5, 7, 8]);
  // z fastest, then y, then x.
  assert.deepEqual(latticeRestPoint(1 * 5 * 2 + 3 * 2 + 1, [4, 5, 2]).toArray(), [latticeAxisRest(1, 4), latticeAxisRest(3, 5), .5]);
  assert.deepEqual([6, 1, 0, -2, 9, 12, 2.4, 2.6, NaN].map(latticeAxisSize), [6, 1, 1, 1, 6, 6, 2, 3, 3]);
});

test('every size is no bend at rest and reproduces any affine map of its rest points exactly', () => {
  const source = new THREE.SphereGeometry(.4, 16, 8);
  for (const divisions of [[2, 4, 6], [5, 6, 3], [6, 6, 6], [4, 2, 5]]) {
    const object = cage(divisions);
    assert.equal(bent(object, source), source, 'zero offsets leave the source as it is');
    const map = new THREE.Matrix4().set(1.3, .2, -.1, .05, .1, .8, .3, -.2, -.2, .1, 1.1, .1, 0, 0, 0, 1);
    object.userData.lattice.offsets = Array.from({ length: latticeCount(object) }, (_, i) => {
      const rest = latticeRestPoint(i, divisions);
      return rest.clone().applyMatrix4(map).sub(rest).toArray();
    }).flat();
    const result = bent(object, source), expected = source.clone().applyMatrix4(map);
    assert(largestGap(result, expected) < 2e-6, `${divisions}: ${largestGap(result, expected)}`);
  }
});

test('6x1x1 bends like a curve: points with the same x move alike, whatever their y and z', () => {
  const object = cage([6, 1, 1]);
  assert.equal(latticeCount(object), 6);
  for (let i = 0; i < 6; i++) assert.deepEqual(latticePoint(object, i).toArray(), [latticeAxisRest(i, 6), 0, 0]);
  object.userData.lattice.offsets[3 * 3 + 1] = .3; // lift the fourth point, just right of the middle
  const points = [-.3, -.1, .2].flatMap(y => [-.4, .25].map(z => [.05, y, z])).flat();
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(points.map(() => 0).map((_, i) => i % 3 === 1 ? 1 : 0), 3));
  const moved = latticeGeometry(geometry, new THREE.Matrix4(), object.userData.lattice.offsets, [6, 1, 1]).getAttribute('position');
  const lift = moved.getY(0) - points[1];
  assert(lift > .1 && lift <= .3, `the middle lifts: ${lift}`);
  for (let i = 0; i < moved.count; i++) {
    assert(Math.abs(moved.getY(i) - points[i * 3 + 1] - lift) < 1e-6, 'the same lift across y and z');
    assert(Math.abs(moved.getX(i) - points[i * 3]) < 1e-7 && Math.abs(moved.getZ(i) - points[i * 3 + 2]) < 1e-7);
  }
});

test('resizing keeps the bend exactly where the new points can hold it, and trying sizes loses nothing', () => {
  const next = random(7), object = cage(null, Array.from({ length: 81 }, () => next() * .15));
  const original = [...object.userData.lattice.offsets], before = bent(object);
  // 3 to any number of points holds the quadratic bend exactly.
  assert.equal(resizeLattice(object, [5, 6, 4]), true);
  assert.deepEqual(latticeDivisions(object), [5, 6, 4]);
  assert.equal(object.userData.lattice.offsets.length, 5 * 6 * 4 * 3);
  assert(largestGap(bent(object), before) < 1e-6, `3 to 5x6x4: ${largestGap(bent(object), before)}`);
  // Fewer points keep it only as closely as they can.
  assert.equal(resizeLattice(object, [2, 4, 1]), true);
  const coarse = largestGap(bent(object), before);
  assert(coarse > 1e-3 && coarse < .15, `2x4x1 is near, not exact: ${coarse}`);
  // Back to the size made by hand: the very same offsets, no state left behind.
  assert.equal(resizeLattice(object, [3, 3, 3]), true);
  assert.deepEqual(object.userData.lattice.offsets, original);
  assert.equal(object.userData.lattice.divisions, undefined, '3x3x3 is written as it always was');
  assert.equal(object.userData.lattice.resized, undefined);
  assert.equal(resizeLattice(object, [3, 3, 3]), false, 'the same size changes nothing');
  assert.equal(resizeLattice(object, [3, 3.4, 2.6]), false, 'typed sizes round to whole points');
});

test('after a point moves by hand, a new size fits that bend instead of the older one', () => {
  const next = random(11), object = cage(null, Array.from({ length: 81 }, () => next() * .1));
  resizeLattice(object, [5, 5, 5]);
  object.updateWorldMatrix(true, false);
  const [point] = createLatticePointTargets(object, [62]);
  point.position.add(new THREE.Vector3(0, .2, 0));
  assert(applyLatticePointTargets(object, [point]));
  const edited = [...object.userData.lattice.offsets];
  resizeLattice(object, [4, 4, 4]);
  resizeLattice(object, [5, 5, 5]);
  assert.deepEqual(object.userData.lattice.offsets, edited, 'back to the edited 5x5x5, not the first fit');
  // An unbent lattice stays unbent at any size, without fitting anything.
  const flat = cage(null);
  resizeLattice(flat, [9, 0, 4]);
  assert.deepEqual(latticeDivisions(flat), [6, 1, 4], 'past 6 counts as 6, 0 as 1');
  assert(flat.userData.lattice.offsets.every(value => value === 0));
});

test('a lattice whose offsets do not fit its size, or bend past what floats hold, bends nothing (no throw, no NaN surface)', () => {
  const source = new THREE.SphereGeometry(.4, 12, 6);
  assert.equal(latticeGeometry(source, new THREE.Matrix4(), Array(24).fill(.1)), source, 'offsets for fewer points than 3 x 3 x 3');
  assert.equal(latticeGeometry(source, new THREE.Matrix4(), Array(81).fill(.1), [5, 5, 5]), source, 'offsets for fewer points than its size');
  // Every point 1e30 along x (as an edited file can hold), in a cage a
  // billionth of the mesh's size: back in the mesh's units, past 3.4e38.
  const huge = Array.from({ length: 81 }, (_, i) => i % 3 === 0 ? 1e30 : 0);
  assert.equal(latticeGeometry(source, new THREE.Matrix4().makeScale(1e-9, 1e-9, 1e-9), huge), source, 'a bend past 32-bit floats');
  const fine = Array(81).fill(0); fine[13 * 3 + 1] = .2;
  assert.notEqual(latticeGeometry(source, new THREE.Matrix4(), fine), source, 'a real bend still bends');
});

test('points and the cage follow the size: up to 216 handles, the control net, a cross for one point', () => {
  const object = cage([6, 6, 6]);
  object.updateWorldMatrix(true, false);
  assert.deepEqual(createLatticePointTargets(object, [0, 215, 216, -1]).map(point => point.userData.latticePoint), [0, 215]);
  const net = divisions => {
    const shown = cage(divisions); setupModifier(shown);
    return shown.children[0].geometry.getAttribute('position').count;
  };
  assert.equal(net(null), 108, '3x3x3: 54 edges, as before');
  assert.equal(net([6, 1, 1]), 10);
  assert.equal(net([6, 6, 6]), 3 * 5 * 36 * 2);
  assert.equal(net([1, 1, 1]), 6, 'a lone point shows as a small cross');
  // The net redraws at a new size.
  const resized = cage(null); setupModifier(resized);
  resizeLattice(resized, [2, 2, 2]);
  updateModifierDisplay(resized);
  assert.equal(resized.children[0].geometry.getAttribute('position').count, 24);
});

test('projects keep a lattice\'s size and its point selection, and refuse sizes and points it does not have', () => {
  const row = (lattice) => ({ id: 'cage', parentId: null, name: 'cage', kind: 'lattice', shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().toArray(), matrixAutoUpdate: true, geometry: new THREE.BoxGeometry(), position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: null, cylinder: null, lattice, symmetrySize: undefined, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null });
  const scene = (lattice, points = null) => ({ objects: [row(lattice)], selected: ['cage'], points, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const curve = { offsets: Array.from({ length: 18 }, (_, i) => i / 100), targets: null, divisions: [6, 1, 1] };
  const text = encodeProject(scene(curve, { id: 'cage', indices: [5, 0], weights: [1, .5] }));
  const restored = decodeProject(text).scene;
  assert.deepEqual(restored.objects[0].lattice, curve);
  assert.deepEqual(restored.points, { id: 'cage', indices: [5, 0], weights: [1, .5] });
  // A 3x3x3 lattice is saved as before (older versions open it).
  assert(!JSON.stringify(JSON.parse(encodeProject(scene({ offsets: Array(81).fill(0), targets: null }))).scene).includes('divisions'));
  const refused = (lattice, points = null) => assert.throws(() => decodeProject(encodeProject(scene(lattice, points))));
  refused({ ...curve, divisions: [0, 3, 3], offsets: Array(0).fill(0) });
  refused({ ...curve, divisions: [7, 1, 1], offsets: Array(21).fill(0) });
  refused({ ...curve, divisions: [2.5, 3, 3] });
  refused({ ...curve, offsets: Array(81).fill(0) });
  refused(curve, { id: 'cage', indices: [6], weights: [1] });
});

test('a project keeps the bend made by hand while other sizes are tried: back at that size after opening, nothing is lost', () => {
  const next = random(13), object = cage(null, Array.from({ length: 81 }, () => next() * .15));
  const original = [...object.userData.lattice.offsets];
  resizeLattice(object, [2, 4, 1]);
  const row = { id: 'cage', parentId: null, name: 'cage', kind: 'lattice', shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().toArray(), matrixAutoUpdate: true, geometry: new THREE.BoxGeometry(), position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: null, cylinder: null, lattice: structuredClone(object.userData.lattice), symmetrySize: undefined, curve: null, radial: null, pivot: null,
    field: null, fieldTargets: null, sdf: null, volume: null };
  const scene = lattice => ({ objects: [{ ...row, lattice }], selected: ['cage'], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const restored = decodeProject(encodeProject(scene(row.lattice))).scene.objects[0].lattice;
  assert.deepEqual(restored, object.userData.lattice, 'saved and opened as it was');
  const opened = cage(null); opened.userData.lattice = restored;
  resizeLattice(opened, [3, 3, 3]);
  assert.deepEqual(opened.userData.lattice.offsets, original, 'back to the hand-made 3x3x3, not a fit of the 2x4x1');
  // What does not fit is left out, and the lattice itself still opens.
  const { resized } = row.lattice;
  for (const odd of [{ ...resized, fitted: [1, 2, 3] }, { ...resized, offsets: [0] }, { ...resized, divisions: [7, 1, 1] }, { ...resized, divisions: [2, 4, 1] }, 'bend']) {
    const kept = decodeProject(encodeProject(scene({ ...row.lattice, resized: odd }))).scene.objects[0].lattice;
    assert.deepEqual(kept, { offsets: row.lattice.offsets, targets: null, divisions: [2, 4, 1] });
  }
});

test('a sphere bent by a 6x1x1 lattice meshes as a closed solid (the size reaches the SDF mesher)', async () => {
  const wasm = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
  const rust = (await WebAssembly.instantiate(wasm)).instance.exports, nano = createVolumeKernel(await instantiateVolumeKernel(wasm));
  const offsets = Array(18).fill(0);
  offsets[2 * 3 + 1] = .5; offsets[3 * 3 + 1] = .5; // the middle pair, up
  const objects = [{ id: 's', kind: 'sdf-sphere', matrix: new THREE.Matrix4().toArray(), parameters: { blend: .25, operation: 'union' },
    deformation: [{ id: 'cage', kind: 'lattice', matrix: new THREE.Matrix4().makeScale(2, 2, 2).toArray(), offsets, divisions: [6, 1, 1] }] }];
  const [buffer] = executeVolumeJob(rust, nano, { objects, settings: { resolution: 1, decimation: 0 }, indexed: true, quality: 'export' });
  assert.deepEqual(buffer.appliedModifiers, ['cage']);
  const mesh = new THREE.Mesh(sdfGeometry(buffer), new THREE.MeshBasicMaterial());
  const stl = exportSTL([mesh], 1024), stats = meshStatistics(stlTriangles(new Uint8Array(stl.buffer, stl.byteOffset, stl.byteLength)), 0);
  assert(stats.triangles > 0); assert.equal(stats.nonManifoldEdges, 0); assert(stats.signedVolume > 0);
  // The middle lifted: the top reaches above the unbent sphere's.
  mesh.geometry.computeBoundingBox();
  assert(mesh.geometry.boundingBox.max.y > .6, `top at ${mesh.geometry.boundingBox.max.y}`);
});
