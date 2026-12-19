import test from 'node:test';
import assert from 'node:assert/strict';
import { scenePage, shape, holder, field, holderOf, sceneList, deformers } from './group-kit.mjs';

// Shell, and Create's Lattice, Symmetry, Radial and Scatter over a selection, put it under something new (a Shell
// hollows, a Symmetry mirrors), and Bake SDF stows what it stands in for in a hidden group. A Field or Lattice beside
// the selection goes in with it only when all it bends goes in, so that nothing not selected is hollowed or mirrored;
// otherwise it stays, and the footer names the shape that lost its bend. A Field or Lattice made over shapes in
// different groups would bend none of them: it is refused, and the footer says why.
const ball = (parent = null) => shape('Ball', { position: [-.5, 0, 0], parent });
const cube = (parent = null) => shape('Cube', { kind: 'cube', position: [.8, 0, 0], parent, sdf: { width: .8, height: .8, depth: .8 } });
const lost = ' · Ball is no longer bent by Field 1 · Ctrl+Z puts it back';

for (const [command, run, under] of [['Shell', page => page.shell(), 'Shell'], ['Symmetry', page => page.add('symmetry'), 'Symmetry 1']]) {
  test(`${command} over a shape: a Field beside it that bends it alone goes in with it; one that bends another shape too stays, and the footer says so`, () => {
    let b = ball(), c = cube(), bend = field('Field 1', [b]), objects = [b, c, bend], page = scenePage(objects);
    page.select([b]); run(page);
    assert.deepEqual([b, bend, c].map(object => holderOf(object, objects)), [under, under, 'the scene']);
    assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1']);
    assert.doesNotMatch(page.reports.at(-1), /no longer bent/);
    b = ball(); c = cube(); bend = field('Field 1', [b, c]); objects = [b, c, bend]; page = scenePage(objects);
    page.select([b]); run(page);
    assert.deepEqual([b, bend, c].map(object => holderOf(object, objects)), [under, 'the scene', 'the scene'], 'nothing not selected goes under it');
    assert.ok(page.reports.at(-1).endsWith(lost), page.reports.at(-1));
  });
}

test('A Lattice over two shapes: a Field beside them that bends them both goes into the Lattice group with them', () => {
  const b = ball(), c = cube(), bend = field('Field 1', [b, c]), objects = [b, c, bend], page = scenePage(objects);
  page.select([b, c]); page.add('lattice');
  assert.deepEqual([b, c, bend].map(object => holderOf(object, objects)), ['Lattice group', 'Lattice group', 'Lattice group']);
  assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1', 'Lattice 1']);
});

test('A Field or Lattice over shapes in different groups is refused: it would bend none of them', () => {
  for (const kind of ['field', 'lattice']) {
    const set = holder('Set'), b = ball(set), c = cube(), objects = [set, b, c], page = scenePage(objects);
    page.select([b, c]); page.add(kind);
    assert.equal(page.reports.at(-1), `A ${kind === 'field' ? 'Field' : 'Lattice'} bends shapes side by side: select shapes in one group, or group them first`);
    assert.equal(objects.length, 3, `${kind}: nothing made`);
  }
});

test('Bake SDF hides what it stands in for in a group of its own: a Field beside it that bends nothing else goes in too; one that bends what stays, stays, and says so', () => {
  let b = ball(), c = cube(), bend = field('Field 1', [b]), objects = [b, c, bend], page = scenePage(objects);
  page.stow([b], 'Ball');
  assert.deepEqual([b, bend, c].map(object => holderOf(object, objects)), ['Ball · originals', 'Ball · originals', 'the scene']);
  assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1'], 'shown again, it is bent as it was');
  assert.equal(page.stowLost(), '');
  b = ball(); c = cube(); bend = field('Field 1', [b, c]); objects = [b, c, bend]; page = scenePage(objects);
  page.stow([b], 'Ball');
  assert.deepEqual([b, bend, c].map(object => holderOf(object, objects)), ['Ball · originals', 'the scene', 'the scene']);
  assert.equal(page.stowLost(), lost.slice(' · '.length));
});
