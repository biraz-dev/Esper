import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { page, sphere, field, lattice, group, wasm, isSDF, withDescendants, parentOf } from './slice-kit.mjs';

// What the Line, Circle and Poly tools (cut and Slice alike) group when a cut reaches several things. They used to
// group the shapes reached, wherever those sat, and two faults followed (found by the random search of sliced pieces,
// 14 December):
//
// A. Shapes were taken out of their groups. Out of a group with a cutter of its own, that cutter cut them no longer;
//    out of a Shell group they were hollow no longer; out of the pieces of a Slice, the Slice was undone, and a second
//    Slice across both pieces of a sliced group left its material there twice. Now nothing is taken out of a group:
//    where the shapes reached sit in different groups, the new group takes in, whole, the groups that hold them at the
//    level they share. Which groups go in whole is told by where they sit, not by what they hold (a list of the
//    groups that matter would miss one, as the Slice rules of November did).
// B. A Field or Lattice beside them, bending one of them by name, was left outside the new group, and a Field bends
//    only what stands beside it: the shape sprang back. Now it goes into the new group with what it bends, and so
//    does anything else it bends there.
//
// Where a selection limits the cut and a group so taken in holds a shape the cut reaches that is not selected, the
// cut would cut it too: it cuts nothing and says so.
const { sdfFieldAt, sdfFormParts } = await load('sdf');
const { bendTargets } = await load('sdf-deformation');

const solids = (root, objects) => withDescendants([root], objects).filter(object => isSDF(object) && object.userData.sdf.operation === 'union');
const named = (objects, name) => objects.find(object => object.name === name);
const holder = (object, objects) => parentOf(object, objects)?.name ?? 'the scene';
const cutterOf = objects => objects.findLast(object => /cut \d+$/.test(object.name));
const points = Float32Array.from({ length: 3 * 3000 }, (_, i) => (((i * 2654435761) >>> 0) / 4294967296 - .5) * 5);
const inside = objects => Array.from(sdfFieldAt(wasm, sdfFormParts(objects), objects)(points), value => value < 0);
/** A cutter (a ball that takes away) in `parent`. */
function bite(name, x, parent) {
  const mesh = sphere(x, name, .5);
  mesh.userData.sdf = { ...mesh.userData.sdf, operation: 'subtract', blend: 0 }; mesh.userData.parentId = parent.uuid;
  return mesh;
}
const shell = (name, members) => { const set = group(name, members); set.userData.sdf = { blend: 0, operation: 'shell', wall: .1 }; return set; };

test('A: a second Slice across both pieces of a sliced group leaves the first Slice as it was: its pieces keep their shapes, and nothing is there twice', () => {
  const left = sphere(-.6, 'Left'), right = sphere(.6, 'Right'), objects = [left, right], tools = page(objects);
  for (const ball of objects) ball.userData.sdf.blend = 0;
  const form = inside(objects);
  // The first Slice, across both balls, top to bottom a little right of the middle: a new group holds them, and its other side.
  tools.cut(tools.pixel(.1, 3), tools.pixel(.1, -3));
  const first = named(objects, 'Group'), other = named(objects, 'Group · other side');
  assert.ok(first && other, tools.reports.at(-1));
  assert.deepEqual([solids(first, objects).length, solids(other, objects).length], [2, 2]);
  // The second, across both pieces, left to right, nothing selected.
  tools.selection.select([]);
  tools.cut(tools.pixel(-4, .2), tools.pixel(4, .2));
  assert.match(tools.reports.at(-1), /is two pieces now/);
  assert.deepEqual([solids(first, objects).length, solids(other, objects).length], [2, 2], 'the first Slice\'s pieces still hold their shapes');
  const second = holder(cutterOf(objects), objects);
  assert.deepEqual([holder(first, objects), holder(other, objects)], [second, second], 'both pieces of the first Slice are in the second\'s new group, whole');
  // Four pieces in place are the two balls: inside where they were inside, outside where they were outside (Blend 0,
  // so nothing can hide a doubled shape but its cut faces; a sample within a hair of a cut is passed over).
  const now = inside(objects);
  let differing = 0;
  for (let i = 0; i < form.length; i++) {
    const x = points[i * 3], y = points[i * 3 + 1];
    if (Math.abs(x - .1) < .02 || Math.abs(y - .2) < .02) continue;
    if (form[i] !== now[i]) differing++;
  }
  assert.equal(differing, 0, 'samples inside the form and outside the pieces, or the other way round');
});

test('A: a cut across a shape in a group with a cutter of its own and a loose shape takes that group in whole, and its cutter still cuts', () => {
  const a = sphere(-.6, 'A'), far = sphere(-3.2, 'Far'), loose = sphere(.6, 'Loose'), cup = group('Cup', [a, far]), own = bite('Bite', -1.2, cup);
  const objects = [cup, a, far, own, loose], tools = page(objects, { slice: false });
  for (const ball of [a, far, loose]) ball.userData.sdf.blend = 0;
  const probe = Float32Array.of(-1.2, 0, 0), before = sdfFieldAt(wasm, sdfFormParts(objects), objects)(probe)[0];
  assert.ok(before > 0, 'the group\'s own cutter has taken a bite out of A');
  tools.circle(tools.pixel(0, 0), 45);
  assert.match(tools.reports.at(-1), /Cutter added to Group, a new group/);
  assert.deepEqual([holder(a, objects), holder(far, objects), holder(own, objects)], ['Cup', 'Cup', 'Cup'], 'the group keeps its shapes and its cutter');
  assert.deepEqual([holder(cup, objects), holder(loose, objects), holder(cutterOf(objects), objects)], ['Group', 'Group', 'Group']);
  assert.ok(sdfFieldAt(wasm, sdfFormParts(objects), objects)(probe)[0] > 0, 'the bite is still there');
});

test('A: a cut across a shape in a Shell group and a loose shape takes the Shell group in whole: its shapes stay hollow', () => {
  const a = sphere(-.6, 'A'), loose = sphere(.6, 'Loose'), hollow = shell('Shell', [a]);
  const objects = [hollow, a, loose], tools = page(objects, { slice: false });
  tools.circle(tools.pixel(0, 0), 45);
  assert.deepEqual([holder(a, objects), holder(hollow, objects), holder(loose, objects)], ['Shell', 'Group', 'Group']);
});

test('A: two groups with cutters of their own inside one Shell group: the cutter goes into the Shell group, and nothing leaves it', () => {
  const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), one = group('One', [a]), two = group('Two', [b]), hollow = shell('Shell', [one, two]);
  const objects = [hollow, one, a, bite('Bite 1', -1.4, one), two, b, bite('Bite 2', 1.4, two)], tools = page(objects, { slice: false });
  tools.circle(tools.pixel(0, 0), 45);
  assert.deepEqual([holder(a, objects), holder(b, objects), holder(one, objects), holder(two, objects)], ['One', 'Two', 'Shell', 'Shell']);
  assert.equal(holder(cutterOf(objects), objects), 'Shell');
});

test('shapes in plain groups of their own: the groups go into the new group whole, with what the cut does not reach', () => {
  const a = sphere(-.6, 'A'), far = sphere(-3.2, 'Far'), b = sphere(.6, 'B');
  const left = group('Left set', [a, far]), right = group('Right set', [b]), objects = [left, a, far, right, b], tools = page(objects, { slice: false });
  tools.circle(tools.pixel(0, 0), 45);
  assert.deepEqual([holder(a, objects), holder(far, objects), holder(b, objects)], ['Left set', 'Left set', 'Right set']);
  assert.deepEqual([holder(left, objects), holder(right, objects), holder(cutterOf(objects), objects), holder(named(objects, 'Group'), objects)],
    ['Group', 'Group', 'Group', 'the scene']);
  {
    // Groups inside one group they share, with nothing else there that the cut reaches: the cutter goes into that one, and nothing moves.
    const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), one = group('One', [a]), two = group('Two', [b]), cup = group('Cup', [one, two]);
    const objects = [cup, one, a, two, b], tools = page(objects, { slice: false });
    tools.circle(tools.pixel(0, 0), 45);
    assert.deepEqual([holder(cutterOf(objects), objects), holder(a, objects), holder(b, objects), holder(one, objects), holder(two, objects)], ['Cup', 'One', 'Two', 'Cup', 'Cup']);
  }
});

test('as before: loose shapes go into a new group with the cutter, one selected shape keeps its cutter beneath it, and shapes that share a group keep the cutter there', () => {
  {
    const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), objects = [a, b], tools = page(objects, { slice: false });
    tools.circle(tools.pixel(0, 0), 45);
    assert.deepEqual([holder(a, objects), holder(b, objects), holder(cutterOf(objects), objects), holder(named(objects, 'Group'), objects)], ['Group', 'Group', 'Group', 'the scene']);
  }
  {
    const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), cup = group('Cup', [a, b]), objects = [cup, a, b, bite('Bite', -1.2, cup)], tools = page(objects, { slice: false });
    tools.selection.select([a]);
    tools.circle(tools.pixel(0, 0), 45);
    assert.deepEqual([holder(cutterOf(objects), objects), holder(a, objects)], ['A', 'Cup']);
  }
  {
    const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), cup = group('Cup', [a, b]), objects = [cup, a, b], tools = page(objects, { slice: false });
    tools.circle(tools.pixel(0, 0), 45);
    assert.deepEqual([holder(cutterOf(objects), objects), holder(a, objects), holder(b, objects)], ['Cup', 'Cup', 'Cup']);
  }
});

test('a cut the selection limits, that would reach a shape not selected in a group it must take whole, cuts nothing and says so', () => {
  for (const slice of [false, true]) {
    const a = sphere(-.6, 'A'), inner = sphere(-.6, 'Inner', .5), b = sphere(.6, 'B'), left = group('Left set', [a, inner]);
    const objects = [left, a, inner, b], tools = page(objects, { slice }), count = objects.length;
    tools.selection.select([a, b]);
    tools.circle(tools.pixel(0, 0), 45);
    assert.equal(objects.length, count, `${slice ? 'Slice' : 'Circle cut'}: nothing added`);
    assert.equal(tools.reports.at(-1), `Circle cut · Not cut: it would reach Inner too, which is not selected but is in Left set · Select Left set whole, or nothing, and cut again`);
    assert.deepEqual([holder(a, objects), holder(inner, objects), holder(b, objects)], ['Left set', 'Left set', 'the scene']);
  }
});

for (const [kind, make] of [['Field', targets => field(targets)], ['Lattice', targets => lattice(targets, null, [0, .2, 0])]]) {
  test(`B: a cut across two loose shapes leaves a ${kind} beside them bending the shape it names`, () => {
    for (const slice of [false, true]) {
      const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), bend = make([a]), objects = [a, b, bend];
      assert.deepEqual(bendTargets(bend, objects).map(object => object.name), ['A']);
      const tools = page(objects, { slice });
      tools.cut(tools.pixel(-4, 0), tools.pixel(4, 0));
      const bent = objects.filter(object => object.userData.kind === bend.userData.kind).flatMap(each => bendTargets(each, objects)).map(object => object.name);
      assert.ok(bent.includes('A'), `${slice ? 'Slice' : 'Line cut'}: A is still bent (bent now: ${bent.join(', ') || 'nothing'})`);
      assert.equal(holder(bend, objects), 'Group', `${slice ? 'Slice' : 'Line cut'}: the ${kind} stands in the new group`);
    }
  });
}

test('B: a Field that also names a shape the cut does not reach brings that shape into the new group, so that both stay bent', () => {
  const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), far = sphere(-3.2, 'Far'), bend = field([a, far]), objects = [a, b, far, bend];
  const tools = page(objects, { slice: false });
  tools.circle(tools.pixel(0, 0), 45);
  assert.deepEqual(bendTargets(bend, objects).map(object => object.name).sort(), ['A', 'Far']);
  assert.deepEqual([holder(bend, objects), holder(far, objects)], ['Group', 'Group']);
});

test('B: a Field that bends nothing the cut groups stays where it is', () => {
  const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), far = sphere(-3.2, 'Far'), bend = field([far]), objects = [a, b, far, bend];
  const tools = page(objects, { slice: false });
  tools.circle(tools.pixel(0, 0), 45);
  assert.deepEqual([holder(bend, objects), holder(far, objects), holder(a, objects)], ['the scene', 'the scene', 'Group']);
});
