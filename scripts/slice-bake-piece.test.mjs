import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, parentOf, withDescendants } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery, inside } from './bake-kit.mjs';

// Bake SDF of one piece of a Slice, and the Hollower's Bake SDF of one (which its refusal of both pieces asks for:
// "Select one piece and open the Hollower again"), make a new converted object at the top of the Scene list that stands
// for the piece. It had no Slice mark, so it blended with the piece's other side as any shape does, and the welt along
// the cut came back: on a ball 100 mm across of Blend 10 mm, the surface stood 2.5 mm proud all round the cut, as on the
// live site before the Slice release (the third review, 18 December). Now it keeps the piece's mark, and so never
// blends with the other piece.
//
// A set of pieces stands within one group (sdf-scope.ts), and the new object lands at the top of the Scene list: so it
// takes the mark of the outermost piece that holds what it bakes. A quarter of a ball sliced twice (the second Slice
// across both pieces of the first) takes the second Slice's mark, which keeps it apart from the other three quarters.
// It takes none where that would lose a blend it had (part of a piece, the rest of which it blended with), nor where no
// other piece of that Slice is left, shown or hidden (a bake of the whole form: one form, as before; but after a bake of
// one piece, that bake's original, hidden, is a piece still, and the whole form keeps the mark, which does nothing while
// the other pieces stay hidden). A baked object is new, with an id of its own, and shapes fold in the order of their
// ids: like any bake, sliced or not, it stands in the fold where that id sorts, not where the form stood, and a baked
// piece that was there before the Slice (`sliceFirst`) has its set stand there with it. Where it cannot stay apart
// from a piece it was apart from (a piece inside a group with a cutter of its own, which it is outside now), its line
// says so, first.
//
// Wrong cures tried against these tests, each failing one: a fresh mark of its own (the welt stays); the innermost
// piece's mark first, not the outermost's (the welt stays at a twice-sliced ball's cuts); a mark with no other piece of
// the Slice left (the whole form gets one); `sliceFirst` where a piece holding what is baked had it (a quarter says
// first while its outer Slice's first piece is still there); a mark for part of a piece (its blend with the rest of the
// piece is lost); hidden shapes left out of the reckoning (the other side, hidden while one piece is baked, blends with
// it once shown).
const { applyObjectVisibility, isObjectHidden } = await load('object-visibility');
const { sdfFormParts, sdfGroups } = await load('sdf');
const { sdfScopeEncode } = await load('sdf-scope');
/** The shape a set of sliced pieces stands at in the fold, in the form as drawn that holds `mesh` (sdf-scope.ts: a
 * set's row names the entry it stands at, the entries in the order of their ids); null where no set stands placed. */
function standsAt(objects, mesh) {
  const form = sdfGroups(sdfFormParts(objects), objects, objects).find(entries => entries.some(entry => entry.mesh === mesh));
  const { assemblies } = sdfScopeEncode(form.map(entry => ({ groups: entry.groups, operator: entry.operation !== 0, assemblies: entry.assemblies, shells: entry.shells })));
  const row = assemblies.find(([, , operation]) => operation === 5);
  return row?.[1] ? form[row[1] - 1].mesh.name : null;
}

// A ball 100 mm across, Blend 10 mm (the size it is printed at), sliced in place by a Line 4 mm right of its middle.
const SIZE = 40, RADIUS = 50, BLEND = 10;
function slicedBall() {
  const ball = sphere(0, 'Ball', RADIUS / SIZE), objects = [ball], tools = page(objects);
  tools.selection.select([ball]);
  tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
  const other = objects.find(object => object.name === 'Ball · other side');
  assert.ok(other, tools.reports.at(-1));
  return { objects, ball, other, tools };
}
const printSized = objects => {
  enlarged(objects, SIZE);
  for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = BLEND;
  return objects;
};
// Points 1 mm outside the ball, all round where a cut's plane meets it (`axis` 0: x = `at`; 1: y = `at`): the welt of
// two pieces blended into each other stands a quarter of the Blend proud there (2.5 mm), and a converted ball's
// surface is within a tenth of a millimetre of the ball's.
function rim(axis, at, count = 36) {
  const points = new Float32Array(count * 3), across = Math.sqrt((RADIUS + 1) ** 2 - at * at);
  for (let k = 0; k < count; k++) {
    const angle = 2 * Math.PI * k / count, p = [across * Math.cos(angle), across * Math.sin(angle)];
    points.set(axis === 0 ? [at, p[0], p[1]] : [p[0], at, p[1]], k * 3);
  }
  return points;
}
const CUT = .1 * SIZE;

test('Bake SDF of one piece of a Slice keeps the Slice\'s mark: it never blends with the other piece, which keeps no welt at the cut', async () => {
  const { objects, ball, other } = slicedBall(), bakes = bakery(printSized(objects)), cut = rim(0, CUT);
  assert.equal(inside(objects, cut), 0, 'sliced in place: no welt');
  const one = await bakes.bake([ball]);
  assert.equal(inside(objects, cut), 0, `one piece baked: points 1 mm outside the ball at the cut that lie inside the form (${one.mesh.name})`);
  assert.equal(one.mesh.userData.sliceId, ball.userData.sliceId, 'the baked piece carries the Slice\'s mark');
  assert.equal(one.mesh.userData.sliceFirst, true, 'it was the piece that was there before the Slice');
  assert.equal(standsAt(objects, one.mesh), one.mesh.name, 'the set stands in the fold where the baked piece stands, its own new place');
  assert.ok(!/Not kept apart/.test(one.line), one.line);
  const two = await bakes.bake([other]);
  assert.equal(inside(objects, cut), 0, 'both pieces baked: no welt');
  assert.equal(two.mesh.userData.sliceId, ball.userData.sliceId);
  assert.equal(two.mesh.userData.sliceFirst, undefined, 'the other side\'s bake was not there before the Slice');
});

test('a piece baked while its other side is hidden keeps the mark: shown again, the other side does not blend with it', async () => {
  const { objects, ball, other } = slicedBall(), bakes = bakery(printSized(objects)), cut = rim(0, CUT);
  other.userData.hidden = true; applyObjectVisibility(objects);
  const one = await bakes.bake([ball]);
  delete other.userData.hidden; applyObjectVisibility(objects);
  assert.equal(inside(objects, cut), 0, 'points 1 mm outside the ball at the cut that lie inside the form');
  assert.equal(one.mesh.userData.sliceId, ball.userData.sliceId);
});

test('the Hollower\'s Bake SDF of one piece keeps the Slice\'s mark: no welt at the cut', async () => {
  const { objects, ball } = slicedBall(), bakes = bakery(printSized(objects)), cut = rim(0, CUT);
  const hollow = await bakes.bake([ball], { wall: 3 });
  assert.equal(hollow.wall, 3, 'a wall of its own');
  assert.equal(inside(objects, cut), 0, 'points 1 mm outside the ball at the cut that lie inside the form');
  assert.equal(hollow.mesh.userData.sliceId, ball.userData.sliceId);
});

test('Bake SDF of the whole form, both pieces, makes one form with no mark, as before', async () => {
  const { objects } = slicedBall(), bakes = bakery(printSized(objects));
  const whole = await bakes.bake([]);
  assert.equal(whole.mesh.userData.sliceId, undefined, 'no mark');
  assert.equal(whole.mesh.userData.sliceFirst, undefined);
  assert.ok(!/Not kept apart/.test(whole.line), whole.line);
});

test('a bake of the whole form after a bake of one piece keeps the mark: that bake\'s original, hidden, is a piece still', async () => {
  // (The review of 19 December: the note said a bake of the whole form takes no mark. Harmless: a set needs two pieces
  // shown, and the other pieces stay hidden until the bakes are undone.)
  const { objects, ball } = slicedBall(), bakes = bakery(printSized(objects));
  const one = await bakes.bake([ball]);
  const whole = await bakes.bake([]);
  assert.deepEqual([whole.mesh.userData.sliceId === ball.userData.sliceId, whole.mesh.userData.sliceFirst], [true, true], 'the mark, as first');
  assert.ok(isObjectHidden(ball, objects) && isObjectHidden(one.mesh, objects), 'the pieces it stands for, hidden');
  assert.equal(standsAt(objects, whole.mesh), null, 'no set where it is drawn: one piece shown');
  assert.ok(!/Not kept apart/.test(whole.line), whole.line);
});

test('a quarter of a ball sliced twice, baked, takes the outer Slice\'s mark: no welt at either cut', async () => {
  const { objects, ball, tools } = slicedBall();
  // The second Slice across both pieces, nothing selected: a new group holds them, and its other side.
  tools.selection.select([]);
  tools.cut(tools.pixel(-2, .2), tools.pixel(2, .2));
  const outer = objects.find(object => object.name === 'Group');
  assert.ok(outer && objects.some(object => object.name === 'Group · other side'), tools.reports.at(-1));
  const bakes = bakery(printSized(objects)), cuts = [rim(0, CUT), rim(1, .2 * SIZE)];
  assert.deepEqual(cuts.map(points => inside(objects, points)), [0, 0], 'four quarters in place: no welt');
  const quarter = await bakes.bake([ball]);
  assert.deepEqual(cuts.map(points => inside(objects, points)), [0, 0], 'a quarter baked: points 1 mm outside the ball at each cut that lie inside the form');
  assert.equal(quarter.mesh.userData.sliceId, outer.userData.sliceId, 'the outer Slice\'s mark');
  assert.equal(quarter.mesh.userData.sliceFirst, undefined, 'the outer Slice\'s first piece is still there');
});

test('part of a piece baked takes no mark, so that it still blends with the rest of its piece, and its line says what it is no longer kept apart from', async () => {
  // Two balls sliced together: the new group is one piece and its other side the other. One ball of the first piece baked
  // alone: marked, it would join the other ball of its piece plainly, and their fillet would go.
  const left = sphere(-.6, 'Left'), right = sphere(.6, 'Right'), objects = [left, right], tools = page(objects);
  tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
  const piece = objects.find(object => object.name === 'Group');
  assert.ok(piece && objects.some(object => object.name === 'Group · other side'), tools.reports.at(-1));
  const bakes = bakery(printSized(objects));
  const part = await bakes.bake([left]);
  assert.equal(part.mesh.userData.sliceId, undefined, 'no mark');
  assert.ok(part.line.startsWith('Not kept apart from Group · other side: they blend where they meet · '), part.line);
});

test('a piece inside a group with a cutter of its own, baked, keeps the mark, and its line says it now blends with its other side', async () => {
  // The set of its pieces stands inside that group, and the baked piece lands outside it.
  const { objects, ball } = slicedBall(), bite = sphere(-3, 'Bite', .5), cup = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  cup.userData = { kind: 'null', shading: 'white', parentId: null }; cup.name = 'Cup';
  bite.userData.sdf = { ...bite.userData.sdf, operation: 'subtract', blend: 0 };
  for (const object of [...objects.filter(object => !parentOf(object, objects)), bite]) object.userData.parentId = cup.uuid;
  objects.push(cup, bite);
  const bakes = bakery(printSized(objects));
  const one = await bakes.bake([ball]);
  assert.equal(one.mesh.userData.sliceId, ball.userData.sliceId);
  assert.ok(one.line.startsWith('Not kept apart from Ball · other side: they blend where they meet · '), one.line);
});

// "Not kept apart from …: they blend where they meet" is said only where something does (the review of 19 December):
// it was said wherever a piece that had been kept apart was no longer, though no Blend reached it, or every Blend was
// none (with the baked object in its place, the form the same at every sample), and it named pieces hidden, such as an
// earlier bake's originals. Now only shown pieces, and only those a Blend left about it reaches (the largest Blend of
// what is baked and of what stays shown; a piece's box grown by it meets what is baked). Wrong cures tried, each
// failing a test: hidden pieces left out but no Blend asked for (two shapes of Blend 0 still told); a Blend asked for
// but hidden pieces named (the earlier bake's original still named); a Blend asked for anywhere, however far (a piece
// moved well away still told).
const shapesOf = (objects, name) => objects.find(object => object.name === name);
function twoBallsSliced() {
  // Two balls sliced together: the new group is one piece and its other side the other.
  const left = sphere(-.6, 'Left'), right = sphere(.6, 'Right'), objects = [left, right], tools = page(objects);
  tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
  assert.ok(shapesOf(objects, 'Group · other side'), tools.reports.at(-1));
  return { objects, left, right };
}

test('part of a piece baked where no Blend reaches the other piece says nothing of blending', async () => {
  // Every Blend none.
  {
    const { objects, left } = twoBallsSliced();
    printSized(objects);
    for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = 0;
    const part = await bakery(objects).bake([left]);
    assert.equal(part.mesh.userData.sliceId, undefined, 'no mark, as before');
    assert.ok(!/Not kept apart/.test(part.line), part.line);
  }
  // The other piece moved well away (farther than the Blend), as W moves it.
  {
    const { objects, left } = twoBallsSliced(), other = shapesOf(objects, 'Group · other side');
    printSized(objects);
    // (Each object of the piece where W leaves it: a group's members stand in the world by themselves.)
    for (const object of withDescendants([other], objects)) { object.position.x += 10 * SIZE; object.updateMatrixWorld(true); }
    const part = await bakery(objects).bake([left]);
    assert.ok(!/Not kept apart/.test(part.line), part.line);
  }
});

test('a hidden piece is never named as not kept apart: an earlier bake\'s original is not', async () => {
  // Ball sliced and baked; then the baked piece baked again with a loose ball beside it.
  const { objects, ball } = slicedBall(), loose = sphere(-1.6, 'Loose', .5);
  objects.push(loose);
  printSized(objects);
  const first = await bakery(objects).bake([ball]);
  const subject = bakery(objects).subject([first.mesh, loose]);
  assert.deepEqual(subject.slice.apart.map(piece => piece.name), ['Ball · other side']);
});
