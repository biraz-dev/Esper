import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Settings → Performance and Troubleshooting choices (src/performance-choices.ts): kept per browser.
const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) };
const { defaultHelpers, helperLimit, helpersFor, storedHelpers, storeHelpers, storedPureSDF, storePureSDF, storedCompiledSDF, storeCompiledSDF, storedSharperMoving, storeSharperMoving, storedTightVolumes, storeTightVolumes, MAX_HELPERS } = await load('performance-choices');

test('Auto starts all cores but two, at most six; a choice is held between none and one per core beside the main worker', () => {
  assert.deepEqual([1, 2, 4, 8, 12, 24, 64].map(defaultHelpers), [0, 0, 2, 6, 6, 6, 6]);
  assert.deepEqual([1, 2, 4, 24, 64].map(helperLimit), [0, 1, 3, 23, MAX_HELPERS]);
  assert.equal(helpersFor(null, 24), 6);
  assert.equal(helpersFor(11, 24), 11);
  assert.equal(helpersFor(40, 24), 23, 'no more than the machine has');
  assert.equal(helpersFor(-3, 24), 0);
  assert.equal(helpersFor(2.7, 24), 2);
  assert.equal(helpersFor(NaN, 24), 6, 'a broken choice is Auto');
});

test('the choices are remembered, and anything unreadable reads as the defaults', () => {
  assert.equal(storedHelpers(), null, 'Auto at first');
  storeHelpers(9); assert.equal(storedHelpers(), 9);
  storeHelpers(null); assert.equal(storedHelpers(), null, 'Auto again');
  for (const junk of ['abc', '-2', '1e3', '']) { storage.set('esper-helpers-v1', junk); assert.equal(storedHelpers(), null, JSON.stringify(junk)); }
  storage.set('esper-helpers-v1', '500'); assert.equal(storedHelpers(), MAX_HELPERS, 'held to the most any choice starts');
  assert.equal(storedPureSDF(), true, 'the GPU draws SDF shapes at first');
  storage.set('esper-pure-sdf-v2', 'off');
  assert.equal(storedPureSDF(), true, 'a choice from when the GPU display was a mode starts over');
  storePureSDF(false); assert.equal(storedPureSDF(), false, 'drawn as meshes, they stay meshes');
  assert.equal(storage.get('esper-sdf-as-meshes-v1'), 'on');
  storePureSDF(true); assert.equal(storedPureSDF(), true);
  assert.equal(storage.has('esper-sdf-as-meshes-v1'), false, 'nothing is kept for the default');
  storage.set('esper-sdf-as-meshes-v1', 'junk'); assert.equal(storedPureSDF(), true, 'anything but on draws on the GPU');
  assert.equal(storedCompiledSDF(), true, 'each group draws with its own program at first');
  storeCompiledSDF(false); assert.equal(storedCompiledSDF(), false, 'the general shader, kept');
  storeCompiledSDF(true); assert.equal(storedCompiledSDF(), true);
  assert.equal(storage.has('esper-sdf-general-shader-v1'), false, 'nothing is kept for the default');
  assert.equal(storedSharperMoving(), true, 'sharper while moving at first');
  storeSharperMoving(false); assert.equal(storedSharperMoving(), false, 'switched off, it stays off');
  assert.equal(storage.get('esper-sharper-moving-v1'), 'off');
  storeSharperMoving(true); assert.equal(storedSharperMoving(), true);
  assert.equal(storage.has('esper-sharper-moving-v1'), false, 'nothing is kept for the default');
  assert.equal(storedTightVolumes(), true, 'converted meshes within their tighter boxes at first');
  storeTightVolumes(false); assert.equal(storedTightVolumes(), false, 'switched off, their one box, and it stays so');
  assert.equal(storage.get('esper-volume-boxes-v1'), 'off');
  storeTightVolumes(true); assert.equal(storedTightVolumes(), true);
  assert.equal(storage.has('esper-volume-boxes-v1'), false, 'nothing is kept for the default');
  storage.set('esper-volume-boxes-v1', 'junk'); assert.equal(storedTightVolumes(), true, 'anything but off keeps the boxes');
});
