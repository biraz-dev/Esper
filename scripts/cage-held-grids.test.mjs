import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page } from './slice-kit.mjs';
import { exportedOnPage, helperRunner } from './export-page-kit.mjs';

// An operation meshed in several jobs takes one grid of each Cage in all of them (cage-volumes.ts holdCageGrids): each
// job read the grid its Cages showed as it began, so a grid that came between two jobs (a retry after the cage helper's
// trouble, landing while the first was meshed) gave pieces of two poses that meet nowhere (the final review of 22
// December). Here Export STL of a sliced Cage, its two pieces written as solids of their own, each in a job of its own
// (export-selection.ts meshExportSDFs; Mesh Master, the Hollower and Bake SDF start from the same selectionSTL).
//
// Seen failing before the change: the second piece's job carried the newest grid, the first's the one drawn.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageHelperTrouble } = await load('cage-volumes');
const { applyObjectVisibility } = await load('object-visibility');
const { isCage } = await load('grid-shape');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());

/** A Cage named `name` at the middle, Blend 0: the Rounded box, 30 mm across. */
function cage(name) {
  const mesh = newCageMesh(structuredClone(cageForm('box')), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = name; mesh.updateMatrixWorld();
  return mesh;
}
/** The grids of Cages a mesher's job carries. */
const gridsOf = job => [...job.objects.map(entry => entry.volume?.source?.key), job.cut?.cutter?.volume?.source?.key].filter(Boolean);

test('Export STL writes both pieces of a sliced Cage from one grid of it, though a newer one comes between their jobs', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const one = cage('Cage 1'), objects = [one];
  await cagesSettled([one]); cageShown(one);
  // Sliced down its middle with the Line cut, Slice on: two pieces, each a Cage with a hard cut keeping its side.
  applyObjectVisibility(objects);
  const tools = page(objects);
  tools.selection.select([one]);
  tools.cut(tools.pixel(.01, 2), tools.pixel(.01, -2));
  const pieces = objects.filter(isCage);
  assert.equal(pieces.length, 2, tools.reports.join('\n'));
  await cagesSettled(pieces); pieces.forEach(cageShown);
  const before = cageShown(pieces[0]).key;
  // The cage helper stops as the first piece's points move (its +x side 10 mm further): it is still drawn from the grid
  // before, and is written as drawn. While the first piece's job is meshed the helper is well again and the newest grid
  // comes.
  let trouble = true;
  setCageGridMaker({ build: (...asked) => trouble ? Promise.reject(cageHelperTrouble('The cage helper stopped.')) : builder.build(...asked) });
  const record = pieces[0].userData.cage;
  pieces[0].userData.cage = { ...record, verts: record.verts.map(point => point[0] > 0 ? [point[0] + .4, point[1], point[2]] : point), freeform: true };
  assert.deepEqual((await cagesSettled([pieces[0]])).map(left => left.drawn), [true]);
  // (The landing waits for the first job that carries the Cages: one before it carries none.)
  const grids = [];
  const runner = { async run(job, key) {
    const keys = gridsOf(job);
    if (keys.length) grids.push(keys);
    if (grids.length === 1 && trouble) { trouble = false; await cagesSettled([pieces[0]]); }
    return helperRunner.run(job, key);
  }, cancel() {} };
  const { line, file } = await exportedOnPage(objects, [], { runner });
  assert.ok(file && line.startsWith('Exported ') && line.includes('is written as drawn'), line);
  const newest = cageShown(pieces[0]).key;
  assert.notEqual(newest, before, 'the newest grid came');
  assert.ok(grids.length >= 2, `a job for each piece (${grids.length})`);
  assert.ok(grids.every(keys => keys.length === 2 && keys.every(key => key === before)),
    `every job from the grid the piece was drawn from (${grids.map(keys => keys.join(' and ')).join('; then ')})`);
});
