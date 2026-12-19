import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Matrix's blocks, step 5 (docs/matrix-blocks.md): Make blocks. On the worker (src/matrix-make.ts, through
// src/matrix-job.ts): each piece made a closed solid, cleaned as Mesh Master cleans and put to its print check. On
// the page (src/matrix-kept.ts): at the mould's size, beside the form, under one group, in one undo step, and kept by
// the project file. The button itself: scripts/browser/matrix.spec.mjs.
const { executeMatrixJob } = await load('matrix-job');
const { makeSolids, finishSolid, MADE_DOUBT } = await load('matrix-make');
const { mouldScale, keptSet, addKept, addKeptWhenFree, keptSaid, madeDoubt } = await load('matrix-kept');
const { printCheck } = await load('print-check');
const { createHistory } = await load('history');
const { encodeProject, decodeProject } = await load('project');
const { WALL_DOUBT } = await load('matrix-wall');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = async () => (await WebAssembly.instantiate(bytes)).instance.exports;

const shape = (id, kind, matrix, operation = 'union') => ({ id, kind, matrix: matrix.toArray(),
  parameters: { blend: 0, operation, ...(operation === 'subtract' ? { hardCut: true } : {}) } });
const ball = () => shape('a-ball', 'sdf-sphere', new THREE.Matrix4().makeScale(20, 20, 20));
const holeX = () => shape('b-hole-x', 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(4, 15, 4)).setPosition(20, 0, 0), 'subtract');
const holeZ = () => shape('c-hole-z', 'sdf-cylinder', new THREE.Matrix4().makeRotationX(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(4, 15, 4)).setPosition(0, 0, 20), 'subtract');
const make = async (objects, more = {}) => executeMatrixJob(await wasm(), undefined, { objects, settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export',
  matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true, make: true, ...more } });
// (Each made once, for every test that looks at it.)
let ballMade, holesMade, lugsMade;
const madeBall = () => ballMade ??= make([ball()]);
// (With the clamp lugs, the spare not asked for: docs/matrix-mother.md, step 2 alone.)
const madeLugs = () => lugsMade ??= make([ball()], { lugs: true });
const madeHoles = () => holesMade ??= make([ball(), holeX(), holeZ()]);
// (With the Mother tick: the spare carved in, docs/matrix-mother.md, step 3; and step 5's halves asked for besides.)
let holesSpareMade;
const madeHolesSpare = () => holesSpareMade ??= make([ball(), holeX(), holeZ()], { spare: true });

/** Whether a place is inside a closed mesh (indexed): the triangles a ray from it crosses, counted (odd: inside). The
 * ray is skewed so that it meets no edge or corner. */
function inside(solid, p) {
  const { positions: v, index } = solid, dir = [.5731, .6123, .5446];
  let crossings = 0;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    const e1 = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]], e2 = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]];
    const h = [dir[1] * e2[2] - dir[2] * e2[1], dir[2] * e2[0] - dir[0] * e2[2], dir[0] * e2[1] - dir[1] * e2[0]];
    const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-12) continue;
    const s = [p[0] - v[a], p[1] - v[a + 1], p[2] - v[a + 2]], f = 1 / det, u = f * (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]);
    if (u < 0 || u > 1) continue;
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]], w = f * (dir[0] * q[0] + dir[1] * q[1] + dir[2] * q[2]);
    if (w < 0 || u + w > 1) continue;
    if (f * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) > 0) crossings++;
  }
  return crossings % 2 === 1;
}
const boxOf = solid => { const box = new THREE.Box3(); for (let i = 0; i < solid.positions.length; i += 3) box.expandByPoint(new THREE.Vector3(solid.positions[i], solid.positions[i + 1], solid.positions[i + 2])); return box; };
/** Places in a box, the same each run. */
function places(box, count) {
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647, out = [];
  for (let n = 0; n < count; n++) out.push([0, 1, 2].map(k => box.min.getComponent(k) + next() * (box.max.getComponent(k) - box.min.getComponent(k))));
  return out;
}

test('Two blocks: each a closed solid that passes the print check (watertight, manifold, no self-intersections), the ball its cavity, the two not overlapping', { timeout: 900_000 }, async () => {
  const answer = await madeBall(), made = answer.made, arrangement = answer.arrangements.find(each => each.walls);
  assert.equal(made.kind, 'blocks'); assert.equal(made.solids.length, 2); assert.equal(made.detail, 'normal');
  for (const solid of made.solids) {
    // (The worker's verdict, and the print check's own, run again here on what it handed over.)
    assert.equal(solid.passes, true, JSON.stringify(solid.problems));
    const report = printCheck(solid.positions, solid.index, 1);
    assert.equal(report.passes, true, JSON.stringify(report.counts));
    assert.equal(report.shells, 1); assert.ok(report.volume > 0);
    assert.ok(solid.triangles < solid.meshed / 10, `${solid.triangles} kept of ${solid.meshed}`);
    // (A box round the ball and its 25 mm wall: each block 45 tall from the parting through the ball's middle, along its pull.)
    const pull = arrangement.pulls.slice(solid.piece * 3, solid.piece * 3 + 3);
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < solid.positions.length; i += 3) { const h = solid.positions[i] * pull[0] + solid.positions[i + 1] * pull[1] + solid.positions[i + 2] * pull[2]; low = Math.min(low, h); high = Math.max(high, h); }
    assert.ok(Math.abs(high - 45) < 1.5 && Math.abs(low) < 1.5, `${low} to ${high} along its pull`);
  }
  // Mirror halves of one ball: the same plaster each, within a few per cent.
  const [a, b] = made.solids.map(solid => solid.volume);
  assert.ok(Math.abs(a - b) < .03 * a, `${a} and ${b}`);
  // The ball is the cavity: its middle in neither; the plaster over its top, a wall along each pull, in that
  // piece's block only; beyond the block's back, in neither.
  assert.ok(!inside(made.solids[0], [0, 0, 0]) && !inside(made.solids[1], [0, 0, 0]));
  for (const k of [0, 1]) {
    const pull = arrangement.pulls.slice(k * 3, k * 3 + 3), at = distance => pull.map(v => v * distance);
    assert.ok(inside(made.solids[k], at(32)), `piece ${k + 1}'s plaster`); assert.ok(!inside(made.solids[1 - k], at(32)));
    assert.ok(!inside(made.solids[k], at(19)), 'the ball is no plaster'); assert.ok(!inside(made.solids[k], at(52)), 'past the back');
  }
  // No place in both (a step and a half from the parting either way can be either, as the lattice meshes it).
  const shared = places(boxOf(made.solids[0]).union(boxOf(made.solids[1])), 400).filter(p => inside(made.solids[0], p) && inside(made.solids[1], p));
  assert.equal(shared.length, 0, JSON.stringify(shared.slice(0, 3)));
  console.log(`two blocks: ${JSON.stringify(Object.fromEntries(Object.entries(made.timings).map(([k, v]) => [k, Math.round(v)])))}; step ${made.step.toFixed(2)}; ${made.solids.map(solid => `${solid.meshed} meshed, ${solid.triangles} kept`).join('; ')}`);
});

// The blocks' clamp lugs (docs/matrix-mother.md, step 2, picks 19 and 20): with the Mother tick on, Make blocks joins
// each block to its lugs, cast in plaster with it.
test('Two blocks with their clamp lugs: each still one closed solid passing the print check, its lugs part of it, the other block\'s not', { timeout: 900_000 }, async () => {
  const plain = (await madeBall()).made, answer = await madeLugs(), made = answer.made, walls = answer.arrangements.find(each => each.walls).walls;
  assert.equal(made.kind, 'blocks'); assert.equal(walls.lugs.placed, 4);
  for (const solid of made.solids) {
    assert.equal(solid.passes, true, JSON.stringify(solid.problems));
    const report = printCheck(solid.positions, solid.index, 1);
    assert.equal(report.passes, true, JSON.stringify(report.counts)); assert.equal(report.shells, 1);
    // Four lugs more, each about 30 × 27 × 10 mm less its dimple (the lattice is a little coarser with them).
    const more = solid.volume - plain.solids[solid.piece].volume, each = 30 * 27.5 * 10;
    assert.ok(more > 4 * each * .8 && more < 4 * each * 1.2, `${more} mm³ more`);
    // The middle of each of its lugs (as the wall draws them, a quarter of the triangles each) is in it, and in
    // neither the block without lugs nor the other block.
    const shell = walls.lugs.shells[solid.piece], quarter = shell.triangles / 4;
    for (let q = 0; q < 4; q++) {
      const box = new THREE.Box3();
      for (let t = q * quarter; t < (q + 1) * quarter; t++) for (let c = 0; c < 3; c++) box.expandByPoint(new THREE.Vector3().fromArray(shell.positions, t * 9 + c * 3));
      const middle = box.getCenter(new THREE.Vector3()).toArray();
      assert.ok(inside(solid, middle), `lug ${q} of block ${solid.piece + 1} is not in it`);
      assert.ok(!inside(plain.solids[solid.piece], middle) && !inside(made.solids[1 - solid.piece], middle));
    }
  }
  // Said when they are added: each block with its lugs (and, had the lugs made the lattice too large for the mesher in
  // one go, how much coarser it was made: after review).
  assert.equal(made.lugs, 4); assert.equal(made.coarser, undefined);
  const set = keptSet(made, 'Ball', new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20)), 10, 1);
  assert.match(keptSaid(set, made, 'mm', 1), / · each passes the print check · each block with its 4 clamp lugs · the seam faces are plain/);
  assert.match(keptSaid(set, { ...made, coarser: 1.1 }, 'mm', 1), / · each block with its 4 clamp lugs · made 10% coarser than Detail asks, to stay within what the mesher takes in one go \(the lugs widen each block's box\) · /);
  console.log(`two blocks with lugs: ${JSON.stringify(Object.fromEntries(Object.entries(made.timings).map(([k, v]) => [k, Math.round(v)])))}; step ${made.step.toFixed(2)} against ${plain.step.toFixed(2)}; ${made.solids.map(solid => `${solid.meshed} meshed, ${solid.triangles} kept`).join('; ')}`);
});

// The pour opening's spare (docs/matrix-mother.md, step 3, pick 29): with the Mother tick on, Make blocks carves it into
// the pieces it crosses, with its collar, as the view shows it.
/** The spare's funnel and collar as laid (from the wall's `spare`): its foot, its top's height, and its radii. */
function spareOf(walls) {
  const { at, sag, tall, widest } = walls.spare, height = tall + sag, foot = 30 + sag;
  const radius = a => a <= foot ? 12.5 + 10 * Math.max(0, a) / foot : 22.5 + (a - foot) * Math.tan(5 * Math.PI / 180);
  const collar = a => widest / 2 + 5 + Math.max(0, height - a) * Math.tan(5 * Math.PI / 180);
  return { at, height, radius, collar, place: (a, r, t) => [at[0] + r * Math.cos(t), at[1] + a, at[2] + r * Math.sin(t)] };
}
test('Two blocks with the Mother tick: the spare carved into both, its funnel in neither, its collar and the plaster round it in one block, never both; each still one closed solid passing the print check', { timeout: 900_000 }, async () => {
  const lugs = (await madeLugs()).made, answer = await make([ball()], { lugs: true, spare: true }), made = answer.made, walls = answer.arrangements.find(each => each.walls).walls;
  assert.equal(made.kind, 'blocks'); assert.equal(walls.spare.carved, true); assert.deepEqual(walls.spare.pieces, [0, 1]);
  for (const solid of made.solids) {
    assert.equal(solid.passes, true, JSON.stringify(solid.problems));
    const report = printCheck(solid.positions, solid.index, 1);
    assert.equal(report.passes, true, JSON.stringify(report.counts)); assert.equal(report.shells, 1);
  }
  const spare = spareOf(walls), step = made.step;
  // Up the funnel's middle and round its wall, a step and a half in from it: in neither block, though without the
  // spare the plaster over the ball's top was there.
  let was = 0;
  for (const a of [3, 10, 20, spare.height - 3]) for (let w = 0; w < 8; w++) {
    const t = w * Math.PI / 4, r = Math.max(0, spare.radius(a) - 1.5 * step) * (w % 2 ? 1 : .3), p = spare.place(a, r, t);
    for (const solid of made.solids) assert.ok(!inside(solid, p), `block ${solid.piece + 1} fills the funnel at ${p}`);
    if (lugs.solids.some(solid => inside(solid, p))) was++;
  }
  assert.ok(was > 8, `${was}`);
  // The plaster round the funnel, and its collar up to the spare's top, midway between its faces: in one block, never
  // both; and both blocks hold some of it.
  let held = 0;
  const holders = new Set();
  for (const a of [5, 15, spare.height - 1.5 * step]) for (let w = 0; w < 16; w++) {
    const t = (w + .5) * Math.PI / 8, p = spare.place(a, (spare.radius(a) + spare.collar(a)) / 2, t);
    const owners = made.solids.filter(solid => inside(solid, p)).map(solid => solid.piece);
    assert.ok(owners.length <= 1, `${owners} at ${p}`);
    if (owners.length) { held++; holders.add(owners[0]); }
  }
  assert.ok(held >= 40, `the collar and the plaster round the funnel held at ${held} places of 48`); assert.equal(holders.size, 2);
  console.log(`two blocks with lugs and the spare: ${JSON.stringify(Object.fromEntries(Object.entries(made.timings).map(([k, v]) => [k, Math.round(v)])))}; step ${made.step.toFixed(2)} against ${lugs.step.toFixed(2)}; ${made.solids.map(solid => `${solid.meshed} meshed, ${solid.triangles} kept, ${Math.round(solid.volume)} mm³ (${Math.round(lugs.solids[solid.piece].volume)} without the spare)`).join('; ')}`);
});

test('Three pieces with backs, with the Mother tick: the spare carved into the pieces it crosses; each a closed solid passing the print check, no two overlapping', { timeout: 900_000 }, async () => {
  const plain = (await madeHoles()).made, answer = await madeHolesSpare(), made = answer.made, walls = answer.arrangements.find(each => each.walls).walls;
  assert.equal(made.kind, 'backs'); assert.equal(walls.spare.carved, true); assert.ok(walls.spare.pieces.length >= 1);
  for (const solid of made.solids) { assert.equal(solid.passes, true, JSON.stringify(solid.problems)); assert.equal(printCheck(solid.positions, solid.index, 1).passes, true); }
  const spare = spareOf(walls), step = made.step;
  for (const a of [3, 10, 20]) for (let w = 0; w < 8; w++) {
    const p = spare.place(a, Math.max(0, spare.radius(a) - 1.5 * step) * (w % 2 ? 1 : .3), w * Math.PI / 4);
    assert.ok(!made.solids.some(solid => inside(solid, p)), `the funnel filled at ${p}`);
  }
  const all = made.solids.reduce((box, solid) => box.union(boxOf(solid)), new THREE.Box3());
  const shared = places(all, 300).filter(p => made.solids.filter(solid => inside(solid, p)).length > 1);
  assert.equal(shared.length, 0, JSON.stringify(shared.slice(0, 3)));
  assert.equal(made.mother, undefined, 'the halves kept only where asked');
  console.log(`backs with the spare: ${JSON.stringify(Object.fromEntries(Object.entries(made.timings).map(([k, v]) => [k, Math.round(v)])))}; step ${made.step.toFixed(2)} against ${plain.step.toFixed(2)}; ${made.solids.map(solid => `${solid.meshed} meshed, ${solid.triangles} kept, ${Math.round(solid.volume)} mm³ (${Math.round(plain.solids[solid.piece].volume)} without)`).join('; ')}`);
});

// The mother mould, step 5 (docs/matrix-mother.md): with the Mother tick, Make blocks keeps the halves too, each section
// a solid of its own (src/matrix-mother-make.ts; their naming and placing: scripts/matrix-mother-make.test.mjs).
test('Three pieces with backs and the mother mould (the Mother tick, step 5): the pieces byte for byte as without it; each section of each half a closed solid passing the print check, the halves the job built over these backs, at the mould\'s size asked; none of it in a piece', { timeout: 900_000 }, async () => {
  const spare = (await madeHolesSpare()).made, started = performance.now();
  const answer = await make([ball(), holeX(), holeZ()], { spare: true, mother: true, motherScale: 1 / .93 }), took = performance.now() - started;
  const made = answer.made, walls = answer.arrangements.find(each => each.walls).walls;
  // The pieces as the press without the halves made them, to the byte.
  assert.equal(made.kind, 'backs'); assert.equal(made.step, spare.step); assert.equal(made.solids.length, spare.solids.length);
  made.solids.forEach((solid, k) => {
    assert.deepEqual(Array.from(solid.positions), Array.from(spare.solids[k].positions), `piece ${k + 1}'s corners`);
    assert.deepEqual(Array.from(solid.index), Array.from(spare.solids[k].index), `piece ${k + 1}'s triangles`);
  });
  // The halves the job built over the backs (with the hole over the spare), each section kept and passing.
  assert.equal(walls.mother.made, true); assert.ok(walls.mother.hole);
  const mother = made.mother;
  assert.ok(mother && 'sections' in mother, JSON.stringify(mother));
  assert.equal(mother.scale, 1 / .93); assert.equal(mother.lift, walls.mother.lift);
  assert.deepEqual(mother.sections.map(s => [s.half, s.section]), walls.mother.halves.flatMap((half, n) => half.print.sections.map((_, k) => [n, k])));
  for (const s of mother.sections) {
    assert.equal(s.failed, ''); assert.equal(s.passes, true, JSON.stringify(s.problems));
    const check = printCheck(s.positions, s.index, 1);
    assert.equal(check.passes, true); assert.equal(check.shells, 1); assert.ok(check.volume > 0);
    if (!s.cleaned) assert.equal(s.triangles, walls.mother.halves[s.half].print.sections[s.section].triangles);
  }
  // No place in both a section and a piece: the halves close round the backs and nowhere into them.
  const solids = [...made.solids, ...mother.sections], all = solids.reduce((box, solid) => box.union(boxOf(solid)), new THREE.Box3());
  const shared = places(all, 400).filter(p => made.solids.some(solid => inside(solid, p)) && mother.sections.some(s => inside(s, p)));
  assert.equal(shared.length, 0, JSON.stringify(shared.slice(0, 3)));
  console.log(`backs with the mother mould: the whole press ${Math.round(took)} ms, the halves kept in ${Math.round(mother.timings.all)} ms (${JSON.stringify(Object.fromEntries(Object.entries(mother.timings).map(([k, v]) => [k, Math.round(v)])))}); ${mother.sections.map(s => `${s.half ? 'lower' : 'upper'} ${s.section + 1}/${s.sections}: ${s.triangles} triangles${s.cleaned ? ' (cleaned)' : ''}, ${Math.round(s.volume)} mm³`).join('; ')}; the module ${Math.round((made.timings.memory ?? 0) / 1e6)} MB at the most`);
});

/** The nearest place on a closed mesh (indexed) to `p`: how far, every triangle tried. */
function distanceTo(solid, p) {
  const { positions: v, index } = solid;
  let best = Infinity;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    // (Ericson's closest point on a triangle.)
    const ab = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]], ac = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]], ap = [p[0] - v[a], p[1] - v[a + 1], p[2] - v[a + 2]];
    const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    const d1 = dot(ab, ap), d2 = dot(ac, ap);
    let q;
    if (d1 <= 0 && d2 <= 0) q = [v[a], v[a + 1], v[a + 2]];
    else {
      const bp = [p[0] - v[b], p[1] - v[b + 1], p[2] - v[b + 2]], d3 = dot(ab, bp), d4 = dot(ac, bp);
      const cp = [p[0] - v[c], p[1] - v[c + 1], p[2] - v[c + 2]], d5 = dot(ab, cp), d6 = dot(ac, cp);
      const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
      if (d3 >= 0 && d4 <= d3) q = [v[b], v[b + 1], v[b + 2]];
      else if (d6 >= 0 && d5 <= d6) q = [v[c], v[c + 1], v[c + 2]];
      else if (vc <= 0 && d1 >= 0 && d3 <= 0) { const w = d1 / (d1 - d3); q = [0, 1, 2].map(k => v[a + k] + w * ab[k]); }
      else if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); q = [0, 1, 2].map(k => v[a + k] + w * ac[k]); }
      else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); q = [0, 1, 2].map(k => v[b + k] + w * (v[c + k] - v[b + k])); }
      else { const den = 1 / (va + vb + vc), w1 = vb * den, w2 = vc * den; q = [0, 1, 2].map(k => v[a + k] + ab[k] * w1 + ac[k] * w2); }
    }
    const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (d < best) best = d;
  }
  return best;
}

test('Neighbours\' shared faces, each simplified on its own, stay within half a lattice step of each other: the overlap and the gap measured densely along the backs\' sharing between two pieces', { timeout: 900_000 }, async () => {
  const made = (await madeHoles()).made, h = made.step, [a, b] = made.solids;
  // Places on the face piece 1 shares with piece 2: the middle of every triangle of piece 1 (away from the form by two
  // steps) whose outside, a step and a half out along its normal, is piece 2's plaster; on a back, it is air.
  const middles = [];
  for (let t = 0; t < a.index.length; t += 3) {
    const corner = (c, k) => a.positions[a.index[t + c] * 3 + k];
    const m = [0, 1, 2].map(k => (corner(0, k) + corner(1, k) + corner(2, k)) / 3);
    const e1 = [0, 1, 2].map(k => corner(1, k) - corner(0, k)), e2 = [0, 1, 2].map(k => corner(2, k) - corner(0, k));
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(...n);
    if (l > 0 && Math.abs(Math.hypot(...m) - 20) > 2 * h) middles.push([m, n.map(x => x / l)]);
  }
  const step = Math.max(1, Math.floor(middles.length / 3000));
  let shared = 0, overlap = 0, gap = 0;
  for (let n = 0; n < middles.length; n += step) {
    const [m, normal] = middles[n];
    if (!inside(b, m.map((x, k) => x + normal[k] * 1.5 * h))) continue;
    const d = distanceTo(b, m);
    shared++;
    if (inside(b, m)) overlap = Math.max(overlap, d); else gap = Math.max(gap, d);
  }
  console.log(`shared face: ${shared} places; step ${h.toFixed(3)}; overlap ${overlap.toFixed(3)} (${(overlap / h).toFixed(2)} of a step), gap ${gap.toFixed(3)} (${(gap / h).toFixed(2)} of a step)`);
  assert.ok(shared > 100, `${shared} places on the shared face`);
  // (Each side moves by no more than a quarter of a step, by Mesh Master's estimate: together, half a step.)
  assert.ok(overlap <= .5 * h, `overlap ${overlap} of a step ${h}`); assert.ok(gap <= .5 * h, `gap ${gap} of a step ${h}`);
});

test('Three pieces with backs: each a closed solid that passes the print check, no two overlapping, the form their cavity', { timeout: 900_000 }, async () => {
  const answer = await madeHoles(), made = answer.made, arrangement = answer.arrangements.find(each => each.walls);
  assert.equal(made.kind, 'backs'); assert.equal(made.solids.length, arrangement.pieces); assert.ok(arrangement.pieces >= 3);
  for (const solid of made.solids) {
    assert.equal(solid.passes, true, JSON.stringify(solid.problems));
    assert.equal(printCheck(solid.positions, solid.index, 1).passes, true);
    assert.ok(solid.volume > 0);
    // (The wall's doubt goes with the solid: on this form the seams round the holes cannot be judged.)
    assert.equal(solid.why & 31, arrangement.walls.why[solid.piece]);
  }
  assert.ok(!made.solids.some(solid => inside(solid, [0, 0, 0])), 'the ball is no plaster');
  const all = made.solids.reduce((box, solid) => box.union(boxOf(solid)), new THREE.Box3());
  const shared = places(all, 300).filter(p => made.solids.filter(solid => inside(solid, p)).length > 1);
  assert.equal(shared.length, 0, JSON.stringify(shared.slice(0, 3)));
  console.log(`backs: ${JSON.stringify(Object.fromEntries(Object.entries(made.timings).map(([k, v]) => [k, Math.round(v)])))}; step ${made.step.toFixed(2)}; ${made.solids.map(solid => `${solid.meshed} meshed, ${solid.triangles} kept`).join('; ')}`);
});

test('Finished on helpers, side by side, the solids are the same, byte for byte, as finished on the worker alone', { timeout: 900_000 }, async () => {
  const alone = (await madeBall()).made;
  // (A stand-in for the worker's helpers: they share nothing of the check (each part is then done by the caller), and
  // finish each piece as a helper would, a moment later.)
  let asked = 0;
  const spread = { count: 2, open: (_, pulls, params) => ({ count: 2, pulls, params, rays: async () => null, overlaps: async () => null, answered: () => 0, close() {} }),
    solid: async (corners, tolerance) => { asked++; await new Promise(resolve => setTimeout(resolve, 5)); return finishSolid(corners, tolerance); } };
  const helped = await executeMatrixJob(await wasm(), undefined, { objects: [ball()], settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export',
    matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true, make: true } }, () => true, { spread });
  assert.equal(asked, 2); assert.equal(helped.made.timings.helped, 2);
  assert.deepEqual(helped.made.solids.map(solid => solid.piece), [0, 1]);
  helped.made.solids.forEach((solid, n) => {
    assert.deepEqual(solid.positions, alone.solids[n].positions); assert.deepEqual(solid.index, alone.solids[n].index);
    assert.equal(solid.passes, true);
  });
});

test('A converted mesh (To SDF): its blocks are made as a primitive ball\'s are, the plaster all there although its field says nothing far from its surface', { timeout: 900_000 }, async () => {
  const { instantiateVolumeKernel } = await load('volume-wasi');
  const { createVolumeKernel } = await load('volume-kernel');
  const { defaultVolumeSettings } = await load('volume-types');
  const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
  // A ball's triangles (radius 1, scaled to 20), converted.
  const { repairMesh } = await load('mesh-repair');
  const positions = repairMesh({ positions: Float32Array.from(new THREE.IcosahedronGeometry(1, 12).getAttribute('position').array) }).positions;
  const settings = defaultVolumeSettings(2);
  const converted = { id: 'a-mesh', kind: 'sdf-volume', matrix: new THREE.Matrix4().makeScale(20, 20, 20).toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: 'matrix-make-ball', positions }, fields: [], settings } };
  const answer = await executeMatrixJob(await wasm(), nano, { objects: [converted], settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export',
    matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true, make: true } });
  const made = answer.made, primitive = (await madeBall()).made;
  assert.equal(made.kind, 'blocks', JSON.stringify(made.refused)); assert.equal(made.solids.length, 2);
  for (const solid of made.solids) {
    assert.equal(solid.failed, ''); assert.equal(solid.passes, true, JSON.stringify(solid.problems));
    // (The same plaster as the primitive ball's blocks, within a few per cent: none of it lost where the converted
    // mesh's field is no number, far from its surface, and none of the ball filled in.)
    const like = primitive.solids[solid.piece].volume;
    assert.ok(Math.abs(solid.volume - like) < .04 * like, `${solid.volume} against ${like}`);
    assert.ok(!inside(solid, [0, 0, 0]), 'the ball is no plaster');
  }
});

test('Nothing is made without the wall, or where there are no blocks or backs; the rest of the answer is as without Make blocks', { timeout: 900_000 }, async () => {
  const plain = await executeMatrixJob(await wasm(), undefined, { objects: [ball()], settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export',
    matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, make: true } });
  assert.equal(plain.made, undefined);
  const made = await madeBall(), walled = await executeMatrixJob(await wasm(), undefined, { objects: [ball()], settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export',
    matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true } });
  assert.equal(walled.made, undefined);
  // (Everything but how long each step took.)
  const drop = value => ArrayBuffer.isView(value) || value === null || typeof value !== 'object' ? value
    : Array.isArray(value) ? value.map(drop) : Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'timings').map(([key, each]) => [key, drop(each)]));
  assert.deepEqual(made.arrangements.map(drop), walled.arrangements.map(drop));
  const refused = await makeSolids({ mesher: await wasm(), field: points => new Float32Array(points.length / 3), points: new Float32Array(0), piece: [], pieces: 2, why: [0, 0], detail: 'normal' });
  assert.deepEqual(refused, { refused: 'no blocks or backs to make' });
});

test('A solid Mesh Master cannot take is not made, and says why (never handed on raw); a trap in the module is passed on; an empty piece adds nothing and is said', async () => {
  // (An open triangle: not closed, so Mesh Master refuses it: no triangles come back, and the reason does.)
  const open = finishSolid(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), .01);
  assert.equal(open.passes, false); assert.equal(open.positions.length, 0); assert.equal(open.index.length, 0);
  assert.match(open.failed, /^it could not be closed \(The mesh is not closed/);
  assert.equal(finishSolid(new Float32Array(0), .01).failed, 'nothing of it was meshed');
  // (A cleaned solid that still fails the print check says what is wrong in its name.)
  assert.equal(madeDoubt({ why: MADE_DOUBT.print, problems: { boundary: 3 } }), 'not print ready: open edges (holes)');
  // A trap in the module (a Rust panic) is not taken for a refusal: the worker's restart sees it.
  const { setGeometryCore, getGeometryCore } = await load('geometry-core');
  const core = getGeometryCore();
  setGeometryCore({ ...core, nv_mm_prepare: () => { throw new WebAssembly.RuntimeError('unreachable'); } });
  try { assert.throws(() => finishSolid(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), .01), WebAssembly.RuntimeError); } finally { setGeometryCore(core); }
  // A set with a piece that has nothing: that piece is left out, and said.
  const box = () => { const g = new THREE.BoxGeometry(10, 10, 10); return { positions: Float32Array.from(g.getAttribute('position').array), index: Uint32Array.from(g.index.array) }; };
  const solids = [{ piece: 0, ...box(), meshed: 12, triangles: 12, passes: true, problems: {}, volume: 1000, why: 0, parted: 0, failed: '' },
    { piece: 1, positions: new Float32Array(0), index: new Uint32Array(0), meshed: 0, triangles: 0, passes: false, problems: {}, volume: 0, why: 0, parted: 0, failed: 'nothing of it was meshed' }];
  const set = keptSet({ kind: 'blocks', solids, step: 1, detail: 'normal', timings: {} }, 'Ball', new THREE.Box3(), 25, 1);
  assert.deepEqual(set.pieces.map(piece => piece.name), ['Piece 1']); assert.deepEqual(set.skipped, [{ piece: 1, why: 'nothing of it was meshed' }]);
  assert.match(keptSaid(set, { kind: 'blocks', solids }, 'mm', 1), /: 1 block, .* · each one added passes the print check · nothing added for piece 2: nothing of it was meshed · /);
  assert.equal(madeDoubt({ why: WALL_DOUBT.check | WALL_DOUBT.thin, problems: {} }), 'not certain, thin wall');
  assert.equal(madeDoubt({ why: 0, problems: {} }), '');
});

test('The mould\'s size: fired ÷ (1 − shrinkage) for a model sized as fired, none for one sized wet; scaled about the set, beside the form', { timeout: 900_000 }, async () => {
  assert.ok(Math.abs(mouldScale('fired', .07) - 1 / .93) < 1e-12);
  assert.equal(mouldScale('wet', .07), 1); assert.equal(mouldScale('fired', 0), 1); assert.equal(mouldScale('fired', 1), 1);
  const made = (await madeBall()).made, formBounds = new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20));
  const model = keptSet(structuredClone(made), 'Ball', formBounds, 25, 1), mould = keptSet(structuredClone(made), 'Ball', formBounds, 25, mouldScale('fired', .07));
  assert.equal(model.name, 'Ball · blocks'); assert.deepEqual(model.pieces.map(piece => piece.name), ['Piece 1', 'Piece 2']);
  const sizeOf = piece => { piece.geometry.computeBoundingBox(); return piece.geometry.boundingBox.getSize(new THREE.Vector3()); };
  for (const n of [0, 1]) {
    // Each piece 7.5% larger every way; the pieces as far apart as they were, scaled the same, so they still fit together.
    const a = sizeOf(model.pieces[n]), b = sizeOf(mould.pieces[n]);
    for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(b[k] / a[k] - 1 / .93) < 1e-4, `${k}: ${a[k]} ${b[k]}`);
  }
  const apart = set => set.pieces[0].position.distanceTo(set.pieces[1].position);
  assert.ok(Math.abs(apart(mould) / apart(model) - 1 / .93) < 1e-4);
  assert.ok(Math.abs(mould.size.x / model.size.x - 1 / .93) < 1e-4);
  // Beside the form along x, clear of it by the gap; level with it.
  for (const set of [model, mould]) {
    const box = set.pieces.reduce((all, piece) => { piece.geometry.computeBoundingBox(); return all.union(piece.geometry.boundingBox.clone().translate(piece.position)); }, new THREE.Box3());
    assert.ok(Math.abs(box.min.x - 45) < 1e-3, `${box.min.x}`);
    assert.ok(Math.abs(box.getCenter(new THREE.Vector3()).y) < 2);
  }
  // Flat (a normal a triangle), and still closed once its corners are welded: the print check passes on what is added.
  for (const piece of mould.pieces) {
    assert.equal(piece.geometry.index, null);
    const placed = piece.geometry.clone().translate(piece.position.x, piece.position.y, piece.position.z);
    assert.equal(printCheck(Float32Array.from(placed.getAttribute('position').array), null, 1).passes, true);
  }
  assert.match(keptSaid(mould, made, 'mm', 12.3), /^Make blocks · Ball · blocks: 2 blocks, [\d.]+ × [\d.]+ × [\d.]+ mm together \(the mould's size: ×1\.0753 for the clay's shrinkage\), [\d,]+ triangles, in 12\.3 s · each passes the print check · the seam faces are plain \(no joggle or land yet\) · the form is as it was; Undo takes them away$/);
});

// A second press (pick 44 of docs/matrix-blocks.md): "A new set beside the first, in a group of its own ("Bust · blocks
// 2"); the first set is left as it is". keptSet is told of the sets already made from the form (each by its group's
// name, with the box of what the group holds where it stands now) and goes past those that stand where it would go,
// clear of each by the gap, as the first set is clear of the form.
/** Where a set stands as added: its pieces together. */
const setBox = set => set.pieces.reduce((all, piece) => { piece.geometry.computeBoundingBox(); return all.union(piece.geometry.boundingBox.clone().translate(piece.position)); }, new THREE.Box3());
/** A set's every number (its name, place, size and each piece's name, place, corners and normals), to the byte. */
function setBytes(set) {
  const exact = values => Buffer.from(Float64Array.from(values).buffer).toString('base64');
  const raw = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');
  return JSON.stringify({ name: set.name, position: exact(set.position.toArray()), scale: exact([set.scale]), size: exact(set.size.toArray()), whole: set.whole && exact(set.whole.toArray()), skipped: set.skipped,
    pieces: set.pieces.map(piece => ({ piece: piece.piece, name: piece.name, doubt: piece.doubt, half: piece.half, section: piece.section, position: exact(piece.position.toArray()),
      corners: raw(piece.geometry.getAttribute('position').array), normals: raw(piece.geometry.getAttribute('normal').array) })) });
}
test('Pressed again, a new set goes beside the first, past it by the gap and level with it, in a group of its own ("Ball · blocks 2"); a third past both; the first set to the byte as it always was', { timeout: 900_000 }, async () => {
  const made = (await madeBall()).made, formBounds = new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20)), gap = 25, scale = mouldScale('fired', .07);
  const first = keptSet(structuredClone(made), 'Ball', formBounds, gap, scale);
  assert.equal(first.name, 'Ball · blocks');
  // The first set the same to the byte, told of no sets or only of groups that are not sets made from this form (the
  // form's own group, another form's set, a piece, a name that only begins alike).
  const far = new THREE.Box3(new THREE.Vector3(60, -20, -20), new THREE.Vector3(600, 20, 20));
  const strangers = ['Ball', 'Bust · blocks', 'Bust · blocks 2', 'Ball · blocks · Piece 1', 'Ball · blockset', 'Ball · blocks two', 'Ball·blocks'].map(name => ({ name, bounds: far.clone() }));
  for (const told of [[], strangers]) assert.equal(setBytes(keptSet(structuredClone(made), 'Ball', formBounds, gap, scale, told)), setBytes(first), JSON.stringify(told.map(each => each.name)));
  // The second: past the first by the gap, level with it, its pieces as the first's moved along x alone.
  const a = setBox(first), second = keptSet(structuredClone(made), 'Ball', formBounds, gap, scale, [{ name: first.name, bounds: a.clone() }]), b = setBox(second);
  assert.ok(Math.abs(b.min.x - (a.max.x + gap)) < 1e-3, `the second set stands from x ${b.min.x}, the first to ${a.max.x}: they overlap`);
  assert.equal(second.position.y, first.position.y); assert.equal(second.position.z, first.position.z);
  const shift = second.position.x - first.position.x;
  second.pieces.forEach((piece, n) => {
    assert.equal(piece.name, first.pieces[n].name);
    assert.ok(piece.position.clone().sub(first.pieces[n].position).distanceTo(new THREE.Vector3(shift, 0, 0)) < 1e-4, `piece ${n + 1}`);
  });
  assert.equal(second.name, 'Ball · blocks 2');
  // The third: past the second, "… 3".
  const third = keptSet(structuredClone(made), 'Ball', formBounds, gap, scale, [{ name: first.name, bounds: a.clone() }, { name: second.name, bounds: b.clone() }]);
  assert.ok(Math.abs(setBox(third).min.x - (b.max.x + gap)) < 1e-3, `${setBox(third).min.x}`);
  assert.equal(third.name, 'Ball · blocks 3');
  // Each set where it stands now: the second moved further along (and up), the first deleted: the second no longer
  // stands where the new set goes, so it goes where the first always went, beside the form; numbered past the second,
  // and still level with the form.
  const moved = b.clone().translate(new THREE.Vector3(300, 40, 0)), later = keptSet(structuredClone(made), 'Ball', formBounds, gap, scale, [{ name: second.name, bounds: moved }]);
  assert.ok(Math.abs(setBox(later).min.x - a.min.x) < 1e-3); assert.equal(later.position.y, first.position.y);
  assert.equal(later.name, 'Ball · blocks 3');
  // Pieces with backs made from the same form: past every set of it, whatever its kind; the first of its own name, so
  // named as the first always was.
  const backs = keptSet({ ...structuredClone(made), kind: 'backs' }, 'Ball', formBounds, gap, scale, [{ name: first.name, bounds: a.clone() }, { name: second.name, bounds: b.clone() }]);
  assert.ok(Math.abs(setBox(backs).min.x - (b.max.x + gap)) < 1e-3);
  assert.equal(backs.name, 'Ball · pieces with backs');
});

// The same name, another piece: a Cup and a Saucer under one "Tea set" group, each moulded while the other is hidden or
// isolated out, are both "Tea set" to Make blocks; so are two pieces each made of several shapes at the top of the Scene
// list, both "Form". A set made of the one is no reason to put the other's anywhere but beside its own piece, where it
// always went: a new set steps past only the sets already made that stand in its way there (nearer to it than the gap,
// every way), each as it stands now, one after another as each is met, and no further.
/** The ball's blocks as the worker makes them round a piece standing elsewhere: moved by `offset`. */
function madeAt(made, offset) {
  const moved = structuredClone(made);
  for (const solid of moved.solids) for (let i = 0; i < solid.positions.length; i += 3) for (let k = 0; k < 3; k++) solid.positions[i + k] += offset[k];
  return moved;
}
const around = (x, y, z, half = 20) => new THREE.Box3(new THREE.Vector3(x - half, y - half, z - half), new THREE.Vector3(x + half, y + half, z + half));
const cupBounds = new THREE.Box3(new THREE.Vector3(175, -20, -20), new THREE.Vector3(300, 20, 20)), saucerBounds = new THREE.Box3(new THREE.Vector3(-300, -20, -20), new THREE.Vector3(-200, 20, 20));
test('A set already made of another piece of the same name is not in the way (a Cup and a Saucer under one "Tea set"; two pieces both "Form"): the new set goes beside its own piece, where it always went; only sets that stand there are stepped past, and no further', { timeout: 900_000 }, async () => {
  const made = (await madeBall()).made, gap = 25, scale = mouldScale('fired', .07), told = set => ({ name: set.name, bounds: setBox(set) });
  // The cup (x 175 to 300) moulded first, the saucer hidden: its set from x 325, as ever.
  const cup = keptSet(madeAt(made, [237.5, 0, 0]), 'Tea set', cupBounds, gap, scale);
  assert.equal(cup.name, 'Tea set · blocks'); assert.ok(Math.abs(setBox(cup).min.x - 325) < 1e-3, `${setBox(cup).min.x}`);
  // Then the saucer (x -300 to -200), the cup hidden: its first set beside it from x -175, where it always went (to the
  // byte, but for its name), not past the cup's set over 600 mm along; numbered past the cup's, as before.
  const saucerAlone = keptSet(madeAt(made, [-250, 0, 0]), 'Tea set', saucerBounds, gap, scale);
  const saucer = keptSet(madeAt(made, [-250, 0, 0]), 'Tea set', saucerBounds, gap, scale, [told(cup)]);
  assert.ok(Math.abs(setBox(saucer).min.x - -175) < 1e-3, `the saucer's set stands from x ${setBox(saucer).min.x.toFixed(2)}, the saucer to x -200 and the cup's set from x ${setBox(cup).min.x.toFixed(2)}`);
  assert.equal(setBytes({ ...saucer, name: saucerAlone.name }), setBytes(saucerAlone));
  assert.equal(saucer.name, 'Tea set · blocks 2');
  // The saucer pressed again: past its own first set, which stands there, and no further.
  const again = keptSet(madeAt(made, [-250, 0, 0]), 'Tea set', saucerBounds, gap, scale, [told(cup), told(saucer)]);
  assert.ok(Math.abs(setBox(again).min.x - (setBox(saucer).max.x + gap)) < 1e-3, `${setBox(again).min.x}`); assert.equal(again.name, 'Tea set · blocks 3');
  // A set that does stand there is stepped past as it stands now, clear of it by the gap: the cup's set moved by hand to
  // beside the saucer.
  const moved = setBox(cup).translate(new THREE.Vector3(-165 - setBox(cup).min.x, 0, 0));
  const pastIt = keptSet(madeAt(made, [-250, 0, 0]), 'Tea set', saucerBounds, gap, scale, [{ name: cup.name, bounds: moved }]);
  assert.ok(Math.abs(setBox(pastIt).min.x - (moved.max.x + gap)) < 1e-3, `${setBox(pastIt).min.x}`);

  // Two pieces both "Form" (each of several shapes at the top of the Scene list), one 400 behind the other: the second's
  // set beside it and level with it, where it always went, not past the first's.
  const front = keptSet(madeAt(made, [0, 0, 0]), 'Form', around(0, 0, 0), gap, scale);
  const behindAlone = keptSet(madeAt(made, [0, 0, 400]), 'Form', around(0, 0, 400), gap, scale);
  const behind = keptSet(madeAt(made, [0, 0, 400]), 'Form', around(0, 0, 400), gap, scale, [told(front)]);
  assert.ok(setBox(behindAlone).min.z - gap > setBox(front).max.z + 1, 'the two sets stand well apart');
  assert.equal(setBytes({ ...behind, name: behindAlone.name }), setBytes(behindAlone)); assert.equal(behind.name, 'Form · blocks 2');

  // The usual presses on one form: the first set stands where the new one would go, so it is stepped past. A set further
  // along with room before it for the new set and the gap either side is left alone, the new set in that room; with a
  // millimetre too little room, it is stepped past as well. The same whatever order the sets are told in.
  const first = keptSet(madeAt(made, [0, 0, 0]), 'Ball', around(0, 0, 0), gap, scale), a = setBox(first), width = a.max.x - a.min.x;
  const along = extra => ({ name: 'Ball · blocks 2', bounds: a.clone().translate(new THREE.Vector3(2 * (width + gap) + extra, 0, 0)) });
  for (const order of [list => list, list => [...list].reverse()]) {
    const roomy = keptSet(madeAt(made, [0, 0, 0]), 'Ball', around(0, 0, 0), gap, scale, order([told(first), along(1)]));
    assert.ok(Math.abs(setBox(roomy).min.x - (a.max.x + gap)) < 1e-3, `with room: ${setBox(roomy).min.x}`); assert.equal(roomy.name, 'Ball · blocks 3');
    const tight = keptSet(madeAt(made, [0, 0, 0]), 'Ball', around(0, 0, 0), gap, scale, order([told(first), along(-1)]));
    assert.ok(Math.abs(setBox(tight).min.x - (along(-1).bounds.max.x + gap)) < 1e-3, `without: ${setBox(tight).min.x}`);
  }
  // A set exactly the gap clear of where the new one would go only touches it: the second as a press left it, the first
  // deleted; the new set goes where the first stood, beside the form.
  const second = keptSet(madeAt(made, [0, 0, 0]), 'Ball', around(0, 0, 0), gap, scale, [told(first)]);
  assert.ok(Math.abs(setBox(second).min.x - (a.max.x + gap)) < 1e-3);
  assert.equal(setBytes({ ...keptSet(madeAt(made, [0, 0, 0]), 'Ball', around(0, 0, 0), gap, scale, [told(second)]), name: first.name }), setBytes(first));
  // A set moved up out of the way, more than the gap clear of where the new one would go, is not in the way: the new
  // set goes where the first always went. Less than the gap clear, it is in the way.
  const lifted = extra => [{ name: first.name, bounds: a.clone().translate(new THREE.Vector3(0, a.max.y - a.min.y + gap + extra, 0)) }];
  assert.equal(setBytes({ ...keptSet(madeAt(made, [0, 0, 0]), 'Ball', around(0, 0, 0), gap, scale, lifted(1)), name: first.name }), setBytes(first));
  assert.ok(Math.abs(setBox(keptSet(madeAt(made, [0, 0, 0]), 'Ball', around(0, 0, 0), gap, scale, lifted(-1))).min.x - (a.max.x + gap)) < 1e-3);
});

// The same on the page: src/main-make.ts's own Make blocks, with main.ts's registerObject (which names what is added) and its
// worldBounds, cut out and run without WebGL, as command-readiness.test.mjs runs Make Panels. The worker's part is the
// ball's blocks above, the same at each press (nothing changed between them). `scene`, where given, stands in for the
// ball alone: `objects`, the Scene list; and at each press `parts()`, the shapes moulded, `bounds(parts)`, where they
// stand, and `made()`, the worker's answer for them.
async function makeBlocksPage(made, scene) {
  const { default: ts } = await import('typescript');
  const between = (file, from, to) => {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${file} still holds "${from.trim()}", then "${to.trim()}"`);
    return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  };
  const js = between('main.ts', '  function registerObject(', '  // A new object out of view says so') + between('main.ts', '  function worldBounds(', '  // A new null named `name` holding')
    + between('main-make.ts', '  let makeAsked = \'\', makeWaiting = false;', '  return { getStopPanels: () => stopPanels');
  const { isSDF } = await load('sdf'), { isGridShape, isCage } = await load('grid-shape'), { isLocator } = await load('locator'), { isModifier } = await load('modifier-objects');
  const { cageBounds } = await load('cage-volumes');
  const { parentOf, withDescendants } = await load('hierarchy'), kept = await load('matrix-kept');
  const ball = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  ball.name = 'Ball'; ball.userData = { kind: 'sdf-sphere', shading: 'white', parentId: null };
  const objects = scene?.objects ?? [ball], said = [], bounds = new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20));
  const matrixPreview = { making: false, dragging: false, cancelMake() {}, makeState: () => ({ ready: true, doubt: [], key: 'same' }),
      make: async () => ({ made: structuredClone(scene?.made() ?? made), signature: 'same', scale: 1, cut: null, as: null }), stillShows: () => true, halvesStale: () => false, madeUnlike: () => false };
  const history = { editing: false, begin() {}, commit() {} };
  const scope = { THREE, objects, report: text => said.push(text), isInteracting: () => false,
    getMatrixPreview: () => matrixPreview,
    matrixParts: scene?.parts ?? (() => [ball]), sdfAddingParts: parts => parts, sdfSolidBounds: scene?.bounds ?? (() => bounds.clone()), MILLIMETRES: { mm: 1 }, environment: { units: 'mm' },
    getHud: () => ({ basis: 'fired' }), STANDARD_104: { shrinkage: .07 }, ...kept, parentOf, withDescendants, isSDF, isLocator, isModifier,
    beginEdit: () => history.begin(), getHistory: () => history, selection: { select() {} }, requestAnimationFrame: callback => setTimeout(callback, 0),
    geometries: { null: new THREE.BufferGeometry() }, shadingMaterial: () => new THREE.MeshBasicMaterial(), modelMaterial: () => new THREE.MeshBasicMaterial(),
    getActiveShading: () => 'white', getSpawnScale: () => 1, NULL_SIZE: 25, applyObjectVisibility() {}, updateObjectCount() {}, modifiers: { update() {} }, commitEdit() {}, isGridShape, isCage, cageBounds,
    objectNumbers: { null: 0, stl: 0, 'sdf-sphere': 1 }, configureAffineBounds() {}, setupLocator() {}, setupModifier() {}, setupSDFGuide() {},
    renderer: { domElement: null }, scene: { add() {} }, frameDisplayed() {}, framedAll() {}, sourceGeometry: mesh => mesh.geometry, primitiveBounds: () => new THREE.Box3() };
  const press = new Function(...Object.keys(scope), `${js}; return makeBlocks;`)(...Object.values(scope));
  return { press, objects, said, bounds };
}
test('On the page, Make blocks pressed again with nothing changed adds the new set beside the first, past it by a wall\'s thickness, in a group of its own named "Ball · blocks 2"; the first set where and as it always was', { timeout: 900_000 }, async () => {
  const made = (await madeBall()).made, { press, objects, said, bounds } = await makeBlocksPage(made);
  const groups = () => objects.filter(mesh => mesh.userData.kind === 'null'), held = group => objects.filter(mesh => mesh.userData.parentId === group.uuid);
  const standing = group => held(group).reduce((box, mesh) => { mesh.updateMatrixWorld(); mesh.geometry.computeBoundingBox(); return box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld)); }, new THREE.Box3());
  await press();
  assert.match(said.at(-1), /^Make blocks · Ball · blocks: 2 blocks, /);
  const [first] = groups();
  // The first set where it has always gone (keptSet beside the form alone), to the byte: its name, place and pieces.
  const alone = keptSet(structuredClone(made), 'Ball', bounds, 25, mouldScale('fired', .07));
  assert.equal(first.name, 'Ball · blocks'); assert.deepEqual(first.position.toArray(), alone.position.toArray());
  const firstPieces = held(first), corners = mesh => Array.from(mesh.geometry.getAttribute('position').array);
  assert.deepEqual(firstPieces.map(mesh => mesh.name), alone.pieces.map(piece => `Ball · blocks · ${piece.name}`));
  firstPieces.forEach((mesh, n) => { assert.deepEqual(mesh.position.toArray(), alone.pieces[n].position.toArray()); assert.deepEqual(corners(mesh), Array.from(alone.pieces[n].geometry.getAttribute('position').array)); });
  const firstBytes = firstPieces.map(corners), a = standing(first);
  // Pressed again: the new set past the first by 25 mm, level with it, never on top of it.
  await press();
  const second = groups()[1], b = standing(second);
  assert.ok(Math.abs(b.min.x - (a.max.x + 25)) < 1e-3, `the second set stands from x ${b.min.x.toFixed(2)} to ${b.max.x.toFixed(2)}, the first from ${a.min.x.toFixed(2)} to ${a.max.x.toFixed(2)}`);
  assert.equal(second.position.y, first.position.y); assert.equal(second.position.z, first.position.z);
  // In a group of its own, named as the note says, and so is the line.
  assert.equal(second.name, 'Ball · blocks 2');
  assert.deepEqual(held(second).map(mesh => mesh.name), ['Ball · blocks 2 · Piece 1', 'Ball · blocks 2 · Piece 2']);
  assert.match(said.at(-1), /^Make blocks · Ball · blocks 2: 2 blocks, /);
  // The first set left as it is.
  assert.deepEqual(first.position.toArray(), alone.position.toArray()); assert.deepEqual(held(first).map(corners), firstBytes);
  // A third press: past the second, "Ball · blocks 3".
  await press();
  const third = groups()[2];
  assert.ok(Math.abs(standing(third).min.x - (b.max.x + 25)) < 1e-3, `${standing(third).min.x}`);
  assert.equal(third.name, 'Ball · blocks 3');
  assert.equal(groups().length, 3); assert.equal(objects.length, 1 + 3 * 3);
});

test('On the page, a Cup and a Saucer under one "Tea set" group, each moulded while the other is hidden: the saucer\'s first set beside the saucer from x -175, where it always went, not past the cup\'s set; pressed again, past its own first set and no further', { timeout: 900_000 }, async () => {
  const made = (await madeBall()).made;
  const listed = (name, kind, parentId) => { const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); mesh.name = name; mesh.userData = { kind, shading: 'white', parentId }; return mesh; };
  const teaSet = listed('Tea set', 'null', null), cup = listed('Cup', 'sdf-sphere', teaSet.uuid), saucer = listed('Saucer', 'sdf-cylinder', teaSet.uuid);
  // (Each moulded alone, the other hidden: the parts are that one, standing where it stands, the blocks made round it.)
  const standing = new Map([[cup, cupBounds], [saucer, saucerBounds]]), middles = new Map([[cup, [237.5, 0, 0]], [saucer, [-250, 0, 0]]]);
  let moulded = cup;
  const { press, objects, said } = await makeBlocksPage(made, { objects: [teaSet, cup, saucer], parts: () => [moulded], bounds: parts => standing.get(parts[0]).clone(), made: () => madeAt(made, middles.get(moulded)) });
  const sets = () => objects.filter(mesh => mesh.userData.kind === 'null' && mesh !== teaSet), held = group => objects.filter(mesh => mesh.userData.parentId === group.uuid);
  const box = group => held(group).reduce((all, mesh) => { mesh.updateMatrixWorld(); mesh.geometry.computeBoundingBox(); return all.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld)); }, new THREE.Box3());
  // The cup first: beside it from x 325, as ever.
  await press();
  const [cupSet] = sets();
  assert.equal(cupSet.name, 'Tea set · blocks'); assert.ok(Math.abs(box(cupSet).min.x - 325) < 1e-3, `${box(cupSet).min.x}`);
  const cupWhere = box(cupSet);
  // Then the saucer: its first set beside it, where it always went (keptSet beside the saucer alone, to the byte), from
  // x -175: not past the cup's set.
  moulded = saucer;
  await press();
  const saucerSet = sets()[1], alone = keptSet(madeAt(made, [-250, 0, 0]), 'Tea set', saucerBounds, 25, mouldScale('fired', .07));
  assert.ok(Math.abs(box(saucerSet).min.x - -175) < 1e-3, `the saucer's set stands from x ${box(saucerSet).min.x.toFixed(2)} to ${box(saucerSet).max.x.toFixed(2)}, the saucer from x -300 to -200, the cup's set from x ${cupWhere.min.x.toFixed(2)} to ${cupWhere.max.x.toFixed(2)}`);
  assert.deepEqual(saucerSet.position.toArray(), alone.position.toArray());
  held(saucerSet).forEach((mesh, n) => assert.deepEqual(mesh.position.toArray(), alone.pieces[n].position.toArray()));
  // Named past the cup's set, as before, and so is the line; the cup's set left as it is.
  assert.equal(saucerSet.name, 'Tea set · blocks 2'); assert.match(said.at(-1), /^Make blocks · Tea set · blocks 2: 2 blocks, /);
  assert.ok(box(cupSet).equals(cupWhere));
  // The saucer pressed again: past its own first set, clear of it by 25 mm, and no further.
  await press();
  const saucerAgain = sets()[2];
  assert.ok(Math.abs(box(saucerAgain).min.x - (box(saucerSet).max.x + 25)) < 1e-3, `${box(saucerAgain).min.x}`);
  assert.ok(box(saucerAgain).max.x + 25 < cupWhere.min.x, 'still clear of the cup\'s set');
  assert.equal(saucerAgain.name, 'Tea set · blocks 3');
  assert.equal(sets().length, 3); assert.equal(objects.length, 3 + 3 * 3);
});

// A set's group whose pieces were all deleted, the group kept, holds nothing that stands in the way: it counted as a
// point where the group stands (the middle of where its set went), and so pushed a new set along with nothing there.
test('Told of a set\'s group that holds no pieces (an empty box), keptSet puts the new set where the first always went, numbered past it', { timeout: 900_000 }, async () => {
  const made = (await madeBall()).made, formBounds = new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20)), gap = 25, scale = mouldScale('fired', .07);
  const first = keptSet(structuredClone(made), 'Ball', formBounds, gap, scale);
  for (const told of [[{ name: first.name, bounds: new THREE.Box3() }], [{ name: 'Ball · blocks 4', bounds: new THREE.Box3() }, { name: first.name, bounds: new THREE.Box3() }]]) {
    const set = keptSet(structuredClone(made), 'Ball', formBounds, gap, scale, told);
    assert.equal(set.name, `Ball · blocks ${told.length === 1 ? 2 : 5}`);
    assert.equal(setBytes({ ...set, name: first.name }), setBytes(first));
  }
});
test('On the page, a set\'s group with no pieces under it (deleted, the group kept) is in no one\'s way: the new set goes where the first always went, numbered past it; a set with a piece left is stepped past as before', { timeout: 900_000 }, async () => {
  const made = (await madeBall()).made, scale = mouldScale('fired', .07);
  const held = (objects, group) => objects.filter(mesh => mesh.userData.parentId === group.uuid), corners = mesh => Array.from(mesh.geometry.getAttribute('position').array);
  const groups = objects => objects.filter(mesh => mesh.userData.kind === 'null' && mesh.name.startsWith('Ball · '));
  /** The set a press added: just where `expected` (keptSet's) says, to the byte, its group and each piece. */
  const standsAs = (objects, group, expected, label) => {
    assert.equal(group.name, expected.name, label); assert.deepEqual(group.position.toArray(), expected.position.toArray(), label);
    const pieces = held(objects, group);
    assert.deepEqual(pieces.map(mesh => mesh.name), expected.pieces.map(piece => `${expected.name} · ${piece.name}`), label);
    pieces.forEach((mesh, n) => { assert.deepEqual(mesh.position.toArray(), expected.pieces[n].position.toArray(), label); assert.deepEqual(corners(mesh), Array.from(expected.pieces[n].geometry.getAttribute('position').array), label); });
  };
  const remove = (objects, meshes) => { for (const mesh of meshes) objects.splice(objects.indexOf(mesh), 1); };
  // Pressed, its pieces deleted, pressed again: the new set where the first always went (keptSet beside the form alone),
  // numbered past the group left, which stays as it is.
  {
    const { press, objects, said, bounds } = await makeBlocksPage(made), alone = keptSet(structuredClone(made), 'Ball', bounds, 25, scale);
    await press();
    const [first] = groups(objects), where = first.position.clone();
    remove(objects, held(objects, first));
    await press();
    const second = groups(objects)[1];
    standsAs(objects, second, { ...alone, name: 'Ball · blocks 2' }, 'beside an empty group');
    assert.match(said.at(-1), /^Make blocks · Ball · blocks 2: 2 blocks, /);
    assert.equal(first.name, 'Ball · blocks'); assert.deepEqual(first.position.toArray(), where.toArray()); assert.deepEqual(held(objects, first), []);
    // Pressed once more: past the second, which has its pieces, as ever ("Ball · blocks 3").
    await press();
    const third = groups(objects)[2], past = setBox({ pieces: held(objects, second).map(mesh => ({ geometry: mesh.geometry, position: mesh.position })) });
    assert.equal(third.name, 'Ball · blocks 3');
    assert.ok(Math.abs(setBox({ pieces: held(objects, third).map(mesh => ({ geometry: mesh.geometry, position: mesh.position })) }).min.x - (past.max.x + 25)) < 1e-3);
  }
  // Likewise a group holding only an empty group (a piece grouped, then deleted).
  {
    const { press, objects, bounds } = await makeBlocksPage(made), alone = keptSet(structuredClone(made), 'Ball', bounds, 25, scale);
    await press();
    const [first] = groups(objects), inner = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    inner.name = 'Group 1'; inner.userData = { kind: 'null', shading: 'white', parentId: first.uuid }; inner.position.set(first.position.x + 3, first.position.y, first.position.z);
    remove(objects, held(objects, first)); objects.push(inner);
    await press();
    standsAs(objects, groups(objects)[1], { ...alone, name: 'Ball · blocks 2' }, 'beside a group holding only an empty group');
  }
  // A set with a piece left (the other deleted) still stands in the way, as before: the new set past what it holds and
  // where its group stands, clear of it by 25 mm, just where keptSet puts it told of that.
  {
    const { press, objects, bounds } = await makeBlocksPage(made);
    await press();
    const [first] = groups(objects), [, last] = held(objects, first);
    remove(objects, [last]);
    const [left] = held(objects, first);
    first.updateMatrixWorld(); left.updateMatrixWorld();
    const stands = new THREE.Box3().setFromCenterAndSize(first.position.clone(), new THREE.Vector3()).union(left.geometry.boundingBox.clone().applyMatrix4(left.matrixWorld));
    const expected = keptSet(structuredClone(made), 'Ball', bounds, 25, scale, [{ name: first.name, bounds: stands }]);
    await press();
    standsAs(objects, groups(objects)[1], expected, 'beside a set with a piece left');
    assert.ok(expected.position.x > keptSet(structuredClone(made), 'Ball', bounds, 25, scale).position.x + 25, 'stepped past it');
  }
});

test('A piece in doubt says so in its name and in the line', async () => {
  const square = () => {
    const box = new THREE.BoxGeometry(10, 10, 10), positions = Float32Array.from(box.getAttribute('position').array), index = Uint32Array.from(box.index.array);
    return { positions, index };
  };
  const solids = [0, 1].map(piece => ({ piece, ...square(), meshed: 12, triangles: 12, passes: true, problems: {}, volume: 1000, why: piece ? WALL_DOUBT.check | WALL_DOUBT.thin : 0, parted: 0, failed: '' }));
  const set = keptSet({ kind: 'backs', solids, step: 1, detail: 'normal', timings: {} }, 'Bust', new THREE.Box3(), 25, 1);
  assert.equal(set.name, 'Bust · pieces with backs');
  assert.deepEqual(set.pieces.map(piece => piece.name), ['Piece 1', 'Piece 2 (in doubt: not certain, thin wall)']);
  assert.match(keptSaid(set, { kind: 'backs', solids }, 'mm', 1), / · piece 2 in doubt \(said in its name\) · /);
});

test('Undo takes the whole set away in one step, and Redo brings it back', async () => {
  const made = (await madeBall()).made, set = keptSet(structuredClone(made), 'Ball', new THREE.Box3(), 25, 1);
  // A scene as the page keeps it, for history: each object's name and parent.
  let scene = [{ name: 'Ball', parent: null }];
  const history = createHistory(() => scene.map(object => ({ ...object })), state => { scene = state.map(object => ({ ...object })); }, state => JSON.stringify(state));
  const added = addKept(set, {
    begin: () => history.begin(),
    group: (name) => { const group = { name, parent: null }; scene.push(group); return group; },
    piece: (piece, group, name) => { const object = { name, parent: group.name }; scene.push(object); return object; },
    commit: () => history.commit(),
  });
  assert.equal(added.pieces.length, 2);
  assert.deepEqual(scene.map(object => object.name), ['Ball', 'Ball · blocks', 'Ball · blocks · Piece 1', 'Ball · blocks · Piece 2']);
  assert.deepEqual(scene.slice(2).map(object => object.parent), ['Ball · blocks', 'Ball · blocks']);
  history.undo();
  assert.deepEqual(scene.map(object => object.name), ['Ball'], 'one Undo takes the group and every piece');
  assert.equal(history.canUndo, false);
  history.redo();
  assert.equal(scene.length, 4);
});

test('Blocks that land while a drag is under way wait for it to end, and are added in an undo step of their own; if the form changed meanwhile, or the wait is too long, nothing is added', async () => {
  const made = (await madeBall()).made;
  let scene = [{ name: 'Ball', parent: null, x: 0 }], dragging = false, frames = 0, stale = false;
  const history = createHistory(() => scene.map(object => ({ ...object })), state => { scene = state.map(object => ({ ...object })); }, state => JSON.stringify(state));
  const host = () => ({
    busy: () => dragging || history.editing, stale: () => stale,
    // (A frame: the drag moves the ball, and on the third frame lets go.)
    wait: async () => { frames++; if (dragging) { scene[0].x += 1; if (frames === 3) { dragging = false; history.commit(); } } },
    begin: () => history.begin(),
    group: name => { const group = { name, parent: null }; scene.push(group); return group; },
    piece: (piece, group, name) => { const object = { name, parent: group.name }; scene.push(object); return object; },
    commit: () => history.commit(),
  });
  // A drag begins (its undo step opens) before the blocks land.
  dragging = true; history.begin();
  const added = await addKeptWhenFree(keptSet(structuredClone(made), 'Ball', new THREE.Box3(), 25, 1), host());
  assert.equal(frames, 3, 'added once the drag had ended, not before');
  assert.equal(added.pieces.length, 2); assert.equal(scene.length, 4); assert.equal(scene[0].x, 3);
  // Two undo steps, apart: the set, then the drag.
  history.undo(); assert.deepEqual(scene.map(object => object.name), ['Ball']); assert.equal(scene[0].x, 3);
  history.undo(); assert.equal(scene[0].x, 0);
  // The form changed while they waited: nothing added, and said why.
  stale = true;
  const late = await addKeptWhenFree(keptSet(structuredClone(made), 'Ball', new THREE.Box3(), 25, 1), host());
  assert.match(late.refused, /form changed/); assert.equal(scene.length, 1);
  // Something under way too long: nothing added.
  stale = false; dragging = true; frames = 100;
  let clock = 0;
  const waited = await addKeptWhenFree(keptSet(structuredClone(made), 'Ball', new THREE.Box3(), 25, 1), { ...host(), busy: () => true, wait: async () => { clock += 1000; } }, 5000, () => clock);
  assert.match(waited.refused, /still under way/); assert.equal(scene.length, 1);
});

test('The project file keeps the set: the group, each piece under it with its name, and each piece still passing the print check', { timeout: 900_000 }, async () => {
  const made = (await madeHoles()).made, set = keptSet(structuredClone(made), 'Ball', new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20)), 25, mouldScale('fired', .07));
  const object = (id, kind, geometry, position = [0, 0, 0], parentId = null, name = id) => ({ id, parentId, name, kind, shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().makeTranslation(...position).toArray(), matrixAutoUpdate: true, geometry, position, rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: kind === 'null' ? [1, 1, 1] : null, cylinder: null, lattice: null, symmetrySize: undefined, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null });
  const group = object('group', 'null', new THREE.BoxGeometry(), set.position.toArray(), null, set.name);
  const pieces = set.pieces.map((piece, n) => object(`piece-${n}`, 'stl', piece.geometry, piece.position.toArray(), 'group', `${set.name} · ${piece.name}`));
  const scene = { objects: [group, ...pieces], selected: ['group'], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } };
  const back = decodeProject(encodeProject(scene)).scene;
  assert.deepEqual(back.objects.map(each => [each.name, each.kind, each.parentId]), [[set.name, 'null', null], ...pieces.map(each => [each.name, 'stl', 'group'])]);
  for (const [n, each] of back.objects.slice(1).entries()) {
    assert.deepEqual(each.position, set.pieces[n].position.toArray());
    const positions = Float32Array.from(each.geometry.getAttribute('position').array), before = set.pieces[n].geometry.getAttribute('position').array;
    assert.equal(positions.length, before.length);
    assert.ok(positions.every((value, i) => Math.abs(value - before[i]) < 1e-5), 'the same corners');
    assert.equal(printCheck(positions, each.geometry.index ? Uint32Array.from(each.geometry.index.array) : null, 1).passes, true);
  }
});

// The Seams tick only shows the seams (matrix-job.test.mjs, the walls with and without it): the blocks made are the
// same either way, so Make blocks does not refuse a set when the tick changes while it is made.
test('Made with the Seams tick on, the blocks are the same, byte for byte, as without it', { timeout: 900_000 }, async () => {
  const plain = (await madeBall()).made, seamed = (await make([ball()], { seams: true })).made;
  assert.equal(seamed.solids.length, plain.solids.length);
  seamed.solids.forEach((solid, n) => { assert.deepEqual(solid.positions, plain.solids[n].positions); assert.deepEqual(solid.index, plain.solids[n].index); });
});

test('A piece a helper fails to finish while the next is still sampled: the job fails with it, and no promise is left unhandled', { timeout: 900_000 }, async () => {
  const loose = [], listen = reason => loose.push(reason);
  process.on('unhandledRejection', listen);
  try {
    let asked = 0;
    const spread = { count: 2, open: (_, pulls, params) => ({ count: 2, pulls, params, rays: async () => null, overlaps: async () => null, answered: () => 0, close() {} }),
      solid: async () => { if (asked++ === 0) throw new Error('Matrix: the helper stopped'); return null; } };
    await assert.rejects(executeMatrixJob(await wasm(), undefined, { objects: [ball()], settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export',
      matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true, make: true } }, () => true, { spread }), /the helper stopped/);
    assert.equal(asked, 2, 'the second piece was sampled after the first failed');
    // (A turn for any late word of an unhandled rejection.)
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(loose.map(reason => String(reason)), []);
  } finally { process.off('unhandledRejection', listen); }
});
