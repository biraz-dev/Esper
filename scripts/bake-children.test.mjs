import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, parentOf } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery, formAt } from './bake-kit.mjs';

// Bake SDF of a shape with shapes beneath it (a ball with a knob, a bead on the knob) baked the ball alone, but hid
// what it stands for, the ball and everything beneath it: the knob's material was lost, and nothing said so (the
// review of 19 December: about 1,600 of the samples here). The Hollower's bakes did the same. A bake that hides what it
// stands for now takes a selected shape's children too, as it takes a group's: each shown one that is no cutter (those
// still cut it, as for a shape alone), and its name says what it baked. Mesh Master hides nothing, and starts from what
// Export STL writes: a selected shape alone, as before.
//
// Wrong cures tried against these tests, each failing one: the children hidden and not baked (as before); the children
// baked and each stowed with the shape (the knob left the ball in the originals); the children left live beside the
// baked shape, out of what is hidden (sliced, the knob is no longer in its piece: its cut-off half comes back, and
// blends into the other side's); Mesh Master given the children too; the Hollower not given them.
const { isObjectHidden } = await load('object-visibility');

// A ball 100 mm across with a knob beneath it in the Scene list, a bead beneath the knob and a dent cut in the ball's top
// (a cutter beneath it), all of Blend 10 mm; sliced in place, or not, by a Line through the knob, 4 mm right of the
// ball's middle.
const SIZE = 40, BLEND = 10;
function knobbedBall(sliced) {
  const ball = sphere(0, 'Ball', 1.25), knob = sphere(.1, 'Knob', .4), bead = sphere(-.2, 'Bead', .2), dent = sphere(0, 'Dent', .3);
  knob.position.y = -1.3; bead.position.y = -1.75; dent.position.y = 1.3;
  dent.userData.sdf = { ...dent.userData.sdf, operation: 'subtract', blend: 0 };
  knob.userData.parentId = ball.uuid; bead.userData.parentId = knob.uuid; dent.userData.parentId = ball.uuid;
  const objects = [ball, knob, bead, dent];
  for (const object of objects) object.updateMatrixWorld();
  let other = null;
  if (sliced) {
    const tools = page(objects);
    tools.selection.select([ball]);
    tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
    other = objects.find(object => object.name === 'Ball · other side');
    assert.ok(other, tools.reports.at(-1));
  }
  enlarged(objects, SIZE);
  for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = BLEND;
  return { objects, ball, knob, bead, dent, other };
}
// Samples 2 mm apart over the form's box (the ball, the knob and the bead hang below it), off the grid's own steps.
const GRID = (() => {
  const points = [];
  for (let x = -60; x <= 60; x += 2) for (let y = -82; y <= 56; y += 2) for (let z = -52; z <= 52; z += 2) points.push(x + .37, y + .21, z + .13);
  return Float32Array.from(points);
})();
// A baked form lies within a tenth of a millimetre or so of the form it stands for; a sample this near the surface
// before is not judged.
const MARGIN = .5;
/** How the form changed at the samples: those inside before (by the margin) now outside (`lost`), those outside before
 * now inside (`added`), out of `judged`. */
function changed(before, after) {
  let lost = 0, added = 0, judged = 0;
  for (let i = 0; i < before.length; i++) {
    if (Math.abs(before[i]) <= MARGIN) continue;
    judged++;
    if (before[i] < 0 && !(after[i] < 0)) lost++;
    if (before[i] > 0 && after[i] < 0) added++;
  }
  return { lost, added, judged };
}
// Points 1 mm inside the knob's surface, where it is clear of the ball's blend and the bead's (2 mm farther from
// each than the Blend reaches): inside any wall of 2 mm or more.
function knobSkin() {
  const centre = new THREE.Vector3(.1, -1.3, 0).multiplyScalar(SIZE), bead = new THREE.Vector3(-.2, -1.75, 0).multiplyScalar(SIZE), radius = .4 * SIZE - 1;
  const points = [];
  for (let i = 0; i < 2000; i++) {
    // (Spread evenly over the sphere: a golden-angle spiral.)
    const y = 1 - 2 * (i + .5) / 2000, ring = Math.sqrt(1 - y * y), angle = i * Math.PI * (3 - Math.sqrt(5));
    const point = new THREE.Vector3(ring * Math.cos(angle), y, ring * Math.sin(angle)).multiplyScalar(radius).add(centre);
    if (point.length() > 1.25 * SIZE + BLEND + 2 && point.distanceTo(bead) > .2 * SIZE + BLEND + 2) points.push(...point.toArray());
  }
  return Float32Array.from(points);
}

for (const sliced of [false, true]) {
  test(`Bake SDF of a shape bakes the shapes beneath it, which it hides: nothing of the form lost, nothing added (${sliced ? 'sliced through the knob' : 'no Slice'})`, async () => {
    const { objects, ball, knob, bead, dent, other } = knobbedBall(sliced), bakes = bakery(objects);
    const before = formAt(objects, GRID);
    const done = await bakes.bake([ball]);
    const { lost, added, judged } = changed(before, formAt(objects, GRID));
    assert.ok(judged > 200000, `${judged} samples judged`);
    assert.deepEqual({ lost, added }, { lost: 0, added: 0 }, `of ${judged} samples, inside before and outside after, outside before and inside after`);
    // Its name says what it baked; the cutter beneath the ball still cut it, and is hidden with it, as before.
    assert.equal(done.mesh.name, 'Ball and 2 more · baked');
    assert.ok(done.line.startsWith('Bake SDF · Ball and 2 more · baked · originals hidden in "Ball and 2 more · originals" (Undo restores) · '), done.line);
    // What it hid is as it was: the knob beneath the ball, the bead beneath the knob, the dent beneath the ball.
    assert.deepEqual([ball, knob, bead, dent].map(object => parentOf(object, objects)?.name), ['Ball and 2 more · originals', 'Ball', 'Knob', 'Ball']);
    assert.ok([ball, knob, bead, dent].every(object => isObjectHidden(object, objects)));
    if (!sliced) return;
    // The piece keeps its Slice's mark; and the other side, baked in turn, loses nothing either.
    assert.equal(done.mesh.userData.sliceId, ball.userData.sliceId);
    const now = formAt(objects, GRID), again = await bakes.bake([other]), second = changed(now, formAt(objects, GRID));
    assert.deepEqual({ lost: second.lost, added: second.added }, { lost: 0, added: 0 }, `the other side baked: of ${second.judged} samples`);
    assert.equal(again.mesh.name, 'Ball · other side and 2 more · baked', 'its copies of the knob and the bead');
  });

  test(`the Hollower's Bake SDF of a shape takes the shapes beneath it, which it hides: the knob keeps its wall, nothing added (${sliced ? 'sliced through the knob' : 'no Slice'})`, async () => {
    const { objects, ball, knob } = knobbedBall(sliced), bakes = bakery(objects), skin = knobSkin();
    const before = formAt(objects, GRID), held = formAt(objects, skin);
    assert.ok(skin.length / 3 > 50 && held.every(value => value < 0), 'the knob\'s skin lies inside the form');
    const hollow = await bakes.bake([ball], { wall: 3 });
    assert.equal(hollow.wall, 3, 'a wall of its own');
    assert.equal(formAt(objects, skin).filter(value => !(value < 0)).length, 0, `of ${skin.length / 3} points 1 mm inside the knob, those now outside`);
    assert.equal(changed(before, formAt(objects, GRID)).added, 0, 'samples outside before and inside after');
    assert.equal(hollow.mesh.name, 'Ball and 2 more · hollow');
    assert.ok(isObjectHidden(knob, objects) && parentOf(knob, objects) === ball);
  });
}

test('Mesh Master starts from what Export STL writes, a selected shape alone, and the Hollower from what its bakes hide', async () => {
  const { objects, ball } = knobbedBall(false), bakes = bakery(objects);
  const lowest = positions => positions.reduce((low, value, i) => i % 3 === 1 ? Math.min(low, value) : low, Infinity);
  // (The ball reaches 50 mm below its middle, the knob 68 mm and the bead 78 mm.)
  const master = await bakes.collect([ball]), hollower = await bakes.collect([ball], true);
  assert.ok(lowest(master.positions) > -51, `Mesh Master: the ball alone, down to ${lowest(master.positions).toFixed(1)} mm`);
  assert.ok(lowest(hollower.positions) < -77, `the Hollower: the bead too, down to ${lowest(hollower.positions).toFixed(1)} mm`);
  assert.equal(master.label, 'Ball');
  assert.equal(hollower.label, 'Ball and 2 more');
  // A shape with only a cutter beneath it: what a bake takes is the shape, as before.
  const lone = sphere(0, 'Lone', 1), bite = sphere(.5, 'Bite', .3);
  bite.userData.sdf = { ...bite.userData.sdf, operation: 'subtract' }; bite.userData.parentId = lone.uuid;
  const subject = bakery([lone, bite]).subject([lone]);
  assert.deepEqual([subject.chosen.map(mesh => mesh.name), subject.label], [['Lone'], 'Lone']);
});

// What is beneath the baked shape besides shapes and cutters (the review of 19 December, again): a group, a group set
// to cut, a Field, a Symmetry. Its shapes are baked as any shapes beneath it; the group or modifier itself is not
// taken, and a cutter in it, which does not add to the form, is never named as baked; all of it is hidden with the
// shape. Wrong cure tried, failing each: groups and modifiers beneath taken as well (Export STL then writes all they
// hold, a cutter too, which the line named as baked: "Ball and 3 more").
const { createLocatorGeometry } = await load('locator');
const ballAt = (name, x, y, radius, sdf = {}) => { const mesh = sphere(x, name, radius); mesh.position.y = y; Object.assign(mesh.userData.sdf, sdf); return mesh; };
const holder = (name, userData) => {
  const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { shading: 'white', parentId: null, ...userData }; mesh.name = name; return mesh;
};
const beneath = (child, parent) => { child.userData.parentId = parent.uuid; return child; };
const hard = { operation: 'subtract', blend: 0 };
for (const [label, made, baked] of [
  // G holds two knobs and a hole cut in one of them (its scope is G).
  ['a group of knobs with a cutter of its own', ball => {
    const g = beneath(holder('G', { kind: 'null' }), ball);
    return [g, beneath(ballAt('K1', .6, -1.2, .4), g), beneath(ballAt('K2', -.6, -1.2, .4), g), beneath(ballAt('Hole', .6, -1.55, .2, hard), g)];
  }, 'Ball and 2 more'],
  // A group set to cut, beneath the ball, taking two bites from its top.
  ['a group set to cut', ball => {
    const bite = beneath(holder('Bite', { kind: 'null', sdf: { operation: 'subtract', blend: 0 } }), ball);
    return [bite, beneath(ballAt('P', .9, .9, .4), bite), beneath(ballAt('Q', -.9, .9, .4), bite)];
  }, 'Ball'],
  // A Field beneath the ball (bending it and all beneath it) holds a nub with a notch cut in it.
  ['a Field holding a nub with its own cut', ball => {
    const field = beneath(holder('Field 1', { kind: 'field', fieldTargets: null, field: { radius: 1.5, strength: 1, translation: [.3, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }), ball);
    field.position.y = -1.3; field.updateMatrixWorld();
    return [field, beneath(ballAt('Nub', .1, -1.3, .4), field), beneath(ballAt('Notch', .1, -1.65, .15, hard), field)];
  }, 'Ball and Nub'],
  // A Symmetry beneath the ball holds a hole, or a knob.
  ['a Symmetry holding a hole', ball => {
    const mirror = beneath(holder('Sym', { kind: 'symmetry', symmetrySize: 1 }), ball);
    return [mirror, beneath(ballAt('Hole', 1.3, -.2, .3, hard), mirror)];
  }, 'Ball'],
  ['a Symmetry holding a knob', ball => {
    const mirror = beneath(holder('Sym', { kind: 'symmetry', symmetrySize: 1 }), ball);
    return [mirror, beneath(ballAt('Knob', 1.9, -.2, .4), mirror)];
  }, 'Ball and Knob'],
]) test(`Bake SDF of a shape with ${label} beneath it names what it baked, and hides it all`, async () => {
  const ball = ballAt('Ball', 0, 0, 1.25), objects = [ball, ...made(ball)];
  for (const object of objects) object.updateMatrixWorld();
  enlarged(objects, SIZE);
  for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = BLEND;
  const done = await bakery(objects).bake([ball]);
  assert.ok(done.line.startsWith(`Bake SDF · ${baked} · baked · originals hidden in "${baked} · originals" (Undo restores) · `), done.line);
  assert.equal(objects.filter(object => isObjectHidden(object, objects)).map(object => object.name).join(', '),
    [...objects.filter(object => object !== done.mesh && object !== done.group).map(object => object.name), `${baked} · originals`].join(', '));
  assert.equal(parentOf(ball, objects), done.group);
});
