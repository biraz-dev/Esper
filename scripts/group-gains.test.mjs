import test from 'node:test';
import assert from 'node:assert/strict';
import { scenePage, shape, holder, field, holderOf, deformers, named, deformation } from './group-kit.mjs';

// A bend gained. A Field keeps the name of a shape that was moved away from it (that move's footer says "Cube is no
// longer bent by Field 1"), and bends it again once the two stand side by side. G across groups, Shell, Create's
// Symmetry, Radial and Scatter and Bake SDF's stowing take a Field along where all it bends goes anyway; where it kept
// such a name for another shape of the selection, that shape stands beside it under the new thing, and is bent again.
// Nothing said so. Now the footer names it ("Cube is now bent by Field 1 · Ctrl+Z puts it back"), from the same
// comparison of before and after that names a bend lost, in every command that has those words: so a move that brings
// a shape back beside its Field, or into a group that a Field bends, says so too. A Field or Lattice that the command
// itself made is never named: to bend is what it was made for.
// Wrong cures these catch, each tried: the Field left behind instead (the ball loses a bend it could keep); a new
// Field's or Lattice's own bends named as gained; a bend gained said only where none was lost; the bends gained left
// out of the count that chooses "it" or "them".
const ball = (parent = null) => shape('Ball', { position: [-.5, 0, 0], parent });
const cube = (parent = null) => shape('Cube', { kind: 'cube', position: [.8, 0, 0], parent, sdf: { width: .8, height: .8, depth: .8 } });
const bentBy = (objects, name) => deformers(named(objects, name), objects).map(object => object.name).join(', ') || 'nothing';
const gained = 'Cube is now bent by Field 1 · Ctrl+Z puts it back';
/** A ball at the top and a cube in Set, and a Field at the top that names both: as a move of the cube into Set leaves them. */
function keptName() {
  const b = ball(), set = holder('Set'), c = cube(set), bend = field('Field 1', [b, c]), objects = [b, set, c, bend];
  return { b, set, c, bend, objects, page: scenePage(objects) };
}

for (const [command, run, under] of [['G across groups', page => page.group(), 'Group'], ['Shell', page => page.shell(), 'Shell'], ['Symmetry', page => page.add('symmetry'), 'Symmetry 1'],
  ['Radial', page => page.add('radial'), 'Radial 1'], ['Scatter', page => page.add('scatter'), 'Scatter 1'], ['Bake SDF', (page, chosen) => page.stow(chosen, 'Form'), 'Form · originals']]) {
  test(`${command}: a Field taken along that kept the name of another shape of the selection bends that shape again, and the footer says so`, () => {
    const { b, c, bend, objects, page } = keptName();
    assert.equal(bentBy(objects, 'Cube'), 'nothing', 'before');
    page.select([b, c]); run(page, [b, c]);
    assert.deepEqual([b, c, bend].map(object => holderOf(object, objects)), [under, under, under], 'the Field comes: the ball keeps its bend');
    assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['Field 1', 'Field 1']);
    const said = command === 'Bake SDF' ? page.stowSaid() : page.reports.at(-1);
    assert.ok(said.includes(gained), said);
    assert.doesNotMatch(said, /no longer bent/);
    if (command === 'G across groups') assert.equal(said, `Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1 · ${gained} · Alt+G ungroups it`);
    page.undo();
    assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['Field 1', 'nothing'], 'one Undo');
  });
}

test('G across groups: a bend lost and a bend gained are both named, the lost one first, with one way back for the two', () => {
  const { b, c, objects, page } = keptName();
  const dome = shape('Dome', { position: [-.5, .9, 0], sdf: { radius: .4 } }), egg = shape('Egg', { position: [.8, .9, 0], sdf: { radius: .4 } });
  objects.push(dome, egg, field('Field 2', [dome, egg], { at: [0, .9, 0] }));
  page.select([b, c, dome]); page.group();
  assert.deepEqual(['Ball', 'Cube', 'Dome', 'Egg'].map(name => bentBy(objects, name)), ['Field 1', 'Field 1', 'nothing', 'Field 2']);
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1'
    + ' · Dome is no longer bent by Field 2 · Cube is now bent by Field 1 · Ctrl+Z puts them back · Alt+G ungroups it');
});

test('P, Shift+P and the Scene list: a move that brings a shape beside the Field that kept its name, or into a group that a Field bends, says so', () => {
  // Back to the top, beside the Field that kept its name.
  let { b, set, c, bend, objects, page } = keptName();
  page.parent([c], null);
  assert.deepEqual([bentBy(objects, 'Cube'), page.reports.at(-1)], ['Field 1', `Selection moved to scene root · ${gained}`]);
  // The Field moved instead, to where the cube stands: the ball loses its bend, the cube gains it.
  ({ b, set, c, bend, objects, page } = keptName());
  page.parent([bend], set);
  assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['nothing', 'Field 1']);
  assert.equal(page.reports.at(-1), 'Parent: Set · 1 object(s) parented · Ball is no longer bent by Field 1 · Cube is now bent by Field 1 · Ctrl+Z puts them back');
  // Into a group that a Field bends whole: onto the group's row, and on the edge of a row there.
  for (const drop of ['row', 'edge']) {
    const group = holder('Bent'), d = shape('Dome', { position: [.8, .9, 0], parent: group, sdf: { radius: .4 } }), whole = field('Field 1', null, { parent: group }), a = ball();
    const more = [group, d, whole, a], again = scenePage(more);
    if (drop === 'row') again.parent([a], group); else again.reorder(a, d, false);
    assert.equal(bentBy(more, 'Ball'), 'Field 1', drop);
    assert.equal(again.reports.at(-1), `${drop === 'row' ? 'Parent: Bent · 1 object(s) parented' : 'Moved Ball after Dome'} · Ball is now bent by Field 1 · Ctrl+Z puts it back`);
  }
});

test('Create > Field and Create > Lattice say nothing of what the new one bends: that is what it was made for', () => {
  let b = ball(), c = cube(), objects = [b, c], page = scenePage(objects);
  page.select([b, c]); page.add('field');
  assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['Field 1', 'Field 1']);
  assert.equal(page.reports.at(-1), 'Field · Assign a transform in Options, then move/rotate/scale its influence sphere');
  b = ball(); c = cube(); objects = [b, c]; page = scenePage(objects);
  page.select([b, c]); page.add('lattice');
  assert.deepEqual([bentBy(objects, 'Ball'), bentBy(objects, 'Cube')], ['Lattice 1', 'Lattice 1']);
  assert.equal(page.reports.at(-1), 'Lattice · Grouped with the selection under Lattice group: it bends its siblings · Click or Shift-click points · W/E/R transforms selected points · Escape returns to the lattice');
  b = ball(); objects = [b]; page = scenePage(objects);
  page.select([b]); page.add('lattice');
  assert.deepEqual([bentBy(objects, 'Ball'), page.reports.at(-1)], ['Lattice 1', 'Lattice · Click or Shift-click points · W/E/R transforms selected points · Escape returns to the lattice']);
});

// Every command that names a changed bend compares the scene before and after it, a move in the Scene list among
// them, and Ungroup and Delete: so the comparison has to be cheap. What each Field and Lattice bends is worked out
// once a reading, in one pass (src/update-pass.ts), not once for every shape: out of a pass, a reading of 400 shapes
// with 8 Fields and Lattices took 84 ms on the computer this was written on, and 0.4 ms in one. Counted here by how
// often the scene's list is gone through (its filter, its map, a loop over it): with 60 shapes and 3 Fields, fewer
// times than there are shapes. (Out of a pass: eleven times for every shape.)
test('the comparison of bends goes through the scene a few times for each Field, not for each shape', () => {
  const objects = Array.from({ length: 60 }, (_, i) => shape(`Ball ${i + 1}`, { position: [i % 10 - 5, 0, 0] }));
  for (let i = 0; i < 3; i++) objects.push(field(`Field ${i + 1}`, objects.slice(i * 5, i * 5 + 5)));
  let readings = 0;
  const counted = new Proxy(objects, { get(list, key, self) { if (key === 'filter' || key === 'map' || key === Symbol.iterator) readings++; return Reflect.get(list, key, self); } });
  const before = deformation.bendsOf(counted), first = readings;
  assert.equal([...before.of.values()].filter(bends => bends.length).length, 15, 'the shapes that the three Fields name are bent');
  assert.equal(deformation.changedBendsLine(before, counted, 'Ctrl+Z'), '', 'nothing changed');
  assert.deepEqual([first < 60, readings - first < 60], [true, true], `the list gone through ${first} times for the reading before and ${readings - first} for the one after, with 60 shapes`);
});

