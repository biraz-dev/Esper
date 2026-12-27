import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Matrix4, Quaternion, Vector3, Mesh, MeshBasicMaterial } from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles, torusTriangles, meshStatistics, binarySTL, stlTriangles } from './volume-experiment-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const { instance } = await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
const rust = instance.exports;
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, volumeUntakenWords } = await load('volume');
const { sdfGeometry } = await load('sdf-buffers');
const { exportSTL } = await load('stl');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
const identity = new Matrix4().toArray(), parameters = { blend: 0, operation: 'union' };
const settings = { voxelSize: .125, bandVoxels: 4, previewVoxelSize: .25, exportVoxelSize: .125, memoryLimitMB: 128 };
function specimen() {
  return { id: 'volume-box', kind: 'sdf-volume', matrix: [...identity], parameters: { ...parameters }, volume: {
    settings: { ...settings }, source: { key: 'closed-box-10x8x6-.125-band4', positions: boxTriangles() }, fields: [],
  } };
}
function cuttingCube() {
  return { id: 'cut', kind: 'sdf-cube', parameters: { blend: 0, operation: 'subtract' },
    matrix: new Matrix4().compose(new Vector3(11.5, 0, 0), new Quaternion(), new Vector3().setScalar(10 * Math.sqrt(3))).toArray() };
}
function triangles(buffer) {
  const count = buffer.index?.length ?? buffer.vertices.length / 6, positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const index = buffer.index?.[i] ?? i;
    positions.set(buffer.vertices.subarray(index * 6, index * 6 + 3), i * 3);
  }
  return positions;
}
function job(objects, quality = 'preview') { return { objects, quality, settings: { resolution: 1, decimation: 0 }, indexed: true }; }
function checkDimensions(stats, minimum, maximum, tolerance) {
  stats.min.forEach((value, axis) => assert(Math.abs(value - minimum[axis]) <= tolerance, `min[${axis}] ${value} != ${minimum[axis]}`));
  stats.max.forEach((value, axis) => assert(Math.abs(value - maximum[axis]) <= tolerance, `max[${axis}] ${value} != ${maximum[axis]}`));
}

test('closed representative fixtures have correct outward winding, topology and binary STL roundtrips', () => {
  for (const positions of [boxTriangles(), torusTriangles()]) {
    const stats = meshStatistics(positions);
    assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0); assert(stats.signedVolume > 0);
    assert.deepEqual(stlTriangles(binarySTL(positions)), positions);
  }
});

test('actual NanoVDB CPU source → existing Field → Boolean → Rust mesher exports the fully evaluated solid', () => {
  const source = specimen(), original = source.volume.source.positions.slice();
  const converted = executeVolumeJob(rust, nano, job([source]))[0];
  const grid = converted.volume.source.grid;
  assert.equal(new DataView(grid.buffer, grid.byteOffset).getBigUint64(0, true), 0x0000000131474a53n, 'Source is an actual serialized distance grid');
  const probe = nano.sample(grid, new Float32Array([0, 0, 0, 5, 0, 0, 6, 0, 0]));
  assert(probe[0] < 0); assert(Math.abs(probe[1]) < 1e-5); assert(probe[2] > 0);
  source.volume.source.grid = grid;
  source.volume.fields.push({ id: 'existing-field', matrix: [...identity], data: { radius: 1000, strength: 1,
    translation: [0, 0, 0], rotation: [0, 0, 0], scale: [.5, .5, .5] } });
  const preview = executeVolumeJob(rust, nano, job([source, cuttingCube()]))[0];
  const exported = executeVolumeJob(rust, nano, job([source, cuttingCube()], 'export'))[0];
  const stats = meshStatistics(stlTriangles(binarySTL(triangles(exported))));
  checkDimensions(stats, [-2.5, -2, -1.5], [1.5, 2, 1.5], .14);
  assert(Math.abs(stats.signedVolume - 48) < 3, `Expected volume48, observed${stats.signedVolume}`);
  assert(stats.cutArea > 10, 'The Boolean wall is at world x=1.5; a Boolean-before-deformation bug would put it at x=.75');
  assert.equal(stats.nonManifoldEdges, 0, 'The evaluated STL is closed after welding Float32 coordinates');
  assert(exported.volume.metrics.triangles > preview.volume.metrics.triangles, 'Export uses independently finer meshing');
  assert.deepEqual(exported.volume.appliedModifiers, ['existing-field']);
  assert.equal(exported.volume.metrics.sourceCached, true); assert.deepEqual(source.volume.source.positions, original, 'Original mesh is immutable');
  assert(exported.volume.metrics.rustMemoryBytes > 0); assert(exported.volume.metrics.kernelMemoryBytes > 0);
  assert(exported.volume.metrics.estimatedPeakBytes <= 256 * 1024 ** 2);
  console.log(`VOLUME_WASM_MEASUREMENT ${JSON.stringify({ convert: converted.volume.metrics, preview: preview.volume.metrics, export: exported.volume.metrics, stl: stats, processPeakRSSBytes: process.resourceUsage().maxRSS * 1024 })}`);
});

test('CPU experiment rejects impossible resolution and unsupported deformation rather than modifying source data', () => {
  const source = specimen(); source.volume.settings.voxelSize = .00001;
  assert.throws(() => executeVolumeJob(rust, nano, job([source])), /memory|budget|limit|larger|voxels/i);
  assert.deepEqual(source.volume.source.positions, boxTriangles());
  const unsupported = specimen(); unsupported.volume.unsupported = ['Lattice 1'];
  assert.throws(() => executeVolumeJob(rust, nano, job([unsupported])), { message: 'A Cage or a converted mesh takes Fields only, so Lattice 1 cannot act on it. Take Lattice 1 off it, or delete Lattice 1.' });
  assert.equal(volumeUntakenWords(['Curve 1', 'Lattice 1', 'Symmetry 1']), 'A Cage or a converted mesh takes Fields only, so Curve 1, Lattice 1 and Symmetry 1 cannot act on it. Take them off it, or delete them.');
  assert.equal(volumeUntakenWords(['Curve 1', 'the Lattice']), 'A Cage or a converted mesh takes Fields only, so Curve 1 and the Lattice cannot act on it. Take them off it, or delete them.');
});

test('CPU volume export respects translated, rotated, mirrored and nonuniform parent transforms', () => {
  const source = specimen();
  source.volume.settings = { ...settings, voxelSize: .25, previewVoxelSize: .5, exportVoxelSize: .25 };
  const parent = new Matrix4().makeRotationY(Math.PI / 2); parent.setPosition(20, -3, 4);
  source.matrix = parent.multiply(new Matrix4().makeScale(-.5, 1, 1.5)).toArray();
  const buffer = executeVolumeJob(rust, nano, job([source], 'export'))[0];
  const geometry = sdfGeometry(buffer), material = new MeshBasicMaterial(), mesh = new Mesh(geometry, material);
  mesh.userData.kind = 'sdf-volume'; mesh.matrixAutoUpdate = false; mesh.matrix.fromArray(source.matrix); mesh.matrixWorldNeedsUpdate = true;
  try {
    const data = exportSTL([mesh]), result = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
    checkDimensions(result, [15.5, -7, 1.5], [24.5, 1, 6.5], .15);
    assert(result.signedVolume > 0, 'Mirrored STL has corrected outward winding');
    assert.equal(result.nonManifoldEdges, 0);
  } finally { geometry.dispose(); material.dispose(); }
});
