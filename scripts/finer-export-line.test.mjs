import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { makeScene } from './slice-search-kit.mjs';
import { exportedSTL, enlarged } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// The export line's "Finer where detailed" note (main-files.ts, Export STL) says what the finer meshing did over every
// job of the export, each job once (the review of 19 December). It summed the converted shapes' own records, and each
// holds the total of the last job it was meshed in: a form with two converted shapes in one job was counted twice, and
// a parted export (a job for each piece, each holding the whole form) gave the last piece's job once for each
// converted shape and nothing of the others. For the first scene below the line said "942 cells meshed twice as
// finely, 225,512 triangles became 239,456" where its jobs meshed 39,359 cells finer, 802,216 triangles becoming
// 1,150,696. Wrong cures tried, each failing a test: each job's total added once for each converted shape in it (as the
// records did); the last job's total kept, not added to; the jobs counted only where a form is parted; the second
// pass's count (written again where a solid was not closed) begun from the first pass's.
const { finerExportNote, closingAgain, slicedExport } = await load('export-selection');
const { prepareVolumeConversion } = await load('volume-conversion');
const { normalizeSDF } = await load('sdf');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports, nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const runner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job); } };

const sum = jobs => jobs.reduce((total, job) => job ? { cells: total.cells + job.cells, before: total.before + job.before, after: total.after + job.after } : total,
  { cells: 0, before: 0, after: 0 });
const tick = (objects, on = true) => {
  for (const object of objects) if (object.userData.kind === 'sdf-volume') {
    const { finer: _, ...volume } = object.userData.volume;
    object.userData.volume = on ? { ...volume, finer: true } : volume;
  }
};
const said = refined => [refined.cells, refined.before, refined.after];
const note = ({ cells, before, after }) => ` · Finer where detailed: ${cells.toLocaleString()} cells meshed twice as finely, ${before.toLocaleString()} triangles became ${after.toLocaleString()}`;

test('a parted export says what every job of it meshed finer, each job once', async () => {
  // A converted ball and a hard cutter in a group, with a cutting group, sliced by a Circle; the pieces left in place.
  const { objects } = makeScene(6, { converted: true, after: 'in place' });
  enlarged(objects, 40); tick(objects);
  const { told, finer } = await exportedSTL(objects, [], { resolution: 2 });
  assert.equal(told.solids, 2, 'the pieces written as solids of their own');
  assert.ok(finer.filter(job => job?.cells).length >= 2, 'more than one job meshed finer');
  const truth = sum(finer);
  assert.deepEqual(said(told.refined), said(truth));
  assert.equal(finerExportNote(told.refined), note(truth));
});

test('a form with two converted shapes in one job is counted once; with the tick off, nothing is said', async () => {
  // An octahedron turned off the axes, converted (finer-export.test.mjs: every edge a crease the lattice crosses at a
  // slant), and its copy 4 mm aside: one form, not sliced, meshed in one job.
  const geometry = new THREE.OctahedronGeometry(10).toNonIndexed();
  geometry.rotateX(0.37); geometry.rotateY(0.61);
  const crystal = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  crystal.name = 'Crystal'; crystal.userData = { kind: 'stl' };
  const converted = await prepareVolumeConversion(crystal, [crystal], { resolution: 2, decimation: 0 }, runner, 'convert', { voxelSize: .5 });
  Object.assign(crystal.userData, { kind: 'sdf-volume', volume: converted.settings, sdf: normalizeSDF({ blend: 0, operation: 'union' }) });
  crystal.updateMatrixWorld();
  const copy = crystal.clone(false);
  copy.name = 'Crystal 2'; copy.position.x += 4; copy.updateMatrixWorld();
  const objects = [crystal, copy];
  tick(objects);
  const { told, finer } = await exportedSTL(objects, [], { resolution: 2 });
  assert.deepEqual([finer.length, told.solids], [1, 0], 'one job, nothing parted');
  assert.ok(finer[0]?.cells > 0, 'the job meshed finer');
  assert.deepEqual(said(told.refined), said(finer[0]));
  assert.equal(finerExportNote(told.refined), note(finer[0]));
  tick(objects, false);
  const off = await exportedSTL(objects, [], { resolution: 2 });
  assert.equal(finerExportNote(off.told.refined), '');
});

test('an export written again, where a solid was not closed, counts only its own jobs', () => {
  // (main-files.ts selectionSTL then takes the second pass's record over the first's.)
  const told = { ...slicedExport(), solids: 2, parts: new Map([['a', 1], ['b', 2]]), open: [2], refined: { marked: 3, cells: 5, before: 7, after: 9 } };
  const again = closingAgain(told);
  assert.deepEqual(again.refined, { marked: 0, cells: 0, before: 0, after: 0 });
  assert.equal(finerExportNote(again.refined), '');
});

// A helper keeps the mesh of a lone converted shape moved only rigidly (volume.ts rigidCache), and gives it again to
// the next export with nothing meshed: the same finer mesh, written to the same file, but its job's record held
// nothing of Finer where detailed, so a second export said nothing of it (the review of 19 December). The kept mesh
// keeps its count now. Wrong cures tried, each failing: the count not kept (as before); the kept count taken in place
// of the export's, not added to it (two forms, both kept, say only one's); the job's running total kept with each
// mesh, not that shape's own (two shapes meshed in one job, both kept, said more than they had).
test('an export of a converted shape again, unchanged or moved, says what the first said of Finer where detailed', async () => {
  const geometry = new THREE.OctahedronGeometry(10).toNonIndexed();
  geometry.rotateX(0.37); geometry.rotateY(0.61);
  const crystal = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  crystal.name = 'Lone crystal'; crystal.userData = { kind: 'stl' };
  // (A size of its own, so that no other test's mesh is kept for it.)
  crystal.scale.setScalar(1.1);
  const converted = await prepareVolumeConversion(crystal, [crystal], { resolution: 2, decimation: 0 }, runner, 'convert', { voxelSize: .5 });
  Object.assign(crystal.userData, { kind: 'sdf-volume', volume: converted.settings, sdf: normalizeSDF({ blend: 0, operation: 'union' }) });
  crystal.updateMatrixWorld();
  tick([crystal]);
  const first = await exportedSTL([crystal], [], { resolution: 2 });
  assert.ok(first.told.refined.cells > 0, 'meshed finer');
  for (const label of ['the same again', 'moved 3 mm']) {
    if (label.startsWith('moved')) { crystal.position.x += 3; crystal.updateMatrixWorld(); }
    const again = await exportedSTL([crystal], [], { resolution: 2 });
    assert.equal(again.stl.byteLength, first.stl.byteLength, `${label}: the same mesh`);
    assert.deepEqual(said(again.told.refined), said(first.told.refined), label);
  }
  // Beside another form, its mesh kept too, in one export: both counted.
  const other = crystal.clone(false);
  other.name = 'Far crystal'; other.position.x += 60; other.updateMatrixWorld();
  assert.deepEqual(said((await exportedSTL([other], [], { resolution: 2 })).told.refined), said(first.told.refined), 'the other alone');
  const both = await exportedSTL([crystal, other], [], { resolution: 2 });
  assert.deepEqual(said(both.told.refined), said(first.told.refined).map(count => 2 * count), 'two forms of the same');
});

test('two converted shapes meshed in one job, then both kept, say on every export what the first said', async () => {
  // Two lone converted shapes of sizes of their own, 60 mm apart, meshed afresh in the first export's job, then each
  // kept and given again. (The review of 19 December: a kept mesh holding its job's running total, not its own count,
  // would say 13,599 cells and 194,440 triangles on the repeats, where the first export said 9,573 and 140,086.)
  const crystalOf = async (name, size, x) => {
    const geometry = new THREE.OctahedronGeometry(size);
    geometry.rotateX(0.37); geometry.rotateY(0.61);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    mesh.name = name; mesh.userData = { kind: 'stl' };
    const converted = await prepareVolumeConversion(mesh, [mesh], { resolution: 2, decimation: 0 }, runner, 'convert', { voxelSize: .5 });
    Object.assign(mesh.userData, { kind: 'sdf-volume', volume: converted.settings, sdf: normalizeSDF({ blend: 0, operation: 'union' }) });
    mesh.position.x = x; mesh.updateMatrixWorld();
    return mesh;
  };
  const crystals = [await crystalOf('Small crystal', 9.3, 0), await crystalOf('Large crystal', 12.7, 60)];
  tick(crystals);
  const first = await exportedSTL(crystals, [], { resolution: 2 });
  assert.ok(first.finer.filter(job => job?.cells).length === 1 && first.told.refined.cells > 0, 'meshed finer, in one job');
  assert.deepEqual(said(first.told.refined), said(sum(first.finer)));
  for (const time of ['second', 'third']) {
    const again = await exportedSTL(crystals, [], { resolution: 2 });
    assert.equal(again.stl.byteLength, first.stl.byteLength, `${time} export: the same file`);
    assert.deepEqual(said(again.told.refined), said(first.told.refined), `${time} export`);
  }
});
