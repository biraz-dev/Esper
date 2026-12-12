import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// A render's passes (src/render-passes.ts): their order, where a pixel's
// samples fall, the ranges data passes are shown over, and their colours.
const {
  RENDER_PASSES, AA_SAMPLES, AA_SIGMA, stepPass, passOf, jitterOffset, finishRange, shownRange, objectColor, materialColor,
} = await load('render-passes');

test('the passes: each once, reviewed in order and around', () => {
  const ids = RENDER_PASSES.map(pass => pass.id);
  assert.equal(new Set(ids).size, ids.length, 'each once');
  for (const id of ['beauty', 'greyball', 'occlusion', 'shadow', 'lines', 'depth', 'height', 'position', 'normals', 'fresnel', 'thickness', 'objects', 'materials', 'alpha']) assert(ids.includes(id), id);
  assert.equal(stepPass('beauty', 1), ids[1]);
  assert.equal(stepPass('beauty', -1), ids[ids.length - 1], 'back past the first: the last');
  assert.equal(stepPass(ids[ids.length - 1], 1), 'beauty', 'on past the last: the first');
  assert.equal(passOf('depth').ranged, true); assert.equal(passOf('normals').ranged, undefined);
  assert.equal(passOf('beauty').kind, 'look'); assert.equal(passOf('lines').kind, 'data');
});

test('a pixel\'s samples: the first at its centre, the rest spread about it as a Gaussian, near it', () => {
  assert.deepEqual(jitterOffset(0), [0, 0]);
  const offsets = Array.from({ length: 256 }, (_, i) => jitterOffset(i + 1));
  for (const [x, y] of offsets) assert(Math.hypot(x, y) <= 1.25 + 1e-12, 'within 1.25 pixels');
  const mean = offsets.reduce((sum, [x, y]) => [sum[0] + x, sum[1] + y], [0, 0]).map(value => value / offsets.length);
  assert(Math.hypot(...mean) < 0.03, `centred: ${mean}`);
  const spread = Math.sqrt(offsets.reduce((sum, [x, y]) => sum + x * x + y * y, 0) / offsets.length / 2);
  assert(Math.abs(spread - AA_SIGMA) < 0.04, `spread as the sigma: ${spread}`);
  // The first sixteen cover the pixel's four quarters.
  const quarters = new Set(Array.from({ length: AA_SAMPLES }, (_, i) => jitterOffset(i + 1)).map(([x, y]) => `${x > 0}${y > 0}`));
  assert.equal(quarters.size, 4);
});

test('a data pass\'s range: from the covered texels of its reduction; shown from none for thickness, opened when flat', () => {
  const lowest = new Float32Array([5, 6, 7, 1, -2, 0, 9, 1, 100, 100, 100, 0]);
  const highest = new Float32Array([8, 6, 7, 1, -1, 3, 9.5, 1, -100, -100, -100, 0]);
  assert.deepEqual(finishRange(lowest, highest), { min: [-2, 0, 7], max: [8, 6, 9.5] });
  assert.equal(finishRange(new Float32Array([1, 1, 1, 0]), new Float32Array([1, 1, 1, 0])), null, 'nothing covered');
  assert.deepEqual(shownRange('thickness', { min: [0.2, 0.2, 0.2], max: [1, 1, 1] }).min, [0, 0, 0]);
  const flat = shownRange('height', { min: [2, 2, 2], max: [2, 2, 2] });
  assert.deepEqual(flat, { min: [1.5, 1.5, 1.5], max: [2.5, 2.5, 2.5] });
});

test('flat colours: objects distinct from their neighbours, each material its own', () => {
  const colors = Array.from({ length: 12 }, (_, i) => objectColor(i));
  for (let i = 1; i < colors.length; i++) {
    const [a, b] = [colors[i - 1], colors[i]];
    assert(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 0.25, `${i - 1} and ${i} apart`);
  }
  for (const color of colors) for (const channel of color) assert(channel >= 0 && channel <= 1);
  const materials = ['white', 'chrome', 'gold', 'redClay', 'greenClay', 'normals', 'silhouette'].map(materialColor);
  assert.equal(new Set(materials.map(color => color.join())).size, materials.length);
  assert.deepEqual(materialColor(undefined), materialColor('something new'), 'one colour for any other');
});

// Export (src/render-export.ts): each pass's file, its samples as a PNG
// takes them, and what its values mean.
const { passFileName, renderFolderName, captureSamples, describeValues, PASS_FORMATS } = await load('render-export');

test('exported files: named in the review\'s order, each pass a format, in a folder named for when', () => {
  assert.equal(passFileName('beauty'), '01 beauty.png');
  assert.equal(passFileName('occlusion'), '03 ao.png');
  assert.equal(passFileName('alpha'), `${RENDER_PASSES.length} alpha.png`);
  assert.equal(new Set(RENDER_PASSES.map(pass => passFileName(pass.id))).size, RENDER_PASSES.length);
  for (const pass of RENDER_PASSES) assert(PASS_FORMATS[pass.id], pass.id);
  assert.equal(PASS_FORMATS.depth.depth, 16); assert.equal(PASS_FORMATS.beauty.depth, 8);
  assert.equal(renderFolderName(new Date(2026, 10, 8, 9, 5, 7)), 'Esper render 2026-11-08 09.05.07');
});

test('a capture\'s samples: rows from the top, grey or RGB, scaled, rounded and clamped', () => {
  // Two rows of two pixels, from the bottom up as the graphics card reads them.
  const data = new Float32Array([0, 0.5, 1, 1, 0.25, 0, 0, 1, /* top: */ 1, 1, 1, 1, -1, 2, NaN, 1]);
  const capture = { width: 2, height: 2, data };
  assert.deepEqual([...captureSamples(capture, 1, 8)], [255, 0, 0, 64]);
  assert.deepEqual([...captureSamples(capture, 3, 16)], [65535, 65535, 65535, 0, 65535, 0, 0, 32768, 65535, 16384, 0, 0]);
});

test('render.json says what ranged values stand for', () => {
  const range = { min: [1, 2, 3], max: [4, 5, 6] };
  assert.deepEqual([describeValues('depth', range).one, describeValues('depth', range).zero], [1, 4], 'depth: 1 nearest');
  assert.deepEqual(describeValues('position', range).zero, [1, 2, 3]);
  assert.equal(describeValues('thickness', range).one, 4);
  assert.match(describeValues('normals', null).meaning, /camera space/);
});

test('thickness where none was measured (meshes alone, which write none): drawn as none, and render.json says what 0 and 1 stand for as drawn', () => {
  const none = shownRange('thickness', { min: [0, 0, 0], max: [0, 0, 0] });
  assert.deepEqual(none.min, [0, 0, 0], 'from none, as ever for thickness');
  assert.ok(none.max.every(value => value > 0), 'opened upward, a breadth to show');
  const said = describeValues('thickness', none);
  assert.equal(said.zero, none.min[0]); assert.equal(said.one, none.max[0]);
  // (A thickness measured is shown from none to its most, as before.)
  assert.deepEqual(shownRange('thickness', { min: [.2, .2, .2], max: [.7, .7, .7] }), { min: [0, 0, 0], max: [.7, .7, .7] });
});
