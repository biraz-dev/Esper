import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { load } from './load-typescript.mjs';
import { ball, bytesWithCeiling, meshHelperOnThisThread, mesherOnThisThread, moduleWithCeiling, workerOnThisThread } from './memory-kit.mjs';
import { coarse, converted, sphere } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { exportedOnPage, filesPart, injected, js } from './export-page-kit.mjs';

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
// Wrong cures run against these tests, each a small change to the sources in a scratch copy, with the tests of this
// file and of scripts/worker-clients.test.mjs that fail on it (every one fails at least one):
// - a worker saying of every failure that memory ran out: the mesh helper (the helper's three tests, Repair's other
//   failures, the renewed module) and the mesher's worker (its two tests, Export STL's other failures);
// - the workers' rule going by words that speak of memory (the helper's first two tests, Repair's other failures), and
//   the page's rule doing so (the three commands' other failures, and the panels' in worker-clients);
// - the helper asking the rule after a fresh module has taken the stopped one's place (the helper's tests, Export
//   STL's and Repair's, the renewed module, the panels');
// - the mesher's worker counting its own module only (its two tests, Export STL's, To SDF's); comparing a kernel
//   started for the job with what the kernel before it had been refused (its two tests); counting the kernel since it
//   was made, not since the job began (the kernel's count); saying that memory ran out of a job dropped because it was
//   asked to (the kernel's count);
// - a client dropping the worker's word, the helper's client (the client's test, Export STL's, Repair's, the panels')
//   or the mesher's queue (the mesher's first test, Export STL's); and the page's rule not knowing the word (those,
//   Import's, and the panels' openings with a Cage left out);
// - a worker answering in the page's sentence in place of its own words: the helper (its tests, To SDF's) and the
//   mesher's worker (its two tests, To SDF's);
// - Export STL keeping "Unable to export: " before the sentence, or saying a Cage left out after it (Export STL's);
// - what helps said also where the helper itself is gone (Repair's, Import's); Repair no longer saying that the mesh
//   is as it was (Repair's); a cage file told of triangles (Import's);
// - Export STL, Import or Repair asking the rule before it looks for a cancel (each one's other failures, by a cancel
//   that bears the word that memory ran out: Import's and Repair's tests first had none, and passed this);
// - the 3MF unpacking letting every RangeError go on as it is, or whatever uses the browser's words (the 3MF's);
// - a renewal of the module counted as a refusal, or the count beginning again with a renewed module (the renewed
//   module's);
// - To SDF asking the rule and saying Repair's words (To SDF's).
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

// (Sizes measured on the helper with these ceilings. With 16 MiB an open ball is repaired up to 42,319 triangles and
// stops the module from 44,179; an SDF's surface is written up to 64,980 triangles and stops it from 67,280, as far as
// 292,820 at least. With 8 MiB an open ball is repaired up to 13,519 triangles, stops the module from 19,219 to
// 165,619, and from 204,019 is too large for a buffer in the module, which says so itself. The sizes below stand
// well away from those edges, so that a change to what the helper needs has room before this test fails for no fault
// of its own: 74,419 and 8,819 triangles for Repair, 131,220 and 8,820 for the file, and for the buffer 292,819,
// whose 10 MiB are more than the module may hold at all.)
test('the mesh helper out of memory answers in its own words and says beside them that memory ran out; it goes on, and answers any other failure as before', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    let ask = await helperWith(moduleWithCeiling(16));
    seen['repair, its module stopped'] = told(ask({ kind: 'repair', data: { positions: open(60) } }));
    seen['then fewer triangles'] = told(ask({ kind: 'repair', data: { positions: open(20) } }));
    seen['the file, its module stopped'] = told(ask({ kind: 'stl', surfaces: [solid(ball(80, 25))], memoryLimitMB: 1024 }));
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
    seen['repair, no room for a buffer in its module'] = told(ask({ kind: 'repair', data: { positions: open(120) } }));
    seen['then fewer triangles, at 8 MiB'] = told(ask({ kind: 'repair', data: { positions: open(10) } }));
    // (That refusal left the module whole, and counted: a later failure not for want of memory is still not told as one.)
    seen['then a mesh that is not whole'] = told(ask(incomplete));
    assert.deepEqual(seen, {
      'repair, its module stopped': 'unreachable [memory: true]', 'then fewer triangles': 'repaired: true',
      'the file, its module stopped': 'unreachable [memory: true]', 'then a smaller file': 'stl',
      'a mesh that is not whole': [true, false, 'error'], 'a damaged file': [true, false, 'error'], 'the repair\'s own limit': [true, false, 'error'], 'the limit\'s words': true,
      'repair, no room for a buffer in its module': `${SAID} [memory: true]`, 'then fewer triangles, at 8 MiB': 'repaired: true',
      'then a mesh that is not whole': 'Mesh repair requires complete XYZ triangles. [memory: undefined]',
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
 * words (or as `form` puts it); `failures`: what the queue then handed the page, its words and whether the page's rule knows it for out of
 * memory; `workers`: how many workers the queue has started. */
function mesherWith(mebibytes) {
  const posted = [], failures = [];
  let workers = 0;
  const Mesher = mesherOnThisThread(message => posted.push(message));
  const queue = createSDFWorkerQueue(bytesWithCeiling(mebibytes), () => { workers++; return new Mesher(); }, () => {});
  const runner = { ...queue, run: (job, key, progress) => queue.run(job, key, progress).catch(failure => { failures.push([failure.message, stops.outOfMemory(failure)]); throw failure; }) };
  return { runner, answers: (form = told) => posted.splice(0).filter(message => message.type === 'error').map(form), failures: () => failures.splice(0), workers: () => workers };
}
/** A plain SDF ball 50 mm in radius, and a converted mesh (To SDF) 40 mm in radius. */
const plainBall = () => enlarged([sphere(0, 'Ball', 1.25)], 40), convertedBall = () => enlarged([coarse('Volume', false)], 40);

// (Measured on the mesher's worker with ceilings: the ball's export is refused up to 14.625 MiB at Detail 1 and
// written from 14.75, and at Detail 2 refused up to 29 MiB and written from 30. Refused: a reservation the mesher
// tried, which it says in the words of its own limit. So its ceiling here is 20 MiB, a third away from either edge:
// a change to what the mesher needs has room before these tests fail for no fault of its own. As built the ball is
// meshed at Detail 4, 8 and 16. The converted mesh stops the volume kernel's module, a copy of its own, with up to
// 88 MiB, and is exported from 96: the kernel has 64 MiB here.)
test('the mesher\'s worker out of memory answers in its own words and says beside them that memory ran out, for its own module and for the volume kernel\'s; it goes on, and answers any other failure as before', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    let mesher = mesherWith(20);
    seen['a ball, a reservation refused'] = [(await exportedOnPage(plainBall(), [], { resolution: 2, runner: mesher.runner })).file === undefined, mesher.answers(), mesher.failures()];
    seen['then less output detail'] = [(await exportedOnPage(plainBall(), [], { resolution: 1, runner: mesher.runner })).line, mesher.answers()];
    mesher.runner.dispose();
    mesher = mesherWith(64);
    seen['a converted mesh, the kernel\'s module stopped'] = [(await exportedOnPage(convertedBall(), [], { runner: mesher.runner })).file === undefined, mesher.answers(), mesher.failures()];
    // (The next job starts a kernel of its own, refused as often as the one before it: counted from where it began.)
    seen['and stopped again'] = [(await exportedOnPage(convertedBall(), [], { runner: mesher.runner })).file === undefined, mesher.answers(), mesher.failures()];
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
      'and stopped again': [true, ['unreachable [memory: true]'], [['unreachable', true]]],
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
// module given less room. (Measured with the mesher as built and the helper given a ceiling: at Detail 1 the helper's
// module stops up to 10 MiB as it cleans the file, and from 10.25 the ball's file is written, 45,076 triangles; at
// Detail 2 it stops up to 18.5 MiB, and the file is written from 19. So the helper has 14 MiB here, a quarter and
// more away from either edge. At Detail 4 a buffer cannot be made in it.)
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
    let mesher = mesherWith(20);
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
    const helper = meshHelperOnThisThread(), little = moduleWithCeiling(14);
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

// The mesher's worker as it starts: the real one, behind its real queue and the page's own client of it
// (src/sdf-worker-client.ts), under the page's own Export STL. Where the browser has no room for the worker's module,
// the worker says so beside the failure's words, its queue fails the job as out of memory, and the next job starts
// another worker: Export STL says the page's sentence, and with room again the file is written. A start that fails
// otherwise stands for a browser without workers, as it always has: the page does the mesher's work itself from then
// on, and says so once. (The queue's own test tells the two apart with a stand-in worker that is told what to answer,
// scripts/volume-worker.test.mjs; here the real worker answers.)
// The browser's refusal is a stand-in that rejects what Chromium rejects with, as seen in a test browser filled until
// it refused another module's memory. It refuses the page's own copy of the module too, as the browser would.
// Wrong cures run against these two tests, each a small change to src/sdf-worker.ts in a scratch copy:
// - the worker saying nothing of memory for its start. The page then takes the start for a browser without workers
//   and does the work itself, with no room for its own copy either: the first test fails (no word from the worker,
//   one worker started in place of three, and the page saying that it has no workers).
// - the worker saying of every failed start that memory ran out. Export STL then says the sentence where the page
//   would have done the work itself: the second test fails.
const { compatibleSDFRunner } = await load('sdf-compatible-runner');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeFieldJob, executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const NO_ROOM_TO_START = 'WebAssembly.instantiate(): Out of memory: Cannot allocate Wasm memory for new instance';
const WITHOUT_WORKERS = 'Background workers are unavailable. CPU geometry processing may pause the interface in this viewer.';
/** The page's own client of the mesher over the real worker on this thread, the module as built. `answers`: the
 * worker's answers to what failed, each in a few words; `workers`: how many workers its queue has started;
 * `notices`: what the page was told to say of its workers. */
async function mesherClient() {
  const posted = [], notices = [];
  let workers = 0;
  const Mesher = mesherOnThisThread(message => posted.push(message));
  const { createSDFWorker } = await injected('sdf-worker-client', { SDFWorker: Mesher, compatibleSDFRunner, needsVolumeCPU, executeSDFJob, executeFieldJob, executeVolumeJob,
    instantiateVolumeKernel, createVolumeKernel, setGeometryCore,
    createSDFWorkerQueue: (bytes, factory, ...rest) => createSDFWorkerQueue(bytes, () => { workers++; return factory(); }, ...rest) });
  const runner = createSDFWorker(bytesWithCeiling(), () => {}, notice => notices.push(notice));
  return { runner, answers: () => posted.splice(0).filter(message => message.type === 'error').map(told), workers: () => workers, notices: () => notices.splice(0) };
}
/** While `run` runs, a module that is started (WebAssembly.instantiate: a worker's as it starts, the page's own copy)
 * is refused with `refusal.with()`, `refusal.times` times, where one is set. */
async function withStartsRefused(run) {
  const instantiate = WebAssembly.instantiate, refusal = { with: null, times: Infinity };
  WebAssembly.instantiate = function (...given) { return refusal.with && refusal.times-- > 0 ? Promise.reject(refusal.with()) : instantiate.apply(this, given); };
  try { return await run(refusal); } finally { WebAssembly.instantiate = instantiate; }
}

test('the mesher\'s worker for whose module the browser has no room says so as it starts: Export STL says the page\'s sentence, each asking starts another worker, and with room again the file is written', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    await withStartsRefused(async refusal => {
      const mesher = await mesherClient();
      for (const [name, room] of [['no room', false], ['still none', false], ['with room again', true]]) {
        refusal.with = room ? null : () => new RangeError(NO_ROOM_TO_START);
        seen[name] = [await exportLine(plainBall(), { runner: mesher.runner }), mesher.answers(), mesher.workers(), mesher.notices()];
      }
      mesher.runner.dispose();
    });
    const refused = workers => [SAID, [`${NO_ROOM_TO_START} [memory: true]`], workers, []];
    assert.deepEqual(seen, { 'no room': refused(1), 'still none': refused(2), 'with room again': [`${EXPORTED} [file]`, [], 3, []] });
  } finally { setGeometryCore(kept); }
});

test('the mesher\'s worker whose start fails otherwise says nothing of memory, and stands for a browser without workers as before: the page does the work itself, and says so once', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    for (const [name, failure] of [['a module that cannot be compiled', () => new WebAssembly.CompileError('WebAssembly.instantiate(): expected magic word 00 61 73 6d, found 3c 21 64 6f @+0')],
      ['the browser\'s words in another kind of failure', () => new Error(NO_ROOM_TO_START)], ['a RangeError not for want of memory', () => new RangeError('Maximum call stack size exceeded')]]) {
      await withStartsRefused(async refusal => {
        const mesher = await mesherClient();
        // (The worker's start alone: the page's own copy of the module is then made.)
        refusal.with = failure; refusal.times = 1;
        const first = [await exportLine(plainBall(), { runner: mesher.runner }), mesher.answers().map(answer => answer.endsWith(' [memory: undefined]')), mesher.notices()];
        seen[name] = [...first, await exportLine(plainBall(), { runner: mesher.runner }), mesher.workers(), mesher.notices()];
        mesher.runner.dispose();
      });
    }
    const onThePage = [`${EXPORTED} [file]`, [true], [WITHOUT_WORKERS], `${EXPORTED} [file]`, 1, []];
    assert.deepEqual(seen, { 'a module that cannot be compiled': onThePage, 'the browser\'s words in another kind of failure': onThePage, 'a RangeError not for want of memory': onThePage });
  } finally { setGeometryCore(kept); }
});

// The mesher's own module stopped for want of memory, in its real worker. Rust stops (a trap) where an allocation it
// was not ready for is refused, as when it simplifies a mesh (rust/src/post.rs), and the worker then answers
// "unreachable". It says beside that word that memory ran out, by what its module had been refused when it stopped,
// which it asks before a fresh module takes the stopped one's place: Export STL says the page's sentence, and the
// worker goes on.
// The scene is the ball exported with the scene simplified by half (Options), which Export STL hands the mesher with
// its job. No ceiling stops the module in that job with room to spare on both sides, since simplifying needs only a
// fifth more than the meshing before it. Measured at Detail 1: up to 14.5 MiB the mesher refuses a reservation in its
// limit's words, from 14.75 to 17.5 its module stops, and from 18 the file is written (simplified by nine tenths the
// same; at Detail 2 up to 29, from 30 to 35, and from 36). So the test goes up a ladder of ceilings far wider than
// that, and holds each rung to what it may be: the file written, or the page's sentence with the worker's word that
// memory ran out beside its own words; and the module must have stopped at one rung at least. A change to what the
// mesher needs moves the rungs and fails nothing. After a stop the worker's next job is the ball as the display asks
// for it in a drag, at its coarsest, which is meshed from 3 MiB: less than a third of the lowest rung.
// Wrong cure run against this in a scratch copy: the worker asking the rule after the fresh module has taken the
// stopped one's place. A fresh module has been refused nothing, so wherever the module stops the worker answers
// "unreachable" and nothing of memory, and Export STL says "Unable to export: unreachable".
// (A wrong cure that the real worker does not tell apart here: for a job that needs the volume kernel, asking only the
// kernel's count and not its own module's. No scene was found for it, so it is held with a stand-in for the job's
// work, in the test of the kernel's count at the end of this file.)
const { meshSDFAsync } = await load('sdf');
/** The ceilings that the ladder goes up, in MiB. */
const LADDER = Array.from({ length: 17 }, (_, rung) => 10 + rung);
/** The ball as the display asks for it in a drag, at its coarsest preview, through `runner`: 'meshed', or the failure's words. */
function draggedBall(runner) {
  const objects = plainBall(); applyObjectVisibility(objects);
  return meshSDFAsync(objects, { resolution: 1, decimation: 0 }, undefined, runner, true, 'drag', 'preview', objects, 3).then(() => 'meshed', failure => failure.message);
}

test('the mesher\'s own module stopped for want of memory answers "unreachable" and says beside it that memory ran out: Export STL says the page\'s sentence, and the worker goes on with a fresh module', async () => {
  const kept = getGeometryCore(), other = [];
  let stopped = 0;
  try {
    for (const ceiling of LADDER) {
      const mesher = mesherWith(ceiling), simplified = () => exportLine(plainBall(), { decimation: 0.5, runner: mesher.runner });
      const line = await simplified(), answers = mesher.answers();
      if (line === SAID && answers.join() === 'unreachable [memory: true]') {
        // Its module stopped. On a fresh one the worker does a lighter job, and the same stop is told again.
        const then = [await draggedBall(mesher.runner), mesher.answers().join(), await simplified(), mesher.answers().join(), mesher.workers()].join(' | ');
        if (then === `meshed |  | ${SAID} | unreachable [memory: true] | 1`) stopped++; else other.push(`${ceiling} MiB, after the stop: ${then}`);
      } else if (!(line === `${EXPORTED} [file]` && !answers.length) && !(line === SAID && answers.length === 1 && answers[0].endsWith(' [memory: true]'))) {
        other.push(`${ceiling} MiB: ${line} (the worker: ${answers.join() || 'no failure'})`);
      }
      mesher.runner.dispose();
    }
    assert.deepEqual({ 'rungs that are neither': other.length, 'the first of them': other.slice(0, 3), 'its module stopped at one rung at least': stopped > 0 },
      { 'rungs that are neither': 0, 'the first of them': [], 'its module stopped at one rung at least': true });
  } finally { setGeometryCore(kept); }
});

// After its module stops, the worker goes on with a fresh instance of it. Without room in the browser for one, the
// worker answered nothing (the fresh instance was made outside any try of its own, before the answer was sent): Export
// STL waited until Escape, and a job of the display's would have held every later job behind it until the page was
// loaded again. Now it answers as a worker that cannot go on, and says that memory ran out: its queue fails the job,
// puts the worker away and starts another for the next. Export STL says the page's sentence, and with room again the
// next job is done.
// The real worker, behind its real queue: the scene is the first rung of the ladder above at which the simplified
// export stops the module, while the browser refuses every new instance (a stand-in that throws what Chromium
// throws). (The worker's own answers, case by case, and the wrong cures run against both tests, are in
// scripts/volume-worker.test.mjs.)
test('the mesher\'s worker with no room for a fresh module after its own stopped still answers: Export STL says the page\'s sentence, the worker is put away, and with room again another does the next job', async () => {
  const kept = getGeometryCore();
  try {
    const seen = await withNoRoomForModules(async refusing => {
      for (const ceiling of LADDER) {
        const mesher = mesherWith(ceiling);
        // (A job with no answer in two seconds waits for ever.)
        const answered = promise => Promise.race([promise, new Promise(resolve => setTimeout(() => resolve('no answer'), 2000))]);
        refusing.now = true;
        const line = await answered(exportLine(plainBall(), { decimation: 0.5, runner: mesher.runner }));
        const answers = mesher.answers(answer => `${told(answer)} [id: ${answer.id === null ? 'none' : 'its own'}]`);
        // (A rung below the stop, or above it: the job needed no fresh module.)
        if (line !== 'no answer' && !answers.join().startsWith('unreachable')) { mesher.runner.dispose(); continue; }
        refusing.now = false;
        const then = await answered(draggedBall(mesher.runner)), workers = mesher.workers();
        mesher.runner.dispose();
        return { 'without room for a fresh module': [line, answers], 'then, with room': then, 'workers started': workers };
      }
      return 'the module stopped at no rung of the ladder';
    });
    assert.deepEqual(seen, { 'without room for a fresh module': [SAID, ['unreachable [memory: true] [id: none]']], 'then, with room': 'meshed', 'workers started': 2 });
  } finally { setGeometryCore(kept); }
});

// Import and Repair (src/main-files.ts): out of memory, words of their own. The page's sentence speaks of output
// detail, and neither has any to lower; they said "Unable to import: Array buffer allocation failed", "Unable to
// repair: unreachable · Original mesh preserved", and, where a buffer could not be made in the helper's module,
// "Unable to repair: Not enough memory for mesh processing. Lower output detail. · Original mesh preserved". Now each
// says what happened, then what helps, which is fewer triangles (src/worker-stop.ts has the measurements): shown
// below for Repair, on the real helper with less room, where the mesh that did not fit is repaired with fewer. Where
// the helper itself is gone for want of room in the browser, fewer triangles do not help (it was refused before the
// mesh was looked at), and that is not said; nor of a cage file, which has no triangles. Repair goes on saying that
// the mesh is as it was. Any other failure reads as it did, word for word.
const { meshFormat, meshFileRefusal, meshFileName } = await load('mesh-import');
const { cageFileRefusal, importedCage } = await load('cage-file');
const { dataFromGeometry, geometryFromMeshData } = await load('mesh-data');
const { markRepairedGeometry } = await load('mesh-repair-source');
const { sourceGeometry } = await load('modifiers');
const NO_IMPORT = 'Not enough memory to import this file.', FEWER_IN_A_FILE = 'A file with fewer triangles needs less memory.';
const NO_REPAIR = 'Not enough memory to repair this mesh.', FEWER_IN_A_MESH = 'A mesh with fewer triangles needs less memory.', PRESERVED = 'Original mesh preserved';
const importJS = js(filesPart('  fileInput.onchange = async () => {', '  document.querySelector<HTMLButtonElement>(\'#repair-mesh\')!.onclick'));
const repairJS = js(filesPart('function repairSummary(', 'export type FilesDeps')
  + filesPart('  document.querySelector<HTMLButtonElement>(\'#repair-mesh\')!.onclick = async () => {', '  document.querySelector<HTMLButtonElement>(\'#convert-volume\')!.onclick'));
/** A binary STL of `count` triangles. */
function stlFile(count) {
  const bytes = new ArrayBuffer(84 + count * 50), view = new DataView(bytes);
  view.setUint32(80, count, true);
  for (let n = 0; n < count; n++) for (const [corner, x, y] of [[0, n, 0], [1, n + 1, 0], [2, n, 1]]) { view.setFloat32(84 + n * 50 + 12 + corner * 12, x, true); view.setFloat32(84 + n * 50 + 16 + corner * 12, y, true); }
  return new Uint8Array(bytes);
}
/** Import of a file called `name` holding `data`, the page's own code: the footer's line and how many objects came in.
 * `meshWorker`: the mesh helper's client, or a stand-in; `read`: the browser's reading of the file, where it fails. */
async function imported(name, data, { meshWorker, read } = {}) {
  const registered = [], status = { textContent: '' };
  const file = { name, size: data.byteLength, slice: (start, end) => ({ arrayBuffer: async () => data.buffer.slice(data.byteOffset + start, data.byteOffset + Math.min(end, data.byteLength)) }),
    arrayBuffer: read ?? (async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)) };
  const fileInput = { files: [file], value: name }, material = () => new THREE.MeshMatcapMaterial();
  const scope = { THREE, fileInput, isInteracting: () => false, workplane: { position: new THREE.Vector3(), orientation: new THREE.Quaternion(), cancel() {} }, finishDrawing() {},
    work: { ioVersion: 0, meshOperation: null }, setSceneBusy() {}, status, meshFormat, meshFileRefusal, meshFileName, cageFileRefusal, importedCage, newCageMesh, geometryFromMeshData, meshWorker,
    modelMaterial: material, getActiveShading: () => 'gold', beginEdit() {}, registerObject: mesh => { registered.push(mesh); }, commitEdit() {}, frameDisplayed() {}, warmConversion() {},
    outOfMemory: stops.outOfMemory, importOutOfMemory: stops.importOutOfMemory };
  new Function(...Object.keys(scope), importJS)(...Object.values(scope));
  await fileInput.onchange();
  return `${status.textContent} [${registered.length}]`;
}
/** Repair pressed with `mesh` selected, the page's own code: the footer's line, and whether the mesh is as it was. */
async function repaired(mesh, meshWorker) {
  const said = [], button = {}, before = mesh.geometry;
  const scope = { document: { querySelector: () => button }, isInteracting: () => false, getSelected: () => [mesh], workplane: { cancel() {} }, finishDrawing() {}, sourceGeometry,
    work: { ioVersion: 0, meshOperation: null }, setSceneBusy() {}, report: line => said.push(line), meshWorker, dataFromGeometry, geometryFromMeshData, markRepairedGeometry,
    beginEdit() {}, modifiers: { update() {} }, tools: { sync() {} }, selection: { invalidateSurfaceHover() {} }, commitEdit() {},
    outOfMemory: stops.outOfMemory, repairOutOfMemory: stops.repairOutOfMemory };
  new Function(...Object.keys(scope), repairJS)(...Object.values(scope));
  await button.onclick();
  return `${said.at(-1)} [${mesh.geometry === before ? 'as it was' : 'changed'}]`;
}
/** An imported mesh of `positions`, as Repair takes one. */
const imported3D = positions => { const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3))); mesh.userData = { kind: 'stl' }; return mesh; };
/** The mesh helper's own client over the real helper on this thread, its module `module`. */
async function helperClient(module) {
  const { createMeshWorker } = await injected('mesh-worker-client', { MeshWorker: meshHelperOnThisThread(), executeMeshTask, workerFailure: stops.workerFailure });
  return createMeshWorker(() => {}, module);
}
/** A helper's client whose every task fails with `failure`. */
const refusing = failure => ({ import: async () => { throw failure; }, repair: async () => { throw failure; } });
const noBuffer = () => new RangeError('Array buffer allocation failed'), noModule = () => new Error(`Uncaught RangeError: ${NO_ROOM_FOR_A_MODULE}`);
const cancelled = () => Object.assign(new Error('Mesh processing cancelled'), { name: 'AbortError' });

test('Repair out of memory says so in words of its own, with what helps, and that the mesh is as it was; with fewer triangles the mesh is then repaired', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    // The real helper with 16 MiB: its module stops at 74,419 triangles, and repairs 8,819.
    let helper = await helperClient(moduleWithCeiling(16));
    seen['its module stopped'] = await repaired(imported3D(open(60)), helper);
    seen['then fewer triangles'] = await repaired(imported3D(open(20)), helper);
    helper.dispose();
    // With 8 MiB: no room for a buffer in its module, which the module says itself, in the page's sentence.
    setGeometryCore(kept); helper = await helperClient(moduleWithCeiling(8));
    seen['no room for a buffer in its module'] = await repaired(imported3D(open(120)), helper);
    helper.dispose();
    // The browser without room for the helper's module as it starts, and with room again.
    await withNoRoomForModules(async stopped => {
      for (const now of [true, false]) {
        setGeometryCore(kept); stopped.now = now; helper = await helperClient(moduleWithCeiling(64));
        seen[now ? 'no room for the helper\'s module' : 'with room again'] = await repaired(imported3D(open(20)), helper);
        helper.dispose();
      }
    });
    // The browser without room for a buffer: in the helper (its word), and on the page (its own failure).
    seen['no room for a buffer in the helper'] = await repaired(imported3D(open(4)), refusing(stops.workerFailure({ error: 'Array buffer allocation failed', memory: true })));
    seen['no room for a buffer on the page'] = await repaired(imported3D(open(4)), refusing(noBuffer()));
    const mended = 'Mesh repaired · Filled 1 holes · Original retained (Undo) [changed]';
    assert.deepEqual(seen, {
      'its module stopped': `${NO_REPAIR} ${FEWER_IN_A_MESH} · ${PRESERVED} [as it was]`, 'then fewer triangles': mended,
      'no room for a buffer in its module': `${NO_REPAIR} ${FEWER_IN_A_MESH} · ${PRESERVED} [as it was]`,
      'no room for the helper\'s module': `${NO_REPAIR} · ${PRESERVED} [as it was]`, 'with room again': mended,
      'no room for a buffer in the helper': `${NO_REPAIR} ${FEWER_IN_A_MESH} · ${PRESERVED} [as it was]`, 'no room for a buffer on the page': `${NO_REPAIR} ${FEWER_IN_A_MESH} · ${PRESERVED} [as it was]`,
    });
  } finally { setGeometryCore(kept); }
});

test('Repair\'s other failures read as they did, word for word: a stop not for want of memory, its own limit, words that only speak of memory, and a cancel', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    // (The repair's own limit, on the real helper as built: 2,000,001 triangles, refused before any work.)
    const helper = await helperClient(moduleWithCeiling(64));
    seen['its own limit'] = await repaired(imported3D(new Float32Array(2_000_001 * 9)), helper);
    helper.dispose();
    for (const [name, failure] of [['a helper stopped, not for want of memory', stops.workerFailure({ error: 'unreachable' })], ['words that speak of memory', new Error(VOLUME_HELPERS)],
      ['the browser\'s words in another kind of failure', new Error('Array buffer allocation failed')], ['a RangeError not for want of memory', new RangeError('Maximum call stack size exceeded')],
      ['a cancel', cancelled()], ['a cancel that bears the word that memory ran out', Object.assign(cancelled(), { outOfMemory: true })]]) seen[name] = await repaired(imported3D(open(4)), refusing(failure));
    assert.deepEqual(seen, {
      'its own limit': `Unable to repair: Mesh repair takes up to 2,000,000 triangles within its memory budget; this mesh has 2,000,001. Decimate it first (Mesh Master). · ${PRESERVED} [as it was]`,
      'a helper stopped, not for want of memory': `Unable to repair: unreachable · ${PRESERVED} [as it was]`, 'words that speak of memory': `Unable to repair: ${VOLUME_HELPERS} · ${PRESERVED} [as it was]`,
      'the browser\'s words in another kind of failure': `Unable to repair: Array buffer allocation failed · ${PRESERVED} [as it was]`,
      'a RangeError not for want of memory': `Unable to repair: Maximum call stack size exceeded · ${PRESERVED} [as it was]`, 'a cancel': `Mesh repair cancelled · ${PRESERVED} [as it was]`,
      'a cancel that bears the word that memory ran out': `Mesh repair cancelled · ${PRESERVED} [as it was]`,
    });
  } finally { setGeometryCore(kept); }
});

test('Import out of memory says so in words of its own, with what helps where fewer triangles would; any other failure reads as it did', async () => {
  const kept = getGeometryCore(), seen = {}, file = stlFile(12);
  try {
    // The browser without room for a buffer: in the helper as it reads the file (the real helper's own answer to
    // the failure, thrown here by a stand-in for the reading), and on the page as the file is read into memory.
    const answers = [], scope = { onmessage: null, postMessage: message => answers.push(message) }, previous = globalThis.self, core = await load('geometry-core');
    globalThis.self = scope;
    try { await injected('mesh-worker', { executeMeshTask: () => { throw noBuffer(); }, setGeometryCore: core.setGeometryCore, allocationsRefused: core.allocationsRefused, ranOutOfMemory: stops.ranOutOfMemory }); }
    finally { globalThis.self = previous; }
    scope.onmessage({ data: { id: 1, task: { kind: 'import', bytes: file.buffer.slice(0), format: 'stl' } } });
    seen['no room for a buffer in the helper'] = await imported('Vase.stl', file, { meshWorker: refusing(stops.workerFailure(answers.at(-1))) });
    seen['no room for a buffer on the page'] = await imported('Vase.stl', file, { meshWorker: refusing(new Error('not asked')), read: async () => { throw noBuffer(); } });
    seen['no room for the helper\'s module'] = await imported('Vase.stl', file, { meshWorker: refusing(noModule()) });
    seen['a cage file'] = await imported('Vase.esper', file, { meshWorker: refusing(new Error('not asked')), read: async () => { throw noBuffer(); } });
    // The real helper, as built: the file comes in; and the browser without room for its module, then with room again.
    await withNoRoomForModules(async stopped => {
      for (const now of [true, false]) {
        setGeometryCore(kept); stopped.now = now;
        const helper = await helperClient(moduleWithCeiling(64));
        seen[now ? 'the real helper, no room for its module' : 'with room again'] = await imported('Vase.stl', file, { meshWorker: helper });
        helper.dispose();
      }
    });
    // Not for want of memory: as before.
    for (const [name, failure] of [['a helper stopped, not for want of memory', stops.workerFailure({ error: 'unreachable' })], ['words that speak of memory', new Error(VOLUME_HELPERS)],
      ['the browser\'s words in another kind of failure', new Error('Array buffer allocation failed')], ['a RangeError not for want of memory', new RangeError('Invalid string length')],
      ['a cancel', cancelled()], ['a cancel that bears the word that memory ran out', Object.assign(cancelled(), { outOfMemory: true })]]) seen[name] = await imported('Vase.stl', file, { meshWorker: refusing(failure) });
    assert.deepEqual(seen, {
      'no room for a buffer in the helper': `${NO_IMPORT} ${FEWER_IN_A_FILE} [0]`, 'no room for a buffer on the page': `${NO_IMPORT} ${FEWER_IN_A_FILE} [0]`,
      'no room for the helper\'s module': `${NO_IMPORT} [0]`, 'a cage file': `${NO_IMPORT} [0]`,
      'the real helper, no room for its module': `${NO_IMPORT} [0]`, 'with room again': 'Imported Vase.stl [1]',
      'a helper stopped, not for want of memory': 'Unable to import: unreachable [0]', 'words that speak of memory': `Unable to import: ${VOLUME_HELPERS} [0]`,
      'the browser\'s words in another kind of failure': 'Unable to import: Array buffer allocation failed [0]',
      'a RangeError not for want of memory': 'Unable to import: Invalid string length [0]', 'a cancel': 'Import cancelled [0]',
      'a cancel that bears the word that memory ran out': 'Import cancelled [0]',
    });
  } finally { setGeometryCore(kept); }
});

// A 3MF is unpacked before it is read (src/three-mf.ts), up to 512 MB of model, and whatever stopped the unpacking was
// told as a damaged file: "This 3MF cannot be unpacked (Array buffer allocation failed). The file may be damaged:
// export it again from the program that made it." So the browser's lack of room never reached the page's rule, and the
// advice was untrue. Now that failure goes on as it is (the mesh helper then says that memory ran out, and Import its
// own words); a file that cannot be unpacked for any other reason is told as before. The unpacking is a stand-in here
// that throws what it is given.
test('a 3MF that the browser has no room to unpack is not told as a damaged file; one that cannot be unpacked otherwise is, as before', async () => {
  const given = { ...await load('mesh-import-shared'), ...await load('volume-types'), noRoom: stops.noRoom }, seen = {};
  const DAMAGED = 'The file may be damaged: export it again from the program that made it.';
  for (const [name, failure] of [['no room to unpack it', noBuffer()], ['not a package', Object.assign(new Error('invalid zip data'), { code: 13 })], ['cut short', new Error('unexpected EOF')],
    ['a RangeError not for want of memory', new RangeError('Invalid typed array length: -1')], ['the browser\'s words in another kind of failure', new Error('Array buffer allocation failed')]]) {
    const { import3MF } = await injected('three-mf', { ...given, unzipSync: () => { throw failure; } });
    try { import3MF(Uint8Array.of(0x50, 0x4b, 3, 4, 0, 0, 0, 0).buffer); seen[name] = 'read'; }
    catch (error) { seen[name] = [error === failure ? 'as it is' : 'worded', error.message, stops.ranOutOfMemory(error, Infinity)]; }
  }
  assert.deepEqual(seen, {
    'no room to unpack it': ['as it is', 'Array buffer allocation failed', true],
    'not a package': ['worded', `Choose a valid 3MF file: this one is not a 3MF package. ${DAMAGED}`, false],
    'cut short': ['worded', `This 3MF cannot be unpacked (unexpected EOF). ${DAMAGED}`, false],
    'a RangeError not for want of memory': ['worded', `This 3MF cannot be unpacked (Invalid typed array length: -1). ${DAMAGED}`, false],
    'the browser\'s words in another kind of failure': ['worded', `This 3MF cannot be unpacked (Array buffer allocation failed). ${DAMAGED}`, false],
  });
});

// The writer's verdict on a sliced solid goes on with a fresh copy of the module when the module stops inside it
// (src/master-verdict.ts), in the middle of the helper's task, and the task goes on. A fresh copy has been refused
// nothing, so what the module had been refused as the task began no longer compared with it: after an earlier refusal
// that left the module whole (the count at one), a task whose module was renewed and then ran out of memory (the fresh
// copy's count at one) answered "unreachable" and nothing of memory. Now the count goes on across a copy renewed so
// (src/geometry-core.ts allocationsRefused). The helper's own code runs here on the page's module with 16 MiB; the
// tasks are stand-ins that do what is said of each.
test('the mesh helper still tells a lack of memory after its module was renewed in the middle of a task, as the writer\'s verdict renews it', async () => {
  const core = await load('geometry-core'), kept = getGeometryCore(), answers = [], seen = {};
  const scope = { onmessage: null, postMessage: message => answers.push(message) }, previous = globalThis.self;
  globalThis.self = scope;
  try {
    await injected('mesh-worker', { executeMeshTask: task => task(), setGeometryCore: core.setGeometryCore, allocationsRefused: core.allocationsRefused, ranOutOfMemory: stops.ranOutOfMemory });
    scope.onmessage({ data: { type: 'init', module: moduleWithCeiling(16) } });
    // (More than the module may hold: its allocator refuses it, and counts that.)
    const refusedABuffer = () => { if (core.getGeometryCore().nv_alloc(64 * 1048576)) throw new Error('The module had room after all.'); };
    const stop = () => { throw new WebAssembly.RuntimeError('unreachable'); };
    let id = 0;
    for (const [name, task] of [
      ['refused a buffer, the module whole', () => { refusedABuffer(); throw new Error('no buffer'); }],
      ['renewed, then out of memory', () => { core.renewGeometryCore(); refusedABuffer(); stop(); }],
      ['renewed, then stopped, not for want of memory', () => { core.renewGeometryCore(); stop(); }],
      ['refused a buffer and renewed, then stopped', () => { refusedABuffer(); core.renewGeometryCore(); stop(); }],
      ['stopped, not for want of memory', stop],
    ]) { scope.onmessage({ data: { id: ++id, task } }); seen[name] = told(answers.at(-1)); }
    assert.deepEqual(seen, {
      'refused a buffer, the module whole': 'no buffer [memory: true]', 'renewed, then out of memory': 'unreachable [memory: true]',
      'renewed, then stopped, not for want of memory': 'unreachable [memory: undefined]', 'refused a buffer and renewed, then stopped': 'unreachable [memory: true]',
      'stopped, not for want of memory': 'unreachable [memory: undefined]',
    });
  } finally { globalThis.self = previous; setGeometryCore(kept); }
});

// To SDF is not one of the three: out of memory it reads as it did, the failure's own words after "Unable to convert: ",
// which is why the two workers go on answering in their own words and say beside them that memory ran out. The page's
// own To SDF runs here with the real mesher's worker, the volume kernel given less room, and the real mesh helper.
// (Measured with these ceilings. With 16 MiB a ball is converted up to 25,280 triangles and stops the kernel's module
// from 49,728 to 408,320; with 12 MiB it stops the module up to 261,120, and from 330,624 the kernel refuses it in
// words of its own. The sizes here: 9,024 and 101,760 triangles with 16 MiB, 408,320 with 12.)
const { prepareVolumeConversion } = await load('volume-conversion');
const convertJS = js(filesPart('function repairSummary(', 'export type FilesDeps')
  + filesPart('  document.querySelector<HTMLButtonElement>(\'#convert-volume\')!.onclick = async () => {', '  // What Export STL writes for the selection'));
/** To SDF pressed with `mesh` selected, the page's own code: the footer's line, and what the mesh then is. */
async function convertedOnPage(mesh, sdfWorker, meshWorker = refusing(new Error('not asked'))) {
  const said = [], button = {}, before = mesh.geometry;
  const scope = { document: { querySelector: () => button }, isInteracting: () => false, getSelected: () => [mesh], workplane: { cancel() {} }, finishDrawing() {},
    work: { ioVersion: 0, volumeConversionKey: null, conversionRepairing: false }, setSceneBusy() {}, report: line => said.push(line), sourceShadedSmooth: () => false, sdfDisplayOn: () => false,
    volumeTextures: { prepare() {} }, volumeSourcePositions: () => new Float32Array(), prepareVolumeConversion, objects: [mesh], sdf: { meshing: { resolution: 1, decimation: 0 } }, sdfWorker,
    sourceGeometry, meshWorker, dataFromGeometry, geometryFromMeshData, markRepairedGeometry, beginEdit() {}, setWireDisplay() {}, setupSDFGuide() {}, renderer: { domElement: {} },
    modifiers: { update() {} }, commitEdit() {}, sourceSmoothPieces: () => 1 };
  new Function(...Object.keys(scope), convertJS)(...Object.values(scope));
  await button.onclick();
  return `${said.at(-1)} [${mesh.userData.kind}, ${mesh.geometry === before ? 'as it was' : 'changed'}]`;
}
/** A closed mesh of a ball 40 mm in radius, its seam welded as an import's is: `around` × (`high` − 1) × 2 triangles. */
function closedBall(around, high) {
  const ball = new THREE.SphereGeometry(40, around, high), source = new THREE.BufferGeometry().setAttribute('position', ball.getAttribute('position')).setIndex(ball.index);
  const mesh = new THREE.Mesh(mergeVertices(source, 1e-6), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'stl', shading: 'white', parentId: null }; mesh.name = 'Ball'; mesh.updateMatrixWorld(); return mesh;
}

test('To SDF out of memory reads as it did, the failure\'s own words after "Unable to convert: "; with fewer triangles the mesh is then converted', async () => {
  const kept = getGeometryCore(), seen = {};
  try {
    let mesher = mesherWith(16);
    seen['the kernel\'s module stopped'] = [await convertedOnPage(closedBall(320, 160), mesher.runner), mesher.answers()];
    seen['then fewer triangles'] = await convertedOnPage(closedBall(96, 48), mesher.runner);
    mesher.runner.dispose();
    mesher = mesherWith(12);
    seen['the kernel refused in its own words'] = [await convertedOnPage(closedBall(640, 320), mesher.runner), mesher.answers()];
    mesher.runner.dispose();
    // An open mesh is repaired first, by the mesh helper: its module, with 16 MiB, stops at 74,419 triangles.
    mesher = mesherWith();
    const helper = await helperClient(moduleWithCeiling(16));
    seen['the helper stopped, repairing first'] = await convertedOnPage(imported3D(open(60)), mesher.runner, helper);
    seen['then fewer triangles, repaired first'] = await convertedOnPage(imported3D(open(20)), mesher.runner, helper);
    helper.dispose(); mesher.runner.dispose();
    const done = 'Volume · Converted · Undo restores the mesh · Detail is in Options [sdf-volume, as it was]';
    assert.deepEqual(seen, {
      'the kernel\'s module stopped': ['Unable to convert: unreachable · Original mesh preserved [stl, as it was]', ['unreachable [memory: true]']], 'then fewer triangles': done,
      'the kernel refused in its own words': [`Unable to convert: ${VOLUME_HELPERS} · Original mesh preserved [stl, as it was]`, [`${VOLUME_HELPERS} [memory: true]`]],
      'the helper stopped, repairing first': 'Unable to convert: unreachable · Original mesh preserved [stl, as it was]',
      'then fewer triangles, repaired first': 'Volume · Converted · Repaired first: Filled 1 holes · Undo restores the mesh · Detail is in Options [sdf-volume, changed]',
    });
  } finally { setGeometryCore(kept); }
});

// The mesher's worker counts what the volume kernel's module was refused from where the kernel stood as the job began,
// and from nothing for a kernel started for the job (after any failed job the next one starts another). A job dropped
// because it was asked to has not failed, and its answer says nothing of memory, whatever was refused meanwhile. The
// worker's own code runs here, with the page's rule; the kernel is a stand-in whose count each job sets, and the job's
// work a stand-in that ends as is said of it.
// For such a job the worker asks its own module's count as well: its own module meshes and finishes what the kernel
// samples. (The last two cases: the module registered here is the page's code with 16 MiB, of which the job's
// stand-in asks more than it may hold. A worker that asked only the kernel's count for a job that needs the kernel
// fails them, run in a scratch copy. With the real worker no scene was found that tells that apart: the converted
// ball's export, with 64 to 256 MiB, stops the kernel's module before the mesher's own.)
test('the mesher\'s worker tells the volume kernel out of memory by what it was refused during the job, and says nothing of memory for a job dropped because it was asked to', async () => {
  const { createSourceKeeper } = await load('kept-sources'), core = await load('geometry-core'), kept = core.getGeometryCore();
  const answers = [], scope = { onmessage: null, postMessage: message => answers.push(message) }, previous = globalThis.self, seen = {};
  let work = () => [], kernels = 0;
  globalThis.self = scope;
  try {
    core.setGeometryCore(new WebAssembly.Instance(moduleWithCeiling(16)).exports);
    const refusedItsOwn = () => { if (core.getGeometryCore().nv_alloc(64 * 1048576)) throw new Error('The module had room after all.'); };
    await injected('sdf-worker', { createSourceKeeper, needsVolumeCPU, allocationsRefused: core.allocationsRefused, ranOutOfMemory: stops.ranOutOfMemory, setGeometryCore() {},
      instantiateVolumeKernel: async () => ({}), createVolumeKernel: () => ({ refused: 0, made: ++kernels }), executeSDFJob: () => [],
      executeVolumeJob: (_wasm, kernel) => work(kernel), executeVolumeJobAsync: async (_wasm, kernel) => work(kernel), createChunkHelpers: () => null, clearVolumeCaches() {} });
    await scope.onmessage({ data: { type: 'init', bytes: bytesWithCeiling().buffer } });
    const stop = () => { throw new WebAssembly.RuntimeError('unreachable'); }, dropped = () => { throw Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' }); };
    let id = 0;
    for (const [name, ends] of [
      ['refused once, and the job done all the same', kernel => { kernel.refused = 1; return []; }],
      ['then a failure with nothing more refused', () => { throw new Error('Lower SDF detail'); }],
      ['a kernel started for the job, refused once, stopped', kernel => { kernel.refused = 1; stop(); }],
      ['a kernel started for the job, refused nothing, stopped', stop],
      ['refused, and the job dropped because it was asked to', kernel => { kernel.refused = 2; dropped(); }],
      ['the same kernel, refused once more', kernel => { kernel.refused = 3; throw new Error(VOLUME_HELPERS); }],
      ['its own module refused, the kernel nothing, stopped', () => { refusedItsOwn(); stop(); }],
      ['then stopped, with nothing more refused of either', stop],
    ]) {
      work = ends;
      await scope.onmessage({ data: { type: 'mesh', id: ++id, job: { objects: [{ id: 'model', volume: {} }], settings: {}, indexed: false } } });
      seen[name] = `${told(answers.at(-1))}, kernel ${kernels}`;
    }
    assert.deepEqual(seen, {
      'refused once, and the job done all the same': 'buffers, kernel 1', 'then a failure with nothing more refused': 'Lower SDF detail [memory: undefined], kernel 1',
      'a kernel started for the job, refused once, stopped': 'unreachable [memory: true], kernel 2', 'a kernel started for the job, refused nothing, stopped': 'unreachable [memory: undefined], kernel 3',
      'refused, and the job dropped because it was asked to': 'Superseded SDF rebuild [memory: undefined], kernel 4', 'the same kernel, refused once more': `${VOLUME_HELPERS} [memory: true], kernel 4`,
      'its own module refused, the kernel nothing, stopped': 'unreachable [memory: true], kernel 5', 'then stopped, with nothing more refused of either': 'unreachable [memory: undefined], kernel 6',
    });
  } finally { globalThis.self = previous; core.setGeometryCore(kept); }
});
