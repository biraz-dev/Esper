import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { Matrix4, Mesh, MeshBasicMaterial } from 'three';
import { load } from './load-typescript.mjs';

// The real helper pool (src/chunk-helpers.ts) driving real helper code
// (src/chunk-worker.ts), each on its own instance of the Rust module, through
// an in-process stand-in for Worker.
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const kernelModule = await load('volume-kernel');
const { createVolumeKernel, volumeBytes } = kernelModule;
const { executeVolumeJob, executeVolumeJobAsync, clearVolumeCaches } = await load('volume');
const layersModule = await load('sdf-layers');
const { meshSDF, meshSDFSpread, sdfSeed } = await load('sdf');
const { setGeometryCore, finishTrianglesWith } = await load('geometry-core');
const { helpersFor } = await load('performance-choices');
const matrixModule = await load('matrix-release');
const { executeMatrixJob } = await load('matrix-job');
const { executeSDFJobSpread } = await load('sdf-job-executor');
const { finishSolid } = await load('matrix-make');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const compiled = await WebAssembly.compile(bytes);
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
setGeometryCore(rust);

let serial = 0;
async function moduleWithImports(name, imports) {
  const key = `esper-chunk-helpers-test-${++serial}`;
  globalThis[key] = imports;
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import .*?;\n/gm, '');
  const prefix = `const { ${Object.keys(imports).join(', ')} } = globalThis[${JSON.stringify(key)}];\n`;
  try { return await import(`data:text/javascript;base64,${Buffer.from(prefix + code).toString('base64')}`); }
  finally { delete globalThis[key]; }
}
// Each stand-in worker runs its own copy of chunk-worker.ts and records what it holds.
const workers = [];
class FakeWorker {
  constructor() {
    this.held = new Map(); this.requests = 0; this.sent = 0; this.drops = 0; this.layers = 0; this.finishes = 0; this.converts = 0; this.classifies = 0; this.matrix = {}; workers.push(this);
    const scope = { onmessage: null, postMessage: message => queueMicrotask(() => this.onmessage?.({ data: message })) };
    // (Each helper sets its own instance as the geometry module where it runs alone; here they share this process's
    // module, which keeps the test's own instance: Make blocks' finishing gives the same either way.)
    this.ready = moduleWithImports('chunk-worker', { ...kernelModule, ...layersModule, finishTrianglesWith, setGeometryCore: () => {}, finishSolid,
      castRays: matrixModule.castRays, holdPrepared: matrixModule.holdPrepared, overlapsAt: matrixModule.overlapsAt, self: scope }).then(() => scope);
  }
  postMessage(message) {
    if (message.type === 'layers') this.layers++;
    if (message.type === 'finish') this.finishes++;
    if (message.type === 'convert') this.converts++;
    if (message.type === 'classify') this.classifies++;
    if (message.type.startsWith('matrix-')) this.matrix[message.type] = (this.matrix[message.type] ?? 0) + 1;
    if (message.type === 'field') {
      this.requests++;
      for (const id of message.drop ?? []) { this.held.delete(id); this.drops++; }
      for (const volume of message.request.volumes) { this.held.set(volume.id, volumeBytes(volume.grid, volume.triangles)); this.sent += volumeBytes(volume.grid, volume.triangles); }
    }
    this.ready.then(scope => scope.onmessage({ data: structuredClone(message) }));
  }
  terminate() { this.terminated = true; }
}
// Four cores, so two helpers start whatever machine runs the test.
const { createChunkHelpers, convertHelpers } = await moduleWithImports('chunk-helpers', { ChunkWorker: FakeWorker, volumeBytes,
  conversionInstanceBytes: kernelModule.conversionInstanceBytes,
  SMALL_SPREAD_CELLS: layersModule.SMALL_SPREAD_CELLS, SPREAD_FINISH_TRIANGLES: layersModule.SPREAD_FINISH_TRIANGLES,
  splitTriangles: layersModule.splitTriangles, helpersFor, navigator: { hardwareConcurrency: 4 } });

const suzanne = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
const packed = new Float32Array(suzanne.buffer.slice(suzanne.byteOffset, suzanne.byteOffset + suzanne.byteLength));
const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
const positions = repairMesh({ positions: raw }).positions;
const digest = buffers => buffers.map(buffer => [buffer.id, createHash('sha256').update(buffer.vertices).update(buffer.index ?? new Uint8Array()).digest('hex')]);

test('helpers convert parts of each source and keep their copies of volumes within an allowance across many re-conversions', { timeout: 300_000 }, async () => {
  const allowance = 8 * 1024 * 1024, helpers = createChunkHelpers(compiled, () => nano, allowance);
  assert(helpers, 'helpers start');
  for (let r = 0; r < 20; r++) {
    // A new voxel size each time, as when a user keeps adjusting detail.
    const voxel = 2 / (40 + r * 2.5), settings = { voxelSize: voxel, previewVoxelSize: voxel * 2, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 2048 };
    const job = { objects: [
      { id: 'v', kind: 'sdf-volume', matrix: new Matrix4().toArray(), parameters: { blend: .25, operation: 'union' }, volume: { source: { key: `s${r}`, positions }, fields: [], settings } },
      { id: 'b', kind: 'sdf-sphere', matrix: new Matrix4().makeScale(.4, .4, .4).setPosition(-.9, .1, 0).toArray(), parameters: { blend: .25, operation: 'union' } }],
      quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true, warm: true };
    clearVolumeCaches();
    const helped = digest(await executeVolumeJobAsync(rust, nano, job, helpers));
    clearVolumeCaches();
    assert.deepEqual(helped, digest(executeVolumeJob(rust, nano, { ...job, warm: false })), `voxel ${voxel}`);
  }
  assert(workers.length > 0 && workers.every(worker => worker.requests > 0), 'every helper combined field samples');
  assert(workers.every(worker => worker.converts >= 20), 'every helper converted runs of every source');
  // The caches are cleared before each job, so each source is classified again, on every instance.
  assert(workers.every(worker => worker.classifies >= 20), 'every helper decided which triangles of every source bound it');
  for (const worker of workers) {
    const held = [...worker.held.values()].reduce((sum, b) => sum + b, 0);
    assert(held <= allowance, `a helper holds ${(held / 2 ** 20).toFixed(1)} MiB of volumes`);
    assert(worker.sent > 2 * allowance && worker.drops > 0, 'the allowance was exercised');
  }
});

test('a field whose operands were last sampled spread, or here, is combined that way again: the same output', { timeout: 300_000 }, async () => {
  // Exact distances near a converted mesh stay cached where they were
  // computed: a field combined the other way than before finds few of them.
  const helpers = createChunkHelpers(compiled, () => nano), pool = workers.slice(-2);
  assert(helpers && helpers.count === 3, 'two helpers and this worker');
  const voxel = 2 / 40, settings = { voxelSize: voxel, previewVoxelSize: voxel * 2, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 2048 };
  // A converted Suzanne at x, a sphere blended into it moved by k.
  const job = (x, k) => ({ objects: [
    { id: 'v', kind: 'sdf-volume', matrix: new Matrix4().makeTranslation(x, 0, 0).toArray(), parameters: { blend: .25, operation: 'union' },
      volume: { source: { key: 'kept-way', positions }, fields: [], settings } },
    { id: 'b', kind: 'sdf-sphere', matrix: new Matrix4().makeScale(.4, .4, .4).setPosition(x - .9 + k * .02, .1, 0).toArray(), parameters: { blend: .25, operation: 'union' } }],
  quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true });
  // Whether a job's field went to the helpers.
  const spread = async (x, k) => {
    const before = pool.map(worker => worker.requests), buffers = await executeVolumeJobAsync(rust, nano, job(x, k), helpers);
    return { helped: pool.some((worker, i) => worker.requests > before[i]), digest: digest(buffers), x, k };
  };
  clearVolumeCaches();
  const runs = [];
  // New to both ways, the chooser picks: spread first, here next (it alternates at first).
  for (const [x, k] of [[0, 0], [0, 1], [0, 2], [.3, 0], [.3, 1], [.3, 2], [0, 3]]) runs.push(await spread(x, k));
  assert.deepEqual(runs.map(run => run.helped), [true, true, true, false, false, false, true],
    'at x 0 spread each time, at x 0.3 here each time, and spread again back at x 0');
  clearVolumeCaches();
  const reference = createVolumeKernel(await instantiateVolumeKernel(bytes));
  for (const run of runs) assert.deepEqual(run.digest, digest(executeVolumeJob(rust, reference, job(run.x, run.k))), `x ${run.x}, k ${run.k}`);
  helpers.close();
});

test('helpers build a primitive group\'s cell layers, the same geometry as built at once', { timeout: 300_000 }, async () => {
  const helpers = createChunkHelpers(compiled, () => nano), pool = workers.slice(-2);
  assert(helpers && helpers.count === 3, 'two helpers and this worker');
  const shape = (kind, matrix, sdf) => {
    const mesh = new Mesh(sdfSeed(), new MeshBasicMaterial());
    mesh.userData = { kind: `sdf-${kind}`, sdf: { blend: .25, operation: 'union', ...sdf }, parentId: null };
    mesh.matrixAutoUpdate = false; mesh.matrix.copy(matrix); mesh.matrixWorldNeedsUpdate = true;
    return mesh;
  };
  const objects = [shape('cube', new Matrix4()), shape('sphere', new Matrix4().makeScale(.7, .7, .7).setPosition(.6, .3, 0)),
    shape('cylinder', new Matrix4().makeScale(.3, 2, .3), { operation: 'subtract', blend: 0 })];
  const settings = { resolution: 2, decimation: 0 }, key = geometry => {
    const array = geometry.getAttribute('position').data.array;
    return createHash('sha256').update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength)).digest('hex');
  };
  const whole = meshSDF(rust, objects, settings);
  // At first the pool alternates between spreading and building at once.
  for (let round = 0; round < 4; round++) {
    const spread = await meshSDFSpread(rust, objects, settings, undefined, 1, false, helpers);
    for (const mesh of objects.slice(0, 2)) assert.equal(key(spread.get(mesh)), key(whole.get(mesh)), `round ${round}`);
  }
  assert(pool.every(worker => worker.layers > 0), 'every helper built layers');
});

test('helpers weld slices of a primitive group, the same buffers as welded at once', { timeout: 300_000 }, async () => {
  const helpers = createChunkHelpers(compiled, () => nano), pool = workers.slice(-2);
  const shape = (kind, matrix, sdf) => {
    const mesh = new Mesh(sdfSeed(), new MeshBasicMaterial());
    mesh.userData = { kind: `sdf-${kind}`, sdf: { blend: .25, operation: 'union', ...sdf }, parentId: null };
    mesh.matrixAutoUpdate = false; mesh.matrix.copy(matrix); mesh.matrixWorldNeedsUpdate = true;
    return mesh;
  };
  // A mirrored sphere too: its slices flip their triangles.
  const objects = [shape('cube', new Matrix4()), shape('sphere', new Matrix4().makeScale(-.7, .7, .7).setPosition(.6, .3, 0)),
    shape('cylinder', new Matrix4().makeScale(.3, 2, .3), { operation: 'subtract', blend: 0 })];
  const settings = { resolution: 2, decimation: 0 }, key = geometry => {
    const array = geometry.getAttribute('position').data.array, index = geometry.index.array;
    return createHash('sha256').update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
      .update(index.constructor.name).update(new Uint8Array(index.buffer, index.byteOffset, index.byteLength)).digest('hex');
  };
  const whole = meshSDF(rust, objects, settings, undefined, 1, false, objects, true);
  // At first the pool alternates between welding in slices and at once.
  for (let round = 0; round < 4; round++) {
    const spread = await meshSDFSpread(rust, objects, settings, undefined, 1, false, helpers, objects, true);
    for (const mesh of objects.slice(0, 2)) assert.equal(key(spread.get(mesh)), key(whole.get(mesh)), `round ${round}`);
  }
  assert(pool.every(worker => worker.finishes > 0), 'every helper welded a slice');
});

test('a chosen helper count starts that many helpers, up to one per core beside this worker; closed, work is done here', { timeout: 300_000 }, async () => {
  // Four cores here: Auto starts two, a choice up to three (the main worker is the fourth).
  for (const [choice, count] of [[null, 3], [1, 2], [3, 4], [12, 4]]) {
    const before = workers.length, helpers = createChunkHelpers(compiled, () => nano, undefined, choice);
    assert.equal(helpers?.count, count, `choice ${choice}`);
    assert.equal(workers.length - before, count - 1, `choice ${choice}: workers started`);
    helpers.close();
    assert(workers.slice(before).every(worker => worker.terminated), 'closing stops them');
  }
  assert.equal(createChunkHelpers(compiled, () => nano, undefined, 0), null, 'none chosen: the main worker alone');
  // A closed pool still answers, from this worker, with the same geometry.
  const helpers = createChunkHelpers(compiled, () => nano, undefined, 2);
  helpers.close();
  const mesh = new Mesh(sdfSeed(), new MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-sphere', sdf: { blend: .25, operation: 'union' }, parentId: null };
  const settings = { resolution: 2, decimation: 0 }, objects = [mesh];
  const positions = geometry => Array.from(geometry.getAttribute('position').data.array);
  const whole = meshSDF(rust, objects, settings), spread = await meshSDFSpread(rust, objects, settings, undefined, 1, false, helpers);
  assert.deepEqual(positions(spread.get(mesh)), positions(whole.get(mesh)));
});

test('a conversion is shared with the helpers its mesh leaves room for: one for a mesh of the most triangles a conversion takes', async () => {
  const { VOLUME_TRIANGLE_LIMIT } = await load('volume-types'), triangles = count => count * 36;
  assert.equal(convertHelpers(triangles(VOLUME_TRIANGLE_LIMIT)), 1);
  assert.equal(convertHelpers(triangles(1_310_720)), 1); assert.equal(convertHelpers(triangles(1_000_000)), 2);
  assert.ok(convertHelpers(triangles(300_000)) >= 6);
  // Each instance, the worker's own too, within the two gigabytes a module has.
  assert.ok(kernelModule.conversionInstanceBytes(triangles(VOLUME_TRIANGLE_LIMIT)) < 2048 * 1024 * 1024);
});

test('a chunk\'s samples and its parameters lie inside the block asked for, whatever the number of samples', () => {
  // Seventeen parameters, the last whether a hard cut crosses a volume: as
  // many as rust/src/field.rs reads (CHUNK_PARAMS there).
  const PARAMS = 17;
  assert.equal(kernelModule.CHUNK_PARAMS, PARAMS);
  assert.match(readFileSync(new URL('../rust/src/field.rs', import.meta.url), 'utf8'), new RegExp(`const CHUNK_PARAMS: usize = ${PARAMS};`));
  // The module's allocator rounds a block up, which hid four bytes written
  // past an odd number of samples. This stand-in gives exactly what is asked.
  const memory = new WebAssembly.Memory({ initial: 1 });
  let block, seen;
  const wasm = { memory,
    nv_alloc(bytes) { block ??= { pointer: 1024, bytes }; return 1024; },
    nv_free() {},
    nv_mesh_chunk(values, count, params) {
      seen = { values, count, params, samples: new Float32Array(memory.buffer, values, count).slice(), parameters: new Float64Array(memory.buffer, params, PARAMS).slice() };
      return 0;
    },
    nv_mesh_chunk_take() {} };
  for (const count of [1, 2, 3, 27, 64, 125]) {
    block = seen = undefined;
    const values = Float32Array.from({ length: count }, (_, i) => i + .5), params = Float64Array.from({ length: PARAMS }, (_, i) => -i - .25);
    assert.equal(kernelModule.meshChunk(wasm, { values, params }).length, 0);
    assert.equal(seen.values, block.pointer);
    assert(seen.params >= block.pointer + values.byteLength, `${count} samples: the parameters follow the samples`);
    assert.equal(seen.params % 8, 0, `${count} samples: the parameters are doubles, on a multiple of eight`);
    const end = seen.params + PARAMS * 8;
    assert(end <= block.pointer + block.bytes, `${count} samples: the parameters end ${end - block.pointer} bytes into a block of ${block.bytes}`);
    assert.deepEqual(seen.samples, values); assert.deepEqual(seen.parameters, params);
  }
});

test('a Matrix check shared with the helpers (the mesh, the rays, the overlaps) gives the result of one worker', { timeout: 300_000 }, async () => {
  const helpers = createChunkHelpers(compiled, () => nano), pool = workers.slice(-2);
  assert(helpers && helpers.matrix.count === 2, 'two helpers for Matrix');
  // A ball with two blind holes at right angles: two blocks trap one, three pieces free both.
  const shape = (id, kind, matrix, operation = 'union') => ({ id, kind, matrix: matrix.toArray(), parameters: { blend: 0, operation, ...(operation === 'subtract' ? { hardCut: true } : {}) } });
  const objects = [shape('a-ball', 'sdf-sphere', new Matrix4().makeScale(20, 20, 20)),
    shape('b-hole', 'sdf-cylinder', new Matrix4().makeRotationZ(Math.PI / 2).multiply(new Matrix4().makeScale(4, 15, 4)).setPosition(20, 0, 0), 'subtract'),
    shape('c-hole', 'sdf-cylinder', new Matrix4().makeRotationX(Math.PI / 2).multiply(new Matrix4().makeScale(4, 15, 4)).setPosition(0, 0, 20), 'subtract')];
  const job = { objects, settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export', matrix: { pass: 'fine', millimetre: 1 } };
  const instance = async () => (await WebAssembly.instantiate(bytes)).instance.exports;
  const told = r => ({ fewest: r.fewest, byBudget: r.byBudget, points: r.points, triangles: r.triangles, dims: r.dims, origin: r.origin,
    arrangements: r.arrangements.map(a => ({ pieces: a.pieces, pulls: a.pulls, counts: a.counts, areas: a.areas, grid: createHash('sha256').update(a.grid).digest('hex') })) });
  const alone = await executeMatrixJob(await instance(), undefined, job);
  const shared = await executeMatrixJob(await instance(), undefined, job, () => true, { spread: helpers.matrix, mesh: meshJob => executeSDFJobSpread(rust, meshJob, helpers) });
  assert.equal(alone.helpers, 0); assert.equal(shared.helpers, 2);
  assert.equal(shared.fewest, 3);
  assert.deepEqual(told(shared), told(alone));
  for (const worker of pool) {
    assert.equal(worker.matrix['matrix-load'], 1, 'each helper was handed the mesh once');
    assert(worker.matrix['matrix-rays'] > 2 && worker.matrix['matrix-overlaps'] > 0, `each helper cast rays and measured overlaps: ${JSON.stringify(worker.matrix)}`);
    assert.equal(worker.matrix['matrix-release'], 1, 'and let the mesh go');
  }
  // A pass no longer wanted stops once it is shared, and the helpers are told to let go.
  let shares = 0;
  const counted = { get count() { return helpers.matrix.count; }, open: (...given) => { shares++; return helpers.matrix.open(...given); } };
  await assert.rejects(executeMatrixJob(await instance(), undefined, job, () => !shares, { spread: counted }), { name: 'AbortError' });
  assert.equal(shares, 1);
  assert(pool.every(worker => worker.matrix['matrix-load'] === 2 && worker.matrix['matrix-release'] === 2), JSON.stringify(pool.map(worker => worker.matrix)));
  // A rough pass over many points (six thin slabs) is shared too, with the mesh in the helpers' hands; a small one stays here.
  const slabs = Array.from({ length: 6 }, (_, k) => shape(`slab-${k}`, 'sdf-cube', new Matrix4().makeScale(20, 20, .6).setPosition(0, 0, k * 4)));
  const many = { ...job, objects: slabs, matrix: { pass: 'rough', millimetre: 1 } };
  const heavy = await executeMatrixJob(await instance(), undefined, many, () => true, { spread: helpers.matrix });
  assert(heavy.points > 6000, `${heavy.points} points`);
  assert.equal(heavy.helpers, 2, 'both helpers took part');
  assert.deepEqual(told(heavy), told(await executeMatrixJob(await instance(), undefined, many)));
  const light = await executeMatrixJob(await instance(), undefined, { ...job, matrix: { pass: 'rough', millimetre: 1 } }, () => true, { spread: helpers.matrix });
  assert.equal(light.helpers, 0);
  assert(pool.every(worker => worker.matrix['matrix-load'] === 3), 'the small rough pass was not handed to the helpers');
  helpers.close();
});

test('Make blocks: a piece finished on a helper (matrix-solid) is the same, byte for byte, as finished here; a helper that cannot take it gives it back', { timeout: 300_000 }, async () => {
  const helpers = createChunkHelpers(compiled, () => nano), pool = workers.slice(-2);
  assert(helpers);
  // A small chamfered box with a ball cut from it, meshed by the sampled-field mesher as Make blocks meshes a piece.
  const n = 40, values = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const p = [x, y, z].map(c => c / (n - 1) * 2 - 1);
    const box = Math.max(Math.abs(p[0]) - .8, Math.abs(p[1]) - .7, Math.abs(p[2]) - .6, (Math.abs(p[0]) + Math.abs(p[1])) / Math.SQRT2 - .95);
    values[x + n * (y + n * z)] = Math.max(box, .4 - Math.hypot(p[0], p[1], p[2] - .3));
  }
  const pointer = rust.sdf_alloc(values.length), bounds = rust.sdf_alloc(6);
  new Float32Array(rust.memory.buffer, pointer, values.length).set(values); new Float32Array(rust.memory.buffer, bounds, 6).set([-1, -1, -1, 1, 1, 1]);
  const result = rust.sdf_mesh_samples(pointer, n, n, n, bounds), floats = rust.sdf_result_count(), raw = new Float32Array(rust.memory.buffer, result, floats);
  const corners = Float32Array.from({ length: floats / 7 * 3 }, (_, i) => raw[Math.floor(i / 3) * 7 + i % 3]);
  rust.sdf_result_free(result, floats); rust.sdf_free(pointer, values.length); rust.sdf_free(bounds, 6);
  const before = pool.map(worker => worker.matrix['matrix-solid'] ?? 0);
  const helped = await helpers.matrix.solid(corners, .01), here = finishSolid(corners, .01);
  assert.ok(helped, 'a helper finished it');
  assert.equal(pool.reduce((sum, worker, k) => sum + (worker.matrix['matrix-solid'] ?? 0) - before[k], 0), 1, 'one helper was asked');
  assert.deepEqual(helped.positions, here.positions); assert.deepEqual(helped.index, here.index);
  assert.equal(helped.passes, true); assert.equal(helped.failed, '');
  // An open triangle: Mesh Master refuses it, and the helper says why, with nothing of it.
  const open = await helpers.matrix.solid(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), .01);
  assert.equal(open.positions.length, 0); assert.match(open.failed, /could not be closed/);
  helpers.close();
  // (Closed: none to ask, and the caller does it.)
  assert.equal(await helpers.matrix.solid(corners, .01), null);
});
