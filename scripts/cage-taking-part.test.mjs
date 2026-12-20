import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere } from './slice-kit.mjs';
import { pose } from './cage-poses.mjs';

// A Cage still being made takes part in what it can reach, and nothing else waits for it (docs/cage-in-esper.md, stage
// 1c, item E). Stage 1 stopped every cut while any Cage on show was still being made, wherever it stood: a Line drawn
// through a Ball stopped for a Cage 290 mm away, or for good while the cage helper was in trouble (the merge review of 20
// December, finding 4).
//
// Cuts. What a cut would reach of a Cage still being made nobody can tell until its grid has come; its guess box can be
// told at once (cage-volumes.ts cageGuessBounds: its control points' box grown on every side by a quarter of its longest
// side, which holds the surface it will have: scripts/cage-guess-box.test.mjs). A cut that does not reach the guess box
// cannot reach the Cage once it comes, so it goes ahead; one that reaches it still stops, said as before. So too a Cage
// hidden by its eye whose grid was never made, where the cutter will cut. Wrong cures, each failing a test here: every
// Cage still being made let through (a cut that reaches one goes ahead, and the Cage, once made, was cut unseen or left
// out of the cut); the control points' box with no margin (seed 9 of the census reaches 10.8% of its longest side past
// it: a line through that reach goes ahead); the guess box taken in the Cage's own frame, not through its place and turn.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageBounds, cageHelperTrouble } = await load('cage-volumes');
const { applyObjectVisibility } = await load('object-visibility');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());

/** The cage helper: never answering (each Cage's form still being made), or making them. */
const makers = { coming: { build: () => new Promise(() => {}) }, making: builder };
/** Each Cage's grid forgotten, and made from now on by `maker`; 'troubled': the cage helper failing (its trouble, not the
 * cage's, cage-volumes.ts), each Cage of `objects` asked once already, so that its form could not be made just now. */
async function helper(maker, objects = []) {
  clearCageGrids();
  if (maker !== 'troubled') { setCageGridMaker(makers[maker]); return; }
  setCageGridMaker({ build: () => { throw cageHelperTrouble('The cage helper stopped.'); } });
  await cagesSettled(objects);
}
/** A Cage named `name` at `at` (millimetres), Blend 0: the Rounded box (36 mm across) unless `record` is given, its own eye
 * open unless `hidden`, turned by `turn` (radians about each axis). */
function cage(name, at = [0, 0, 0], { hidden = false, parent = null, record = cageForm('box'), turn = [0, 0, 0] } = {}) {
  const mesh = newCageMesh(record, new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = parent?.uuid ?? null; mesh.userData.sdf.blend = 0;
  if (hidden) mesh.userData.hidden = true;
  mesh.name = name; mesh.position.fromArray(at); mesh.rotation.set(...turn); mesh.updateMatrixWorld();
  return mesh;
}
/** A cut of `objects` (`slice`: with Slice on) with `selected` selected: a Line from one point to another (millimetres, the
 * front view, red to its left: a Line drawn downward has red to its right), or a circle about a point. What it said, and
 * how many objects it made. */
function cutOf(objects, { slice = false, selected = [], across = [[0, 2], [0, -2]], circle = null } = {}) {
  applyObjectVisibility(objects);
  const tools = page(objects, { slice }), count = objects.length;
  tools.selection.select(selected);
  if (circle) tools.circle(tools.pixel(...circle.centre), circle.radius * 100);
  else tools.cut(tools.pixel(...across[0]), tools.pixel(...across[1]));
  return { line: tools.reports.at(-1), made: objects.length - count, all: tools.reports.join('\n') };
}

test('a Cage still being made far from a cut stops nothing (the merge review\'s probe)', async () => {
  const wrong = [];
  for (const state of ['coming', 'troubled']) {
    for (const slice of [false, true]) {
      const scenes = {
        // The probe: a Ball 100 mm across at x -10, a Cage at x -300, a Line at x 0 with red to its right, nothing
        // selected.
        'nothing selected, a Line': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [-300, 0, 0])] }; },
        // A circle about x 10, 10 mm across: a cylinder through the Ball's right side.
        'nothing selected, a circle': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [-300, 0, 0])], circle: { centre: [10, 0], radius: 10 } }; },
        // The Cage beneath the Ball, the Ball selected: the cutter goes beneath the Ball, and cuts nothing there.
        'the Cage beneath the selected Ball': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [-300, 0, 0], { parent: ball })], selected: [ball] }; },
        // The same, the Cage hidden by its eye, its grid never made.
        'the Cage hidden beneath the selected Ball': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [-300, 0, 0], { parent: ball, hidden: true })], selected: [ball] }; },
        // The Rounded box stretched five times along its own x and turned a quarter about z, at x -60: its long side
        // stands along y, its surface from x -78 to -42 (its guess box to -33), clear of the Line.
        'nothing selected, a Cage stretched and turned beside the Line': () => {
          const ball = sphere(-10, 'Ball', 50), c = cage('Cage 1', [-60, 0, 0], { turn: [0, 0, Math.PI / 2] });
          c.scale.set(5, 1, 1); c.updateMatrixWorld();
          return { objects: [ball, c] };
        },
      };
      for (const [name, make] of Object.entries(scenes)) {
        const { objects, selected = [], circle = null } = make();
        await helper(state, objects);
        const done = cutOf(objects, { slice, selected, circle });
        if (!done.made || /Cage 1/.test(done.all)) wrong.push(`${slice ? 'Slice' : 'cut'}, ${state}, ${name}: ${done.all} (${done.made} made)`);
      }
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('a Cage still being made that a cut may reach still stops it, judged by its guess box', async () => {
  const wrong = [];
  for (const slice of [false, true]) {
    const refused = `${slice ? 'Slice · Not sliced' : 'Line cut · Not cut'}: Cage 1's form is still being made · ${slice ? 'Slice' : 'Cut'} again in a moment`;
    // The Rounded box at x 10, across the Line, nothing selected; beneath the selected Ball, shown or hidden.
    const scenes = {
      'nothing selected': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [10, 0, 0])] }; },
      'beneath the selected Ball': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [10, 0, 0], { parent: ball })], selected: [ball] }; },
      'hidden beneath the selected Ball': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [10, 0, 0], { parent: ball, hidden: true })], selected: [ball] }; },
      // The Rounded box stretched five times along x at x -60: its surface reaches past x 0 once it comes (to x 30 or
      // so), though in its own frame, unstretched, its guess box would stop at x -33.
      'stretched across the Line': () => { const ball = sphere(-10, 'Ball', 50), c = cage('Cage 1', [-60, 0, 0]); c.scale.set(5, 1, 1); c.updateMatrixWorld(); return { objects: [ball, c] }; },
    };
    for (const [name, make] of Object.entries(scenes)) {
      const { objects, selected = [] } = make();
      await helper('coming');
      const done = cutOf(objects, { slice, selected });
      if (done.line !== refused || done.made) wrong.push(`${slice ? 'Slice' : 'cut'}, ${name}: ${done.all} (${done.made} made)`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('the guess box\'s margin stops a cut through the furthest reach the census found past a Cage\'s control points', async () => {
  // Seed 9 of the census (scripts/cage-poses.mjs): the Concave inset with a point pulled out. Its surface reaches 33.5 mm
  // past its control points along its own z, 10.8% of their box's longest side. Turned a quarter about y, that reach lies
  // along x: a Line at x 33 crosses it, and the Ball there, but not the control points' box (to x 18).
  const { record } = pose(9);
  const objects = () => { const ball = sphere(40, 'Ball', 10); return [ball, cage('Cage 1', [0, 0, 0], { record, turn: [0, Math.PI / 2, 0] })]; };
  const across = [[33, 2], [33, -2]];
  const wrong = [];
  for (const slice of [false, true]) {
    await helper('coming');
    const done = cutOf(objects(), { slice, across });
    if (!/Cage 1's form is still being made/.test(done.line) || done.made) wrong.push(`${slice ? 'Slice' : 'cut'}: ${done.all} (${done.made} made)`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
  // Once its grid has come, the Line does cross its surface, and not its control points' box: waiting was right, and the
  // margin is what made it wait.
  await helper('making');
  const [, made] = objects();
  assert.deepEqual(await cagesSettled([made]), []);
  const surface = cageBounds(made).applyMatrix4(made.matrixWorld);
  const points = new THREE.Box3().setFromPoints(record.verts.map(point => new THREE.Vector3(...point).multiplyScalar(25))).applyMatrix4(made.matrixWorld);
  assert.ok(surface.max.x > 33 && points.max.x < 33, `the surface reaches x ${surface.max.x.toFixed(2)}, the control points x ${points.max.x.toFixed(2)}`);
});
