import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { exportedSTL, stlTriangles } from './slice-export-kit.mjs';
import { wallOf } from './cage-walls.mjs';
import { elevenCages, labScripts } from './cage-grids.mjs';

// A Cage's Detail as it leaves Esper, through the page's own export (slice-export-kit.mjs) with the cage engine itself:
// a Shell wall of 0.7 mm on the Rounded box holds at Fine, where at Balanced it does not; at each level the wall the hint
// under Detail names holds, reckoned at the export's step where that is coarser than the grid's, and as well where a
// Cage's own branches meet; and each of the eleven cages alone, at each level, exports at its grid's own step wherever
// the Inspector says nothing of it, and as coarsely as its note says where it says so.
//
// Seen failing with the level kept on the Cage but not asked for (cage-volumes.ts making every grid at Balanced): the
// walls. And on a wrong cure of the note: judged on its grid's samples alone, against the 16.8 million a grid takes,
// rather than on the mesher's cells (no note, while the Needle and the Pinched curl export coarser at Extra fine).

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { newCageMesh, setCageDetail } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageBuilt } = await load('cage-volumes');
const { cageDetailShown, cageDetailRefusalOf } = await load('cage-detail');
const { NEW_SDF, normalizeSDF } = await load('sdf');
const { CAGE_DETAIL_LEVELS } = await load('volume-quality');
const builder = await createCageBuilder({ simd: generated('cage.wasm') }, generated('sphere.wasm'), cageLab());
const material = new THREE.MeshMatcapMaterial();
const [, roundedBox] = elevenCages(labScripts())[0];

/** A Cage of `record` at the level `id`, alone (no blend with anything). */
function cageAt(record, id, name = 'Cage') {
  const mesh = newCageMesh(structuredClone(record), material, 'white');
  mesh.name = name; mesh.userData.sdf = normalizeSDF({ ...NEW_SDF, blend: 0 }); setCageDetail(mesh, id); mesh.updateMatrixWorld();
  return mesh;
}

/** A Cage of `record` (the Rounded box unless given) at level `id` in a Shell group of a `wall` millimetres thick,
 * exported, and how its wall came out (cage-walls.mjs). */
async function shelled(id, wall, record = roundedBox) {
  clearCageGrids(); setCageGridMaker(builder);
  const group = new THREE.Mesh(new THREE.BufferGeometry(), material), cage = cageAt(record, id);
  group.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'shell', blend: 0, wall } };
  cage.userData.parentId = group.uuid;
  assert.deepEqual(await cagesSettled([cage]), []);
  return wallOf(stlTriangles((await exportedSTL([group, cage], [], { resolution: 1 })).stl), wall);
}

test('a Shell wall of 0.7 mm on the Rounded box holds at Fine, through the page\'s own export, where at Balanced it does not', async () => {
  const fine = await shelled('fine', .7);
  assert.ok(fine.cavities === 1 && fine.least >= .63 && fine.off === 0, `at Fine: ${fine.said}`);
  const balanced = await shelled('balanced', .7);
  assert.ok(balanced.least < .63 && balanced.off > 0, `at Balanced: ${balanced.said}`);
});

test('at each level the Shell wall the hint under Detail names holds on the Rounded box', async () => {
  const failed = [];
  for (const level of CAGE_DETAIL_LEVELS) {
    clearCageGrids(); setCageGridMaker(builder);
    const cage = cageAt(roundedBox, level.id);
    await cagesSettled([cage]);
    const { hint } = cageDetailShown([cage]), wall = Number(/Shell walls from about ([\d.]+) mm hold/.exec(hint)?.[1]);
    assert.ok(wall > 0, hint);
    const held = await shelled(level.id, wall);
    if (!(held.cavities === 1 && held.off === 0)) failed.push(`${level.label} (${hint}): ${held.said}`);
  }
  assert.deepEqual(failed, []);
});

// Where the mesher exports a Cage coarser than its grid (the Needle at Extra fine comes out at Fine's step: its note
// says so), the wall the hint names is reckoned at the export's step, and holds there; the step it gives is still the
// grid's own. Seen failing before: the hint named 0.5 mm, from the grid's step, and the Needle's export at Extra fine
// held 0.34 mm of it in places (74,232 corners of 1.25 million more than a tenth off). And on two wrong cures: the
// export's step given as the grid's step (the grid's step is what the hint says), and every Extra fine hint reckoned a
// level coarser (the Rounded box, which exports at its own step, would be told 0.7 mm where 0.5 mm holds).
test('where a Cage exports coarser than its grid, the hint names the Shell wall that holds at the export\'s step', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const box = cageAt(roundedBox, 'extra-fine', 'Rounded box');
  await cagesSettled([box]);
  assert.equal(cageDetailShown([box]).hint, 'Grid step 0.20 mm · Shell walls from about 0.5 mm hold');
  const [, needle] = elevenCages(labScripts()).find(([name]) => name === 'Needle');
  clearCageGrids(); setCageGridMaker(builder);
  const cage = cageAt(needle, 'extra-fine', 'Needle');
  await cagesSettled([cage]);
  const { hint, note } = cageDetailShown([cage]);
  assert.match(note ?? '', /^Extra fine shows more on screen than it exports/);
  const step = Number(/Grid step ([\d.]+) mm/.exec(hint)?.[1]), wall = Number(/Shell walls from about ([\d.]+) mm hold/.exec(hint)?.[1]);
  assert.ok(Math.abs(step - cageBuilt(cage).voxel) < .006, `the grid's own step: ${hint}`);
  const held = await shelled('extra-fine', wall, needle);
  assert.ok(held.cavities === 1 && held.off === 0, `${hint}: ${held.said}`);
});

/** `record` with each point `id` of `moves` at its `point`, as a drag leaves it: freeform, its frozen guide dropped. */
function pulled(record, moves) {
  const next = { ...structuredClone(record), freeform: true };
  delete next.frozen;
  for (const [id, point] of moves) next.verts[id] = point;
  return next;
}

/** The hint of `cage` alone under its Detail, and the Shell wall it names, once its form has come from `maker`. */
async function hinted(cage, maker = builder) {
  clearCageGrids(); setCageGridMaker(maker);
  assert.deepEqual(await cagesSettled([cage]), [], cage.name);
  const { hint } = cageDetailShown([cage]);
  return { hint, wall: Number(/Shell walls from about ([\d.]+) mm hold$/.exec(hint)?.[1]) };
}

// Where a Cage's own branches meet, the Shell wall that the hint names holds as well as anywhere else: its one cavity
// is there, and the clay comes out at nine tenths of the wall or more. On the Crossing, whose branches pass through each
// other at six places, at each level; on the Needle, whose branches meet at three; and on four poses of the census
// (scripts/cage-census.mjs, as its pose maker moves them): the Crossing pulled by a point (seed 29), with a point pulled
// far out (123) and with a cell collapsed (89), and the Needle with a point pulled across its own shaft (223).
// Beside such a place the engine's values near the surface once read too deep, and the first wall opened there or came
// out thin, so the hint named a second one (4.5 of the export's steps, or the deepest value kept). Now the depths there
// are measured (cage/true_distance.rs), and the clay a fillet leaves beside the air is held to a cell's diagonal
// (cage/fillet.rs, hold; its own test is in the crate, for these eight come out right without it).
// Seen failing on six of the eight with the engine from before the depths were measured (commit b381b65): the Crossing
// at every level (its 1.5 mm at Balanced came out at 1.25), two of its poses and the Needle's. And with main's engine
// of 24 December on all four poses, though it is told thicker walls there (2.4 mm for the Crossing pulled by a point).
test('the Shell wall the hint names holds where a Cage\'s own branches meet too, settled and dragged', async () => {
  const cages = elevenCages(labScripts()), named = name => cages.find(([title]) => title === name)[1];
  const collapsed = [[8, [0.6989120763158866, -0.653414613535749, -0.0062108978125266735]], [9, [0.6971553691316889, -0.641117663246365, -0.0062108978125266735]],
    [10, [0.6989120763158866, -0.653414613535749, 0.0062108978125266735]], [11, [0.6971553691316889, -0.641117663246365, 0.0062108978125266735]],
    [12, [0.7157388191286415, -0.6472378146368429, -0.00587517360644415]], [13, [0.7081937354237834, -0.638229908581043, -0.00587517360644415]],
    [14, [0.7157388191286415, -0.6472378146368429, 0.00587517360644415]], [15, [0.7081937354237834, -0.638229908581043, 0.00587517360644415]]];
  const poses = [
    ...CAGE_DETAIL_LEVELS.map(({ id }) => ['Crossing', id, named('Crossing')]), ['Needle', 'balanced', named('Needle')],
    ['Crossing pulled by a point', 'balanced', pulled(named('Crossing'), [[4, [0.5181788227749873, -1.2430272983150625, -1.5710058646103102]]])],
    ['Crossing with a point pulled far out', 'balanced', pulled(named('Crossing'), [[27, [-10.10930914021136, -0.7448384051478236, -2.6061410949881614]]])],
    ['Needle with a point pulled across its shaft', 'balanced', pulled(named('Needle'), [[21, [-0.8645064885714278, -0.861644973946251, -1.1253812385667117]]])],
    ['Crossing with a cell collapsed', 'fine', pulled(named('Crossing'), collapsed)],
  ];
  const failed = [];
  for (const [name, level, record] of poses) {
    const { hint, wall } = await hinted(cageAt(record, level, name));
    if (!(wall > 0)) { failed.push(`${name}: ${hint}`); continue; }
    const held = await shelled(level, wall, record);
    if (!(held.cavities === 1 && held.least >= .9 * wall)) failed.push(`${name} at ${level} (${hint}): ${held.said}`);
  }
  assert.deepEqual(failed, []);
});

// The hint's words for a Cage whose own branches meet are those for any other, and for several together the wall is the
// one that holds on all. A grid that keeps a value deeper beside its surface than that wall is told no thinner one than
// it, in the scene's millimetres: none does now, so the depth that the Crossing kept at Fine until 24 December, 2.467
// mm, is given by hand. Seen failing with the depth left out (2.3 mm told) and taken in the Cage's own millimetres
// (2.5 mm told to a Crossing twice the size).
test('a Cage whose own branches meet is told the one Shell wall, and never a thinner one than the deepest value its grid keeps', async () => {
  const cages = elevenCages(labScripts()), named = name => cages.find(([title]) => title === name)[1];
  const crossing = named('Crossing');
  // (Twice the size, at Fine: its steps in the scene's millimetres.)
  const large = () => {
    const cage = cageAt(crossing, 'fine', 'Large crossing');
    cage.scale.setScalar(2); cage.updateMatrixWorld();
    return cage;
  };
  assert.equal((await hinted(cageAt(crossing, 'balanced', 'Crossing'))).hint, 'Grid step 0.65 mm · Shell walls from about 1.5 mm hold');
  assert.equal((await hinted(cageAt(named('Needle'), 'balanced', 'Needle'))).hint, 'Grid step 0.36 mm · Shell walls from about 0.9 mm hold');
  assert.equal((await hinted(large())).hint, 'Grid step 0.97 mm · Shell walls from about 2.3 mm hold');
  const both = [cageAt(roundedBox, 'balanced', 'Rounded box'), cageAt(crossing, 'balanced', 'Crossing')];
  clearCageGrids(); setCageGridMaker(builder);
  assert.deepEqual(await cagesSettled(both), []);
  assert.equal(cageDetailShown(both).hint, 'Grid steps 0.40 to 0.65 mm · Shell walls from about 1.5 mm hold on all of them');
  const deep = { build: async (...asked) => ({ ...await builder.build(...asked), kept: 2.467 }) };
  assert.equal((await hinted(large(), deep)).hint, 'Grid step 0.97 mm · Shell walls from about 5.0 mm hold');
});

test('each of the eleven cages alone exports at its grid\'s step wherever the Inspector says nothing, and as coarsely as its note says where it says so', async () => {
  const wrong = [], coarser = [];
  for (const [name, record] of elevenCages(labScripts())) for (const level of CAGE_DETAIL_LEVELS) {
    clearCageGrids(); setCageGridMaker(builder);
    const cage = cageAt(record, level.id, name);
    assert.deepEqual(await cagesSettled([cage]), [], `${name} at ${level.label}`);
    // (None of the eleven is too large for any level.)
    assert.equal(cageDetailRefusalOf([cage], level.id), undefined, `${name} at ${level.label}`);
    const built = cageBuilt(cage), { note } = cageDetailShown([cage]);
    assert.equal(built.factor, level.factor, `${name} at ${level.label}`);
    const own = note?.startsWith(`${level.label} shows more on screen than it exports`) ? note : undefined;
    const exported = await exportedSTL([cage], [], { resolution: 1 }), coarsened = Math.max(1, ...exported.coarser);
    const longest = Math.max(...[0, 1, 2].map(axis => built.bounds[axis + 3] - built.bounds[axis]));
    const across = Math.round(longest / (built.voxel * coarsened)), told = Number(/about (\d+) samples across/.exec(own ?? '')?.[1]);
    if (own ? told !== across : coarsened > 1 + 1e-9) wrong.push(`${name} at ${level.label}: exported ${across} samples across; said: ${note ?? 'nothing'}`);
    if (coarsened > 1 + 1e-9) coarser.push(`${name} at ${level.label}, ${+coarsened.toFixed(3)} times`);
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(coarser, ['Needle at Extra fine, 1.5 times', 'Pinched curl at Extra fine, 1.5 times']);
});
