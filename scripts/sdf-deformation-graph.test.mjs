import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

const { createSDF, meshSDFAsync, sdfSeed } = await load('sdf');
const { deformationDescriptor } = await load('sdf-deformation');
const { needsVolumeCPU } = await load('sdf-job');
const { createModifiers, sourceGeometry } = await load('modifiers');
const { executeVolumeJob } = await load('volume');
const { executeSDFJob } = await load('sdf-job-executor');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { exportSTL } = await load('stl');
const { bakeSDFPiece, sliceSDFAsync } = await load('sdf-slice');

function sphere(x = 0) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-sphere', sdf: { blend: 0, operation: 'union', radius: 1 } };
  mesh.position.x = x; return mesh;
}
function helper(kind, parent, active = true) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind, parentId: parent?.uuid ?? null };
  if (kind === 'field') {
    mesh.userData.fieldTargets = null;
    mesh.userData.field = { radius: 10, strength: 1, translation: [0, active ? .3 : 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  } else {
    mesh.scale.setScalar(3);
    mesh.userData.lattice = { targets: null, offsets: Array(81).fill(0) };
    if (active) mesh.userData.lattice.offsets[40] = .2;
  }
  return mesh;
}
function deferredRunner() {
  const requests = [];
  return { requests, run(job, key) { return new Promise((resolve, reject) => requests.push({ job, key, resolve, reject })); } };
}
function buffers(request, marker = 0) {
  return request.job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
    vertices: new Float32Array([0, marker, 0, 0, 0, 1, .2, marker, 0, 0, 0, 1, 0, marker + .2, 0, 0, 0, 1]),
    ...(object.deformation ? { appliedModifiers: object.deformation.map(modifier => modifier.id) } : {}) }));
}
async function finish(system, runner, marker = 0) {
  const request = runner.requests.at(-1); request.resolve(buffers(request, marker)); await system.whenIdle();
}
function dispose(objects, system, modifiers) {
  system?.dispose();
  for (const mesh of objects) { sourceGeometry(mesh).dispose(); mesh.material.dispose(); }
  objects.length = 0; modifiers?.update();
}

test('analytic deformation follows child and sibling graph relationships and snapshots helper inputs', () => {
  const a = sphere(), b = sphere(4), field = helper('field', a), folder = new THREE.Mesh();
  const objects = [a, b, field, folder], original = structuredClone(a.userData.sdf);
  const descriptor = deformationDescriptor(a, objects);
  assert.equal(descriptor.length, 1); assert.equal(descriptor[0].id, field.uuid);
  assert.equal(deformationDescriptor(b, objects), undefined);
  field.position.x = 2; field.userData.field.translation[1] = .6;
  assert.equal(descriptor[0].matrix[12], 0); assert.equal(descriptor[0].data.translation[1], .3, 'pending jobs keep their original inputs');
  field.userData.parentId = b.uuid;
  assert.equal(deformationDescriptor(a, objects), undefined); assert.equal(deformationDescriptor(b, objects)[0].id, field.uuid);
  field.userData.parentId = null; assert.equal(deformationDescriptor(b, objects), undefined, 'a detached unbound helper affects no operand');
  field.userData.fieldTargets = [a.uuid]; assert.equal(deformationDescriptor(a, objects)[0].id, field.uuid, 'explicit sibling binding');
  field.userData.parentId = folder.uuid; assert.equal(deformationDescriptor(a, objects), undefined, 'moving a bound helper outside the target hierarchy disables it');
  a.userData.parentId = folder.uuid; assert.equal(deformationDescriptor(a, objects)[0].id, field.uuid, 'restoring sibling membership restores the effect');
  assert.deepEqual(a.userData.sdf, original); dispose(objects);
});

test('identity Field and lattice helpers keep analytic jobs and completed geometry on the original path', async () => {
  const model = sphere(), field = helper('field', model, false), lattice = helper('lattice', model, false);
  const objects = [model, field, lattice], runner = deferredRunner(), system = createSDF({}, objects, undefined, runner);
  try {
    assert.equal(deformationDescriptor(model, objects), undefined);
    system.update(); assert.equal(runner.requests.length, 1); assert.equal(needsVolumeCPU(runner.requests[0].job), false);
    await finish(system, runner); const completed = system.geometry(model);
    field.position.set(3, 2, 1); lattice.rotation.z = .4;
    assert.equal(system.update(), false); assert.equal(runner.requests.length, 1, 'moving an identity helper does not request a volume rebuild');
    assert.equal(system.geometry(model), completed);
    field.userData.field.translation[1] = 1; field.userData.field.strength = 0;
    assert.equal(deformationDescriptor(model, objects), undefined); system.update();
    assert.equal(runner.requests.length, 1, 'zero-strength Fields need no NanoVDB dependency');
    const ordinary = runner.requests[0].job.objects[0];
    assert.equal(needsVolumeCPU({ ...runner.requests[0].job, objects: [], cut: { cutter: ordinary, inside: false } }), false);
    const active = { ...ordinary, deformation: [{ id: field.uuid, kind: 'field', matrix: new THREE.Matrix4().toArray(), data: { ...field.userData.field, strength: 1 } }] };
    assert.equal(needsVolumeCPU({ ...runner.requests[0].job, objects: [], cut: { cutter: active, inside: false } }), true, 'a deformed cut operand also loads the CPU path');
  } finally { dispose(objects, system); }
});

// A lattice bending a shape that stands alone bends its finished surface
// instead (next test); here a neighbour keeps it on the worker's path.
for (const kind of ['field', 'lattice']) test(`${kind} edits, detachment and removal rebuild the graph while completed operands remain undistorted`, async () => {
  const model = sphere(), modifier = helper(kind, model, false), objects = [model, modifier];
  if (kind === 'lattice') objects.push(sphere(1.5));
  const definition = structuredClone(model.userData.sdf), seed = model.geometry;
  const runner = deferredRunner(), system = createSDF({}, objects, undefined, runner);
  const modifiers = createModifiers(objects, undefined, object => system.geometry(object));
  const positions = () => Array.from(model.geometry.getAttribute('position').array);
  try {
    system.update(); await finish(system, runner); modifiers.update(); const completed = model.geometry, originalPositions = positions();
    assert.equal(completed.userData.preBooleanDeformation, true);
    if (kind === 'field') modifier.userData.field.translation[1] = .3;
    else modifier.userData.lattice.offsets[40] = .2;
    system.update(); assert.equal(runner.requests.length, 2); assert.equal(needsVolumeCPU(runner.requests[1].job), true);
    modifiers.update(); assert.equal(model.geometry, completed); assert.deepEqual(positions(), originalPositions, 'keep the last completed surface while the new job runs');
    await finish(system, runner, 1); modifiers.update();
    assert.equal(model.geometry, system.geometry(model), 'the worker-evaluated helper must not run again on owner fragments');
    assert.deepEqual(model.geometry.userData.appliedModifiers, [modifier.uuid]);
    const own = request => request.job.objects.find(object => object.id === model.uuid);
    const beforeEdit = own(runner.requests[1]).deformation[0];
    if (kind === 'field') modifier.userData.field.translation[1] = .6;
    else modifier.userData.lattice.offsets[40] = .4;
    system.update(); assert.equal(runner.requests.length, 3);
    assert.equal(kind === 'field' ? beforeEdit.data.translation[1] : beforeEdit.offsets[40], kind === 'field' ? .3 : .2);
    await finish(system, runner, 2); modifiers.update();
    modifier.position.x = .25; system.update();
    assert.equal(runner.requests.length, 4);
    assert.equal(own(runner.requests[3]).deformation[0].matrix[12], .25, 'moving the helper frame invalidates its completed surface');
    assert.equal(beforeEdit.matrix[12], 0, 'helper movement cannot mutate pending snapshots');
    await finish(system, runner, 3); modifiers.update();
    modifier.userData.parentId = null; system.update();
    assert.equal(runner.requests.length, 5); assert.equal(needsVolumeCPU(runner.requests[4].job), false);
    await finish(system, runner); modifiers.update(); assert.deepEqual(positions(), originalPositions);
    modifier.userData.parentId = model.uuid; system.update();
    assert.equal(runner.requests.length, 6); assert.equal(needsVolumeCPU(runner.requests[5].job), true);
    await finish(system, runner, 2); modifiers.update();
    objects.splice(objects.indexOf(modifier), 1); system.update();
    assert.equal(runner.requests.length, 7); assert.equal(needsVolumeCPU(runner.requests[6].job), false);
    await finish(system, runner); modifiers.update(); assert.deepEqual(positions(), originalPositions);
    assert.deepEqual(model.userData.sdf, definition); assert.equal(sourceGeometry(model), seed);
  } finally {
    if (!objects.includes(modifier)) { modifier.geometry.dispose(); modifier.material.dispose(); }
    dispose(objects, system, modifiers);
  }
});

test('a lattice bends a lone shape\'s finished surface: edits need no job, and a neighbour in reach blends again', async () => {
  const { latticeGeometry } = await load('modifier-math');
  const model = sphere(), lattice = helper('lattice', model, false), objects = [model, lattice];
  const runner = deferredRunner(), system = createSDF({}, objects, undefined, runner);
  const modifiers = createModifiers(objects, undefined, object => system.geometry(object));
  const positions = geometry => Array.from(geometry.getAttribute('position').array);
  try {
    system.update(); await finish(system, runner); modifiers.update();
    const completed = system.geometry(model);
    assert.equal(completed.userData.preBooleanDeformation, false);
    lattice.userData.lattice.offsets[40] = .2;
    assert.equal(system.update(), false); assert.equal(runner.requests.length, 1, 'bending needs no new job');
    assert.equal(runner.requests[0].job.objects[0].deformation, undefined);
    modifiers.update();
    model.updateWorldMatrix(true, false); lattice.updateWorldMatrix(true, false);
    const expected = latticeGeometry(completed, lattice.matrixWorld.clone().invert().multiply(model.matrixWorld), lattice.userData.lattice.offsets);
    assert.deepEqual(positions(model.geometry), positions(expected), 'the shown surface is the finished one, bent');
    // The cage's middle moved 0.6: a sphere 0.7 away stays apart, one 0.5 away blends.
    const neighbour = sphere(2.7); objects.push(neighbour);
    system.update(); assert.equal(runner.requests.length, 2);
    assert.deepEqual(runner.requests[1].job.objects.map(object => object.id), [neighbour.uuid], 'only the new sphere needs meshing');
    neighbour.position.x = 2.5; system.update(); assert.equal(runner.requests.length, 3);
    const job = runner.requests[2].job;
    assert.equal(needsVolumeCPU(job), true); assert.equal(job.objects.find(object => object.id === model.uuid).deformation[0].id, lattice.uuid);
  } finally { dispose(objects, system, modifiers); }
});

test('the real live graph combines originally distant operands after Field deformation and exports one closed union', async () => {
  const rust = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
  const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const a = sphere(-4), b = sphere(), field = helper('field', a);
  field.userData.field.radius = 1000; field.userData.field.translation = [4, 0, 0];
  const objects = [a, b, field], sourceParameters = [a, b].map(object => structuredClone(object.userData.sdf)), requests = [];
  const runner = { async run(job, key) {
    requests.push({ job, key });
    return needsVolumeCPU(job) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job);
  } };
  const system = createSDF(rust, objects, undefined, runner); system.setMeshing({ resolution: 1 });
  const modifiers = createModifiers(objects, undefined, object => system.geometry(object));
  try {
    system.update(); await system.whenIdle(); modifiers.update();
    assert.equal(requests.length, 1, 'initial analytic bounds must not split a deformed operand from its eventual neighbor');
    assert.equal(requests[0].job.objects.length, 2); assert.equal(needsVolumeCPU(requests[0].job), true);
    const data = exportSTL([a, b], 1024);
    const stats = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), 0);
    assert(stats.triangles > 0); assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
    assert(stats.min[0] > -1.1 && stats.max[0] < 1.1);
    assert(stats.signedVolume > 3.9 && stats.signedVolume < 4.4, 'overlapping operands export one sphere rather than two coincident surfaces');
    assert.deepEqual([a.userData.sdf, b.userData.sdf], sourceParameters);
    assert.equal(sourceGeometry(a).getAttribute('position').count, 0, 'the editable operand remains analytic');
  } finally { dispose(objects, system, modifiers); }
});

test('async Split into Two bakes a partial Field once and exports two closed pieces capped at the cutter plane', async () => {
  const rust = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
  const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const a = sphere(-.333), b = sphere(.42), field = helper('field', a);
  a.userData.sdf.blend = b.userData.sdf.blend = .25;
  field.userData.field.radius = 1000; field.userData.field.translation[1] = .5;
  const cutter = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  cutter.userData = { kind: 'sdf-cube', sdf: { operation: 'union', blend: 0, width: 4, height: 8, depth: 8 } };
  cutter.position.x = 2; // Its left face divides the target at world X=0.
  const objects = [a, b, field, cutter], before = objects.map(object => ({
    data: structuredClone(object.userData), position: object.position.toArray(), quaternion: object.quaternion.toArray(), scale: object.scale.toArray(), geometry: object.geometry,
  }));
  const requests = [], runner = { async run(job, key) {
    requests.push({ job, key });
    return needsVolumeCPU(job) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job);
  } };
  const pieces = await sliceSDFAsync([a, b], cutter, objects, { resolution: 1, decimation: 0 }, runner, 'partial-field-split');
  try {
    assert.equal(requests.length, 2); assert.deepEqual(requests.map(request => request.job.cut.inside), [false, true]);
    const results = pieces.map(geometry => {
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()); mesh.userData.kind = 'stl';
      try {
        const data = exportSTL([mesh], 1024), triangles = stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        const stats = meshStatistics(triangles, 0);
        assert(stats.triangles > 0); assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
        assert(stats.signedVolume > 0); assert(triangles.every(Number.isFinite));
        let capFaces = 0;
        for (let i = 0; i < triangles.length; i += 9) {
          if ([triangles[i], triangles[i + 3], triangles[i + 6]].every(x => Math.abs(x) < 1e-5)) capFaces++;
        }
        assert(capFaces > 10, 'each baked piece retains a planar closed cap at X=0');
        return stats;
      } finally { mesh.material.dispose(); }
    });
    const [outside, inside] = results;
    assert(Math.abs(outside.max[0]) < .02); assert(Math.abs(inside.min[0]) < .02);
    assert(outside.min[0] < -1.2 && inside.max[0] > 1.3, 'the split retains opposite sides of the original targets');
    assert(outside.max[1] > 1.4 && outside.max[1] < 1.58, 'the raised operand is baked at its once-deformed height');
    assert(inside.max[1] > 1.3 && inside.max[1] < 1.58, 'the second piece retains the raised contour without another Field pass');
    for (const [index, object] of objects.entries()) {
      assert.deepEqual(object.userData, before[index].data); assert.deepEqual(object.position.toArray(), before[index].position);
      assert.deepEqual(object.quaternion.toArray(), before[index].quaternion); assert.deepEqual(object.scale.toArray(), before[index].scale);
      assert.equal(object.geometry, before[index].geometry);
    }
  } finally { pieces.forEach(piece => piece.dispose()); dispose(objects); }
});

test('async Split into Two of a shape bent by its own lattice splits where the cutter stands, as the scene cuts it', async () => {
  const rust = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
  const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const runner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job); } };
  const meshing = { resolution: 1, decimation: 0 };
  // How far across x a mesh reaches above y = 0.6, near the top, where the lattice moves the sphere most.
  const top = geometry => {
    const positions = geometry.getAttribute('position'); let min = Infinity, max = -Infinity;
    for (let i = 0; i < positions.count; i++) if (positions.getY(i) > .6) { min = Math.min(min, positions.getX(i)); max = Math.max(max, positions.getX(i)); }
    return { min, max };
  };
  // A box whose left face stands at x = 0: at the top level (the cut flat, the
  // sphere bent alone), and beneath the sphere (bent with it: the cut bends once).
  for (const under of [false, true]) {
    const a = sphere(), lattice = helper('lattice', a, false);
    for (const i of [6, 7, 8, 15, 16, 17, 24, 25, 26]) lattice.userData.lattice.offsets[i * 3] = .1; // its top layer, to the right
    const box = operation => {
      const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
      mesh.userData = { kind: 'sdf-cube', parentId: under ? a.uuid : null, sdf: { operation, hardCut: true, blend: 0, width: 4, height: 8, depth: 8 } };
      mesh.position.x = 2; return mesh;
    };
    const cutter = box('subtract'), keeper = box('intersect'), objects = [a, lattice, cutter];
    // What the scene shows: the sphere as the cutter cuts it, and as the same box set to Intersect keeps it.
    const shown = bakeSDFPiece(await meshSDFAsync([a, cutter], meshing, undefined, runner, false, 'scene', 'export', objects), [a], objects);
    const kept = bakeSDFPiece(await meshSDFAsync([a, keeper], meshing, undefined, runner, false, 'scene', 'export', [a, lattice, keeper]), [a], [a, lattice, keeper]);
    const pieces = await sliceSDFAsync([a], cutter, objects, meshing, runner, 'lattice-split');
    try {
      const [outside, inside] = pieces.map(top), scene = top(shown), keeps = top(kept);
      if (!under) assert(Math.abs(scene.max) < .02 && Math.abs(keeps.min) < .02, 'the scene cuts the bent sphere flat');
      else assert(scene.max > .15 && keeps.min > .1, 'the scene bends the cut with the sphere');
      assert(Math.abs(outside.max - scene.max) < .02, `the outside piece ends where the scene's cut does (${outside.max.toFixed(3)}, the scene ${scene.max.toFixed(3)})`);
      assert(Math.abs(inside.min - keeps.min) < .02, `the inside piece begins where the scene's cut does (${inside.min.toFixed(3)}, the scene ${keeps.min.toFixed(3)})`);
    } finally { pieces.forEach(piece => piece.dispose()); shown.dispose(); kept.dispose(); dispose([a, lattice, cutter, keeper]); }
  }
});
