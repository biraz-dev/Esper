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
// branches meet is told that a Shell may open there; and each of the eleven cages alone, at each level, exports at its
// grid's own step wherever the Inspector says nothing of it, and as coarsely as its note says where it says so.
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

// The Crossing's branches pass through each other (six places where its own branches meet, as the engine finds them),
// and a Shell's wall opens there through to its cavity at every level: the 1.5 mm wall its hint names at Balanced leaves
// one surface and no cavity (measured too at Fine, 1.2 mm, and Extra fine, 0.8 mm). Exact distances where a Cage's parts
// cross are another piece of work, and even they leave 1.5 mm open at Balanced: until then the hint says, of a Cage whose
// own branches meet, that a Shell may open there, and nothing of it where they do not. (Once a Shell holds there, the
// first check below fails, and the warning is to go.) Seen failing before: no warning. And on two wrong cures: the
// warning on every Cage, and on Cages with sharp creases (the Pinch) rather than meeting branches.
test('the hint warns that a Shell may open where a Cage\'s own branches meet, and says nothing of it where they do not', async () => {
  const [, crossing] = elevenCages(labScripts()).find(([name]) => name === 'Crossing');
  const open = await shelled('balanced', 1.5, crossing);
  assert.equal(open.cavities, 0, `the Crossing in a 1.5 mm Shell at Balanced: ${open.said}`);
  clearCageGrids(); setCageGridMaker(builder);
  const [, pinch] = elevenCages(labScripts()).find(([name]) => name === 'Pinch');
  const [box, cross, pinched] = [cageAt(roundedBox, 'balanced', 'Rounded box'), cageAt(crossing, 'balanced', 'Crossing'), cageAt(pinch, 'balanced', 'Pinch')];
  await cagesSettled([box, cross, pinched]);
  assert.equal(cageDetailShown([box]).hint, 'Grid step 0.40 mm · Shell walls from about 1.0 mm hold');
  assert.equal(cageDetailShown([pinched]).hint, 'Grid step 0.36 mm · Shell walls from about 0.9 mm hold');
  assert.equal(cageDetailShown([cross]).hint, 'Grid step 0.65 mm · Shell walls from about 1.5 mm hold, but may open where its own branches meet');
  assert.equal(cageDetailShown([box, cross]).hint,
    'Grid steps 0.40 to 0.65 mm · Shell walls from about 1.5 mm hold on all of them, but may open where a Cage\'s own branches meet');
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
