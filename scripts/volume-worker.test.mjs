import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

const { compatibleSDFRunner } = await load('sdf-compatible-runner');
const { needsVolumeCPU } = await load('sdf-job');
const { createSourceKeeper } = await load('kept-sources');
// (How the worker tells that memory ran out, the real rule: src/worker-stop.ts.)
const { allocationsRefused } = await load('geometry-core'), { ranOutOfMemory, noRoom } = await load('worker-stop');
const minimalWasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
let moduleSerial = 0;

// Vite's ?worker and ?url imports need its bundler. Replace only module imports
// here to exercise the real client/worker control flow with controllable I/O.
async function moduleWithImports(name, imports) {
  const key = `esper-volume-worker-test-${++moduleSerial}`;
  globalThis[key] = imports;
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import .*?;\n/gm, '');
  const prefix = `const { ${Object.keys(imports).join(', ')} } = globalThis[${JSON.stringify(key)}];\n`;
  try { return await import(`data:text/javascript;base64,${Buffer.from(prefix + code).toString('base64')}`); }
  finally { delete globalThis[key]; }
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const job = volume => ({ objects: [{ id: 'model', ...(volume ? { volume: {} } : {}) }], settings: {}, indexed: false });

async function clientHarness(unavailable = false, overrides = {}) {
  const calls = [], warnings = [], completions = [], primary = {
    async run(data, key) {
      if (unavailable) throw Object.assign(new Error('Worker blocked'), { workerUnavailable: true });
      calls.push({ data, key }); return [];
    },
    cancel() {}, dispose() {},
  };
  const module = await moduleWithImports('sdf-worker-client', {
    SDFWorker: class {},
    createSDFWorkerQueue: () => primary, compatibleSDFRunner, needsVolumeCPU,
    executeSDFJob: () => [], instantiateVolumeKernel: async () => ({}), createVolumeKernel: x => x, setGeometryCore: () => {}, executeVolumeJob: () => [],
    ...overrides,
  });
  return { runner: module.createSDFWorker(minimalWasm, () => completions.push(true), message => warnings.push(message)), calls, warnings, completions };
}

test('volume and analytic jobs dispatch unchanged without downloading a separate kernel', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('The distance kernel ships inside the geometry module'); };
  const { runner, calls } = await clientHarness();
  try {
    for (const volume of [false, true]) {
      const data = job(volume), before = structuredClone(data);
      await runner.run(data, 'shape'); assert.deepEqual(data, before);
    }
    for (const kind of ['field', 'lattice']) {
      const data = job(false); data.objects[0].deformation = [{ id: kind, kind }];
      await runner.run(data, 'shape');
    }
    const cut = { ...job(false), cut: { cutter: { id: 'cutter', deformation: [{ id: 'cut-field', kind: 'field' }] }, inside: false } };
    await runner.run(cut, 'shape');
    assert.equal(calls.length, 5);
    assert(calls.every(call => !('volumeWasm' in call.data)));
  } finally { runner.dispose(); globalThis.fetch = original; }
});

test('worker initializes the distance kernel from its own module bytes and transfers shared source bytes once', async () => {
  const original = globalThis.self, messages = [];
  const scope = { onmessage: null, postMessage: (message, transfer) => messages.push({ message, transfer }) };
  globalThis.self = scope;
  let nanoInitializations = 0, analyticCalls = 0, volumeCalls = 0, kernelBytes;
  const vertices = new Float32Array(18), grid = new Uint8Array(32);
  const outputs = [0, 1].map(id => ({ id: String(id), vertices, index: null, limited: false, volume: { source: { key: 'same', grid } } }));
  try {
    await moduleWithImports('sdf-worker', {
      createSourceKeeper, allocationsRefused, ranOutOfMemory,
      needsVolumeCPU,
      executeSDFJob: () => { analyticCalls++; return []; },
      instantiateVolumeKernel: async bytes => { nanoInitializations++; kernelBytes = bytes; return {}; },
      createVolumeKernel: x => x, setGeometryCore: () => {}, executeVolumeJob: () => { volumeCalls++; return outputs; },
      // No helper workers in Node: volume jobs mesh in the worker itself.
      createChunkHelpers: () => null, executeVolumeJobAsync: async () => { throw new Error('No helpers were created.'); },
    });
    const moduleBytes = minimalWasm.slice().buffer;
    await scope.onmessage({ data: { type: 'init', bytes: moduleBytes } });
    await scope.onmessage({ data: { type: 'mesh', id: 1, job: job(false) } });
    assert.equal(analyticCalls, 1); assert.equal(nanoInitializations, 0);
    const volumeJob = job(true);
    await scope.onmessage({ data: { type: 'mesh', id: 2, job: volumeJob } });
    await scope.onmessage({ data: { type: 'mesh', id: 3, job: volumeJob } });
    const deformed = job(false); deformed.objects[0].deformation = [{ id: 'field', kind: 'field' }];
    await scope.onmessage({ data: { type: 'mesh', id: 4, job: deformed } });
    assert.equal(nanoInitializations, 1); assert.equal(volumeCalls, 3); assert.equal(kernelBytes, moduleBytes);
    const result = messages.find(item => item.message.id === 2);
    assert.equal(result.message.type, 'result');
    assert.deepEqual(result.transfer, [vertices.buffer, grid.buffer]);
  } finally { globalThis.self = original; }
});

test('a job naming sources the page sent before finds the same arrays, and a grid the page sent is not sent back', async () => {
  const original = globalThis.self, messages = [];
  const scope = { onmessage: null, postMessage: (message, transfer) => messages.push({ message, transfer }) };
  globalThis.self = scope;
  const received = [];
  try {
    await moduleWithImports('sdf-worker', {
      createSourceKeeper, allocationsRefused, ranOutOfMemory,
      needsVolumeCPU,
      executeSDFJob: () => [], instantiateVolumeKernel: async () => ({}), createVolumeKernel: x => x, setGeometryCore: () => {},
      executeVolumeJob: (wasm, kernel, data) => {
        const source = data.objects[0].volume.source;
        received.push(source);
        return [{ id: 'model', vertices: new Float32Array(6), index: null, limited: false, volume: { source: { key: source.key, grid: source.grid }, metrics: {}, appliedModifiers: [] } }];
      },
      createChunkHelpers: () => null, executeVolumeJobAsync: async () => { throw new Error('No helpers were created.'); },
    });
    await scope.onmessage({ data: { type: 'init', bytes: minimalWasm.slice().buffer } });
    const positions = new Float32Array(9).fill(1), grid = new Uint8Array(16).fill(2);
    const volume = source => ({ objects: [{ id: 'model', volume: { settings: {}, fields: [], source } }], settings: {}, indexed: true });
    // The page sends the source once, with its tokens; then names it.
    await scope.onmessage({ data: { type: 'mesh', id: 1, job: volume({ key: 'k', positions, grid, tokens: { positions: 'p', grid: 'g' } }) } });
    await scope.onmessage({ data: { type: 'mesh', id: 2, job: volume({ key: 'k', tokens: { positions: 'p', grid: 'g' } }) } });
    assert.equal(received[1].positions, received[0].positions, 'the same triangles');
    assert.equal(received[1].grid, received[0].grid, 'the same grid');
    for (const id of [1, 2]) {
      const { message, transfer } = messages.find(item => item.message.id === id);
      assert.equal(message.type, 'result');
      assert.equal(message.buffers[0].volume.source.grid, undefined, 'the page has the grid already');
      assert(!transfer.includes(grid.buffer), 'and it is not transferred away');
    }
    // Told to drop it, the worker no longer has it: a job naming it fails rather than guessing.
    await scope.onmessage({ data: { type: 'mesh', id: 3, job: volume({ key: 'k', tokens: { positions: 'p', grid: 'g' } }), drop: ['p', 'g'] } });
    assert.match(messages.find(item => item.message.id === 3).message.error, /no longer holds/);
  } finally { globalThis.self = original; }
});

test('a trapped job leaves the worker on fresh module instances with empty caches', async () => {
  const original = globalThis.self, messages = [];
  const scope = { onmessage: null, postMessage: message => messages.push(message) };
  globalThis.self = scope;
  const seen = [], cores = [];
  let nanoInitializations = 0, cleared = 0, failure = null;
  try {
    await moduleWithImports('sdf-worker', {
      createSourceKeeper, allocationsRefused, ranOutOfMemory,
      needsVolumeCPU,
      executeSDFJob: wasm => { seen.push(wasm); if (failure) { const error = failure; failure = null; throw error; } return []; },
      instantiateVolumeKernel: async () => { nanoInitializations++; return {}; },
      createVolumeKernel: x => x, setGeometryCore: wasm => cores.push(wasm), executeVolumeJob: () => [],
      createChunkHelpers: () => null, executeVolumeJobAsync: async () => [], clearVolumeCaches: () => { cleared++; },
    });
    await scope.onmessage({ data: { type: 'init', bytes: readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)).buffer } });
    await scope.onmessage({ data: { type: 'mesh', id: 1, job: job(true) } });
    // An ordinary refusal keeps the instance and its warm caches.
    failure = new Error('Lower SDF detail');
    await scope.onmessage({ data: { type: 'mesh', id: 2, job: job(false) } });
    await scope.onmessage({ data: { type: 'mesh', id: 3, job: job(false) } });
    assert.equal(seen.length, 2); assert.equal(seen[1], seen[0]); assert.equal(cleared, 0);
    // A trap (a Rust panic) replaces it, and the next job runs normally.
    failure = new WebAssembly.RuntimeError('unreachable');
    await scope.onmessage({ data: { type: 'mesh', id: 4, job: job(false) } });
    await scope.onmessage({ data: { type: 'mesh', id: 5, job: job(false) } });
    assert.equal(seen[2], seen[0]); assert.notEqual(seen[3], seen[2]); assert.equal(cores.at(-1), seen[3]); assert.equal(cleared, 1);
    assert(seen[3].memory instanceof WebAssembly.Memory);
    await scope.onmessage({ data: { type: 'mesh', id: 6, job: job(true) } });
    assert.equal(nanoInitializations, 2, 'the volume kernel is rebuilt too');
    assert.deepEqual(messages.filter(m => m.type !== 'ready').map(m => [m.id, m.type]),
      [[1, 'result'], [2, 'error'], [3, 'result'], [4, 'error'], [5, 'result'], [6, 'result']]);
  } finally { globalThis.self = original; }
});

// After its module stops the worker goes on with a fresh instance of it, as above. Where the browser has no room for
// one, the worker answered nothing: the fresh instance was made outside any try of its own, before the answer was
// sent, so the job waited until it was cancelled, and every job behind it with it. Now the answer still goes, with no
// id, as that of a worker that cannot go on: its queue then fails the jobs that wait, puts the worker away and starts
// another for the next job (the test of that is in scripts/out-of-memory-words.test.mjs, with the real worker). It
// says that memory ran out where the browser had no room for the fresh instance, whatever had stopped the module,
// and that by the rule (src/worker-stop.ts noRoom: the failure's kind and words together).
// (The worker's own code runs here; the job's work is a stand-in that fails as is said of each case, and the browser's
// refusal a stand-in that throws what is said.)
// (Wrong cures run against this in a scratch copy, each failing it: the fresh instance's failure passed over and the
// job answered under its own id by a worker that stays; memory said to have run out whatever kept the fresh instance
// from being made, or told by that failure's words alone, or by its kind alone; nothing said of memory; and every
// stop answered with no id, a fresh instance made or not.)
test('a worker with no room for a fresh instance after its module stopped still answers, as one that cannot go on, and says that memory ran out', async () => {
  const original = globalThis.self, Instance = WebAssembly.Instance, messages = [], seen = {};
  const scope = { onmessage: null, postMessage: message => messages.push(message) };
  const NO_ROOM = 'WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance';
  let failure = null, refusal = null;
  globalThis.self = scope;
  WebAssembly.Instance = function (...given) { if (refusal) throw refusal(); return new Instance(...given); };
  try {
    await moduleWithImports('sdf-worker', {
      createSourceKeeper, allocationsRefused, ranOutOfMemory, noRoom, needsVolumeCPU,
      executeSDFJob: () => { if (failure) throw failure(); return []; },
      instantiateVolumeKernel: async () => ({}), createVolumeKernel: x => x, setGeometryCore() {}, executeVolumeJob: () => [],
      createChunkHelpers: () => null, executeVolumeJobAsync: async () => [], clearVolumeCaches() {},
    });
    await scope.onmessage({ data: { type: 'init', bytes: readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)).buffer } });
    const stop = () => new WebAssembly.RuntimeError('unreachable');
    let id = 0;
    for (const [name, fails, refuses] of [
      ['its module stopped, a fresh one made', stop, null],
      ['its module stopped, no room for a fresh one', stop, () => new RangeError(NO_ROOM)],
      ['its module stopped, the browser\'s words in another kind of failure', stop, () => new Error(NO_ROOM)],
      ['its module stopped, a RangeError not for want of memory', stop, () => new RangeError('Maximum call stack size exceeded')],
      ['a failure that is no stop, while there is no room', () => new Error('Lower SDF detail'), () => new RangeError(NO_ROOM)],
      ['a job done, while there is no room', null, () => new RangeError(NO_ROOM)],
    ]) {
      failure = fails; refusal = refuses;
      const before = messages.length;
      // (A failure that comes out of the worker's own code is left as the browser leaves it: unanswered.)
      await Promise.resolve(scope.onmessage({ data: { type: 'mesh', id: ++id, job: job(false) } })).catch(() => {});
      const answer = messages[before];
      seen[name] = !answer ? 'no answer' : answer.type !== 'error' ? answer.type : `${answer.error} [id: ${answer.id === null ? 'none' : answer.id === id ? 'its own' : answer.id}] [memory: ${answer.memory}]`;
    }
    assert.deepEqual(seen, {
      'its module stopped, a fresh one made': 'unreachable [id: its own] [memory: undefined]',
      'its module stopped, no room for a fresh one': 'unreachable [id: none] [memory: true]',
      'its module stopped, the browser\'s words in another kind of failure': 'unreachable [id: none] [memory: undefined]',
      'its module stopped, a RangeError not for want of memory': 'unreachable [id: none] [memory: undefined]',
      'a failure that is no stop, while there is no room': 'Lower SDF detail [id: its own] [memory: undefined]',
      'a job done, while there is no room': 'result',
    });
  } finally { WebAssembly.Instance = Instance; globalThis.self = original; }
});

test('unsupported workers report the volume compatibility fallback once', async () => {
  const { runner, warnings } = await clientHarness(true);
  try {
    await runner.run(job(true), 'shape');
    await runner.run(job(true), 'shape');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /workers are unavailable.*may pause the interface/i);
  } finally { runner.dispose(); }
});

test('cancellation during compatibility reactor initialization skips CPU evaluation', async () => {
  const initializing = deferred(), initialized = deferred();
  let evaluations = 0;
  const { runner } = await clientHarness(true, {
    instantiateVolumeKernel: async () => { initializing.resolve(); return initialized.promise; },
    executeVolumeJob: () => { evaluations++; return []; },
  });
  try {
    const pending = runner.run(job(true), 'shape');
    await initializing.promise; runner.cancel('shape'); initialized.resolve({});
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(evaluations, 0);
  } finally { initialized.resolve({}); runner.dispose(); }
});

test('client replacement reuses the queue while explicit cancellation still stops it', async () => {
  let cancellations = 0;
  const requests = [];
  const primary = {
    run() { const request = deferred(); requests.push(request); return request.promise; },
    cancel() { cancellations++; }, dispose() {},
  };
  const { runner } = await clientHarness(false, { createSDFWorkerQueue: () => primary });
  try {
    const first = runner.run(job(false), 'shape');
    const stale = assert.rejects(first, { name: 'AbortError' });
    const second = runner.run(job(false), 'shape');
    assert.equal(cancellations, 0, 'replacement must reach the warm queue without cancelling it');
    requests[0].resolve([{ id: 'stale' }]); await stale;
    requests[1].resolve([{ id: 'latest' }]);
    assert.deepEqual(await second, [{ id: 'latest' }]);
    runner.cancel('shape'); assert.equal(cancellations, 1);
  } finally { runner.dispose(); }
});

test('completed and cancelled group identities do not accumulate client bookkeeping', async () => {
  const maps = [];
  class TrackedMap extends Map { constructor(...args) { super(...args); maps.push(this); } }
  const { runner } = await clientHarness(false, { Map: TrackedMap });
  try {
    for (let i = 0; i < 500; i++) { await runner.run(job(false), `revision:${i}:group`); runner.cancel(`deleted:${i}`); }
    assert.equal(maps.reduce((n, map) => n + map.size, 0), 0, 'settled/cancelled keys must be released before disposal');
  } finally { runner.dispose(); }
});

test('compatible runner releases settled identities and rejects late cancelled fallback results after key reuse', async () => {
  const maps = [];
  class TrackedMap extends Map { constructor(...args) { super(...args); maps.push(this); } }
  const { compatibleSDFRunner: create } = await moduleWithImports('sdf-compatible-runner', { Map: TrackedMap });
  const primary = { async run() { return []; }, cancel() {} };
  const runner = create(primary, async () => [], () => {});
  for (let i = 0; i < 500; i++) { await runner.run(job(false), `group:${i}`); runner.cancel(`gone:${i}`); }
  assert.equal(maps.reduce((n, map) => n + map.size, 0), 0); runner.dispose();
  const old = deferred(); let started;
  const began = new Promise(resolve => { started = resolve; });
  const fallback = create({ async run() { throw Object.assign(Error('blocked'), { workerUnavailable: true }); } }, async data => {
    if (data.old) { started(); return old.promise; } return [];
  }, () => {});
  const pending = fallback.run({ ...job(false), old: true }, 'same');
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await began; fallback.cancel('same'); await fallback.run(job(false), 'same');
  old.resolve([]); await rejected; fallback.dispose();
});

test('worker request decoding failure reports a fatal transport error instead of hanging', async () => {
  const replies = [], scope = { postMessage: value => replies.push(value) };
  await moduleWithImports('sdf-worker', { self: scope, createSourceKeeper, allocationsRefused, ranOutOfMemory });
  scope.onmessageerror?.();
  assert.deepEqual(replies, [{ type: 'error', id: null, error: 'Unable to decode SDF worker request' }]);
});

test('obsolete startup failure cannot disable a healthy replacement worker', async () => {
  const old = deferred(); let primaryCalls = 0, fallbackCalls = 0;
  const runner = compatibleSDFRunner({ run() { return ++primaryCalls === 1 ? old.promise : Promise.resolve([]); }, cancel() {} }, async () => { fallbackCalls++; return []; }, () => {});
  const pending = runner.run(job(false), 'same'); const rejected = assert.rejects(pending, { name: 'AbortError' });
  runner.cancel('same'); await runner.run(job(false), 'same');
  old.reject(Object.assign(Error('obsolete blocked startup'), { workerUnavailable: true })); await rejected;
  await runner.run(job(false), 'same');
  assert.equal(primaryCalls, 3); assert.equal(fallbackCalls, 0); runner.dispose();
});

const fallbackNotice = 'Background workers are unavailable. CPU geometry processing may pause the interface in this viewer.';
test('analytic fallback reports the shared notice once across retries and mixed geometry jobs', async () => {
  let attempts = 0;
  const { runner, warnings } = await clientHarness(true, { executeSDFJob: () => {
    if (++attempts === 1) throw Error('analytic failure'); return [];
  } });
  try {
    await assert.rejects(runner.run(job(false), 'shape'), /analytic failure/);
    await runner.run(job(false), 'shape');
    await runner.run(job(true), 'volume');
    await runner.run(job(false), 'shape');
    assert.deepEqual(warnings, [fallbackNotice]);
  } finally { runner.dispose(); }
});

test('successful worker jobs never emit the fallback notice', async () => {
  const { runner, warnings } = await clientHarness();
  try {
    await runner.run(job(false), 'shape');
    await runner.run(job(true), 'volume');
    assert.deepEqual(warnings, []);
  } finally { runner.dispose(); }
});

for (const action of ['cancel', 'dispose']) test(`${action} before fallback starts emits no notice or CPU work`, async () => {
  let builds = 0; const { runner, warnings } = await clientHarness(true, { executeSDFJob: () => { builds++; return []; } });
  const waiting = runner.run(job(false), 'shape'); const rejected = assert.rejects(waiting, { name: 'AbortError' });
  if (action === 'cancel') runner.cancel('shape'); else runner.dispose();
  await rejected; assert.deepEqual(warnings, []); assert.equal(builds, 0); runner.dispose();
});

test('a crashed ready worker is replaced successfully without a fallback notice', async () => {
  const { createSDFWorkerQueue } = await load('sdf-worker-queue'); let created = 0, terminated = 0;
  class Worker {
    constructor() { this.id = ++created; }
    postMessage(message) {
      queueMicrotask(() => {
        if (message.type === 'init') this.onmessage({ data: { type: 'ready' } });
        else if (this.id === 1) this.onerror({ message: 'ready worker crashed', preventDefault() {} });
        else this.onmessage({ data: { type: 'result', id: message.id, buffers: [] } });
      });
    }
    terminate() { terminated++; }
  }
  const { runner, warnings } = await clientHarness(false, { createSDFWorkerQueue: (bytes, _factory, done) => createSDFWorkerQueue(bytes, () => new Worker(), done) });
  try {
    await assert.rejects(runner.run(job(false), 'shape'), /ready worker crashed/);
    await runner.run(job(false), 'shape'); assert.equal(created, 2); assert.deepEqual(warnings, []);
  } finally { runner.dispose(); }
  assert.equal(terminated, 2);
});

// The browser without room for the worker's module as the worker starts: the worker says so (src/worker-stop.ts), and
// that is not a browser without workers. Taken for one, the page did the mesher's work itself from then on, for which
// it makes its own copy of the module: with no room for that either, the failure was kept, and every later job failed
// with it until the page was loaded again, though room had come back. Now its job fails as out of memory, and the next
// job starts another worker. A start that failed otherwise is taken as before, also one whose words only speak of
// memory: the page does the work itself, and says so once. And a worker that had started, and then could not read
// what it was sent, fails its jobs in its own words as before, and the next job starts another.
// (The worker is a stand-in that answers its start as the real one answers a module the browser has no room for; and
// while there is no room, the page's own copy is refused as the browser refuses it. In a test browser filled until it
// refused another module's memory, the real worker answered so, and before this change Export STL then failed until
// the page was loaded again.)
// (Wrong cures run against this in a scratch copy, each failing it: a worker that could not start never taken for a
// browser without workers, which fails the two other starts; the worker's word dropped at its start, the start taken
// as before with the word handed on, and the queue as it was with the page forgetting the copy of the module it could
// not make, each of which fails the start without room; a start told by words that speak of memory, which fails the
// start that only speaks of it; and a worker that said memory ran out held to be no browser without workers also once
// it had started, any other failure then being one, which fails the request it could not read.)
test('a worker for whose module the browser had no room is not taken for a browser without workers: its job fails as out of memory, and with room again the next job starts another', async () => {
  const { createSDFWorkerQueue } = await load('sdf-worker-queue'), { outOfMemory } = await load('worker-stop');
  const NO_ROOM = 'WebAssembly.instantiate(): Out of memory: Cannot allocate Wasm memory for new instance', UNREAD = 'Unable to decode SDF worker request', seen = {};
  const instantiate = WebAssembly.instantiate, room = { none: false };
  WebAssembly.instantiate = function (...given) { return room.none ? Promise.reject(new RangeError(NO_ROOM)) : instantiate.apply(this, given); };
  try {
    // (`start`, `later`: what the first worker answers to its start, and to a job, where not as a sound one does.)
    for (const [name, { start, later }, none] of [['no room for its module', { start: { type: 'error', id: null, error: NO_ROOM, memory: true } }, true],
      ['a start that failed in words that speak of memory', { start: { type: 'error', id: null, error: NO_ROOM } }, false],
      ['a start that failed otherwise', { start: { type: 'error', id: null, error: 'The worker could not start' } }, false],
      ['started, then a request it could not read', { later: { type: 'error', id: null, error: UNREAD } }, false]]) {
      let created = 0, built = 0;
      class Worker {
        constructor() { this.id = ++created; }
        postMessage(message) {
          queueMicrotask(() => {
            if (message.type === 'init') this.onmessage({ data: this.id === 1 && start ? start : { type: 'ready' } });
            else this.onmessage({ data: this.id === 1 && later ? later : { type: 'result', id: message.id, buffers: [] } });
          });
        }
        terminate() {}
      }
      const { runner, warnings } = await clientHarness(false, { createSDFWorkerQueue: (bytes, _factory, done) => createSDFWorkerQueue(bytes, () => new Worker(), done), executeSDFJob: () => { built++; return []; } });
      try {
        room.none = none;
        const first = await runner.run(job(false), 'shape').then(() => 'done', failure => `${failure.message} [out of memory: ${outOfMemory(failure)}]`);
        room.none = false;
        const second = await runner.run(job(false), 'shape').then(() => 'done', failure => failure.message);
        seen[name] = { first, 'then, with room': second, workers: created, 'jobs done on the page': built, 'said to be without workers': warnings.length };
      } finally { room.none = false; runner.dispose(); }
    }
  } finally { WebAssembly.instantiate = instantiate; }
  const onThePage = { first: 'done', 'then, with room': 'done', workers: 1, 'jobs done on the page': 2, 'said to be without workers': 1 };
  assert.deepEqual(seen, {
    'no room for its module': { first: `${NO_ROOM} [out of memory: true]`, 'then, with room': 'done', workers: 2, 'jobs done on the page': 0, 'said to be without workers': 0 },
    'a start that failed in words that speak of memory': onThePage, 'a start that failed otherwise': onThePage,
    'started, then a request it could not read': { first: `${UNREAD} [out of memory: false]`, 'then, with room': 'done', workers: 2, 'jobs done on the page': 0, 'said to be without workers': 0 },
  });
});

// Each new worker is sent a copy of the module's bytes (begin, in src/sdf-worker-queue.ts). The copy was made after the
// worker, outside any try: where the browser had no room for it, the first job failed in the browser's words, and the
// worker stayed, never started and never ready, with every later job waiting behind it for ever. (Older than the change
// above, which leans on it more: while memory is short the queue now starts a worker for every job, where it had gone
// to the page's own thread after the first.) Now the copy is made first, and without room for it no worker is started:
// the jobs that wait fail as out of memory, and the next job starts a worker. That is no browser without workers
// either. A copy that fails otherwise is a start that failed, like any other: the page does the work itself.
// (The module's bytes are a stand-in whose copy fails once, with what is said of each case.)
// (Wrong cures run against this in a scratch copy, each failing it: the copy's failure taken for a browser without
// workers whatever it was, which fails the copy without room; never taken for one, which fails the two other copies;
// and told by its words, not by the rule, which fails the browser's words in another kind of failure.)
test('without room for the copy of the module that a new worker is sent, the job fails as out of memory and the next job starts a worker: no job waits for ever', async () => {
  const { createSDFWorkerQueue } = await load('sdf-worker-queue'), { outOfMemory } = await load('worker-stop'), seen = {};
  for (const [name, refusal] of [['no room for the copy', () => new RangeError('Array buffer allocation failed')],
    ['the browser\'s words in another kind of failure', () => new Error('Array buffer allocation failed')],
    ['a copy that fails otherwise', () => new TypeError('Cannot perform %TypedArray%.prototype.slice on a detached ArrayBuffer')]]) {
    let created = 0, alive = 0, built = 0, refuse = 1;
    class Worker {
      constructor() { created++; alive++; }
      postMessage(message) { queueMicrotask(() => { if (!this.gone) this.onmessage({ data: message.type === 'init' ? { type: 'ready' } : { type: 'result', id: message.id, buffers: [] } }); }); }
      terminate() { if (!this.gone) alive--; this.gone = true; }
    }
    const bytes = Uint8Array.from(minimalWasm);
    bytes.slice = function (...given) { if (refuse-- > 0) throw refusal(); return Uint8Array.prototype.slice.apply(this, given); };
    const { runner, warnings } = await clientHarness(false, { createSDFWorkerQueue: (_bytes, _factory, done) => createSDFWorkerQueue(bytes, () => new Worker(), done), executeSDFJob: () => { built++; return []; } });
    // (A job with no answer in a quarter of a second waits for ever.)
    const answer = promise => Promise.race([promise.then(() => 'done', failure => `${failure.message} [out of memory: ${outOfMemory(failure)}]`), new Promise(resolve => setTimeout(() => resolve('no answer'), 250))]);
    try {
      // (Each under a key of its own: a job that waited behind the first would not be answered by being asked again.)
      const first = await answer(runner.run(job(false), 'first')), second = await answer(runner.run(job(false), 'second')), third = await answer(runner.run(job(false), 'third'));
      seen[name] = { first, second, third, 'workers started': created, 'left alive': alive, 'jobs done on the page': built, 'said to be without workers': warnings.length };
    } finally { runner.dispose(); }
  }
  const onThePage = { first: 'done', second: 'done', third: 'done', 'workers started': 0, 'left alive': 0, 'jobs done on the page': 3, 'said to be without workers': 1 };
  assert.deepEqual(seen, {
    'no room for the copy': { first: 'Array buffer allocation failed [out of memory: true]', second: 'done', third: 'done', 'workers started': 1, 'left alive': 1, 'jobs done on the page': 0, 'said to be without workers': 0 },
    'the browser\'s words in another kind of failure': onThePage, 'a copy that fails otherwise': onThePage,
  });
});

// In a browser without workers the page does the mesher's work itself, and makes its own copy of the module with the
// first job (src/sdf-worker-client.ts). Where the browser had no room for that copy, the failure was kept in the
// copy's place, and every later job failed with it until the page was loaded again, though room had come back. Now
// the page forgets a copy it could not make, as it does the volume kernel's, and the next job tries again. A copy it
// made is kept as before, also across a job that fails in its own words.
// (Reached where the mesher's worker cannot start, for a reason other than memory or with nothing said of memory,
// while the browser has no room for the page's copy either.)
// (Wrong cures run against this in a scratch copy, each failing it: a fresh copy made for every job, and the copy
// forgotten after any failed job, which fail the count of copies asked for; and the failure swallowed where the copy
// is forgotten, which fails the jobs without room.)
test('the page forgets a copy of the module that it could not make, and the next job tries again; a copy it made is kept', async () => {
  const { outOfMemory } = await load('worker-stop'), NO_ROOM = 'WebAssembly.instantiate(): Out of memory: Cannot allocate Wasm memory for new instance';
  const instantiate = WebAssembly.instantiate, room = { none: false };
  let asked = 0, fails = null;
  WebAssembly.instantiate = function (...given) { asked++; return room.none ? Promise.reject(new RangeError(NO_ROOM)) : instantiate.apply(this, given); };
  // (No worker can be started: every job is the page's own.)
  const { runner, warnings } = await clientHarness(true, { executeSDFJob: () => { if (fails) { const failure = fails; fails = null; throw failure; } return []; } });
  const answer = promise => promise.then(() => 'done', failure => `${failure.message} [out of memory: ${outOfMemory(failure)}]`);
  try {
    room.none = true;
    const first = await answer(runner.run(job(false), 'shape')), still = await answer(runner.run(job(false), 'shape'));
    room.none = false;
    const second = await answer(runner.run(job(false), 'shape'));
    fails = new Error('Lower SDF detail');
    const third = await answer(runner.run(job(false), 'shape')), fourth = await answer(runner.run(job(false), 'shape'));
    assert.deepEqual({ 'no room': first, 'still none': still, 'with room again': second, 'a job that fails in its own words': third, 'the job after it': fourth, 'copies asked for': asked, 'said to be without workers': warnings.length },
      { 'no room': `${NO_ROOM} [out of memory: true]`, 'still none': `${NO_ROOM} [out of memory: true]`, 'with room again': 'done', 'a job that fails in its own words': 'Lower SDF detail [out of memory: false]', 'the job after it': 'done',
        'copies asked for': 3, 'said to be without workers': 1 });
  } finally { WebAssembly.instantiate = instantiate; runner.dispose(); }
});

test('a mesh job asking for another helper count replaces the helpers before it runs; the same count keeps them', async () => {
  const original = globalThis.self, messages = [];
  const scope = { onmessage: null, postMessage: message => messages.push(message) };
  globalThis.self = scope;
  const started = [], closed = [], used = [];
  try {
    await moduleWithImports('sdf-worker', {
      createSourceKeeper, allocationsRefused, ranOutOfMemory,
      needsVolumeCPU, executeSDFJob: () => [], instantiateVolumeKernel: async () => ({}), createVolumeKernel: x => x,
      setGeometryCore: () => {}, executeVolumeJob: () => [], executeVolumeJobAsync: async () => [], clearVolumeCaches: () => {},
      createChunkHelpers: (module, nano, allowance, choice) => {
        const pool = { choice, count: (choice ?? 2) + 1, close: () => closed.push(pool) };
        started.push(pool); return pool;
      },
      executeSDFJobSpread: async (wasm, job, helpers) => { used.push(helpers); return []; },
    });
    await scope.onmessage({ data: { type: 'init', bytes: readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)).buffer } });
    // Auto (no count, or null), then 5 twice, then Auto again.
    for (const [id, helpers] of [[1, undefined], [2, null], [3, 5], [4, 5], [5, null]]) await scope.onmessage({ data: { type: 'mesh', id, job: job(false), helpers } });
    assert.deepEqual(started.map(pool => pool.choice), [null, 5, null]);
    assert.deepEqual(closed, started.slice(0, 2), 'each replaced pool is closed');
    assert.deepEqual(used, [started[0], started[0], started[1], started[1], started[2]]);
    assert(messages.every(message => message.type !== 'error'), JSON.stringify(messages.filter(message => message.type === 'error')));
  } finally { globalThis.self = original; }
});
