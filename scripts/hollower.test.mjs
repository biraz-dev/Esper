import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { readFileSync } from 'node:fs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// The Hollower (rust/src/hollow.rs, src/hollower.ts): walls of a chosen
// thickness inside a closed mesh, the inner surface as true to the outer
// one or as much simpler as asked; what it hands out passes the print check.
const { prepareHollow, thicknessRange, thicknessAt, positionOfThickness, simplicityRadius, roundLength, formatLength, wallColour, RANGE,
  defaultWall, bakeWall, bakeVoxelSize, hollowVoxelSize, BAKE_WALL_VOXELS, bakeFailure, bakeTriangleRefusal, MESHER_LIMIT } = await load('hollower');
const { gridSamples, MAX_GRID_SAMPLES, sampledCells, MAX_SAMPLED_CELLS, VOLUME_TRIANGLE_LIMIT } = await load('volume-types');
const { printCheck, describePrintReport } = await load('print-check');
const { meshSDF, sdfSeed } = await load('sdf');
const { stitchTriangleSeams } = await load('mesh-seams');
const rust = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;

// An icosahedron split `levels` times, on the sphere of `radius`: nine floats a triangle.
function ball(levels, radius = 1) {
  const t = (1 + Math.sqrt(5)) / 2;
  const points = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let l = 0; l < levels; l++) {
    const middles = new Map();
    const middle = (a, b) => {
      const key = Math.min(a, b) * 1e6 + Math.max(a, b);
      if (!middles.has(key)) { points.push(points[a].map((v, k) => (v + points[b][k]) / 2)); middles.set(key, points.length - 1); }
      return middles.get(key);
    };
    faces = faces.flatMap(([a, b, c]) => { const [ab, bc, ca] = [middle(a, b), middle(b, c), middle(c, a)]; return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]; });
  }
  const unit = points.map(p => { const l = Math.hypot(...p); return p.map(v => v / l * radius); });
  return Float32Array.from(faces.flatMap(face => face.flatMap(v => unit[v])));
}
const radii = positions => {
  let low = Infinity, high = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const r = Math.hypot(positions[i], positions[i + 1], positions[i + 2]);
    low = Math.min(low, r); high = Math.max(high, r);
  }
  return [low, high];
};

test('a ball gets a wall as thick as asked, and the hollow passes the print check', () => {
  const hollow = prepareHollow(ball(5, 50), 400_000);
  const { info } = hollow;
  // 400 thousand samples over the ball and a little around it.
  assert(info.step > 1.3 && info.step < 1.7, `step ${info.step}`);
  assert(Math.abs(info.deepest - 50) < info.step * 1.5, `deepest ${info.deepest}`);
  assert.equal(info.cleaned, false);
  assert.equal(info.outerPasses, true);
  const inner = hollow.inner(5, 0, false);
  assert.equal(inner.cavities, 1);
  // The margins that keep every wall at least as thick as asked keep the
  // cavity inside the ideal offset, by at most about a third of a step.
  const [low, high] = radii(inner.positions);
  assert(low > 45 - info.step * 0.4 && high < 45, `the cavity's radius runs ${low} to ${high}`);
  // Normals face into the cavity, toward the centre.
  assert(inner.normals[0] * inner.positions[0] + inner.normals[1] * inner.positions[1] + inner.normals[2] * inner.positions[2] < 0);
  assert.equal(inner.walls.length, inner.positions.length / 3);
  const done = hollow.finish(5, 0);
  assert.equal(done.cleaned, false);
  assert(done.thinnest >= 5 && done.thinnest < 5 + info.step * 0.3, `thinnest ${done.thinnest}`);
  const report = printCheck(done.positions, done.index, 1);
  assert(report.passes, describePrintReport(report));
  assert.equal(report.shells, 2);
  // The outer ball's volume less the cavity's: the cavity's radius just
  // under 45, as above (the ball's facets lie a little inside its sphere).
  const sphere = r => 4 / 3 * Math.PI * r ** 3;
  const [least, most] = [sphere(49.9) - sphere(45), sphere(50) - sphere(45 - info.step * 0.4)];
  assert(report.volume > least && report.volume < most, `volume ${report.volume}, not between ${least} and ${most}`);
  // Coarse previews: fewer triangles, the same cavity near enough.
  const coarse = hollow.inner(5, 0, true);
  assert(info.coarse ? coarse.index.length * 3 < inner.index.length : coarse.index.length === inner.index.length);
  hollow.release();
});

test('simplicity keeps the wall and takes nothing from a round cavity', () => {
  const hollow = prepareHollow(ball(5, 50), 300_000);
  const { step } = hollow.info;
  for (const percent of [0, 40, 70]) {
    const inner = hollow.inner(5, simplicityRadius(percent, hollow.info), false);
    const [low, high] = radii(inner.positions);
    assert(low > 45 - step * 0.5 && high < 45, `${percent}%: the cavity's radius runs ${low} to ${high} (step ${step})`);
  }
  // A wall as thick as the ball is deep leaves no cavity, and nothing to hand out.
  assert.equal(hollow.inner(49.9, 0, false).cavities, 0);
  assert.throws(() => hollow.finish(49.9, 0), /No cavity/);
  hollow.release();
});

test('an SDF export is cleaned once, so its hollow passes as it comes', () => {
  const white = new THREE.MeshMatcapMaterial();
  const sdf = (kind, position, scale = 1) => {
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation: 'union', blend: .25 }, parentId: null };
    mesh.position.fromArray(position); mesh.scale.setScalar(scale); mesh.updateMatrixWorld(); return mesh;
  };
  const parts = [];
  for (const [mesh, geometry] of meshSDF(rust, [sdf('sphere', [0, 0, 0], 2), sdf('cube', [0, -1.6, 0])], {})) {
    const p = (geometry.index ? geometry.toNonIndexed() : geometry).getAttribute('position');
    for (let i = 0; i < p.count; i++) parts.push(...new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).toArray());
  }
  const positions = stitchTriangleSeams(Float32Array.from(parts)).positions;
  assert(!printCheck(positions, null).passes, 'the mesher leaves slivers');
  const hollow = prepareHollow(positions, 300_000);
  assert.equal(hollow.info.cleaned, true);
  assert.equal(hollow.info.outerPasses, true);
  const range = thicknessRange(hollow.info);
  const inner = hollow.inner(range.initial, simplicityRadius(30, hollow.info), false);
  assert.equal(inner.cavities, 1);
  const done = hollow.finish(range.initial, simplicityRadius(30, hollow.info));
  const report = printCheck(done.positions, done.index, 1);
  assert(report.passes, describePrintReport(report));
  assert.equal(done.cleaned, false);
  assert(done.thinnest >= range.initial, `thinnest ${done.thinnest} under ${range.initial}`);
  hollow.release();
});

test('open meshes are refused, saying why', () => {
  const open = ball(2).slice(0, -9);
  assert.throws(() => prepareHollow(open, 10_000), /closed/);
  assert.throws(() => prepareHollow(new Float32Array(8), 10_000), /whole triangles/);
});

test('the sliders: thickness by ratio from about two samples to the deepest, simplicity by its square', () => {
  const info = { step: 0.5, deepest: 40, min: [0, 0, 0], max: [100, 80, 120] };
  const range = thicknessRange(info);
  assert.equal(range.min, 0.75);
  assert.equal(range.max, 38);
  assert.equal(range.initial, 4, 'a twentieth of the smallest side, rounded');
  assert.equal(thicknessAt(0, range), range.min);
  assert(Math.abs(thicknessAt(RANGE, range) - range.max) < 1e-9);
  for (const t of [1, 4, 12.5, 30]) assert(Math.abs(thicknessAt(positionOfThickness(t, range), range) - t) < t * 0.005);
  assert.equal(simplicityRadius(0, info), 0);
  assert.equal(simplicityRadius(50, info), 10);
  assert.equal(simplicityRadius(100, info), 40);
  assert.deepEqual([4.3, 0.27, 17, 1.24, 0.0049].map(roundLength), [4, 0.3, 17, 1.2, 0.005]);
  assert.equal(formatLength(4), '4 mm');
  assert.equal(formatLength(0.254), '0.254 mm');
  assert.equal(formatLength(123.4), '123 mm');
  const [pale, deep] = [wallColour(4, 4), wallColour(6.4, 4)];
  assert(pale[0] > deep[0] && pale[2] > deep[2] + 0.4, 'pale at the thickness asked, terracotta at 1.6 times it');
  assert.deepEqual(wallColour(9, 4), deep, 'and no deeper past it');
});


// (The rule itself, a twentieth of the smallest side to the nearest half millimetre, and to one significant figure
// under 10 mm of smallest side, has its own tests: starting-wall.test.mjs.)
test('a wall starts at a twentieth of the smallest side, rounded for people: the Hollower\'s slider and a new Shell alike', () => {
  assert.equal(defaultWall([100, 80, 120]), 4);
  assert.equal(defaultWall([2.9, 2.18, 1.4]), 0.07);
  assert.equal(defaultWall([2, 2.4, 2]), 0.1);
  assert.equal(defaultWall([2.887, 0.289, 2.887]), 0.014);
  // The slider starts there only within what it can reach: no thinner than a sample and a half of its own grid.
  assert.equal(thicknessRange({ step: 0.5, deepest: 40, min: [0, 0, 0], max: [100, 80, 120] }).initial, defaultWall([100, 80, 120]));
  assert.equal(thicknessRange({ step: 0.0103, deepest: 0.14, min: [0, 0, 0], max: [2.887, 0.289, 2.887] }).initial, 0.0103 * 1.5);
  // Nothing to measure: the rule's own 2.5 mm stands in (it gave 0 once, and left it to whoever asked).
  assert.equal(defaultWall([0, 0, 0]), 2.5);
});

test('a baked wall is never under two voxels: raised to that, or refused where no cavity would be left', () => {
  const voxel = 2.887 / 128;
  // The plate that baked solid with a wall of 0.7 voxel: raised to two, rounded up to three digits.
  const plate = bakeWall(0.0155, voxel, 0.1445);
  assert.equal(plate.raised, true);
  assert.equal(plate.wall, 0.0452);
  assert(plate.wall >= BAKE_WALL_VOXELS * voxel && plate.wall < BAKE_WALL_VOXELS * voxel * 1.01);
  // Two voxels and more are kept as asked, to the digit.
  assert.deepEqual(bakeWall(0.07, 2.9 / 128, 0.6), { wall: 0.07, raised: false });
  assert.deepEqual(bakeWall(2 * voxel, voxel, 1), { wall: 2 * voxel, raised: false });
  // No wall: solid, whatever the voxel.
  assert.deepEqual(bakeWall(0, voxel), { wall: 0, raised: false });
  assert.deepEqual(bakeWall(undefined, voxel, 0.01), { wall: 0, raised: false });
  // A form under six voxels thick keeps no cavity inside a two-voxel wall; nor does any form inside a wall nearly as deep as it is.
  assert.equal(bakeWall(0.01, voxel, 2.9 * voxel), null);
  assert.equal(bakeWall(0.14, voxel, 0.1445), null);
  assert.notEqual(bakeWall(0.12, voxel, 0.1445), null);
  // How deep the form is was not measured: only the floor applies.
  assert.deepEqual(bakeWall(0.2, voxel), { wall: 0.2, raised: false });
});

test('a bake is as fine as the finest To SDF object in its form, Fine otherwise, and no finer than the mesher takes whole or the converter takes at all', () => {
  const extent = [3.2, 2, 1.7], fine = hollowVoxelSize(extent);
  assert.deepEqual(bakeVoxelSize(extent), { voxel: fine, lowered: false });
  // A sculpt at Extra fine in the form: its voxel, kept.
  assert.deepEqual(bakeVoxelSize(extent, 3.2 / 192), { voxel: 3.2 / 192, lowered: false });
  // One coarser than Fine does not coarsen the bake.
  assert.deepEqual(bakeVoxelSize(extent, 3.2 / 64), { voxel: fine, lowered: false });
  assert.deepEqual(bakeVoxelSize(extent, 0), { voxel: fine, lowered: false });
  assert.deepEqual(bakeVoxelSize(extent, NaN), { voxel: fine, lowered: false });
  // A ball at Extra fine, the finest Detail offers: the mesher takes it whole, so a sculpt keeps it.
  assert.deepEqual(bakeVoxelSize([2, 2, 2], 2 / 192), { voxel: 2 / 192, lowered: false });
  // A small detailed part beside a large one: the finest the mesher takes of the whole form (finer, it would
  // show and export the object more coarsely than stored), said to be lowered.
  const small = bakeVoxelSize(extent, 0.001);
  assert.equal(small.lowered, true);
  assert(small.voxel > 0.001 && small.voxel < fine);
  assert(sampledCells(extent, small.voxel) <= MAX_SAMPLED_CELLS);
  assert(sampledCells(extent, small.voxel * 0.99) > MAX_SAMPLED_CELLS, 'and no coarser than it has to be');
  assert(gridSamples(extent, small.voxel, 16) <= MAX_GRID_SAMPLES, 'which the converter takes too, whatever its wall');
  assert.deepEqual(bakeVoxelSize(extent, 0.001, 0.2), small);
  // The mesher's count: the box, two voxels of padding either side, and its ends rounded out to the lattice; its limit is the mesher's own.
  assert.equal(sampledCells([1, 2, 3], 0.1), (10 + 5) * (20 + 5) * (30 + 5));
  assert.equal(Number(readFileSync(new URL('../src/volume.ts', import.meta.url), 'utf8').match(/const MAX_SAMPLED_CELLS = ([\d_]+);/)[1].replaceAll('_', '')), MAX_SAMPLED_CELLS);
  // A long thin bar with a wall: the converter's grid is the limit there (a wall widens the band it stores).
  const bar = [10, 0.3, 0.3], plain = bakeVoxelSize(bar, 0.001), walled = bakeVoxelSize(bar, 0.001, 0.1);
  assert(plain.lowered && sampledCells(bar, plain.voxel * 0.99) > MAX_SAMPLED_CELLS);
  assert(walled.lowered && walled.voxel > plain.voxel);
  assert(gridSamples(bar, walled.voxel, 16) <= MAX_GRID_SAMPLES && gridSamples(bar, walled.voxel * 0.99, 16) > MAX_GRID_SAMPLES);
  // The count is the converter's: the box padded by the band and two voxels either side, a sample at each end.
  assert.equal(gridSamples([1, 2, 3], 0.1, 4), (10 + 13) * (20 + 13) * (30 + 13));
  assert.equal(gridSamples([500, 1, 1], 0.1, 4), Infinity, 'more than 4096 along a side is refused');
});

test('the count of a grid\'s samples is the converter\'s own: it takes a grid of the most it allows and refuses one a hair finer', async () => {
  const { instantiateVolumeKernel } = await load('volume-wasi');
  const { createVolumeKernel } = await load('volume-kernel');
  const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const size = [.6, .5, .4], positions = boxTriangles(...size);
  let finer = .001, coarser = .01;
  for (let i = 0; i < 50; i++) { const between = (finer + coarser) / 2; if (gridSamples(size, between, 4) <= MAX_GRID_SAMPLES) coarser = between; else finer = between; }
  const settings = voxel => ({ voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 2048 });
  assert.throws(() => nano.convert(positions, settings(finer * 0.999), true), /16-million-sample/);
  assert.ok(nano.convert(positions, settings(coarser * 1.001), true).byteLength > 0);
  // What a bake of it would take with a far finer object in it: converted, not refused.
  const { voxel, lowered } = bakeVoxelSize(size, .0001);
  assert.equal(lowered, true);
  assert.ok(nano.convert(positions, settings(voxel), true).byteLength > 0);
});

test('a bake says why it failed in its own words: each sentence of the mesher, the STL writer and the converter it stands for is known to it', async () => {
  const { instantiateVolumeKernel } = await load('volume-wasi');
  const { createVolumeKernel } = await load('volume-kernel');
  const { LIMIT_MESSAGE } = await load('sdf-layers');
  const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const settings = voxel => ({ voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 2048 });
  // What the converter itself says of a mesh, in the bake's words.
  const refusal = (positions, voxel = .05) => { try { nano.convert(positions, settings(voxel), true); } catch (error) { return bakeFailure(error.message); } return 'converted'; };
  const box = boxTriangles(.6, .5, .4), open = /^the form's surface is not closed/, large = /^the form is too large or too detailed for one bake/;
  assert.match(refusal(box.slice(0, -9)), open, 'a triangle missing');
  const flat = box.slice(); flat.set(flat.subarray(0, 3), 3);
  assert.match(refusal(flat), open, 'a triangle with no area');
  assert.match(refusal(box, .0005), large, 'a grid past the converter\'s samples');
  // More triangles than it takes: counted by the bake first, with the numbers; the converter's own word for it is known too.
  const source = readFileSync(new URL('../rust/src/volume.rs', import.meta.url), 'utf8');
  assert.equal(Number(source.match(/const TRIANGLE_LIMIT: usize = ([\d_]+);/)[1].replaceAll('_', '')), VOLUME_TRIANGLE_LIMIT);
  assert.equal(bakeTriangleRefusal(VOLUME_TRIANGLE_LIMIT, 'Sculpt'), null);
  const over = VOLUME_TRIANGLE_LIMIT + 200_144, count = value => value.toLocaleString('en-GB');
  assert.equal(bakeTriangleRefusal(over, 'Pot · baked and 2 more'),
    `the form's mesh has ${count(over)} triangles, the converter takes ${count(VOLUME_TRIANGLE_LIMIT)} · bake fewer objects at once, or lower Detail on Pot · baked and 2 more`);
  assert.match(bakeTriangleRefusal(VOLUME_TRIANGLE_LIMIT + 1, ''), /bake fewer objects at once$/);
  assert.match(refusal(new Float32Array((VOLUME_TRIANGLE_LIMIT + 1) * 9)), large);
  // The mesher's limit, which the command answers by meshing at Low before it says this.
  assert.match(LIMIT_MESSAGE, MESHER_LIMIT);
  assert.match(bakeFailure(LIMIT_MESSAGE), /^the mesher cannot take this form even at its lowest detail/);
  // The sentences written in the page's own modules: every one a bake can meet is given its wording.
  const literals = file => [...readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map(match => match[1]);
  const worded = (file, wording) => literals(file).filter(text => wording.test(bakeFailure(text))).length;
  assert.equal(worded('stl.ts', /^nothing of the form is left to bake/), 3, 'no objects, no surfaces, a mesh that collapses');
  assert.equal(worded('stl.ts', large), 1, 'the STL writer\'s allowance');
  assert.equal(worded('sdf.ts', /^the form is thinner than a voxel everywhere/), 1);
  // One it does not know is passed on as it is.
  assert.equal(bakeFailure('The worker stopped.'), 'The worker stopped.');
});

// What the panel says (hollower-panel.ts): its lines, cut out and run without
// a page, as mesh-master.test.mjs runs Mesh Master's, after the helpers the
// file holds above the panel.
const { default: ts } = await import('typescript');
const panelSource = readFileSync(new URL('../src/hollower-panel.ts', import.meta.url), 'utf8');
function panelJS(from, to) {
  const start = panelSource.indexOf(from), end = panelSource.indexOf(to, start);
  assert(start >= 0 && end > start, `hollower-panel.ts no longer holds "${from.trim()}"`);
  return ts.transpileModule(panelSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const panelHelpers = panelJS('const number = ', 'export function createHollowerPanel');
/** The line under the heading: the selection's triangles as exported. */
function sourceLine(label, positions) {
  const source = { textContent: '' };
  new Function('label', 'positions', 'source', `${panelHelpers}\n${panelJS('      source.textContent = `${label} · ', '      setReport(\'busy\', `Measuring the form')}`)(label, positions, source);
  return source.textContent;
}
/** The small print under the print check's line, once the hollow is made. */
function finishedDetail(mesh, check) {
  return new Function('host', 'formatLength', 'mesh', 'check', `${panelHelpers}\n${panelJS('  const units = () => ', '  // Bake and export take the settled')}
    ${panelJS('      const triangles = mesh.index.length / 3;', '      if (!check.passes) {')}\n    return detail;`)({ units: () => 'mm' }, formatLength, mesh, check);
}

// A count of one reads in the singular, as the print check's and Mesh
// Master's do; every other count exactly as it always has.
test('the Hollower tells a count of one in the singular', () => {
  assert.equal(sourceLine('Pot', new Float32Array(9)), 'Pot · 1 triangle as exported');
  for (const [triangles, said] of [[0, '0 triangles'], [2, '2 triangles'], [3, '3 triangles'], [1200, '1,200 triangles']])
    assert.equal(sourceLine('Pot', new Float32Array(9 * triangles)), `Pot · ${said} as exported`);
  const mesh = (cleaned = false) => ({ thinnest: 4.98, cleaned, index: new Uint32Array(36) });
  assert.equal(finishedDetail(mesh(), { shells: 1, volume: 1234.5678 }), 'Thinnest wall measured 4.98 mm · 1 shell · volume 1234.6 mm³');
  assert.equal(finishedDetail(mesh(true), { shells: 1, volume: 1234.5678 }), 'Thinnest wall measured 4.98 mm · 1 shell · volume 1234.6 mm³ · cleaned as Mesh Master cleans');
  for (const shells of [0, 2, 3, 1234]) {
    assert.equal(finishedDetail(mesh(), { shells, volume: 1234.5678 }), `Thinnest wall measured 4.98 mm · ${shells} shells · volume 1234.6 mm³`);
    assert.equal(finishedDetail(mesh(true), { shells, volume: 1234.5678 }), `Thinnest wall measured 4.98 mm · ${shells} shells · volume 1234.6 mm³ · cleaned as Mesh Master cleans`);
  }
});
