import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// When a Cage's grid does not come, whose fault it is. A cage the engine refuses (a cell folded past what it
// takes, a surface it cannot make) is refused for good: asked again it would be refused again, so the reason is
// kept and the Cage takes no part. But the helper itself can be in trouble: its engine's build not fetched (the
// network down a moment), or the helper stopped. That is no fault of the cage's, so it is not kept: the helper is
// put away, the next grid asked for starts another, and a Cage looked at again asks again, after a wait that
// doubles each time (1 s, 2 s, and so on, to a minute) so that a page drawn sixty times a second does not start
// sixty helpers. An export does not wait: it asks at once, and says which Cages it left out, by name, and why.
//
// Seen failing before the change: the helper's trouble was kept as the cage's for the session (asked once, never
// again), the helper whose engine never started stayed and refused every grid after, and an export said nothing
// of the Cages it left out. And on wrong cures, each tried here: trouble not kept but asked again at once (every
// look a new helper), an export that waits out the back-off, the engine's refusals forgotten too (asked again on
// every look), and the helper put away with its grids refused as the cage's fault.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder, cageAnswer } = await load('cage-build');
const { createCageRequests } = await load('cage-requests');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown } = await load('cage-volumes');
const { cagesComing, cagesLeftOut } = await load('object-visibility');

const material = new THREE.MeshMatcapMaterial();
const cage = (form = 'box', name = 'Cage 1') => Object.assign(newCageMesh(cageForm(form), material, 'white'), { name });
/** Trouble in the helper, as the page's side of it marks it (cage-requests.ts). */
const trouble = message => Object.assign(new Error(message), { name: 'CageHelperTrouble' });
const isTrouble = error => error instanceof Error && error.name === 'CageHelperTrouble';
/** A grid as the page keeps one: only its arrays' sizes are read. */
const built = () => ({ grid: new Uint8Array(64), triangles: new Float32Array(9), points: new Float32Array(0), normals: new Float32Array(0), voxel: 1, band: 13, bounds: [0, 0, 0, 1, 1, 1] });
/** Lets the promises already settled run their handlers. */
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

/** Runs `body` with the page's clock in its hands: `clock.now` is what performance.now() reads. */
async function withClock(body) {
  const real = performance.now, clock = { now: 1000 };
  performance.now = () => clock.now;
  try { await body(clock); } finally { performance.now = real; }
}

test('a Cage whose helper was in trouble asks again after a wait that doubles, and an export asks at once', async () => {
  await withClock(async clock => {
    clearCageGrids();
    let asked = 0, failing = true;
    const told = [];
    setCageGridMaker({ build: async () => { asked++; if (failing) throw trouble('The cage engine could not be fetched (503).'); return built(); } },
      (failure, again) => told.push([failure, again]));
    const first = cage(), objects = [first];
    const look = async () => { const shown = cageShown(first); await settled(); return shown; };
    assert.equal(await look(), undefined);
    assert.equal(asked, 1);
    assert.deepEqual(told, [['The cage engine could not be fetched (503).', true]], 'told, as trouble that passes');
    // Not asked again at once: looked at again and again within the second, it waits.
    for (let i = 0; i < 5; i++) await look();
    clock.now += 999; await look();
    assert.equal(asked, 1, 'asked again within the wait');
    // After a second it asks again; in trouble again, it waits two.
    clock.now += 2; await look();
    assert.equal(asked, 2, 'not asked again after the wait');
    clock.now += 1999; await look();
    assert.equal(asked, 2, 'the second wait is not longer than the first');
    clock.now += 2; await look();
    assert.equal(asked, 3);
    // An export asks at once, whatever the wait, and says why the Cage was left out.
    assert.deepEqual(await cagesSettled(objects), [{ name: 'Cage 1', reason: 'The cage engine could not be fetched (503).' }]);
    assert.equal(asked, 4, 'the export waited out the back-off');
    // Mended: the next asking makes it, and it takes part.
    failing = false;
    assert.deepEqual(await cagesSettled(objects), []);
    assert.equal(asked, 5);
    assert.ok(cageShown(first), 'its grid shown');
  });
});

test('a cage the engine refuses is refused for good, asked once', async () => {
  await withClock(async clock => {
    clearCageGrids();
    let asked = 0;
    const told = [];
    setCageGridMaker({ build: () => { asked++; throw new Error('This cell would fold over.'); } }, (failure, again) => told.push([failure, again]));
    const first = cage(), objects = [first];
    cageShown(first); await settled();
    clock.now += 600_000; cageShown(first); await settled();
    assert.deepEqual(await cagesSettled(objects), [{ name: 'Cage 1', reason: 'This cell would fold over.' }]);
    assert.equal(asked, 1, 'asked again');
    assert.deepEqual(told, [['This cell would fold over.', undefined]]);
  });
});

// (Since stage 1c each Cage left out is named, two at most and then how many more, each reason once: "2 Cages were left
// out" named none. scripts/cage-taking-part.test.mjs has an export's own line.)
test('an export names the Cages it left out, each by its name, and why', async () => {
  clearCageGrids();
  setCageGridMaker({ build: model => { if (model.verts.length > 20) throw new Error('This cell would fold over.'); return built(); } });
  // Two copies of the Curled tentacle (its record twice), refused; a Rounded box made.
  const curl = cage('curl', 'Tentacle'), copy = Object.assign(newCageMesh(structuredClone(curl.userData.cage), material, 'white'), { name: 'Tentacle 2' }), box = cage('box', 'Box');
  assert.ok(curl.userData.cage.verts.length > 20 && box.userData.cage.verts.length <= 20);
  const left = await cagesComing([curl, box, copy]);
  assert.equal(left.map(({ name, reason }) => `${name}: ${reason}`).join(' / '), 'Tentacle: This cell would fold over. / Tentacle 2: This cell would fold over.');
  assert.equal(cagesLeftOut(left), 'Tentacle and Tentacle 2 were left out: their forms could not be made (This cell would fold over.)');
  const three = [['Cage 1', 'A.'], ['Cage 2', 'B.'], ['Cage 3', 'A.']].map(([name, reason]) => ({ name, reason }));
  assert.equal(cagesLeftOut(three), 'Cage 1 and 2 more were left out: their forms could not be made (A. B.)');
  assert.equal(cagesLeftOut(three.slice(0, 1)), 'Cage 1 was left out: its form could not be made (A.)');
  // Two reasons that are not both sentences are parted by a semicolon, a full stop between them left out. (They ran
  // together: "(a, perhaps for want of memory its grid would hold 18.0 million samples)", the review of the joined
  // branch's mends, 24 December. Seen failing before the change.)
  const two = (...reasons) => cagesLeftOut(reasons.map((reason, i) => ({ name: `Cage ${i + 1}`, reason }))).replace(/^.*\((.*)\)$/, '$1');
  assert.deepEqual([two('a', 'its b'), two('A.', 'its b'), two('a', 'B.'), two('A.', 'its b', 'C.', 'D.')], ['a; its b', 'A; its b', 'a; B.', 'A; its b; C. D.']);
  assert.equal(cagesLeftOut([]), '');
});

test('the helper answers a cage it cannot build as the cage\'s fault, and an engine that never started as its own trouble', async () => {
  const builder = await createCageBuilder({ simd: generated('cage.wasm') }, generated('sphere.wasm'), cageLab());
  const model = cageForm('box'), folded = { ...model, verts: model.verts.map(() => [0, 0, 0]) };
  const made = await cageAnswer(Promise.resolve(builder), { id: 1, model });
  assert.equal(made.type, 'built');
  const refused = await cageAnswer(Promise.resolve(builder), { id: 2, model: folded });
  assert.equal(refused.type, 'error');
  assert.equal(refused.helper, undefined, `refused: ${refused.error}`);
  const failing = Promise.reject(new Error('The cage engine could not be fetched (503).'));
  failing.catch(() => {});
  assert.deepEqual(await cageAnswer(failing, { id: 3, model }), { id: 3, type: 'error', error: 'The cage engine could not be fetched (503).', helper: true });
  assert.deepEqual(await cageAnswer(undefined, { id: 4, model }), { id: 4, type: 'error', error: 'The cage helper was not started.', helper: true });
});

test('a helper in trouble is put away, its grids refused as its trouble, and the next grid asked for starts another', async () => {
  const helpers = [];
  const start = () => {
    const helper = { sent: [], stopped: false, postMessage(message) { this.sent.push(message); }, terminate() { this.stopped = true; } };
    helpers.push(helper); return helper;
  };
  const requests = createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' });
  const model = cageForm('box');
  const first = requests.build(model), second = requests.build(model, 0.01);
  assert.equal(helpers.length, 1);
  // (One grid at a time: the second waits on the page, cage-requests.ts, and is owed all the same.)
  assert.deepEqual(helpers[0].sent.map(message => message.type), ['init', 'build']);
  assert.deepEqual([helpers[0].sent[0].simd, helpers[0].sent[0].plain], ['simd.wasm', 'plain.wasm']);
  // Its engine never started: both grids it owed refused as its trouble, and it is put away.
  helpers[0].onmessage({ data: { id: helpers[0].sent[1].id, type: 'error', error: 'The cage engine could not be fetched (503).', helper: true } });
  for (const owed of [first, second]) await assert.rejects(owed, error => isTrouble(error) && error.message === 'The cage engine could not be fetched (503).');
  assert.equal(helpers[0].stopped, true, 'the helper in trouble stays');
  // The next starts another, which refuses a cage as the cage's fault and stays.
  const third = requests.build(model);
  assert.equal(helpers.length, 2, 'no new helper started');
  helpers[1].onmessage({ data: { id: helpers[1].sent[1].id, type: 'error', error: 'This cell would fold over.' } });
  await assert.rejects(third, error => !isTrouble(error) && error.message === 'This cell would fold over.');
  assert.equal(helpers[1].stopped, false);
  // One that stops is put away the same way.
  const fourth = requests.build(model);
  helpers[1].onerror({ preventDefault() {}, message: '' });
  await assert.rejects(fourth, error => isTrouble(error) && error.message === 'The cage helper stopped.');
  assert.equal(helpers[1].stopped, true);
  const fifth = requests.build(model);
  assert.equal(helpers.length, 3);
  helpers[2].onmessage({ data: { id: helpers[2].sent[1].id, type: 'built', built: built() } });
  assert.equal((await fifth).voxel, 1);
});

// A helper that could not be started (`new Worker` refused, as where the browser takes neither the helper's Blob URL nor
// its data: URL), or not be written to, is the helper's trouble too: every grid it owed refused as that trouble, asked
// for again after the wait, and the next grid asked for tries to start another. Seen failing before the change, with
// the loading verifier's stand-in whose first start throws (the final review of 22 December, loading finding 3): the
// first grid refused with the bare error, as the cage's fault, kept for good; the grid left marked as being made, so
// every grid asked for after it waited behind it for ever, an export too. And on wrong cures, each failing here: the
// grid marked as being made only once it was sent (the first refused as the cage's fault, for good); the error caught
// and the grid refused as the helper's trouble, but still marked as being made (the rest wait for ever); the grid
// refused, those waiting behind it left waiting (never answered).
test('a helper that could not be started is the helper\'s trouble: what it owed is refused as such and asked again after the wait, and the next grid starts another', async () => {
  let starts = 0;
  const helpers = [], throwing = new Set([1]), unwritable = new Set();
  const start = () => {
    if (throwing.has(++starts)) throw new Error('A worker could not be made just then.');
    const helper = { sent: [], stopped: false, postMessage(message) {
      if (unwritable.has(helper)) throw new Error('The cage helper could not be written to.');
      helper.sent.push(message);
    }, terminate() { helper.stopped = true; } };
    helpers.push(helper); return helper;
  };
  const answer = helper => helper.onmessage({ data: { id: helper.sent.at(-1).id, type: 'built', built: built() } });
  const outcome = promise => Promise.race([promise.then(() => 'made', error => isTrouble(error) ? `trouble: ${error.message}` : `refused: ${error.message}`),
    new Promise(resolve => setTimeout(() => resolve('never answered'), 200))]);
  const requests = createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' });
  const model = cageForm('box');
  // The first start throws; the grid asked for next starts a helper, and the one after it waits its turn.
  const first = requests.build(model), second = requests.build(model), third = requests.build(model, .01);
  assert.equal(await outcome(first), 'trouble: A worker could not be made just then.');
  assert.deepEqual([starts, helpers.length], [2, 1]);
  answer(helpers[0]); await settled(); answer(helpers[0]);
  assert.deepEqual([await outcome(second), await outcome(third)], ['made', 'made']);
  // A helper that can no longer be written to, two grids waiting behind the one it is making: as it answers, the next
  // cannot be sent, and it is put away, both grids refused as its trouble.
  const fourth = requests.build(model), fifth = requests.build(model), sixth = requests.build(model);
  unwritable.add(helpers[0]); answer(helpers[0]);
  assert.deepEqual([await outcome(fourth), await outcome(fifth), await outcome(sixth)],
    ['made', 'trouble: The cage helper could not be written to.', 'trouble: The cage helper could not be written to.']);
  assert.equal(helpers[0].stopped, true, 'the helper that could not be written to stays');
  const seventh = requests.build(model);
  assert.equal(helpers.length, 2, 'the next grid starts no other helper');
  answer(helpers[1]);
  assert.equal(await outcome(seventh), 'made');
  // On the page: the first Cage, its helper not started, is in the helper's trouble, said so, and asked for again after
  // the wait, when it is made; a second Cage and an export of it are answered meanwhile, not held behind it.
  await withClock(async clock => {
    clearCageGrids();
    starts = 0; helpers.length = 0; throwing.clear(); throwing.add(1);
    const told = [];
    setCageGridMaker(createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' }), (failure, again) => told.push([failure ?? 'came', again]));
    const one = cage('box', 'Cage 1'), two = cage('curl', 'Cage 2');
    try {
      cageShown(one); await settled();
      assert.deepEqual(told, [['A worker could not be made just then.', true]], 'said as the helper\'s trouble');
      cageShown(two); await settled(); answer(helpers[0]); await settled();
      assert.ok(cageShown(two), 'the second Cage made');
      const exported = cagesSettled([two]);
      assert.deepEqual(await exported, []);
      clock.now += 1001; cageShown(one); await settled(); answer(helpers[0]); await settled();
      assert.ok(cageShown(one), 'the first Cage made after the wait');
    } finally { setCageGridMaker(undefined); }
  });
});

// That redraw asked nothing of a Cage which only the page's meshing looks at (progressive-sdf.ts, by its copies of the
// scene's shapes): the meshing had made what it was asked for, and looked no more. So a Cage hidden by its eye with a
// linked copy of it on show, and with meshes drawn any Cage not selected, never tried again: not one ask in ten minutes,
// nor as the network came back, though its words promised it (the last look at pull request #14, 24 December; so it was
// on the live site too). The page here looks as main.ts does: the meshing's update, and in the usual display, which draws
// a Cage on show from its own grid, that Cage. Seen failing before the change: every case but the usual display's Cage
// on show. Wrong cures, each run and failing here: counted only at the end of a wait, or only as the network comes back.
test('a Cage in the helper\'s trouble that only the page\'s meshing looks at tries again by itself all the same', async () => {
  const { cagesOnline, cageTroubled } = await load('cage-volumes'), { applyObjectVisibility, isObjectVisible } = await load('object-visibility');
  const { createProgressiveSDF } = await load('progressive-sdf'), { createModifiers } = await load('modifiers'), { copiedModels } = await load('scatter');
  const seen = {}, wanted = {};
  await withClock(async clock => {
    for (const gpu of [true, false]) for (const hidden of [true, false]) for (const how of ['the wait over', 'the network back']) {
      clearCageGrids();
      const one = cage(), copy = new THREE.Mesh(new THREE.BufferGeometry(), material), objects = [one, ...hidden ? [copy] : []];
      copy.userData = { kind: 'instance', parentId: null, instanceSourceId: one.uuid, shading: 'white' }; copy.name = 'Copy'; if (hidden) one.userData.hidden = true;
      let failing = false, asked = 0, jobs = 0, timers = [];
      const triangle = object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]), vertices: new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1]) });
      const display = createProgressiveSDF({}, objects, () => {}, { run: async job => { jobs++; return job.objects.map(triangle); }, cancel() {} }, () => {});
      const meshes = createModifiers(objects, () => {}, display.geometry, display.sharedEvaluation);
      if (gpu) display.setDrawn(() => { const copied = copiedModels(objects); return new Set(objects.filter(mesh => mesh === one && !copied.has(mesh))); });
      const look = () => { applyObjectVisibility(objects); display.update(false, false); meshes.update(); if (gpu && isObjectVisible(one, objects)) cageShown(one); };
      const still = async () => { for (let i = 0; i < 4; i++) { await settled(); await display.whenIdle(); look(); } };
      setCageGridMaker({ build: async () => { asked++; if (failing) throw trouble('The cage helper stopped.'); return built(); } }, look, undefined,
        (run, ms) => { const timer = { run, at: clock.now + ms }; timers.push(timer); return () => { timers = timers.filter(other => other !== timer); }; });
      try {
        look(); await still();
        failing = true; one.userData.cage = { ...one.userData.cage, blend: .3 }; look(); await still();
        const name = `${gpu ? 'usual' : 'meshes'}, ${hidden ? 'hidden, a linked copy on show' : 'on show'}, ${how}`, before = { asked, troubled: cageTroubled(one), jobs };
        // (In trouble still at its first try again, and well by the second.)
        for (const well of [false, true]) {
          failing = !well;
          if (how === 'the network back') { clock.now += 1; cagesOnline(); }
          else { const [timer] = timers.splice(0); clock.now = timer.at; timer.run(); }
          await still(); before[well ? 'then' : 'again'] = { asked, troubled: cageTroubled(one) };
        }
        // (Nothing meshed anew for a try: at first, and as the newest form came, where anything is meshed, each in two passes.)
        seen[name] = { ...before, meshed: jobs };
        const passes = gpu && !hidden ? 0 : 2;
        wanted[name] = { asked: 2, troubled: true, jobs: passes, again: { asked: 3, troubled: true }, then: { asked: 4, troubled: false }, meshed: 2 * passes };
      } finally { display.dispose(); setCageGridMaker(undefined); clearCageGrids(); }
    }
  });
  assert.deepEqual(seen, wanted);
});

// A Cage in the helper's trouble tries again by itself at the end of each wait: as it is put in trouble one timer is set,
// for the end of its wait (setCageGridMaker's `later`, the page's timer: main.ts), which asks for one redraw (its onChange,
// told that nothing came: main.ts draws the page again), in which the Cage, looked at, asks for its grid again. One
// timer for each wait, 1 s, 2 s, 4 s and on to a minute; none where the words say no try again is coming (an update of
// Esper, CAGE_RELOAD; Esper as one file in a browser too old for it, CAGE_NO_SIMD). When the network comes back (the
// window's 'online', main.ts) every Cage waiting asks at once, in one redraw, its timer called off and its trouble kept
// (the wait after goes on doubling). Nothing runs while nothing is in trouble: no timer, no redraw. Seen failing before the
// change: no timer at all (the Cage waited for the owner's next touch of the page, though its words promised a try
// again: the final review of 22 December, walk finding 2). And on wrong cures, each failing here: a timer at the first
// wait each time, not the wait earned; a timer for words that promise no try again; a timer that, run a moment before
// the page's clock says the wait is over, asks for a redraw too soon to try again, and none after; the network's return
// forgetting the trouble (the waits after it start again from a second); a redraw on the network's return with nothing
// waiting.
test('a Cage in the helper\'s trouble tries again by itself at the end of each wait, and at once when the network is back; nothing runs while nothing is in trouble', async () => {
  const { cagesOnline, cageTroubled } = await load('cage-volumes');
  const { CAGE_RELOAD, CAGE_NO_SIMD } = await load('cage-fetch');
  await withClock(async clock => {
    clearCageGrids();
    const timers = [], told = [];
    const later = (run, ms) => { const timer = { run, ms, at: clock.now + ms, off: false, rung: false }; timers.push(timer); return () => { timer.off = true; }; };
    const pending = () => timers.filter(timer => !timer.off && !timer.rung);
    /** The page's next timer runs, at its time (`early`: that many milliseconds before it). */
    const ring = async (early = 0) => {
      const [timer] = pending().sort((a, b) => a.at - b.at);
      timer.rung = true; clock.now = timer.at - early; timer.run(); await settled();
    };
    let failing = 'The cage helper stopped.', asked = 0;
    const looked = [];
    // (Told nothing, the page draws again, looking at its Cages: main.ts modifiers.update.)
    setCageGridMaker({ build: async () => { asked++; if (failing) throw trouble(failing); return built(); } },
      (failure, again, preview) => { told.push(failure ?? 'redraw'); if (!failure && !preview) for (const mesh of looked) cageShown(mesh); }, undefined, later);
    try {
      // Nothing in trouble: a Cage made at once, its one redraw as it comes, and no timer.
      failing = undefined;
      const one = cage('box', 'Cage 1'); looked.push(one);
      cageShown(one); await settled();
      assert.deepEqual([timers.length, told], [0, ['redraw']], 'a timer, or a redraw, with nothing in trouble');
      // In trouble: a timer for the end of each wait, one at a time, each asking for one redraw, in which the Cage asks
      // again; the waits doubling to a minute.
      failing = 'The cage helper stopped.'; told.length = 0;
      const two = cage('curl', 'Cage 2'); looked.push(two);
      cageShown(two); await settled();
      for (let i = 0; i < 7; i++) { assert.equal(pending().length, 1, 'one timer at a time'); await ring(); }
      assert.deepEqual([timers.map(timer => timer.ms), asked], [[1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000], 1 + 8]);
      assert.equal(told.filter(line => line === 'redraw').length, 7, 'a redraw for each wait');
      // A timer run a moment early waits that moment more, and the Cage then asks.
      await ring(.5);
      assert.deepEqual([asked, pending().map(timer => timer.ms)], [9, [.5]]);
      await ring();
      assert.equal(asked, 10, 'not asked once the wait was over');
      // The network back: asked at once, in one redraw, the timer under way called off; still in trouble meanwhile, and
      // the wait after it is twice the last.
      const calledOff = pending()[0];
      cagesOnline(); await settled();
      assert.deepEqual([calledOff.off, asked, pending().map(timer => timer.ms)], [true, 11, [60000]]);
      failing = undefined;
      clock.now += 1; cagesOnline(); await settled();
      assert.deepEqual([asked, !!cageShown(two), cageTroubled(two), pending().length], [12, true, false, 0], 'mended, at once');
      // Words that promise no try again: no timer.
      for (const words of [CAGE_RELOAD, CAGE_NO_SIMD]) {
        failing = words;
        const three = cage('handle', 'Cage 3'); three.userData.cage = { ...three.userData.cage, name: words };
        cageShown(three); await settled();
        assert.deepEqual([told.at(-1), pending().length], [words, 0], 'a timer for words that promise no try again');
      }
      // Nothing in trouble any more that waits: the network's return draws nothing.
      const before = told.length;
      clock.now += 120_000; cagesOnline();
      assert.equal(told.length, before, 'a redraw with nothing waiting');
    } finally { setCageGridMaker(undefined); clearCageGrids(); }
  });
});

// The footer as main.ts wires it, run on its own: its teller over setCageGridMaker's onChange (the code from "const
// finest" up to the sizes of new shapes, as scripts/cage-drawn-words.test.mjs runs it). What is told asks for a frame
// (invalidate), in which the page looks at the Cages left in the scene: drawn by `frame`, where one was asked for.
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
async function mainFooter(objects) {
  const { CAGE_DETAIL_LEVELS } = await load('volume-quality');
  const { isCage } = await load('grid-shape');
  const { cageDetailOf } = await load('cage-record');
  const { cageTeller } = await load('cage-fetch');
  const { lazyCageGridMaker, cageTroubled, cageWaiting, cageAwaited } = await load('cage-volumes');
  const from = '  const finest = ', to = '  // (Esper is millimetres:';
  const start = mainSource.indexOf(from), end = mainSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  const code = ts.transpileModule(mainSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/\bimport\(/g, 'importModule(');
  const page = { line: '', lines: [], frames: 0, asked: false };
  // (`changed`: what main.ts hands setCageGridMaker fifth, told as the scene's Cages change; none before it handed one.)
  let onChange, changed;
  const scope = { CAGE_DETAIL_LEVELS, objects, isCage, cageDetailOf, bytes: undefined, lazyCageGridMaker, cageTeller, cageTroubled, cageWaiting, cageAwaited,
    importModule: () => { throw new Error('The Cage\'s code was asked for.'); }, setCageGridMaker: (maker, told, back, later, left) => { onChange = told; changed = left; },
    putCageDetailBack() {}, report: line => { page.line = line; page.lines.push(line); }, modifiers: { update() {} },
    invalidate: () => { page.asked = true; }, hasActiveGesture: () => false, objectOptions: { sync() {} },
    document: { querySelector: () => ({ textContent: page.line }), querySelectorAll: () => [] } };
  new Function(...Object.keys(scope), code)(...Object.values(scope));
  assert.equal(typeof onChange, 'function');
  const frame = async () => {
    if (!page.asked) return;
    page.asked = false; page.frames++;
    for (const mesh of objects) cageShown(mesh);
    await settled();
  };
  return { onChange, changed, frame, page };
}

// A Cage in the helper's trouble that is deleted, or whose addition is undone, leaves its wait behind it, and at the
// wait's end, or as the network comes back, the page is drawn once, with nothing come. The footer took that for a form
// that had come: with no Cage left in trouble, it said "The cage helper made its form after all, and it takes part.",
// with no Cage on the page (the helper verifier of 22 December, on the page with Delete and with Undo); and where the
// Cage's Detail had changed while it was in trouble, it said so while the new level's grid was still on its way, until
// that was refused too. A level chosen in the Inspector and refused by the engine told the page the same way (since
// stage 1c's Detail), and said the same where the Cage in trouble had been deleted. Now only a form that comes takes the
// helper's trouble said back; what was said stays otherwise, as it did before the Cage tried again by itself.
// Seen failing before the change: the words that the form had come, at the wait's end of the Cage deleted. And on wrong
// cures, each failing here: the teller told to let such a redraw pass, but main.ts not handing that on; the wait's end
// let pass, but not the network's return; both, but not a level refused; the words never taken back, a form come or
// not; every Cage's trouble forgotten, and its wait called off, as the scene's Cages change (a Cage left in that trouble
// then tried again only at the owner's next touch); and nothing taken back only where no Cage is left in the scene.
test('the helper\'s trouble said is taken back only by a form that comes: not by the wait\'s end of a Cage deleted, the network\'s return, nor a level refused', async () => {
  const { cagesOnline, cageDetailChanged, cagesChanged } = await load('cage-volumes');
  const { setCageDetail, cageDetailOf } = await load('cage-record');
  const { CAGE_CODE_UNREACHED, CAGE_CAME, cageTroubleSaid } = await load('cage-fetch');
  await withClock(async clock => {
    clearCageGrids();
    const objects = [], { onChange, frame, page } = await mainFooter(objects);
    const timers = [];
    const later = (run, ms) => { const timer = { run, at: clock.now + ms, off: false, rung: false }; timers.push(timer); return () => { timer.off = true; }; };
    /** The page's next timer, if there is one, runs at its time, and the frame it asked for is drawn. */
    const ring = async () => {
      const [next] = timers.filter(timer => !timer.off && !timer.rung).sort((a, b) => a.at - b.at);
      if (!next) return;
      next.rung = true; clock.now = Math.max(clock.now, next.at); next.run(); await settled(); await frame();
    };
    // (While `failing`, the Cage's code is not fetched just now; while `refusing`, a level chosen in the Inspector is refused
    // by the engine; while `holding`, grids are held back for the test to answer. `owners`: the Cages that asked, in turn.)
    const maker = { failing: false, refusing: false, holding: false, held: [], owners: [], build(model, pixel, ask) {
      maker.owners.push(ask?.owner);
      if (maker.holding) return new Promise((resolve, reject) => maker.held.push({ resolve, reject }));
      if (maker.failing) return Promise.reject(trouble(CAGE_CODE_UNREACHED));
      return ask?.exact && maker.refusing ? Promise.reject(new Error('The engine could not make it at that level.')) : built();
    } };
    setCageGridMaker(maker, onChange, ({ mesh, from }) => setCageDetail(mesh, from), later);
    const said = cageTroubleSaid(CAGE_CODE_UNREACHED, true);
    // (Each change of the scene's objects is told, as main.ts's updateObjectCount tells it: cagesChanged.)
    /** `mesh` added to the scene, or brought back, and drawn. */
    const add = async mesh => { objects.push(mesh); cagesChanged(); cageShown(mesh); await settled(); await frame(); };
    const remove = mesh => { objects.splice(objects.indexOf(mesh), 1); cagesChanged(); };
    try {
      // Cage 1 made, taking part; Cage 2 added while the Cage's code cannot be fetched, and said so.
      const one = cage('box', 'Cage 1'), two = cage('curl', 'Cage 2');
      await add(one);
      maker.failing = true; await add(two);
      assert.equal(page.line, said);
      // Cage 2 deleted: at the end of its wait the words stay.
      remove(two);
      await ring();
      assert.equal(page.line, said, 'the wait\'s end of a Cage deleted');
      // Brought back (Undo), it asks again at once, its wait over, and is in trouble again; its addition undone, the
      // network comes back during its next wait: the words stay.
      await add(two);
      assert.equal(page.line, said);
      remove(two);
      clock.now += 10; cagesOnline(); await settled(); await frame();
      assert.equal(page.line, said, 'the network\'s return, the Cage in trouble deleted');
      // Cage 1's Extra fine chosen in the Inspector, which the engine refuses: the level put back, and the words stay.
      maker.failing = false; maker.refusing = true;
      setCageDetail(one, 'extra-fine'); cageDetailChanged(one, 'balanced'); cageShown(one); await settled(); await frame();
      assert.deepEqual([page.line, cageDetailOf(one).id], [said, 'balanced'], 'a level refused');
      // Cage 2 brought back once more, in trouble again; its Detail changed to Fine, the new grid on its way as the wait of
      // its Balanced grid ends: the words stay; and that grid refused, in the helper's trouble too, they are said again.
      maker.refusing = false; maker.failing = true;
      await add(two);
      maker.holding = true;
      setCageDetail(two, 'fine'); cageDetailChanged(two, 'balanced'); cageShown(two); await settled();
      await ring();
      assert.deepEqual([page.line, maker.held.length], [said, 1], 'the wait\'s end of its level before, the new one\'s grid on its way');
      maker.held.shift().reject(trouble(CAGE_CODE_UNREACHED)); await settled();
      assert.equal(page.line, said);
      // At the end of that wait it asks again, and its form comes: now the words are taken back, said once in all.
      maker.holding = false; maker.failing = false;
      await ring();
      assert.ok(cageShown(two), 'Cage 2 made at Fine');
      assert.deepEqual([page.line, page.lines.filter(line => line === CAGE_CAME).length], [CAGE_CAME, 1], 'taken back as the form came, and only then');
      // Cage 3 and Cage 4 added in that trouble, and Cage 4 deleted: Cage 3 still tries again by itself at the end of its
      // wait, and the words, true of it, stay.
      maker.failing = true;
      const three = cage('handle', 'Cage 3'), four = cage('horns', 'Cage 4');
      await add(three); await add(four);
      remove(four);
      const asks = () => maker.owners.filter(owner => owner === three.uuid).length, before = asks();
      await ring();
      assert.deepEqual([asks() - before, page.line], [1, said], 'Cage 3 tried again by itself, Cage 4 deleted beside it');
    } finally { setCageGridMaker(undefined); clearCageGrids(); }
  });
});

/** A scene of Cages under the footer as main.ts wires it (mainFooter), the page's clock and timer in the test's hands.
 * `add` and `remove` change the scene's objects, and `undone` puts others in their place at once (as an Undo makes them
 * anew), each told as main.ts's updateObjectCount tells it (cagesChanged); `ring` runs the page's next timer and draws
 * the frame it asked for. The maker: `fails(owner)`, whether the Cage's code is not fetched just now for the Cage that
 * asks; while `holding`, grids are held back for the test to answer (`held`); `owners`, the Cages that asked, in turn.
 * `hooked`: whether what main.ts hands setCageGridMaker for a change of the scene's Cages is handed on to it (the
 * footer's line then follows the Cages it speaks of). */
async function footerScene(clock, hooked) {
  const { cagesChanged } = await load('cage-volumes');
  const { setCageDetail } = await load('cage-record');
  const { CAGE_CODE_UNREACHED } = await load('cage-fetch');
  clearCageGrids();
  const objects = [], { onChange, changed, frame, page } = await mainFooter(objects);
  const timers = [];
  const later = (run, ms) => { const timer = { run, at: clock.now + ms, off: false, rung: false }; timers.push(timer); return () => { timer.off = true; }; };
  const ring = async () => {
    const [next] = timers.filter(timer => !timer.off && !timer.rung).sort((a, b) => a.at - b.at);
    if (!next) return;
    next.rung = true; clock.now = Math.max(clock.now, next.at); next.run(); await settled(); await frame();
  };
  const maker = { fails: () => false, holding: false, held: [], owners: [], build(model, pixel, ask) {
    maker.owners.push(ask?.owner);
    if (maker.holding) return new Promise((resolve, reject) => maker.held.push({ resolve, reject }));
    return maker.fails(ask?.owner) ? Promise.reject(trouble(CAGE_CODE_UNREACHED)) : built();
  } };
  setCageGridMaker(maker, onChange, ({ mesh, from }) => setCageDetail(mesh, from), later, hooked ? changed : undefined);
  const add = async mesh => { objects.push(mesh); cagesChanged(); cageShown(mesh); await settled(); await frame(); };
  const remove = mesh => { objects.splice(objects.indexOf(mesh), 1); cagesChanged(); };
  const undone = meshes => { objects.splice(0, objects.length, ...meshes); cagesChanged(); };
  return { objects, page, frame, ring, maker, add, remove, undone, end: () => { setCageGridMaker(undefined); clearCageGrids(); } };
}
/** Runs `body` in a scene of its own (footerScene). */
const inScene = (hooked, body) => withClock(async clock => { const at = await footerScene(clock, hooked); try { await body(at); } finally { at.end(); } });
/** `mesh` as an Undo makes it anew: another object under the same id, with the same record, at `level` (its own, if
 * none is given). */
const { setCageDetail: setLevel, cageDetailOf: levelOf } = await load('cage-record');
const anew = (mesh, level = levelOf(mesh).id) => {
  const made = Object.assign(newCageMesh(structuredClone(mesh.userData.cage), material, 'white'), { name: mesh.name, uuid: mesh.uuid });
  setLevel(made, level);
  return made;
};

// "The cage helper made its form after all, and it takes part." is said only when a Cage the helper's trouble was said
// of, and that is still in the scene, has its form. Before, any form made took the words back once no Cage of the
// scene was in that trouble: so a Cage in trouble deleted while its retry was on its way was said to have come as that
// form arrived, with no such Cage in the scene (the helper's second verifier, 22 December: the request of a deleted Cage
// is not called off); so was one deleted while it waited, as soon as any other Cage's form was made; and a Cage whose
// Detail was changed in that trouble was said to have come by another Cage's form, before its own. Now the footer
// keeps the Cages its trouble line speaks of, by their ids (cage-fetch.ts cageTeller, told by main.ts which of the
// scene's Cages are in that trouble, and which still wait for their own forms), and takes the words back only once one
// of them is still there and none of them still waits.
// Here with what main.ts hands on for a change of the scene's Cages left out, so that the rule stands by itself (with
// it, the line has gone with the Cage before the form arrives: the test after this one).
//
// Seen failing before the change: said in each of the first three cases, and early in the last. And on wrong cures,
// each failing here: nothing taken back only while no Cage at all is left in the scene, in place of the Cages kept
// (the verifier's own cure: still said beside a Cage that takes part, by another Cage's form, and early); the Cages
// spoken of counted afresh at each trouble said (a Cage dragged to a new pose while another came into that trouble is
// never said to have come); the words taken back while a Cage they speak of still waits for its own form (said early);
// and the trouble forgotten there, not kept (its own form then comes with nothing said).
test('a Cage in the helper\'s trouble is said to have come only once it has its form and is still in the scene: not one deleted, with its retry on its way, beside another Cage or by another Cage\'s form, nor one whose own form is still to come', async () => {
  const { startCageDrag, endCageDrag, cageDetailChanged } = await load('cage-volumes');
  const { setCageDetail } = await load('cage-record');
  const { CAGE_CODE_UNREACHED, CAGE_CAME, cageTroubleSaid } = await load('cage-fetch');
  const said = cageTroubleSaid(CAGE_CODE_UNREACHED, true), came = at => at.page.lines.filter(line => line === CAGE_CAME).length;
  // (Every case is run, and those that went wrong are listed together.)
  const wrong = [], expect = (what, got, wanted) => { if (JSON.stringify(got) !== JSON.stringify(wanted)) wrong.push(`${what}: ${JSON.stringify(got)}`); };
  // Deleted while its retry is on its way, alone in the scene or beside a Cage that takes part: the form that comes
  // is no Cage's of the scene.
  for (const beside of [false, true]) await inScene(false, async at => {
    if (beside) await at.add(cage('handle', 'Cage 0'));
    const one = cage('box', 'Cage 1');
    at.maker.fails = () => true; await at.add(one);
    assert.equal(at.page.line, said);
    at.maker.fails = () => false; at.maker.holding = true;
    await at.ring();
    assert.equal(at.maker.held.length, 1, 'its retry on its way');
    at.remove(one);
    at.maker.held.shift().resolve(built()); await settled(); await at.frame();
    expect(`deleted with its retry on its way${beside ? ', beside a Cage that takes part' : ', no other Cage in the scene'}`, [came(at), at.page.line], [0, said]);
  });
  // Deleted while it waits; then another Cage, never in that trouble, has a new form made (Fine chosen for it).
  await inScene(false, async at => {
    const zero = cage('handle', 'Cage 0'), one = cage('box', 'Cage 1');
    await at.add(zero);
    at.maker.fails = () => true; await at.add(one);
    at.remove(one);
    at.maker.fails = () => false;
    setCageDetail(zero, 'fine'); cageShown(zero); await settled(); await at.frame();
    assert.equal(at.maker.owners.at(-1), zero.uuid, 'the other Cage\'s new form made');
    expect('deleted while it waited, then another Cage\'s new form made', [came(at), at.page.line], [0, said]);
  });
  // The words are still taken back for a Cage that stays. Two in that trouble, one deleted: the other's form comes at
  // the end of its wait, and is said, once.
  await inScene(false, async at => {
    const two = cage('curl', 'Cage 2'), three = cage('horns', 'Cage 3');
    at.maker.fails = () => true; await at.add(two); await at.add(three);
    at.remove(three);
    at.maker.fails = () => false;
    await at.ring();
    expect('two in that trouble, one deleted, the other\'s form come', [!!cageShown(two), came(at), at.page.line], [true, 1, CAGE_CAME]);
  });
  // And they speak of every Cage that was in that trouble since they were first said. Cage 4 in trouble, then its
  // points dragged to a new pose, so that its own grid is no longer the one that failed, while Cage 5 comes into that
  // trouble and is deleted: Cage 4 let go, its form comes, and is said.
  await inScene(false, async at => {
    const four = cage('box', 'Cage 4'), five = cage('curl', 'Cage 5');
    at.maker.fails = () => true; await at.add(four);
    at.maker.fails = owner => owner === five.uuid;
    startCageDrag(four, .01);
    four.userData.cage = { ...four.userData.cage, verts: four.userData.cage.verts.map((point, i) => i ? point : [point[0] + .05, point[1], point[2]]) };
    cageShown(four); await settled();
    await at.add(five);
    assert.equal(at.page.line, said);
    at.remove(five);
    endCageDrag(four); await settled(); await at.frame();
    expect('a Cage in that trouble dragged to a new pose, another in it deleted, the first let go and made', [came(at), at.page.line], [1, CAGE_CAME]);
  });
  // Nor are they taken back early. Cage 6 in that trouble, then Fine chosen for it, its new grid on its way; Cage 7,
  // never in that trouble, has a new form made first: nothing is said yet. Cage 6's form comes: said, once.
  await inScene(false, async at => {
    const six = cage('box', 'Cage 6'), seven = cage('handle', 'Cage 7');
    await at.add(seven);
    at.maker.fails = () => true; await at.add(six);
    at.maker.fails = () => false; at.maker.holding = true;
    setCageDetail(six, 'fine'); cageDetailChanged(six, 'balanced'); cageShown(six); await settled();
    setCageDetail(seven, 'fine'); cageDetailChanged(seven, 'balanced'); cageShown(seven); await settled();
    assert.deepEqual(at.maker.owners.slice(-2), [six.uuid, seven.uuid], 'both on their way');
    at.maker.held.pop().resolve(built()); await settled(); await at.frame();
    expect('another Cage\'s form made while the Cage that was in that trouble still waits for its own', [came(at), at.page.line], [0, said]);
    at.maker.held.pop().resolve(built()); await settled(); await at.frame();
    expect('then its own form made', [came(at), at.page.line], [1, CAGE_CAME]);
  });
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// The helper's trouble line goes with the Cages it speaks of (the lead's pick). Before, after a Cage in trouble was
// deleted the footer went on saying that it "takes no part until it tries again", until the page's next message, with
// no such Cage in the scene (the helper's second verifier, 22 December; and likewise once the first of two in trouble
// had come and the second was deleted, or a level chosen in that trouble was undone, or changed back, to one whose
// grid is kept). Now each change of the page's Cages is told to the footer (cage-volumes.ts cagesChanged: the scene's
// objects changed, or a Detail chosen; main.ts hands setCageGridMaker what the footer's teller does then): once the
// line is true of no Cage of the scene, it goes, if it still shows; a line of the page's own is never touched, so what
// the delete itself says, which comes after, stays. A Cage brought back by Undo, still in that trouble, has its line
// again, if nothing else was said meanwhile, and its form is said to have come if it then comes. The trouble of a Cage
// deleted before the helper answered is said of no Cage, so it is not said (that of a Cage dragged on before the helper
// answered still is: it is in the scene). While another Cage is still in that trouble the line stays, also a copy
// pasted of the Cage deleted, whose form is then said to have come; and it stays while a Cage it speaks of still waits
// for its own form (a Detail chosen in that trouble, its new level's grid on its way), whatever else changes.
//
// Seen failing before the change: the line stayed in each case, and the trouble of a deleted Cage was said. And on
// wrong cures, each failing here: the line taken away at any change while it stands (another Cage still in that
// trouble); taken away whatever the footer shows (a line of the page's own lost); forgotten as it goes (a Cage brought
// back says nothing); brought back with no Cage in that trouble; said again over a line of the page's own; gone while a
// Cage it speaks of still waits for its own form; a Detail chosen not told (the level it had chosen again leaves the
// line); only the Cage that asked spoken of (a copy's form comes with nothing said); the trouble of a Cage no longer
// in the scene said all the same; a trouble not said whenever no Cage of the scene is in it (a Cage dragged on before
// the helper answered is told nothing); and the Cage that asked not counted among those the line speaks of, or its id
// not handed on with its trouble (its form comes with nothing said).
test('the helper\'s trouble line goes with the last Cage it speaks of, comes back with it, and leaves the page\'s own lines alone', async () => {
  const { cageDetailChanged, startCageDrag, endCageDrag } = await load('cage-volumes');
  const { setCageDetail } = await load('cage-record');
  const { CAGE_CODE_UNREACHED, CAGE_CAME, cageTroubleSaid } = await load('cage-fetch');
  const said = cageTroubleSaid(CAGE_CODE_UNREACHED, true), came = at => at.page.lines.filter(line => line === CAGE_CAME).length;
  const OWN = 'Delete · A line of the page\'s own';
  // (Every case is run, and those that went wrong are listed together.)
  const wrong = [], expect = (what, got, wanted) => { if (JSON.stringify(got) !== JSON.stringify(wanted)) wrong.push(`${what}: ${JSON.stringify(got)}`); };
  // Deleted: its line goes. Brought back by Undo while it still waits: its line again, nothing asked; and at the end
  // of its wait its form comes, and is said.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    at.maker.fails = () => true; await at.add(one);
    assert.equal(at.page.line, said);
    at.remove(one);
    expect('a Cage in that trouble deleted', at.page.line, '');
    const asks = at.maker.owners.length;
    await at.add(anew(one));
    expect('brought back by Undo, still waiting', [at.page.line, at.maker.owners.length - asks], [said, 0]);
    at.maker.fails = () => false;
    await at.ring();
    expect('brought back, its form come at the end of its wait', [came(at), at.page.line], [1, CAGE_CAME]);
  });
  // Deleted, and then a Cage added that takes part: the line, gone, does not come back with no Cage in that trouble.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    at.maker.fails = () => true; await at.add(one);
    at.remove(one);
    at.maker.fails = () => false;
    const two = cage('handle', 'Cage 2');
    await at.add(two);
    expect('a Cage that takes part added after the line had gone', [!!cageShown(two), at.page.line], [true, '']);
  });
  // Deleted, and the page has said a line of its own since: brought back, its line is not said over that one.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    at.maker.fails = () => true; await at.add(one);
    at.remove(one);
    at.page.line = OWN;
    await at.add(anew(one));
    expect('brought back after the page said a line of its own', at.page.line, OWN);
  });
  // Deleted while its retry is on its way; what the delete says of its own comes after (main-arrange.ts), and stays
  // as that form arrives.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    at.maker.fails = () => true; await at.add(one);
    at.maker.fails = () => false; at.maker.holding = true;
    await at.ring();
    assert.equal(at.maker.held.length, 1, 'its retry on its way');
    at.remove(one);
    expect('deleted with its retry on its way', at.page.line, '');
    at.page.line = OWN;
    at.maker.held.shift().resolve(built()); await settled(); await at.frame();
    expect('what the delete said, as the deleted Cage\'s form arrives', [came(at), at.page.line], [0, OWN]);
  });
  // The page has said a line of its own since the trouble: a deletion leaves it.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    at.maker.fails = () => true; await at.add(one);
    at.page.line = OWN;
    at.remove(one);
    expect('deleted after the page said a line of its own', at.page.line, OWN);
  });
  // Two in that trouble: the first comes at the end of its wait, the second, in trouble again, is deleted.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1'), two = cage('curl', 'Cage 2');
    at.maker.fails = () => true; await at.add(one); await at.add(two);
    at.maker.fails = owner => owner === two.uuid;
    await at.ring();
    assert.deepEqual([!!cageShown(one), at.page.line], [true, said], 'the first come, the second still in that trouble');
    at.remove(two);
    expect('the first of two come, the second deleted', at.page.line, '');
  });
  // Fine chosen while the helper is in trouble, the Cage still drawn at Balanced; then undone, the Cage made anew at
  // Balanced, whose grid is kept: nothing is in that trouble any more.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    await at.add(one);
    at.maker.fails = () => true;
    setCageDetail(one, 'fine'); cageDetailChanged(one, 'balanced'); cageShown(one); await settled(); await at.frame();
    assert.equal(at.page.line, cageTroubleSaid(CAGE_CODE_UNREACHED, true, true));
    at.undone([anew(one, 'balanced')]);
    expect('a level chosen in that trouble, undone to one whose grid is kept', at.page.line, '');
  });
  // The same, the level it had chosen again by hand: a Detail chosen is told too.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    await at.add(one);
    at.maker.fails = () => true;
    setCageDetail(one, 'fine'); cageDetailChanged(one, 'balanced'); cageShown(one); await settled(); await at.frame();
    assert.equal(at.page.line, cageTroubleSaid(CAGE_CODE_UNREACHED, true, true));
    const asks = at.maker.owners.length;
    setCageDetail(one, 'balanced'); cageDetailChanged(one, 'fine');
    expect('a level chosen in that trouble, then the level it had chosen again', [at.page.line, at.maker.owners.length - asks], ['', 0]);
  });
  // Deleted before the helper has answered: its trouble, when it comes, is said of no Cage.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    at.maker.holding = true; await at.add(one);
    at.remove(one);
    at.maker.held.shift().reject(trouble(CAGE_CODE_UNREACHED)); await settled(); await at.frame();
    expect('the trouble of a Cage deleted before the helper answered', [at.page.lines.length, at.page.line], [0, '']);
  });
  // Two in that trouble, one deleted: the line, true of the other, stays. And a Detail chosen for that one: the line
  // stays while its new level's grid is on its way.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1'), two = cage('curl', 'Cage 2');
    at.maker.fails = () => true; await at.add(one); await at.add(two);
    at.remove(one);
    expect('one of two in that trouble deleted', at.page.line, said);
    at.maker.holding = true;
    setCageDetail(two, 'fine'); cageDetailChanged(two, 'balanced'); cageShown(two); await settled();
    expect('a Detail chosen for a Cage in that trouble, its grid on its way', [at.page.line, at.maker.held.length], [said, 1]);
    // And while it is on its way, another Cage added: the line, which speaks of a Cage still waiting, stays; that
    // Cage's form made, it is taken back.
    await at.add(cage('handle', 'Cage 3'));
    expect('a Cage added while a Cage the line speaks of waits for its new level\'s grid', at.page.line, said);
    at.maker.held.shift().resolve(built()); await settled(); await at.frame();
    expect('that grid made', [came(at), at.page.line], [1, CAGE_CAME]);
  });
  // A copy pasted of a Cage in that trouble (its record's grid is the same one, so it is in that trouble with nothing
  // asked and nothing said), and the Cage itself deleted: the line stays, true of the copy, and the copy's form, come
  // at the end of the wait, is said.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1'), copy = Object.assign(newCageMesh(structuredClone(one.userData.cage), material, 'white'), { name: 'Cage 2' });
    at.maker.fails = () => true; await at.add(one);
    const asks = at.maker.owners.length;
    await at.add(copy);
    assert.equal(at.maker.owners.length, asks, 'the copy asks for nothing while the wait lasts');
    at.remove(one);
    expect('a copy pasted of a Cage in that trouble, the Cage deleted', at.page.line, said);
    at.maker.fails = () => false;
    await at.ring();
    expect('the copy\'s form come', [!!cageShown(copy), came(at), at.page.line], [true, 1, CAGE_CAME]);
  });
  // Dragged on before the helper has answered: its trouble, when it comes, is that of a Cage of the scene, though the
  // grid that failed is no longer its own. It is said; and the Cage let go, its form made, it is taken back.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1');
    at.maker.holding = true; await at.add(one);
    const first = at.maker.held.shift();
    at.maker.holding = false;
    startCageDrag(one, .01);
    one.userData.cage = { ...one.userData.cage, verts: one.userData.cage.verts.map((point, i) => i ? point : [point[0] + .05, point[1], point[2]]) };
    cageShown(one); await settled();
    first.reject(trouble(CAGE_CODE_UNREACHED)); await settled(); await at.frame();
    expect('the trouble of a Cage dragged on before the helper answered', at.page.line, said);
    endCageDrag(one); await settled(); await at.frame();
    expect('let go, its form made', [came(at), at.page.line], [1, CAGE_CAME]);
  });
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('the Cages\' grids kept on the page that no Cage shows come to 256 MiB at most, those used longest ago making way', async () => {
  // (docs/cage-in-esper.md, section 4: "those no Cage shows up to 256 MiB", 128 MiB in stage 1, raised as the plan's
  // fallback once an Undo through ten drags at Extra fine found the grids of its last steps made way for:
  // cage-levels.test.mjs.) Grids of known sizes, each for a box with one point moved its own way; kept or made again is
  // told by whether the maker is asked again. Seen failing on the cap as it was, 128 MiB, and on caps a byte under and a
  // byte over 256 MiB.
  clearCageGrids();
  const MiB = 1024 * 1024, sizes = [64 * MiB, 64 * MiB, 64 * MiB, 64 * MiB, 1];
  let asked = 0;
  setCageGridMaker({ build: model => { asked++; return { ...built(), grid: { byteLength: sizes[Math.round(model.verts[0][2] * 100)] }, triangles: { byteLength: 0 } }; } });
  const box = cageForm('box'), cages = sizes.map((_, i) => newCageMesh({ ...box, verts: box.verts.map((p, n) => n ? p : [p[0], p[1], i / 100]) }, material, 'white'));
  const [a, b, c, d, e] = cages;
  for (const one of [a, b, c, d]) await cagesSettled([one]);
  // Four of 64 MiB: 256 MiB, all kept.
  await cagesSettled([a, b, c, d]);
  assert.equal(asked, 4, 'a grid made way within 256 MiB');
  // One byte more: the one used longest ago (a) makes way, the rest stay.
  await cagesSettled([e]);
  await cagesSettled([b, c, d, e]);
  assert.equal(asked, 5, 'more than the one used longest ago made way');
  await cagesSettled([a]);
  assert.equal(asked, 6, 'kept past 256 MiB');
});

test('the trouble line is said of a Cage left in the scene that shares the form a deleted one asked for, and never where no Cage is in that trouble', async () => {
  const { cageDetailChanged, startCageDrag, endCageDrag, cageTroubled } = await load('cage-volumes');
  const { setCageDetail } = await load('cage-record');
  const { CAGE_CODE_UNREACHED, cageTroubleSaid } = await load('cage-fetch');
  const said = cageTroubleSaid(CAGE_CODE_UNREACHED, true);
  // Deleted before the helper answers, its copy left waiting for the same form: the trouble is said.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1'), copy = cage('box', 'Cage 2'); at.maker.holding = true; await at.add(one); await at.add(copy);
    at.undone([copy]); await at.frame(); at.maker.held.shift().reject(trouble(CAGE_CODE_UNREACHED)); await settled(); await at.frame();
    assert.deepEqual([cageTroubled(copy), at.page.line], [true, said], 'the copy left in that trouble, nothing said');
  });
  // Its level chosen and undone before the helper answers: no Cage is in that trouble, and nothing is said.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1'); await at.add(one);
    at.maker.holding = true; setCageDetail(one, 'fine'); cageDetailChanged(one, 'balanced'); cageShown(one); await settled();
    at.undone([anew(one, 'balanced')]); await settled(); await at.frame(); at.maker.held.shift().reject(trouble(CAGE_CODE_UNREACHED)); await settled(); await at.frame();
    assert.deepEqual([at.objects.some(cageTroubled), at.page.line], [false, ''], 'said with no Cage in that trouble');
  });
  // In that trouble, dragged back to a pose whose form is kept: the line goes by the end of its wait.
  await inScene(true, async at => {
    const one = cage('box', 'Cage 1'), first = one.userData.cage; await at.add(one); at.maker.fails = () => true;
    at.maker.build = (build => (model, pixel, ask) => pixel ? Promise.resolve(built()) : build(model, pixel, ask))(at.maker.build);
    startCageDrag(one, .01); one.userData.cage = { ...first, verts: first.verts.map((p, i) => i ? p : [p[0] + .05, p[1], p[2]]) }; cageShown(one); await settled(); endCageDrag(one); await settled(); await at.frame();
    assert.equal(cageTroubled(one), true);
    startCageDrag(one, .01); one.userData.cage = first; cageShown(one); endCageDrag(one); await settled(); await at.frame(); await at.ring(); await at.frame();
    assert.deepEqual([cageTroubled(one), at.page.line], [false, ''], 'the line kept with no Cage in that trouble');
  });
});
