import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { readFileSync } from 'node:fs';
import { page, sphere, field, lattice, group, wasm, isSDF, withDescendants, parentOf, sdfJobObjects, volumeFieldAt, createVolumeKernel } from './slice-kit.mjs';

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
const { bendTargets, deformers } = await load('sdf-deformation');
const { resolveInstanceSources } = await load('instances');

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
    // (A Slice in its own words.)
    assert.equal(tools.reports.at(-1), slice ? 'Slice · Not sliced: it would reach Inner too, which is not selected but is in Left set · Select Left set whole, or nothing, and slice again'
      : 'Circle cut · Not cut: it would reach Inner too, which is not selected but is in Left set · Select Left set whole, or nothing, and cut again');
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

// The form where Fields bend it, as the helper workers work it out (volume.ts volumeFieldAt), of all but `leftOut`; each
// time with a volume kernel of its own (asked twice for the same bent cutter, one kernel said its volume was no longer
// loaded). Samples spread evenly through a box (the R3 sequence: each axis steps by a power of 1/g, g^4 = g + 1).
const kernel = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
function bentForm(objects, samples, leftOut = []) {
  for (const mesh of objects) mesh.updateMatrixWorld(true);
  const models = sdfFormParts(objects).filter(mesh => isSDF(mesh) && !leftOut.includes(mesh));
  return volumeFieldAt(wasm, createVolumeKernel(new WebAssembly.Instance(kernel).exports),
    { objects: sdfJobObjects(models, objects), settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export' }, samples, 0);
}
function spread(n, min, max) {
  const g = 1.2207440845519782, steps = [1 / g, 1 / g ** 2, 1 / g ** 3], samples = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) for (let axis = 0; axis < 3; axis++) samples[k * 3 + axis] = Math.fround(min[axis] + ((.5 + steps[axis] * (k + 1)) % 1) * (max[axis] - min[axis]));
  return samples;
}
const differing = (a, b) => a.reduce((count, value, i) => count + (Object.is(value, b[i]) ? 0 : 1), 0);

test('B: a Field that names a cut shape and a cutter beside it stays where it is: the cutter still cuts all it cut, and the footer names the shape that lost its bend', () => {
  // Taken into the new group with the Field, as on the Slice release as first built, the cutter cut only there: the
  // ball below that it bit, which nothing cut, was whole again. A group set to Subtract is a cutter as a shape set to
  // Subtract is (a guard that looked at shapes alone would let it in): both are tried.
  const aboutD = spread(1000, [-.7, -2.1, -.7], [.7, -1.1, .7]);
  for (const cutting of ['shape', 'group']) {
    const a = sphere(-.7, 'A', .5), b = sphere(.7, 'B', .5), d = sphere(0, 'D', .5), ball = sphere(0, 'Bite', .35);
    d.position.y = -1.5; ball.position.y = -1.05;
    const bite = cutting === 'shape' ? ball : group('Bite group', [ball]);
    bite.userData.sdf = { ...bite.userData.sdf, operation: 'subtract', blend: 0 };
    const bend = field([a, bite]), objects = [a, b, d, ...new Set([bite, ball]), bend];
    bend.userData.field.radius = 3; bend.position.set(-.3, -.4, 0);
    const before = bentForm(objects, aboutD, [a, b]);
    assert.ok(before.some(value => value > 0) && before.some(value => value < 0), `${cutting}: D and its bite are about the samples`);
    const tools = page(objects, { slice: false });
    tools.selection.select([a, b]);
    tools.circle(tools.pixel(0, 0), 45);
    assert.equal(differing(bentForm(objects, aboutD, [a, b]), before), 0, `${cutting}: samples about D where the form is not what it was`);
    assert.deepEqual([a, b, bite, bend].map(object => holder(object, objects)), ['Group', 'Group', 'the scene', 'the scene'], cutting);
    // (Said right after the tool's name: the status bar cuts a line short where the window ends, at about 200 letters
    // in a window 1,280 px wide, and this line's standing words are 159 letters long. Said last, as they were, the
    // words ended at letter 214; now they end at letter 65.)
    assert.equal(tools.reports.at(-1), 'Circle cut · A is no longer bent by Field 1 · Ctrl+Z puts it back · Cutter added to Group, a new group holding the cut solids'
      + ' · It cuts only there · Select it in the Scene list to move it; its eye turns the cut off', cutting);
  }
});

test('B: a Slice says a bend lost right after its name too, before its standing words', () => {
  // (Wrong cures this and the test above catch, each tried: the words moved in the cut tools' line and not in the
  // Slice's; the words said first and once more at the end.)
  const a = sphere(-.7, 'A', .5), b = sphere(.7, 'B', .5), ball = sphere(0, 'Bite', .35);
  ball.position.y = -1.6; ball.userData.sdf = { ...ball.userData.sdf, operation: 'subtract', blend: 0 };
  const bend = field([a, ball]), objects = [a, b, ball, bend], tools = page(objects, { slice: true });
  tools.selection.select([a, b]);
  tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
  assert.deepEqual([a, b, ball, bend].map(object => holder(object, objects)), ['Group', 'Group', 'the scene', 'the scene']);
  assert.equal(tools.reports.at(-1), 'Slice · A is no longer bent by Field 1 · Ctrl+Z puts it back · Group is two pieces now: Group · other side is selected, W moves it away'
    + ' · Each keeps its own cutter (Scene list) · Undo joins them again');
});

test('B: a Field or Lattice that names its own group and a cut shape stays in that group: all else there keeps its bend, and so do the cut shapes', () => {
  // Taken into the new group with the cut shape, as on the Slice release as first built, it bent that shape alone,
  // and the rest of its group sprang back. A Lattice names its group as a Field does (a rule that read a Field's
  // names alone would take the Lattice in): both are tried.
  for (const make of [(targets, parent) => field(targets, parent), (targets, parent) => lattice(targets, parent, [0, .2, 0])]) {
    const a = sphere(-.6, 'A', .5), b = sphere(.6, 'B', .5), c = sphere(0, 'C', .5), cup = group('Cup', [a, b, c]);
    c.position.y = .7;
    const bend = make([cup, a], cup), objects = [cup, a, b, c, bend];
    const bends = () => [a, b, c].map(mesh => deformers(mesh, objects).map(modifier => modifier.name).join() || 'none');
    const before = bends();
    assert.deepEqual(before, Array(3).fill(bend.name));
    const tools = page(objects, { slice: false });
    tools.selection.select([a, b]);
    tools.circle(tools.pixel(0, 0), 45);
    const made = named(objects, 'Group');
    assert.ok(made, `${bend.name}: the cut makes a new group (the footer said: ${tools.reports.at(-1)})`);
    assert.deepEqual([a, b, c, made, bend].map(object => holder(object, objects)), ['Group', 'Group', 'Cup', 'Cup', 'Cup'], bend.name);
    assert.deepEqual(bends(), before, `${bend.name}: what bends A, B and C`);
    assert.ok(!/no longer bent/.test(tools.reports.at(-1)), tools.reports.at(-1));
  }
});

test('B: a Field that would bring in a shape the cut does not reach stays where it is when that shape\'s other Field names a cutter: what the cut does not reach keeps every bend', () => {
  // Field 1 bends A and C; Field 2 bends C and E, or C and a cutter. With E, both Fields come in with C and E. With the
  // cutter, Field 2 cannot follow C in (the cutter would come), so Field 1 stays, and A, which the cut reaches, loses
  // its bend: on the Slice release as mended first, Field 1 brought C in, and C, which the cut does not reach, lost
  // Field 2's bend (a rule that looks only at what a Field names itself does that). A rule that kept out every Field
  // whose shapes another Field bends would leave A unbent with E: both are tried.
  for (const cutting of [false, true]) {
    const a = sphere(-.7, 'A', .5), b = sphere(.7, 'B', .5), c = sphere(0, 'C', .5), e = sphere(2.4, 'E', .5);
    c.position.y = 1.6;
    if (cutting) e.userData.sdf = { ...e.userData.sdf, operation: 'subtract', blend: 0 };
    const first = field([a, c]), second = field([c, e]), objects = [a, b, c, e, first, second];
    second.name = 'Field 2';
    const bends = () => deformers(c, objects).map(modifier => modifier.name);
    assert.deepEqual(bends(), ['Field 1', 'Field 2']);
    const tools = page(objects, { slice: false });
    tools.selection.select([a, b]);
    tools.circle(tools.pixel(0, 0), 45);
    assert.deepEqual([a, b, c, e, first, second].map(object => holder(object, objects)), cutting
      ? ['Group', 'Group', 'the scene', 'the scene', 'the scene', 'the scene'] : Array(6).fill('Group'), `cutter: ${cutting}`);
    assert.deepEqual(bends(), ['Field 1', 'Field 2'], `cutter: ${cutting}: C keeps both its bends`);
    const lost = /^Circle cut · ([^·]*) · Ctrl\+Z puts (it|them) back · Cutter added /.exec(tools.reports.at(-1))?.[1] ?? 'nothing';
    assert.equal(lost, cutting ? 'A is no longer bent by Field 1' : 'nothing', `cutter: ${cutting}: bends lost (the footer said: ${tools.reports.at(-1)})`);
  }
});

test('B: where the cut puts its cutter into the group the cut shapes share, nothing moves, and the footer says no bend is lost', () => {
  // The Field there names A and a cutter, so it may not go into a new group; but none is made, and A keeps its bend.
  // (The guard as first written said A had lost it.)
  const a = sphere(-.7, 'A', .5), b = sphere(.7, 'B', .5), ball = sphere(0, 'Bite', .35);
  ball.position.y = -1.05;
  ball.userData.sdf = { ...ball.userData.sdf, operation: 'subtract', blend: 0 };
  const cup = group('Cup', [a, b, ball]), bend = field([a, ball], cup), objects = [cup, a, b, ball, bend];
  const tools = page(objects, { slice: false });
  tools.circle(tools.pixel(0, 0), 45);
  assert.deepEqual([a, b, ball, bend].map(object => holder(object, objects)), ['Cup', 'Cup', 'Cup', 'Cup']);
  assert.deepEqual(deformers(a, objects).map(modifier => modifier.name), ['Field 1']);
  assert.match(tools.reports.at(-1), /^Circle cut · Cutter added to Cup, with the cut solids/);
  assert.doesNotMatch(tools.reports.at(-1), /no longer bent/);
});

test('B: a Field that would bring in the shape an instance copies from beside it stays where it is: the instance copies what it copied, and the footer names the shape that lost its bend', () => {
  // An instance with no source picked copies the first shape beside it: C, which the cut does not reach. Taken into the
  // cut's group with the Field, C stood beside the instance no longer, and its copy was gone without a word (on the
  // Slice release too). A source picked is copied wherever it stands, so there C comes in, as ever: both are tried.
  for (const picked of [false, true]) {
    const c = sphere(-3, 'C', .5), a = sphere(-.7, 'A', .5), b = sphere(.7, 'B', .5), copy = group('Instance 1', []), bend = field([a, c]), objects = [c, a, b, copy, bend];
    copy.userData = { kind: 'instance', shading: 'white', parentId: null, ...(picked ? { instanceSourceId: c.uuid } : {}) };
    copy.position.y = 2.5; copy.updateMatrixWorld();
    const copied = () => resolveInstanceSources(objects).get(copy)?.name ?? 'nothing';
    assert.equal(copied(), 'C', `picked: ${picked}`);
    const tools = page(objects, { slice: false });
    tools.selection.select([a, b]);
    tools.circle(tools.pixel(0, 0), 45);
    assert.equal(copied(), 'C', `picked: ${picked}: what the instance copies after the cut (the footer said: ${tools.reports.at(-1)})`);
    assert.deepEqual([a, b, c, bend, copy].map(object => holder(object, objects)), picked ? ['Group', 'Group', 'Group', 'Group', 'the scene']
      : ['Group', 'Group', 'the scene', 'the scene', 'the scene'], `picked: ${picked}`);
    assert.equal(/(^| · )A is no longer bent by Field 1 · Ctrl\+Z puts it back( · |$)/.test(tools.reports.at(-1)), !picked, `picked: ${picked}: ${tools.reports.at(-1)}`);
  }
});

// A shape that is not on show (hidden, or isolated out of view) is not cut by a cut that would reach it where it
// stands: in a group the cut takes in whole, in the group the cut shapes share, or beneath the one shape it cuts.
// Hidden, a shape takes no part, and shown again it was found cut; isolated out of view, it is part of the form, and
// nobody could see the cut reach it (the third review, 18 December: H lost 24.6% of itself, though nobody selected it
// or could see it). The cut cuts nothing, names it, and says what to do. Wrong cures tried, each failing a test: a
// check for hidden shapes alone (one isolated out of view is still cut), one made only where a selection limits the cut
// (with nothing selected, still cut), one made only for a group taken in whole (the group the cut shapes share still
// cut; so is a shape beneath the one cut), one that counts a hidden cutter as a shape, and one that stops at any shape
// not on show, reached or not (each a cut refused for nothing).
const { isolateSelection, applyObjectVisibility } = await load('object-visibility');
/** G holds A and H; C stands beside G. H is hidden, or isolated out of view (A and C isolated). */
function unseenScene(how) {
  const a = sphere(-2, 'A', .65), h = sphere(-.7, 'H', .45), c = sphere(1.9, 'C', .55), g = group('G', [a, h]);
  a.position.y = .1; h.position.y = -.1;
  for (const ball of [a, h]) ball.updateMatrixWorld();
  const objects = [g, a, h, c];
  if (how === 'hidden') h.userData.hidden = true; else isolateSelection([a, c], objects);
  applyObjectVisibility(objects);
  return { objects, a, h, c, g };
}
// (A Slice says so in its own words. Where a selection limits the cut, H shown would not be selected, and would stop
// the cut again for that: the words ask for its group whole as well.)
const unseenWords = (how, holder, { slice = false, limited = false } = {}) => `${slice ? 'Slice · Not sliced' : 'Line cut · Not cut'}: it would reach H too, which is ${
  how === 'hidden' ? 'hidden' : 'isolated out of view'} in ${holder} · Show it${limited ? ` and select ${holder} whole` : ''}, or take it out of ${holder}, and ${slice ? 'slice' : 'cut'} again`;
const shownAgain = (h, objects) => { delete h.userData.hidden; delete h.userData.isolatedOut; applyObjectVisibility(objects); };

test('a cut that would reach a shape hidden, or isolated out of view, in a group it takes in whole cuts nothing and says so: with a selection or without, cut or Slice', () => {
  for (const how of ['hidden', 'isolated']) for (const chosen of [false, true]) for (const slice of [false, true]) {
    const { objects, a, h, c, g } = unseenScene(how), tools = page(objects, { slice }), count = objects.length;
    const label = `${how}, ${chosen ? 'A and C selected' : 'nothing selected'}, ${slice ? 'Slice' : 'Line cut'}`;
    tools.selection.select(chosen ? [a, c] : []);
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.equal(tools.reports.at(-1), unseenWords(how, 'G', { slice, limited: chosen }), label);
    assert.equal(objects.length, count, `${label}: nothing added`);
    assert.deepEqual([holder(a, objects), holder(h, objects), holder(c, objects)], ['G', 'G', 'the scene'], `${label}: nothing moved`);
    // Done as it says (H shown, and with a selection G selected whole), the cut goes ahead: no other refusal follows.
    shownAgain(h, objects);
    tools.selection.select(chosen ? [g, c] : []);
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.match(tools.reports.at(-1), slice ? /^Slice · Group is two pieces now/ : /^Line cut · Cutter added to Group/, `${label}, as it says`);
  }
});

test('nor where the cutter would go into the group the cut shapes share, with a shape there not on show', () => {
  // G holds A, H and B, and the cut crosses all three, nothing selected: the cutter would go into G (as on the live site).
  for (const how of ['hidden', 'isolated']) {
    const a = sphere(-1.4, 'A', .5), h = sphere(0, 'H', .5), b = sphere(1.4, 'B', .5), g = group('G', [a, h, b]), objects = [g, a, h, b];
    if (how === 'hidden') h.userData.hidden = true; else isolateSelection([a, b], objects);
    applyObjectVisibility(objects);
    const tools = page(objects, { slice: false }), count = objects.length;
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.equal(tools.reports.at(-1), unseenWords(how, 'G'), how);
    assert.equal(objects.length, count, `${how}: nothing added`);
  }
});

test('nor where the cutter would go beneath the one shape cut, with a hidden shape beneath it', () => {
  // H beneath A, the one shape the cut reaches: the cutter would go beneath A, and cut its branch. (Hidden only:
  // isolating A isolates what is beneath it with it.)
  const a = sphere(0, 'A', 1), h = sphere(.3, 'H', .4), objects = [a, h];
  h.userData.parentId = a.uuid; h.userData.hidden = true;
  applyObjectVisibility(objects);
  const tools = page(objects, { slice: false }), count = objects.length;
  tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
  assert.equal(tools.reports.at(-1), unseenWords('hidden', 'A'));
  assert.equal(objects.length, count, 'nothing added');
});

test('a shape not on show that the cut does not reach, and a hidden cutter, do not stop a cut', () => {
  // H hidden, wholly on the side of the line that is kept: the cut is made as before.
  {
    const { objects, h } = unseenScene('hidden');
    h.position.y = -2; h.updateMatrixWorld();
    const tools = page(objects, { slice: false });
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.match(tools.reports.at(-1), /^Line cut · Cutter added to Group, a new group holding the cut solids/);
  }
  // H hidden on the side that is cut away, but far along the line, beyond the cutter's box (the review of 19 December:
  // all beyond the line was taken for what the cutter reaches, and the cut was refused for it). Nearer, within the box,
  // it still stops the cut. (A and C selected, as in the review.)
  for (const [x, stops] of [[40, false], [12, false], [6, true]]) {
    const a = sphere(-2, 'A', .65), h = sphere(x, 'H', .45), c = sphere(1.9, 'C', .55), g = group('G', [a, h]);
    a.position.y = .1; h.position.y = .6;
    for (const ball of [a, h]) ball.updateMatrixWorld();
    h.userData.hidden = true;
    const objects = [g, a, h, c];
    applyObjectVisibility(objects);
    const tools = page(objects, { slice: false });
    tools.selection.select([a, c]);
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.match(tools.reports.at(-1), stops ? /^Line cut · Not cut: it would reach H too/ : /^Line cut · Cutter added to Group/, `H at x = ${x}`);
  }
  // A hidden cutter in G, which the cut reaches: a hidden cutter cuts nothing, and is not cut.
  {
    const a = sphere(-2, 'A', .65), c = sphere(1.9, 'C', .55), g = group('G', [a]), hidden = bite('Hidden bite', -1.4, g);
    hidden.userData.hidden = true;
    const objects = [g, a, hidden, c];
    applyObjectVisibility(objects);
    const tools = page(objects, { slice: false });
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.match(tools.reports.at(-1), /^Line cut · Cutter added to Group, a new group holding the cut solids/);
  }
});

// The refusals' words (the review of 19 December): one refusal names all that stops the cut, and what to do, so that
// done, the cut goes ahead (told one at a time, the owner did as the first said and met a second); a shape a Field
// brings in says so; a Slice speaks as a Slice. Wrong cures tried, each failing a test: the two refusals as they were,
// one after the other; both named but the advice of the first alone; the Field's shape named with no reason, or as in
// a group of its own ("is in H").
test('a cut stopped for a shape not selected and one hidden says so of both at once: done as it says, the cut goes ahead', () => {
  for (const slice of [false, true]) {
    // G holds A, B and a hidden H; A and C selected.
    const a = sphere(-2.2, 'A', .5), b = sphere(-1.2, 'B', .4), h = sphere(-.4, 'H', .3), c = sphere(2, 'C', .5), g = group('G', [a, b, h]);
    h.userData.hidden = true;
    const objects = [g, a, b, h, c], count = objects.length;
    applyObjectVisibility(objects);
    const tools = page(objects, { slice });
    tools.selection.select([a, c]);
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.equal(tools.reports.at(-1), `${slice ? 'Slice · Not sliced' : 'Line cut · Not cut'}: it would reach B too, which is not selected but is in G, and H, which is hidden in G`
      + ` · Select G whole, or nothing; show H, or take H out of G; then ${slice ? 'slice' : 'cut'} again`);
    assert.equal(objects.length, count, 'nothing added');
    shownAgain(h, objects);
    tools.selection.select([g, c]);
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.match(tools.reports.at(-1), slice ? /^Slice · Group is two pieces now/ : /^Line cut · Cutter added to Group/, 'as it says');
  }
});

// A shape not selected in a group a Line cut must take whole is judged by all that lies beyond the line, the side it
// cuts away and the line drawn on, not by the cutter's box: a cut of the group whole would reach it. Where the box,
// sized to what is selected, does not meet it, the refusal said "it would reach" it all the same (the review of 19
// December). It says where it lies now; where the box meets it, as before. Wrong cures tried, each failing a test: the
// words as they were; such a shape judged by the box (the cut then goes ahead); the new words for every shape not
// selected (the test above fails).
test('a shape not selected that the Line\'s box does not meet is said to lie beyond the line, not to be reached', () => {
  for (const slice of [false, true]) {
    // Pot holds Body and Far, 9 along the line; Other stands outside Pot. Body and Other selected.
    const body = sphere(-.6, 'Body', .9), other = sphere(1.2, 'Other', .45), far = sphere(9, 'Far', .3), pot = group('Pot', [body, far]);
    const objects = [pot, body, other, far], count = objects.length, tools = page(objects, { slice });
    tools.selection.select([body, other]);
    tools.cut(tools.pixel(-4, 0), tools.pixel(4, 0));
    assert.equal(tools.reports.at(-1), `${slice ? 'Slice · Not sliced' : 'Line cut · Not cut'}: Far, which is not selected but is in Pot, lies beyond the line too`
      + ` · Select Pot whole, or nothing, and ${slice ? 'slice' : 'cut'} again`);
    assert.equal(objects.length, count, 'nothing added');
    // Done as it says, the cut goes ahead, and reaches Far.
    tools.selection.select([pot, other]);
    tools.cut(tools.pixel(-4, 0), tools.pixel(4, 0));
    assert.match(tools.reports.at(-1), slice ? /^Slice · Group is two pieces now/ : /^Line cut · Cutter added to Group/, 'as it says');
  }
  // With shapes the box meets, both are said: those it would reach, then those beyond the line.
  const a = sphere(-2.2, 'A', .5), b = sphere(-1.2, 'B', .4), h = sphere(-.4, 'H', .3), c = sphere(2, 'C', .5), far = sphere(12, 'Far', .3), g = group('G', [a, b, h, far]);
  h.userData.hidden = true;
  const objects = [g, a, b, h, far, c];
  applyObjectVisibility(objects);
  const tools = page(objects, { slice: false });
  tools.selection.select([a, c]);
  tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
  assert.equal(tools.reports.at(-1), 'Line cut · Not cut: B and Far are in G but not selected; it would reach H too, which is hidden in G'
    + ' · Select G whole, or nothing; show H, or take H out of G; then cut again');
});

// Several shapes not selected in one group are said in one clause (the third review: Near, then Far and Farther, each
// "not selected but is in Pot", pushed what to do past the footer's 190 characters). Wrong cures tried, each failing:
// each named with its reason (as before); the clause for all shapes not selected wherever they are.
test('several shapes not selected in one group are said at once, and what to do stays in the footer\'s view', () => {
  for (const slice of [false, true]) {
    // The review's scene: Pot holds Body, Near (which the Line's box meets), and Far and Farther along the line beyond
    // it; Other stands outside Pot. Body and Other selected.
    const body = sphere(-.6, 'Body', .9), other = sphere(1.2, 'Other', .45), far = sphere(9, 'Far', .3), farther = sphere(11, 'Farther', .3), near = sphere(.2, 'Near', .2);
    near.position.y = -.1;
    const pot = group('Pot', [body, far, farther, near]), objects = [pot, body, other, far, farther, near];
    applyObjectVisibility(objects);
    const tools = page(objects, { slice });
    tools.selection.select([body, other]);
    tools.cut(tools.pixel(-4, 0), tools.pixel(4, 0));
    const line = tools.reports.at(-1), verb = slice ? 'slice' : 'cut';
    // (In the Scene list's order.)
    assert.equal(line, `${slice ? 'Slice · Not sliced' : 'Line cut · Not cut'}: Far, Farther and Near are in Pot but not selected · Select Pot whole, or nothing, and ${verb} again`);
    assert.ok(line.length <= 190, `in the footer's view: ${line.length} characters`);
  }
  // Not selected in two groups: a clause for each group's.
  const a = sphere(-2.2, 'A', .5), b = sphere(-1.2, 'B', .4), b2 = sphere(-1.6, 'B2', .2), c = sphere(2, 'C', .5), d = sphere(1.2, 'D', .4), d2 = sphere(1.6, 'D2', .2);
  const g = group('G', [a, b, b2]), k = group('K', [c, d, d2]), objects = [g, a, b, b2, k, c, d, d2];
  applyObjectVisibility(objects);
  const tools = page(objects, { slice: false });
  tools.selection.select([a, c]);
  tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
  assert.equal(tools.reports.at(-1), 'Line cut · Not cut: B and B2 are in G but not selected; D and D2 are in K but not selected · Select G whole, or nothing; select K whole, or nothing; then cut again');
});

test('a shape a Field brings into a cut, hidden or not selected, is named with the Field that brings it', () => {
  // A Field at the scene's root bends A and H; A and C selected; H stands on the side the Line cuts away.
  for (const shown of [false, true]) {
    const a = sphere(-2, 'A', .65), h = sphere(-2, 'H', .45), c = sphere(1.9, 'C', .55);
    h.position.y = 1.2; h.updateMatrixWorld();
    if (!shown) h.userData.hidden = true;
    const bend = field([a, h]), objects = [a, h, c, bend], count = objects.length;
    applyObjectVisibility(objects);
    const tools = page(objects, { slice: false });
    tools.selection.select([a, c]);
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.equal(tools.reports.at(-1), shown ? 'Line cut · Not cut: it would reach H too, which is not selected but Field 1 bends it with A · Select it too, or nothing, and cut again'
      : 'Line cut · Not cut: it would reach H too, which is hidden, and Field 1 bends it with A · Show it, select it too, and cut again');
    assert.equal(objects.length, count, 'nothing added');
    shownAgain(h, objects);
    tools.selection.select([a, c, h]);
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.match(tools.reports.at(-1), /^Line cut · Cutter added to Group/, 'as it says');
  }
});

test('a Slice says what became of it as a Slice', () => {
  // H hidden beneath A, the one shape the Slice reaches.
  {
    const a = sphere(0, 'A', 1), h = sphere(.3, 'H', .4), objects = [a, h];
    h.userData.parentId = a.uuid; h.userData.hidden = true;
    applyObjectVisibility(objects);
    const tools = page(objects, { slice: true });
    tools.cut(tools.pixel(-4, .05), tools.pixel(4, .05));
    assert.equal(tools.reports.at(-1), unseenWords('hidden', 'A', { slice: true }));
  }
  // A line that misses what is selected.
  {
    const a = sphere(0, 'A', 1), objects = [a], tools = page(objects, { slice: true });
    tools.selection.select([a]);
    tools.cut(tools.pixel(-4, 2.5), tools.pixel(4, 2.5));
    assert.equal(tools.reports.at(-1), 'Slice · The line missed the solids to slice');
  }
});
