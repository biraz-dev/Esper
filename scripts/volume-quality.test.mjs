import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
const { defaultVolumeSettings, normalizeVolumeSettings, volumeMemoryLimit } = await load('volume-types');
const { volumeDetailSettings, volumeDetailId, volumeQualityRatio, volumeDetailRefusal, volumeDetailExportNote, VOLUME_DETAIL_PRESETS } = await load('volume-quality');
const { gridSamples, MAX_GRID_SAMPLES } = await load('volume-types');

test('Balanced conversion stores 96 samples across and shows and exports all 96', () => {
  const settings = defaultVolumeSettings(3);
  assert.equal(settings.voxelSize, 3 / 96); assert.equal(settings.previewVoxelSize, 3 / 96);
  assert.equal(settings.exportVoxelSize, settings.previewVoxelSize); assert.equal(settings.memoryLimitMB, 1024);
  assert.equal(volumeDetailId(3, settings), 'balanced');
});

test('detail presets coordinate source, viewport, export, and minimum RAM while preserving larger allowances', () => {
  const old = { voxelSize: .075, previewVoxelSize: .15, exportVoxelSize: .1, bandVoxels: 7, memoryLimitMB: 128 };
  for (const [id, samples, preview, memory] of [['fast', 64, 3, 256], ['balanced', 96, 1, 1024], ['fine', 128, 1, 2048], ['extra-fine', 192, 1, 4096]]) {
    const settings = volumeDetailSettings(3, id, old);
    assert.equal(settings.voxelSize, 3 / samples); assert.equal(settings.previewVoxelSize, settings.voxelSize * preview);
    assert.equal(settings.exportVoxelSize, settings.previewVoxelSize); assert.equal(settings.memoryLimitMB, memory);
    assert.equal(settings.bandVoxels, 7); assert.equal(volumeDetailId(3, settings), id);
    assert.equal(volumeDetailSettings(3, id, { ...old, memoryLimitMB: 4096 }).memoryLimitMB, 4096);
  }
  assert.equal(old.voxelSize, .075); // Presets never mutate stored settings or the original mesh.
});

test('legacy custom steps survive normalization and quality controls recognize custom output steps', () => {
  const legacy = { voxelSize: .05, previewVoxelSize: .1, exportVoxelSize: .075, bandVoxels: 4, memoryLimitMB: 128 };
  assert.deepEqual(normalizeVolumeSettings(legacy), legacy);
  assert.equal(volumeDetailId(2, legacy), 'custom');
  assert.equal(volumeQualityRatio(.1, .05), '2'); assert.equal(volumeQualityRatio(.075, .05), 'custom');
  assert.equal(volumeQualityRatio(.065, .05), 'custom');
  assert.deepEqual(volumeDetailSettings(2, 'custom', legacy), legacy);
});

test('RAM allowances reach 4 GiB, stay finite, and keep the legacy job floor', () => {
  assert.equal(normalizeVolumeSettings({ memoryLimitMB: 4096 }).memoryLimitMB, 4096);
  assert.equal(normalizeVolumeSettings({ memoryLimitMB: Infinity }).memoryLimitMB, 1024);
  assert.equal(normalizeVolumeSettings({ memoryLimitMB: 99_999 }).memoryLimitMB, 4096);
  assert.equal(volumeMemoryLimit([{ memoryLimitMB: 128 }]), 256 * 1024 ** 2);
  assert.equal(volumeMemoryLimit([{ memoryLimitMB: 512 }, { memoryLimitMB: 4096 }]), 4096 * 1024 ** 2);
  assert(Number.isFinite(defaultVolumeSettings(NaN).voxelSize));
});

// Finest: one level above Extra fine, 256 samples across the longest side. A
// part is drawn whole when it is about one and a half cells across: on a
// figure 200 mm tall a finger of 1.2 mm is nearly whole, where Extra fine
// draws half of it and holds 1.6 mm, and Balanced 3 mm. Its grid is the
// texture the graphics card draws, two bytes a sample.
test('Finest stores 256 samples across, about 8 MB of texture for a standing figure; the four levels before it are what they were', () => {
  assert.deepEqual(VOLUME_DETAIL_PRESETS.slice(0, 4), [
    { id: 'fast', label: 'Fast', samples: 64, preview: 3, exportRatio: 3, memoryMB: 256 },
    { id: 'balanced', label: 'Balanced', samples: 96, preview: 1, exportRatio: 1, memoryMB: 1024 },
    { id: 'fine', label: 'Fine', samples: 128, preview: 1, exportRatio: 1, memoryMB: 2048 },
    { id: 'extra-fine', label: 'Extra fine', samples: 192, preview: 1, exportRatio: 1, memoryMB: 4096 },
  ]);
  assert.deepEqual(VOLUME_DETAIL_PRESETS.slice(4), [{ id: 'finest', label: 'Finest', samples: 256, preview: 1, exportRatio: 1, memoryMB: 4096 }]);
  const old = { voxelSize: .075, previewVoxelSize: .15, exportVoxelSize: .1, bandVoxels: 4, memoryLimitMB: 128 };
  const settings = volumeDetailSettings(200, 'finest', old);
  assert.equal(settings.voxelSize, 200 / 256); assert.equal(settings.previewVoxelSize, settings.voxelSize); assert.equal(settings.exportVoxelSize, settings.voxelSize);
  assert.equal(settings.memoryLimitMB, 4096); assert.equal(settings.bandVoxels, 4); assert.equal(volumeDetailId(200, settings), 'finest');
  // The figure of the comparison (figure-fixture.mjs: 125 by 200 by 54 mm), at each level: megabytes of near texture.
  const figure = [125.4, 200, 54], megabytes = id => gridSamples(figure, volumeDetailSettings(200, id, old).voxelSize, 4) * 2 / 1e6;
  assert.ok(megabytes('finest') > 7 && megabytes('finest') < 9, `${megabytes('finest')} MB`);
  assert.ok(megabytes('extra-fine') > 3 && megabytes('extra-fine') < 4.5, `${megabytes('extra-fine')} MB`);
  assert.equal(volumeDetailRefusal(figure, 'finest', old), undefined);
  assert.equal(volumeDetailRefusal(figure, 'finest', old, 16), undefined, 'with the widest band a Shell wall asks for, too');
});

test('where a form is too bulky for Finest, the refusal says so in plain words and names what to lower; no level before it is ever refused', () => {
  const old = { voxelSize: .075, previewVoxelSize: .15, exportVoxelSize: .1, bandVoxels: 4, memoryLimitMB: 128 };
  // A cube: 256 across each way, and the band and padding besides, is more than the converter's 16.8 million samples.
  const cube = [200, 200, 200];
  assert.ok(gridSamples(cube, 200 / 256, 4) > MAX_GRID_SAMPLES);
  assert.equal(volumeDetailRefusal(cube, 'finest', old),
    'Finest is too fine for a form this bulky: its grid would hold 19.5 million samples, and To SDF takes 16.8 million. Extra fine is the finest it can have. A slimmer form can go finer.');
  // A flatter form that fits on its own, but not with the wide band a deep Shell wall asks for: the wall is named too.
  const slab = [200, 200, 125];
  assert.equal(volumeDetailRefusal(slab, 'finest', old), undefined);
  assert.equal(volumeDetailRefusal(slab, 'finest', old, 16),
    'Finest is too fine for this form with its Shell wall: its grid would hold 16.9 million samples, and To SDF takes 16.8 million. Choose Extra fine, or a thinner wall.');
  // The object's own band counts when it is the wider.
  assert.match(volumeDetailRefusal(slab, 'finest', { ...old, bandVoxels: 16 }), /^Finest is too fine for a form this bulky: its grid would hold 16\.9 million samples/);
  // The levels there were: never refused, whatever the form and its band.
  for (const id of ['fast', 'balanced', 'fine', 'extra-fine']) for (const extent of [cube, slab, [1, 1, 1], [3000, 2, 2]]) for (const band of [2, 4, 16]) {
    assert.equal(volumeDetailRefusal(extent, id, old, band), undefined, `${id} ${extent} ${band}`);
  }
  assert.equal(volumeDetailRefusal(cube, 'custom', old), undefined);
});

// The mesher (exports, and the view while Settings draws SDF shapes as
// meshes) takes 8 million cells at most, and steps to one and a half times
// coarser past that. Extra fine never reaches it; Finest does for a form
// bulky enough, well short of where the converter refuses it. The view then
// gains Finest's detail and the export does not: said under Detail before
// Finest is chosen and after, from the mesher's own lattice (volume-types.ts
// meshedCells, which volume.ts samplingGrid is made of).
test('a bust-sized form is told that Finest shows finer than it exports, a standing figure is not, and the mesher then does as the words say', { timeout: 600_000 }, async () => {
  const { readFileSync } = await import('node:fs');
  const { Matrix4 } = await import('three');
  const { boxTriangles } = await import('./volume-experiment-fixtures.mjs');
  const { instantiateVolumeKernel } = await load('volume-wasi');
  const { createVolumeKernel } = await load('volume-kernel');
  const { executeVolumeJob } = await load('volume');
  const { meshedCells, MAX_SAMPLED_CELLS } = await load('volume-types');
  const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
  const nano = createVolumeKernel(await instantiateVolumeKernel(bytes)), rust = (await WebAssembly.instantiate(bytes, {})).instance.exports;
  const old = defaultVolumeSettings(200), box = size => [size.map(v => -v / 2), size.map(v => v / 2)];
  const bust = [140, 200, 130], figure = [125.4, 200, 54];
  // The bust: said while it is at another Detail, and while it is at Finest.
  assert.equal(volumeDetailExportNote(...box(bust), 'balanced', old),
    'Finest would show more on screen than it exports: this form is too bulky for the mesher (8 million cells), so its export would come out at about 171 samples across, coarser than Extra fine\'s 192.');
  assert.equal(volumeDetailExportNote(...box(bust), 'finest', volumeDetailSettings(200, 'finest', old)),
    'Finest shows more on screen than it exports: this form is too bulky for the mesher (8 million cells), so its export comes out at about 171 samples across, coarser than Extra fine\'s 192. For the finest export choose Extra fine.');
  assert.match(volumeDetailExportNote(...box([200, 200, 100]), 'fine', old), /^Finest would show more on screen than it exports: .* about 171 samples across, coarser than Extra fine's 192\.$/);
  // The standing figure: nothing to say, at any Detail. Nor of a custom detail.
  for (const id of ['fast', 'balanced', 'fine', 'extra-fine', 'finest', 'custom']) assert.equal(volumeDetailExportNote(...box(figure), id, old), undefined, id);
  // And what the mesher then does with each at Finest, on its own, exported.
  const exported = (name, size) => {
    const settings = volumeDetailSettings(200, 'finest', old), [lower, upper] = box(size);
    const object = { id: name, kind: 'sdf-volume', matrix: new Matrix4().toArray(), parameters: { blend: 0, operation: 'union' },
      volume: { source: { key: `volume-quality-${name}`, positions: boxTriangles(...size) }, fields: [], settings } };
    const [buffer] = executeVolumeJob(rust, nano, { objects: [object], quality: 'export', indexed: true, settings: { resolution: 1, decimation: 0 } });
    return { metrics: buffer.volume.metrics, cells: meshedCells(lower, upper, settings.exportVoxelSize) };
  };
  const slim = exported('figure', figure);
  assert.ok(slim.cells <= MAX_SAMPLED_CELLS); assert.equal(slim.metrics.cells, slim.cells, 'the lattice the note reckoned');
  assert.equal(slim.metrics.coarsened, undefined);
  const bulky = exported('bust', bust);
  assert.ok(bulky.cells > MAX_SAMPLED_CELLS, `${bulky.cells} cells`);
  assert.equal(bulky.metrics.coarsened, 1.5); assert.equal(bulky.metrics.coarsenedFor, 'cells');
  assert.equal(Math.round(256 / bulky.metrics.coarsened), 171);
});

// A Cage's Detail (volume-quality.ts CAGE_DETAIL_LEVELS): its own levels, refusals, export note and hint, in To SDF's
// words. Seen failing before they were there; and on wrong cures: a refusal at the limit itself (16.8 million samples,
// 512 a side, both allowed), the side not judged, and the note judged on the grid's samples rather than the mesher's
// cells over the Cage's surface (a grid of 9.3 million samples whose export the mesher takes whole).
const { CAGE_DETAIL_LEVELS, CAGE_DETAIL_NEW, CAGE_DRAG_DETAIL, CAGE_MEETING_WALL_STEPS, cageDetailLevel, cageDetailRefusal, cageDetailExportNote, cageDetailHint, cageExportFactor, cageMeetingWall } = await load('volume-quality');
const { meshedCells, MAX_SAMPLED_CELLS, MESHER_RUNGS } = await load('volume-types');

test('a Cage\'s levels are Balanced, Fine and Extra fine, at To SDF\'s ratios; one naming none, or a name no level has, is Balanced', () => {
  assert.deepEqual(CAGE_DETAIL_LEVELS.map(level => `${level.id} ${level.label} ${level.factor}`), ['balanced Balanced 1', `fine Fine ${4 / 3}`, 'extra-fine Extra fine 2']);
  assert.deepEqual([undefined, 'fine', 'extra-fine', 'finest', 3].map(id => cageDetailLevel(id).id), ['balanced', 'fine', 'extra-fine', 'balanced', 'balanced']);
  // The owner's answers, each in one place: new Cages at Balanced, and drags at Balanced.
  assert.deepEqual([CAGE_DETAIL_NEW, CAGE_DRAG_DETAIL], ['balanced', 'balanced']);
  // To SDF's own ratios to its Balanced: 96, 128 and 192 samples.
  assert.deepEqual(['balanced', 'fine', 'extra-fine'].map(id => VOLUME_DETAIL_PRESETS.find(preset => preset.id === id).samples / 96), CAGE_DETAIL_LEVELS.map(level => level.factor));
});

test('a level too fine for a Cage is refused in To SDF\'s words, naming the finest it can have', () => {
  const sizes = (...dims) => dims.map((size, i) => ({ dims: size, step: 1 / CAGE_DETAIL_LEVELS[i].factor }));
  const at = (fine, extra) => sizes([100, 100, 100], fine, extra);
  assert.equal(cageDetailRefusal(at([200, 200, 200], [300, 300, 200]), 'extra-fine'),
    'Extra fine is too fine for this Cage: its grid would hold 18.0 million samples, and a Cage takes 16.8 million. Fine is the finest it can have.');
  assert.equal(cageDetailRefusal(at([200, 200, 200], [513, 100, 100]), 'extra-fine'),
    'Extra fine is too fine for this Cage: its grid would be 513 samples long, and a Cage takes 512. Fine is the finest it can have.');
  // At the limits themselves, taken.
  assert.equal(cageDetailRefusal(at([200, 200, 200], [256, 256, 256]), 'extra-fine'), undefined);
  assert.equal(cageDetailRefusal(at([200, 200, 200], [512, 180, 180]), 'extra-fine'), undefined);
  assert.equal(cageDetailRefusal(at([200, 200, 200], [300, 300, 200]), 'fine'), undefined, 'a level that fits');
  // Both above Balanced past them: named, where several Cages are chosen together.
  assert.equal(cageDetailRefusal(at([400, 400, 200], [500, 500, 300]), 'extra-fine', 'Needle'),
    'Extra fine is too fine for Needle: its grid would hold 75.0 million samples, and a Cage takes 16.8 million. Balanced is the finest it can have.');
  assert.equal(cageDetailRefusal(at([400, 400, 200], [500, 500, 300]), 'balanced'), undefined);
});

test('where a level shows more of a Cage than it exports, the Inspector says so beforehand, worked out on the mesher\'s lattice over its surface', () => {
  // The Needle, 30 by 30 by 55 mm, at its three steps: at Extra fine the mesher steps 1.5 times coarser, to Fine's.
  const lower = [0, 0, 0], upper = [30, 30, 55], steps = [.357, .268, .179];
  const needle = steps.map((step, i) => ({ dims: upper.map(side => Math.ceil(side / step) + 28), step, factor: CAGE_DETAIL_LEVELS[i].factor }));
  assert.ok(meshedCells(lower, upper, .179) > MAX_SAMPLED_CELLS && meshedCells(lower, upper, .179 * 1.5) <= MAX_SAMPLED_CELLS && meshedCells(lower, upper, .268) <= MAX_SAMPLED_CELLS);
  assert.equal(cageDetailExportNote(lower, upper, needle, 'extra-fine'),
    'Extra fine shows more on screen than it exports: this Cage is too bulky for the mesher (8 million cells), so its export comes out at about 205 samples across, no finer than Fine\'s 205. For the finest export choose Fine.');
  for (const id of ['balanced', 'fine']) {
    assert.equal(cageDetailExportNote(lower, upper, needle, id),
      'Extra fine would show more on screen than it exports: this Cage is too bulky for the mesher (8 million cells), so its export would come out at about 205 samples across, no finer than Fine\'s 205.', id);
  }
  // A Cage whose grid holds 9.3 million samples (its margins) but whose surface the mesher takes whole: no note.
  const cube = [0, 0, 36.6], step = .2, grid = { dims: [210, 210, 210], step };
  assert.ok(grid.dims[0] ** 3 > MAX_SAMPLED_CELLS && meshedCells([0, 0, 0], [36.6, 36.6, 36.6], step) <= MAX_SAMPLED_CELLS);
  assert.equal(cageDetailExportNote([0, 0, 0], [cube[2], cube[2], cube[2]], [{ dims: [100, 100, 100], step: .4 }, { dims: [130, 130, 130], step: .3 }, grid], 'extra-fine'), undefined);
});

test('a Cage\'s hint gives its grid\'s step in the scene and the Shell walls that hold there, about 2.3 steps, rounded up to a tenth of a millimetre', () => {
  // The Rounded box's steps at Balanced, Fine and Extra fine.
  assert.equal(cageDetailHint(.399), 'Grid step 0.40 mm · Shell walls from about 1.0 mm hold');
  assert.equal(cageDetailHint(.299), 'Grid step 0.30 mm · Shell walls from about 0.7 mm hold');
  assert.equal(cageDetailHint(.199), 'Grid step 0.20 mm · Shell walls from about 0.5 mm hold');
  // Scaled up ten times; and several Cages at once, the wall that holds on every one.
  assert.equal(cageDetailHint(12.46), 'Grid step 12.5 mm · Shell walls from about 28.7 mm hold');
  assert.equal(cageDetailHint(.199, .399), 'Grid steps 0.20 to 0.40 mm · Shell walls from about 1.0 mm hold on all of them');
  // Exported at a coarser step than the grid's (the mesher's rungs: cageExportFactor), the wall reckoned at that step,
  // the grid's own step given as it is: the Needle at Extra fine, exported at Fine's step.
  assert.equal(cageDetailHint(.179, .179, { wallStep: .179 * 1.5 }), 'Grid step 0.18 mm · Shell walls from about 0.7 mm hold');
  // A grid that keeps deeper values beside its surface than that wall (cage-build.ts kept), where nothing more is said
  // of its branches: the thicker wall alone.
  assert.equal(cageDetailHint(.399, .399, { kept: 1.234 }), 'Grid step 0.40 mm · Shell walls from about 1.3 mm hold');
  // The wall that holds where a Cage's own branches meet (cageMeetingWall; scripts/cage-detail.test.mjs: the Crossing),
  // named besides, of it or of one among several, where it is thicker than the first; nothing more where it is not.
  assert.equal(cageDetailHint(.647, .647, { meeting: 2.912 }), 'Grid step 0.65 mm · Shell walls from about 1.5 mm hold, and from about 3.0 mm where its own branches meet');
  assert.equal(cageDetailHint(.399, .647, { several: true, meeting: 2.912 }),
    'Grid steps 0.40 to 0.65 mm · Shell walls from about 1.5 mm hold on all of them, and from about 3.0 mm where a Cage\'s own branches meet');
  assert.equal(cageDetailHint(.357, .357, { meeting: .82 }), 'Grid step 0.36 mm · Shell walls from about 0.9 mm hold');
  assert.equal(cageDetailHint(.357, .357, { kept: 1.234, meeting: 1.25 }), 'Grid step 0.36 mm · Shell walls from about 1.3 mm hold');
});

test('where a Cage\'s own branches meet and the true pass read values beside its surface itself, a Shell wall holds from about 4.5 of its export\'s steps, or as deep as it keeps there', () => {
  // The Crossing at Balanced, Fine and Extra fine, settled (scripts/cage-detail.test.mjs): its branches meet at six
  // places and the pass read values beside its surface itself (618, 1,022 and 2,630 of them); the deepest value it keeps
  // there, 2.562 mm at Balanced, is under 4.5 steps of 0.647 mm, and at Fine and Extra fine over 4.5 steps.
  assert.equal(cageMeetingWall({ contacts: 6, replaced: 618, kept: 2.562, step: .647 }), CAGE_MEETING_WALL_STEPS * .647);
  assert.equal(cageMeetingWall({ contacts: 6, replaced: 1022, kept: 2.467, step: .486 }), 2.467);
  assert.equal(cageMeetingWall({ contacts: 6, replaced: 2630, kept: 1.868, step: .324 }), 1.868);
  // Reckoned at the step the Cage exports at, coarser than its grid's where the mesher takes it so.
  assert.equal(cageMeetingWall({ contacts: 6, replaced: 2630, kept: 1.868, step: .324 * 1.5 }), CAGE_MEETING_WALL_STEPS * (.324 * 1.5));
  // The Needle settled: its branches meet at three places, but the pass found every value beside its surface right
  // and keeps nothing deeper than its first wall, which holds there: nothing more. With a point pulled across its own
  // shaft (scripts/cage-detail.test.mjs), the pass reads values there itself: 4.5 steps.
  assert.equal(cageMeetingWall({ contacts: 3, replaced: 0, kept: .615, step: .357 }), 0);
  assert.equal(cageMeetingWall({ contacts: 5, replaced: 2999, kept: .827, step: .481 }), CAGE_MEETING_WALL_STEPS * .481);
  // Its values all right, but kept deeper than its first wall (0.9 mm, from 2.3 steps rounded up): 4.5 steps there too.
  assert.equal(cageMeetingWall({ contacts: 3, replaced: 0, kept: 1.1, step: .357 }), CAGE_MEETING_WALL_STEPS * .357);
  // No branches meet (the Pinched curl, whose pass reads values beside its pinch itself): nothing; its depth kept goes
  // to the first wall.
  assert.equal(cageMeetingWall({ contacts: 0, replaced: 95, kept: .779, step: .451 }), 0);
});

test('a Cage alone is exported at its grid\'s step where the mesher takes it whole, otherwise at the first of the mesher\'s rungs that fits', () => {
  // The Needle, 30 by 30 by 55 mm: at Extra fine's step 1.5 times coarser, at Fine's and Balanced's as it is.
  const lower = [0, 0, 0], upper = [30, 30, 55];
  assert.deepEqual([.357, .268, .179].map(step => cageExportFactor(lower, upper, step)), [1, 1, 1.5]);
  // Far too bulky for every rung: the coarsest (the mesher goes no coarser).
  assert.equal(cageExportFactor([0, 0, 0], [1000, 1000, 1000], .1), MESHER_RUNGS[MESHER_RUNGS.length - 1]);
});
