import test from 'node:test';
import assert from 'node:assert/strict';
import { scenePage, shape, holder, field, instance, scatter, copiesAndPieces, holderOf, sceneList, deformers, named } from './group-kit.mjs';

// A shape that stands where it does for another's sake, and the Group command (G). An instance with no source picked
// copies the shape that holds it, or else the first shape beside it; a Scatter's pieces are the shapes straight beneath
// it (src/instances.ts, src/scatter.ts). G takes into its new group what a Field or Lattice beside the selection bends,
// so that nothing loses its bend (src/sdf-deformation.ts keepingBends). Taken in, the shape such an instance copies
// stood beside it no longer, and its copy was gone without a word; a piece taken in was a piece no longer. Neither was
// selected. Now such a shape is tied to its place, as a cutter is: the Field or Lattice that would bring it in stays
// where it is, and the footer names the shape that lost its bend. Judged by what the instance copies and what the
// Scatter's pieces are, as the page works them out: an instance is a copy outside the form, so no sample of the form
// can tell.
// Wrong cures tried on a copy, each failing one test here: only the shape the instance copies now held in place, though
// that one is going itself (the instance then copies nothing, not the next shape); every shape beside such an instance
// held (too strict); whatever stands anywhere beneath a Scatter counted as its piece (too strict); the instance cured
// and the Scatter's pieces left out.
const ball = (name = 'Ball', parent = null) => shape(name, { position: [-.5, 0, 0], parent });
const cube = (name = 'Cube', parent = null) => shape(name, { kind: 'cube', position: [.8, 0, 0], parent, sdf: { width: .8, height: .8, depth: .8 } });
const holders = (objects, ...names) => names.map(name => holderOf(named(objects, name), objects));

test('G: a Field that would bring in the shape an instance copies from beside it stays where it is: the instance copies what it copied, and the footer names the lost bend', () => {
  const b = ball(), c = cube(), copy = instance('Instance 1'), bend = field('Field 1', [b, c]), objects = [b, c, copy, bend], list = sceneList(objects), page = scenePage(objects);
  assert.equal(copiesAndPieces(objects), 'Instance 1 copies Ball');
  page.select([c]); page.group();
  assert.equal(copiesAndPieces(objects), 'Instance 1 copies Ball', 'after G on the cube');
  assert.deepEqual(holders(objects, 'Cube', 'Ball', 'Field 1', 'Instance 1'), ['Group', 'the scene', 'the scene', 'the scene']);
  assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1'], 'the ball, not selected, keeps its bend');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Cube is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
  page.undo();
  assert.deepEqual([sceneList(objects), copiesAndPieces(objects)], [list, 'Instance 1 copies Ball'], 'one Undo');
  page.redo();
  assert.equal(copiesAndPieces(objects), 'Instance 1 copies Ball', 'Redo');
});

test('G on a Field alone that bends the shape an instance copies from beside it: it stays where it is, G does nothing, and the footer says why', () => {
  const b = ball(), c = cube(), copy = instance('Instance 1'), bend = field('Field 1', [b, c]), objects = [b, c, copy, bend], list = sceneList(objects), page = scenePage(objects);
  page.select([bend]); page.group();
  assert.equal(page.reports.at(-1), 'Group: nothing to group · Field 1 stays where it is: it bends Ball too, which Instance 1 copies from beside it');
  assert.deepEqual([sceneList(objects), copiesAndPieces(objects)], [list, 'Instance 1 copies Ball']);
});

test('G: an instance holds in its place only the one shape it copies from beside it: any other comes in with its Field, as ever', () => {
  // The second shape beside an instance with no source picked: the instance copies the first, so the second comes.
  let b = ball(), c = cube(), d = ball('Dome'), copy = instance('Instance 1'), bend = field('Field 1', [c, d]), objects = [b, c, d, copy, bend], page = scenePage(objects);
  page.select([c]); page.group();
  assert.deepEqual([copiesAndPieces(objects), ...holders(objects, 'Cube', 'Dome', 'Field 1', 'Ball')], ['Instance 1 copies Ball', 'Group', 'Group', 'Group', 'the scene']);
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, Dome · Alt+G ungroups it');
  // A source picked is copied wherever it stands: it comes.
  b = ball(); c = cube(); copy = instance('Instance 1', { source: b }); bend = field('Field 1', [b, c]); objects = [b, c, copy, bend]; page = scenePage(objects);
  page.select([c]); page.group();
  assert.deepEqual([copiesAndPieces(objects), ...holders(objects, 'Cube', 'Ball', 'Field 1')], ['Instance 1 copies Ball', 'Group', 'Group', 'Group']);
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, Ball · Alt+G ungroups it');
  // An instance beneath a shape copies that shape, and goes where it goes.
  b = ball(); copy = instance('Instance 1', { parent: b }); c = cube(); bend = field('Field 1', [b, c]); objects = [b, copy, c, bend]; page = scenePage(objects);
  page.select([c]); page.group();
  assert.deepEqual([copiesAndPieces(objects), ...holders(objects, 'Cube', 'Ball', 'Field 1', 'Instance 1')], ['Instance 1 copies Ball', 'Group', 'Group', 'Group', 'Ball']);
  // An instance that goes into the group itself, selected, finds what it copies there.
  b = ball(); c = cube(); copy = instance('Instance 1'); bend = field('Field 1', [b, c]); objects = [b, c, copy, bend]; page = scenePage(objects);
  page.select([c, copy]); page.group();
  assert.deepEqual([copiesAndPieces(objects), ...holders(objects, 'Cube', 'Instance 1', 'Ball', 'Field 1')], ['Instance 1 copies Ball', 'Group', 'Group', 'Group', 'Group']);
});

test('G on the shape an instance copies: a Field does not bring in the shape the instance copies next, so the instance copies what it would with no Field there', () => {
  // The ball is selected, so the instance turns to the cube, the next shape beside it: asked for. Taken in with the
  // Field, the cube stood beside it no longer either, and the instance copied nothing.
  const scene = withField => {
    const b = ball(), c = cube(), copy = instance('Instance 1'), objects = [b, c, copy, ...withField ? [field('Field 1', [b, c])] : []], page = scenePage(objects);
    page.select([b]); page.group();
    return { objects, page };
  };
  const plain = scene(false), bent = scene(true);
  assert.equal(copiesAndPieces(plain.objects), 'Instance 1 copies Cube', 'with no Field');
  assert.equal(copiesAndPieces(bent.objects), 'Instance 1 copies Cube', 'with a Field that bends both');
  assert.deepEqual(holders(bent.objects, 'Ball', 'Cube', 'Field 1'), ['Group', 'the scene', 'the scene']);
  assert.equal(bent.page.reports.at(-1), 'Group · Group holds the selection · Ball is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
});

test('G on one piece of a Scatter: a Field there that bends another piece too stays where it is, and the other piece is still a piece', () => {
  const pieces = () => {
    const surface = shape('Surface', { position: [0, -2, 0] }), spread = scatter('Scatter 1', { surface });
    const b = ball('Ball', spread), c = cube('Cube', spread), bend = field('Field 1', [b, c], { parent: spread });
    return { b, c, bend, objects: [surface, spread, b, c, bend] };
  };
  const { b, c, objects } = pieces(), list = sceneList(objects), page = scenePage(objects);
  assert.equal(copiesAndPieces(objects), 'Scatter 1 scatters Ball, Cube');
  page.select([b]); page.group();
  assert.equal(copiesAndPieces(objects), 'Scatter 1 scatters Cube', 'the cube, not selected, is still a piece');
  assert.deepEqual(holders(objects, 'Ball', 'Group', 'Cube', 'Field 1'), ['Group', 'Scatter 1', 'Scatter 1', 'Scatter 1']);
  assert.deepEqual(deformers(c, objects).map(object => object.name), ['Field 1'], 'and keeps its bend');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Ball is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
  page.undo();
  assert.deepEqual([sceneList(objects), copiesAndPieces(objects)], [list, 'Scatter 1 scatters Ball, Cube'], 'one Undo');
  // The Field alone: G does nothing, and says why.
  const alone = pieces(), again = scenePage(alone.objects);
  again.select([alone.bend]); again.group();
  assert.equal(again.reports.at(-1), 'Group: nothing to group · Field 1 stays where it is: it bends Ball too, which is a piece of Scatter 1');
  assert.equal(copiesAndPieces(alone.objects), 'Scatter 1 scatters Ball, Cube');
});

test('G inside a group that a Scatter holds: nothing there is a piece, and a Field brings in what it bends, as ever', () => {
  const surface = shape('Surface', { position: [0, -2, 0] }), spread = scatter('Scatter 1', { surface }), set = holder('Set', { parent: spread });
  const b = ball('Ball', set), c = cube('Cube', set), bend = field('Field 1', [b, c], { parent: set }), objects = [surface, spread, set, b, c, bend], page = scenePage(objects);
  page.select([b]); page.group();
  assert.deepEqual(holders(objects, 'Ball', 'Cube', 'Field 1', 'Group'), ['Group', 'Group', 'Group', 'Set']);
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, Cube · Alt+G ungroups it');
});
