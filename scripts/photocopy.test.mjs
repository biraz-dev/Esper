import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The photocopy test: a detailed converted model, edited, saved and reopened
// fifty times through the app's own paths, must come back exactly as it
// began. Every shape is recomputed from the stored original and parameters,
// so nothing may erode generation after generation, as a rescanned
// photograph would.
const { encodeProject, decodeProject } = await load('project');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { meshSDFAsync, sdfSeed } = await load('sdf');
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, clearVolumeCaches } = await load('volume');
const { executeSDFJob } = await load('sdf-job-executor');
const { needsVolumeCPU } = await load('sdf-job');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
// Runs the app's jobs on the real kernels, in this thread.
const runner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job); } };

const suzanne = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
const packed = new Float32Array(suzanne.buffer.slice(suzanne.byteOffset, suzanne.byteOffset + suzanne.byteLength));
const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
const source = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(repairMesh({ positions: raw }).positions, 3));
source.computeVertexNormals();

const matrix = (position = [0, 0, 0], scale = 1) => new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale)).toArray();
function row(id, kind, geometry, extra = {}) {
  const m = extra.matrix ?? matrix();
  const position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
  new THREE.Matrix4().fromArray(m).decompose(position, rotation, scale);
  return { id, parentId: null, name: id, kind, shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: m, matrixAutoUpdate: true, geometry, position: position.toArray(), rotation: rotation.toArray(), scale: scale.toArray(),
    displayScale: null, cylinder: null, lattice: null, symmetrySize: undefined, curve: null, radial: null, pivot: null,
    field: null, fieldTargets: null, sdf: null, volume: null, ...extra };
}
// A converted Suzanne at fine detail, deformed by a Field, blended with a
// sphere and cut by a bevelled cube.
const first = [
  row('suzanne', 'sdf-volume', source, { sdf: { blend: .2, operation: 'union' },
    volume: { voxelSize: 2 / 128, bandVoxels: 4, previewVoxelSize: 2 / 64, exportVoxelSize: 2 / 128, memoryLimitMB: 2048 } }),
  row('ball', 'sdf-sphere', sdfSeed(), { matrix: matrix([-.9, .1, .1], .35), sdf: { blend: .2, operation: 'union' } }),
  row('cut', 'sdf-cube', sdfSeed(), { matrix: matrix([.5, .4, .6], .3), sdf: { blend: .05, operation: 'subtract', bevel: .1 } }),
  row('warp', 'field', new THREE.BoxGeometry(), { matrix: matrix([.3, .2, 0]), field: { radius: 1.1, strength: .4, translation: [.1, .05, 0], rotation: [0, 10, 0], scale: [1, 1.1, 1] },
    fieldTargets: ['suzanne'] }),
];
const scene = objects => ({ objects, selected: ['suzanne'], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
  defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
const extras = { units: 'mm', meshing: { resolution: 2, decimation: 0 } };
const live = rows => rows.map(r => restoreSceneObject(r, new THREE.MeshMatcapMaterial()));
async function shapes(meshes) {
  clearVolumeCaches();
  const out = await meshSDFAsync(meshes, extras.meshing, undefined, runner, true, 'photocopy', 'preview');
  const hash = createHash('sha256');
  for (const [mesh, geometry] of [...out].sort(([a], [b]) => a.uuid.localeCompare(b.uuid))) {
    hash.update(mesh.uuid);
    for (const attribute of [geometry.getAttribute('position'), geometry.getAttribute('normal')]) {
      const array = attribute.isInterleavedBufferAttribute ? Float32Array.from({ length: attribute.count * 3 }, (_, i) => attribute.getComponent(Math.floor(i / 3), i % 3)) : attribute.array;
      hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    }
    if (geometry.index) hash.update(new Uint8Array(geometry.index.array.buffer, geometry.index.array.byteOffset, geometry.index.array.byteLength));
  }
  return hash.digest('hex');
}

test('fifty generations of edit, save and reopen leave a converted model exactly as it began', { timeout: 600_000 }, async () => {
  let meshes = live(first);
  const original = await shapes(meshes);
  let previous;
  for (let generation = 1; generation <= 50; generation++) {
    // An edit, then its reversal, as a user might try something and back out.
    const ball = meshes.find(mesh => mesh.uuid === 'ball');
    const before = ball.position.clone();
    ball.position.x += .123; ball.updateMatrix(); ball.position.copy(before); ball.updateMatrix();
    const text = encodeProject(scene(captureSceneObjects(meshes)), extras);
    // After the first save, saving what was opened writes the same file.
    if (generation > 2) assert.equal(text, previous, `generation ${generation} saved a different file`);
    previous = text;
    meshes = live(decodeProject(text).scene.objects);
  }
  const source50 = meshes.find(mesh => mesh.uuid === 'suzanne').geometry.getAttribute('position').array;
  assert.deepEqual(Array.from(source50), Array.from(source.getAttribute('position').array), 'the original mesh is kept exactly');
  assert.equal(await shapes(meshes), original, 'the converted, deformed and blended shapes are unchanged');
});
