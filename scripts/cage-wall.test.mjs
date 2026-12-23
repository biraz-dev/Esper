import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { exportedSTL, stlTriangles } from './slice-export-kit.mjs';
import { wallOf } from './cage-walls.mjs';
import { elevenCages, labScripts } from './cage-grids.mjs';

// A Shell's wall where a Cage's own parts cross, through the page's own export (slice-export-kit.mjs) with the cage
// engine itself. The Crossing's branches pass through each other; beside them, inside, the engine's grid reads a step
// or more too deep, and before the true-distance pass measured there from the surface itself (cage/true_distance.rs) a
// 2.5 mm wall came out 1.687 mm thin in places at Balanced, with 10,199 of its cavity's 354,060 corners more than a
// tenth off the wall (2.9%).
//
// Seen failing so, and on three wrong cures: a second round of the pass's sweeps alone (the same, 1.687 mm and 10,199);
// the engine's values kept one ring of nodes further out than the corners of the cells the surface crosses (1.098 mm,
// 1,135 off); and every value read from the pass, the surface's own corners too (2.117 mm, 10,285 off). Two more wrong
// cures hold this wall and fail the Rounded box's 0.7 mm wall at Fine (cage-detail.test.mjs, its first test): only the
// corners of the crossed cells kept, with nothing kept of the engine's values elsewhere (0.532 mm, 17,194 of 821,652
// corners off), and stage 1's own pick as first written, which kept those corners and started from the engine's own
// values there (0.548 mm, 5,637 off). The pass without its starts at the half-resolution nodes within the band holds
// both and fails the far-distance proof in cage/true_distance_tests.rs instead (1.108 times the true distance, against
// 1.07, 4 to 8 grid steps out).

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { newCageMesh, setCageDetail } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled } = await load('cage-volumes');
const { NEW_SDF, normalizeSDF } = await load('sdf');
const builder = await createCageBuilder({ simd: generated('cage.wasm') }, generated('sphere.wasm'), cageLab());
const material = new THREE.MeshMatcapMaterial();
const [, crossing] = elevenCages(labScripts()).find(([name]) => name === 'Crossing');

/** `record` as a Cage at the level `id`, alone in a Shell group of a `wall` millimetres thick, exported, and how its
 * wall came out (cage-walls.mjs). */
async function shelled(id, wall, record) {
  clearCageGrids(); setCageGridMaker(builder);
  const group = new THREE.Mesh(new THREE.BufferGeometry(), material), cage = newCageMesh(structuredClone(record), material, 'white');
  cage.userData.sdf = normalizeSDF({ ...NEW_SDF, blend: 0 }); setCageDetail(cage, id); cage.updateMatrixWorld();
  group.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'shell', blend: 0, wall } };
  cage.userData.parentId = group.uuid;
  assert.deepEqual(await cagesSettled([cage]), []);
  return wallOf(stlTriangles((await exportedSTL([group, cage], [], { resolution: 1 })).stl), wall);
}

test('a 2.5 mm Shell wall holds where the Crossing\'s own branches pass through each other, through the page\'s own export', async () => {
  const held = await shelled('balanced', 2.5, crossing);
  assert.ok(held.cavities === 1 && held.least >= 2.2 && held.off <= held.corners / 1000, held.said);
});

// Inside along a sharp edge, on the middle line between its two faces, the engine's values are right, and a distance
// read between the pass's half-resolution nodes runs shallow, by most of a step: there the engine's values stay, as
// they agree with the distance to the nearest closest point those nodes hold. The Twin horns' 1.9 mm wall at Balanced
// (the wall the hint under Detail names) comes out 1.771 to 2.249 mm, as with stage 1's pass, which kept every value
// within 4 steps. Seen failing on the pass that read the distance between the nodes alone (thicker along the horns'
// edges, to 2.523 mm, with 1,434 corners more than a tenth off against 400), and on a wrong cure that read the distance
// to the nearest closest point alone (thinner, to 1.562 mm).
test('along the Twin horns\' sharp edges a 1.9 mm Shell wall comes out no thinner and no thicker than with the engine\'s own values there', async () => {
  const [, horns] = elevenCages(labScripts()).find(([name]) => name === 'Twin horns');
  const held = await shelled('balanced', 1.9, horns);
  assert.ok(held.cavities === 1 && held.least >= 1.71 && held.most <= 2.28 && held.off <= 600, held.said);
});
