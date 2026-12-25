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
// under Detail names holds, reckoned at the export's step where that is coarser than the grid's; a Cage whose own
// branches meet is told the wall that holds there, where that is thicker; and each of the eleven cages alone, at each
// level, exports at its grid's own step wherever the Inspector says nothing of it, and as coarsely as its note says
// where it says so.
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

// The Crossing's branches pass through each other (six places where its own branches meet, as the engine finds them).
// Beside them the engine's own values near the surface can read too deep, or too shallow over a branch buried in another.
// The true-distance pass keeps those that place the surface, and the others there that lie within half a step of its own
// reading (cage/true_distance.rs), so a Shell wall comes out thinner there than asked: the 1.5 mm wall the hint names at
// Balanced leaves its cavity, and only 1.25 mm of clay in places (0.834 of itself). So where a Cage's own branches meet and
// the pass read values beside its surface itself, the hint names the wall that holds there too (volume-quality.ts
// cageMeetingWall): 4.5 of the export's steps, or the deepest value kept beside the surface where that is deeper, rounded
// up to a tenth of a millimetre: 3.0 mm at Balanced, 2.2 at Fine and 1.5 at Extra fine, each holding to nine tenths of
// itself at the least. They are cautious: by that measure walls hold from 1.7, 1.4 and 1.0 mm. And nothing more where the
// pass read none and the first wall holds (the Needle, whose branches meet as well).
// Until the engine told what is seen of a Cage from what is buried in it (cage/skins.rs, 24 December) the deepest of those
// values was 2.56 mm at Balanced, a 1.5 mm wall opened there and left no cavity at all, walls held from 2.5, 2.2 and
// 1.6 mm, and the hint named 2.5 mm at Fine and 1.9 at Extra fine, from that deepest value. (Of the census's 93 poses whose
// branches meet, 17 kept a value over 3 steps deep, one of them 9.6. None does now.) A Cage that keeps such a value is
// still to be told of it, so its hint is held to the depth it once kept, given by hand.
// Seen failing on: no second wall named, one wall for every level (3.5 mm), the second named wherever branches meet (the
// Needle told 1.7 mm), the depth taken in the Cage's own millimetres, not the scene's (a Crossing twice the size told
// 4.4 mm, not 5.0), and the steps alone, without the deepest value (the same).
test('where a Cage\'s own branches meet the hint names the Shell wall that holds there, and nothing more where the first one holds', async () => {
  const cages = elevenCages(labScripts()), named = name => cages.find(([title]) => title === name)[1];
  const crossing = named('Crossing');
  const first = await shelled('balanced', 1.5, crossing);
  assert.ok(first.cavities === 1 && first.least < .9 * 1.5, `the Crossing in a 1.5 mm Shell at Balanced: ${first.said}`);
  const failed = [], hints = [];
  for (const level of CAGE_DETAIL_LEVELS) {
    clearCageGrids(); setCageGridMaker(builder);
    const cage = cageAt(crossing, level.id, 'Crossing');
    await cagesSettled([cage]);
    const { hint } = cageDetailShown([cage]), wall = Number(/, and from about ([\d.]+) mm where its own branches meet$/.exec(hint)?.[1]);
    hints.push(hint);
    assert.ok(wall > 0, hint);
    const held = await shelled(level.id, wall, crossing);
    if (!(held.cavities === 1 && held.least >= .9 * wall)) failed.push(`${level.label} (${hint}): ${held.said}`);
  }
  assert.deepEqual(failed, []);
  assert.deepEqual(hints, [
    'Grid step 0.65 mm · Shell walls from about 1.5 mm hold, and from about 3.0 mm where its own branches meet',
    'Grid step 0.49 mm · Shell walls from about 1.2 mm hold, and from about 2.2 mm where its own branches meet',
    'Grid step 0.32 mm · Shell walls from about 0.8 mm hold, and from about 1.5 mm where its own branches meet',
  ]);
  clearCageGrids(); setCageGridMaker(builder);
  const [box, cross, pinched, needle, large] = [cageAt(roundedBox, 'balanced', 'Rounded box'), cageAt(crossing, 'balanced', 'Crossing'),
    cageAt(named('Pinch'), 'balanced', 'Pinch'), cageAt(named('Needle'), 'balanced', 'Needle'), cageAt(crossing, 'fine', 'Large crossing')];
  large.scale.setScalar(2); large.updateMatrixWorld();
  await cagesSettled([box, cross, pinched, needle, large]);
  assert.equal(cageDetailShown([box]).hint, 'Grid step 0.40 mm · Shell walls from about 1.0 mm hold');
  assert.equal(cageDetailShown([pinched]).hint, 'Grid step 0.36 mm · Shell walls from about 0.9 mm hold');
  assert.equal(cageDetailShown([needle]).hint, 'Grid step 0.36 mm · Shell walls from about 0.9 mm hold');
  // (Twice the size, at Fine: its steps in the scene's millimetres.)
  assert.equal(cageDetailShown([large]).hint, 'Grid step 0.97 mm · Shell walls from about 2.3 mm hold, and from about 4.4 mm where its own branches meet');
  assert.equal(cageDetailShown([box, cross]).hint,
    'Grid steps 0.40 to 0.65 mm · Shell walls from about 1.5 mm hold on all of them, and from about 3.0 mm where a Cage\'s own branches meet');
  // (The same with the depth that the Crossing kept at Fine before: it too in the scene's millimetres.)
  clearCageGrids(); setCageGridMaker({ build: async (...asked) => ({ ...await builder.build(...asked), kept: 2.467 }) });
  const deep = cageAt(crossing, 'fine', 'Large crossing, a deep value kept');
  deep.scale.setScalar(2); deep.updateMatrixWorld();
  await cagesSettled([deep]);
  assert.equal(cageDetailShown([deep]).hint, 'Grid step 0.97 mm · Shell walls from about 2.3 mm hold, and from about 5.0 mm where its own branches meet');
});

/** `record` with each point `id` of `moves` at its `point`, as a drag leaves it: freeform, its frozen guide dropped. */
function pulled(record, moves) {
  const next = { ...structuredClone(record), freeform: true };
  delete next.frozen;
  for (const [id, point] of moves) next.verts[id] = point;
  return next;
}

// Dragged, a Cage whose own branches meet can read too deep beside its surface where the deepest corner kept says
// nothing of it. Four poses of the census (scripts/cage-census.mjs, as its pose maker moves them): the Crossing pulled
// by a point (seed 29) and with a point pulled far out (seed 123) were told that depth alone at Balanced, 2.4 and 3.5 mm,
// which came out at 0.850 and 0.867 of itself at the thinnest, where their branches meet; the Needle with a point pulled
// across its own shaft (seed 223) was told nothing more, and its first wall, 1.2 mm, came out at 0.876 of itself there;
// and the Crossing with a cell collapsed (seed 89) was told 2.0 mm at Fine, which came out at 0.896. Of the census's 300
// poses, 93 have branches that meet; at Balanced the wall named for them came out under nine tenths of itself on 7 of
// the 21 told one (0.774 at the least), and the first wall on 8 of the 72 told none (0.839). Each of the four is now
// told the wall that holds there (volume-quality.ts cageMeetingWall), and it holds to nine tenths of itself. Seen
// failing before, on all four. And on wrong cures: half a step more than the deepest corner, named where that is thicker
// than the first wall (the Crossing pulled far out told 4.0 mm, at 0.898 of itself, and the Needle nothing more); and
// 3.5 or 4 steps in place of 4.5 (3.5: the Crossing pulled by a point told 2.7 mm, at 0.887; 4: the collapsed cell told
// 2.0 mm at Fine, at 0.896). Those were the engine's faults, and gone since it tells what is buried (the test before this
// one): 3, 3.5 and 4 steps now hold on all four as well, and it fails on 2.5 steps and on no second wall. The 4.5 stays,
// cautious, until the census has been measured again.
test('where a dragged Cage\'s own branches meet, the hint names a Shell wall that holds there', async () => {
  const cages = elevenCages(labScripts()), named = name => cages.find(([title]) => title === name)[1];
  const collapsed = [[8, [0.6989120763158866, -0.653414613535749, -0.0062108978125266735]], [9, [0.6971553691316889, -0.641117663246365, -0.0062108978125266735]],
    [10, [0.6989120763158866, -0.653414613535749, 0.0062108978125266735]], [11, [0.6971553691316889, -0.641117663246365, 0.0062108978125266735]],
    [12, [0.7157388191286415, -0.6472378146368429, -0.00587517360644415]], [13, [0.7081937354237834, -0.638229908581043, -0.00587517360644415]],
    [14, [0.7157388191286415, -0.6472378146368429, 0.00587517360644415]], [15, [0.7081937354237834, -0.638229908581043, 0.00587517360644415]]];
  const poses = [
    ['Crossing pulled by a point', 'balanced', pulled(named('Crossing'), [[4, [0.5181788227749873, -1.2430272983150625, -1.5710058646103102]]])],
    ['Crossing with a point pulled far out', 'balanced', pulled(named('Crossing'), [[27, [-10.10930914021136, -0.7448384051478236, -2.6061410949881614]]])],
    ['Needle with a point pulled across its shaft', 'balanced', pulled(named('Needle'), [[21, [-0.8645064885714278, -0.861644973946251, -1.1253812385667117]]])],
    ['Crossing with a cell collapsed', 'fine', pulled(named('Crossing'), collapsed)],
  ];
  const failed = [];
  for (const [name, level, record] of poses) {
    clearCageGrids(); setCageGridMaker(builder);
    const cage = cageAt(record, level, name);
    assert.deepEqual(await cagesSettled([cage]), [], name);
    const { hint } = cageDetailShown([cage]), wall = Number(/, and from about ([\d.]+) mm where its own branches meet$/.exec(hint)?.[1]);
    if (!(wall > 0)) { failed.push(`${name}: ${hint}`); continue; }
    const held = await shelled(level, wall, record);
    if (!(held.cavities >= 1 && held.least >= .9 * wall)) failed.push(`${name} (${hint}): ${held.said}`);
  }
  assert.deepEqual(failed, []);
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
