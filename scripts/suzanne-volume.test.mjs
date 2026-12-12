import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BufferGeometry, BufferAttribute, Matrix4, Mesh, MeshBasicMaterial } from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob } = await load('volume');
const { sdfGeometry } = await load('sdf-buffers');
const { exportSTL } = await load('stl');

test('repaired Suzanne eye/head overlaps stay solid and export as a closed higher-detail volume', async () => {
  const bytes = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
  const packed = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const positions = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
  geometry.center(); geometry.computeBoundingSphere(); geometry.scale(...Array(3).fill(1 / geometry.boundingSphere.radius));
  geometry.computeBoundingBox();
  const repaired = repairMesh({ positions }), original = repaired.positions.slice();
  assert.equal(repaired.report.closed, true); assert.equal(repaired.report.filledHoles, 4);
  const extent = geometry.boundingBox.max.clone().sub(geometry.boundingBox.min), step = Math.max(...extent.toArray()) / 192;
  const settings = { voxelSize: step, bandVoxels: 4, previewVoxelSize: step, exportVoxelSize: step, memoryLimitMB: 2048 };
  const cpu = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const grid = cpu.convert(repaired.positions, settings), before = grid.slice();
  // Each point is inside both the positive head shell and positive eye shell.
  // Even/odd parity formerly marked all these overlaps as empty cavities.
  const right = [[.16000001, .09000002, .43], [.16000001, .26500002, .496], [.18500001, .26500002, .442],
    [.21000001, .24000002, .466], [.23500001, .24000002, .424], [.26000001, .21500002, .484],
    [.28500001, .21500002, .466], [.31000001, .24000002, .43]];
  const probes = Float32Array.from([...right, ...right.map(([x, y, z]) => [-x, y, z])].flat());
  for (const value of cpu.sample(grid, probes)) assert(value < 0, `Eye overlap must contain solid material, got ${value}.`);
  assert.deepEqual(grid, before); assert.deepEqual(repaired.positions, original);

  const rust = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
  const descriptor = { id: 'Suzanne', kind: 'sdf-volume', matrix: new Matrix4().toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { settings, source: { key: 'suzanne-eye-overlap', positions: repaired.positions, grid }, fields: [] } };
  const [buffer] = executeVolumeJob(rust, cpu, { objects: [descriptor], quality: 'export', indexed: true, settings: { resolution: 1, decimation: 0 } });
  const surface = sdfGeometry(buffer), mesh = new Mesh(surface, new MeshBasicMaterial()); mesh.userData.kind = 'sdf-volume';
  try {
    const data = exportSTL([mesh], 2048);
    const stats = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), 0);
    assert(stats.triangles > 400_000); assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
    assert(stats.signedVolume > .658 && stats.signedVolume < .68);
    assert.deepEqual(repaired.positions, original); assert.deepEqual(grid, before);
  } finally { surface.dispose(); mesh.material.dispose(); geometry.dispose(); }
});
