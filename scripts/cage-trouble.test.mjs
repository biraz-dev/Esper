import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
