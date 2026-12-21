import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { dragged, elevenCages, extent, labScripts, movablePoint } from './cage-grids.mjs';
import { pose } from './cage-poses.mjs';

// A Cage still being made has no grid, so its box is not known; a cut far from it should not wait for it all the same
// (docs/cage-in-esper.md, stage 1c, cuts and waits). Its guess box (cage-volumes.ts cageGuessBounds) is known at once:
// the box of its control points grown on every side by a quarter of its longest side. A cut that does not reach it
// cannot reach the Cage's surface once it comes, as long as the surface stays inside it. This search holds it to that,
// over the eleven cages (settled, and dragged as the lab drags) and the 300 random poses of the census (folds,
// crossings, thin and collapsed cells, far spikes: scripts/cage-poses.mjs), each built by the cage helper's own code
// (cage-build.ts) as the page builds it: every surface's box lies inside its guess box.
//
// Measured with the engine of 20 December: 15 of the 321 surfaces reach past their control points' box at all, the
// furthest by 10.8% of its longest side (seed 9, the Concave inset with a point pulled out); built with a finer grid
// (the next round's Extra fine, twice as fine), the furthest is 11.3%, seed 9 again. So the wrong cures fail here: the
// control points' box with no margin (15 surfaces outside it), or a margin of a tenth (seed 9 outside it). A box too
// wide would only stop a cut that could have gone ahead, the safe side (scripts/cage-taking-part.test.mjs holds it
// to letting a far one go ahead).
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageGuessBounds } = await load('cage-volumes');
const { newCageMesh } = await load('cage-record');

test('a Cage\'s surface lies inside its guess box, over the eleven cages and 300 random poses', async () => {
  const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
  const material = new THREE.MeshMatcapMaterial(), scripts = labScripts();
  // (Each record's surface box, in millimetres in the Cage's own frame, against its guess box; how far it reaches past
  // its control points' box too, as a share of that box's longest side, for the line below.)
  let surfaces = 0, beyond = 0, furthest = { share: 0, label: '' };
  const outside = [];
  const check = (label, record, pixel = 0) => {
    let built;
    try { built = builder.build(structuredClone(record), pixel); } catch { return; }
    surfaces++;
    const surface = new THREE.Box3(new THREE.Vector3(...built.bounds.slice(0, 3)), new THREE.Vector3(...built.bounds.slice(3)));
    const guess = cageGuessBounds(newCageMesh(record, material, 'white'));
    if (!guess.containsBox(surface)) outside.push(label);
    const points = new THREE.Box3().setFromPoints(record.verts.map(point => new THREE.Vector3(...point).multiplyScalar(25)));
    const longest = Math.max(...points.getSize(new THREE.Vector3()).toArray());
    const past = Math.max(...[0, 1, 2].map(axis => Math.max(points.min.getComponent(axis) - surface.min.getComponent(axis), surface.max.getComponent(axis) - points.max.getComponent(axis))));
    if (past > 1e-6) beyond++;
    if (past / longest > furthest.share) furthest = { share: past / longest, label };
  };
  for (const [name, model] of elevenCages(scripts)) {
    check(`${name} settled`, model);
    // (Dragged as the lab drags: a point on its outside moved three times, each pose its quicker preview.)
    const id = movablePoint(scripts, model), size = extent(model);
    let moved = model;
    for (let step = 0; step < 3; step++) moved = dragged(moved, id, [0, 0.01 * size, 0]);
    check(`${name} dragged`, moved, size / 300);
  }
  for (let seed = 1; seed <= 300; seed++) {
    const { name, mode, record } = pose(seed);
    check(`seed ${seed} (${name}, ${mode})`, record);
  }
  console.log(`${surfaces} surfaces built; ${beyond} reach past their control points' box, the furthest by ${(100 * furthest.share).toFixed(2)}% of its longest side (${furthest.label})`);
  assert.ok(surfaces >= 300, `${surfaces} surfaces built`);
  assert.equal(outside.length, 0, `outside their guess box: ${outside.slice(0, 5).join('; ')}${outside.length > 5 ? ` and ${outside.length - 5} more` : ''}`);
  // (The search goes where the margin is needed: a surface well past its control points' box.)
  assert.ok(furthest.share > 0.05, `the furthest reach past the control points' box is ${(100 * furthest.share).toFixed(2)}%`);
});

// (Grown by a quarter of the longest side on every side, the short ones too: the search above measures how far a surface
// reaches past its points' box as a share of the longest side, whichever side it reaches past, so a margin taken from
// each side's own length, or from the shortest, is not the one it holds. On the Rounded box, a cube, every such rule
// gives the same box; the Handle (125 by 100 by 34 mm of points) and a Rounded box squashed to a slab tell them apart.
// Wrong cures this catches, each run: each side grown by a quarter of its own length; every side by a quarter of the
// shortest.)
test('a Cage\'s guess box follows its points and their millimetres, and is empty with no points', async () => {
  const { cageForm } = await load('cage-forms');
  const box = cageForm('box'), slab = { ...box, verts: box.verts.map(([x, y, z]) => [3 * x, y / 4, z]) };
  const wrong = [];
  for (const [name, record] of [['the Rounded box', box], ['the Handle', cageForm('handle')], ['the Rounded box squashed to a slab', slab]]) {
    const points = new THREE.Box3().setFromPoints(record.verts.map(point => new THREE.Vector3(...point).multiplyScalar(25)));
    const longest = Math.max(...points.getSize(new THREE.Vector3()).toArray()), guess = cageGuessBounds(newCageMesh(record, new THREE.MeshMatcapMaterial(), 'white'));
    // (In its own frame, before its scale.)
    for (const axis of [0, 1, 2]) {
      if (Math.abs(guess.min.getComponent(axis) - (points.min.getComponent(axis) - longest / 4)) > 1e-9) wrong.push(`${name}, axis ${axis} below: ${guess.min.getComponent(axis)}`);
      if (Math.abs(guess.max.getComponent(axis) - (points.max.getComponent(axis) + longest / 4)) > 1e-9) wrong.push(`${name}, axis ${axis} above: ${guess.max.getComponent(axis)}`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
  const mesh = newCageMesh(box, new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.cage = { ...box, verts: [] };
  assert.ok(cageGuessBounds(mesh).isEmpty());
  // (Not a Cage: no box.)
  assert.ok(cageGuessBounds(new THREE.Mesh()).isEmpty());
});
