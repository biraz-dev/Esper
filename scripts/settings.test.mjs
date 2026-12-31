import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

const { DEFAULT_SETTINGS, normalizeSettings, settingsError } = await load('settings-math');
const { createHistory } = await load('history');

test('a new scene is in millimetres: a 300 mm grid in 10 mm squares, and the cameras clipping from 0.25 mm to 50 m', () => {
  assert.deepEqual(DEFAULT_SETTINGS, { gridExtent: 300, gridSpacing: 10, cameraNear: .25, cameraFar: 50000, undoLimit: 100 });
  assert.deepEqual(normalizeSettings(), DEFAULT_SETTINGS);
  // Esper is millimetres: there is no unit to choose, and one kept from before is dropped.
  assert.equal('units' in normalizeSettings({ units: 'cm' }), false);
});

test('settings preserve defaults and normalize invalid saved data without changing input', () => {
  assert.deepEqual(normalizeSettings(), DEFAULT_SETTINGS);
  const input = { gridExtent: 100, gridSpacing: .1, cameraNear: .001, cameraFar: 1e7, undoLimit: 42 };
  const before = { ...input };
  assert.deepEqual(normalizeSettings(input), input); assert.deepEqual(input, before);
  const result = normalizeSettings({ gridExtent: Infinity, gridSpacing: NaN, cameraNear: 100, cameraFar: 1, undoLimit: -5 });
  assert.equal(settingsError(result), null);
  assert.equal(result.gridExtent, 300); assert.equal(result.gridSpacing, 10);
  assert.equal(result.cameraNear, .25); assert.equal(result.cameraFar, 50000); assert.equal(result.undoLimit, 0);
});

test('grid density is bounded and camera clipping requires ordered positive distances', () => {
  const state = { ...DEFAULT_SETTINGS };
  assert.match(settingsError({ ...state, gridExtent: 1000, gridSpacing: .001 }), /grid cells/);
  const normalized = normalizeSettings({ gridExtent: 1000, gridSpacing: .001 });
  assert.equal(normalized.gridSpacing, .5); assert.equal(settingsError(normalized), null);
  assert.match(settingsError({ ...state, cameraNear: 10, cameraFar: 10 }), /greater than near/);
  assert.match(settingsError({ ...state, cameraNear: 0 }), /Near clipping/);
  assert.equal(settingsError({ ...state, cameraNear: 10, cameraFar: 1e8 }), null);
});

test('undo limits accept only supported environment values', () => {
  assert.equal(settingsError({ ...DEFAULT_SETTINGS }), null);
  assert.match(settingsError({ ...DEFAULT_SETTINGS, undoLimit: 1.5 }), /whole number/);
  assert.match(settingsError({ ...DEFAULT_SETTINGS, undoLimit: 1001 }), /whole number/);
});

function historyFixture() {
  let value = 0;
  const history = createHistory(() => ({ value }), state => { value = state.value; }, state => String(state.value));
  return { history, get value() { return value; }, edit(next) { history.begin(); value = next; history.commit(); } };
}

test('history uses a runtime limit and drops oldest completed edits', () => {
  const fixture = historyFixture(); fixture.history.setLimit(2);
  for (const value of [1, 2, 3, 4]) fixture.edit(value);
  fixture.history.undo(); assert.equal(fixture.value, 3);
  fixture.history.undo(); assert.equal(fixture.value, 2);
  fixture.history.undo(); assert.equal(fixture.value, 2);
  fixture.history.redo(); assert.equal(fixture.value, 3);
  fixture.history.redo(); assert.equal(fixture.value, 4);
});

test('reducing history trims existing undo and redo; zero disables without stale restore', () => {
  const fixture = historyFixture();
  for (const value of [1, 2, 3, 4]) fixture.edit(value);
  fixture.history.setLimit(1); fixture.history.undo(); assert.equal(fixture.value, 3);
  fixture.history.undo(); assert.equal(fixture.value, 3);
  fixture.history.setLimit(0); fixture.history.redo(); assert.equal(fixture.value, 3);
  fixture.edit(5); fixture.history.undo(); assert.equal(fixture.value, 5);
  fixture.history.setLimit(2); fixture.edit(6); fixture.history.undo(); assert.equal(fixture.value, 5);
  fixture.history.setLimit(Infinity); assert.equal(fixture.history.limit, 2);
});

test('history supports null and zero snapshots with the same completed-edit semantics', () => {
  let value = null;
  const history = createHistory(() => value, state => { value = state; }, JSON.stringify);
  history.begin(); value = 0; history.commit();
  history.begin(); value = 1; history.commit();
  history.undo(); assert.equal(value, 0);
  history.undo(); assert.equal(value, null);
  history.redo(); assert.equal(value, 0);
});

// Settings → Troubleshooting says which groups always show their meshes, in
// the display's own limits (sdf-raymarch.ts, sdf-warp.ts): most graphics
// cards, the Chromebook's among them, draw up to PREVIEW_SHAPES_MORE shapes
// together, and only cards with less room stop at PREVIEW_SHAPES. The list
// is not every reason: Stats → Display names each group's.
test('the Troubleshooting hint gives the display\'s own limits: the larger number of shapes, the smaller only for some cards', async () => {
  const { readFileSync } = await import('node:fs');
  const { PREVIEW_SHAPES, PREVIEW_SHAPES_MORE, PREVIEW_VOLUMES, PREVIEW_VOLUMES_BENT, PREVIEW_VOLUMES_MORE } = await load('sdf-raymarch');
  const { PREVIEW_WARPS, PREVIEW_DEFORMERS, PREVIEW_DEFORMERS_MORE } = await load('sdf-warp');
  const source = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8');
  const hint = /id="settings-draw-meshes"[^]*?<small>([^<]*)<\/small>/.exec(source)?.[1] ?? '';
  assert.match(hint, new RegExp(`more than ${PREVIEW_SHAPES_MORE} shapes \\(${PREVIEW_SHAPES} on some graphics cards\\)`));
  assert.doesNotMatch(hint, new RegExp(`more than ${PREVIEW_SHAPES} shapes`), 'not the smaller number for every card');
  assert.match(hint, new RegExp(`more than ${PREVIEW_VOLUMES_MORE} converted meshes or Cages in one form \\(${PREVIEW_VOLUMES_BENT} where a Field or a lattice bends any part of it, ${PREVIEW_VOLUMES} on some graphics cards\\)`));
  const words = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  assert.match(hint, new RegExp(`more than ${words[PREVIEW_WARPS]} sets of deformers or ${words[PREVIEW_DEFORMERS_MORE]} deformers in all \\(${words[PREVIEW_DEFORMERS]} on some graphics cards\\)`));
  assert.match(hint, /Stats → Display says why\. Among them:/, 'some of the reasons, and where each group\'s is said');
});
