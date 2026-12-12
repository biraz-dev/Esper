import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync('cargo', ['build', '--manifest-path', 'rust/Cargo.toml', '--target', 'wasm32-unknown-unknown', '--release', '--locked'], { cwd: root, stdio: 'pipe' });
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const rust = (await WebAssembly.instantiate(readFileSync(new URL('../rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm', import.meta.url)))).instance.exports;
const { meshSDF, sdfSeed } = await load('sdf');
const { sliceSDF } = await load('sdf-slice');
const { createModifiers } = await load('modifiers');
const { normalizeField } = await load('field');
const { exportSTL } = await load('stl');
const { encodeProject, decodeProject } = await load('project');
const { captureSceneObjects } = await load('scene-state');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
const settings = { voxelSize: .07, bandVoxels: 4, previewVoxelSize: .14, exportVoxelSize: .105, memoryLimitMB: 128 };
const meshing = { resolution: 1, decimation: 0 };
function primitive(id, kind, position, scale = [1, 1, 1]) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.uuid = id;
  mesh.userData = { kind: `sdf-${kind}`, shading: 'white', sdf: { blend: .25, operation: 'union' } };
  mesh.position.fromArray(position); mesh.scale.fromArray(scale);
  return mesh;
}
function targets() {
  // Nonbinary translations expose independent Float32 owner-local round trips.
  return [primitive('a', 'sphere', [-.333, .12, -.17]), primitive('b', 'sphere', [.42, .07, .11])];
}
function attribute(geometry, name) {
  const a = geometry.getAttribute(name), values = new Float32Array(a.count * 3);
  for (let i = 0; i < a.count; i++) for (let axis = 0; axis < 3; axis++) values[i * 3 + axis] = a.getComponent(i, axis);
  return values;
}
function triangles(geometry) {
  const p = geometry.getAttribute('position'), count = geometry.index?.count ?? p.count;
  const result = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) for (let axis = 0; axis < 3; axis++) result[i * 3 + axis] = p.getComponent(geometry.index?.getX(i) ?? i, axis);
  return result;
}
function closed(positions) {
  const stats = meshStatistics(positions, 0);
  assert.equal(stats.nonManifoldEdges, 0, 'Packed coordinates must close exactly, without fuzzy validation.');
  assert.equal(stats.degenerateTriangles, 0);
  assert(stats.signedVolume > 0);
}
function exported(meshes) {
  const data = exportSTL(meshes);
  return stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
}
function release(meshes) { meshes.forEach(mesh => { mesh.geometry.dispose(); mesh.material.dispose(); }); }

test('modified blended SDFs retain export precision cleanup and reimport into actual NanoVDB WASM', () => {
  const models = targets(), surfaces = meshSDF(rust, models, meshing);
  surfaces.forEach(geometry => { geometry.userData.unrelated = 'do not propagate'; });
  const originals = models.map(mesh => attribute(surfaces.get(mesh), 'position'));
  const field = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  field.userData = { kind: 'field', fieldTargets: models.map(mesh => mesh.uuid), field: normalizeField({ radius: 10, translation: [.2, .25, .1] }) };
  const objects = [...models, field], modifiers = createModifiers(objects, () => {}, mesh => surfaces.get(mesh));
  try {
    modifiers.update();
    models.forEach((mesh, i) => {
      assert.notEqual(mesh.geometry, surfaces.get(mesh));
      assert.equal(mesh.geometry.userData.sdfSmoothNormals, true);
      assert.equal(mesh.geometry.userData.unrelated, undefined, 'Only SDF precision provenance is propagated.');
      assert.deepEqual(attribute(surfaces.get(mesh), 'position'), originals[i], 'The implicit source stays immutable.');
    });
    const positions = exported(models);
    assert.equal(positions.length, originals.reduce((sum, positions) => sum + positions.length, 0), 'No source triangles are lost.');
    closed(positions);
    assert(nano.convert(positions, settings).length > 0, 'The exported solid must pass the real native topology check.');
  } finally {
    objects.length = 0; modifiers.update();
    surfaces.forEach(geometry => geometry.dispose()); release([...models, field]);
  }
});

test('multi-owner Slice bakes closed ordinary sources and preserves smooth normals through project save and open', () => {
  const models = targets(), cutter = primitive('c', 'cube', [.1, .75, .15], [1.4, 1.1, 2.5]);
  const expectedNormals = [false, true].map(inside => {
    const surfaces = meshSDF(rust, models, meshing, { cutter, inside }), normals = [];
    for (const mesh of models) {
      mesh.updateWorldMatrix(true, false);
      const n = surfaces.get(mesh).getAttribute('normal'), matrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      for (let i = 0; i < n.count; i++) normals.push(...new THREE.Vector3().fromBufferAttribute(n, i).applyNormalMatrix(matrix).toArray());
    }
    surfaces.forEach(geometry => geometry.dispose());
    return Float32Array.from(normals);
  });
  const pieces = sliceSDF(rust, models, cutter, [...models, cutter], meshing);
  const baked = pieces.map((geometry, i) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshMatcapMaterial());
    mesh.uuid = `piece-${i}`; mesh.userData = { kind: 'stl', shading: 'white' };
    return mesh;
  });
  let restored = [];
  try {
    for (let i = 0; i < pieces.length; i++) {
      const positions = triangles(pieces[i]);
      assert.equal(positions.length, expectedNormals[i].length, 'A precision repair retains the sampled triangles.');
      closed(positions); // A bake must be sound before any exporter can clean it.
      assert.deepEqual(attribute(pieces[i], 'normal'), expectedNormals[i], 'Seam repair preserves the original smooth shading.');
      assert(nano.convert(positions, settings).length > 0);
    }
    const scene = { objects: captureSceneObjects(baked), selected: [], points: null, curvePoints: null, editingPivot: null,
      defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } };
    restored = decodeProject(encodeProject(scene)).scene.objects;
    restored.forEach((row, i) => {
      assert.equal(row.kind, 'stl');
      assert.deepEqual(attribute(row.geometry, 'position'), attribute(pieces[i], 'position'));
      assert.deepEqual(attribute(row.geometry, 'normal'), expectedNormals[i]);
      closed(triangles(row.geometry));
      const mesh = new THREE.Mesh(row.geometry, new THREE.MeshMatcapMaterial()); mesh.userData.kind = 'stl';
      const positions = exported([mesh]); closed(positions);
      assert(nano.convert(positions, settings).length > 0);
      mesh.material.dispose();
    });
  } finally {
    restored.forEach(row => row.geometry.dispose()); release([...baked, ...models, cutter]);
  }
});
