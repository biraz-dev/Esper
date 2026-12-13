import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { installPage } from './page-stand-in.mjs';

// The environments a studio can be lit by (src/environments.ts), on a
// stand-in page: an image of your own chosen last is the one used, whichever
// is read first; one that could not be kept says so and leaves no earlier
// image in its place.

const { encodeRGBE } = await load('environment-map');
const KEY = 'esper-your-image-v1';
/** A small panorama of one colour as a Radiance file, read after `wait` ms. */
const picture = (name, colour, wait = 0) => {
  const width = 64, height = 32, data = new Float32Array(width * height * 3);
  for (let i = 0; i < data.length; i += 3) data.set(colour, i);
  const bytes = encodeRGBE({ width, height, data });
  return { name, size: bytes.length, arrayBuffer: () => new Promise(resolve => setTimeout(() => resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), wait)) };
};
// (How red an environment is: its level 0's first texel.)
const red = map => map.levels[0].data[0] / (map.levels[0].data[2] + 1e-9);

test('of two images of your own chosen one after the other, the one chosen last is used and kept', async () => {
  const page = installPage();
  try {
    const { createEnvironments } = await load('environments');
    const ready = [], environments = createEnvironments(id => ready.push(id));
    // The first takes longer to read than the second.
    const first = environments.load(picture('first-red.hdr', [4, 0.2, 0.2], 40)), second = environments.load(picture('second-blue.hdr', [0.2, 0.2, 4], 5));
    // (Each says whether its image was the one used: the sheet chooses "your own" only for that one.)
    assert.deepEqual(await Promise.all([first, second]), [false, true]);
    assert.equal(environments.customName, 'second-blue.hdr');
    assert.ok(red(environments.get('custom')) < 0.2, 'the blue one lights');
    assert.equal(JSON.parse(page.store.get(KEY)).name, 'second-blue.hdr');
    assert.deepEqual(ready, ['custom'], 'told of once');
    assert.deepEqual(environments.status('custom'), { loading: false, error: null, note: null });
  } finally { page.remove(); }
});

test('an image of your own that cannot be kept is used for the session, says so, and leaves no earlier one in its place', async () => {
  const earlier = installPage();
  let kept;
  try {
    const { createEnvironments } = await load('environments');
    await createEnvironments(() => {}).load(picture('old.hdr', [1, 1, 1]));
    kept = earlier.store.get(KEY);
  } finally { earlier.remove(); }
  // Storage with room for the earlier image and no more.
  const page = installPage({ stored: { [KEY]: kept }, quota: KEY.length + kept.length + 10 });
  try {
    const { createEnvironments } = await load('environments');
    const environments = createEnvironments(() => {});
    assert.equal(environments.customName, 'old.hdr');
    // (A picture that does not pack as small: a different colour a texel.)
    const width = 64, height = 32, data = Float32Array.from({ length: width * height * 3 }, (_, i) => 0.1 + ((i * 2654435761) % 1000) / 500);
    const bytes = encodeRGBE({ width, height, data });
    await environments.load({ name: 'new.hdr', size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
    assert.equal(environments.customName, 'new.hdr');
    assert.ok(environments.get('custom'), 'used now');
    assert.match(environments.status('custom').note, /this session/);
    assert.equal(page.store.has(KEY), false, 'the earlier image does not come back in its place');
    // One that fits is kept, and the note goes.
    page.store.clear();
    await environments.load(picture('small.hdr', [1, 1, 1]));
    assert.equal(environments.status('custom').note, null);
    assert.equal(JSON.parse(page.store.get(KEY)).name, 'small.hdr');
  } finally { page.remove(); }
});

// Settings' own key, as settings.ts keeps them (that module needs the page to run).
const SETTINGS_KEY = /const storageKey = '([^']+)'/.exec(readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8'))[1];
// The Settings' key before Esper was millimetres, under which an earlier build kept an image of your own too.
const EARLIER_SETTINGS_KEY = 'esper-environment-v1';

test('an image of your own and the Settings are kept apart: neither wipes the other', async () => {
  const { normalizeSettings } = await load('settings-math');
  // The Settings as settings.ts writes them and reads them back.
  const mine = normalizeSettings({ gridExtent: 400, gridSpacing: 10, undoLimit: 300 });
  const settings = () => normalizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') ?? {});
  const page = installPage({ stored: { [SETTINGS_KEY]: JSON.stringify(mine) } });
  try {
    const { createEnvironments } = await load('environments');
    // An image loaded: the Settings stay.
    await createEnvironments(() => {}).load(picture('window.hdr', [1, 1, 1]));
    assert.deepEqual(settings(), mine, 'the Settings survive an image of your own');
    // The Settings written (a project opened, a field changed, Reset settings): the image stays.
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...mine, gridExtent: 500 }));
    const again = createEnvironments(() => {});
    assert.equal(again.customName, 'window.hdr'); assert.ok(again.get('custom'), 'and lights');
    assert.equal(settings().gridExtent, 500);
  } finally { page.remove(); }
  // An image with no room to be kept takes nothing else with it.
  const text = JSON.stringify(mine), full = installPage({ stored: { [SETTINGS_KEY]: text }, quota: SETTINGS_KEY.length + text.length + 100 });
  try {
    const { createEnvironments } = await load('environments');
    const environments = createEnvironments(() => {});
    await environments.load(picture('big.hdr', [1, 1, 1]));
    assert.match(environments.status('custom').note, /this session/);
    assert.equal(full.store.get(SETTINGS_KEY), text, 'the Settings are as they were');
  } finally { full.remove(); }
});

test('an image of your own kept under the Settings\' key by an earlier build is moved to its own, so the Settings written next leave it be', async () => {
  const width = 64, height = 32, data = new Float32Array(width * height * 3).fill(1);
  // As that build kept it: its name and its panorama, in base64, under the Settings' key.
  const record = JSON.stringify({ name: 'old.hdr', hdr: Buffer.from(encodeRGBE({ width, height, data })).toString('base64') });
  const page = installPage({ stored: { [EARLIER_SETTINGS_KEY]: record } });
  try {
    const { createEnvironments } = await load('environments');
    const environments = createEnvironments(() => {});
    assert.equal(environments.customName, 'old.hdr'); assert.ok(environments.get('custom'));
    assert.equal(page.store.get(KEY), record, 'the same record, under its own key');
    assert.equal(page.store.has(EARLIER_SETTINGS_KEY), false, 'the Settings\' key left to them');
    // The Settings written: the image is still kept, and the Settings too.
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ gridExtent: 400 }));
    const again = createEnvironments(() => {});
    assert.equal(again.customName, 'old.hdr'); assert.ok(again.get('custom'));
    assert.equal(page.store.get(SETTINGS_KEY), JSON.stringify({ gridExtent: 400 }));
  } finally { page.remove(); }
  // Settings under their keys are left where they are, as they are.
  for (const key of [EARLIER_SETTINGS_KEY, SETTINGS_KEY]) {
    const settings = JSON.stringify({ units: 'cm', gridExtent: 40 }), plain = installPage({ stored: { [key]: settings } });
    try {
      const { createEnvironments } = await load('environments');
      assert.equal(createEnvironments(() => {}).customName, null);
      assert.deepEqual([...plain.store], [[key, settings]]);
    } finally { plain.remove(); }
  }
});

// Reading an environment (src/environment-read.ts): one function, run on a
// worker where the page gives one (environment-reader.ts) and on the page
// otherwise, so both give the same map.
test('an environment read off the page is the one read on it: the same map, the same panorama kept, the same refusals', async () => {
  const { readEnvironment, readBuffers, KEPT_WIDTH } = await load('environment-read');
  const { decodeRGBE, prefilterEnvironment, resize, toPanorama } = await load('environment-map');
  const width = 64, height = 32, data = Float32Array.from({ length: width * height * 3 }, (_, i) => 0.05 + ((i * 2654435761) % 1000) / 400);
  const bytes = encodeRGBE({ width, height, data }), buffer = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  // A bundled one: its file's bytes, prefiltered as they are.
  const read = readEnvironment({ bytes: buffer() }), direct = prefilterEnvironment(decodeRGBE(bytes));
  assert.deepEqual(read.map, direct); assert.equal(read.kept, undefined);
  // An image of your own: unwrapped or refused by its shape, and its panorama kept, KEPT_WIDTH wide.
  const own = readEnvironment({ bytes: buffer(), width: 2048, anyShape: true, keep: true }), panorama = toPanorama(decodeRGBE(bytes, 2048));
  assert.deepEqual(own.map, prefilterEnvironment(panorama)); assert.deepEqual(own.kept, encodeRGBE(resize(panorama, KEPT_WIDTH)));
  assert.deepEqual(readEnvironment({ picture: { width, height, data }, anyShape: true }).map, prefilterEnvironment({ width, height, data }));
  const strip = encodeRGBE({ width: 48, height: 16, data: new Float32Array(48 * 16 * 3).fill(0.3) });
  assert.throws(() => readEnvironment({ bytes: strip.buffer.slice(strip.byteOffset, strip.byteOffset + strip.byteLength), anyShape: true }), /panorama \(twice as wide as high\) or a light probe/);
  assert.throws(() => readEnvironment({}), /No environment to read/);
  // What is handed back from a worker without copying: each buffer once.
  const buffers = readBuffers(own);
  assert.equal(new Set(buffers).size, buffers.length); assert.ok(buffers.includes(own.kept.buffer) && buffers.includes(own.map.sh.buffer) && buffers.includes(own.map.levels[0].data.buffer));
});

test('with a reader, environments are read off the page: an image of your own kept on this computer is said when it is ready, and one loaded meanwhile is the one used', async () => {
  const { readEnvironment } = await load('environment-read');
  // A reader as the page's: the same reading, a moment later; `fail` makes it fail as a worker's would.
  let asked = 0, fail = false;
  const reader = job => new Promise((resolve, reject) => { asked++; setTimeout(() => { try { if (fail) throw new Error('worker lost'); resolve(readEnvironment(job)); } catch (error) { reject(error); } }, 15); });
  const settle = () => new Promise(resolve => setTimeout(resolve, 60));
  const first = installPage();
  let kept;
  try {
    const { createEnvironments } = await load('environments');
    const ready = [], environments = createEnvironments(id => ready.push(id), reader);
    assert.equal(await environments.load(picture('red.hdr', [4, 0.2, 0.2])), true);
    assert.equal(asked, 1, 'read by the reader'); assert.ok(red(environments.get('custom')) > 5); assert.deepEqual(ready, ['custom']);
    kept = first.store.get(KEY);
    assert.equal(JSON.parse(kept).name, 'red.hdr');
    // A file of the wrong shape is refused in the reading's own words.
    const strip = encodeRGBE({ width: 48, height: 16, data: new Float32Array(48 * 16 * 3).fill(0.3) });
    await assert.rejects(environments.load({ name: 'strip.hdr', size: strip.length, arrayBuffer: async () => strip.buffer.slice(strip.byteOffset, strip.byteOffset + strip.byteLength) }), /panorama \(twice as wide as high\)/);
  } finally { first.remove(); }
  // The page opened again: the kept image is read off the page, and said when it is ready.
  const again = installPage({ stored: { [KEY]: kept } });
  try {
    const { createEnvironments } = await load('environments');
    const ready = [], environments = createEnvironments(id => ready.push(id), reader);
    assert.equal(environments.get('custom'), null, 'not yet');
    assert.deepEqual(environments.status('custom'), { loading: true, error: null, note: null });
    assert.equal(environments.get('custom'), null); assert.equal(asked, 3, 'asked for once while it is read');
    await settle();
    assert.deepEqual(ready, ['custom']); assert.ok(red(environments.get('custom')) > 5);
    assert.equal(environments.status('custom').loading, false);
  } finally { again.remove(); }
  // An image loaded while the kept one is still being read is the one used.
  const meanwhile = installPage({ stored: { [KEY]: kept } });
  try {
    const { createEnvironments } = await load('environments');
    const environments = createEnvironments(() => {}, reader);
    assert.equal(environments.get('custom'), null);
    assert.equal(await environments.load(picture('blue.hdr', [0.2, 0.2, 4])), true);
    await settle();
    assert.ok(red(environments.get('custom')) < 0.2, 'the blue one, not the kept red one read after it');
    assert.equal(environments.customName, 'blue.hdr');
  } finally { meanwhile.remove(); }
  // A kept image that cannot be read says so.
  const lost = installPage({ stored: { [KEY]: kept } });
  try {
    const { createEnvironments } = await load('environments');
    const ready = [], environments = createEnvironments(id => ready.push(id), reader);
    fail = true;
    assert.equal(environments.get('custom'), null);
    await settle();
    assert.deepEqual(ready, ['custom']); assert.match(environments.status('custom').error, /kept on this computer could not be read/);
  } finally { lost.remove(); fail = false; }
});
