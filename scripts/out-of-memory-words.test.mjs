import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { ball, bytesWithCeiling, meshHelperOnThisThread, mesherOnThisThread, moduleWithCeiling, workerOnThisThread } from './memory-kit.mjs';
import { coarse, converted, sphere } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { exportedOnPage, injected } from './export-page-kit.mjs';

// What Export STL, Import and Repair say when memory runs out, and how they are told that it did (the owner's answer
// of 23 December). The two panels have said the page's sentence since their own change, each from its own worker
// (scripts/out-of-memory.test.mjs, scripts/worker-clients.test.mjs). The three commands, and a panel while it opens,
// work through two workers shared with other commands: the page's mesh helper (src/mesh-worker.ts: it reads a file,
// repairs a mesh and writes Export STL's file) and the mesher's worker (src/sdf-worker.ts). Both answered a failure in
// its words alone, and the failure's kind was lost on the way, so that the page could not tell a lack of memory:
// "Unable to export: unreachable", "Unable to repair: unreachable · Original mesh preserved", "Mesh Master stopped:
// unreachable".
// - Each of the two workers now asks the one rule the panels' workers ask (src/worker-stop.ts ranOutOfMemory): a buffer
//   the module could not make, the browser without room, or the module refused an allocation while it answered,
//   whatever it said. It goes on answering in its own words, since To SDF, Bake SDF, Slice and the display show them
//   as they are, and says beside them that memory ran out (`memory`); its client hands that on with the failure, and
//   the page's rule knows it (outOfMemory).
// - A limit of a module's own (the repair's two million triangles) asks for nothing, and keeps its words.
// The modules here are the page's own code with less room (memory-kit.mjs), and the workers the real ones, on this
// thread. Where the browser itself has no room (for a buffer in the helper, for the helper's module as it starts) a
// stand-in throws what the browser throws: Node was not brought to refuse either.
const { getGeometryCore, setGeometryCore } = await load('geometry-core');
const stops = await load('worker-stop');
const { executeMeshTask } = await load('mesh-job');
const { createSDFWorkerQueue } = await load('sdf-worker-queue');
const SAID = 'Not enough memory for mesh processing. Lower output detail.';
// What the mesher says at a limit of its own, and when a reservation it tried was refused (src/sdf-layers.ts).
const MESHER_LIMIT = 'SDF sampling or triangle output limit exceeded, or the transform is degenerate. Lower SDF detail or check the transform.';
const NOT_CLOSED = 'Volume: Mesh must be closed and consistently wound: each edge needs two opposite faces.';

/** A ball of 20 × (detail + 1)² triangles, 25 mm in radius, with one triangle missing: a hole for Repair to fill. */
const open = detail => ball(detail, 25).slice(9);
/** `positions` as Export STL hands the mesh helper an SDF's surface, which the writer cleans in its module. */
const solid = positions => ({ positions, index: null, matrix: new THREE.Matrix4().toArray(), generated: true });
/** The real mesh helper on this thread, its module `module`: `ask(task)` gives its answer. */
async function helperWith(module) {
  const answers = [], scope = await workerOnThisThread('mesh-worker', message => answers.push(message));
  scope.onmessage({ data: { type: 'init', module } });
  let id = 0;
  return task => { scope.onmessage({ data: { id: ++id, task } }); return answers.at(-1); };
}
/** A worker's answer in a few words: what it did, or its words for a failure and whether it said memory ran out. */
const told = answer => answer.type === 'error' ? `${answer.error} [memory: ${answer.memory}]`
  : answer.report ? `repaired: ${answer.report.closed && answer.report.changed}` : Object.keys(answer).filter(key => key !== 'type' && key !== 'id').join();
/** What the task fails with done on the page, where nothing stands between: the words a helper answers with. */
const failsWith = task => { try { executeMeshTask(task); return null; } catch (error) { return error.message; } };

// (Sizes measured on the helper with these ceilings: at 16 MiB an open ball of 42,319 triangles is repaired and one of
// 74,419 stops the module; an SDF's surface of 42,320 triangles is written and one of 74,420 stops it. At 8 MiB an open
// ball of 204,019 is too large for a buffer in the module, which says so itself.)
test('the mesh helper out of memory answers in its own words and says beside them that memory ran out; it goes on, and answers any other failure as before', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    let ask = await helperWith(moduleWithCeiling(16));
    seen['repair, its module stopped'] = told(ask({ kind: 'repair', data: { positions: open(60) } }));
    seen['then fewer triangles'] = told(ask({ kind: 'repair', data: { positions: open(20) } }));
    seen['the file, its module stopped'] = told(ask({ kind: 'stl', surfaces: [solid(ball(60, 25))], memoryLimitMB: 1024 }));
    seen['then a smaller file'] = told(ask({ kind: 'stl', surfaces: [solid(ball(20, 25))], memoryLimitMB: 1024 }));
    // Not for want of memory: the task's own words, as they are thrown where nothing stands between, and no more.
    const incomplete = { kind: 'repair', data: { positions: new Float32Array(10) } }, damaged = () => ({ kind: 'import', bytes: new ArrayBuffer(10), format: 'stl' });
    // (A limit of the repair's own, which speaks of memory: 2,000,001 triangles, refused before any work.)
    const overBudget = { kind: 'repair', data: { positions: new Float32Array(2_000_001 * 9) } };
    for (const [name, task, same] of [['a mesh that is not whole', incomplete, incomplete], ['a damaged file', damaged(), damaged()], ['the repair\'s own limit', overBudget, overBudget]]) {
      const answer = ask(task), words = failsWith(same);
      seen[name] = [typeof words === 'string' && answer.error === words, 'memory' in answer, answer.type];
    }
    seen['the limit\'s words'] = /^Mesh repair takes up to 2,000,000 triangles within its memory budget; this mesh has 2,000,001\. Decimate it first \(Mesh Master\)\.$/.test(ask(overBudget).error);
    ask = await helperWith(moduleWithCeiling(8));
    seen['repair, no room for a buffer in its module'] = told(ask({ kind: 'repair', data: { positions: open(100) } }));
    seen['then fewer triangles, at 8 MiB'] = told(ask({ kind: 'repair', data: { positions: open(10) } }));
    assert.deepEqual(seen, {
      'repair, its module stopped': 'unreachable [memory: true]', 'then fewer triangles': 'repaired: true',
      'the file, its module stopped': 'unreachable [memory: true]', 'then a smaller file': 'stl',
      'a mesh that is not whole': [true, false, 'error'], 'a damaged file': [true, false, 'error'], 'the repair\'s own limit': [true, false, 'error'], 'the limit\'s words': true,
      'repair, no room for a buffer in its module': `${SAID} [memory: true]`, 'then fewer triangles, at 8 MiB': 'repaired: true',
    });
  } finally { setGeometryCore(kept); }
});

// The browser without room for a buffer in the helper (a file's triangles, a result's copy): the RangeError it throws
// then, thrown here by a stand-in for the task. The helper's own code answers.
test('the mesh helper tells the browser\'s lack of room for a buffer by the failure\'s kind and words together, not by either alone', async () => {
  const seen = {}, core = await load('geometry-core');
  for (const [name, failure] of [['no room for a buffer', new RangeError('Array buffer allocation failed')], ['the same words, another kind', new Error('Array buffer allocation failed')],
    ['the same kind, other words', new RangeError('Maximum call stack size exceeded')], ['the page\'s sentence', new Error(SAID)],
    ['words that speak of memory', new Error('Volume memory allocation failed. Lower detail or use a smaller mesh.')]]) {
    const answers = [], scope = { onmessage: null, postMessage: message => answers.push(message) }, previous = globalThis.self;
    globalThis.self = scope;
    try { await injected('mesh-worker', { executeMeshTask: () => { throw failure; }, setGeometryCore: core.setGeometryCore, allocationsRefused: core.allocationsRefused, ranOutOfMemory: stops.ranOutOfMemory }); }
    finally { globalThis.self = previous; }
    scope.onmessage({ data: { id: 1, task: { kind: 'import', bytes: new ArrayBuffer(0) } } });
    seen[name] = told(answers.at(-1));
  }
  assert.deepEqual(seen, { 'no room for a buffer': 'Array buffer allocation failed [memory: true]', 'the same words, another kind': 'Array buffer allocation failed [memory: undefined]',
    'the same kind, other words': 'Maximum call stack size exceeded [memory: undefined]', 'the page\'s sentence': `${SAID} [memory: true]`,
    'words that speak of memory': 'Volume memory allocation failed. Lower detail or use a smaller mesh. [memory: undefined]' });
});

test('the mesh helper\'s client hands the helper\'s word on with the failure: its own words still, and the page\'s rule knows it for out of memory', async () => {
  const kept = getGeometryCore();
  try {
    const { createMeshWorker } = await injected('mesh-worker-client', { MeshWorker: meshHelperOnThisThread(), executeMeshTask, workerFailure: stops.workerFailure });
    const helper = createMeshWorker(() => {}, moduleWithCeiling(16)), refused = promise => promise.then(() => null, failure => failure);
    const stopped = await refused(helper.repair({ positions: open(60) }));
    const fewer = await helper.repair({ positions: open(20) });
    const other = await refused(helper.repair({ positions: new Float32Array(10) }));
    helper.dispose();
    assert.deepEqual([[stopped?.message, stopped?.name, stops.outOfMemory(stopped)], [fewer.report.closed, fewer.data.positions.length / 9], [other?.message, stops.outOfMemory(other)]],
      [['unreachable', 'Error', true], [true, 8820], ['Mesh repair requires complete XYZ triangles.', false]]);
  } finally { setGeometryCore(kept); }
});

/** The mesher's real worker on this thread, its modules made from the page's code with `mebibytes` of room (none
 * given: as built), behind its own queue as the page runs it. `answers`: its answers to failed jobs, each in a few
 * words; `failures`: what the queue then handed the page, its words and whether the page's rule knows it for out of
 * memory. */
function mesherWith(mebibytes) {
  const posted = [], failures = [];
  const Mesher = mesherOnThisThread(message => posted.push(message));
  const queue = createSDFWorkerQueue(bytesWithCeiling(mebibytes), () => new Mesher(), () => {});
  const runner = { ...queue, run: (job, key, progress) => queue.run(job, key, progress).catch(failure => { failures.push([failure.message, stops.outOfMemory(failure)]); throw failure; }) };
  return { runner, answers: () => posted.splice(0).filter(message => message.type === 'error').map(told), failures: () => failures.splice(0) };
}
/** A plain SDF ball 50 mm in radius, and a converted mesh (To SDF) 40 mm in radius. */
const plainBall = () => enlarged([sphere(0, 'Ball', 1.25)], 40), convertedBall = () => enlarged([coarse('Volume', false)], 40);

// (Measured on the mesher's worker with these ceilings: at 16 MiB the ball is meshed for export at Detail 1 and not at
// Detail 2, where a reservation the mesher tried was refused, which it says in the words of its own limit; as built it
// is meshed at 4, 8 and 16. The converted mesh is exported with 128 MiB and stops the volume kernel's module, a copy
// of its own, with 64 MiB.)
test('the mesher\'s worker out of memory answers in its own words and says beside them that memory ran out, for its own module and for the volume kernel\'s; it goes on, and answers any other failure as before', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    let mesher = mesherWith(16);
    seen['a ball, a reservation refused'] = [(await exportedOnPage(plainBall(), [], { resolution: 2, runner: mesher.runner })).file === undefined, mesher.answers(), mesher.failures()];
    seen['then less output detail'] = [(await exportedOnPage(plainBall(), [], { resolution: 1, runner: mesher.runner })).line, mesher.answers()];
    mesher.runner.dispose();
    mesher = mesherWith(64);
    seen['a converted mesh, the kernel\'s module stopped'] = [(await exportedOnPage(convertedBall(), [], { runner: mesher.runner })).file === undefined, mesher.answers(), mesher.failures()];
    mesher.runner.dispose();
    mesher = mesherWith();
    // (Not for want of memory: a mesh the kernel cannot read, in the kernel's words.)
    seen['a mesh that is not closed'] = [(await exportedOnPage(enlarged([converted('Volume')], 40), [], { runner: mesher.runner })).file === undefined, mesher.answers(), mesher.failures()];
    seen['the converted mesh, as built'] = (await exportedOnPage(convertedBall(), [], { runner: mesher.runner })).line;
    mesher.runner.dispose();
    assert.deepEqual(seen, {
      'a ball, a reservation refused': [true, [`${MESHER_LIMIT} [memory: true]`], [[MESHER_LIMIT, true]]],
      'then less output detail': ['Exported 1 mesh object(s) to esper.stl in millimetres', []],
      'a converted mesh, the kernel\'s module stopped': [true, ['unreachable [memory: true]'], [['unreachable', true]]],
      'a mesh that is not closed': [true, [`${NOT_CLOSED} [memory: undefined]`], [[NOT_CLOSED, false]]],
      'the converted mesh, as built': 'Exported 1 mesh object(s) to esper.stl in millimetres',
    });
  } finally { setGeometryCore(kept); }
});

// Export STL (src/main-files.ts): out of memory, the page's sentence, alone, wherever in its work the memory ran out.
// It was "Unable to export: " and whatever the failure said: "unreachable", the mesher's limit words, the browser's
// line of a helper that could not start ("Uncaught RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate
// Wasm memory for new instance"), or the sentence itself after "Unable to export: "; and after it any Cage left out.
// Now the sentence alone, as the panels say it (with a Cage left out too: the Cage is said beside what is written,
// once the scene fits). Any other failure reads as it did, word for word.
// The page's own Export STL is run (scripts/export-page-kit.mjs), with the real workers on this thread and the page's
// module given less room. (Measured with the helper given 16 MiB and the mesher as built: the ball's file is written at
// Detail 1, 45,076 triangles; at Detail 2 the helper's module stops as it cleans the file; at Detail 4 a buffer cannot
// be made in it.)
const { setCageGridMaker, clearCageGrids, cagesSettled } = await load('cage-volumes');
const { newCageMesh } = await load('cage-record');
const { cageForm } = await load('cage-forms');
const { applyObjectVisibility } = await load('object-visibility');
const EXPORTED = 'Exported 1 mesh object(s) to esper.stl in millimetres', LEFT_OUT = 'Cage 1 was left out: its form could not be made (This cell would fold over.)';
const NO_ROOM_FOR_A_MODULE = 'WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance';
const VOLUME_HELPERS = 'Volume memory allocation failed. Lower detail or use a smaller mesh.';
/** A mesher whose every job fails with `failure`. */
const failing = failure => ({ async run() { throw failure; }, cancel() {} });
/** The line and whether a file was written. */
const exportLine = async (objects, how) => { const { line, file } = await exportedOnPage(objects, [], how); return file ? `${line} [file]` : line; };
/** The ball, and beside it Cage 1, whose form could not be made (`run` is given both). */
async function withCageLeftOut(run) {
  clearCageGrids(); setCageGridMaker({ build: () => Promise.reject(new Error('This cell would fold over.')) });
  try {
    const objects = plainBall(), cage = newCageMesh(cageForm('box'), new THREE.MeshMatcapMaterial(), 'white');
    cage.userData.parentId = null; cage.name = 'Cage 1'; cage.position.x = 150; cage.updateMatrixWorld();
    objects.push(cage); applyObjectVisibility(objects);
    await cagesSettled([cage]);
    return await run(objects);
  } finally { setCageGridMaker(undefined); clearCageGrids(); }
}
/** While `run` runs, the browser has no room for a new module's memory (what it throws then) while `stopped.now`. */
async function withNoRoomForModules(run) {
  const Instance = WebAssembly.Instance, stopped = { now: false };
  WebAssembly.Instance = function (...given) { if (stopped.now) throw new RangeError(NO_ROOM_FOR_A_MODULE); return new Instance(...given); };
  try { return await run(stopped); } finally { WebAssembly.Instance = Instance; }
}

test('Export STL out of memory says the page\'s sentence, alone, wherever its work ran out; with less output detail the file is then written', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    // The mesher's worker: its own module, and the volume kernel's.
    let mesher = mesherWith(16);
    seen['the mesher, Detail 2'] = await exportLine(plainBall(), { resolution: 2, runner: mesher.runner });
    seen['the mesher, then Detail 1'] = await exportLine(plainBall(), { resolution: 1, runner: mesher.runner });
    await withCageLeftOut(async objects => {
      seen['the mesher, a Cage left out'] = await exportLine(objects, { resolution: 2, runner: mesher.runner });
      seen['the mesher, a Cage left out, then Detail 1'] = await exportLine(objects, { resolution: 1, runner: mesher.runner });
    });
    mesher.runner.dispose();
    mesher = mesherWith(64);
    seen['the volume kernel'] = await exportLine(convertedBall(), { runner: mesher.runner });
    mesher.runner.dispose();
    // The mesh helper, as it writes the file: its module stopped, and a buffer it could not make.
    const helper = meshHelperOnThisThread(), little = moduleWithCeiling(16);
    for (const resolution of [2, 4, 1]) { setGeometryCore(kept); seen[`the helper, Detail ${resolution}`] = await exportLine(plainBall(), { resolution, helper, module: little }); }
    // The browser without room for the helper's module as it starts, and with room again.
    await withNoRoomForModules(async stopped => {
      for (const now of [true, false]) {
        setGeometryCore(kept); stopped.now = now;
        seen[now ? 'no room for the helper\'s module' : 'with room again'] = await exportLine(plainBall(), { helper, module: moduleWithCeiling(64) });
      }
    });
    assert.deepEqual(seen, {
      'the mesher, Detail 2': SAID, 'the mesher, then Detail 1': `${EXPORTED} [file]`,
      'the mesher, a Cage left out': SAID, 'the mesher, a Cage left out, then Detail 1': `${EXPORTED} · ${LEFT_OUT} [file]`,
      'the volume kernel': SAID,
      'the helper, Detail 2': SAID, 'the helper, Detail 4': SAID, 'the helper, Detail 1': `${EXPORTED} [file]`,
      'no room for the helper\'s module': SAID, 'with room again': `${EXPORTED} [file]`,
    });
  } finally { setGeometryCore(kept); }
});

test('Export STL\'s other failures read as they did, word for word: a stop not for want of memory, a limit, words that only speak of memory, and a cancel', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    const mesher = mesherWith();
    seen['a mesh the kernel cannot read'] = await exportLine(enlarged([converted('Volume')], 40), { runner: mesher.runner });
    mesher.runner.dispose();
    for (const [name, failure] of [['a helper stopped, not for want of memory', stops.workerFailure({ error: 'unreachable' })],
      ['the mesher\'s own limit', stops.workerFailure({ error: MESHER_LIMIT })], ['words that speak of memory', new Error(VOLUME_HELPERS)],
      ['the browser\'s words in another kind of failure', new Error('Array buffer allocation failed')], ['a RangeError not for want of memory', new RangeError('Maximum call stack size exceeded')],
      ['a cancel', Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' })]]) seen[name] = await exportLine(plainBall(), { runner: failing(failure) });
    await withCageLeftOut(async objects => {
      seen['a stop with a Cage left out'] = await exportLine(objects, { runner: failing(stops.workerFailure({ error: 'unreachable' })) });
      seen['a cancel with a Cage left out'] = await exportLine(objects, { runner: failing(Object.assign(new Error('Stopped'), { name: 'AbortError', outOfMemory: true })) });
    });
    assert.deepEqual(seen, {
      'a mesh the kernel cannot read': `Unable to export: ${NOT_CLOSED}`,
      'a helper stopped, not for want of memory': 'Unable to export: unreachable', 'the mesher\'s own limit': `Unable to export: ${MESHER_LIMIT}`,
      'words that speak of memory': `Unable to export: ${VOLUME_HELPERS}`, 'the browser\'s words in another kind of failure': 'Unable to export: Array buffer allocation failed',
      'a RangeError not for want of memory': 'Unable to export: Maximum call stack size exceeded', 'a cancel': 'STL export cancelled',
      'a stop with a Cage left out': `Unable to export: unreachable · ${LEFT_OUT}`, 'a cancel with a Cage left out': 'STL export cancelled',
    });
  } finally { setGeometryCore(kept); }
});
