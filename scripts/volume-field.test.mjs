import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// The field at points for scenes holding converted meshes (src/volume.ts
// volumeFieldAt, rust/src/field.rs nv_field_points): what tools ask where
// sdfFieldAt cannot answer, as an export meshes the shapes. Converted
// meshes give exact distances to their triangles within the asked reach,
// and as deep as a shell's wall needs without one.
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeFieldJob, executeVolumeJob, volumeFieldAt } = await load('volume');
const { descriptorField, executeSDFJob } = await load('sdf-job-executor');
const { panelPieces, panelKeys, keyDepth, heightAbove } = await load('panel-cuts');
const { normalizePanelSDF } = await load('sdf-scope');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));

// A box from -1 to 1 on every axis, stored with voxels of 0.05 and a band of
// 4: its grid saturates 0.2 from the surface.
const positions = boxTriangles(2, 2, 2), voxel = .05;
const settings = { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 1024 };
const grid = nano.convert(positions, settings, true);
const boxField = ([x, y, z]) => {
  const q = [x, y, z].map(c => Math.abs(c) - 1);
  return Math.hypot(...q.map(c => Math.max(c, 0))) + Math.min(Math.max(...q), 0);
};
const volume = (extra = {}, matrix = new THREE.Matrix4()) => ({ id: 'box', kind: 'sdf-volume', matrix: matrix.toArray(),
  parameters: { blend: 0, operation: 'union' }, volume: { source: { key: 'field-box', positions, grid }, fields: [], settings }, ...extra });
const sphere = (id, center, radius, parameters = {}) => ({ id, kind: 'sdf-sphere',
  matrix: new THREE.Matrix4().makeScale(radius, radius, radius).setPosition(...center).toArray(), parameters: { blend: 0, operation: 'union', ...parameters } });
const job = objects => ({ objects, settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export' });
const shelled = wall => volume({ groups: ['shell'], shells: [{ id: 'shell', wall }] });
const points = list => Float32Array.from(list.flat());

test('a converted mesh is exact within the reach asked, its grid beyond', () => {
  const at = [[0, 0, 0], [3, 0, 0], [1.03, .3, .2], [.5, .1, -.2], [1.4, 1.3, 0]];
  const exact = volumeFieldAt(rust, nano, job([volume()]), points(at), 10);
  for (const [i, p] of at.entries()) assert(Math.abs(exact[i] - boxField(p)) < 1e-5, `${exact[i]} at ${p}`);
  // Without a reach the stored grid answers: near the surface within its
  // estimate, the middle and the far point saturated at the band.
  const stored = volumeFieldAt(rust, nano, job([volume()]), points(at), 0);
  assert(Math.abs(stored[2] - boxField(at[2])) < voxel / 2, `${stored[2]}`);
  assert(stored[0] < -.15 && stored[0] > -.5 && stored[1] > .15 && stored[1] < .5, `${stored[0]}, ${stored[1]}`);
  // Moved and scaled twice as large, the distances are the world's.
  const moved = volumeFieldAt(rust, nano, job([volume({}, new THREE.Matrix4().makeScale(2, 2, 2).setPosition(5, 0, 0))]), points([[5, 0, 0], [8, 0, 0]]), 10);
  assert(Math.abs(moved[0] + 2) < 1e-5 && Math.abs(moved[1] - 1) < 1e-5, `${moved}`);
});

test('a shelled converted mesh has its cavity outside, its wall inside, deeper than the band', () => {
  // A wall of 0.4, twice the band: the grid alone would fill the cavity.
  // Exact to twice the wall and the band (0.95) in from the surface, held
  // there deeper: the cavity's middle (1 in) is outside, by 0.55 of its 0.6.
  const at = [[.8, 0, 0], [.5, .1, 0], [.3, .2, 0], [1.2, 0, 0], [0, 0, 0]];
  const values = volumeFieldAt(rust, nano, job([shelled(.4)]), points(at), 0);
  const expected = at.map(p => { const v = boxField(p); return Math.max(v, -v - .4); });
  for (const [i, p] of at.slice(0, 4).entries()) assert(Math.abs(values[i] - expected[i]) < 1e-5, `${values[i]} for ${expected[i]} at ${p}`);
  assert(values[0] < 0 && values[1] > 0 && values[2] > 0);
  assert(Math.abs(values[4] - (.95 - .4)) < 1e-5, `the middle: ${values[4]}`);
  // Asked to reach that far, it is exact there too.
  assert(Math.abs(volumeFieldAt(rust, nano, job([shelled(.4)]), points([[0, 0, 0]]), 2)[0] - .6) < 1e-5);
});

test('connected shapes combine as they mesh; apart, the nearer decides', () => {
  // A ball cutting the box's corner, and a ball far away.
  const cut = sphere('cut', [1, 1, 1], .5, { operation: 'subtract' }), far = sphere('far', [6, 0, 0], .5);
  const at = [[1, 1, 1], [.7, .7, .7], [6, 0, 0], [3.5, 0, 0], [0, 0, 0]];
  const values = volumeFieldAt(rust, nano, job([volume(), cut, far]), points(at), 10);
  const expected = at.map(([x, y, z]) => Math.min(Math.max(boxField([x, y, z]), .5 - Math.hypot(x - 1, y - 1, z - 1)), Math.hypot(x - 6, y, z) - .5));
  for (const [i, p] of at.entries()) assert(Math.abs(values[i] - expected[i]) < 1e-5, `${values[i]} for ${expected[i]} at ${p}`);
  // Primitives alone are evaluated as the SDF mesher evaluates them.
  const alone = volumeFieldAt(rust, nano, job([far]), points(at), 0);
  for (const [i, [x, y, z]] of at.entries()) assert(Math.abs(alone[i] - (Math.hypot(x - 6, y, z) - .5)) < 1e-5);
  // No solid: nothing is inside anywhere.
  assert(volumeFieldAt(rust, nano, job([cut]), points(at), 0).every(value => value === Infinity));
  // As a field job: one buffer of the values.
  const [buffer] = executeFieldJob(rust, nano, { ...job([volume(), cut, far]), field: { points: points(at), reach: 10 } });
  assert.equal(buffer.id, 'field');
  assert.deepEqual(Array.from(buffer.vertices), Array.from(values));
});

test('any number of converted meshes apart from each other are asked together, more than the kernel keeps by itself', () => {
  // (Eight, or 64 MiB. With more, Matrix and Make Panels stopped: "The volume is no longer loaded", until 31 December.)
  const boxes = Array.from({ length: 12 }, (_, i) => { const width = 2 + i * .1, positions = boxTriangles(width, 2, 2);
    return { width, entry: { ...volume({}, new THREE.Matrix4().makeTranslation(i * 5, 0, 0)), id: `box ${i}`, volume: { source: { key: `field-box-${i}`, positions, grid: nano.convert(positions, settings, true) }, fields: [], settings } } }; });
  const values = volumeFieldAt(rust, nano, job(boxes.map(box => box.entry)), points(boxes.map((_, i) => [i * 5, 0, 1.1])), 10);
  for (const [i] of boxes.entries()) assert(Math.abs(values[i] - .1) < 1e-5, `box ${i}: ${values[i]}`);
});

test('a field job on shapes alone joins only those that meet, as they mesh', () => {
  // Two balls joined without a blend, and far away a ball that blends widely, whose id sorts first.
  const balls = [sphere('a-far', [20, 0, 0], .5, { blend: .3 }), sphere('b-left', [-.3, 0, 0], .5), sphere('c-right', [.3, 0, 0], .5)];
  // On the crease between the two (as far from each), beside it, and at the far ball.
  const at = [[0, .4, 0], [0, 0, .4], [.05, .38, .1], [0, .5, 0], [20, 0, 0], [19.2, 0, 0]];
  const expected = at.map(([x, y, z]) => Math.min(Math.hypot(x + .3, y, z) - .5, Math.hypot(x - .3, y, z) - .5, Math.hypot(x - 20, y, z) - .5));
  // With no kernel for converted meshes (a job that holds none), and with one.
  for (const kernel of [undefined, nano]) {
    const [buffer] = executeFieldJob(rust, kernel, { ...job(balls), field: { points: points(at), reach: 0 } });
    for (const [i, p] of at.entries()) assert(Math.abs(buffer.vertices[i] - expected[i]) < 1e-5, `${buffer.vertices[i]} for ${expected[i]} at ${p}`);
  }
});

test("Panels' searches find the pieces and keys of a shelled converted mesh", async () => {
  // Through the field job, as the worker answers it.
  const field = (at, reach) => executeFieldJob(rust, nano, { ...job([shelled(.4)]), field: { points: at, reach } })[0].vertices;
  const cut = { id: 'cut', origin: new THREE.Vector3(0, .1, 0), normal: new THREE.Vector3(0, 1, 0),
    settings: normalizePanelSDF({ operation: 'panel', joint: 'keys', key: .16, spacing: .6, clearance: .01 }) };
  const bounds = new THREE.Box3(new THREE.Vector3(-1.1, -1.1, -1.1), new THREE.Vector3(1.1, 1.1, 1.1));
  assert.deepEqual(await panelPieces([cut], field, bounds, .1), [[false], [true]]);
  const keys = await panelKeys([cut], field, bounds);
  assert(keys.length >= 8, `${keys.length} keys`);
  for (const key of keys) {
    assert(Math.abs(heightAbove(cut, key.center)) < 1e-6);
    // In the wall's middle: 0.2 in from a face, deep enough for the socket.
    const depth = -Math.max(boxField(key.center.toArray()), -boxField(key.center.toArray()) - .4);
    assert(depth >= keyDepth(cut.settings) - 1e-6 && Math.abs(depth - .2) < .03, `${depth} at ${key.center.toArray()}`);
  }
});

test('a volume whose job came as a copy, and whose grid went back to the page, keeps its kernel id', () => {
  // A worker receives each job as a copy and transfers its result's grid
  // back, emptying the array the kernel was given: the kernel still knows
  // the volume by its bytes, and keeps its id, distance BVH and helpers' copies.
  const copy = x => structuredClone(job([volume({ parameters: { blend: .2, operation: 'union' } }), sphere('ball', [1 + x, 0, 0], .5, { blend: .2 })]));
  const ids = [];
  for (let round = 0; round < 3; round++) {
    const buffers = executeVolumeJob(rust, nano, { ...copy(round * .01), quality: 'preview' });
    const grids = [...new Set(buffers.flatMap(buffer => buffer.volume ? [buffer.volume.source.grid.buffer] : []))];
    assert(grids.length > 0, 'a result grid');
    structuredClone(buffers, { transfer: grids });
    assert.equal(grids[0].byteLength, 0, 'the result grid went to the page');
    ids.push(nano.volumeSources().map(source => source.id));
  }
  assert.deepEqual(ids[1], ids[0]);
  assert.deepEqual(ids[2], ids[0]);
  assert(nano.volumeSources().every(source => source.grid.byteLength > 0), 'the kernel keeps its own bytes');
});

// A converted box beside two balls of a group G: `b`, which touches the box
// and does not blend, and `c`, which blends by 0.3. G is a group only while
// something cuts inside it (sdf-scope.ts); its shapes then blend among
// themselves and join the box as one, by the widest blend among them, so the
// box and `b` meet in a fillet. `cutting` makes G: a cutter of G's, or a
// ball in a Subtract group that cuts inside G. `asVolume` false gives the
// same scene of SDF shapes alone, as the display shows it.
const smallBox = boxTriangles(.8, .6, .7), fine = { voxelSize: .02, previewVoxelSize: .02, exportVoxelSize: .02, bandVoxels: 4, memoryLimitMB: 1024 };
const smallGrid = nano.convert(smallBox, fine, true);
const boxAt = [-.55, 0, 0];
const grouped = (asVolume, cutting) => [
  asVolume ? { id: 'a-box', kind: 'sdf-volume', matrix: new THREE.Matrix4().setPosition(...boxAt).toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: 'field-small-box', positions: smallBox, grid: smallGrid }, fields: [], settings: fine } }
    : { id: 'a-box', kind: 'sdf-cube', matrix: new THREE.Matrix4().setPosition(...boxAt).toArray(), parameters: { blend: 0, operation: 'union', width: .8, height: .6, depth: .7 } },
  { ...sphere('b', [0, .2, 0], .4), groups: ['G'] }, { ...sphere('c', [.75, 0, 0], .3, { blend: .3 }), groups: ['G'] }, cutting];
const cutterOfG = (center, radius = .2) => ({ ...sphere('d', center, radius, { operation: 'subtract' }), groups: ['G'] });
const assemblyInG = center => ({ ...sphere('d', center, .2), groups: ['G', 'A'], assemblies: [{ id: 'A', scope: 'G', operation: 'subtract', blend: 0 }] });
const parked = [4, 4, 4];
// Points all round the form, the same every run.
const around = (() => { let seed = 7; return Float32Array.from({ length: 6000 * 3 }, () => ((seed = seed * 16807 % 2147483647) / 2147483647 - .5) * 2.6); })();
const farthest = values => values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
// How far a job's meshes lie from the surface of `field`, at their farthest vertex.
const offSurface = (buffers, objects, field) => Math.max(...buffers.filter(buffer => buffer.vertices.length).map(buffer => {
  const matrix = new THREE.Matrix4().fromArray(objects.find(object => object.id === buffer.id).matrix), point = new THREE.Vector3();
  const world = new Float32Array(buffer.vertices.length / 2);
  for (let i = 0; i < world.length / 3; i++) point.fromArray(buffer.vertices, i * 6).applyMatrix4(matrix).toArray(world, i * 3);
  return farthest(field(world));
}));

test('a cutter parked far from its group still makes it a group: its shapes blend as the display shows them', () => {
  for (const [name, cutting] of [['a grouped cutter', cutterOfG(parked)], ['a cutting group inside the group', assemblyInG(parked)]]) {
    const shown = descriptorField(rust, grouped(false, cutting));
    // The fillet where the box meets `b` is 0.075 deep (a quarter of the blend): without the group there is none.
    const values = volumeFieldAt(rust, nano, job(grouped(true, cutting)), around, 10), expected = shown(around);
    assert(farthest(values.map((value, i) => value - expected[i])) < 1e-3, `${name}: the field with a converted mesh is the display's`);
    // Shapes alone, in a job that goes the converted meshes' way.
    const alone = volumeFieldAt(rust, nano, job(grouped(false, cutting)), around, 10);
    assert(farthest(alone.map((value, i) => value - expected[i])) < 1e-6, `${name}: so is the field of SDF shapes alone`);
    for (const quality of ['preview', 'export']) {
      const objects = grouped(true, cutting), off = offSurface(executeVolumeJob(rust, nano, { ...job(objects), quality, indexed: true }), objects, shown);
      assert(off < .02, `${name}, ${quality}: the mesh lies ${off} from the displayed surface`);
    }
  }
});

test('a small grouped cutter parked far away keeps its group without making the sampling finer', () => {
  // Its surface is nowhere near: nothing of it could be missed between samples.
  const cells = cutting => executeVolumeJob(rust, nano, { ...job(grouped(true, cutting)), indexed: true })[0].volume.metrics;
  const plain = cells(cutterOfG(parked)), tiny = cells(cutterOfG(parked, .01));
  assert.equal(tiny.cells, plain.cells);
  assert.equal(tiny.coarsened, undefined);
  // Beside the form it does: it must not be missed there.
  assert(cells(cutterOfG([.75, .3, 0], .1)).cells > plain.cells);
});

test('SDF shapes whose group is made by a converted mesh parked far away are meshed as SDF shapes, in their group', () => {
  // The cutter is a converted mesh; the form is not. The SDF mesher meshes
  // the form (no lattice of the cutter's is laid over it), as one of a group.
  const stamp = { id: 'd', kind: 'sdf-volume', matrix: new THREE.Matrix4().setPosition(...parked).toArray(), parameters: { blend: 0, operation: 'subtract' }, groups: ['G'],
    volume: { source: { key: 'field-small-box', positions: smallBox, grid: smallGrid }, fields: [], settings: fine } };
  const objects = grouped(false, stamp), shown = descriptorField(rust, grouped(false, cutterOfG(parked)));
  const buffers = executeVolumeJob(rust, nano, { ...job(objects), quality: 'preview', indexed: true });
  assert.equal(buffers[3].volume.metrics.cells, 0, 'no lattice');
  const off = offSurface(buffers, objects, shown);
  assert(off < .01, `the mesh lies ${off} from the displayed surface`);
  // Exactly the SDF mesher's mesh of the form with a cutter of SDF shapes parked there.
  const same = executeSDFJob(rust, { ...job(grouped(false, cutterOfG(parked))), quality: 'preview', indexed: true });
  for (const [i, buffer] of buffers.slice(0, 3).entries()) assert.deepEqual(buffer.vertices, same[i].vertices);
});
