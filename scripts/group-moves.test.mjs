import test from 'node:test';
import assert from 'node:assert/strict';
import { scenePage, shape, holder, field, holderOf, sceneList, deformers } from './group-kit.mjs';

// Moving rows (P, Shift+P, a drop on a row in the Scene list or on its edge, and the finger's flick, which drops the
// same way), and the Fields and Lattices that bend what moves. A Field or Lattice bends only its parent, or what stands
// beside it by name, so a shape moved away from one springs back. The move is made as asked, and the footer names each
// shape that lost its bend, and the key that puts it back.
const ball = (parent = null) => shape('Ball', { position: [-.5, 0, 0], parent });
const cube = (parent = null) => shape('Cube', { kind: 'cube', position: [.8, 0, 0], parent, sdf: { width: .8, height: .8, depth: .8 } });
const lost = ' · Ball is no longer bent by Field 1 · Ctrl+Z puts it back';

test('P, Shift+P and the Scene list move a shape as asked, and the footer names the bend it lost', () => {
  // Onto a group's row (or P with the group last): into it, away from the Field beside it.
  let b = ball(), set = holder('Set'), c = cube(set), bend = field('Field 1', [b]), objects = [b, bend, set, c], page = scenePage(objects);
  page.parent([b], set);
  assert.deepEqual([holderOf(b, objects), holderOf(bend, objects)], ['Set', 'the scene']);
  assert.equal(page.reports.at(-1), `Parent: Set · 1 object(s) parented${lost}`);
  // Out to the top (Shift+P, or a drop on the Scene root): away from the Field in its group.
  set = holder('Set'); b = ball(set); bend = field('Field 1', [b], { parent: set }); c = cube(set); objects = [set, b, bend, c]; page = scenePage(objects);
  page.parent([b], null);
  assert.equal(page.reports.at(-1), `Selection moved to scene root${lost}`);
  // On a row's edge, into that row's group.
  b = ball(); bend = field('Field 1', [b]); set = holder('Set'); c = cube(set); objects = [b, bend, set, c]; page = scenePage(objects);
  page.reorder(b, c, false);
  assert.deepEqual([sceneList(objects), page.reports.at(-1)], ['Field 1\nSet\n  Cube\n  Ball', `Moved Ball after Cube${lost}`]);
  // The Field moved instead: what it bent loses it as well.
  b = ball(); bend = field('Field 1', [b]); set = holder('Set'); c = cube(set); objects = [b, bend, set, c]; page = scenePage(objects);
  page.parent([bend], set);
  assert.equal(page.reports.at(-1), `Parent: Set · 1 object(s) parented${lost}`);
});

test('P and the Scene list as before where no bend is lost', () => {
  const b = ball(), set = holder('Set'), c = cube(set), objects = [b, set, c], page = scenePage(objects);
  page.parent([b], set);
  assert.equal(page.reports.at(-1), 'Parent: Set · 1 object(s) parented');
  page.reorder(b, null, false);
  assert.equal(page.reports.at(-1), 'Moved Ball to scene root');
  // A Field bending the group, the shape moved within it: still bent.
  const g = holder('G'), inner = holder('Inner', { parent: g }), d = shape('D', { parent: g }), whole = field('Field 1', null, { parent: g }), more = [g, inner, d, whole], again = scenePage(more);
  again.parent([d], inner);
  assert.deepEqual([again.reports.at(-1), deformers(d, more).map(object => object.name)], ['Parent: Inner · 1 object(s) parented', ['Field 1']]);
});
