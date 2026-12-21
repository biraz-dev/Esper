import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { exportedSTL, stlTriangles, shellsOf, taken, volumeOf } from './slice-export-kit.mjs';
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

/** The distance from each corner of `from`'s triangles (nine numbers each) to the nearest point of `to`'s, as far as
 * `reach` (further: Infinity), through a tree of boxes around `to`'s triangles. */
function distances(to, from, reach) {
  const count = to.length / 9, order = Uint32Array.from({ length: count }, (_, i) => i), centre = new Float64Array(count * 3);
  for (let t = 0; t < count; t++) for (let a = 0; a < 3; a++) centre[t * 3 + a] = (to[t * 9 + a] + to[t * 9 + 3 + a] + to[t * 9 + 6 + a]) / 3;
  // Each node: its box (six numbers), and its two children, or its run of `order` (a leaf: first child -1).
  const boxes = [], kids = [], runs = [];
  const make = (start, end) => {
    const node = kids.length / 2, low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    const cLow = [Infinity, Infinity, Infinity], cHigh = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const t = order[i];
      for (let a = 0; a < 3; a++) {
        for (let corner = 0; corner < 9; corner += 3) { const v = to[t * 9 + corner + a]; if (v < low[a]) low[a] = v; if (v > high[a]) high[a] = v; }
        const c = centre[t * 3 + a]; if (c < cLow[a]) cLow[a] = c; if (c > cHigh[a]) cHigh[a] = c;
      }
    }
    boxes.push(...low, ...high); kids.push(-1, -1); runs.push(start, end);
    if (end - start <= 8) return node;
    // Split at the middle of the centres along their longest side; where all fall on one side, in two halves as they are.
    const axis = [0, 1, 2].reduce((best, a) => cHigh[a] - cLow[a] > cHigh[best] - cLow[best] ? a : best, 0), middle = (cLow[axis] + cHigh[axis]) / 2;
    let split = start;
    for (let i = start; i < end; i++) if (centre[order[i] * 3 + axis] < middle) { const t = order[i]; order[i] = order[split]; order[split++] = t; }
    if (split === start || split === end) split = (start + end) >> 1;
    const left = make(start, split), right = make(split, end);
    kids[node * 2] = left; kids[node * 2 + 1] = right;
    return node;
  };
  make(0, count);
  const box = Float64Array.from(boxes);
  const toBox = (node, x, y, z) => {
    const o = node * 6, dx = Math.max(box[o] - x, 0, x - box[o + 3]), dy = Math.max(box[o + 1] - y, 0, y - box[o + 4]), dz = Math.max(box[o + 2] - z, 0, z - box[o + 5]);
    return dx * dx + dy * dy + dz * dz;
  };
  // The squared distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5).
  const toTriangle = (t, px, py, pz) => {
    const o = t * 9, ax = to[o], ay = to[o + 1], az = to[o + 2];
    const abx = to[o + 3] - ax, aby = to[o + 4] - ay, abz = to[o + 5] - az, acx = to[o + 6] - ax, acy = to[o + 7] - ay, acz = to[o + 8] - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    let u = 0, v = 0;
    if (d1 <= 0 && d2 <= 0) { u = 0; v = 0; } else {
      const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
      const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
      const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
      if (d3 >= 0 && d4 <= d3) { u = 1; v = 0; }
      else if (vc <= 0 && d1 >= 0 && d3 <= 0) { u = d1 / (d1 - d3); v = 0; }
      else if (d6 >= 0 && d5 <= d6) { u = 0; v = 1; }
      else if (vb <= 0 && d2 >= 0 && d6 <= 0) { u = 0; v = d2 / (d2 - d6); }
      else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { v = (d4 - d3) / ((d4 - d3) + (d5 - d6)); u = 1 - v; }
      else { const whole = va + vb + vc; u = vb / whole; v = vc / whole; }
    }
    const qx = abx * u + acx * v - apx, qy = aby * u + acy * v - apy, qz = abz * u + acz * v - apz;
    return qx * qx + qy * qy + qz * qz;
  };
  const out = new Float64Array(from.length / 3), stack = [];
  for (let i = 0; i < out.length; i++) {
    const x = from[i * 3], y = from[i * 3 + 1], z = from[i * 3 + 2];
    let best = reach * reach;
    stack.push(0);
    while (stack.length) {
      const node = stack.pop();
      if (toBox(node, x, y, z) >= best) continue;
      const left = kids[node * 2];
      if (left < 0) {
        // (A triangle with no area may give no number: passed over.)
        for (let r = runs[node * 2]; r < runs[node * 2 + 1]; r++) { const d = toTriangle(order[r], x, y, z); if (d < best) best = d; }
        continue;
      }
      const right = kids[node * 2 + 1], near = toBox(left, x, y, z) <= toBox(right, x, y, z);
      stack.push(near ? right : left, near ? left : right);
    }
    out[i] = best < reach * reach ? Math.sqrt(best) : Infinity;
  }
  return out;
}

/** A Cage of `record` (the Rounded box unless given) at level `id` in a Shell group of a `wall` millimetres thick,
 * exported: its pieces, its cavities, and how far each corner of a cavity lies from the outside (the least, and how many
 * are more than a tenth off the wall). */
async function shelled(id, wall, record = roundedBox) {
  clearCageGrids(); setCageGridMaker(builder);
  const group = new THREE.Mesh(new THREE.BufferGeometry(), material), cage = cageAt(record, id);
  group.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'shell', blend: 0, wall } };
  cage.userData.parentId = group.uuid;
  assert.deepEqual(await cagesSettled([cage]), []);
  const triangles = stlTriangles((await exportedSTL([group, cage], [], { resolution: 1 })).stl);
  const parts = shellsOf(triangles).map(faces => taken(triangles, faces)), volumes = parts.map(volumeOf);
  const outer = parts[volumes.indexOf(Math.max(...volumes))], cavities = parts.filter((_, n) => volumes[n] < 0);
  let least = Infinity, off = 0, corners = 0;
  for (const part of cavities) for (const d of distances(outer, part, wall * 1.5)) {
    corners++; least = Math.min(least, d);
    if (!(Math.abs(d - wall) <= wall / 10)) off++;
  }
  return { cavities: cavities.length, least, off,
    said: `${cavities.length} cavities; a cavity's corners ${least.toFixed(3)} mm from the outside at the least, ${off} of ${corners} more than a tenth off ${wall} mm` };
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
