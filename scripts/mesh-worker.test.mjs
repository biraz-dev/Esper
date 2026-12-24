import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { binarySTL, boxTriangles } from './volume-experiment-fixtures.mjs';

const { dataFromGeometry, geometryFromMeshData } = await load('mesh-data');
const { executeMeshTask } = await load('mesh-job');
// (How the client makes a failure of the worker's answer: src/worker-stop.ts.)
const { workerFailure, ranOutOfMemory } = await load('worker-stop');
// (And what the worker asks, to tell whether memory ran out.)
const { allocationsRefused } = await load('geometry-core');
let serial = 0;
async function injected(name, imports) {
  const key = `esper-mesh-worker-test-${++serial}`; globalThis[key] = imports;
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^import .*?;\n/gm, '');
  try { return await import(`data:text/javascript;base64,${Buffer.from(`const {${Object.keys(imports).join(',')}} = globalThis[${JSON.stringify(key)}];\n${code}`).toString('base64')}`); }
  finally { delete globalThis[key]; }
}
const data = () => ({ positions: new Float32Array([0,0,0, 1,0,0, 0,1,0]), normals: new Float32Array([0,0,1, 0,0,1, 0,0,1]) });
async function harness(options = {}) {
  const workers = [], warnings = [], calls = [];
  class Worker {
    messages = []; onmessage; onerror; terminated = false;
    constructor() { if (options.unavailable) throw new Error('Worker blocked'); workers.push(this); }
    postMessage(message, transfer) { this.messages.push(structuredClone(message, { transfer })); }
    terminate() { this.terminated = true; }
    emit(message) { this.onmessage({ data: message }); }
  }
  const module = await injected('mesh-worker-client', { MeshWorker: Worker, workerFailure, executeMeshTask: task => { calls.push(task); return { data: data(), ...(task.kind === 'repair' ? { report: { closed: true } } : {}) }; } });
  return { runner: module.createMeshWorker(message => warnings.push(message)), workers, warnings, calls };
}

test('mesh snapshots own their interleaved positions and indices before worker transfer', () => {
  const original = new Float32Array([0,0,0, 0,0,1, 1,0,0, 0,0,1, 0,1,0, 0,0,1]);
  const buffer = new THREE.InterleavedBuffer(original, 6), geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3)).setIndex([2,0,1]);
  const snapshot = dataFromGeometry(geometry);
  assert.deepEqual(Array.from(snapshot.positions), [0,0,0, 1,0,0, 0,1,0]);
  const transferred = structuredClone(snapshot, { transfer: [snapshot.positions.buffer, snapshot.normals.buffer, snapshot.index.buffer] });
  assert.deepEqual(Array.from(transferred.index), [2,0,1]);
  assert.deepEqual(Array.from(transferred.normals), [0,0,1, 0,0,1, 0,0,1]);
  assert.equal(original.byteLength, 72); assert.equal(geometry.index.array.byteLength, 6);
  assert.equal(geometry.getAttribute('position').getX(1), 1);
});

test('worker results restore geometry with precomputed bounds and original transferable arrays', () => {
  const result = { ...data(), bounds: [0,0,0,1,1,0], sphere: [.5,.5,0,Math.sqrt(.5)] };
  const geometry = geometryFromMeshData(result);
  assert.equal(geometry.getAttribute('position').array, result.positions);
  assert.deepEqual(geometry.boundingBox.min.toArray(), [0,0,0]);
  assert.equal(geometry.boundingSphere.radius, Math.sqrt(.5));
  assert.equal(geometry.userData.sdfSmoothNormals, undefined, 'ordinary meshes retain ordinary selection/export behavior');
  assert.throws(() => geometryFromMeshData({ positions: new Float32Array(3), normals: new Float32Array() }), /invalid geometry/);
  geometry.dispose();
});

test('CPU mesh jobs parse STL and calculate repaired normals/bounds off the interface thread', () => {
  const positions = boxTriangles(), bytes = binarySTL(positions);
  const imported = executeMeshTask({ kind: 'import', bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
  assert.deepEqual(imported.data.positions, positions); assert.equal(imported.report, undefined);
  assert.deepEqual(imported.data.bounds, [-5,-4,-3,5,4,3]);
  assert(imported.data.normals.every(Number.isFinite));
  const repaired = executeMeshTask({ kind: 'repair', data: { positions } });
  assert.equal(repaired.report.closed, true); assert.equal(repaired.report.changed, false);
  assert.deepEqual(repaired.data.positions, positions); assert.equal(repaired.data.normals.length, positions.length);
  assert.deepEqual(repaired.data.bounds, imported.data.bounds); assert.deepEqual(positions, boxTriangles());
});

test('repair keeps smooth original normals on existing faces and gives new caps flat normals', () => {
  const positions = boxTriangles().slice(18), normals = positions.slice();
  for (let i = 0; i < positions.length; i += 3) {
    const length = Math.hypot(...positions.subarray(i, i + 3));
    for (let axis = 0; axis < 3; axis++) normals[i + axis] = positions[i + axis] / length;
  }
  const original = normals.slice(), input = { positions, normals };
  const repaired = executeMeshTask({ kind: 'repair', data: input });
  assert.equal(repaired.report.closed, true); assert.equal(repaired.report.filledHoles, 1);
  const key = (array, offset) => [0, 1, 2].map(corner => Array.from(array.subarray(offset + corner * 3, offset + corner * 3 + 3)).join(',')).sort().join('|');
  const faces = new Set(Array.from({ length: positions.length / 9 }, (_, face) => key(positions, face * 9)));
  let kept = 0, caps = 0;
  for (let face = 0; face < repaired.data.positions.length / 9; face++) {
    const offset = face * 9;
    if (faces.has(key(repaired.data.positions, offset))) {
      kept++;
      for (let corner = 0; corner < 3; corner++) {
        const vertex = offset + corner * 3;
        const length = Math.hypot(...repaired.data.positions.subarray(vertex, vertex + 3));
        for (let axis = 0; axis < 3; axis++) assert(Math.abs(repaired.data.normals[vertex + axis] - repaired.data.positions[vertex + axis] / length) < 1e-7);
      }
    } else {
      caps++;
      assert.deepEqual(repaired.data.normals.subarray(offset, offset + 3), repaired.data.normals.subarray(offset + 3, offset + 6));
      assert.deepEqual(repaired.data.normals.subarray(offset, offset + 3), repaired.data.normals.subarray(offset + 6, offset + 9));
    }
  }
  assert.equal(kept, 10); assert.equal(caps, 2); assert.deepEqual(normals, original);
});

test('mesh worker waits for readiness, transfers only snapshots, and reuses completed workers', async () => {
  const { runner, workers } = await harness();
  try {
    const geometry = new THREE.BoxGeometry(), original = geometry.getAttribute('position').array, snapshot = dataFromGeometry(geometry);
    const pending = runner.repair(snapshot);
    assert.equal(workers[0].messages.length, 0); assert(snapshot.positions.byteLength > 0);
    workers[0].emit({ type: 'ready' });
    assert.equal(snapshot.positions.byteLength, 0); assert.equal(snapshot.normals.byteLength, 0); assert(original.byteLength > 0);
    assert(geometry.getAttribute('normal').array.byteLength > 0);
    const request = workers[0].messages[0]; assert.equal(request.task.kind, 'repair');
    workers[0].emit({ type: 'result', id: request.id, data: data(), report: { closed: true } });
    assert.equal((await pending).report.closed, true);
    const imported = runner.import(new ArrayBuffer(5)); assert.equal(workers.length, 1);
    const next = workers[0].messages[1]; assert.equal(next.task.kind, 'import');
    workers[0].emit({ type: 'result', id: next.id, data: data() }); await imported;
  } finally { runner.dispose(); }
});

test('an OBJ or a 3MF goes to the worker with its kind, and what was done to its size comes back', async () => {
  const { runner, workers } = await harness();
  try {
    const bytes = new ArrayBuffer(6), pending = runner.import(bytes, '3mf'); workers[0].emit({ type: 'ready' });
    const request = workers[0].messages[0]; assert.equal(request.task.kind, 'import'); assert.equal(request.task.format, '3mf');
    assert.equal(bytes.byteLength, 0, 'the file moves to the worker');
    workers[0].emit({ type: 'result', id: request.id, data: data(), note: 'converted from inches to millimetres' });
    assert.deepEqual(await pending, { data: data(), note: 'converted from inches to millimetres' });
    const plain = runner.import(new ArrayBuffer(4)), next = workers[0].messages[1]; assert.equal(next.task.format, 'stl');
    workers[0].emit({ type: 'result', id: next.id, data: data() }); assert.deepEqual(await plain, { data: data() });
  } finally { runner.dispose(); }
});

test('Export STL\'s surfaces move to the worker, and its file comes back', async () => {
  const { runner, workers } = await harness();
  try {
    const surfaces = [{ positions: new Float32Array(9), index: new Uint16Array([0, 1, 2]), matrix: new THREE.Matrix4().toArray(), generated: true }];
    const pending = runner.stl(surfaces, 256);
    workers[0].emit({ type: 'ready' });
    assert.equal(surfaces[0].positions.byteLength, 0, 'moved, not copied'); assert.equal(surfaces[0].index.byteLength, 0);
    const request = workers[0].messages[0];
    assert.equal(request.task.kind, 'stl'); assert.equal(request.task.memoryLimitMB, 256);
    assert.deepEqual(Array.from(request.task.surfaces[0].index), [0, 1, 2]);
    const file = new DataView(new ArrayBuffer(134));
    workers[0].emit({ type: 'result', id: request.id, stl: file });
    assert.equal(await pending, file);
    // A reply without a file is refused, not taken for one.
    const next = runner.stl([{ positions: new Float32Array(9), index: null, matrix: new THREE.Matrix4().toArray(), generated: false }], 256);
    workers[0].emit({ type: 'result', id: workers[0].messages[1].id, data: data() });
    await assert.rejects(next, /no STL/);
  } finally { runner.dispose(); }
});

test('cancellation terminates CPU work immediately and stale replies cannot commit later', async () => {
  const { runner, workers } = await harness();
  try {
    const old = runner.repair({ positions: new Float32Array(9) }); workers[0].emit({ type: 'ready' });
    const staleId = workers[0].messages[0].id; runner.cancel();
    await assert.rejects(old, { name: 'AbortError' }); assert(workers[0].terminated);
    const newer = runner.import(new ArrayBuffer(4)); workers[1].emit({ type: 'ready' });
    workers[0].emit({ type: 'result', id: staleId, data: data(), report: { closed: true } });
    const current = workers[1].messages[0]; workers[1].emit({ type: 'result', id: current.id, data: data() });
    assert.deepEqual(await newer, { data: data() });
  } finally { runner.dispose(); }
});

test('geometry errors reject without invoking the compatibility fallback', async () => {
  const { runner, workers, warnings, calls } = await harness();
  try {
    const pending = runner.import(new ArrayBuffer(4)); workers[0].emit({ type: 'ready' });
    workers[0].emit({ type: 'error', id: workers[0].messages[0].id, error: 'Invalid STL' });
    await assert.rejects(pending, /Invalid STL/); assert.equal(warnings.length, 0); assert.equal(calls.length, 0);
  } finally { runner.dispose(); }
});

test('blocked workers visibly fall back once and remain cancellable before CPU work starts', async () => {
  const { runner, warnings, calls } = await harness({ unavailable: true });
  try {
    const cancelled = runner.repair({ positions: new Float32Array(9) }); runner.cancel();
    await assert.rejects(cancelled, { name: 'AbortError' });
    await new Promise(resolve => setTimeout(resolve, 1)); assert.equal(calls.length, 0);
    await runner.import(new ArrayBuffer(4)); await runner.repair({ positions: new Float32Array(9) });
    assert.equal(calls.length, 2); assert.equal(warnings.length, 1); assert.match(warnings[0], /may pause the interface/);
  } finally { runner.dispose(); }
});

test('startup errors can fall back without detaching the original import snapshot', async () => {
  const { runner, workers, calls } = await harness();
  try {
    const input = new ArrayBuffer(4), pending = runner.import(input);
    workers[0].onerror({ message: 'Worker script blocked', preventDefault() {} });
    assert.equal(input.byteLength, 4); await pending;
    assert.equal(calls[0].bytes, input);
    runner.dispose(); await assert.rejects(runner.import(new ArrayBuffer(4)), { name: 'AbortError' });
  } finally { runner.dispose(); }
});

test('mesh worker sends repair reports and owned geometry buffers without runtime initialization', async () => {
  const previous = globalThis.self, messages = [], result = { data: data(), report: { closed: true } };
  const scope = { onmessage: null, postMessage: (message, transfer) => messages.push({ message, transfer }) }; globalThis.self = scope;
  try {
    await injected('mesh-worker', { executeMeshTask: () => result, allocationsRefused, ranOutOfMemory });
    assert.equal(messages[0].message.type, 'ready');
    scope.onmessage({ data: { id: 7, task: { kind: 'repair', data: { positions: new Float32Array(9) } } } });
    assert.equal(messages[1].message.type, 'result'); assert.equal(messages[1].message.id, 7);
    assert.deepEqual(messages[1].transfer, [result.data.positions.buffer, result.data.normals.buffer]);
    assert.equal(messages[1].message.report.closed, true);
  } finally { globalThis.self = previous; }
});
