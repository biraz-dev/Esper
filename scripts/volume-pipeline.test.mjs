import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BufferGeometry, Float32BufferAttribute, Matrix4, Vector3, Mesh, MeshBasicMaterial } from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles, meshStatistics, stlTriangles, torusTriangles } from './volume-experiment-fixtures.mjs';

const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, volumePrimitiveDistance, clearVolumeCaches } = await load('volume');
const { normalizeVolumeSettings, defaultVolumeSettings, volumeMemoryLimit } = await load('volume-types');
const { volumeDescriptor } = await load('volume-source');
const { sdfGeometry } = await load('sdf-buffers');
const { thinShapeRefusal } = await load('thin-shape');
const { exportSTL } = await load('stl');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
const rust = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)), {})).instance.exports;
const identity = new Matrix4().toArray();
// Existing interoperability fixtures retain their original low-detail sampling;
// defaults and larger-resource controls have separate coverage below.
const lowDetailSettings = extent => ({ voxelSize: extent / 40, bandVoxels: 4,
  previewVoxelSize: extent / 20, exportVoxelSize: extent / 40 * 1.5, memoryLimitMB: 128 });
const settings = { voxelSize: .25, bandVoxels: 4, previewVoxelSize: .5, exportVoxelSize: .25, memoryLimitMB: 128 };
const source = { key: 'volume-pipeline-box', positions: boxTriangles() };
const volume = {
  id: 'volume', kind: 'sdf-volume', matrix: identity, parameters: { blend: 0, operation: 'union' },
  volume: { settings, source, fields: [] },
};
const field = { id: 'field', matrix: identity, data: {
  radius: 1000, strength: 1, translation: [0, 0, 0], rotation: [0, 0, 0], scale: [.5, .5, .5],
} };
const cutter = { id: 'cut', kind: 'sdf-cube',
  matrix: new Matrix4().makeScale(4, 10, 10).setPosition(new Vector3(1.5 + 4 / Math.sqrt(3), 0, 0)).toArray(),
  parameters: { blend: 0, operation: 'subtract' } };
const job = (objects, quality = 'export') => ({ objects, quality, indexed: false, settings: { resolution: 1, decimation: 0 } });
function triangles(buffer, matrix = new Matrix4()) {
  const count = buffer.index?.length ?? buffer.vertices.length / 6, result = new Float32Array(count * 3), p = new Vector3();
  for (let i = 0; i < count; i++) {
    const offset = (buffer.index?.[i] ?? i) * 6;
    p.fromArray(buffer.vertices, offset).applyMatrix4(matrix).toArray(result, i * 3);
  }
  return result;
}

test('volume settings keep source, preview, export and CPU budgets explicit', () => {
  const defaults = defaultVolumeSettings(20);
  assert.equal(defaults.voxelSize, 20 / 96);
  assert(defaults.memoryLimitMB >= 512);
  assert(defaults.previewVoxelSize >= defaults.exportVoxelSize);
  assert.deepEqual(normalizeVolumeSettings({ voxelSize: .25, previewVoxelSize: .001, exportVoxelSize: NaN, bandVoxels: 100, memoryLimitMB: 500 }), {
    voxelSize: .25, previewVoxelSize: .25, exportVoxelSize: .25, bandVoxels: 16, memoryLimitMB: 500,
  });
  assert.equal(normalizeVolumeSettings({ memoryLimitMB: -1 }).memoryLimitMB, 32);
  assert.equal(normalizeVolumeSettings({ memoryLimitMB: 10_000 }).memoryLimitMB, 4096);
  assert.equal(volumeMemoryLimit([{ memoryLimitMB: 128 }]), 256 * 1024 ** 2);
  assert.equal(volumeMemoryLimit([{ memoryLimitMB: 1024 }]), 1024 * 1024 ** 2);
  assert.equal(volumeMemoryLimit([{ memoryLimitMB: 4096 }]), 4 * 1024 ** 3);
});

test('analytic Boolean tools use the existing sphere, box and capped-cone convention', () => {
  assert.equal(volumePrimitiveDistance('sdf-sphere', 0, 0, 0), -1);
  assert.equal(volumePrimitiveDistance('sdf-sphere', 1, 0, 0), 0);
  assert.equal(volumePrimitiveDistance('sdf-cube', 1 / Math.sqrt(3), 0, 0), 0);
  assert(volumePrimitiveDistance('sdf-cube', 0, 0, 0) < 0);
  assert.equal(volumePrimitiveDistance('sdf-cone', 0, 1, 0), 0);
  assert.equal(volumePrimitiveDistance('sdf-cone', 0, -1, 0), 0);
  assert(volumePrimitiveDistance('sdf-cone', 0, 0, 0) < 0);
  assert(volumePrimitiveDistance('sdf-cone', 0, 2, 0) > 0);
});

let savedGrid;
test('real NanoVDB source → existing Field → Boolean cut → Rust mesh is closed and non-destructive', () => {
  const before = source.positions.slice();
  const edited = { ...volume, volume: { ...volume.volume, fields: [field] } };
  const output = executeVolumeJob(rust, nano, job([edited, cutter]));
  assert.deepEqual(source.positions, before, 'original imported triangles stay unchanged');
  assert.equal(output[1].vertices.length, 0, 'negative tool is not exported as a positive mesh');
  assert.deepEqual(output[0].volume.appliedModifiers, ['field']);
  savedGrid = output[0].volume.source.grid;
  assert.equal(new DataView(savedGrid.buffer, savedGrid.byteOffset, savedGrid.byteLength).getBigUint64(0, true), 0x0000000131474a53n);
  const stats = meshStatistics(triangles(output[0]));
  stats.dimensions.forEach((value, i) => assert(Math.abs(value - [4, 4, 3][i]) < .12));
  assert(Math.abs(stats.max[0] - 1.5) < 1e-4, 'cut is applied after deforming, not scaled to x=.75');
  assert(stats.cutArea > 8, 'the resulting STL has a substantial planar cut wall');
  assert(stats.signedVolume > 45 && stats.signedVolume < 49);
  assert.equal(stats.nonManifoldEdges, 0);
  assert.equal(stats.degenerateTriangles, 0);
  assert(output[0].volume.metrics.estimatedPeakBytes < 256 * 1024 ** 2);
});

test('serialized source-grid reuse and completed derived-grid reuse return the same evaluated result', () => {
  const edited = { ...volume, volume: { ...volume.volume, source: { ...source, grid: savedGrid }, fields: [field] } };
  const output = executeVolumeJob(rust, nano, job([edited, cutter]));
  assert.equal(output[0].volume.metrics.sourceCached, true);
  assert.equal(output[0].volume.metrics.evaluatedCached, true);
  assert(Math.abs(meshStatistics(triangles(output[0])).dimensions[0] - 4) < .12);
});

test('moving a volume relative to its world-space Field invalidates its evaluated grid', () => {
  const matrix = new Matrix4().makeTranslation(5, 0, 0);
  const edited = { ...volume, matrix: matrix.toArray(), volume: {
    ...volume.volume, source: { ...source, grid: savedGrid }, fields: [field],
  } };
  const output = executeVolumeJob(rust, nano, job([edited]));
  const stats = meshStatistics(triangles(output[0], matrix));
  assert.equal(output[0].volume.metrics.evaluatedCached, undefined);
  assert.equal(output[0].volume.metrics.surfaceCached, true);
  assert(Math.abs((stats.min[0] + stats.max[0]) / 2 - 2.5) < .02,
    'the Field scales about its own world origin after the source moves');
});

test('mirrored, nonuniform world transforms retain a closed outward surface and editable local mesh', () => {
  const matrix = new Matrix4().makeRotationY(.4).multiply(new Matrix4().makeScale(-1.5, .75, 1.25)).setPosition(8, -2, 3);
  const transformed = { ...volume, matrix: matrix.toArray(), volume: { ...volume.volume, source: { ...source, grid: savedGrid } } };
  const output = executeVolumeJob(rust, nano, { ...job([transformed]), indexed: true });
  const stats = meshStatistics(triangles(output[0], matrix));
  assert.equal(stats.nonManifoldEdges, 0);
  // Negative-determinant object coordinates require reversed local winding.
  // Three flips front-face rendering; STL export applies the same correction.
  assert(Math.abs(stats.signedVolume) > 620);
  assert(output[0].index?.length > 0);
});

test('Slice uses a NanoVDB-only cutter to split an analytic target into closed complementary halves', () => {
  const target = { id: 'analytic-box', kind: 'sdf-cube',
    matrix: new Matrix4().makeScale(Math.sqrt(3), Math.sqrt(3), Math.sqrt(3)).toArray(),
    parameters: { blend: 0, operation: 'union' } };
  const cutVolume = { ...volume, matrix: new Matrix4().makeTranslation(5, 0, 0).toArray(),
    volume: { ...volume.volume, source: { ...source, grid: savedGrid } } };
  for (const inside of [false, true]) {
    const output = executeVolumeJob(rust, nano, { ...job([target]), cut: { cutter: cutVolume, inside } });
    assert.equal(output.length, 1, 'the cutter does not become an exported positive object');
    assert.equal(output[0].id, target.id);
    const stats = meshStatistics(triangles(output[0], new Matrix4().fromArray(target.matrix)));
    stats.dimensions.forEach((value, i) => assert(Math.abs(value - [1, 2, 2][i]) < .08));
    assert(Math.abs(inside ? stats.min[0] : stats.max[0]) < 1e-5, 'the new cut wall lies at x=0');
    assert(stats.signedVolume > 3.6 && stats.signedVolume < 4.1);
    assert.equal(stats.nonManifoldEdges, 0);
    assert.equal(stats.degenerateTriangles, 0);
  }
});

test('unsupported deformers and impossible feature resolution fail actionably', () => {
  const cached = { ...volume, volume: { ...volume.volume, source: { ...source, grid: savedGrid } } };
  assert.throws(() => executeVolumeJob(rust, nano, job([{ ...cached, volume: { ...cached.volume, unsupported: ['Lattice'] } }])), /Field.*Lattice/);
  const huge = { ...volume, volume: { ...volume.volume, settings: lowDetailSettings(100), source: {
    key: 'large-feature-guard', positions: boxTriangles(100, 80, 60),
  } } };
  const small = { id: 'small-overlapping', kind: 'sdf-sphere', matrix: new Matrix4().makeTranslation(50, 0, 0).toArray(), parameters: { blend: 0, operation: 'union' } };
  // (Once a sentence about a memory budget and lowering the detail, which did not help: now the shape is named, with what it would need.)
  assert.throws(() => executeVolumeJob(rust, nano, job([huge, small], 'preview')), error => {
    const thin = thinShapeRefusal(error.message);
    return thin?.id === 'small-overlapping' && thin.beside === 'volume' && thin.thin === 2 && thin.from > 2 && thin.from < 4;
  });
});

function smallVolume(key = 'small-default-volume') {
  return { id: 'small-volume', kind: 'sdf-volume', matrix: identity, parameters: { blend: 0, operation: 'union' },
    volume: { settings: lowDetailSettings(2), source: { key, positions: boxTriangles(2, 2, 2) }, fields: [] } };
}
function sphereAt(x, blend = .25, operation = 'union') {
  return { id: 'sphere', kind: 'sdf-sphere', matrix: new Matrix4().makeTranslation(x, 0, 0).toArray(), parameters: { blend, operation } };
}
function combinedTriangles(buffers, descriptors) {
  const pieces = buffers.map(buffer => triangles(buffer, new Matrix4().fromArray(descriptors.find(shape => shape.id === buffer.id).matrix)));
  const all = new Float32Array(pieces.reduce((sum, positions) => sum + positions.length, 0));
  let offset = 0; for (const piece of pieces) { all.set(piece, offset); offset += piece.length; }
  return all;
}

test('ordinary-size default sphere blends with NanoVDB beyond its stored narrow band', () => {
  const source = smallVolume(), sphere = sphereAt(1.5), objects = [source, sphere];
  const output = executeVolumeJob(rust, nano, job(objects, 'preview'));
  assert(output.every(buffer => buffer.vertices.length > 0), 'the source and exposed analytic sphere must both stay visible');
  const stats = meshStatistics(combinedTriangles(output, objects));
  assert(stats.max[0] > 2.4 && stats.max[0] < 2.6, 'default Blend=.25 must work instead of rejecting a .15 Nano band');
  assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
  assert(source.volume.settings.voxelSize * (source.volume.settings.bandVoxels - 1) < sphere.parameters.blend);
});

test('default subtract and intersect operate on a converted normal-size source', () => {
  const source = smallVolume('small-operation-volume');
  const baseline = executeVolumeJob(rust, nano, job([source], 'preview'))[0];
  source.volume.source.grid = baseline.volume.source.grid;
  const before = meshStatistics(triangles(baseline)).signedVolume;
  for (const operation of ['subtract', 'intersect']) {
    const sphere = sphereAt(.7, .25, operation), objects = [source, sphere];
    const output = executeVolumeJob(rust, nano, job(objects, 'preview'));
    const stats = meshStatistics(combinedTriangles(output, objects));
    assert(stats.signedVolume > 0 && stats.signedVolume < before - .5, `${operation} must modify the solid`);
    assert.equal(output[1].vertices.length, 0); assert.equal(stats.nonManifoldEdges, 0);
  }
});

test('distant analytic components keep their resolution without a scene-spanning NanoVDB grid', () => {
  const source = smallVolume('disconnected-small-volume'), sphere = sphereAt(10_000, 0), objects = [source, sphere];
  const output = executeVolumeJob(rust, nano, job(objects, 'preview'));
  assert(output.every(buffer => buffer.vertices.length > 0));
  const stats = meshStatistics(triangles(output[1], new Matrix4().fromArray(sphere.matrix)));
  assert(Math.abs(stats.dimensions[0] - 2) < .02);
  assert.equal(meshStatistics(triangles(output[1]), 0).nonManifoldEdges, 0, 'analytic local coordinates retain exact closed topology');
  assert(output[0].volume.metrics.cells < 50_000, 'volume grid bounds must not span the distant primitive');
});

test('a unit sphere beside a large volume is meshed independently and retains a visible surface', () => {
  const source = { ...volume, volume: { ...volume.volume, settings: lowDetailSettings(100), source: {
    key: 'large-disconnected-volume', positions: boxTriangles(100, 80, 60),
  } } };
  const sphere = sphereAt(55, 0), objects = [source, sphere];
  const output = executeVolumeJob(rust, nano, job(objects, 'preview'));
  assert(output[1].vertices.length > 1000, 'the unit sphere cannot vanish between 5-unit volume samples');
  const stats = meshStatistics(triangles(output[1], new Matrix4().fromArray(sphere.matrix)));
  assert(Math.abs(stats.dimensions[0] - 2) < .02);
  assert.equal(meshStatistics(triangles(output[1]), 0).nonManifoldEdges, 0, 'analytic local coordinates retain exact closed topology');
});

test('far-field extension avoids a phantom smooth union inside a NanoVDB cavity', () => {
  const outer = boxTriangles(2, 2, 2), inner = boxTriangles(1.6, 1.6, 1.6);
  for (let i = 0; i < inner.length; i += 9) for (let axis = 0; axis < 3; axis++) {
    [inner[i + 3 + axis], inner[i + 6 + axis]] = [inner[i + 6 + axis], inner[i + 3 + axis]];
  }
  const positions = new Float32Array(outer.length + inner.length); positions.set(outer); positions.set(inner, outer.length);
  const source = smallVolume('narrow-cavity');
  source.volume.settings = { ...source.volume.settings, bandVoxels: 2 }; source.volume.source.positions = positions;
  const sphere = { ...sphereAt(0, .25), matrix: new Matrix4().makeScale(.5, .5, .5).toArray() };
  const output = executeVolumeJob(rust, nano, job([source, sphere], 'preview'));
  assert(output.every(buffer => buffer.vertices.length > 0));
  const points = triangles(output[1], new Matrix4().fromArray(sphere.matrix));
  let maxRadius = 0; for (let i = 0; i < points.length; i += 3) maxRadius = Math.max(maxRadius, Math.hypot(points[i], points[i + 1], points[i + 2]));
  assert(maxRadius > .49 && maxRadius < .501, 'the sphere stays radius .5 instead of blending with the saturated .1 background');
});

function mockNano(overrides = {}) {
  return { memoryBytes: 65536, peakBytes: 0,
    meta: () => [0, 0, 0, 1, 1, 1, -.2, .2],
    sample: (_grid, points) => new Float32Array(points.length / 3).fill(1),
    // The field is computed in the kernel; this one is outside everywhere.
    volumeId: () => 1, clearFieldCaches() {},
    field: () => ({ capped: 0, recomputed: 0, fallbacks: 0, skipped: 0 }), fieldFinish: (_chunk, _reduction, _indexed, owners) => ({ sampled: 0, kept: 0, outputs: owners.map(() => ({ vertices: new Float32Array(), index: null })) }),
    ...overrides };
}
function volumeCopies(count, grid) {
  const positions = boxTriangles(2, 2, 2);
  return Array.from({ length: count }, (_, i) => ({
    ...smallVolume(`budget-source-${i}`), id: `budget-volume-${i}`,
    matrix: new Matrix4().makeTranslation(i * 5, 0, 0).toArray(),
    volume: { settings: lowDetailSettings(2), source: {
      key: `budget-source-${i}`, positions, ...(grid ? { grid } : {}),
    }, fields: [] },
  }));
}

test('aggregate cached source buffers are checked before preparing or converting any volume', () => {
  const objects = volumeCopies(9);
  objects.forEach(object => { object.volume.source.grid = new Uint8Array(32 * 1024 ** 2); });
  let calls = 0;
  const cpu = mockNano({ convert() { calls++; throw new Error('conversion should not run'); },
    meta() { calls++; throw new Error('metadata should not run'); } });
  assert.throws(() => executeVolumeJob(rust, cpu, job(objects)), /256 MiB/);
  assert.equal(calls, 0, 'Over-budget retained data is rejected before any native work.');
});

test('uncached conversions receive the remaining aggregate budget and stop before all grids are allocated', () => {
  const limits = [], allocated = [];
  const cpu = mockNano({ convert(_positions, settings) {
    limits.push(settings.memoryLimitMB);
    // Model the native builder's workset, serialized grid, and returned copy.
    // Its conservative estimate includes at least three times the tree storage.
    if (settings.memoryLimitMB < 96) throw new Error('Conversion exceeds the requested CPU memory budget.');
    const grid = new Uint8Array(32 * 1024 ** 2); allocated.push(grid); return grid;
  } });
  assert.throws(() => executeVolumeJob(rust, cpu, job(volumeCopies(9))), /memory budget|256 MiB/);
  assert(allocated.length > 0 && allocated.length < 9);
  assert(allocated.reduce((sum, grid) => sum + grid.byteLength, 0) < 256 * 1024 ** 2);
  assert(limits.every(value => value > 0 && value <= 128));
  assert(limits.at(-1) < limits[0], 'Native conversion must receive less headroom as previous sources are retained.');
});

test('aggregate accounting counts aliased cached backing stores only once', () => {
  const grid = new Uint8Array(64 * 1024 ** 2), objects = volumeCopies(9, grid);
  const cpu = mockNano({ convert() { throw new Error('cached sources should not convert'); } });
  const output = executeVolumeJob(rust, cpu, job(objects, 'preview'));
  assert.equal(output.length, 9);
  assert(output.every(buffer => buffer.volume.source.grid === grid));
  assert(output.every(buffer => buffer.volume.metrics.estimatedPeakBytes < 256 * 1024 ** 2));
});

test('copied cold sources convert once per immutable source key and retain real NanoVDB results', () => {
  const objects = volumeCopies(2);
  objects[1].volume.source.key = objects[0].volume.source.key;
  let calls = 0;
  const cpu = { get memoryBytes() { return nano.memoryBytes; }, get peakBytes() { return nano.peakBytes; },
    convert(positions, settings) { calls++; return nano.convert(positions, settings); },
    meta: nano.meta, sample: nano.sample, sampleExtended: nano.sampleExtended,
    volumeId: nano.volumeId, field: nano.field, fieldFinish: nano.fieldFinish, clearFieldCaches: nano.clearFieldCaches };
  const output = executeVolumeJob(rust, cpu, job(objects, 'preview'));
  assert.equal(calls, 1);
  assert.equal(output[0].volume.source.grid, output[1].volume.source.grid);
  assert.equal(output[0].volume.metrics.sourceCached, false);
  assert.equal(output[1].volume.metrics.sourceCached, true);
  output.forEach(buffer => {
    const stats = meshStatistics(triangles(buffer), 0);
    assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
    stats.dimensions.forEach(value => assert(Math.abs(value - 2) < .05));
  });
});

test('a larger RAM allowance reaches native conversion and admits retained data above the old fixed budget', () => {
  const objects = volumeCopies(9);
  objects.forEach(object => {
    object.volume.settings.memoryLimitMB = 1024;
    object.volume.source.grid = new Uint8Array(32 * 1024 ** 2);
  });
  const output = executeVolumeJob(rust, mockNano(), job(objects, 'preview'));
  assert.equal(output.length, 9);
  assert(output.every(buffer => buffer.volume.metrics.estimatedPeakBytes > 256 * 1024 ** 2));
  assert(output.every(buffer => buffer.volume.metrics.estimatedPeakBytes < 1024 * 1024 ** 2));

  const source = smallVolume('large-allowance-native'); source.volume.settings.memoryLimitMB = 4096;
  let nativeLimit;
  const cpu = { get memoryBytes() { return nano.memoryBytes; }, get peakBytes() { return nano.peakBytes; },
    convert(positions, settings) { nativeLimit = settings.memoryLimitMB; return nano.convert(positions, settings); },
    meta: nano.meta, sample: nano.sample, sampleExtended: nano.sampleExtended,
    volumeId: nano.volumeId, field: nano.field, fieldFinish: nano.fieldFinish, clearFieldCaches: nano.clearFieldCaches };
  const [result] = executeVolumeJob(rust, cpu, job([source], 'preview'));
  assert(nativeLimit > 128 && nativeLimit <= 2048, 'Aggregate headroom reaches the native call without exceeding its WASM32 ceiling.');
  assert.equal(meshStatistics(triangles(result), 0).nonManifoldEdges, 0);
});

test('a converted mesh alone in a Shell takes no exact distances for its blend, which blends with nothing', () => {
  // A group tree takes no caps: a reach past the band would make every
  // sample it reaches an exact query (6 s rather than 0.6 s for an 82k-
  // triangle import's first shelled update). The plan's reach (its header's
  // 13th value) is the wall, whatever the blend, and the mesh the same.
  const voxel = 2 / 64, settings = { voxelSize: voxel, previewVoxelSize: 2 * voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 1024 };
  const positions = boxTriangles(2, 2, 2), grid = nano.convert(positions, settings, true), wall = voxel;
  const shelled = blend => ({ id: 'box', kind: 'sdf-volume', matrix: identity, parameters: { blend, operation: 'union' },
    volume: { source: { key: 'volume-pipeline-lone-shell', positions, grid }, fields: [], settings }, groups: ['shell'], shells: [{ id: 'shell', wall }] });
  const reaches = [], kernel = new Proxy(nano, { get(target, name) {
    if (name === 'field') return (plan, ...rest) => { reaches.push(plan[12]); return target.field(plan, ...rest); };
    const value = target[name];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const bytes = blend => {
    const [buffer] = executeVolumeJob(rust, kernel, { ...job([shelled(blend)], 'preview'), indexed: true });
    return Buffer.concat([Buffer.from(buffer.vertices.buffer, buffer.vertices.byteOffset, buffer.vertices.byteLength),
      Buffer.from(buffer.index.buffer, buffer.index.byteOffset, buffer.index.byteLength)]);
  };
  const plain = bytes(0), blended = bytes(.5);
  assert.deepEqual(reaches, [wall, wall]);
  assert.ok(plain.length > 0 && blended.equals(plain), 'the same mesh, byte for byte');
  // Beside another shape the blend blends, and reaches as far as it does.
  const ball = { id: 'ball', kind: 'sdf-sphere', matrix: new Matrix4().makeScale(.3, .3, .3).setPosition(1.1, 0, 0).toArray(),
    parameters: { blend: .5, operation: 'union' }, groups: ['shell'] };
  executeVolumeJob(rust, kernel, { ...job([shelled(.5), ball], 'preview'), indexed: true });
  assert.equal(reaches[2], .5);
});

test('an export whose small cutter alone makes the lattice too fine samples it as a preview does, and says why', () => {
  // A hole a tenth of a box's size: 28 samples across it at export would
  // need 25 million cells over the box, three times what the mesher takes.
  const box = { id: 'box', kind: 'sdf-volume', matrix: identity, parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: 'volume-pipeline-small-cutter', positions: boxTriangles(2, 2, 2) }, fields: [], settings: defaultVolumeSettings(2) } };
  const hole = { id: 'hole', kind: 'sdf-sphere', matrix: new Matrix4().makeScale(.1, .1, .1).setPosition(1, 0, 0).toArray(),
    parameters: { blend: 0, operation: 'subtract' } };
  const preview = executeVolumeJob(rust, nano, { ...job([box, hole], 'preview'), indexed: true })[0];
  assert.equal(preview.volume.metrics.coarsened, undefined, 'a preview samples it 14 times across, as before');
  const exported = executeVolumeJob(rust, nano, { ...job([box, hole], 'export'), indexed: true })[0];
  const metrics = exported.volume.metrics;
  assert.equal(metrics.coarsened, 2);
  assert.equal(metrics.coarsenedFor, 'cells', 'no RAM allowance would give full detail');
  assert.equal(metrics.cells, preview.volume.metrics.cells, 'the preview\'s lattice');
  const stats = meshStatistics(triangles(exported), 0);
  assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
  assert(Math.abs(stats.dimensions[0] - 2) < .05 && Math.abs(stats.dimensions[1] - 2) < .05);
  // The hole is cut: a dent in the +X face, as deep as the hole's radius.
  const points = triangles(exported);
  let deepest = Infinity;
  for (let i = 0; i < points.length; i += 3) if (points[i] > 0 && Math.hypot(points[i + 1], points[i + 2]) < .02) deepest = Math.min(deepest, points[i]);
  assert(Math.abs(deepest - .9) < .02, `the dent reaches x = ${deepest}`);
});

test('the new default mixed volume and SDF workflow fits its RAM allowance above the former cell ceiling', () => {
  // Use the real Rust primitive, including its Float32 coordinates and face
  // triangulation. A generic two-unit box hides this mixed-scale case.
  const edge = 2 * Math.fround(1 / Math.sqrt(3)), source = smallVolume('new-default-mixed-workflow');
  source.volume.settings = defaultVolumeSettings(edge);
  const pointer = rust.primitive_create(1);
  let packed;
  try { packed = new Float32Array(rust.memory.buffer, pointer, rust.primitive_float_count(1)).slice(); }
  finally { rust.primitive_free(pointer, 1); }
  source.volume.source.positions = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
  const original = source.volume.source.positions.slice();
  for (const x of [0, 1.2]) for (const quality of ['preview', 'export']) {
    const objects = [source, sphereAt(x)], output = executeVolumeJob(rust, nano, job(objects, quality));
    source.volume.source.grid = output[0].volume.source.grid;
    assert(output.some(buffer => buffer.vertices.length > 0));
    if (x) assert(output.every(buffer => buffer.vertices.length > 0));
    const metrics = output[0].volume.metrics;
    assert(metrics.cells > 220_000, 'The old preview cell ceiling no longer clips default detail.');
    // Full detail of this small volume across the large sphere exceeds the
    // cell ceiling: the scene is sampled more coarsely, and says so, rather
    // than refused.
    assert.equal(metrics.coarsened, 1.5);
    assert(metrics.estimatedPeakBytes > 256 * 1024 ** 2);
    assert(metrics.estimatedPeakBytes <= volumeMemoryLimit([source.volume.settings]));
    const meshes = output.map((buffer, i) => {
      const mesh = new Mesh(sdfGeometry(buffer), new MeshBasicMaterial());
      mesh.matrixAutoUpdate = false; mesh.matrix.fromArray(objects[i].matrix);
      mesh.matrixWorldNeedsUpdate = true;
      mesh.userData.kind = objects[i].kind; return mesh;
    });
    try {
      const data = exportSTL(meshes, source.volume.settings.memoryLimitMB);
      const stats = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), 0);
      assert.equal(stats.nonManifoldEdges, 0, `${quality}, sphere X=${x}: exported topology`);
      assert.equal(stats.degenerateTriangles, 0);
      assert(Math.abs(stats.dimensions[0] - (x ? 2.2 + edge / 2 : 2)) < .05, `${quality}, X=${x}: dimensions ${stats.dimensions}, bounds ${stats.min}/${stats.max}`);
      assert(Math.abs(stats.dimensions[1] - 2) < .05); assert(Math.abs(stats.dimensions[2] - 2) < .05);
      assert(stats.signedVolume > 4);
    } finally { meshes.forEach(mesh => { mesh.geometry.dispose(); mesh.material.dispose(); }); }
  }
  assert.deepEqual(source.volume.source.positions, original);
});

test('a conversion-only job (To SDF) returns the grid a meshing job converts, meshes nothing, and says when it encloses nothing', () => {
  // Fields are left to the update after the commit.
  const fielded = { ...volume, volume: { ...volume.volume, fields: [field], source: { key: 'convert-only-box', positions: boxTriangles() } } };
  const [only] = executeVolumeJob(rust, nano, { ...job([fielded], 'preview'), convertOnly: true });
  assert.equal(only.vertices.length, 0); assert.equal(only.index, null);
  assert.equal(only.volume.encloses, true);
  assert.deepEqual(only.volume.appliedModifiers, []);
  const plain = { ...volume, volume: { ...volume.volume, source: { key: 'convert-only-box-plain', positions: boxTriangles() } } };
  const [meshed] = executeVolumeJob(rust, nano, job([plain], 'preview'));
  assert.deepEqual(only.volume.source.grid, meshed.volume.source.grid);
  // The update that follows takes the grid and meshes as a job that converted would.
  const [after] = executeVolumeJob(rust, nano, job([{ ...plain, volume: { ...plain.volume, source: { ...plain.volume.source, grid: only.volume.source.grid } } }], 'preview'));
  assert.deepEqual(after.vertices, meshed.vertices);
  // A plate a thousandth of the box thick, tilted down to a corner that no
  // column of nodes passes through: no node inside at this detail.
  const flat = boxTriangles(10.371, 7.3096, .006);
  const plate = flat.map((value, i) => i % 3 === 2 ? value - flat[i - 2] * .01 - flat[i - 1] * .007 : value);
  const [thin] = executeVolumeJob(rust, nano, { ...job([{ ...volume, volume: { ...volume.volume, source: { key: 'convert-only-plate', positions: plate } } }], 'preview'), convertOnly: true });
  assert.equal(thin.volume.encloses, false);
  assert.ok(thin.volume.source.grid.byteLength > 0);
});

// A result's bytes, to compare two jobs' meshes exactly.
const meshBytes = buffer => Buffer.concat([Buffer.from(buffer.vertices.buffer, buffer.vertices.byteOffset, buffer.vertices.byteLength),
  ...(buffer.index ? [Buffer.from(buffer.index.buffer, buffer.index.byteOffset, buffer.index.byteLength)] : [])]);

test('a lone converted mesh away from the origin is not cut by a cutter at the origin', () => {
  // A converted mesh that touches nothing is sampled in its own frame, about
  // the origin, whatever its place in the scene; the cutters stay where the
  // scene has them. This one stands ten units from a cube and the ball that
  // cuts it, which pokes through where the mesh's +Z face would be at the origin.
  const far = { ...smallVolume('lone-far-from-cutter'), matrix: new Matrix4().makeTranslation(10, 0, 0).toArray() };
  const cube = { id: 'cube', kind: 'sdf-cube', matrix: identity, parameters: { blend: 0, operation: 'union' } };
  const ball = { id: 'ball', kind: 'sdf-sphere', matrix: new Matrix4().makeScale(.6, .6, .6).setPosition(0, 0, 1).toArray(), parameters: { blend: 0, operation: 'subtract' } };
  const mesh = (objects, quality, extra = {}) => {
    clearVolumeCaches();
    return meshBytes(executeVolumeJob(rust, nano, { ...job(objects, quality), indexed: true, ...extra }).find(buffer => buffer.id === far.id));
  };
  for (const quality of ['preview', 'export']) {
    const alone = mesh([far], quality);
    assert(alone.length > 0);
    assert(mesh([far, cube, ball], quality).equals(alone), `${quality}: the cutter is ten units away and changes nothing`);
    // Slice's cutter likewise: one that keeps what lies outside it, at the origin.
    assert(mesh([far], quality, { cut: { cutter: { ...ball, id: 'slice' }, inside: false } }).equals(alone), `${quality}: a slicing cutter ten units away changes nothing`);
  }
  // Nor is a mesh made beside a cutter kept for later jobs as the lone mesh's.
  clearVolumeCaches();
  executeVolumeJob(rust, nano, { ...job([far, cube, ball], 'preview'), indexed: true });
  const later = executeVolumeJob(rust, nano, { ...job([far], 'preview'), indexed: true })[0];
  assert.equal(later.volume.metrics.rigidReused, 1);
  assert(meshBytes(later).equals(mesh([far], 'preview')));
});

test('the release after a drag is meshed afresh where the drag preview was coarser, and takes the preview only where it is the same', () => {
  // A drag's jobs carry settings { resolution: 1, decimation: 0 } (sdf.ts); with
  // the same chosen in Options, only the drag itself tells them from the
  // release's. Shown at the stored detail, a drag samples twice as coarsely.
  const positions = boxTriangles(2, 2, 2), shown = defaultVolumeSettings(2), coarse = { ...shown, previewVoxelSize: shown.voxelSize * 2 };
  const lone = (settings, key) => ({ id: 'lone', kind: 'sdf-volume', matrix: new Matrix4().makeScale(1.3, 1, 1).toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { settings, source: { key, positions }, fields: [] } });
  const run = (object, interactive) => {
    const [buffer] = executeVolumeJob(rust, nano, { ...job([object], 'preview'), indexed: true, ...(interactive ? { interactive } : {}) });
    object.volume.source.grid = buffer.volume.source.grid;
    return buffer;
  };
  const fresh = (object, interactive) => { clearVolumeCaches(); return meshBytes(run(object, interactive)); };

  // A lone converted mesh, scaled: its mesh is kept from job to job.
  const scaled = lone(shown, 'drag-release-lone'), settled = fresh(scaled), finest = fresh(scaled, 1), dragged = fresh(scaled, 1.5);
  assert(!dragged.equals(settled) && !finest.equals(settled) && !dragged.equals(finest), 'each is its own mesh');
  assert(meshBytes(run(scaled)).equals(settled), 'the release after a scale drag gives the settled mesh');
  assert(meshBytes(run(scaled, 1)).equals(finest), 'a drag at its finest level does not take a coarser level\'s mesh');
  assert.equal(run(scaled, 1.5).volume.metrics.rigidReused, 1, 'a drag still reuses its own');
  // Where the settled preview is as coarse as a drag's, the finest level's mesh is the settled one, and is taken.
  const same = lone(coarse, 'drag-release-lone-coarse'), sameSettled = fresh(same);
  clearVolumeCaches(); run(same, 1);
  const released = run(same);
  assert.equal(released.volume.metrics.rigidReused, 1);
  assert(meshBytes(released).equals(sameSettled));

  // A converted mesh bent by a Field: the grid of its bent surface is kept, one at a time.
  const push = { id: 'push', matrix: identity, data: { radius: 1.5, strength: 1, translation: [0, .5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  const bent = (settings, key, matrix = identity) => ({ ...lone(settings, key), matrix, volume: { settings, source: { key, positions }, fields: [push] } });
  const elsewhere = new Matrix4().makeTranslation(.1, 0, 0).toArray();
  for (const [settings, key, reused] of [[shown, 'drag-release-bent', undefined], [coarse, 'drag-release-bent-coarse', true]]) {
    clearVolumeCaches(); run(bent(settings, key), 1);
    clearVolumeCaches();
    const after = run(bent(settings, key));
    assert.equal(after.volume.metrics.evaluatedCached, reused, reused ? 'the same grid is taken' : 'a drag\'s grid is twice as coarse as the release\'s');
    // Another pose takes the kept grid's place: the next job bends and converts afresh.
    clearVolumeCaches(); run(bent(settings, key, elsewhere));
    clearVolumeCaches();
    const again = run(bent(settings, key));
    assert.equal(again.volume.metrics.evaluatedCached, undefined);
    assert(meshBytes(after).equals(meshBytes(again)), 'the release after a drag gives the settled mesh');
  }
});

test('a lone converted mesh that only moves has its triangles hashed once, not for every job', () => {
  // Hashing walks the triangles' bytes through a view made over them; nothing
  // else in a job that reuses the kept mesh makes one. Count the views.
  let views = 0;
  class Counted extends Float32Array { get byteOffset() { views++; return super.byteOffset; } }
  const positions = new Counted(boxTriangles(2, 2, 2));
  const at = (x, source = positions) => ({ id: 'lone', kind: 'sdf-volume', matrix: new Matrix4().makeRotationY(x).setPosition(x, 0, 0).toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { settings: lowDetailSettings(2), source: { key: 'lone-hashed-once', positions: source }, fields: [] } });
  clearVolumeCaches();
  const [first] = executeVolumeJob(rust, nano, { ...job([at(1)], 'preview'), indexed: true });
  assert(views > 0, 'the first job reads them');
  views = 0;
  for (const x of [2, 3, 4]) {
    const moved = at(x); moved.volume.source.grid = first.volume.source.grid;
    const [buffer] = executeVolumeJob(rust, nano, { ...job([moved], 'preview'), indexed: true });
    assert.equal(buffer.volume.metrics.rigidReused, 1);
    assert(meshBytes(buffer).equals(meshBytes(first)));
  }
  assert.equal(views, 0, 'later jobs reuse the hash kept for the array');
  // The hash is of the triangles themselves: others under the same source key and grid are not taken for these.
  const other = at(5, boxTriangles(2, 2, 2).map(value => value * .9)); other.volume.source.grid = first.volume.source.grid;
  assert.equal(executeVolumeJob(rust, nano, { ...job([other], 'preview'), indexed: true })[0].volume.metrics.rigidReused, 0);
});

test('a converted mesh squashed thin along one axis is sampled more coarsely rather than refused, and says so', () => {
  // Its sampling step is its voxel times its smallest scale, on all three
  // axes, while only one of them shrinks: squashed to a twentieth, full
  // detail would take 400 times the cells. (Emboss squashes a converted
  // mesh so.) Sixteen times coarser is still finer than its voxel along the
  // axes that were not squashed.
  const squashed = (s, memoryLimitMB) => ({ id: 'squashed', kind: 'sdf-volume', matrix: new Matrix4().makeScale(1, s, 1).toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { settings: { ...defaultVolumeSettings(2), ...(memoryLimitMB ? { memoryLimitMB } : {}) }, source: { key: 'squashed-box', positions: boxTriangles(2, 2, 2) }, fields: [] } });
  // A slab it lies half sunk in: from -0.4 up to 0, three units square.
  const slab = { id: 'slab', kind: 'sdf-cube', matrix: new Matrix4().makeTranslation(0, -.2, 0).toArray(), parameters: { blend: 0, operation: 'union', width: 3, height: .4, depth: 3 } };
  // With the default RAM allowance, then with half of it (smaller meshes to check).
  for (const [onSlab, quality, allowance] of [[true, 'preview', undefined], [true, 'export', 512], [false, 'export', 512]]) {
    const s = .05, objects = [squashed(s, allowance), ...(onSlab ? [slab] : [])], name = `${quality}, ${onSlab ? 'on a slab' : 'alone'}, ${allowance ?? 'default'} MiB`;
    clearVolumeCaches();
    const output = executeVolumeJob(rust, nano, { ...job(objects, quality), indexed: true });
    const { coarsened, coarsenedFor } = output[0].volume.metrics;
    assert(coarsened > 4 && coarsened <= 16 * (1 + 1e-9), `${name}: sampled ${coarsened} times coarser`);
    assert.equal(coarsenedFor, 'cells', `${name}: no RAM allowance would give full detail`);
    if (!allowance) continue;
    // As Export STL writes it: one closed surface of the right size.
    const meshes = output.map((buffer, i) => {
      const mesh = new Mesh(sdfGeometry(buffer), new MeshBasicMaterial());
      mesh.matrixAutoUpdate = false; mesh.matrix.fromArray(objects[i].matrix); mesh.matrixWorldNeedsUpdate = true;
      mesh.userData.kind = objects[i].kind; return mesh;
    });
    try {
      const data = exportSTL(meshes, 1024);
      const stats = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), 0);
      assert.equal(stats.nonManifoldEdges, 0, name); assert.equal(stats.degenerateTriangles, 0, name);
      const expected = onSlab ? [3, .4 + s, 3] : [2, 2 * s, 2];
      stats.dimensions.forEach((value, axis) => assert(Math.abs(value - expected[axis]) < .03, `${name}: ${stats.dimensions}`));
    } finally { meshes.forEach(mesh => { mesh.geometry.dispose(); mesh.material.dispose(); }); }
  }
  // A lattice that thin is nearly all surface, which costs the kernel far
  // more than its samples do. Squashed to under a hundredth, alone, even
  // sixteen times coarser would run the kernel out of memory: it is refused
  // as before, not tried.
  clearVolumeCaches();
  assert.throws(() => executeVolumeJob(rust, nano, { ...job([squashed(.009)], 'preview'), indexed: true }), /MiB.*Lower detail/);
});

test('a Field at rest, or of no strength, takes no part in a converted mesh: its mesh is the one without it, bit for bit', () => {
  // As a shape's (sdf-deformation.ts): a Field just added (no transform yet)
  // or turned down to nothing bends nothing, so the worker has nothing to
  // bend. It used to bend the converted mesh's triangles anyway, split finer
  // and converted again: about twice the time, and on a curved form not
  // quite the same surface.
  const model = new Mesh(new BufferGeometry().setAttribute('position', new Float32BufferAttribute(torusTriangles(), 3)), new MeshBasicMaterial());
  model.userData = { kind: 'sdf-volume', volume: settings };
  const fieldOn = data => {
    const helper = new Mesh(new BufferGeometry(), new MeshBasicMaterial());
    helper.userData = { kind: 'field', parentId: model.uuid, field: { radius: 1000, ...data } };
    return helper;
  };
  const meshed = (quality, ...fields) => {
    const objects = [model, ...fields];
    for (const object of objects) object.updateWorldMatrix(true, false);
    const object = { id: model.uuid, kind: 'sdf-volume', matrix: model.matrixWorld.toArray(), parameters: { blend: 0, operation: 'union' },
      volume: volumeDescriptor(model, objects) };
    clearVolumeCaches();
    return { fields: object.volume.fields, buffer: executeVolumeJob(rust, nano, { ...job([object], quality), indexed: true })[0] };
  };
  for (const quality of ['preview', 'export']) {
    const plain = meshed(quality);
    for (const [name, field] of [['at rest', fieldOn({})], ['of no strength', fieldOn({ strength: 0, translation: [0, 3, 0], scale: [.5, .5, .5] })]]) {
      const { fields, buffer } = meshed(quality, field);
      assert.deepEqual(fields, [], `${quality}, ${name}: nothing for the worker to bend by`);
      assert(meshBytes(buffer).equals(meshBytes(plain.buffer)), `${quality}, ${name}: the mesh is the one without it`);
      assert.deepEqual(buffer.volume.appliedModifiers, [], `${quality}, ${name}`);
    }
    // One that moves something still bends the mesh.
    const { fields, buffer } = meshed(quality, fieldOn({ translation: [0, 3, 0] }));
    assert.equal(fields.length, 1);
    assert.deepEqual(buffer.volume.appliedModifiers, [fields[0].id]);
    assert(!meshBytes(buffer).equals(meshBytes(plain.buffer)), `${quality}: a Field that moves bends it`);
  }
});

test('a Field whose sphere reaches no part of a converted mesh leaves its mesh as it was, bit for bit', () => {
  // A Field bends its parent's whole branch: one pushing a shape beside a
  // converted mesh in the same group bends nothing of the converted mesh.
  // Its triangles were split finer and converted again all the same, at
  // every move of the Field, and on a curved form came out not quite the same.
  // Moved and turned, as a lone converted mesh it is sampled in its own frame
  // (rigidVolume), which a Field anywhere in its branch used to rule out.
  const torus = { ...volume, id: 'torus', matrix: new Matrix4().makeRotationY(.4).setPosition(3, 1, -2).toArray(),
    volume: { ...volume.volume, source: { key: 'volume-pipeline-torus', positions: torusTriangles() } } };
  const near = { id: 'near', matrix: new Matrix4().makeTranslation(40, 0, 0).toArray(),
    data: { radius: 5, strength: 1, translation: [0, 3, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  const meshed = (quality, fields) => {
    clearVolumeCaches();
    return executeVolumeJob(rust, nano, { ...job([{ ...torus, volume: { ...torus.volume, fields } }], quality), indexed: true })[0];
  };
  for (const quality of ['preview', 'export']) {
    const plain = meshed(quality, []), beside = meshed(quality, [near]);
    assert(meshBytes(beside).equals(meshBytes(plain)), `${quality}: the mesh is the one without it`);
    // Still counted as applied: an instance of the converted mesh takes its bend from it, as before.
    assert.deepEqual(beside.volume.appliedModifiers, ['near'], quality);
    // Moved over the torus's rim, it bends it.
    const over = meshed(quality, [{ ...near, matrix: new Matrix4().makeTranslation(12, 0, 0).toArray() }]);
    assert(!meshBytes(over).equals(meshBytes(plain)), `${quality}: over the rim it bends it`);
  }
});

// Jobs reach the worker as copies, so a volume met again is found by its bytes (volume-kernel.ts volumeId), and keeps its
// id. Two shapes of one job may hand it the same copy (the two pieces of a sliced Cage share one grid, and its
// triangles): the first found it by its bytes but kept the triangles it was added with, so the second, finding the grid
// by itself with triangles of another array, dropped the volume the first one's plan still named, and the export failed
// ("The volume is no longer loaded"), once their grid had been made again. Now the volume is the copy's, and triangles
// of the same bytes in another array are the same volume too. (Wrong cure this catches: a grid found by itself taken
// whatever triangles come with it: other triangles make another volume.)
test('a volume handed again as a copy keeps its id for each shape of the job, and other triangles make another', () => {
  const positions = boxTriangles(), grid = nano.convert(positions, settings), id = nano.volumeId(grid, positions);
  const copy = grid.slice(), triangles = positions.slice();
  assert.deepEqual([nano.volumeId(copy, triangles), nano.volumeId(copy, triangles), nano.volumeId(copy, triangles.slice())], [id, id, id]);
  const moved = triangles.map((value, i) => i % 3 ? value : value + 1);
  assert.notEqual(nano.volumeId(copy, moved), id, 'other triangles: another volume');
});
