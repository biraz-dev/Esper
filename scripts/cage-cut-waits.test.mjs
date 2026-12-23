import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, group } from './slice-kit.mjs';

// The cut tools (main-tools.ts, as the page runs them) beside a Cage whose newest grid is still to come: its points just
// moved (an Undo, a drag whose last pose the previews had not caught), or its Detail just chosen. They judged such a
// Cage by the grid it still showed (the final review of 22 December): a cut that takes a group whole went ahead past a
// shape in it, not selected or hidden, that its newest form brought into the cut's reach ("not selected but is in Pot"),
// and once its grid came the Cage was cut; one the cut itself would take was left out of it, so that the line drawn
// across it did not cut it. Now such a Cage is judged by its guess box (cage-volumes.ts cageGuessBounds) with the box it
// shows, and where the cut may reach that it stops the cut as a Cage still being made does: said plainly, to be cut
// again in a moment, when it is judged by its newest form.
//
// Seen failing before the change: each cut went ahead. Wrong cures, each failing here: the Cages on show alone (the
// hidden one is cut); the blockers alone, not what the cut takes (the Cage left out of the cut); its guess box alone, not
// the one it shows (a Cage moved away from the cut, still drawn in its reach, is refused as "not selected but is in Pot",
// though the same cut goes ahead, Pot not selected, once its newest form has come).
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown } = await load('cage-volumes');
const { applyObjectVisibility } = await load('object-visibility');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());

/** A Cage named `name` at `x` (millimetres), Blend 0: the Rounded box, 30 mm across. */
function cage(name, x) {
  const mesh = newCageMesh(structuredClone(cageForm('box')), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = name; mesh.position.x = x; mesh.updateMatrixWorld();
  return mesh;
}
/** `mesh`'s points on its +x side moved `by` along x, 25 mm a unit, as a drag leaves its record. */
const moved = (mesh, by) => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map(point => point[0] > 0 ? [point[0] + by, point[1], point[2]] : point), freeform: true };
};
/** The cage helper making grids, its settled ones held until `open()`. */
function gated() {
  let open; const gate = new Promise(resolve => { open = resolve; });
  return { open: () => open(), maker: { build: (model, pixel = 0, ask) => pixel > 0 ? builder.build(model, pixel, ask) : gate.then(() => builder.build(model, pixel, ask)) } };
}
/** Pot holding Ball and Cage 1 (at `x`, its grid made and shown, hidden by its eye with `hidden`), and Other beside Pot;
 * the cage helper `helper`'s from now on. */
async function potScene(helper, x, { hidden = false } = {}) {
  clearCageGrids(); setCageGridMaker(builder);
  const ball = sphere(0, 'Ball'), one = cage('Cage 1', x), pot = group('Pot', [ball, one]), other = sphere(0, 'Other');
  other.position.y = 4; other.updateMatrixWorld();
  const objects = [pot, ball, one, other];
  await cagesSettled([one]); cageShown(one);
  if (hidden) one.userData.hidden = true;
  setCageGridMaker(helper.maker);
  return { objects, ball, one, other };
}
/** A Line cut down x 0.5, all beyond it (x above 0.5) in its reach, Ball and Other selected: so Pot is taken whole. What
 * it said, and how many objects it made. */
function cutDown(objects, chosen) {
  applyObjectVisibility(objects);
  const tools = page(objects, { slice: false }), count = objects.length;
  tools.selection.select(chosen);
  tools.cut(tools.pixel(.5, 2), tools.pixel(.5, -2));
  return { line: tools.reports.at(-1), made: objects.length - count };
}
const coming = 'Line cut · Not cut: Cage 1\'s form is still being made · Cut again in a moment';

test('a cut that takes a group whole stops for a Cage in it, not selected, whose newest form it may reach, until that form has come', async () => {
  // Cage 1 at x -40 (its surface to x -24.9, out of reach), its +x side moved 30 mm into reach.
  const helper = gated(), { objects, ball, one, other } = await potScene(helper, -40);
  moved(one, 1.2);
  const early = cutDown(objects, [ball, other]);
  assert.deepEqual(early, { line: coming, made: 0 });
  // Once it has come, judged by it: reached, and not selected.
  helper.open(); await cagesSettled([one]);
  const late = cutDown(objects, [ball, other]);
  assert.ok(late.made === 0 && /Cage 1( too)?, which is not selected but is in Pot/.test(late.line), late.line);
});

test('so does a Cage hidden there, and one moved away whose form as drawn the cut reaches', async () => {
  {
    const helper = gated(), { objects, ball, one, other } = await potScene(helper, -40, { hidden: true });
    moved(one, 1.2);
    assert.deepEqual(cutDown(objects, [ball, other]), { line: coming, made: 0 });
    helper.open(); await cagesSettled([one]);
    const late = cutDown(objects, [ball, other]);
    assert.ok(late.made === 0 && /Cage 1( too)?, which is hidden in Pot/.test(late.line), late.line);
  }
  {
    // Cage 1 at x -10 (its surface to x 5.1, in reach), its +x side moved 30 mm away: drawn in reach until its newest
    // form has come, and then out of it: the cut goes ahead, Pot not selected.
    const helper = gated(), { objects, ball, one, other } = await potScene(helper, -10);
    moved(one, -1.2);
    assert.deepEqual(cutDown(objects, [ball, other]), { line: coming, made: 0 });
    helper.open(); await cagesSettled([one]);
    const late = cutDown(objects, [ball, other]);
    assert.ok(late.made > 0 && !late.line.includes('Not cut'), late.line);
  }
});

test('a cut across a Cage it takes, whose newest form it reaches, stops until that form has come, and then takes it', async () => {
  // Ball at the middle and Cage 1 at x -40, nothing selected: the cut takes what it reaches of both. Cage 1's +x side
  // moved 30 mm into reach: judged by the form it showed, it was left out, and the line across it did not cut it.
  clearCageGrids(); setCageGridMaker(builder);
  const ball = sphere(0, 'Ball'), one = cage('Cage 1', -40), objects = [ball, one];
  await cagesSettled([one]); cageShown(one);
  const helper = gated(); setCageGridMaker(helper.maker);
  moved(one, 1.2);
  assert.deepEqual(cutDown(objects, []), { line: coming, made: 0 });
  helper.open(); await cagesSettled([one]);
  const late = cutDown(objects, []), cutter = objects.find(mesh => mesh.userData.sdf?.operation === 'subtract');
  assert.ok(late.made > 0 && cutter, late.line);
  // (Both under one group with the cutter, whose cut reaches only its own branch.)
  assert.ok(ball.userData.parentId && ball.userData.parentId === one.userData.parentId && cutter.userData.parentId === ball.userData.parentId, late.line);
});
