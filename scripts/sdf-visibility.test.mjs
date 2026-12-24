import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const { createSDF, meshSDF, sdfSeed } = await load('sdf');
const { createModifiers } = await load('modifiers');
const { executeSDFJob } = await load('sdf-job-executor');
const { exportSTL } = await load('stl');
const { applyObjectVisibility } = await load('object-visibility');

function model(kind, x = 0, parameters = {}) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  object.position.x = x;
  return object;
}
function statistics(surfaces) {
  const meshes = [...surfaces].map(([object, geometry]) => {
    object.updateWorldMatrix(true, false);
    const copy = new THREE.Mesh(geometry.clone().applyMatrix4(object.matrixWorld), object.material);
    copy.userData.kind = object.userData.kind;
    return copy;
  });
  try {
    const bytes = exportSTL(meshes);
    return meshStatistics(stlTriangles(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)), 0);
  } finally { meshes.forEach(mesh => mesh.geometry.dispose()); }
}
function closed(stats) {
  assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
  assert(stats.signedVolume > 0);
}
function size(geometry) { geometry.computeBoundingBox(); return geometry.boundingBox.getSize(new THREE.Vector3()).toArray(); }

test('hiding an additive SDF rebuilds a closed visible operand without changing full-scene meshing', () => {
  const a = model('sphere'), b = model('sphere', 1.2), objects = [a, b];
  const system = createSDF(wasm, objects); system.update();
  const firstA = system.geometry(a), firstB = system.geometry(b);
  const all = statistics(new Map([[a, firstA], [b, firstB]])); closed(all);
  b.userData.hidden = true; applyObjectVisibility(objects); system.update();
  const single = statistics(new Map([[a, system.geometry(a)]])); closed(single);
  assert(single.dimensions.every(dimension => Math.abs(dimension - 2) < .01));
  assert(all.signedVolume > single.signedVolume * 1.4);
  // (Compared here: on a failure assert.equal writes out both surfaces, and took 5 GB in five seconds over it.)
  assert(system.geometry(b) === firstB, 'A hidden surface remains cached for a quick reveal.');
  assert.equal(b.visible, false);
  const exported = meshSDF(wasm, objects);
  try {
    const full = statistics(exported); closed(full);
    assert(Math.abs(full.signedVolume - all.signedVolume) < 1e-5, 'Explicit meshing/export retains the complete graph.');
  } finally { exported.forEach(geometry => geometry.dispose()); }
  b.userData.hidden = false; system.update();
  closed(statistics(new Map(objects.map(object => [object, system.geometry(object)]))));
  system.dispose(); objects.forEach(object => object.material.dispose());
});

test('a hidden cutter takes no part: its cut goes, and comes back when it is shown; one only isolated out of view still cuts', async () => {
  const sphere = model('sphere'), cutter = model('cube', .65, { operation: 'subtract' }), jobs = [], objects = [sphere, cutter];
  const runner = { async run(job) { jobs.push(job); return executeSDFJob(wasm, job); } };
  const system = createSDF(wasm, objects, undefined, runner);
  await system.whenIdle(); const cut = system.geometry(sphere);
  const cutVolume = statistics(new Map([[sphere, cut]])); closed(cutVolume);
  assert(jobs[0].objects.some(object => object.id === cutter.uuid));
  const whole = 4 / 3 * Math.PI;
  assert(cutVolume.signedVolume < whole * .9, 'the cutter cuts while it is shown');
  // Its eye closed: the sphere is whole.
  cutter.userData.hidden = true; applyObjectVisibility(objects);
  system.update(); await system.whenIdle();
  const hidden = statistics(new Map([[sphere, system.geometry(sphere)]])); closed(hidden);
  assert(Math.abs(hidden.signedVolume - whole) < whole * .02, `whole without its hidden cutter (${hidden.signedVolume})`);
  assert(!jobs[jobs.length - 1].objects.some(object => object.id === cutter.uuid), 'a hidden cutter is not sent to the mesher');
  // Shown again: cut again.
  cutter.userData.hidden = false; applyObjectVisibility(objects);
  system.update(); await system.whenIdle();
  const shown = statistics(new Map([[sphere, system.geometry(sphere)]]));
  assert(Math.abs(shown.signedVolume - cutVolume.signedVolume) < 1e-4);
  // Isolated out of view (isolating the sphere), it cuts on: no new job, the same surface.
  const count = jobs.length, geometry = system.geometry(sphere);
  cutter.userData.isolatedOut = true; applyObjectVisibility(objects);
  assert.equal(system.update(), false); await system.whenIdle();
  assert.equal(jobs.length, count); assert.equal(system.geometry(sphere), geometry);
  // Hidden by its parent's eye, it takes no part either: a cutter beneath a
  // hidden cutter (which shares its reach: everything) cuts nothing.
  cutter.userData.isolatedOut = false;
  const group = model('cube', 5, { operation: 'subtract' }); group.userData.hidden = true;
  const other = model('cube', .65, { operation: 'subtract' }); other.userData.parentId = group.uuid;
  const second = createSDF(wasm, [sphere, group, other], undefined, runner);
  await second.whenIdle();
  const under = statistics(new Map([[sphere, second.geometry(sphere)]]));
  assert(Math.abs(under.signedVolume - whole) < whole * .02, 'a cutter beneath a hidden parent cuts nothing');
  group.userData.hidden = false; second.update(); await second.whenIdle();
  const shownUnder = statistics(new Map([[sphere, second.geometry(sphere)]]));
  assert(Math.abs(shownUnder.signedVolume - cutVolume.signedVolume) < 1e-4, 'and cuts everything once its parent is shown');
  second.dispose(); group.material.dispose(); other.material.dispose();
  system.dispose(); sphere.material.dispose(); cutter.material.dispose();
});

test('visible instance chains update a masked SDF source independently from visible unions', () => {
  const source = model('sphere', 0, { radius: .75 }), box = model('cube');
  source.userData.isolatedOut = true;
  const first = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  first.userData = { kind: 'instance', parentId: source.uuid, isolatedOut: true };
  const second = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  second.userData = { kind: 'instance', parentId: first.uuid }; second.position.x = 3;
  const objects = [source, box, first, second], system = createSDF(wasm, objects);
  const modifiers = createModifiers(objects, undefined, system.geometry);
  applyObjectVisibility(objects); system.update(); modifiers.update();
  assert.equal(source.visible, false); assert.equal(first.visible, false); assert.equal(second.visible, true);
  assert.equal(second.geometry, source.geometry);
  assert(Math.abs(size(second.geometry)[0] - 1.5) < .02);
  assert(size(box.geometry).every(dimension => dimension < 1.17), 'The hidden source cannot merge into the visible cube.');
  const old = second.geometry, boxGeometry = box.geometry;
  source.userData.sdf.radius = 1.2; system.update(); modifiers.update();
  assert.notEqual(second.geometry, old); assert.equal(second.geometry, source.geometry);
  assert(Math.abs(size(second.geometry)[0] - 2.4) < .02);
  assert.equal(box.geometry, boxGeometry, 'Unrelated visible SDFs keep their completed surface.');
  closed(statistics(new Map([[second, second.geometry]])));
  system.dispose(); objects.forEach(object => object.material.dispose());
});

test('a queued hidden-source result cannot resurrect its isolated visible instance after deletion', async () => {
  const source = model('sphere'); source.userData.hidden = true;
  const instance = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial()); instance.userData.kind = 'instance';
  const objects = [source, instance], pending = [], cancelled = [];
  const runner = { run(job, key) { return new Promise(resolve => pending.push({ job, key, resolve })); }, cancel(key) { cancelled.push(key); } };
  const system = createSDF(wasm, objects, undefined, runner); system.update();
  assert.equal(pending.length, 1); assert.match(pending[0].key, /^live:source:/);
  objects.pop(); system.update(); assert(cancelled.includes(pending[0].key));
  pending[0].resolve(executeSDFJob(wasm, pending[0].job)); await system.whenIdle();
  assert.equal(system.triangles, 0); assert.equal(system.geometry(instance), undefined);
  system.dispose(); source.material.dispose(); instance.material.dispose();
});
