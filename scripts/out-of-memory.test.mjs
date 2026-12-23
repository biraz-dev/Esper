import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { ball, fillMemory, moduleWithCeiling, workerOnThisThread } from './memory-kit.mjs';

// Mesh Master's worker when its Rust module runs out of memory (src/mesh-master-worker.ts), and the Hollower's, which
// checks and cleans as Mesh Master does (src/hollower-worker.ts). Out of memory, Mesh Master said "Mesh Master cannot
// take this: unreachable" above advice that does not fit (Repair Mesh, Convert to SDF), and went on with the module the
// stop had left. (Where it runs out: the two million triangles it takes at the most were measured well within the
// 2 GiB its module may have, so only where the browser gives the module less, or a fault uses the memory up. The
// figures are in memory-kit.mjs.) The owner's answer of 14 December: the page's own sentence, and a fresh module after
// such a stop.
// - Out of memory, the worker answers with the page's sentence (geometry-core.ts OUT_OF_MEMORY), never as a refusal of
//   the mesh: whatever stopped it or was said, once the module was refused an allocation while it answered (Rust
//   stops when one is refused, and where its code is ready for one it says so in its own words), a buffer in the module
//   could not be made, or the worker's own copy of a result. A limit of the module's own (a largest size) asks for
//   nothing, and keeps its words.
// - A trap leaves the module as the stop found it: what it was making stays allocated (its memory never shrinks), and a
//   mesh it held stays borrowed, so that every later prepare stops at once. The worker goes on with a fresh copy, as the
//   writer's verdict does since a044068 (master-verdict.ts), and says that what it held is gone (`stopped`).
// - Where no trap came (a buffer that could not be made, the module's own code ready for it), the module is whole: the
//   worker goes on with it, holding what it held.
// - A trap that is not for want of memory is told in its own words, as before, and leaves a fresh module too.
// The modules here are the page's own code with less room (memory-kit.mjs): a lower ceiling, or their memory used up
// just as a call begins, and what stops them is their own code finding no more (that call's own allocation refused,
// not only the blocks taken to use the memory up). Nine tests stand in for what cannot be made to happen so: a slip in
// the module's code (Mesh Master's making a count, the Hollower's as it prepares), the browser refusing the worker a
// copy, Mesh Master's code ready for a refused allocation, the mesher's largest size, code that calls itself too deep,
// and the browser refusing a module its memory (a fresh one after a stop; each worker's own as it starts).
// Wrong cures run against these, each in a scratch copy, and the tests that failed (counted in their order here): a
// worker that renews its module but answers in the trap's own words (1, 2, 3, 5, 7, 8); one that says the sentence but
// goes on with the stopped module (1, 2, 3, 6, 7, 8); one that calls every trap out of memory (6); one that renews after
// any failure, and so drops a module that was whole (4, 5, 9); one that renews but keeps the mesh it held in the
// stopped one (2); and one that tells only the module's own memory, or whose preparation refuses the mesh when its own
// copy fails (5). Since review: one that tells the module's own reckoning as out of memory only when it stopped (10,
// 11, 12); one whose preparation still refuses after an allocation was refused (10, 12), or only the Hollower's checks
// (12); one that takes the module's own reckoning for a stop, and drops a module that was whole (4, 9, 10, 11, 12); one
// that takes every refusal as it prepares for out of memory (7, 10, 12); and one that takes the Hollower's words for
// out of memory, and so its mesher's largest size too (13). Using the memory up is refused too, inside the request: as
// first written, tests 3 and 8 passed when the call armed then stopped not for want of memory, and 4 and 9 when it
// failed so with no trap. They now ask that the call itself was refused, and fail both ways.
// Since the second review, whose three wrong cures passed every test above: a Hollower's worker that tells a stop as it
// prepares by the refused allocations alone, so that a stop not for want of memory is a refusal of the form again, on
// the stopped module (14); one that takes any RangeError for the browser out of room (15); and one that makes the fresh
// copy with no guard, so that where the browser has no room for it nothing is answered (16). And one more beside the
// last: a worker that says what it held is gone only where a fresh copy was made (16).
// For the browser without room for the module as a worker starts (17 Mesh Master's, 18 the Hollower's; with them the
// panels' two tests of it, the last two of worker-clients.test.mjs), ten wrong cures: a worker that keeps whatever
// stops its start (all four tests), or tells whatever stops it as out of memory (all four); one that keeps any
// RangeError (17, 18); one that tells the refusal it kept in the browser's words (all four), once only (17, 18), only
// when asked to prepare (17, 18), or as a stop of a module there never was (17, 18); one that catches the refusal and
// keeps nothing, so that the Hollower takes the missing module for a fault of the form (all four); and the cure in one
// worker alone (the other's test, and its panel's). The review's other cure, a client that takes a worker's failure
// for out of memory by its words, leaves the workers as they were and fails 17 and 18, which hold the worker's side;
// done wrongly, a client telling any failure of its worker as out of memory, it fails the panels' two and the
// clients' own two of a worker that fails.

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
  const exports = new WebAssembly.Instance(module).exports, core = { ...exports, armed, giveBack() {}, filled: NaN };
  for (const name of ['nv_alloc', 'nv_print_check', 'nv_mm_mesh']) core[name] = (...args) => {
    if (core.armed === name) { core.armed = ''; core.giveBack = fillMemory(exports); core.filled = exports.esper_alloc_refused(); }
    const result = exports[name](...args);
    if (then[name]) { core.armed = then[name]; delete then[name]; }
    return result;
  };
  // Whether the call that found no room was itself refused an allocation. (Using the memory up is refused too, as it
  // takes the last blocks: those refusals, inside the same request, must not stand in for the call's own.)
  core.refusedItself = () => exports.esper_alloc_refused() > core.filled;
  setGeometryCore(core, () => new WebAssembly.Instance(module).exports);
  return core;
}
// After the answer: what it said, whether it says what the worker held is gone, what the next run made of a mesh, and
// whether that ran on another module than `before`.
const after = (reply, next, before) => ({ said: told(reply), stopped: reply.stopped === true, next: told(next), fresh: getGeometryCore() !== before });
// The same, for a module used up at a call (`usedUpAt`), with whether that call was itself refused an allocation.
const afterUsedUp = (reply, next, core) => ({ ...after(reply, next, core), refusedItself: core.refusedItself() });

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
    // Its memory used up (every block its allocator can still give taken), and a count asked for.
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
    assert.deepEqual(afterUsedUp(reply, next, stopped), { said: SAID, stopped: true, next: 'prepared', fresh: true, refusedItself: true });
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
    assert.deepEqual(afterUsedUp(reply, next, whole), { said: SAID, stopped: false, next: 'prepared', fresh: false, refusedItself: true });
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
    assert.deepEqual(afterUsedUp(reply, next, stopped), { said: SAID, stopped: true, next: 'prepared', fresh: true, refusedItself: true });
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
    assert.deepEqual(afterUsedUp(reply, next, whole), { said: SAID, stopped: false, next: 'prepared', fresh: false, refusedItself: true });
  } finally { setGeometryCore(kept); }
});

// Where the module's own code is ready for a refused allocation (a reservation it tries), it says so in its own words,
// or in those of what could not be made: the Hollower's "Not enough memory to hollow at this detail." (shown above the
// advice to repair the mesh) and "The cavity is too large to mesh at this detail." (also said when a mesh would pass
// the mesher's largest size, which asks for nothing). Whatever was said, an allocation refused meanwhile is the module
// out of memory, and the page's sentence; but the module is whole, and goes on.
test('The Hollower out of memory by its own reckoning as it prepares (its 3 million points): the page\'s sentence, not a refusal, and the module goes on whole; a refusal of the form keeps its own words', async () => {
  try {
    // An open form, as a module with room for it refuses it (asked first: each worker registers its own module).
    const open = ball(10, 25).slice(9), roomy = await hollowerWorker();
    roomy({ type: 'init', module: moduleWithCeiling(256) });
    const refusal = told(roomy({ id: 1, type: 'prepare', positions: open.slice(), samples: 20_000 }));
    assert.match(refusal, /^refused: /);
    const hollower = await hollowerWorker();
    hollower({ type: 'init', module: moduleWithCeiling(24) });
    const whole = getGeometryCore();
    // 2,420 triangles, measured on the panel's grid of 3 million points: its distances do not fit in 24 MiB.
    const reply = hollower({ id: 91, type: 'prepare', positions: ball(10, 25), samples: 3_000_000 });
    const next = hollower({ id: 92, type: 'prepare', positions: ball(10, 25), samples: 20_000 });
    const refused = hollower({ id: 93, type: 'prepare', positions: open.slice(), samples: 20_000 });
    assert.deepEqual({ ...after(reply, next, whole), refused: told(refused) }, { said: SAID, stopped: false, next: 'prepared', fresh: false, refused: refusal });
  } finally { setGeometryCore(kept); }
});

test('The Hollower out of memory by its own reckoning making a wall at full detail: the page\'s sentence, and the module goes on whole', async () => {
  const hollower = await hollowerWorker();
  try {
    hollower({ type: 'init', module: moduleWithCeiling(48) });
    const whole = getGeometryCore();
    // 8,820 triangles on the panel's 3 million points, then its first wall, 2.5 mm, whose cavity's mesh does not fit.
    assert.equal(told(hollower({ id: 101, type: 'prepare', positions: ball(20, 25), samples: 3_000_000 })), 'prepared');
    const reply = hollower({ id: 102, type: 'inner', thickness: 2.5, radius: 0, coarse: false });
    const next = hollower({ id: 103, type: 'prepare', positions: ball(20, 25), samples: 20_000 });
    assert.deepEqual(after(reply, next, whole), { said: SAID, stopped: false, next: 'prepared', fresh: false });
  } finally { setGeometryCore(kept); }
});

// (Mesh Master's own code is never ready for a refused allocation: it stops. As a change to it might be, its module
// here is refused an allocation as it prepares, then refuses the mesh.)
test('Mesh Master refused an allocation as it prepares, then refusing the mesh: the page\'s sentence, not the refusal; a refusal of the mesh alone keeps its own words', async () => {
  const master = await masterWorker();
  try {
    const module = moduleWithCeiling(64), exports = new WebAssembly.Instance(module).exports;
    let short = true;
    const whole = { ...exports, nv_mm_prepare: (...args) => {
      // More than its 64 MiB, asked for once.
      if (short) { short = false; exports.nv_alloc(128 << 20); }
      return exports.nv_mm_prepare(...args);
    } };
    master({ type: 'init', module });
    setGeometryCore(whole, () => new WebAssembly.Instance(module).exports);
    const open = ball(20).slice(9);
    const reply = master({ id: 111, type: 'prepare', positions: open.slice(), minAngle: 10 });
    const next = master({ id: 112, type: 'prepare', positions: open.slice(), minAngle: 10 });
    assert.deepEqual(after(reply, next, whole), { said: SAID, stopped: false, next: 'refused: The mesh is not closed: an edge has a hole beside it, more than two triangles on it, or two wound the same way.', fresh: false });
  } finally { setGeometryCore(kept); }
});

// A limit of the module's own asks for nothing, and keeps its words. Past the mesher's largest size (56 million floats:
// a cavity's mesh of some 2.7 million triangles, too much to make here) the Hollower says "The cavity is too large to
// mesh at this detail.", the words it also says when a reservation is refused (above). Its module here answers a wall
// so, as it would at that size, nothing refused: its words, then, and it goes on with the form it holds.
test('The Hollower at its mesher\'s largest size: its own words, not the page\'s sentence (a limit asks for nothing), and the module goes on whole', async () => {
  const hollower = await hollowerWorker();
  try {
    const module = moduleWithCeiling(256), exports = new WebAssembly.Instance(module).exports;
    const words = 'The cavity is too large to mesh at this detail.', bytes = new TextEncoder().encode(`${words}\0`);
    // (The words where the module keeps its last error.)
    const at = exports.nv_alloc(bytes.length);
    new Uint8Array(exports.memory.buffer, at, bytes.length).set(bytes);
    let answered = false, saying = false;
    const whole = { ...exports,
      nv_hollow_inner: (...args) => {
        if (answered) return exports.nv_hollow_inner(...args);
        answered = saying = true;
        return -1;
      },
      nv_error: () => { const pointer = saying ? at : exports.nv_error(); saying = false; return pointer; } };
    hollower({ type: 'init', module });
    setGeometryCore(whole, () => new WebAssembly.Instance(module).exports);
    assert.equal(told(hollower({ id: 121, type: 'prepare', positions: ball(20, 25), samples: 20_000 })), 'prepared');
    const reply = hollower({ id: 122, type: 'inner', thickness: 2.5, radius: 0, coarse: false });
    // The wall asked for again, of the form it holds.
    const next = hollower({ id: 123, type: 'inner', thickness: 2.5, radius: 0, coarse: false });
    assert.deepEqual(after(reply, next, whole), { said: words, stopped: false, next: 'inner', fresh: false });
  } finally { setGeometryCore(kept); }
});

// A stop of the Hollower's module as it prepares is a stop whatever stopped it, as Mesh Master's is: told in its own
// words when it is not for want of memory, and never as a refusal of the form, which the panel would show above the
// advice to repair the mesh while the worker went on with the stopped module. (As a slip in its code would stop it,
// with every allocation it asked for given.)
test('A stop of the Hollower\'s module as it prepares that is not for want of memory is told in its own words, not as a refusal of the form, and the next run is on a fresh module', async () => {
  const hollower = await hollowerWorker();
  try {
    const module = moduleWithCeiling(64);
    hollower({ type: 'init', module });
    const stopped = usedUpAt(module);
    stopped.nv_hollow_prepare = () => { throw new WebAssembly.RuntimeError('unreachable'); };
    const reply = hollower({ id: 131, type: 'prepare', positions: ball(20, 25), samples: 20_000 });
    const next = hollower({ id: 132, type: 'prepare', positions: ball(20, 25), samples: 20_000 });
    assert.deepEqual(after(reply, next, stopped), { said: 'unreachable', stopped: true, next: 'prepared', fresh: true });
  } finally { setGeometryCore(kept); }
});

// The browser says that it has no room for a buffer with a RangeError, and it throws one too when code calls itself
// too deep, which comes out of the module as it is, with no trap. Only the first is out of memory: the other keeps its
// own words. (Whether the module is whole after a call too deep is not held here: the worker goes on with it, as it
// always has.)
test('A call too deep in Mesh Master\'s module (a RangeError, as the browser\'s no room for a buffer is, but not for want of memory) is told in its own words, not the page\'s sentence', async () => {
  const master = await masterWorker();
  try {
    const module = moduleWithCeiling(64);
    master({ type: 'init', module });
    const whole = usedUpAt(module);
    const prepared = master({ id: 141, type: 'prepare', positions: ball(20), minAngle: 10 });
    assert.equal(told(prepared), 'prepared');
    whole.nv_mm_mesh = () => { throw new RangeError('Maximum call stack size exceeded'); };
    assert.equal(told(master({ id: 142, type: 'mesh', step: prepared.base })), 'Maximum call stack size exceeded');
  } finally { setGeometryCore(kept); }
});

// After a stop the worker makes a fresh copy of its module, which needs little room. Where the browser has not even
// that (it refuses the new instance its memory), the answer still goes, in the same words, and still says that what
// the worker held is gone: the panel ends the opening on it, and its next opening starts another worker. Thrown out of
// the worker instead, the failure would reach the panel as the browser's own words for it.
test('Mesh Master out of memory making a count, the browser without room even for a fresh module: the page\'s sentence all the same, and the worker holds nothing', async () => {
  const master = await masterWorker();
  try {
    const module = moduleWithCeiling(64);
    master({ type: 'init', module });
    const stopped = usedUpAt(module);
    setGeometryCore(stopped, () => { throw new RangeError('WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance'); });
    // (What the worker answers, or what came out of it in place of an answer.)
    const asked = data => { try { return master(data); } catch (error) { return { type: 'error', error: `thrown out of the worker: ${error.message}` }; } };
    const prepared = asked({ id: 151, type: 'prepare', positions: ball(40), minAngle: 10 });
    assert.equal(told(prepared), 'prepared');
    stopped.armed = 'nv_mm_mesh';
    const reply = asked({ id: 152, type: 'mesh', step: prepared.base });
    stopped.giveBack();
    // The count asked for again, of a worker that holds no mesh now.
    const again = asked({ id: 153, type: 'mesh', step: prepared.base });
    assert.deepEqual({ said: told(reply), stopped: reply.stopped === true, refusedItself: stopped.refusedItself(), again: told(again) },
      { said: SAID, stopped: true, refusedItself: true, again: 'Mesh Master holds no mesh.' });
  } finally { setGeometryCore(kept); }
});

// The browser without room for a worker's module itself, as the worker starts. Seen in the test browser on 23 December
// (the second review): with 117 memories of the module's own ceiling made on the page first, the browser refused the
// worker's new instance its memory. The worker made its module before anything was asked of it, outside its answers,
// so the refusal went out of the worker as it was, and the panel said the browser's words for it: "Mesh Master
// stopped: Uncaught RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance"
// (the Hollower likewise). Now the worker keeps the refusal and tells it to whatever is asked next, by the rule that
// tells out of memory everywhere else: the page's sentence. No module stopped (there is none), so the answer does not
// say that what the worker held is gone. Anything else that stops the start still goes out of the worker, and reaches
// the panel as before: here a module that is not one (the engine's own TypeError, no stand-in), and a RangeError that
// is not for want of memory.
// (The refusal is a stand-in, in the browser's words: to bring it about takes a hundred memories or more, and how many
// is the engine's own business.)
const NO_ROOM_FOR_A_MODULE = 'WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance';
// A worker started (its `init`) on `module`, where making an instance of anything throws `failure`, if one is given:
// what came out of the worker.
function startedOn(worker, module, failure) {
  const Instance = WebAssembly.Instance;
  if (failure) WebAssembly.Instance = function () { throw failure; };
  try { worker({ type: 'init', module }); return 'nothing'; }
  catch (error) { return `${error.name}: ${error.message}`; }
  finally { WebAssembly.Instance = Instance; }
}
// What each is asked: to prepare, as its panel asks first; then something else (a count, a wall).
for (const [name, start, prepare, more] of [
  ['Mesh Master', masterWorker, () => ({ type: 'prepare', positions: ball(20), minAngle: 10 }), { type: 'mesh', step: 0 }],
  ['The Hollower', hollowerWorker, () => ({ type: 'prepare', positions: ball(20, 25), samples: 20_000 }), { type: 'inner', thickness: 2.5, radius: 0, coarse: false }],
]) test(`${name} where the browser has no room for its module as its worker starts: the page's sentence to whatever is asked next, and nothing out of the worker; anything else that stops the start goes out of the worker as before`, async () => {
  try {
    const module = moduleWithCeiling(64), answer = reply => reply ? told(reply) : 'no answer';
    const worker = await start();
    // (No module registered, as in a worker that has just started.)
    setGeometryCore(undefined);
    const out = startedOn(worker, module, new RangeError(NO_ROOM_FOR_A_MODULE));
    const reply = worker({ id: 161, ...prepare() }), then = worker({ id: 162, ...more });
    // The others, each on a worker of its own (a worker starts once). What the engine says of a module that is not one:
    let notOne;
    try { new WebAssembly.Instance({}); } catch (error) { notOne = `${error.name}: ${error.message}`; }
    assert.match(String(notOne), /^TypeError: /);
    const others = {
      'not a module': startedOn(await start(), {}),
      'a RangeError that is not for want of memory': startedOn(await start(), module, new RangeError('Maximum call stack size exceeded')),
    };
    assert.deepEqual({ out, said: answer(reply), then: answer(then), stopped: reply?.stopped === true || then?.stopped === true, others },
      { out: 'nothing', said: SAID, then: SAID, stopped: false,
        others: { 'not a module': notOne, 'a RangeError that is not for want of memory': 'RangeError: Maximum call stack size exceeded' } });
  } finally { setGeometryCore(kept); }
});
