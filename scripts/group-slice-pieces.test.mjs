import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { page as cutPage, sphere } from './slice-kit.mjs';
import { scenePage, shape, holder, field, formAt, spread, differing, holderOf, sceneList, named, deformers, isSDF, sdfFormParts } from './group-kit.mjs';

// The pieces of a Slice, and the commands that take along what a Field or Lattice bends (G, the cut tools:
// src/sdf-deformation.ts keepingBends). A Slice marks its two pieces, and marked pieces join with no blend while they
// stand in the same group; a group with a cutter of its own counts, a plain one does not (src/sdf-scope.ts,
// docs/slice-pieces-apart.md pick 9). So a piece that a Field brings into a plain new group stays apart from its other
// side, and the form is the same. But a new group that holds a cutter counts: G on a ball and a cutter, or a cut
// across two balls, with a Field beside them that bends a ball and one piece, took that piece in without its other
// side, and the two pieces, neither asked for, blended along their cut (2,703 of 4,000 samples about the cut changed,
// by up to 0.062 on a ball of radius 1 and Blend 0.25). Now such a Field stays where it is, as one that would bring a
// cutter in does, and the footer names the shape that lost its bend; where the Field bends both pieces, both come, and
// stay apart.
// Wrong cures these catch, each tried: every piece held back wherever the new group has a cutter, its other side
// coming or not (the Field that bends both pieces then stays, and the ball loses a bend it could keep); each Field
// judged by what it brings itself (two that bring a piece each then both stay, and two balls lose bends they could
// keep: the first cure built, which a search of 1,200 scenes showed doing so in one); only a piece itself looked at,
// not a plain group that holds one; a piece held back from a plain new group too (the ball loses its bend for
// nothing); a set told by its shapes, not its pieces (grouping inside a piece then holds the Field back for nothing);
// only the shapes on show counted (a piece whose other side is hidden is taken in, and blends once that is shown);
// every shape counted as on show (a plain group that holds a hidden cutter counts for nothing yet, and its piece is
// taken in); a hidden cutter among what is grouped not counted as one, or a group that cuts with no shape in it yet
// (the piece comes in, and blends with its other side once the cutter is shown, or the group given a shape); G mended
// and the cut tools left.
const { sdfScopeGroups, sdfPiecesApart } = await load('sdf-scope');

/** Whether `a` and `b` are pieces of a Slice kept apart, as the form on show is worked out. */
function apart(a, b, objects) {
  const paths = sdfScopeGroups(sdfFormParts(objects).filter(isSDF), objects);
  return sdfPiecesApart(paths.get(a), paths.get(b));
}
// About the Slice's cut (the plane x = 0 through the pot), where only the pieces' join tells.
const aboutCut = spread(4000, [-.35, -1.3, -1.3], [.35, 1.3, 1.3]);

/** A pot sliced in two by a Line down its middle (Pot and Pot · other side, each with its cutter beneath it), a ball
 * well away from it, and a Field beside them that bends the ball and one piece (`both`: and the other piece). */
function slicedPot({ both = false, inSet = false } = {}) {
  const pot = sphere(0, 'Pot'), objects = [pot], cuts = cutPage(objects);
  cuts.cut(cuts.pixel(0, 2), cuts.pixel(0, -2));
  const other = objects.find(object => object.name === 'Pot · other side');
  assert.ok(other && apart(pot, other, objects), 'the Slice made two pieces, kept apart');
  const ball = shape('Ball', { position: [3, 0, 0], sdf: { radius: .8 } });
  // (`inSet`: the piece stands in a plain group of its own, which the Field names: plain groups do not count.)
  const set = inSet ? holder('Set') : null;
  if (set) { pot.userData.parentId = set.uuid; objects.unshift(set); }
  const bend = field('Field 1', [ball, set ?? pot, ...both ? [other] : []], { at: [1.5, 0, 0], radius: 4 });
  objects.push(ball, bend);
  assert.ok(apart(pot, other, objects), 'kept apart, the piece in a plain group or not');
  return { objects, pot, other, ball, bend, set };
}
const cutter = (options = {}) => shape('Cutter', { position: [3.6, .6, 0], ...options, sdf: { radius: .5, operation: 'subtract', blend: 0 } });

test('G on a ball: a piece of a Slice that its Field bends too goes into the plain new group with the Field, and stays apart from its other side', () => {
  const { objects, pot, other, ball, bend } = slicedPot(), before = formAt(objects, aboutCut), page = scenePage(objects);
  page.select([ball]); page.group();
  assert.deepEqual([ball, bend, pot, other].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group', 'the scene']);
  assert.ok(apart(pot, other, objects), 'the pieces are kept apart still');
  assert.equal(differing(before, formAt(objects, aboutCut)), 0, 'samples about the cut where the form is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, Pot · Alt+G ungroups it');
});

for (const inSet of [false, true]) {
  test(`G on a ball and a cutter: a Field that would bring in one piece of a Slice${inSet ? ', in a plain group,' : ''} without its other side stays where it is, and the pieces stay apart`, () => {
    const { objects, pot, other, ball, bend, set } = slicedPot({ inSet }), bite = cutter();
    objects.push(bite);
    // (The form, the ball aside: it lost its bend, as the footer says.)
    const before = formAt(objects, aboutCut, { leftOut: [ball] }), page = scenePage(objects);
    page.select([ball, bite]); page.group();
    assert.deepEqual([ball, bite, bend, set ?? pot, other].map(object => holderOf(object, objects)), ['Group', 'Group', 'the scene', 'the scene', 'the scene']);
    assert.ok(apart(pot, other, objects), 'the pieces, neither asked for, are kept apart still');
    assert.equal(differing(before, formAt(objects, aboutCut, { leftOut: [ball] })), 0, 'samples about the cut where the form, the ball aside, is not what it was');
    assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Ball is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
    // One Undo: no group, and the ball bent again.
    page.undo();
    assert.equal(`${sceneList(objects).includes('Group')} ${deformers(named(objects, 'Ball'), objects).map(object => object.name)}`, 'false Field 1');
  });
}

test('G on a ball and a cutter: a Field that bends both pieces of a Slice brings both in, and they stay apart', () => {
  const { objects, pot, other, ball, bend } = slicedPot({ both: true }), bite = cutter();
  objects.push(bite);
  const page = scenePage(objects);
  page.select([ball, bite]); page.group();
  assert.deepEqual([ball, bite, bend, pot, other].map(object => holderOf(object, objects)), Array(5).fill('Group'));
  assert.ok(apart(pot, other, objects), 'the pieces are kept apart still');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, Pot, Pot · other side · Alt+G ungroups it');
});

test('G on two balls and a cutter: two Fields that bring one piece of a Slice each bring both between them, and the pieces stay apart', () => {
  const { objects, pot, other, ball, bend } = slicedPot(), bite = cutter();
  const ball2 = shape('Ball 2', { position: [-3, 0, 0], sdf: { radius: .8 } }), second = field('Field 2', [ball2, other], { at: [-1.5, 0, 0], radius: 4 });
  objects.push(ball2, second, bite);
  const page = scenePage(objects);
  page.select([ball, ball2, bite]); page.group();
  assert.deepEqual([ball, ball2, bite, bend, second, pot, other].map(object => holderOf(object, objects)), Array(7).fill('Group'));
  assert.ok(apart(pot, other, objects), 'the pieces are kept apart still');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, Pot, Field 2, Pot · other side · Alt+G ungroups it');
});

for (const inSet of [false, true]) {
  test(`G on a Field and a cutter: the Field that bends one piece of a Slice${inSet ? ', in a plain group,' : ''} stays where it is, and the footer says why`, () => {
    const { objects, pot, other, bend, set } = slicedPot({ inSet }), bite = cutter();
    objects.push(bite);
    const page = scenePage(objects);
    page.select([bend, bite]); page.group();
    assert.deepEqual([bite, bend, set ?? pot, other].map(object => holderOf(object, objects)), ['Group', 'the scene', 'the scene', 'the scene']);
    assert.ok(apart(pot, other, objects));
    const why = inSet ? 'it bends Set too, which holds a sliced piece that would no longer be kept apart from its other side'
      : 'it bends Pot too, which would no longer be kept apart from its other side';
    assert.equal(page.reports.at(-1), `Group · Group holds the selection · Field 1 stays where it is: ${why} · Alt+G ungroups it`);
  });
}

test('G on a ball and a cutter: a piece whose other side is hidden is not taken in either, so that shown again the two are kept apart', () => {
  const { objects, pot, other, ball, bend } = slicedPot(), bite = cutter();
  objects.push(bite);
  other.userData.hidden = true;
  assert.equal(apart(pot, other, objects), false, 'hidden, the other side takes no part');
  const page = scenePage(objects);
  page.select([ball, bite]); page.group();
  assert.deepEqual([ball, bite, bend, pot, other].map(object => holderOf(object, objects)), ['Group', 'Group', 'the scene', 'the scene', 'the scene']);
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Ball is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
  other.userData.hidden = false;
  assert.ok(apart(pot, other, objects), 'shown again, the pieces are kept apart');
});

test('G on a ball and a cutter: a piece in a plain group that holds a hidden cutter is not taken in, and the pieces on show join as they did', () => {
  // (A hidden cutter takes no part, so the group it stands in does not count yet: its piece is kept apart from the
  // other side as long as the cutter stays hidden.)
  const { objects, pot, other, ball, bend, set } = slicedPot({ inSet: true }), bite = cutter(), asleep = cutter({ parent: set });
  asleep.name = 'Hidden cutter'; asleep.userData.hidden = true;
  objects.push(asleep, bite);
  assert.ok(apart(pot, other, objects), 'kept apart while the cutter beside the piece is hidden');
  const before = formAt(objects, aboutCut, { leftOut: [ball] }), page = scenePage(objects);
  page.select([ball, bite]); page.group();
  assert.deepEqual([ball, bite, bend, set, other].map(object => holderOf(object, objects)), ['Group', 'Group', 'the scene', 'the scene', 'the scene']);
  assert.ok(apart(pot, other, objects), 'the pieces are kept apart still');
  assert.equal(differing(before, formAt(objects, aboutCut, { leftOut: [ball] })), 0, 'samples about the cut where the form, the ball aside, is not what it was');
});

for (const asleep of ['a hidden cutter', 'a group set to Subtract that holds no shape yet']) {
  test(`G on a ball and ${asleep}: it counts as a cutter all the same, so that the pieces stay apart once it is ${asleep.startsWith('a hidden') ? 'shown' : 'given a shape'}`, () => {
    // (Neither cuts anything yet, so the new group would not count yet either, and a piece brought into it would stay
    // apart from its other side until the cutter is shown, or the group given a shape: then the two would blend, long
    // after the G that did it. A Field that would bring such a one in stays where it is for the same reason.)
    const { objects, pot, other, ball, bend } = slicedPot(), hidden = asleep.startsWith('a hidden');
    const bite = hidden ? cutter() : holder('Cutting group', { sdf: { blend: 0, operation: 'subtract' } });
    if (hidden) bite.userData.hidden = true;
    objects.push(bite);
    const page = scenePage(objects);
    page.select([ball, bite]); page.group();
    assert.deepEqual([ball, bite, bend, pot, other].map(object => holderOf(object, objects)), ['Group', 'Group', 'the scene', 'the scene', 'the scene']);
    assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Ball is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
    if (hidden) bite.userData.hidden = false; else objects.push(shape('Cutting ball', { parent: bite, position: [3.6, .6, 0], sdf: { radius: .5 } }));
    assert.ok(apart(pot, other, objects), 'the pieces are kept apart still');
  });
}

test('G inside a piece of a Slice: what a Field there bends comes into the new group, cutter or not: the piece itself does not move', () => {
  // Two halves marked as a Slice marks its pieces, each a group; the first holds two balls, a Field that bends both and
  // a cutter. Grouped there, a ball and the cutter take the other ball and the Field along, as anywhere.
  const first = holder('Half'), second = holder('Half · other side');
  first.userData.sliceId = second.userData.sliceId = first.uuid; first.userData.sliceFirst = true;
  const one = shape('One', { parent: first, position: [-.6, 0, 0], sdf: { radius: .5 } }), two = shape('Two', { parent: first, position: [-.6, .6, 0], sdf: { radius: .4 } });
  const far = shape('Far', { parent: second, position: [.6, 0, 0], sdf: { radius: .5 } }), bite = cutter({ parent: first, position: [-1, 0, 0] });
  const bend = field('Field 1', [one, two], { parent: first, at: [-.6, 0, 0], radius: 2 }), objects = [first, one, two, bite, bend, second, far];
  assert.ok(apart(one, far, objects) && apart(two, far, objects), 'the halves are kept apart');
  const page = scenePage(objects);
  page.select([one, bite]); page.group();
  assert.deepEqual([one, bite, two, bend, objects.at(-1)].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group', 'Group', 'Half']);
  assert.ok(apart(one, far, objects) && apart(two, far, objects), 'the halves are kept apart still');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, Two · Alt+G ungroups it');
});

test('a cut across two balls: a Field that would bring one piece of a Slice into the cut\'s group without its other side stays where it is', () => {
  for (const drawn of ['downward', 'upward']) {
    const { objects, pot, other, ball, bend } = slicedPot(), ball2 = shape('Ball 2', { position: [3, 0, .2], sdf: { radius: .5 } });
    objects.push(ball2);
    const before = formAt(objects, aboutCut, { leftOut: [ball] }), cuts = cutPage(objects, { slice: false }), list = sceneList(objects);
    cuts.selection.select([ball, ball2]);
    // (Drawn downward, the line's red side lies away from the pot; drawn upward it lies over the pot, which the cut
    // was refused for while the Field would have brought the pot into the cut's group: left outside, the pot is out of
    // the cutter's reach, as a cutter cuts only in its group.)
    if (drawn === 'downward') cuts.cut(cuts.pixel(3, 2), cuts.pixel(3, -2)); else cuts.cut(cuts.pixel(3, -2), cuts.pixel(3, 2));
    assert.notEqual(sceneList(objects), list, `${drawn}: the cut is made`);
    assert.deepEqual([ball, ball2, bend, pot, other].map(object => holderOf(object, objects)), ['Group', 'Group', 'the scene', 'the scene', 'the scene'], drawn);
    assert.ok(apart(pot, other, objects), `${drawn}: the pieces, neither cut, are kept apart still`);
    assert.equal(differing(before, formAt(objects, aboutCut, { leftOut: [ball] })), 0, `${drawn}: samples about the Slice's cut where the form, the ball aside, is not what it was`);
    assert.match(cuts.reports.at(-1), /^Line cut · Cutter added to Group, a new group holding the cut solids · .* · Ball is no longer bent by Field 1 · Ctrl\+Z puts it back$/, drawn);
  }
});
