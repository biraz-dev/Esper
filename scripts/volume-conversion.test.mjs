import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { prepareVolumeConversion } = await load('volume-conversion');
const { defaultVolumeSettings } = await load('volume-types');
const meshing = { resolution: 1, decimation: 0 };
function model() {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  mesh.userData = { kind: 'cube', shading: 'white', parentId: 'group' }; return mesh;
}
// The worker's reply to a conversion-only job (SDFJob.convertOnly): an
// empty mesh with the converted source's grid.
const converted = (candidate, encloses = true) => [{ id: candidate.id, vertices: new Float32Array(), index: null, limited: false,
  volume: { source: { key: candidate.volume.source.key, grid: new Uint8Array(64) }, metrics: { importMs: 1 }, appliedModifiers: [], encloses } }];
test('conversion validates a candidate in the worker without mutating the original mesh or hierarchy', async () => {
  const mesh = model(), original = mesh.geometry, metadata = structuredClone(mesh.userData);
  // (A Field that moves something: one at rest takes no part, volume-source.ts.)
  const field = new THREE.Mesh(); field.userData = { kind: 'field', parentId: mesh.uuid, field: { translation: [0, .4, 0] } };
  const runner = { async run(job, key) {
    assert.equal(key, 'convert'); const candidate = job.objects[0];
    // The worker converts and meshes nothing: the update after the commit does.
    assert.equal(job.convertOnly, true);
    assert.equal(candidate.id, mesh.uuid); assert.equal(candidate.kind, 'sdf-volume');
    assert.deepEqual(candidate.volume.fields.map(field => field.id), [field.uuid]);
    assert.equal(mesh.userData.kind, 'cube'); assert.equal(mesh.geometry, original);
    return converted(candidate);
  } };
  const result = await prepareVolumeConversion(mesh, [mesh, field], meshing, runner, 'convert');
  assert.deepEqual(result.settings, defaultVolumeSettings(2));
  assert.deepEqual(result.metrics, { importMs: 1 });
  // Shown and exported at the stored detail (drags sample more coarsely).
  assert.equal(result.settings.exportVoxelSize, result.settings.voxelSize);
  assert.equal(result.settings.exportVoxelSize, result.settings.previewVoxelSize);
  assert.deepEqual(mesh.userData, metadata); assert.equal(mesh.geometry, original);
});
test('rejected and cancelled conversions leave ordinary sources eligible for editing and retry', async () => {
  for (const error of [new Error('Mesh must be closed'), Object.assign(new Error('Cancelled'), { name: 'AbortError' })]) {
    const mesh = model(), original = mesh.geometry;
    await assert.rejects(prepareVolumeConversion(mesh, [mesh], meshing, { run: async () => { throw error; } }, 'convert'), problem => problem === error);
    assert.equal(mesh.userData.kind, 'cube'); assert.equal(mesh.geometry, original); assert.equal(mesh.userData.volume, undefined);
  }
});
test('a valid empty field cannot silently commit an invisible converted source', async () => {
  // A grid with nothing inside (its features thinner than its voxels), or no grid at all.
  for (const [reply, refusal] of [[job => converted(job.objects[0], false), /no resolvable volume surface/],
    [job => [{ id: job.objects[0].id, vertices: new Float32Array(), index: null, limited: false }], /no volume for the source/]]) {
    const mesh = model();
    await assert.rejects(prepareVolumeConversion(mesh, [mesh], meshing, { run: async job => reply(job) }, 'convert'), refusal);
    assert.equal(mesh.userData.kind, 'cube'); assert.equal(mesh.userData.sdf, undefined);
  }
});

test('initial conversion gives detailed indexed imports enough RAM before volume controls become available', async () => {
  for (const [faces, expectedMemory] of [[12, 1024], [534_000, 2048], [1_000_000, 4096], [2_000_000, 4096]]) {
    // Share a tiny, finite position buffer while supplying the real index count.
    // The runner observes resource selection; native topology validation is
    // exercised separately by real mesh-conversion integration tests.
    const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 2]), indices = new Uint16Array(faces * 3);
    for (let i = 0; i < indices.length; i += 3) { indices[i + 1] = 1; indices[i + 2] = 2; }
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3))
      .setIndex(new THREE.BufferAttribute(indices, 1));
    const mesh = new THREE.Mesh(geometry); mesh.userData.kind = 'stl';
    try {
      let calls = 0;
      const result = await prepareVolumeConversion(mesh, [mesh], meshing, { async run(job) {
        calls++;
        const candidate = job.objects[0];
        assert.equal(candidate.volume.settings.memoryLimitMB, expectedMemory);
        assert.equal(candidate.volume.source.positions.length, faces * 9);
        assert(candidate.volume.source.positions.every(Number.isFinite));
        return converted(candidate);
      } }, 'convert-large');
      assert.equal(calls, 1); assert.equal(result.settings.memoryLimitMB, expectedMemory);
      assert.equal(result.settings.voxelSize, defaultVolumeSettings(2).voxelSize);
      assert.equal(mesh.userData.kind, 'stl'); assert.equal(mesh.userData.volume, undefined);
      assert.equal(mesh.geometry, geometry); assert.deepEqual(positions, new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 2]));
    } finally { geometry.dispose(); mesh.material.dispose(); }
  }
});
