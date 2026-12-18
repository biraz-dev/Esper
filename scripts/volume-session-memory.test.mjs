import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Matrix4 } from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// The meshing worker's geometry module makes every plain-shape mesh (the
// view's, exports, Matrix) as well as converted exports, and its memory never
// shrinks. A converted form's lattice is sized to the RAM allowance less what
// the modules hold: counted as that memory, the session's largest plain build
// made every later converted export whose detail memory limits come out
// coarser for the rest of the session (one builder saw 80,646 triangles
// against 143,476). What the module holds in use is what counts.
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, clearVolumeCaches } = await load('volume');
const { executeSDFJob } = await load('sdf-job-executor');
const { defaultVolumeSettings, volumeMemoryLimit } = await load('volume-types');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const MiB = 1024 * 1024;

const modules = async () => ({ rust: (await WebAssembly.instantiate(bytes, {})).instance.exports, nano: createVolumeKernel(await instantiateVolumeKernel(bytes)) });
// A 40 x 30 x 20 box converted at `voxel`.
function converted(voxel, memoryLimitMB, grid) {
  const settings = { ...defaultVolumeSettings(40), voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, memoryLimitMB };
  return { id: 'box', kind: 'sdf-volume', matrix: new Matrix4().toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: 'session-memory-box', positions: boxTriangles(40, 30, 20), ...(grid ? { grid } : {}) }, fields: [], settings } };
}
// Caches hold the last result; in a session they hold other work by then.
function exported(rust, nano, object) {
  clearVolumeCaches();
  const [buffer] = executeVolumeJob(rust, nano, { objects: [object], quality: 'export', indexed: true, settings: { resolution: 1, decimation: 0 } });
  const digest = createHash('sha256').update(new Uint8Array(buffer.vertices.buffer, buffer.vertices.byteOffset, buffer.vertices.byteLength))
    .update(new Uint8Array(buffer.index.buffer, buffer.index.byteOffset, buffer.index.byteLength)).digest('hex');
  return { digest, triangles: buffer.index.length / 3, metrics: buffer.volume.metrics };
}
// The largest plain build the page makes: a ball at the finest meshing.
function plainBuild(rust) {
  const ball = { id: 'ball', kind: 'sdf-sphere', matrix: new Matrix4().makeScale(50, 50, 50).toArray(), parameters: { blend: 0, operation: 'union' } };
  const [mesh] = executeSDFJob(rust, { objects: [ball], settings: { resolution: 4, decimation: 0 }, indexed: true });
  assert.ok(mesh.vertices.length > 0);
}

// At 0.3, about a million samples: they fit the smallest allowance (256 MiB)
// only while the geometry module is small. Seen failing before the cure:
// coarsened 1.5 for memory after the plain build (203,632 triangles against
// 456,456). Wrong cures this fails on: counting the module's high-water mark
// (esper_heap_peak), which still counts the plain build's peak.
test('a converted export that memory limits comes out the same after a large plain build as when made first', { timeout: 300_000 }, async () => {
  const box = converted(.3, 32), budget = volumeMemoryLimit([box.volume.settings]);
  const { rust, nano } = await modules();
  const first = exported(rust, nano, box);
  assert.equal(first.metrics.coarsened, undefined, 'at its own detail when made first');
  // Memory is what limits it: the plain build grows the module by more than
  // the export left free, and keeps none of it.
  const free = budget - first.metrics.estimatedPeakBytes, size = rust.memory.buffer.byteLength;
  plainBuild(rust);
  const grown = rust.memory.buffer.byteLength - size;
  assert.ok(grown > free, `the module grew ${grown} bytes, the export left ${free} free`);
  assert.ok(rust.esper_heap_bytes() < MiB, 'the plain build keeps nothing');
  const after = exported(rust, nano, box);
  assert.equal(after.metrics.coarsened, undefined, `coarsened ${after.metrics.coarsened} for ${after.metrics.coarsenedFor}`);
  assert.equal(after.triangles, first.triangles);
  assert.equal(after.digest, first.digest);
});

// Seen failing before the cure as well: freed, the 160 MB still counted, so
// the last export came out coarser than the first. Wrong cures this fails
// on: leaving the geometry module out of the count, counting its memory as
// it was when first seen, or its high-water mark.
test('what the geometry module holds in use still counts against the allowance', { timeout: 300_000 }, async () => {
  const box = converted(.3, 32);
  const { rust, nano } = await modules();
  const free = exported(rust, nano, box);
  // 160 MB held in the module while the export is worked out.
  const count = 40_000_000, pointer = rust.sdf_alloc(count);
  assert.ok(pointer);
  try {
    const held = exported(rust, nano, box);
    assert.equal(held.metrics.coarsened, 1.5); assert.equal(held.metrics.coarsenedFor, 'memory');
    assert.ok(held.triangles < free.triangles);
  } finally { rust.sdf_free(pointer, count); }
  // Freed, the export is as it was.
  assert.equal(exported(rust, nano, box).digest, free.digest);
});

// While the module is as small as it starts (1.1 MiB: its stack and static
// data), its whole memory counts, as it always did and as it does for a
// module that cannot say what its heap holds: an export first in a session
// comes out as it did, even one that misses its allowance by a few bytes.
// Wrong cures this fails on: counting the module's heap alone, or its heap
// and 1 MiB (as the kernel counts itself), each of which counts a fresh
// module as less than its memory.
test('a fresh geometry module counts as its whole memory, so an export first in a session is as it was', { timeout: 300_000 }, async () => {
  // At 0.25, about 1.6 million samples: some 340 MB at its own detail.
  const at = async (memoryLimitMB, unsaid) => {
    const { rust, nano } = await modules();
    const settings = converted(.25, memoryLimitMB).volume.settings, mesher = { ...rust };
    if (unsaid) delete mesher.esper_heap_bytes;
    return exported(mesher, nano, converted(.25, memoryLimitMB, nano.convert(boxTriangles(40, 30, 20), settings, true)));
  };
  const counted = await at(1024, true), wide = await at(1024);
  assert.equal(wide.metrics.coarsened, undefined);
  assert.equal(wide.metrics.estimatedPeakBytes, counted.metrics.estimatedPeakBytes);
  assert.equal(wide.digest, counted.digest);
  const asked = wide.metrics.estimatedPeakBytes;
  assert.ok(asked > 256 * MiB, 'its allowance, not the least one, sets the budget');
  // Allowed what it asks, it is made at its own detail; allowed 64 KiB less,
  // a step coarser, as it was.
  const enough = await at(asked / MiB);
  assert.equal(enough.metrics.coarsened, undefined); assert.equal(enough.digest, wide.digest);
  const short = await at((asked - 64 * 1024) / MiB), shortCounted = await at((asked - 64 * 1024) / MiB, true);
  assert.equal(short.metrics.coarsened, 1.5); assert.equal(short.metrics.coarsenedFor, 'memory');
  assert.ok(short.triangles < wide.triangles);
  assert.equal(short.digest, shortCounted.digest);
});
