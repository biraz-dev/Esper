import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { field, group, lattice, page, sphere } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery, formAt } from './bake-kit.mjs';

// A bake must never take a cut away from a shape it leaves out (the review of 19 December). Bake SDF hides what it
// stands for, the cutters there with it, and a hidden cutter cuts nothing. A cutter selected with a knob beneath it was
// baked with the knob and hidden, and the hole it made in a ball not selected closed without a word (3.65% more in the
// file); selecting the cutter and its knob together did the same before. Such a bake now does nothing, and says which:
// the Bake SDF command at once, the Hollower as it opens (its bakes hide the form too). Mesh Master hides nothing.
// A cutter cuts a shape there as a cut's reach is judged: by its scope (one beneath a shape cuts only that shape's
// branch), then as far as the Blend the cut is made with, the larger of its own and the Blend of the shapes it cuts
// (sdf.ts sdfCutReach): two balls exactly, other shapes by boxes, said then as "may also cut"; one that keeps only what
// is inside it (Intersect) by its scope; a cutter or a shape that a mirror, an array, a Field or a Lattice moves by the
// cut's reach where it stands, said as "may" (a mirror copies the finished mesh, cut where its original stands; a bend
// grows the box). A hidden shape counts as a shown one (shown again, it would be found with its cut gone), but not one
// in a bake's hidden originals, a copy put by.
//
// Wrong cures tried, each failing a test: no such refusal (as before); only the selected cutters judged, not those
// beneath what is baked; boxes alone, not the cutter's scope; an Intersect cutter judged by its box; the Hollower not
// asked; a cut's reach by the cutter's own Blend alone; the Blend folded over all the scene, not the form it cuts; no
// room for the fillets of the shape cut; boxes alone, two balls not told exactly; every cut said as fact, or as fact
// though a cutter that stays may cut there too; a hidden shape, or one isolated out of view, not counted; a bake's
// hidden originals counted; the shapes summed up as the cutters are; a cutter a mirror moves judged by its scope alone,
// as before the review of track P (21 December), or not counted, or by its box not grown by a bend; the shapes of a
// cutting group not counted as cutters.
const { applyObjectVisibility, isolateSelection, showObjects } = await load('object-visibility');
const { panelRefused } = await load('panel-refusal');
const { createLocatorGeometry } = await load('locator');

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
    assert.deepEqual(panelRefused(error), { message: 'Cut also cuts Ball, which is not in this form: the Hollower\'s bakes would hide Cut, and the cut would close.',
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


// Shapes in millimetres as they stand: `kind` a shape's kind, `sdf` its settings.
const made = (name, kind, x, y, sdf) => { const mesh = sphere(0, name, 1); mesh.userData.kind = kind; mesh.userData.sdf = sdf; return at(mesh, x, y); };
/** How many of `points` changed side, inside to outside or outside to inside (nothing allowed for noise). */
function flipped(objects, points, before) {
  const after = formAt(objects, points);
  let count = 0;
  for (let i = 0; i < before.length; i++) if (before[i] < 0 !== after[i] < 0) count++;
  return count;
}
/** Samples `step` apart over a box from `low` to `high`, off the grid's own steps. */
function samples(low, high, step) {
  const points = [];
  for (let x = low[0]; x <= high[0]; x += step) for (let y = low[1]; y <= high[1]; y += step) for (let z = low[2]; z <= high[2]; z += step) points.push(x + .013, y + .021, z + .017);
  return Float32Array.from(points);
}

// The review's scene: Ball (100 mm across) and Cut (a Subtract ball 50 mm across, Blend 0) cutting its right side are
// selected; Other (80 mm across) stands to the right, its surface `gap` mm clear of Cut's; Ball and Other of Blend
// `blend`. Far (Blend 10) stands well away, in a form of its own. `more`: other shapes, at 1/40 of their size.
function reaching(blend, gap, more = []) {
  const objects = scene([ball('Ball', 0, 0, 1.25), cutter('Cut', 1.25, 0, .625), ball('Other', (115 + gap) / 40, 0, 1), ball('Far', 0, 8, 1), ...more]);
  for (const name of ['Ball', 'Other']) named(objects, name).userData.sdf.blend = blend;
  return objects;
}
const baking = objects => ['Ball', 'Cut'].map(name => named(objects, name));

test('a cut reaches as far as the Blend it is made with: a cutter of Blend 0 among shapes of Blend 10 mm bites a neighbour 8 mm clear of it', async () => {
  // The mesher cuts with the larger of the cutter's Blend and the Blend its group folds, the largest of the shapes in
  // the form it cuts (rust/src/sdf.rs scoped_group); Far, in a form of its own, takes no part in that.
  const refused = [];
  for (const blend of [10, 4, 0]) for (const gap of [.5, 2, 5, 8]) {
    const objects = reaching(blend, gap), said = bakery(objects).refusal(baking(objects));
    if (said === null) continue;
    refused.push(`${blend}/${gap}`);
    assert.equal(said, 'Nothing changed: Cut also cuts Other, which is not in the bake · Select Other too, and bake again', `Blend ${blend}, ${gap} mm clear`);
  }
  assert.equal(refused.join(' '), '10/0.5 10/2 10/5 10/8 4/0.5 4/2', 'refused (Blend / mm clear)');
  // With Cap, a cutter not baked, biting Other where Cut reaches it, what Cut cuts there may be cut still: said so.
  const capped = reaching(10, .5, [cutter('Cap', 2, 0, .25)]);
  assert.equal(bakery(capped).refusal(baking(capped)), 'Nothing changed: Cut may also cut Other, which is not in the bake · Select Other too, and bake again');
  // What the bake would do (the kit's bake goes ahead), on samples half a millimetre apart between Cut and Other: at
  // Blend 10, 5 mm clear, part of Other's bite comes back; at Blend 4, 5 mm clear, the cut reaches 1 mm short of Other,
  // and nothing changes there.
  const points = samples([75, -20, -20], [100, 20, 20], .5);
  for (const [blend, gives] of [[10, true], [4, false]]) {
    const objects = reaching(blend, 5), before = formAt(objects, points);
    await bakery(objects).bake(baking(objects));
    const count = flipped(objects, points, before);
    assert.equal(count > 0, gives, `Blend ${blend}, 5 mm clear: ${count} of ${points.length / 3} samples changed`);
  }
});

test('boxes that meet where two balls do not: two balls are judged exactly, and the bake goes ahead with nothing changed', async () => {
  // The review's scene, Blend 0 everywhere: Cut (a Subtract ball 30 mm across) at (40, 40) mm cuts Ball (100 mm across);
  // Other (80 mm across) at (95, 0). Their boxes meet at a corner; the balls are 13 mm apart.
  const objects = scene([ball('Ball', 0, 0, 1.25), cutter('Cut', 1, 1, .375), ball('Other', 2.375, 0, 1)]);
  for (const object of objects) object.userData.sdf.blend = 0;
  const chosen = baking(objects);
  assert.equal(bakery(objects).refusal(chosen), null);
  const points = grid(objects), before = formAt(objects, points);
  await bakery(objects).bake(chosen);
  assert.deepEqual(changed(objects, points, before), { lost: 0, added: 0 }, `of ${points.length / 3} samples`);
});

// A base 200 mm wide and 20 mm thick (its top at 10 mm) with Knob, a ball 16 mm across, standing on it; Shave, a
// Subtract box 20 mm across of Blend 0, sunk 2 mm into the base's top, its box 0.5 mm farther from Knob's than the
// Blend of 10 mm the two shapes have. Base and Shave are selected.
function shaving() {
  const base = made('Base', 'sdf-cube', 0, 0, { blend: 10, operation: 'union', width: 200, height: 20, depth: 200 });
  const knob = made('Knob', 'sdf-sphere', 0, 18, { blend: 10, operation: 'union', radius: 8 });
  const shave = made('Shave', 'sdf-cube', 28.5, 18, { blend: 0, operation: 'subtract', width: 20, height: 20, depth: 20 });
  const objects = [base, knob, shave];
  applyObjectVisibility(objects);
  return { objects, chosen: [base, shave] };
}

test('a cut told only by boxes is said as one that may cut: Shave reaches the fillet between Base and Knob, though not Knob itself', async () => {
  // Shave cuts with Blend 10 (its group's), which reaches 10 mm past it; the fillet where Knob meets Base lies within
  // 10 mm of Knob. Boxes cannot say whether they meet, so the words do not say it as fact.
  const { objects, chosen } = shaving(), bakes = bakery(objects);
  assert.equal(bakes.refusal(chosen), 'Nothing changed: Shave may also cut Knob, which is not in the bake · Select Knob too, and bake again');
  await assert.rejects(bakes.collect(chosen, true), error => {
    assert.deepEqual(panelRefused(error), { message: 'Shave may also cut Knob, which is not in this form: the Hollower\'s bakes would hide Shave, and any cut there would close.',
      detail: 'Select Knob too, and open the Hollower again.' });
    return true;
  });
  // And it does: with Shave cutting Base alone, in a group with it (the form as the bake would leave it, without the
  // bake's own noise), the fillet facing Shave changes, on samples a quarter of a millimetre apart outside Shave's box.
  const points = samples([8, 10, -10], [18.4, 20, 10], .25), before = formAt(objects, points);
  const kept = group('Kept', chosen), count = flipped([...objects, kept], points, before);
  assert.ok(count > 0, `${count} of ${points.length / 3} samples changed`);
});

test('a hidden shape counts as a shown one: shown again, it would be found with its cut gone', async () => {
  // The review's scene with Ball hidden by its owner, and Cut selected; the Hollower the same.
  const objects = reviewed(), ballShape = named(objects, 'Ball'), cut = named(objects, 'Cut');
  ballShape.userData.hidden = true; applyObjectVisibility(objects);
  const bakes = bakery(objects);
  assert.equal(bakes.refusal([cut]), 'Nothing changed: Cut also cuts Ball, which is hidden · Show Ball and select it too, and bake again');
  await assert.rejects(bakes.collect([cut], true), error => {
    assert.deepEqual(panelRefused(error), { message: 'Cut also cuts Ball, which is hidden: the Hollower\'s bakes would hide Cut, and the cut would close.',
      detail: 'Show Ball and select it too, and open the Hollower again.' });
    return true;
  });
  // With nothing selected everything shown is baked: showing Ball is enough.
  assert.equal(bakes.refusal([]), 'Nothing changed: Cut also cuts Ball, which is hidden · Show Ball, and bake again');
  // A shape isolated out of view counts too, beside one only left out.
  const more = scene([ball('Ball', 0, 0, 1.25), cutter('Cut', 1.2, 0, .5), ball('Other', 2.4, 0, 1), cutter('Nick', -1.2, 0, .5), ball('Left', -2.4, 0, 1)]);
  named(more, 'Other').userData.isolatedOut = true; applyObjectVisibility(more);
  assert.equal(bakery(more).refusal(['Ball', 'Cut', 'Nick'].map(name => named(more, name))),
    'Nothing changed: Cut and Nick also cut Left, which is not in the bake, and Other, which is isolated out of view · Show Other and select it and Left too, and bake again');
});

test('a shape in a bake\'s hidden originals takes no part: a copy put by, from which no cut is taken', async () => {
  // Ball and Cut baked (their originals put by, hidden); Hole, which cuts where the original Ball stands, baked next
  // with the baked ball.
  const objects = scene([ball('Ball', 0, 0, 1.25), cutter('Cut', 1.2, 0, .5), cutter('Hole', -1.2, 0, .5)]);
  const first = await bakery(objects).bake(baking(objects));
  assert.equal(first.group.userData.bakeOriginals === true && first.group.userData.hidden === true, true, 'the originals put by');
  assert.equal(bakery(objects).refusal([named(objects, 'Hole'), first.mesh]), null);
});

test('every shape left out is named, and the cutters summed up', () => {
  // The review's scene: Ball and three cutters selected, each cutting a shape left out.
  const objects = scene([ball('Ball', 0, 0, 1.25), cutter('Cut', 1.2, 0, .5), cutter('Nick', -1.2, 0, .5), cutter('Notch', 0, 1.2, .4),
    ball('Other', 2.4, 0, 1), ball('Left', -2.4, 0, 1), ball('Top', 0, 2.4, .9)]);
  assert.equal(bakery(objects).refusal(['Ball', 'Cut', 'Nick', 'Notch'].map(name => named(objects, name))),
    'Nothing changed: Cut and 2 more also cut Other, Left and Top, which are not in the bake · Select them too, and bake again');
  // In the scene's order, as the Scene list shows them side by side: Cut cuts Arm, and Nick Wing, made before Arm.
  // (Wrong cures tried: cutter by cutter, as found; by name.)
  const turned = scene([ball('Ball', 0, 0, 1.25), cutter('Cut', 1.2, 0, .5), cutter('Nick', -1.2, 0, .5), ball('Wing', -2.4, 0, 1), ball('Arm', 2.4, 0, 1)]);
  assert.equal(bakery(turned).refusal(['Ball', 'Cut', 'Nick'].map(name => named(turned, name))),
    'Nothing changed: Cut and Nick also cut Wing and Arm, which are not in the bake · Select them too, and bake again');
});

test('the shapes and the cutters are named as the Scene list shows them: each beneath its parent, depth first', () => {
  // The fourth round's check: X and Cut at the root, then G holding A and C, with B at the root between A and C in the
  // scene's own list; Cut, a Subtract at the root, overlaps A, B and C. The Scene list shows X, Cut, G, A, C, B, and the
  // refusal named them A, B and C, as the scene's own list holds them. (Wrong cures tried, each failing here: the
  // scene's own order, as before; breadth first; each root's branch together, in the scene's own order; the shapes in
  // the Scene list's order and the cutters not.)
  const x = sphere(-3, 'X', .5), a = sphere(0, 'A', .5), b = sphere(.4, 'B', .5), c = sphere(.8, 'C', .5), cut = sphere(.4, 'Cut', .6);
  cut.userData.sdf = { ...cut.userData.sdf, operation: 'subtract', blend: 0 };
  const objects = [x, cut, group('G', [a, c]), a, b, c];
  applyObjectVisibility(objects);
  assert.equal(bakery(objects).refusal([x, cut]), 'Nothing changed: Cut also cuts A, C and B, which are not in the bake · Select them too, and bake again');
  // Depth first, a group within a group: G holds H, then C; H holds A. The Scene list shows X, Cut, G, H, A, C, B.
  const [x2, a2, b2, c2, cut2] = [sphere(-3, 'X', .5), sphere(0, 'A', .5), sphere(.4, 'B', .5), sphere(.8, 'C', .5), sphere(.4, 'Cut', .6)];
  cut2.userData.sdf = { ...cut2.userData.sdf, operation: 'subtract', blend: 0 };
  const h = group('H', [a2]), g = group('G', [h, c2]), deeper = [x2, cut2, g, h, c2, a2, b2];
  applyObjectVisibility(deeper);
  assert.equal(bakery(deeper).refusal([x2, cut2]), 'Nothing changed: Cut also cuts A, C and B, which are not in the bake · Select them too, and bake again');
  // The cutters too: Hole, beneath Cut in the Scene list (so it cuts all Cut cuts), stands before Cut in the scene's own
  // list. Cut bites Other, and Hole Wing.
  const holed = scene([ball('Ball', 0, 0, 1.25), cutter('Hole', -1.2, 0, .5), cutter('Cut', 1.2, 0, .5), ball('Other', 2.4, 0, 1), ball('Wing', -2.4, 0, 1)]);
  under(named(holed, 'Hole'), named(holed, 'Cut'));
  assert.equal(bakery(holed).refusal(['Ball', 'Cut'].map(name => named(holed, name))),
    'Nothing changed: Cut and Hole also cut Other and Wing, which are not in the bake · Select them too, and bake again');
});

// A cutter or a shape that a mirror, an array, a Field or a Lattice moves is judged by the cut's reach, never as fact,
// as the Hollower judges it (below): a Symmetry or a Radial copies each shape's finished mesh, cut where its original
// stands (modifiers.ts), and a bent shape is judged by its box grown as far as it can be moved (sdf.ts sdfCutReach).
// Judged by scope alone, as before, Bake SDF of Ball and Cut, held in a Symmetry with Other, refused for Other, which
// Cut's cut never reaches: baked through the page's own Bake SDF, not one sample about Other changes side (none of the
// 33,458 inside it, sampled 2 mm apart, 21 December); and a shape far off, moved so and hidden, stopped the bake wherever
// it was (the review of track P: Pot 300 mm off, none of whose samples change side either). Within reach it is still
// refused. The shapes of a cutting group are cutters as the others: P, in Bite, bites Other, whose bite fills
// when Ball and Bite are baked (740 samples). Wrong cures, each failing here: scope alone, as before (Ball and Cut
// refused, and Pot far off); such a cutter or shape not counted (Pot within reach in a hidden Symmetry group baked, its
// bite lost); judged by its box, not grown by its bend (Pot bent 30 mm into Dent's reach baked, its bite lost). The
// Hollower's stop for a cutter in its form is Bake SDF's own (its bakes hide the form: bakeSubject), and judges so too.
test('Bake SDF judges a cutter or a shape that a mirror, an array, a Field or a Lattice moves by the cut\'s reach, and the shapes of a cutting group as cutters', async () => {
  // A Symmetry holds Ball, Cut and Other: Cut bites Ball's right side, which the mirror copies, bitten, to the left,
  // where Other stands; Cut itself is far from Other.
  const mirror = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial());
  mirror.userData = { kind: 'symmetry', symmetrySize: 1, shading: 'white', parentId: null }; mirror.name = 'Mirror';
  const mirrored = [made('Ball', 'sdf-sphere', 70, 0, { blend: 10, operation: 'union', radius: 50 }), made('Other', 'sdf-sphere', -70, 0, { blend: 10, operation: 'union', radius: 40 }),
    made('Cut', 'sdf-sphere', 115, 0, { blend: 0, operation: 'subtract', radius: 20 })];
  for (const mesh of mirrored) under(mesh, mirror);
  const objects = [mirror, ...mirrored];
  applyObjectVisibility(objects);
  const bakes = bakery(objects);
  assert.equal(bakes.refusal(baking(objects)), null);
  // Baked: nothing about Other changes side, sampled where it stands, what the bake made hidden for it (Ball and Cut's
  // form, written as Export STL writes it).
  const points = samples([-125, -55, -55], [-15, 55, 55], 2), before = formAt(objects, points), was = new Set(objects);
  assert.ok(before.filter(value => value < 0).length > 30_000, 'Other sampled');
  await bakes.bake(baking(objects));
  for (const product of objects.filter(object => !was.has(object))) product.userData.hidden = true;
  applyObjectVisibility(objects);
  assert.equal(flipped(objects, points, before), 0, `of ${points.length / 3} samples about Other`);
  // Hidden shapes moved so, as the review of track P had them: Ball, 100 mm across; Dent, a Subtract ball 24 mm across
  // at x 52 at the scene's root, biting Ball's right side; Pot, 30 mm across, at x 300 or as given (at 1/40 of its
  // size); Blend 0 everywhere; Ball and Dent baked.
  const locator = (kind, name, x, members) => {
    const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial());
    mesh.userData = { kind, shading: 'white', parentId: null, symmetrySize: .5, ...(kind === 'radial' ? { radial: { count: 8, radius: 50 } } : {}) };
    mesh.name = name; at(mesh, x, 0);
    for (const member of members) under(member, mesh);
    return mesh;
  };
  const pot = (x = 7.5) => ball('Pot', x, 0, .375);
  const bent = (mesh, lift = [0, .3, 0]) => { const bend = at(field(null, mesh), mesh.position.x, 0); bend.userData.field.translation = lift; return bend; };
  const placed = (more, hidden) => {
    const shapes = [ball('Ball', 0, 0, 1.25), cutter('Dent', 1.3, 0, .3)];
    shapes.push(...more(shapes));
    enlarged(shapes, 40);
    for (const object of shapes) if (object.userData.sdf) object.userData.sdf.blend = 0;
    named(shapes, hidden).userData.hidden = true;
    applyObjectVisibility(shapes);
    return shapes;
  };
  const moved = (more, hidden) => { const shapes = placed(more, hidden); return bakery(shapes).refusal(['Ball', 'Dent'].map(name => named(shapes, name))); };
  const mirroredPot = (x, from) => () => { const shape = pot(x); return [locator('symmetry', 'Mirror', from, [shape]), shape]; };
  const refused = 'Nothing changed: Dent may also cut Pot, which is hidden · Show Pot and select it too, and bake again';
  const said = [
    ['far: Pot in a Symmetry group, the group hidden', moved(mirroredPot(7.75, 7.5), 'Mirror'), null],
    ['far: Pot in a Radial group, the group hidden', moved(() => { const shape = pot(7.75); return [locator('radial', 'Ring', 7.5, [shape]), shape]; }, 'Ring'), null],
    ['far: Pot bent by a Field beneath it, hidden', moved(() => { const shape = pot(); return [shape, bent(shape)]; }, 'Pot'), null],
    ['far: Pot bent by a Lattice beneath it, hidden', moved(() => { const shape = pot(); return [shape, at(lattice(null, shape, [0, .1, 0]), 7.5, 0)]; }, 'Pot'), null],
    ['far: Dent bent by a Field beneath it, Pot hidden', moved(shapes => [pot(), bent(named(shapes, 'Dent'))], 'Pot'), null],
    ['near: Pot at x 76 in a Symmetry group at x 60, the group hidden', moved(mirroredPot(1.9, 1.5), 'Mirror'), refused],
    ['near: Pot at x 100 bent 30 mm towards Dent by a Field beneath it, hidden', moved(() => { const shape = pot(2.5); return [shape, bent(shape, [-.75, 0, 0])]; }, 'Pot'), refused],
  ].filter(([, got, wanted]) => got !== wanted).map(([name, got]) => `${name}: ${got}`);
  assert.equal(said.length, 0, said.join('\n'));
  // The Hollower on Ball and Dent judges Dent so too, by the same rule: its bakes hide its form, Dent with it.
  const hollowed = shapes => bakery(shapes).collect(['Ball', 'Dent'].map(name => named(shapes, name)), true)
    .then(() => 'opened', error => panelRefused(error)?.message ?? `failed: ${error.message}`);
  assert.equal(await hollowed(placed(mirroredPot(7.75, 7.5), 'Mirror')), 'opened', 'the Hollower, Pot far off');
  assert.match(await hollowed(placed(mirroredPot(1.9, 1.5), 'Mirror')), /^Dent may also cut Pot, which is hidden: the Hollower's bakes would hide Dent/);
  // Bite, a null set to Subtract, holds P, which cuts Ball and Other: Ball and Bite selected.
  const bite = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial());
  bite.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'subtract', blend: 0 } }; bite.name = 'Bite';
  const grouped = scene([ball('Ball', 0, 0, 1.25), ball('Other', 2.4, 0, 1), bite, under(ball('P', 1.2, 0, .5), bite)]);
  assert.equal(bakery(grouped).refusal([named(grouped, 'Ball'), bite]), 'Nothing changed: P may also cut Other, which is not in the bake · Select Other too, and bake again');
});

// The fourth round's check of the refusal: seven wrong cures that every test above let through. Each test below fails
// on one or more of them (named in its comment): the cut's Blend taken from the cutter and the shape it reaches alone,
// not the largest of the form it cuts; room for that shape's own fillets alone, not the form's; a ball scaled unevenly
// taken as a ball as wide as it is along x; two balls told exactly though the shape is in a Shell or has a wall of its
// own; a cutter that stays and keeps only what is inside it counted only where its box meets the shape's; a copy put by
// only where the shape or its parent is a bake's hidden originals; hidden cutters counted as cutting.
/** `objects` as the page shows them (each shape's eye, and what its group's hides). */
const shown = objects => { applyObjectVisibility(objects); return objects; };
/** A shape of `made`, scaled unevenly along its own axes by `scale`. */
const stretched = (mesh, scale) => { mesh.scale.set(...scale); mesh.updateMatrixWorld(); return mesh; };

test('a cut takes the largest Blend of the form it cuts, and room for that form\'s fillets, though the cutter and the shape it reaches are of Blend 0', () => {
  // The scene of Shave above, Knob of Blend 0: Base (Blend 10 mm) still makes the fillet where they meet one of 10 mm,
  // and Shave cuts with the form's Blend, 10 mm. With the cut's Blend taken from Shave and Knob alone, or room for
  // Knob's own fillets alone (two wrong cures, each failing here), the cut ended 0.5 mm short of Knob's box and the bake
  // went ahead.
  const { objects, chosen } = shaving();
  named(objects, 'Knob').userData.sdf.blend = 0;
  assert.equal(bakery(objects).refusal(chosen), 'Nothing changed: Shave may also cut Knob, which is not in the bake · Select Knob too, and bake again');
  // And it does: with Shave cutting Base alone (the form as the bake would leave it), the fillet facing Shave changes.
  const points = samples([8, 10, -10], [18.4, 20, 10], .25), before = formAt(objects, points);
  const count = flipped([...objects, group('Kept', chosen)], points, before);
  assert.ok(count > 0, `${count} of ${points.length / 3} samples changed`);
});

test('a ball scaled unevenly is judged by its box, never as a ball as wide as one of its sizes', async () => {
  // Millimetres as they stand, Blend 0 everywhere; Ball, 40 mm across and 100 mm off, is baked with the cutter. Taken as
  // a ball as wide as it is along x (a wrong cure, failing each case here), an egg's top bitten by a cutter was out of
  // reach and the bake went ahead, the bite closing; so was a ball under a tall cutter; and a flattened ball was said as
  // fact to be cut by a cutter clear of it. (The check's own search found both: its seed 1109, a bake that went ahead
  // and changed a shape left out; 1880 and 1915, a cut said as fact where nothing changed.)
  const solid = (name, x, y, radius, scale = [1, 1, 1]) => stretched(made(name, 'sdf-sphere', x, y, { blend: 0, operation: 'union', radius }), scale);
  const cut = (name, x, y, radius, scale = [1, 1, 1]) => stretched(made(name, 'sdf-sphere', x, y, { blend: 0, operation: 'subtract', radius }), scale);
  // Egg, 40 mm across and 80 mm tall: Nick, a ball 20 mm across, bites its top 5 mm deep.
  const egg = shown([solid('Ball', 100, 0, 20), solid('Egg', 0, 0, 20, [1, 2, 1]), cut('Nick', 0, 45, 10)]);
  // Tall, a cutter 20 mm across and 60 mm tall, bites the top of Round, a ball 40 mm across, 5 mm deep.
  const tall = shown([solid('Ball', 100, 0, 20), solid('Round', 0, 0, 20), cut('Tall', 0, 45, 10, [1, 3, 1])]);
  // Flat, 80 mm wide and 40 mm tall: Nick, 5 mm clear of its top, takes nothing from it.
  const flat = shown([solid('Ball', 100, 0, 20), solid('Flat', 0, 0, 20, [2, 1, 1]), cut('Nick', 0, 35, 10)]);
  const wrong = [[egg, 'Nick', 'Egg'], [tall, 'Tall', 'Round'], [flat, 'Nick', null]].flatMap(([objects, cutterName, cut]) => {
    const said = bakery(objects).refusal(['Ball', cutterName].map(name => named(objects, name)));
    return said === (cut && `Nothing changed: ${cutterName} may also cut ${cut}, which is not in the bake · Select ${cut} too, and bake again`) ? [] : [`${objects[1].name}: ${said}`];
  });
  assert.equal(wrong.length, 0, wrong.join('\n'));
  // As each would go: Egg's bite closes; nothing of Flat changes.
  for (const [objects, name, gives] of [[egg, 'Egg', true], [flat, 'Flat', false]]) {
    const points = samples([-45, 15, -15], [45, 46, 15], 1), before = formAt(objects, points);
    await bakery(objects).bake(['Ball', 'Nick'].map(name => named(objects, name)));
    const count = flipped(objects, points, before);
    assert.equal(count > 0, gives, `${name}: ${count} of ${points.length / 3} samples changed`);
  }
});

test('a ball in a Shell, or with a wall of its own, is judged by its box: a cutter in its hollow is said as one that may cut it', async () => {
  // Hollow, 100 mm across, walled 5 mm by a Shell group or by a wall of its own; Core, a Subtract ball 30 mm across, in
  // its hollow; Ball, 40 mm across and 150 mm off, baked with Core. Told exactly as a solid ball (a wrong cure, failing
  // both cases), Core was said as fact to cut Hollow, and nothing of it changes (as in the check's search, seed 364).
  const wrong = [];
  for (const how of ['a Shell group', 'a wall of its own']) {
    const hollow = made('Hollow', 'sdf-sphere', 0, 0, { blend: 0, operation: 'union', radius: 50, ...(how === 'a wall of its own' ? { wall: 5 } : {}) });
    const shell = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial());
    shell.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'shell', wall: 5, blend: 0 } }; shell.name = 'Shell';
    const objects = shown([...(how === 'a Shell group' ? [shell, under(hollow, shell)] : [hollow]), made('Core', 'sdf-sphere', 0, 0, { blend: 0, operation: 'subtract', radius: 15 }),
      made('Ball', 'sdf-sphere', 150, 0, { blend: 0, operation: 'union', radius: 20 })]);
    const chosen = ['Ball', 'Core'].map(name => named(objects, name));
    const said = bakery(objects).refusal(chosen);
    if (said !== 'Nothing changed: Core may also cut Hollow, which is not in the bake · Select Hollow too, and bake again') wrong.push(`${how}: ${said}`);
    const points = samples([-55, -55, -55], [55, 55, 55], 2.5), before = formAt(objects, points);
    await bakery(objects).bake(chosen);
    const count = flipped(objects, points, before);
    if (count) wrong.push(`${how}: as it would go, ${count} of ${points.length / 3} samples of Hollow changed`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('a cutter that stays and keeps only what is inside it may have taken away already what a cut takes, though its box is far from the shape', () => {
  // Keep, an Intersect ball 60 mm across at the scene's root, holds Core; Ball, outside Keep, is taken away whole by it.
  // Nick's bite in Ball, baked away with Core, may change nothing: not said as fact (with Keep counted only where its
  // box meets Ball's, a wrong cure, it was).
  const objects = shown([made('Ball', 'sdf-sphere', 0, 0, { blend: 0, operation: 'union', radius: 20 }), made('Nick', 'sdf-sphere', 20, 0, { blend: 0, operation: 'subtract', radius: 10 }),
    made('Keep', 'sdf-sphere', 200, 0, { blend: 0, operation: 'intersect', radius: 30 }), made('Core', 'sdf-sphere', 200, 0, { blend: 0, operation: 'union', radius: 10 })]);
  assert.equal(bakery(objects).refusal(['Core', 'Nick'].map(name => named(objects, name))), 'Nothing changed: Nick may also cut Ball, which is not in the bake · Select Ball too, and bake again');
});

test('a shape in a bake\'s hidden originals takes no part at any depth: one in a group there is a copy put by too', async () => {
  // The scene of the test above with Ball in a group, G: G and Cut baked, Ball stands two steps down in their originals.
  // Hole, which cuts where Ball stands, baked next with the baked form (with a copy put by only where the shape or its
  // parent is the originals, a wrong cure, refused for Ball).
  const objects = scene([ball('Ball', 0, 0, 1.25), cutter('Cut', 1.2, 0, .5), cutter('Hole', -1.2, 0, .5)]), ballShape = named(objects, 'Ball');
  const g = group('G', [ballShape]);
  objects.unshift(g); applyObjectVisibility(objects);
  const first = await bakery(objects).bake([g, named(objects, 'Cut')]);
  assert.deepEqual([ballShape.userData.parentId === g.uuid, g.userData.parentId === first.group.uuid, first.group.userData.bakeOriginals === true && first.group.userData.hidden === true],
    [true, true, true], 'Ball in G, in the bake\'s hidden originals');
  assert.equal(bakery(objects).refusal([named(objects, 'Hole'), first.mesh]), null);
});

test('a hidden cutter cuts nothing: hidden with a bake it takes no cut away, and it makes no cut it might have taken uncertain', () => {
  // Cut, selected with Ball, is clear of Other; Nick, beneath Cut (so it cuts all Cut cuts) and hidden by its owner,
  // would bite Other were it shown. Counted as cutting (a wrong cure, failing both cases here), the bake was refused.
  const objects = scene([ball('Ball', 0, 0, 1.25), ball('Other', 2.4, 0, 1), cutter('Cut', 0, 2.6, .5), cutter('Nick', 1.2, 0, .5)]), cut = named(objects, 'Cut');
  under(named(objects, 'Nick'), cut).userData.hidden = true; applyObjectVisibility(objects);
  const taken = bakery(objects).refusal([named(objects, 'Ball'), cut]);
  // The review's scene, Cut biting Other, with Cap (a cutter that stays, biting Other where Cut does) hidden by its
  // owner: the cut is said as fact, as with no Cap (counted as cutting, Cap made it uncertain).
  const capped = reaching(10, .5, [cutter('Cap', 2, 0, .25)]);
  named(capped, 'Cap').userData.hidden = true; applyObjectVisibility(capped);
  const fact = bakery(capped).refusal(baking(capped));
  const wrong = [taken === null ? '' : `Nick hidden: ${taken}`,
    fact === 'Nothing changed: Cut also cuts Other, which is not in the bake · Select Other too, and bake again' ? '' : `Cap hidden: ${fact}`].filter(Boolean);
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// The Hollower's bakes hide, with its form, a cutter at the scene's root that cuts nothing else on show (main-bake.ts
// panelOwn): left cutting, it would cut the baked wall again. One that cuts a shape on show too stays, for it. A shape
// hidden by its owner, or isolated out of view, was not counted: Dent, biting Ball and Pot with Pot hidden, was hidden
// with Ball's originals, and shown again Pot had lost its bite, with nothing said (the review of item E, 20 December;
// so on main too, with no Cage in the scene). Now the Hollower stops as it opens and says which, as it does for a
// cutter in its form and as Bake SDF does ("Stop and say", the owner, 19 December). A shape is cut there as Bake SDF
// judges a cut (cutsTaken): by the cut's reach, the largest Blend of the form it cuts; two balls exactly. A copy put by
// in a bake's hidden originals takes no part. Wrong cures, each failing here: the cutter kept for such a shape, as for
// one on show (no stop, nothing said: the shape keeps its bite, but the Hollower's form gains a cutter nobody sees);
// shapes hidden by their eye counted, not those isolated out of view or hidden by their owner; a bake's hidden
// originals counted; boxes, as the Hollower judges shapes on show (a Blend of 10 mm reaches past the cutter's box, and
// two balls whose boxes meet need not touch); every cutter that reaches the form judged, the stop said for one that
// stays for a shape on show.
// What it says to do must work, and keep every cut (the review of track P, 21 December: "Show Pot and select it too"
// hollowed Pot with Ball, and for a sliced piece led to a second stop, one piece at a time). Shown, a shape the cutter
// may cut keeps that cutter, as any shape on show does, whether the cutter's box meets its own or the cut reaches it
// only by the form's Blend (the test of shapes on show, below): "Show Pot" alone, and the Hollower opens, Dent staying.
// (While a shape on show kept only a cutter whose box met its own, one reached by the Blend alone was to be selected too,
// and so was hollowed with the form.) Wrong cures, each failing here: "Show Pot and select it too", as before (done as
// said, Pot is hollowed too); "and select it too" kept for the Blend's reach.
test('the Hollower stops and says where a cutter at the scene\'s root that its bakes would hide also cuts a shape hidden or isolated out of view', async () => {
  // Ball, 100 mm across; Dent, a Subtract ball 24 mm across at x 52, at the scene's root, biting Ball's right side; Pot,
  // 30 mm across at x 76, which Dent bites too. Blend 0 everywhere, Ball selected. `more`: other shapes (at 1/40 of
  // their size); `set`: what is done to the scene before the Hollower opens.
  const dented = ({ more = () => [], set = () => {}, blend = 0 } = {}) => {
    const objects = [ball('Ball', 0, 0, 1.25), cutter('Dent', 1.3, 0, .3), ball('Pot', 1.9, 0, .375)];
    objects.push(...more(objects));
    enlarged(objects, 40);
    for (const object of objects) if (object.userData.sdf) object.userData.sdf.blend = object.userData.sdf.operation === 'union' ? blend : 0;
    applyObjectVisibility(objects);
    set(objects);
    applyObjectVisibility(objects);
    return objects;
  };
  const opened = (objects, chosen = ['Ball']) => bakery(objects).collect(chosen.map(name => named(objects, name)), true).then(done => done.note ?? '', error => {
    const refused = panelRefused(error);
    return refused ? `refused: ${refused.message} ${refused.detail}` : `failed: ${error.message}`;
  });
  const own = 'Dent cuts this form: a bake keeps the cut as shown, walled, and hides it with the originals (to open the wall there instead, cut the baked form)';
  const kept = 'Dent cuts this form and other shapes: a bake keeps the cut as shown, walled, and it stays, still reaching what is baked';
  const stopped = (why, fix = 'Show Pot, and open the Hollower again.') => `refused: Dent also cuts Pot, which is ${why}: the Hollower's bakes would hide Dent, and the cut would close. ${fix}`;
  const hide = name => objects => { named(objects, name).userData.hidden = true; };
  // [the scene, what the Hollower says as it opens on Ball]
  const scenes = [
    ['Pot on show', {}, kept],
    ['Pot hidden by its eye', { set: hide('Pot') }, stopped('hidden')],
    // (In a group whose eye is closed.)
    ['Pot hidden by its owner', { more: objects => [group('Shelf', [named(objects, 'Pot')])], set: hide('Shelf') }, stopped('hidden')],
    ['Pot isolated out of view (Ball and Dent isolated)', { set: objects => isolateSelection(['Ball', 'Dent'].map(name => named(objects, name)), objects) }, stopped('isolated out of view')],
    // Jar, 12 mm across at (58, -15), on show, which Dent bites too: Dent stays for it, and so Pot keeps its bite.
    ['Pot hidden, Jar on show bitten too', { more: () => [ball('Jar', 1.45, -.375, .15)], set: hide('Pot') }, kept],
    // Pot in a bake's hidden originals, a copy put by: no cut is taken from it.
    ['Pot in a bake\'s hidden originals', { more: objects => { const by = group('Pot · originals', [named(objects, 'Pot')]); by.userData.bakeOriginals = true; return [by]; },
      set: hide('Pot · originals') }, own],
    // Pot moved to (73, 21) mm and hidden: its box meets Dent's, but the two balls are 2.7 mm apart. Nothing to take.
    ['Pot hidden, its box meeting Dent\'s, the balls apart', { set: objects => { hide('Pot')(objects); at(named(objects, 'Pot'), 73, 21); } }, own],
    // Blend 10 mm for Ball and Pot, Pot hidden 8 mm clear of Dent (at x 87): Dent cuts with the form's Blend, which
    // reaches it, though Dent's own box grown by its own Blend (none) does not. Shown, Pot keeps Dent all the same.
    ['Pot hidden 8 mm clear of Dent, Blend 10 mm', { blend: 10, set: objects => { hide('Pot')(objects); at(named(objects, 'Pot'), 87, 0); } }, stopped('hidden')],
  ];
  const wrong = [];
  for (const [name, how, said] of scenes) {
    const objects = dented(how), note = await opened(objects);
    if (note !== said) wrong.push(`${name}: ${note}`);
  }
  // Its Bake SDF does nothing either: Dent stays where it was, and nothing is hidden.
  {
    const objects = dented({ set: hide('Pot') }), count = objects.length;
    const done = await bakery(objects).bake([named(objects, 'Ball')], { wall: 3 }).then(made => made.line, error => `refused: ${panelRefused(error)?.message ?? error.message}`);
    const dent = named(objects, 'Dent');
    if (!done.startsWith('refused: Dent also cuts Pot') || objects.length !== count || dent.userData.parentId !== null || !dent.visible) wrong.push(`the Hollower's Bake SDF, Pot hidden: ${done}`);
  }
  // Done as it says, it opens, and its bake keeps every cut. Pot shown (with the group it is in, or out of isolation, as
  // Show does), Ball alone selected: Dent stays, said as it opens and in the bake's line, and Pot keeps its bite: 27
  // samples 1 to 2 mm into what Dent takes of Pot, within 3 mm of Pot's surface, where its wall would stand had the cut
  // closed. (Reached by the Blend alone, 8 mm off, Dent takes a tenth of a millimetre of Pot: the test of shapes on show
  // weighs such bites 2 and 5 mm off.)
  const settings = new Map(scenes.map(([name, how]) => [name, how])), points = [];
  for (const x of [62, 62.5, 63]) for (const y of [-.5, 0, .5]) for (const z of [-.5, 0, .5]) points.push(x, y, z);
  const bite = Float32Array.from(points);
  for (const name of ['Pot hidden by its eye', 'Pot hidden by its owner', 'Pot isolated out of view (Ball and Dent isolated)', 'Pot hidden 8 mm clear of Dent, Blend 10 mm']) {
    const objects = dented(settings.get(name));
    showObjects([named(objects, 'Pot')], objects); applyObjectVisibility(objects);
    const note = await opened(objects);
    const done = await bakery(objects).bake([named(objects, 'Ball')], { wall: 3 }).then(made => made.line, error => `refused: ${panelRefused(error)?.message ?? error.message}`);
    const filled = formAt(objects, bite).filter(value => value < 0).length;
    if (note !== kept || filled || !done.startsWith('Dent still cuts it · Bake SDF · Ball · hollow · ')) wrong.push(`done as said, ${name}: ${note}; ${filled} of 27 filled; ${done}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// A hidden shape that a mirror, an array, a Field or a Lattice moves, or one that a cutter so moved may cut, is judged
// by the cut's reach too (main-bake.ts collectForm): Symmetry and Radial copy the finished mesh, cut where its original
// stands, and a bent shape is judged by its box grown as far as it can be moved (sdf.ts sdfCutReach). Judged by scope
// alone, such a shape hidden anywhere stopped the Hollower, even 300 mm off, where on show it opened and on main it opened
// either way, nothing of it changed (the review of track P, 21 December). Within reach it stops, said as "may", and says
// what to do so that every cut is kept: shown, a shape the cutter may cut keeps that cutter, which stays, whether its
// box meets the cutter's or the cutter reaches it only as it is bent (the test of shapes on show, below). Wrong cures,
// each failing here: scope alone, as before (the far ones stop); such a shape never counted (Pot bitten in a hidden
// Symmetry group opens, and its bite is lost); the cutter's box against the shape's own (Pot bent into Dent's reach
// opens, and its bite is lost); "Show Pot and select it too" (done as said, Pot is hollowed too).
test('the Hollower judges a hidden shape that a group, a Field or a Lattice moves by the cut\'s reach: one far off stops nothing, and done as it says every cut is kept', async () => {
  // Ball, 100 mm across; Dent, a Subtract ball 24 mm across at x 52 at the scene's root, biting Ball's right side; Pot,
  // 30 mm across, at x 300 or as given (at 1/40 of its size); Blend 0 everywhere, Ball selected.
  const modifier = (kind, name, x, members) => {
    const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial());
    mesh.userData = { kind, shading: 'white', parentId: null, symmetrySize: .5, ...(kind === 'radial' ? { radial: { count: 8, radius: 50 } } : {}) };
    mesh.name = name; at(mesh, x, 0);
    for (const member of members) under(member, mesh);
    return mesh;
  };
  const pot = (x = 7.5) => ball('Pot', x, 0, .375);
  // A Field beneath `mesh`, about it, moving what it bends by `lift` (1/40 of millimetres).
  const bent = (mesh, lift = [0, .3, 0]) => { const made = at(field(null, mesh), mesh.position.x, 0); made.userData.field.translation = lift; return made; };
  const made = (more = () => [], set = () => {}) => {
    const objects = [ball('Ball', 0, 0, 1.25), cutter('Dent', 1.3, 0, .3)];
    objects.push(...more(objects));
    enlarged(objects, 40);
    for (const object of objects) if (object.userData.sdf) object.userData.sdf.blend = 0;
    applyObjectVisibility(objects);
    set(objects);
    applyObjectVisibility(objects);
    return objects;
  };
  const hide = name => objects => { named(objects, name).userData.hidden = true; };
  const mirrored = (x, at) => () => { const shape = pot(x); return [modifier('symmetry', 'Mirror', at, [shape]), shape]; };
  const ringed = (x, at) => () => { const shape = pot(x); return [modifier('radial', 'Ring', at, [shape]), shape]; };
  const opened = (objects, chosen = ['Ball']) => bakery(objects).collect(chosen.map(name => named(objects, name)), true).then(done => done.note ?? '', error => {
    const refused = panelRefused(error);
    return refused ? `refused: ${refused.message} ${refused.detail}` : `failed: ${error.message}`;
  });
  const own = 'Dent cuts this form: a bake keeps the cut as shown, walled, and hides it with the originals (to open the wall there instead, cut the baked form)';
  const kept = 'Dent cuts this form and other shapes: a bake keeps the cut as shown, walled, and it stays, still reaching what is baked';
  const stopped = why => `refused: Dent may also cut Pot, which is ${why}: the Hollower's bakes would hide Dent, and any cut there would close. Show Pot, and open the Hollower again.`;
  // [the scene, what the Hollower says as it opens on Ball]
  const far = [
    ['Pot in a Symmetry group, the group hidden', () => made(mirrored(7.75, 7.5), hide('Mirror'))],
    ['Pot hidden by its eye in a Symmetry group on show', () => made(mirrored(7.75, 7.5), hide('Pot'))],
    ['Pot in a Radial group, the group hidden', () => made(ringed(7.75, 7.5), hide('Ring'))],
    ['Pot in a Symmetry group, isolated out of view (Ball and Dent isolated)', () => made(mirrored(7.75, 7.5),
      objects => isolateSelection(['Ball', 'Dent'].map(name => named(objects, name)), objects))],
    ['Pot bent by a Field beneath it, hidden', () => made(() => { const shape = pot(); return [shape, bent(shape)]; }, hide('Pot'))],
    ['Pot bent by a Lattice beneath it, hidden', () => made(() => { const shape = pot(); return [shape, at(lattice(null, shape, [0, .1, 0]), 7.5, 0)]; }, hide('Pot'))],
    ['Dent bent by a Field beneath it, Pot hidden', () => made(objects => [pot(), bent(named(objects, 'Dent'))], hide('Pot'))],
    ['Dent bent by a Field beneath it, Pot 1000 mm off, hidden', () => made(objects => [pot(25), bent(named(objects, 'Dent'))], hide('Pot'))],
  ].map(([name, scene]) => [`far: ${name}`, scene, own]);
  // Pot at x 76, which Dent bites (176 of 14,102 samples 1 mm apart in Pot change side with Dent hidden; a bend of 4 mm
  // up keeps a bite), or at x 100 bent 30 mm towards Dent (1,476 of 14,093).
  const near = [
    ['Pot at x 76 in a Symmetry group at x 60, the group hidden', () => made(mirrored(1.9, 1.5), hide('Mirror')), stopped('hidden')],
    ['Pot at x 76 hidden by its eye in a Radial group at x 60 on show', () => made(ringed(1.9, 1.5), hide('Pot')), stopped('hidden')],
    ['Pot at x 76 in a Symmetry group at x 60, isolated out of view (Ball and Dent isolated)', () => made(mirrored(1.9, 1.5),
      objects => isolateSelection(['Ball', 'Dent'].map(name => named(objects, name)), objects)), stopped('isolated out of view')],
    ['Pot at x 76 bent 4 mm by a Field beneath it, hidden', () => made(() => { const shape = pot(1.9); return [shape, bent(shape, [0, .1, 0])]; }, hide('Pot')), stopped('hidden')],
    ['Dent bent 4 mm by a Field beneath it, Pot at x 76 hidden', () => made(objects => [pot(1.9), bent(named(objects, 'Dent'), [0, .1, 0])], hide('Pot')), stopped('hidden')],
    ['Pot at x 100 bent 30 mm towards Dent by a Field beneath it, hidden', () => made(() => { const shape = pot(2.5); return [shape, bent(shape, [-.75, 0, 0])]; }, hide('Pot')),
      stopped('hidden')],
  ].map(([name, scene, said]) => [`near: ${name}`, scene, said]);
  const wrong = [];
  // Samples 1 mm apart from x 20 to 140, within 25 mm of the x axis, and of them those Dent takes of Pot (Pot shown, Ball
  // hidden; inside with Dent hidden, outside with it shown, half a millimetre clear either way). None far off; some near.
  const samples = [];
  for (let x = 20; x <= 140; x += 1) for (let y = -25; y <= 25; y += 1) for (let z = -25; z <= 25; z += 1) samples.push(x + .13, y + .07, z + .05);
  const points = Float32Array.from(samples);
  const bitten = scene => {
    const objects = scene();
    showObjects([named(objects, 'Pot')], objects); named(objects, 'Ball').userData.hidden = true; applyObjectVisibility(objects);
    const cut = formAt(objects, points);
    named(objects, 'Dent').userData.hidden = true; applyObjectVisibility(objects);
    const whole = formAt(objects, points), bite = [];
    for (let i = 0; i < cut.length; i++) if (cut[i] > .5 && whole[i] < -.5) bite.push(points[3 * i], points[3 * i + 1], points[3 * i + 2]);
    return Float32Array.from(bite);
  };
  for (const [name, scene, said] of [...far, ...near]) {
    const note = await opened(scene()), bite = bitten(scene);
    if (note !== said) wrong.push(`${name}: ${note}`);
    if ((bite.length > 0) !== (said !== own)) wrong.push(`${name}: ${bite.length / 3} samples of Pot bitten`);
    if (said === own) continue;
    // Done as it says: Pot shown (with its group, or out of isolation, as Show does), Ball alone selected. It opens, Dent
    // staying; its bake goes ahead; Pot keeps its bite.
    const objects = scene();
    showObjects([named(objects, 'Pot')], objects); applyObjectVisibility(objects);
    const done = await opened(objects);
    const line = await bakery(objects).bake([named(objects, 'Ball')], { wall: 3 }).then(made => made.line, error => `refused: ${panelRefused(error)?.message ?? error.message}`);
    const filled = formAt(objects, bite).filter(value => value < 0).length;
    if (done !== kept || filled || !line.startsWith('Dent still cuts it · Bake SDF · Ball · hollow · '))
      wrong.push(`${name}, done as said: ${done}; ${filled} of ${bite.length / 3} samples of its bite filled; ${line}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// With a shape on show, the Hollower keeps any cutter that may cut it (main-bake.ts collectForm), judged as a shape out
// of view is (cutsTaken, with `moves`): as far as the Blend the cut is made with, the largest of the form it cuts, and as
// far as a Field or a Lattice may bend the cutter or the shape (sdf.ts sdfCutReach); and, as before, wherever the
// cutter's box, grown by its own Blend, meets the shape's. Judged by those boxes alone, it hid a cutter whose cut reached
// a shape on show through the form's Blend, or as the shape or the cutter was bent, and the bite there filled when baked,
// with nothing said (track P's fault (a), 21 December; so on main too, with no Cage in the scene). Wrong cures, each
// failing here: the boxes alone, as before (every bite fills); the Blend's reach counted, a bend not; a bend counted, the
// Blend's reach not; any shape on show the cutter's scope reaches keeping it, as Bake SDF judges a moved shape (Pot far
// off in a Symmetry group, or beside a bent Dent, kept it, and the baked wall would be cut twice for nothing); the reach
// alone, the box dropped (a cutter kept today for a shape whose box its own meets, the two balls apart, was hidden: a
// change nobody asked for).
test('the Hollower keeps a cutter that may cut a shape on show through the form\'s Blend, or as the shape or the cutter is bent, and its bake keeps the bite', async () => {
  // Ball, 100 mm across; Dent, a Subtract ball 24 mm across at x 52 at the scene's root, biting Ball's right side; Pot,
  // 30 mm across, on show where given (at 1/40 of its size). Blend 0, or `blend` for Ball and Pot. Ball selected.
  const modifier = (kind, name, x, members) => {
    const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial());
    mesh.userData = { kind, shading: 'white', parentId: null, symmetrySize: .5 };
    mesh.name = name; at(mesh, x, 0);
    for (const member of members) under(member, mesh);
    return mesh;
  };
  const pot = (x, y = 0) => ball('Pot', x, y, .375);
  // A Field beneath `mesh`, about it, moving what it bends by `lift` (1/40 of millimetres).
  const bent = (mesh, lift) => { const made = at(field(null, mesh), mesh.position.x, mesh.position.y); made.userData.field.translation = lift; return made; };
  const made = (more, blend = 0) => {
    const objects = [ball('Ball', 0, 0, 1.25), cutter('Dent', 1.3, 0, .3)];
    objects.push(...more(objects));
    enlarged(objects, 40);
    for (const object of objects) if (object.userData.sdf) object.userData.sdf.blend = object.userData.sdf.operation === 'union' ? blend : 0;
    applyObjectVisibility(objects);
    return objects;
  };
  const opened = objects => bakery(objects).collect([named(objects, 'Ball')], true).then(done => done.note ?? '', error => {
    const refused = panelRefused(error);
    return refused ? `refused: ${refused.message} ${refused.detail}` : `failed: ${error.message}`;
  });
  const own = 'Dent cuts this form: a bake keeps the cut as shown, walled, and hides it with the originals (to open the wall there instead, cut the baked form)';
  const kept = 'Dent cuts this form and other shapes: a bake keeps the cut as shown, walled, and it stays, still reaching what is baked';
  // [the scene, what the Hollower says as it opens on Ball, whether Dent bites Pot]
  const scenes = [
    ['Pot 2 mm clear of Dent, Blend 10 mm', () => made(() => [pot(81 / 40)], 10), kept, true],
    ['Pot 5 mm clear of Dent, Blend 10 mm', () => made(() => [pot(84 / 40)], 10), kept, true],
    ['Pot at x 100, bent 30 mm towards Dent by a Field beneath it', () => made(() => { const shape = pot(2.5); return [shape, bent(shape, [-.75, 0, 0])]; }), kept, true],
    ['Pot above Dent at (52, 45) mm, Dent lifted 25 mm into it by a Field beneath Dent', () => made(objects => [pot(1.3, 1.125), bent(named(objects, 'Dent'), [0, .625, 0])]),
      kept, true],
    ['Pot 300 mm off in a Symmetry group', () => made(() => { const shape = pot(7.75); return [modifier('symmetry', 'Mirror', 7.5, [shape]), shape]; }), own, false],
    ['Pot 300 mm off, Dent bent 12 mm by a Field beneath it', () => made(objects => [pot(7.5), bent(named(objects, 'Dent'), [0, .3, 0])]), own, false],
    // (Kept as before: the two boxes meet, though the balls are 2.7 mm apart and Dent takes nothing from Pot.)
    ['Pot at (73, 21) mm, its box meeting Dent\'s', () => made(() => [pot(73 / 40, 21 / 40)]), kept, false],
  ];
  // Samples 1 mm apart about Pot, and of them those Dent takes of Pot (Pot on show, Ball hidden; inside with Dent hidden,
  // outside with it shown, a tenth of a millimetre clear either way).
  const bitten = scene => {
    const objects = scene(), centre = named(objects, 'Pot').position, samples = [];
    for (let x = centre.x - 45; x <= centre.x + 45; x += 1) for (let y = centre.y - 45; y <= centre.y + 45; y += 1) for (let z = -16; z <= 16; z += 1)
      samples.push(x + .013, y + .021, z + .017);
    const points = Float32Array.from(samples);
    named(objects, 'Ball').userData.hidden = true; applyObjectVisibility(objects);
    const cut = formAt(objects, points);
    named(objects, 'Dent').userData.hidden = true; applyObjectVisibility(objects);
    const whole = formAt(objects, points), bite = [];
    for (let i = 0; i < cut.length; i++) if (cut[i] > .1 && whole[i] < -.1) bite.push(points[3 * i], points[3 * i + 1], points[3 * i + 2]);
    return Float32Array.from(bite);
  };
  const wrong = [];
  for (const [name, scene, said, bites] of scenes) {
    const note = await opened(scene()), bite = bitten(scene);
    if (note !== said) wrong.push(`${name}: ${note}`);
    if ((bite.length > 0) !== bites) wrong.push(`${name}: ${bite.length / 3} samples of Pot bitten`);
    if (!bites) continue;
    // The Hollower's Bake SDF of Ball: Dent stays, said in the bake's line, and Pot keeps its bite.
    const objects = scene();
    const line = await bakery(objects).bake([named(objects, 'Ball')], { wall: 3 }).then(done => done.line, error => `refused: ${panelRefused(error)?.message ?? error.message}`);
    const filled = formAt(objects, bite).filter(value => value < 0).length;
    if (filled || !line.startsWith('Dent still cuts it · Bake SDF · Ball · hollow · ')) wrong.push(`${name}, baked: ${filled} of ${bite.length / 3} samples of its bite filled; ${line}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// A piece of a Slice, the other piece hidden, with a cutter at the scene's root biting both across the cut: "Show and
// select it too" led to a second stop (the Hollower takes one piece at a time: the review of track P, 21 December).
// Shown, the other piece keeps the cutter, and the Hollower opens on the first. (Wrong cure failing here: "Show Ball ·
// other side and select it too", as before.)
test('the Hollower stopped by a sliced piece hidden says to show it, and so shown it opens on the other piece', async () => {
  // Ball, 100 mm across, Blend 0, sliced through its middle by a Line (Slice on); Notch, a Subtract ball 24 mm across at
  // the scene's root, at the bottom across the cut. The other piece hidden.
  const shape = sphere(0, 'Ball', 50); shape.userData.sdf.blend = 0;
  const objects = [shape];
  applyObjectVisibility(objects);
  const tools = page(objects, { slice: true });
  tools.selection.select([shape]);
  tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
  const notch = cutter('Notch', 0, -50, 12);
  objects.push(notch);
  const other = objects.find(object => / · other side$/.test(object.name));
  other.userData.hidden = true; applyObjectVisibility(objects);
  const opened = () => bakery(objects).collect([shape], true).then(done => done.note ?? '', error => {
    const refused = panelRefused(error);
    return refused ? `refused: ${refused.message} ${refused.detail}` : `failed: ${error.message}`;
  });
  assert.equal(await opened(), `refused: Notch also cuts ${other.name}, which is hidden: the Hollower's bakes would hide Notch, and the cut would close. Show ${other.name}, and open the Hollower again.`);
  showObjects([other], objects); applyObjectVisibility(objects);
  assert.equal(await opened(), 'Notch cuts this form and other shapes: a bake keeps the cut as shown, walled, and it stays, still reaching what is baked');
});
