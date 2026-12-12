import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// Converted meshes' grids kept in a browser (src/grid-store.ts): what is kept
// is read back whole, the least recently used make way, and whatever goes
// wrong is a miss, never a failed job nor a grid another conversion made.

const { createGridStore, gridKey, contentDigest, storedGrids, keepGrids, distrustGrids } = await load('grid-store');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));

// An IndexedDB as far as the store uses one: two object stores, requests
// answered in turn, a transaction complete after its last request. `fail`:
// names of calls that fail; `stall`: the database never opens.
function database({ stall = false } = {}) {
  const stores = new Map(), fail = new Set(), log = [];
  const transaction = (names, mode) => {
    let pending = 0, done = false;
    const tx = { error: null };
    const finish = () => { if (!done && pending === 0) { done = true; setTimeout(() => tx.oncomplete?.(), 0); } };
    const request = (name, run) => {
      const handle = {}; pending++; log.push(`${mode} ${name}`);
      setTimeout(() => {
        if (fail.has(name)) { handle.error = new Error(`${name} failed`); handle.onerror?.(); tx.error = handle.error; done = true; tx.onabort?.(); pending--; return; }
        handle.result = run(); handle.onsuccess?.(); pending--; finish();
      }, 0);
      return handle;
    };
    tx.objectStore = name => {
      const records = stores.get(name);
      return { get: key => request('get', () => records.get(key)), getAll: () => request('getAll', () => [...records.values()]), getAllKeys: () => request('getAllKeys', () => [...records.keys()]),
        put: (value, key) => request('put', () => { records.set(key, value instanceof ArrayBuffer ? value.slice(0) : structuredClone(value)); }),
        delete: key => request('delete', () => { records.delete(key); }) };
    };
    setTimeout(finish, 0);
    return tx;
  };
  const db = { createObjectStore: name => { stores.set(name, new Map()); }, transaction: (names, mode = 'readonly') => transaction(names, mode), close() {},
    objectStoreNames: { contains: name => stores.has(name) } };
  const factory = { open() {
    const handle = { result: db };
    if (!stall) setTimeout(() => { if (!stores.size) handle.onupgradeneeded?.(); handle.onsuccess?.(); }, 0);
    return handle;
  }, deleteDatabase() { stores.clear(); } };
  return { factory, stores, fail, log };
}
const filled = (length, value) => new Uint8Array(length).fill(value);
const roomy = async () => ({ quota: 64 * 1024 ** 3, usage: 0 });

test('a grid kept is read back whole, though its array is transferred at once, and a view keeps only its own bytes', async () => {
  const { factory, stores } = database(), store = createGridStore({ factory, estimate: roomy });
  const grid = Uint8Array.from({ length: 5000 }, (_, i) => i % 251), kept = store.put('a', grid);
  // The caller sends its array on (to the page) before the store has written anything.
  structuredClone(grid.buffer, { transfer: [grid.buffer] });
  assert.equal(grid.byteLength, 0, 'detached');
  assert.equal(await kept, true);
  const back = await store.get('a');
  assert.equal(back.byteLength, 5000);
  assert(back.every((value, i) => value === i % 251));
  const whole = Uint8Array.from({ length: 1000 }, (_, i) => i % 7), view = whole.subarray(100, 300);
  assert.equal(await store.put('b', view), true);
  assert.equal(stores.get('bytes').get('b').byteLength, 200);
  assert.deepEqual([...await store.get('b')], [...view]);
  assert.equal(await store.get('none'), undefined);
  await store.remove('a');
  assert.equal(await store.get('a'), undefined);
  assert.equal(stores.get('facts').has('a'), false);
});

test('the least recently used make way within the room there is; one too large for it is not kept and costs nothing', async () => {
  let time = 0;
  // A fifth of the allowance: 1000 bytes.
  const { factory, stores } = database(), store = createGridStore({ factory, now: () => ++time, estimate: async () => ({ quota: 5000 + 256 * 1024 * 1024 + 5000 * 4, usage: 0 }) });
  const room = Math.min((5000 + 256 * 1024 * 1024 + 20000) / 5, 25000);
  const size = Math.floor(room / 2.5);
  assert.equal(await store.put('a', filled(size, 1)), true);
  assert.equal(await store.put('b', filled(size, 2)), true);
  assert((await store.get('a')).every(value => value === 1), 'a is used after b');
  assert.equal(await store.put('c', filled(size, 3)), true);
  assert.deepEqual([...stores.get('bytes').keys()].sort(), ['a', 'c'], 'b, the least recently used, made way');
  assert.equal(await store.put('huge', filled(room + 1, 4)), false);
  assert.deepEqual([...stores.get('bytes').keys()].sort(), ['a', 'c'], 'nothing made way for what could not be kept');
  // With no room at all (the recovery copies need what is left), nothing is kept.
  const full = createGridStore({ factory: database().factory, estimate: async () => ({ quota: 300 * 1024 * 1024, usage: 100 * 1024 * 1024 }) });
  assert.equal(await full.put('a', filled(10, 1)), false);
});

test('whatever goes wrong is a miss: no store, one that never opens, a failed read or write, half a record', async () => {
  const none = createGridStore({ factory: undefined });
  assert.equal(none.off, true);
  assert.equal(await none.get('a'), undefined); assert.equal(await none.put('a', filled(4, 1)), false);
  // It never opens: each read gives up at its deadline, and after two it is not asked again.
  const stalled = createGridStore({ factory: database({ stall: true }).factory, estimate: roomy, readMs: 20 });
  const started = performance.now();
  assert.equal(await stalled.get('a'), undefined);
  assert(performance.now() - started < 500);
  assert.equal(stalled.off, false);
  assert.equal(await stalled.get('a'), undefined);
  assert.equal(stalled.off, true);
  // A read that fails, and a write that fails twice.
  const broken = database(), store = createGridStore({ factory: broken.factory, estimate: roomy });
  assert.equal(await store.put('a', filled(8, 1)), true);
  broken.fail.add('get');
  assert.equal(await store.get('a'), undefined);
  broken.fail.delete('get'); broken.fail.add('put');
  assert.equal(await store.put('b', filled(8, 2)), false);
  broken.fail.delete('put');
  // Its bytes without its facts, or cut short: forgotten.
  broken.stores.get('facts').set('a', { size: 9, used: 1 });
  assert.equal(await store.get('a'), undefined);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(broken.stores.get('bytes').has('a'), false);
  // An estimate that fails does not stop it keeping.
  const blind = createGridStore({ factory: database().factory, estimate: async () => { throw new Error('no estimate'); } });
  assert.equal(await blind.put('a', filled(8, 1)), true);
});

test('a grid\'s key holds what changes its bytes and nothing else', async () => {
  const settings = { voxelSize: .05, previewVoxelSize: .1, exportVoxelSize: .05, bandVoxels: 4, memoryLimitMB: 1024 };
  const key = gridKey('p', settings, 'k');
  assert.equal(gridKey('p', { ...settings, memoryLimitMB: 4096, previewVoxelSize: .2, exportVoxelSize: .1 }, 'k'), key);
  for (const other of [gridKey('q', settings, 'k'), gridKey('p', settings, 'j'), gridKey('p', { ...settings, voxelSize: .051 }, 'k'),
    gridKey('p', { ...settings, bandVoxels: 8 }, 'k'), gridKey('p', { ...settings, nested: true }, 'k')]) assert.notEqual(other, key);
  // The voxel as the kernel reads it: two doubles that are one float32 are one key.
  assert.equal(gridKey('p', { ...settings, voxelSize: .05 + 1e-12 }, 'k'), key);
  const a = await contentDigest(new Float32Array([1, 2, 3])), b = await contentDigest(new Float32Array([1, 2, 4]));
  assert.match(a, /^[0-9a-f]{64}$/); assert.notEqual(a, b);
  assert.equal(await contentDigest(new Float32Array([1, 2, 3])), a);
});

test('a mesh converted once is read back and converts nothing; a grid that is not its own is forgotten and it is converted', async () => {
  const positions = boxTriangles(.8, .6, .5), voxel = .05;
  const settings = { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 1024 };
  const job = (extra = {}) => ({ objects: [{ id: 'box', kind: 'sdf-volume', matrix: new THREE.Matrix4().toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: 'store-box', positions }, fields: [], settings } }], settings: { resolution: 1, decimation: 0 }, indexed: false, quality: 'preview', ...extra });
  const { factory, stores } = database(), store = createGridStore({ factory, estimate: roomy }), kernel = Promise.resolve('kernel-one');
  const meta = grid => nano.meta(grid);
  let conversions = 0;
  const counting = new Proxy(nano, { get: (target, name) => name === 'convert' ? (...args) => { conversions++; return target.convert(...args); } : Reflect.get(target, name) });
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  const run = async (kernelDigest = kernel, extra = {}) => {
    const next = job(extra), lookup = await storedGrids(next, store, kernelDigest, meta);
    const buffers = executeVolumeJob(rust, counting, next);
    keepGrids(next, buffers, lookup, store);
    await settle();
    return { buffers, lookup, grid: buffers[0].volume.source.grid, metrics: buffers[0].volume.metrics };
  };
  // The first converts and is kept.
  const first = await run();
  assert.equal(conversions, 1); assert.equal(first.metrics.sourceCached, false); assert.equal(first.metrics.sourceStored, undefined);
  assert.equal(stores.get('bytes').size, 1);
  const original = first.grid.slice();
  // The second reads it back: nothing converted, the same bytes, the same mesh.
  const second = await run();
  assert.equal(conversions, 1, 'nothing converted');
  assert.equal(second.metrics.sourceStored, true);
  assert.deepEqual(second.grid, original);
  assert.deepEqual(second.buffers[0].vertices, first.buffers[0].vertices);
  assert.equal(stores.get('bytes').size, 1, 'not written again');
  // Another kernel's grids are never read: its key differs.
  await run(Promise.resolve('kernel-two'));
  assert.equal(conversions, 2);
  assert.equal(stores.get('bytes').size, 2);
  // A warm-up reads nothing.
  const warm = job({ warm: true });
  assert.equal((await storedGrids(warm, store, kernel, meta)).keys.size, 0);
  assert.equal(warm.objects[0].volume.source.grid, undefined);
  // Under its key: another mesh's grid, a garbled one, one at twice the voxel. Each is forgotten and the mesh converted.
  const [key] = [...(await storedGrids(job(), store, kernel, meta)).keys.values()];
  const other = nano.convert(boxTriangles(.3, .3, .3), settings, true), coarse = nano.convert(positions, { ...settings, voxelSize: voxel * 2 }, true);
  const garbled = original.slice(); garbled.fill(7, 0, 64);
  for (const [wrong, name] of [[other, 'another mesh\'s'], [garbled, 'garbled'], [coarse, 'twice the voxel']]) {
    stores.get('bytes').set(key, wrong.slice().buffer); stores.get('facts').set(key, { size: wrong.byteLength, used: 1 });
    const before = conversions, result = await run();
    assert.equal(conversions, before + 1, `${name}: converted`);
    assert.equal(result.metrics.sourceStored, undefined, name);
    assert.deepEqual(result.grid, original, name);
    assert.deepEqual(new Uint8Array(stores.get('bytes').get(key)), original, `${name}: replaced by the true one`);
  }
  // A job that failed on a grid from the store: that record goes.
  const failed = job(), lookup = await storedGrids(failed, store, kernel, meta);
  assert.equal(lookup.read.size, 1);
  distrustGrids(lookup, store); await settle();
  assert.equal(stores.get('bytes').has(key), false);
  // No digest of the kernel (a page that may not hash): nothing is read or kept.
  const blind = job(), nothing = await storedGrids(blind, store, Promise.resolve(null), meta);
  assert.equal(nothing.keys.size, 0); assert.equal(blind.objects[0].volume.source.grid, undefined);
});
