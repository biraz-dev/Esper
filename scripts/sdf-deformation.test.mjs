import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

const { executeVolumeJob } = await load('volume');
const { executeSDFJob } = await load('sdf-job-executor');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { sdfGeometry } = await load('sdf-buffers');
const { exportSTL } = await load('stl');
const rust = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
const identity = () => new THREE.Matrix4().toArray();
const sphere = (id, x = 0) => ({ id, kind: 'sdf-sphere', matrix: new THREE.Matrix4().makeTranslation(x, 0, 0).toArray(),
  parameters: { blend: .25, operation: 'union' } });
const field = (translation = [0, .5, 0]) => ({ id: 'field', kind: 'field', matrix: identity(), data: {
  radius: 10, strength: 1, translation, rotation: [0, 0, 0], scale: [1, 1, 1],
} });
const job = (objects, resolution = 1) => ({ objects, settings: { resolution, decimation: 0 }, indexed: true, quality: 'export' });

function exported(objects, buffers) {
  const meshes = buffers.map((buffer, i) => {
    const mesh = new THREE.Mesh(sdfGeometry(buffer), new THREE.MeshBasicMaterial());
    mesh.userData.kind = objects[i].kind; mesh.matrixAutoUpdate = false; mesh.matrix.fromArray(objects[i].matrix);
    mesh.matrixWorldNeedsUpdate = true;
    return mesh;
  });
  try {
    const stl = exportSTL(meshes, 1024), triangles = stlTriangles(new Uint8Array(stl.buffer, stl.byteOffset, stl.byteLength));
    return { triangles, stats: meshStatistics(triangles, 0) };
  } finally { meshes.forEach(mesh => { mesh.geometry.dispose(); mesh.material.dispose(); }); }
}

function closed(result) {
  assert(result.stats.triangles > 0);
  assert.equal(result.stats.nonManifoldEdges, 0, 'the complete Boolean surface must be closed');
  assert.equal(result.stats.degenerateTriangles, 0);
  assert(result.stats.signedVolume > 0, 'outward triangle winding');
  assert(result.triangles.every(Number.isFinite));
}

test('a Field on only one blended sphere deforms the operand before Boolean meshing and exports a reconvertible solid', () => {
  const objects = [sphere('a', -.333), sphere('b', .42)];
  objects[0].deformation = [field()];
  const before = structuredClone(objects), buffers = executeVolumeJob(rust, nano, job(objects));
  const result = exported(objects, buffers); closed(result);
  assert.deepEqual(buffers[0].appliedModifiers, ['field']);
  assert.equal(buffers[1].appliedModifiers, undefined);
  assert.deepEqual(objects, before, 'analytic parameters and helper transforms are immutable');
  assert(nano.convert(result.triangles, { voxelSize: .1, bandVoxels: 4, memoryLimitMB: 256 }).byteLength > 0,
    'actual NanoVDB accepts the exported solid without repair');
});

test('a lattice on one blended operand preserves closed shared boundaries', () => {
  const offsets = Array(81).fill(0); offsets[13 * 3 + 1] = .18;
  const objects = [sphere('a', -.333), sphere('b', .42)];
  objects[0].deformation = [{ id: 'lattice', kind: 'lattice', matrix: new THREE.Matrix4().makeScale(3, 3, 3).toArray(), offsets }];
  const before = structuredClone(objects), buffers = executeVolumeJob(rust, nano, job(objects));
  closed(exported(objects, buffers));
  assert.deepEqual(buffers[0].appliedModifiers, ['lattice']);
  assert.deepEqual(objects, before);
});

test('deformation uses world helper frames through mirrored nonuniform parent transforms', () => {
  const parent = new THREE.Matrix4().compose(new THREE.Vector3(3, -2, 4),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(.2, -.3, .1)), new THREE.Vector3(-1.2, .8, 1.1));
  const objects = [sphere('a', -.333), sphere('b', .42)];
  for (const object of objects) object.matrix = parent.clone().multiply(new THREE.Matrix4().fromArray(object.matrix)).toArray();
  const deformation = field(); deformation.matrix = parent.toArray(); objects[0].deformation = [deformation];
  const buffers = executeVolumeJob(rust, nano, job(objects)); closed(exported(objects, buffers));
  for (const buffer of buffers) assert(buffer.vertices.every(Number.isFinite));
});

test('deformed bounds join previously distant operands before component sampling', () => {
  const objects = [sphere('a', -4), sphere('b')], deformation = field([4, 0, 0]);
  deformation.data.radius = 1000; objects[0].deformation = [deformation];
  const result = exported(objects, executeVolumeJob(rust, nano, job(objects))); closed(result);
  assert(result.stats.min[0] > -1.2 && result.stats.max[0] < 1.2, 'both operands now occupy the same region');
  assert(result.stats.signedVolume < 5.5, 'the smooth union occupies one sphere region, not two distant spheres');
});

test('deformed subtraction uses a closed standalone cutter and cuts at its evaluated position', () => {
  const solid = sphere('solid'); solid.parameters.blend = 0;
  const deformation = field([-9, 0, 0]); deformation.data.radius = 1000;
  const cutter = { id: 'cut', kind: 'sdf-cube', matrix: new THREE.Matrix4().makeTranslation(10, 0, 0).toArray(),
    parameters: { operation: 'subtract', hardCut: true, blend: 0, width: 2, height: 4, depth: 4 }, deformation: [deformation] };
  const objects = [solid, cutter], buffers = executeVolumeJob(rust, nano, job(objects));
  const result = exported(objects, buffers); closed(result);
  assert(Math.abs(result.stats.max[0]) < .08, 'the cutter moved to X=1, so its left face cuts at X=0');
  assert(Math.abs(result.stats.signedVolume - 2 * Math.PI / 3) < .2);
  assert.equal(buffers[1].vertices.length, 0, 'the negative operand remains a helper');
  assert.deepEqual(buffers[1].appliedModifiers, ['field']);
});

test('removing deformation restores the unchanged analytic path and detail settings refine the evaluated source', () => {
  const source = sphere('a'), definition = structuredClone(source);
  source.deformation = [field()];
  const low = executeVolumeJob(rust, nano, job([source], 1));
  const medium = executeVolumeJob(rust, nano, job([source], 2));
  const corners = buffer => buffer.index?.length ?? buffer.vertices.length / 6;
  assert(corners(medium[0]) > corners(low[0]) * 1.2, 'resolution controls the deformed operand and output field');
  delete source.deformation; assert.deepEqual(source, definition);
  const restored = executeVolumeJob(rust, nano, job([source])), baseline = executeSDFJob(rust, job([source]));
  assert.deepEqual(restored[0].vertices, baseline[0].vertices);
  assert.deepEqual(restored[0].index, baseline[0].index);
});

test('invalid deformation transforms fail clearly without modifying source definitions', () => {
  const source = sphere('a'), deformation = field(); deformation.matrix = new THREE.Matrix4().makeScale(0, 1, 1).toArray();
  source.deformation = [deformation]; const before = structuredClone(source);
  assert.throws(() => executeVolumeJob(rust, nano, job([source])), /singular|nonfinite/);
  assert.deepEqual(source, before);
});

test('preview and export operand order produce the same deformed smooth union and soft cuts', () => {
  const a = sphere('a', -.55); a.parameters.blend = .1; a.deformation = [field([0, .25, .05])];
  const b = sphere('b'); b.matrix = new THREE.Matrix4().makeTranslation(.3, .15, .1).toArray(); b.parameters.blend = .6;
  const c = sphere('c'); c.matrix = new THREE.Matrix4().makeTranslation(0, -.3, .3).toArray(); c.parameters.blend = .3;
  const d = sphere('d'); d.matrix = new THREE.Matrix4().makeTranslation(.1, 1.3, .2).toArray();
  d.parameters = { operation: 'subtract', blend: .15, radius: .8 };
  const e = sphere('e'); e.matrix = new THREE.Matrix4().makeTranslation(-.1, .25, 1.25).toArray();
  e.parameters = { operation: 'subtract', blend: .35, radius: .8 };
  const objects = [a, b, c, d, e], before = structuredClone(objects);
  let baseline;
  for (const order of [[a, b, c, d, e], [e, d, c, b, a], [b, a, e, d, c]]) {
    const buffers = executeVolumeJob(rust, nano, job(order));
    assert.deepEqual(buffers.map(buffer => buffer.id), order.map(object => object.id), 'the transport retains caller order');
    const current = new Map(buffers.map(buffer => [buffer.id, buffer]));
    if (!baseline) baseline = current;
    else for (const object of objects) {
      assert.deepEqual(current.get(object.id).vertices, baseline.get(object.id).vertices,
        `${object.id} has identical local geometry, hence identical geometry under its unchanged world transform`);
      assert.deepEqual(current.get(object.id).index, baseline.get(object.id).index);
    }
    assert.deepEqual(current.get('a').appliedModifiers, ['field']);
    assert.deepEqual(objects, before, 'sorting does not change source definitions or helper sequence');
  }
});
