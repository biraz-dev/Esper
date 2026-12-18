import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { ball, fillMemory, moduleWithCeiling, workerOnThisThread } from './memory-kit.mjs';

// Mesh Master's worker when its Rust module runs out of memory (src/mesh-master-worker.ts), and the Hollower's, which
// checks and cleans as Mesh Master does (src/hollower-worker.ts). Near two million triangles Mesh Master fills the
// 2 GiB its module may have; it said "Mesh Master cannot take this: unreachable" above advice that does not fit (Repair
// Mesh, Convert to SDF), and went on with the module the stop had left. The owner's answer of 14 December: the page's
// own sentence, and a fresh module after such a stop.
// - Out of memory, the worker answers with the page's sentence (geometry-core.ts OUT_OF_MEMORY), never as a refusal of
//   the mesh: whether Rust stopped (a trap, after an allocation the module was refused), a buffer in the module could
//   not be made, or the worker's own copy of a result.
// - A trap leaves the module as the stop found it: what it was making stays allocated (its memory never shrinks), and a
//   mesh it held stays borrowed, so that every later prepare stops at once. The worker goes on with a fresh copy, as the
//   writer's verdict does since a044068 (master-verdict.ts), and says that what it held is gone (`stopped`).
// - A buffer that could not be made leaves the module whole: the worker goes on with it, holding what it held.
// - A trap that is not for want of memory is told in its own words, as before, and leaves a fresh module too.
// The modules here are the page's own code with less room (memory-kit.mjs): a lower ceiling, or their memory used up
// just as a call begins, and what stops them is their own code finding no more. Two tests stand in for what cannot be
// made to happen so: a slip in the module's code, and the browser refusing the worker a copy.
// Wrong cures run against these, each in a scratch copy, and the tests that failed (counted in their order here): a
// worker that renews its module but answers in the trap's own words (1, 2, 3, 5, 7, 8); one that says the sentence but
// goes on with the stopped module (1, 2, 3, 6, 7, 8); one that calls every trap out of memory (6); one that renews after
// any failure, and so drops a module that was whole (4, 5, 9); one that renews but keeps the mesh it held in the
// stopped one (2); and one that tells only the module's own memory, or whose preparation refuses the mesh when its own
// copy fails (5).

const SAID = 'Not enough memory for mesh processing. Lower output detail.';
const { getGeometryCore, setGeometryCore } = await load('geometry-core');
const kept = getGeometryCore();

// The worker on this thread, a fresh one for each test: each request is answered before the call returns.
async function onThisThread(name) {
  const posted = [], scope = await workerOnThisThread(name, message => posted.push(message));
  return data => { const before = posted.length; scope.onmessage({ data }); return posted.slice(before).at(-1); };
}
const masterWorker = () => onThisThread('mesh-master-worker'), hollowerWorker = () => onThisThread('hollower-worker');
// What an answer says, in a line: its type, or its error, or why it refused.
const told = reply => reply.type === 'error' ? reply.error : reply.type === 'refused' ? `refused: ${reply.reason}` : reply.type;
// A copy of `module` set as the module the worker calls, with the way to make another. Its memory is used up just as
// the call named by `armed` begins (once), so that the call finds no room; after a call named in `then` returns, the
// one named there is armed. `giveBack` returns what was taken.
function usedUpAt(module, { armed = '', then = {} } = {}) {
  const exports = new WebAssembly.Instance(module).exports, core = { ...exports, armed, giveBack() {} };
  for (const name of ['nv_alloc', 'nv_print_check', 'nv_mm_mesh']) core[name] = (...args) => {
    if (core.armed === name) { core.armed = ''; core.giveBack = fillMemory(exports); }
    const result = exports[name](...args);
    if (then[name]) { core.armed = then[name]; delete then[name]; }
    return result;
  };
  setGeometryCore(core, () => new WebAssembly.Instance(module).exports);
  return core;
}
// After the answer: what it said, whether it says what the worker held is gone, what the next run made of a mesh, and
// whether that ran on another module than `before`.
const after = (reply, next, before) => ({ said: told(reply), stopped: reply.stopped === true, next: told(next), fresh: getGeometryCore() !== before });

test('Mesh Master out of memory as it prepares: the page\'s sentence, not a refusal, and the next run on a fresh module', async () => {
  const master = await masterWorker();
  try {
    master({ type: 'init', module: moduleWithCeiling(32) });
    const stopped = getGeometryCore();
    // 74,420 triangles: checked as they came in 18 MiB; prepared, 70 MiB at the most.
    const reply = master({ id: 1, type: 'prepare', positions: ball(60), minAngle: 10 });
    // Output detail lowered: 19,220 triangles, which a fresh module takes in 32 MiB and the stopped one, still
    // holding what it was making, has no room for.
    const next = master({ id: 2, type: 'prepare', positions: ball(30), minAngle: 10 });
    assert.deepEqual(after(reply, next, stopped), { said: SAID, stopped: true, next: 'prepared', fresh: true });
  } finally { setGeometryCore(kept); }
});

test('Mesh Master out of memory making a count: the page\'s sentence, and the next run on a fresh module', async () => {
  const master = await masterWorker();
  try {
    master({ type: 'init', module: moduleWithCeiling(64) });
    const stopped = getGeometryCore();
    const prepared = master({ id: 11, type: 'prepare', positions: ball(40), minAngle: 10 });
    assert.equal(told(prepared), 'prepared');
    // Its memory used up, as near two million triangles leave it, and a count asked for.
    const giveBack = fillMemory(stopped);
    const reply = master({ id: 12, type: 'mesh', step: prepared.base });
    // Room again in the stopped module: it still cannot take another mesh (the one it held stays borrowed).
    giveBack();
    const next = master({ id: 13, type: 'prepare', positions: ball(20), minAngle: 10 });
    assert.deepEqual(after(reply, next, stopped), { said: SAID, stopped: true, next: 'prepared', fresh: true });
  } finally { setGeometryCore(kept); }
});

test('Mesh Master out of memory checking a count for printing: the page\'s sentence, and the next run on a fresh module', async () => {
  const master = await masterWorker();
  try {
    const module = moduleWithCeiling(64);
    master({ type: 'init', module });
    const stopped = usedUpAt(module);
    const prepared = master({ id: 21, type: 'prepare', positions: ball(40), minAngle: 10 });
    assert.equal(told(prepared), 'prepared');
    stopped.armed = 'nv_print_check';
    const reply = master({ id: 22, type: 'check', step: prepared.base });
    stopped.giveBack();
    const next = master({ id: 23, type: 'prepare', positions: ball(20), minAngle: 10 });
    assert.deepEqual(after(reply, next, stopped), { said: SAID, stopped: true, next: 'prepared', fresh: true });
  } finally { setGeometryCore(kept); }
});

test('Mesh Master without room for a buffer as it prepares: the page\'s sentence, not a refusal, and the module goes on whole', async () => {
  const master = await masterWorker();
  try {
    const module = moduleWithCeiling(64);
    master({ type: 'init', module });
    // Room for checking the triangles as they came; none left to hand them to the decimation.
    const whole = usedUpAt(module, { then: { nv_print_check: 'nv_alloc' } });
    const reply = master({ id: 31, type: 'prepare', positions: ball(20), minAngle: 10 });
    whole.giveBack();
    const next = master({ id: 32, type: 'prepare', positions: ball(20), minAngle: 10 });
    assert.deepEqual(after(reply, next, whole), { said: SAID, stopped: false, next: 'prepared', fresh: false });
  } finally { setGeometryCore(kept); }
});

test('Mesh Master without room in the worker for its own copies: the page\'s sentence, not a refusal, and the module goes on whole', async () => {
  const master = await masterWorker();
  try {
    master({ type: 'init', module: moduleWithCeiling(64) });
    const whole = getGeometryCore();
    // The browser refusing the worker's next copy out of the module, as it refuses `new ArrayBuffer` with no room left:
    // of the steps' counts as it prepares (made in Float64), then of a count's corners (in Float32).
    const refusedOnce = type => {
      const slice = type.prototype.slice;
      type.prototype.slice = function () { type.prototype.slice = slice; throw new RangeError('Array buffer allocation failed'); };
      return () => { type.prototype.slice = slice; };
    };
    let given = refusedOnce(Float64Array);
    const preparing = master({ id: 81, type: 'prepare', positions: ball(20), minAngle: 10 });
    given();
    const prepared = master({ id: 82, type: 'prepare', positions: ball(20), minAngle: 10 });
    given = refusedOnce(Float32Array);
    const making = master({ id: 83, type: 'mesh', step: prepared.base });
    given();
    const next = master({ id: 84, type: 'mesh', step: prepared.base });
    assert.deepEqual({ preparing: told(preparing), ...after(making, next, whole) }, { preparing: SAID, said: SAID, stopped: false, next: 'mesh', fresh: false });
  } finally { setGeometryCore(kept); }
});

test('A stop of Mesh Master\'s module that is not for want of memory is told in its own words, and the next run is on a fresh module', async () => {
  const master = await masterWorker();
  try {
    const module = moduleWithCeiling(64);
    master({ type: 'init', module });
    const stopped = usedUpAt(module);
    const prepared = master({ id: 41, type: 'prepare', positions: ball(20), minAngle: 10 });
    assert.equal(told(prepared), 'prepared');
    // (As a slip in its code would stop it, with every allocation it asked for given.)
    stopped.nv_mm_mesh = () => { throw new WebAssembly.RuntimeError('unreachable'); };
    const reply = master({ id: 42, type: 'mesh', step: prepared.base });
    const next = master({ id: 43, type: 'prepare', positions: ball(20), minAngle: 10 });
    assert.deepEqual(after(reply, next, stopped), { said: 'unreachable', stopped: true, next: 'prepared', fresh: true });
  } finally { setGeometryCore(kept); }
});

test('The Hollower out of memory as it prepares (checking the form as Mesh Master does): the page\'s sentence, not a refusal, and the next run on a fresh module', async () => {
  const hollower = await hollowerWorker();
  try {
    hollower({ type: 'init', module: moduleWithCeiling(16) });
    const stopped = getGeometryCore();
    // 74,420 triangles: checked in 18 MiB.
    const reply = hollower({ id: 51, type: 'prepare', positions: ball(60, 25), samples: 300_000 });
    const next = hollower({ id: 52, type: 'prepare', positions: ball(20, 25), samples: 20_000 });
    assert.deepEqual(after(reply, next, stopped), { said: SAID, stopped: true, next: 'prepared', fresh: true });
  } finally { setGeometryCore(kept); }
});

test('The Hollower out of memory checking the hollow form for printing: the page\'s sentence, and the next run on a fresh module', async () => {
  const hollower = await hollowerWorker();
  try {
    const module = moduleWithCeiling(64);
    hollower({ type: 'init', module });
    const stopped = usedUpAt(module);
    const prepared = hollower({ id: 61, type: 'prepare', positions: ball(20, 25), samples: 50_000 });
    assert.equal(told(prepared), 'prepared');
    stopped.armed = 'nv_print_check';
    const reply = hollower({ id: 62, type: 'finish', thickness: 3, radius: 0 });
    stopped.giveBack();
    const next = hollower({ id: 63, type: 'prepare', positions: ball(20, 25), samples: 20_000 });
    assert.deepEqual(after(reply, next, stopped), { said: SAID, stopped: true, next: 'prepared', fresh: true });
  } finally { setGeometryCore(kept); }
});

test('The Hollower without room for a buffer as it prepares: the page\'s sentence, not a refusal, and the module goes on whole', async () => {
  const hollower = await hollowerWorker();
  try {
    const module = moduleWithCeiling(64);
    hollower({ type: 'init', module });
    const whole = usedUpAt(module, { armed: 'nv_alloc' });
    const reply = hollower({ id: 71, type: 'prepare', positions: ball(20, 25), samples: 20_000 });
    whole.giveBack();
    const next = hollower({ id: 72, type: 'prepare', positions: ball(20, 25), samples: 20_000 });
    assert.deepEqual(after(reply, next, whole), { said: SAID, stopped: false, next: 'prepared', fresh: false });
  } finally { setGeometryCore(kept); }
});
