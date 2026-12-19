import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { sphere } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery, formAt } from './bake-kit.mjs';

// A bake must never take a cut away from a shape it leaves out (the review of 19 December). Bake SDF hides what it
// stands for, the cutters there with it, and a hidden cutter cuts nothing. A cutter selected with a knob beneath it was
// baked with the knob and hidden, and the hole it made in a ball not selected closed without a word (3.65% more in the
// file); selecting the cutter and its knob together did the same before. Such a bake now does nothing, and says which:
// the Bake SDF command at once, the Hollower as it opens (its bakes hide the form too). Mesh Master hides nothing.
// A cutter cuts a shape there as a cut's reach is judged: by its scope (one beneath a shape cuts only that shape's
// branch), then by boxes; one that keeps only what is inside it (Intersect) by its scope alone.
//
// Wrong cures tried, each failing a test: no such refusal (as before); only the selected cutters judged, not those
// beneath what is baked; boxes alone, not the cutter's scope; an Intersect cutter judged by its box; the Hollower not
// asked; a hidden shape counted as cut.
const { applyObjectVisibility } = await load('object-visibility');
const { panelRefused } = await load('panel-refusal');

const at = (mesh, x, y) => { mesh.position.set(x, y, 0); mesh.updateMatrixWorld(); return mesh; };
const ball = (name, x, y, radius, sdf = {}) => { const mesh = sphere(0, name, radius); Object.assign(mesh.userData.sdf, sdf); return at(mesh, x, y); };
const cutter = (name, x, y, radius, operation = 'subtract') => ball(name, x, y, radius, { operation, blend: 0 });
const under = (child, parent) => { child.userData.parentId = parent.uuid; return child; };
/** `objects` at 40 times their size (a ball of 1.25 is 100 mm across), every shape of Blend 10 mm. */
function scene(objects) {
  enlarged(objects, 40);
  for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = 10;
  applyObjectVisibility(objects);
  return objects;
}
const named = (objects, name) => objects.find(object => object.name === name);
// The review's scene: Ball, 100 mm across; Cut, a hard Subtract ball 40 mm across, cutting its right side; Knob, 32 mm
// across, beneath Cut in the Scene list, clear of both.
function reviewed() {
  const cut = cutter('Cut', 1.2, 0, .5);
  return scene([ball('Ball', 0, 0, 1.25), cut, under(ball('Knob', 0, 1.9, .4), cut)]);
}
/** Samples 2.5 mm apart over the box of `objects` (with 15 mm more all round), off the grid's own steps. */
function grid(objects) {
  const box = new THREE.Box3();
  for (const object of objects) if (object.userData.sdf) box.expandByPoint(object.position.clone().addScalar(-50)).expandByPoint(object.position.clone().addScalar(50));
  const points = [];
  for (let x = box.min.x; x <= box.max.x; x += 2.5) for (let y = box.min.y; y <= box.max.y; y += 2.5) for (let z = -65; z <= 65; z += 2.5) points.push(x + .37, y + .21, z + .13);
  return Float32Array.from(points);
}
/** How the form changed: samples inside before (half a millimetre clear of its surface) now outside, and outside now inside. */
function changed(objects, points, before) {
  const after = formAt(objects, points);
  let lost = 0, added = 0;
  for (let i = 0; i < before.length; i++) if (Math.abs(before[i]) > .5) {
    if (before[i] < 0 && !(after[i] < 0)) lost++;
    if (before[i] > 0 && after[i] < 0) added++;
  }
  return { lost, added };
}

test('Bake SDF of a cutter with a shape beneath it, which also cuts a ball not in the bake, does nothing, and says which', async () => {
  const objects = reviewed(), bakes = bakery(objects), [cut, knob, ballShape] = ['Cut', 'Knob', 'Ball'].map(name => named(objects, name));
  const said = 'Nothing changed: Cut also cuts Ball, which is not in the bake · Select Ball too, and bake again';
  assert.equal(bakes.refusal([cut]), said, 'the cutter selected');
  assert.equal(bakes.refusal([cut, knob]), said, 'the cutter and its knob selected');
  // The Hollower, as it opens: its bakes hide the form too.
  await assert.rejects(bakes.collect([cut], true), error => {
    assert.deepEqual(panelRefused(error), { message: 'Cut also cuts Ball, which is not in this form: the Hollower\'s bakes would hide it, and the cut would close.',
      detail: 'Select Ball too, and open the Hollower again.' });
    return true;
  });
  // Mesh Master hides nothing, and takes them.
  assert.equal((await bakes.collect([cut, knob])).label, 'Cut and Knob');
  // Done as it says, it bakes, and the form is as it was.
  assert.equal(bakes.refusal([cut, ballShape]), null);
  const points = grid(objects), before = formAt(objects, points);
  const done = await bakes.bake([cut, ballShape]);
  assert.equal(done.mesh.name, 'Cut and 2 more · baked');
  assert.deepEqual(changed(objects, points, before), { lost: 0, added: 0 }, `of ${points.length / 3} samples, inside before and outside after, outside before and inside after`);
});

test('a cutter selected with one of the shapes it cuts would take the other\'s cut away: refused; the whole scene bakes', () => {
  // (The review's scene: Cut between Ball and Other, cutting both.)
  const objects = scene([ball('Ball', 0, 0, 1.25), ball('Other', 2.4, 0, 1), cutter('Cut', 1.2, 0, .5)]), bakes = bakery(objects);
  assert.equal(bakes.refusal([named(objects, 'Cut'), named(objects, 'Ball')]), 'Nothing changed: Cut also cuts Other, which is not in the bake · Select Other too, and bake again');
  assert.equal(bakes.refusal([]), null, 'nothing selected: everything shown is baked');
});

test('a cutter beneath what is baked counts as one selected: one beneath a cutter cuts all a cutter there cuts', async () => {
  // Cut, clear of Ball, with Knob beneath it (Cut bites Knob) and Hole beneath it, which cuts Ball: a cutter beneath a
  // cutter cuts what that one cuts, here everything.
  const objects = scene([ball('Ball', 0, 0, 1.25), cutter('Cut', 0, 2.6, .5), ball('Knob', 0, 2.2, .4), cutter('Hole', 1.2, 0, .5)]);
  const cut = named(objects, 'Cut');
  under(named(objects, 'Knob'), cut); under(named(objects, 'Hole'), cut);
  const bakes = bakery(objects);
  assert.equal(bakes.refusal([cut]), 'Nothing changed: Hole also cuts Ball, which is not in the bake · Select Ball too, and bake again');
  await assert.rejects(bakes.collect([cut], true), error => /^Hole also cuts Ball, which is not in this form/.test(panelRefused(error)?.message ?? ''));
});

test('a cutter beneath a shape cuts only that shape\'s branch: one whose box meets a neighbour takes nothing from it', async () => {
  // Dent, beneath Ball, bites Ball's right side, where N touches Ball; Dent's box meets N's, but it cuts only Ball's branch.
  const objects = scene([ball('Ball', 0, 0, 1.25), cutter('Dent', 1.25, 0, .5), ball('N', 2.1, 0, .9)]);
  const [ballShape, dent] = ['Ball', 'Dent'].map(name => named(objects, name));
  under(dent, ballShape);
  const bakes = bakery(objects);
  assert.equal(bakes.refusal([ballShape]), null);
  const points = grid(objects), before = formAt(objects, points);
  const done = await bakes.bake([ballShape]);
  assert.equal(done.mesh.name, 'Ball · baked');
  assert.deepEqual(changed(objects, points, before), { lost: 0, added: 0 }, `of ${points.length / 3} samples`);
});

test('an Intersect cutter takes away all that lies outside it: one hidden by a bake would give back a shape its box never meets', () => {
  // Keep, at the scene's root, keeps only what is inside it: Ball, far from it, is not in the form at all.
  const objects = scene([ball('Ball', 0, 0, 1.25), cutter('Keep', 0, 3.2, .6, 'intersect'), ball('Knob', 0, 3.2, .4)]);
  const keep = named(objects, 'Keep');
  under(named(objects, 'Knob'), keep);
  assert.equal(bakery(objects).refusal([keep]), 'Nothing changed: Keep also cuts Ball, which is not in the bake · Select Ball too, and bake again');
});

test('a hidden shape takes no part: a cut it would lose is no reason to refuse', () => {
  const objects = reviewed(), ballShape = named(objects, 'Ball');
  ballShape.userData.hidden = true; applyObjectVisibility(objects);
  assert.equal(bakery(objects).refusal([named(objects, 'Cut')]), null);
});
