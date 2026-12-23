import test from 'node:test';
import assert from 'node:assert/strict';
import { scenePage, shape, holder, field, lattice, symmetry, formAt, spread, differing, sceneList, bendTargets, deformers, named } from './group-kit.mjs';

// Ungroup (Alt+G) and Delete, and the Fields and Lattices that bend what they take away. A Field or a Lattice bends its
// parent with all beneath it, or the shapes beside it that it names (src/sdf-deformation.ts bendTargets): one that bent
// a group that goes, from inside it or by name from beside it, bent nothing after it, and what the group held sprang
// back. Now it is set to bend by name what the group held, which stands beside it: nothing moves, and the bent form is
// the same, sample for sample.
const points = spread(3000);

for (const [kind, make] of [['Field', field], ['Lattice', lattice]]) {
  test(`Ungroup: a ${kind} that bent its group bends what the group held, by name, and the form is the same; one Undo puts it back`, () => {
    const set = holder('Set'), ball = shape('Ball', { position: [-.6, 0, 0], parent: set }), cube = shape('Cube', { kind: 'cube', position: [.7, 0, 0], parent: set, sdf: { width: .8, height: .8, depth: .8 } });
    const bend = make(`${kind} 1`, null, { parent: set }), objects = [set, ball, cube, bend], before = formAt(objects, points), page = scenePage(objects);
    page.select([set]); page.ungroup();
    assert.equal(sceneList(objects), `Ball\nCube\n${kind} 1`);
    assert.deepEqual(bendTargets(bend, objects).map(object => object.name), ['Ball', 'Cube']);
    assert.equal(differing(formAt(objects, points), before), 0, 'samples where the form is not what it was');
    assert.equal(page.reports.at(-1), 'Ungroup · Set removed · 3 object(s) kept where they were');
    page.undo();
    assert.equal(sceneList(objects), `Set\n  Ball\n  Cube\n  ${kind} 1`);
    assert.deepEqual(bendTargets(objects.at(-1), objects).map(object => object.name), ['Set'], 'one Undo: it bends its group again');
  });
}

test('Ungroup: a Field beside a group that names it bends what the group held, and the form is the same', () => {
  const set = holder('Set'), ball = shape('Ball', { position: [-.6, 0, 0], parent: set }), cube = shape('Cube', { kind: 'cube', position: [.7, 0, 0], parent: set, sdf: { width: .8, height: .8, depth: .8 } });
  const loose = shape('Loose', { position: [0, 1.4, 0] }), bend = field('Field 1', [set, loose]), objects = [set, ball, cube, loose, bend], before = formAt(objects, points), page = scenePage(objects);
  page.select([set]); page.ungroup();
  assert.deepEqual(bendTargets(bend, objects).map(object => object.name), ['Ball', 'Cube', 'Loose']);
  assert.equal(differing(formAt(objects, points), before), 0, 'samples where the form is not what it was');
});

test('Delete of a Symmetry keeps what it holds, and a Field that bent the Symmetry bends that, by name', () => {
  const mirror = symmetry('Symmetry 1'), ball = shape('Ball', { position: [.6, 0, 0], parent: mirror }), bend = field('Field 1', null, { parent: mirror });
  const objects = [mirror, ball, bend], page = scenePage(objects);
  page.select([mirror]); page.remove();
  assert.equal(sceneList(objects), 'Ball\nField 1');
  assert.deepEqual(deformers(ball, objects).map(object => object.name), ['Field 1']);
});

test('Delete of a shape a Field names, all it holds with it, leaves the Field as it was: it bends the rest as before', () => {
  // (Nothing is left of the shape to bend: the Field keeps its name, as it always has.)
  const a = shape('A', { position: [-.6, 0, 0] }), b = shape('B', { position: [.6, 0, 0] }), bend = field('Field 1', [a, b]), objects = [a, b, bend];
  const named = [...bend.userData.fieldTargets], page = scenePage(objects);
  page.select([a]); page.remove();
  assert.equal(sceneList(objects), 'B\nField 1');
  assert.deepEqual([bend.userData.fieldTargets, deformers(b, objects).map(object => object.name)], [named, ['Field 1']]);
});

// The names a Field or Lattice keeps. One that names a shape goes on naming it when the shape is moved away, and bends
// it again once it is moved back (the move's footer says "Ctrl+Z puts it back", and so does moving it back). Aimed
// anew at what a removed group held, it was given those names alone, and forgot every name it kept for a shape
// standing elsewhere: moved back, that shape was bent no longer. Now it keeps them, in their places in its list.
// Wrong cures these catch, each tried: the names kept for a Field and not for a Lattice; the names kept, and those of
// what stays beside it dropped; every name kept, the removed group's too, with what it held added.
const namesOf = (bend, objects) => (bend.userData.kind === 'lattice' ? bend.userData.lattice.targets : bend.userData.fieldTargets).map(id => objects.find(object => object.uuid === id)?.name ?? 'one that is gone').join(', ');
for (const [kind, make] of [['Field', field], ['Lattice', lattice]]) {
  test(`Ungroup: a ${kind} aimed anew at what its group held keeps the name of a shape that stands elsewhere: moved back, that shape is bent again`, () => {
    const set = holder('Set'), other = holder('Other'), ball = shape('Ball', { position: [-.6, 0, 0], parent: set }), loose = shape('Loose', { position: [0, 1.4, 0] });
    const cube = shape('Cube', { kind: 'cube', position: [.7, 0, 0], parent: other, sdf: { width: .8, height: .8, depth: .8 } });
    const bend = make(`${kind} 1`, [set, cube, loose]), objects = [set, other, ball, cube, loose, bend], page = scenePage(objects);
    assert.equal(namesOf(bend, objects), 'Set, Cube, Loose');
    page.select([set]); page.ungroup();
    assert.equal(namesOf(bend, objects), 'Ball, Cube, Loose', 'what the group held in the group\'s place, the others as they were');
    assert.deepEqual(['Ball', 'Cube', 'Loose'].map(name => deformers(named(objects, name), objects).length), [1, 0, 1], 'the cube stands elsewhere still');
    page.parent([cube], null);
    assert.deepEqual(deformers(cube, objects).map(object => object.name), [`${kind} 1`], 'moved back beside it, the cube is bent again');
  });
}

test('Delete of a Symmetry: a Field beside it that named it keeps the name of a shape that stands elsewhere', () => {
  const mirror = symmetry('Symmetry 1'), other = holder('Other'), ball = shape('Ball', { position: [.6, 0, 0], parent: mirror });
  const cube = shape('Cube', { kind: 'cube', position: [.7, 1, 0], parent: other, sdf: { width: .8, height: .8, depth: .8 } });
  const bend = field('Field 1', [cube, mirror]), objects = [mirror, other, ball, cube, bend], page = scenePage(objects);
  page.select([mirror]); page.remove();
  assert.equal(namesOf(bend, objects), 'Cube, Ball');
  page.parent([cube], null);
  assert.deepEqual(deformers(cube, objects).map(object => object.name), ['Field 1']);
});

// A Field or Lattice alone in a group bends that group and all it holds: nothing. Ungrouped inside another group, it
// came to stand in that one and bent all that it holds, so a shape nobody chose was bent (on main too). Aimed
// at what its group held, it is aimed at nothing, and bends nothing still. At the top there is nothing it could come
// to bend: there it is left as it was, and bends a group again once it is put into one.
// Wrong cures these catch, each tried: aimed at nothing at the top too (put into a group, it bends nothing for good);
// aimed at nothing whenever its group goes, whatever the group held (what the group held springs back); a Field so
// aimed and a Lattice left as it was.
for (const [kind, make] of [['Field', field], ['Lattice', lattice]]) {
  test(`Ungroup of a group that held nothing but a ${kind}, inside another group: the ${kind} bends nothing still, and the form is the same`, () => {
    const outer = holder('Outer'), ball = shape('Ball', { position: [-.6, 0, 0], parent: outer }), inner = holder('Inner', { parent: outer });
    const bend = make(`${kind} 1`, null, { parent: inner }), objects = [outer, ball, inner, bend], before = formAt(objects, points), page = scenePage(objects);
    page.select([inner]); page.ungroup();
    assert.equal(sceneList(objects), `Outer\n  Ball\n  ${kind} 1`);
    assert.deepEqual(deformers(ball, objects).map(object => object.name), [], 'the ball, which nobody chose');
    assert.equal(differing(formAt(objects, points), before), 0, 'samples where the form is not what it was');
    assert.equal(page.reports.at(-1), 'Ungroup · Inner removed · 1 object(s) kept where they were');
    page.undo();
    assert.deepEqual(bendTargets(named(objects, `${kind} 1`), objects).map(object => object.name), ['Inner'], 'one Undo: it bends its group again');
  });
}

test('Delete of a Symmetry that held nothing but a Field, inside a group: the Field bends nothing still', () => {
  const outer = holder('Outer'), ball = shape('Ball', { position: [-.6, 0, 0], parent: outer }), mirror = symmetry('Symmetry 1', { parent: outer });
  const bend = field('Field 1', null, { parent: mirror }), objects = [outer, ball, mirror, bend], page = scenePage(objects);
  page.select([mirror]); page.remove();
  assert.deepEqual([sceneList(objects), deformers(ball, objects).length], ['Outer\n  Ball\n  Field 1', 0]);
});

test('Ungroup inside another group of a group that held a ball and a Field: the Field bends the ball still, by name, and nothing else there', () => {
  const outer = holder('Outer'), other = shape('Other', { position: [.8, 0, 0], parent: outer }), inner = holder('Inner', { parent: outer });
  const ball = shape('Ball', { position: [-.6, 0, 0], parent: inner }), bend = field('Field 1', null, { parent: inner });
  const objects = [outer, other, inner, ball, bend], before = formAt(objects, points), page = scenePage(objects);
  page.select([inner]); page.ungroup();
  assert.deepEqual([ball, other].map(mesh => deformers(mesh, objects).map(object => object.name).join()), ['Field 1', '']);
  assert.equal(differing(formAt(objects, points), before), 0, 'samples where the form is not what it was');
});

test('Ungroup at the top of a group that held nothing but a Field leaves the Field as it was: put into a group, it bends that group', () => {
  const inner = holder('Inner'), bend = field('Field 1', null, { parent: inner }), set = holder('Set'), ball = shape('Ball', { position: [-.6, 0, 0], parent: set });
  const objects = [inner, bend, set, ball], page = scenePage(objects);
  page.select([inner]); page.ungroup();
  assert.equal(bend.userData.fieldTargets, null, 'it names nothing, as before');
  page.parent([bend], set);
  assert.deepEqual(deformers(ball, objects).map(object => object.name), ['Field 1']);
});

// What Ungroup and Delete change for a shape that stays, said (they said nothing of it, on main too). A Field
// that comes out of its group stands beside a shape whose name it kept, and bends it. A shape parented beneath a Field
// inside the group was bent with the group; the Field that bent the group is aimed at what the group held, shapes and
// groups, and does not reach beneath another Field there: that shape loses the bend. Both are named in the footer now,
// from the comparison of before and after that the other commands use, with the key that puts it back. Delete, which
// says nothing of its own, says only this, and nothing where no bend changed.
// Wrong cures these catch, each tried: the words in Ungroup's line and not in Delete's; Delete given a line whether or
// not a bend changed; the bends read only after the groups have gone (nothing is ever seen to change).
const cubeAt = parent => shape('Cube', { kind: 'cube', position: [.7, 0, 0], parent, sdf: { width: .8, height: .8, depth: .8 } });
const bentBy = (objects, name) => deformers(named(objects, name), objects).map(object => object.name).join(', ') || 'nothing';

test('Ungroup: a Field that comes out of its group to stand beside a shape whose name it kept bends that shape, and the footer says so', () => {
  const set = holder('Set'), ball = shape('Ball', { position: [-.6, 0, 0], parent: set }), cube = cubeAt(null), bend = field('Field 1', [ball, cube], { parent: set });
  const objects = [set, ball, cube, bend], page = scenePage(objects);
  assert.equal(bentBy(objects, 'Cube'), 'nothing');
  page.select([set]); page.ungroup();
  assert.equal(bentBy(objects, 'Cube'), 'Field 1');
  assert.equal(page.reports.at(-1), 'Ungroup · Set removed · 2 object(s) kept where they were · Cube is now bent by Field 1 · Ctrl+Z puts it back');
  page.undo();
  assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['Field 1', 'nothing'], 'one Undo');
  // The other way round: the Field stands beside the group, and keeps the name of a shape inside it.
  {
    const set = holder('Set'), ball = shape('Ball', { position: [-.6, 0, 0], parent: set }), cube = cubeAt(null), bend = field('Field 1', [cube, ball]);
    const objects = [set, ball, cube, bend], page = scenePage(objects);
    assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['nothing', 'Field 1']);
    page.select([set]); page.ungroup();
    assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['Field 1', 'Field 1']);
    assert.equal(page.reports.at(-1), 'Ungroup · Set removed · 1 object(s) kept where they were · Ball is now bent by Field 1 · Ctrl+Z puts it back');
  }
});

test('Ungroup: a shape beneath a Field inside the group loses the bend of the Field that bent the group, and the footer says so', () => {
  const set = holder('Set'), ball = shape('Ball', { position: [-.6, 0, 0], parent: set }), inner = field('Field in', [ball], { parent: set }), cube = cubeAt(inner);
  const outer = field('Field out', [set], { at: [0, .2, 0], translation: [.2, 0, 0] }), objects = [set, ball, inner, cube, outer], page = scenePage(objects);
  assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['Field in, Field out', 'Field out']);
  page.select([set]); page.ungroup();
  assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['Field in, Field out', 'nothing']);
  assert.equal(page.reports.at(-1), 'Ungroup · Set removed · 2 object(s) kept where they were · Cube is no longer bent by Field out · Ctrl+Z puts it back');
});

test('Delete says what it changes for a shape that stays, and nothing where no bend changed', () => {
  // Delete of a Field keeps what stands beneath it: the cube comes to stand beside the Field that kept its name.
  const ball = shape('Ball', { position: [-.6, 0, 0] }), holding = field('Field 2', null, { at: [.7, 0, 0] }), cube = cubeAt(holding), bend = field('Field 1', [ball, cube]);
  const objects = [ball, holding, cube, bend], page = scenePage(objects);
  assert.equal(bentBy(objects, 'Cube'), 'nothing');
  page.select([holding]); page.remove();
  assert.deepEqual([sceneList(objects), bentBy(objects, 'Cube')], ['Ball\nCube\nField 1', 'Field 1']);
  assert.deepEqual(page.reports, ['Delete · Cube is now bent by Field 1 · Ctrl+Z puts it back']);
  // A shape deleted, with the Field that bent it left: nothing that stays changed, and nothing is said.
  page.select([ball]); page.remove();
  assert.deepEqual([sceneList(objects), page.reports.length], ['Cube\nField 1', 1]);
});

