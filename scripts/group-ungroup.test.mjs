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

