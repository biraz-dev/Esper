import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, converted, field, lattice, group, isSDF, withDescendants, deformers } from './slice-kit.mjs';
import { scenePage } from './group-kit.mjs';
import { drawTool } from './draw-kit.mjs';
import { slicedSolids } from './slice-export-kit.mjs';
import { NEAR, carried, cutterOf, form, judge, mayJoin, named, pull, pulls, spread } from './pulled-kit.mjs';

// Cuts, Slices and drawn shapes on several shapes that were pulled together, and what a later pull, a move or Ungroup makes
// of them (31 December; cut-bent.test.mjs has the plain rule, on one ball: what is drawn on a form is not bent by what bent
// the form already). A pull on several shapes takes them into a group and leaves its Field there, so what bends a shape can
// stand outside it, and a cut can go into the group and not beneath the shape.
const { sdfDisplayBends } = await load('sdf');
const { PREVIEW_WARPS } = await load('sdf-warp');
const { sdfSeed } = await load('sdf');
const { plainSurface } = await load('sdf-primitives');

/** Two balls that overlap, hard against each other, pulled up together from between them: the scene, its commands (`scene`) and its
 * cut tools (`tools`). The group the pull took them into is what is selected, as on the page. */
function pair({ slice = false, more = [], options } = {}) {
  const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), objects = [a, b, ...more];
  for (const mesh of objects) { mesh.userData.sdf.blend = 0; mesh.material = new THREE.MeshMatcapMaterial(); }
  const scene = scenePage(objects), made = pulls(scene, objects, [a, b], { at: [0, .8, 0], move: [0, 1.4, 0], radius: 1.3, ...options }), tools = page(objects, { slice });
  tools.selection.select(scene.selected());
  return { a, b, objects, scene, tools, set: made.owner, first: made.bend };
}
const ROUND = spread(5000, [-1.6, .2, -1.1], [1.6, 2.6, 1.1]);
const names = list => list.map(object => object.name);
/** The form of `objects` that `held` and what stands beneath them show. */
const shown = (objects, held, samples) => form(objects, samples, withDescendants(held, objects));

test('a cut across two shapes pulled together goes into their group, and lies where it was drawn; a Slice parts them there', () => {
  // (Wrong versions seen to fail here: only a cut beneath a single shape kept off the pull; or a cut's, and a Slice's of one shape.)
  const cut = pair(), before = form(cut.objects, ROUND);
  cut.tools.cut(cut.tools.pixel(-1.9, 1.6), cut.tools.pixel(1.9, 1.6));
  assert.match(cut.tools.reports.at(-1), /Cutter added to .*, with the cut solids/);
  assert.equal(cutterOf(cut.objects).userData.parentId, cut.set.uuid);
  judge(before, form(cut.objects, ROUND), ROUND, (x, y) => 1.6 - y, 'cut');
  const sliced = pair({ slice: true }); sliced.tools.cut(sliced.tools.pixel(-1.9, 1.6), sliced.tools.pixel(1.9, 1.6));
  const piece = sliced.objects.find(object => object.userData.sourceId === sliced.set.uuid); assert.ok(piece, sliced.tools.reports.at(-1));
  judge(before, shown(sliced.objects, [sliced.set], ROUND), ROUND, (x, y) => 1.6 - y, 'the pieces that were there');
  judge(before, shown(sliced.objects, [piece], ROUND), ROUND, (x, y) => y - 1.6, 'their other sides');
});

test('a piece sliced off one of several shapes pulled together keeps its shape as it is moved away', () => {
  // Its clay had the pull that stood in the group, and its cutter had not: moved, it came out of that pull and went with its
  // cutter, and nothing of it was left. (Wrong versions seen to fail here: no copy of the pull beneath the piece; the piece
  // bent by the first one as well, twice as far; its cutter bent by the copy.)
  for (const over of ['the group\'s pull', 'a pull beside it that names it']) {
    const a = sphere(-.9, 'A'), b = sphere(1, 'B', .5), objects = [a, b]; a.userData.sdf.blend = b.userData.sdf.blend = 0;
    let first; if (over === 'the group\'s pull') first = pulls(scenePage(objects), objects, [a, b], { at: [-.9, .9, 0], move: [0, 1.4, 0], radius: .9 }).bend;
    else objects.push(first = pull(null, [a], { at: [-.9, .9, 0], move: [0, 1.4, 0], radius: .9 }));
    const samples = spread(6000, [-2, .3, -1.1], [.2, 2.6, 1.1]), before = form(objects, samples), others = spread(2000, [.4, -.6, -.6], [1.6, .6, .6]), was = form(objects, others);
    const tools = page(objects); tools.selection.select([a]); tools.cut(tools.pixel(-2.4, 1.1), tools.pixel(.2, 1.1));
    const piece = objects.find(object => object.userData.sourceId === a.uuid); assert.ok(piece, tools.reports.at(-1)); assert.deepEqual(names(tools.selected()), [piece.name]);
    const below = () => shown(objects, [a], samples), above = () => shown(objects, [piece], samples);
    judge(before, below(), samples, (x, y) => 1.1 - y, `${over}: the piece that was there`); judge(before, above(), samples, (x, y) => y - 1.1, `${over}: its other side`);
    // Moved up and to the side, with all it holds, as W moves it.
    const held = above(), move = [.4, 2, -.3]; for (const object of [piece, ...withDescendants([piece], objects)].filter((object, i, all) => all.indexOf(object) === i)) { object.position.add(new THREE.Vector3(...move)); object.updateMatrixWorld(true); }
    const now = shown(objects, [piece], samples.map((value, i) => value + move[i % 3])); let told = 0, wrong = 0;
    for (let k = 0; k < held.length; k++) if (Math.abs(held[k]) > NEAR) { if (held[k] < 0) told++; if (held[k] < 0 !== now[k] < 0) wrong++; }
    assert.ok(told > 100, `${told} samples lie in the piece`); assert.equal(wrong, 0, `${over}: the piece is what it was, moved`);
    judge(before, below(), samples, (x, y) => 1.1 - y, `${over}: the piece that was there, still`);
    // What bends what: the first pull all it did but the new piece, whose cutter nothing bends.
    const [own, ...rest] = deformers(piece, objects), cutters = objects.filter(object => isSDF(object) && object.userData.sdf.operation !== 'union');
    assert.deepEqual(rest, []); assert.notEqual(own, first); assert.equal(own.userData.parentId, piece.uuid); assert.deepEqual(own.userData.field, first.userData.field);
    assert.deepEqual(first.userData.fieldTargets, over === 'the group\'s pull' ? null : [a.uuid], 'it names what it did'); assert.deepEqual(deformers(a, objects), [first]); assert.equal(cutters.length, 2); for (const cutter of cutters) assert.deepEqual(deformers(cutter, objects), []);
    assert.deepEqual([...form(objects, others)], [...was], `${over}: the other ball is as it was`);
  }
});

test('the same with a Lattice beside it, and with two pulls, one inside the other: each piece has what bent it, in the order it did', () => {
  const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), set = group('Set', [a, b]), cage = lattice([a], set, [0, .4, 0]), own = pull(a, null, { name: 'Own' }), all = pull(set, null, { name: 'All' });
  const guest = sphere(3, 'Guest', .3); guest.userData.parentId = all.uuid;
  const objects = [set, a, b, cage, own, all, guest], tools = page(objects); tools.selection.select([a]); tools.cut(tools.pixel(-2, .3), tools.pixel(.8, .3));
  const piece = objects.find(object => object.userData.sourceId === a.uuid); assert.ok(piece, tools.reports.at(-1));
  // (Wrong version seen to fail here: what stands beneath a pull copied with it, a ball that the Slice had nothing to do with.)
  assert.equal(objects.filter(object => object.userData.sourceId === guest.uuid).length, 0, 'what stands beneath a pull is not copied with it');
  assert.deepEqual(names(deformers(a, objects)).sort(), ['All', 'Lattice 1', 'Own']);
  const copies = deformers(piece, objects); assert.equal(copies.length, 3); assert.ok(copies.every(bend => bend.userData.parentId === piece.uuid && ![cage, own, all].includes(bend)));
  // (Wrong version seen to fail here: the copies as they were found, the form's own first, so that a shape pulled alone and then with
  // its group had the two the other way about on its other side.)
  assert.deepEqual(copies.map(bend => bend.userData.sourceId), deformers(a, objects).map(bend => bend.uuid), 'in the order they bend');
  // The piece's own pulls, pieces of no form themselves, bend all of it: they name nothing.
  assert.deepEqual(copies.map(bend => bend.userData.fieldTargets ?? bend.userData.lattice?.targets ?? null), [null, null, null]);
  assert.deepEqual(names(deformers(b, objects)), ['All']);
});

test('a Field or a Lattice that is not shaped yet has bent nothing: it bends the cut with the form once it is', () => {
  // (Wrong version seen to fail here: every bend named, shaped or not, so that a Field put over a ball, and shaped only after a
  // cut, carried the ball out through the cut's face.)
  for (const kind of ['field', 'lattice']) {
    const ball = sphere(0, 'Ball'), objects = [ball], scene = scenePage(objects); ball.material = new THREE.MeshMatcapMaterial(); objects.push(pull(ball, null));
    scene.select([ball]); scene.add(kind); const later = objects.at(-1); assert.equal(later.userData.kind, kind);
    const tools = page(objects, { slice: false }); tools.selection.select([ball]); tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7));
    const cutter = cutterOf(objects); assert.deepEqual(cutter.userData.unbentBy, [named(objects, 'Soft move 1').uuid], `${kind}: what bent the ball by then, and no more`);
    assert.deepEqual(deformers(cutter, objects), [later]); assert.deepEqual(names(deformers(ball, objects)).sort(), ['Soft move 1', later.name].sort());
    // Sliced: one beside it that names it is set to bend both sides, so that the two still meet once it is shaped.
    const other = sphere(0, 'Ball'), waiting = kind === 'field' ? field([other]) : lattice([other], null, [0, 0, 0]), slicing = [other, waiting], tool = page(slicing);
    if (kind === 'field') waiting.userData.field = { ...waiting.userData.field, translation: [0, 0, 0] };
    tool.selection.select([other]); tool.cut(tool.pixel(-3, 0), tool.pixel(3, 0)); const piece = slicing.find(object => object.userData.sourceId === other.uuid); assert.ok(piece, tool.reports.at(-1));
    const cutters = slicing.filter(object => isSDF(object) && object.userData.sdf.operation !== 'union'); assert.equal(slicing.length, 5, 'no copy of it is made');
    for (const mesh of [other, piece, ...cutters]) assert.deepEqual(deformers(mesh, slicing), [waiting], `${kind}: ${mesh.name}`);
  }
});

test('a Field that only turns or only scales the form has bent it, and one at no Strength has not', () => {
  // (Wrong versions seen to fail here: a Field shaped only where it moves the form; the Strength not asked.)
  const still = { translation: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], strength: 1 };
  for (const [what, set, bent] of [['a turn', { rotation: [0, 0, 40] }, true], ['a scale', { scale: [1.4, 1, 1] }, true], ['a move at no Strength', { translation: [0, 1, 0], strength: 0 }, false]]) {
    const ball = sphere(0, 'Ball'), bend = pull(ball, null), objects = [ball, bend], tools = page(objects, { slice: false }); bend.userData.field = { ...bend.userData.field, ...still, ...set };
    tools.selection.select([ball]); tools.cut(tools.pixel(-3, .5), tools.pixel(3, .5)); const cutter = cutterOf(objects); assert.ok(cutter, tools.reports.at(-1));
    assert.deepEqual(deformers(cutter, objects), bent ? [] : [bend], what);
  }
});

test('what is named is what bends the form there, and nothing else in the scene', () => {
  // (Wrong version seen to fail here: every Field of the scene named, so that one brought to the form later passed the cut by.)
  const ball = sphere(0, 'Ball'), far = sphere(3, 'Far', .4), own = pull(ball, null), elsewhere = pull(far, null, { at: [3, .4, 0], move: [0, .3, 0], radius: .5, name: 'Soft move 2' }), objects = [ball, far, own, elsewhere], tools = page(objects, { slice: false });
  tools.selection.select([ball]); tools.cut(tools.pixel(-2, 1.7), tools.pixel(2, 1.7)); const cutter = cutterOf(objects);
  assert.deepEqual(cutter.userData.unbentBy, [own.uuid]);
  elsewhere.userData.parentId = ball.uuid; assert.deepEqual(deformers(cutter, objects), [elsewhere], 'put beneath the ball, it bends the ball as cut');
});

test('after a cut across several shapes the next pull takes the cut along, with what the page leaves chosen and with the shapes chosen anew', () => {
  // The cutter stood beside the shapes in their group and was not chosen: the pull was of "only" the two, and went through the
  // cut's face. (Wrong versions seen to fail here: a cutter counted as a shape left out; a group chosen with a shape beside it
  // let go of by the cut.)
  const samples = spread(5000, [-1.5, -.4, -1.1], [1.5, 2.3, 1.1]);
  for (const pulledBefore of [false, true]) for (const held of ['two shapes', 'a group', 'a group and a shape']) for (const anew of [false, true]) {
    const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), set = held === 'two shapes' ? null : group('Set', held === 'a group' ? [a, b] : [a]), objects = [...(set ? [set] : []), a, b], label = `${held}${pulledBefore ? ', pulled before' : ''}${anew ? ', the shapes chosen anew' : ''}`;
    for (const mesh of [a, b]) mesh.userData.sdf.blend = 0;
    const rows = held === 'a group' ? [set] : held === 'two shapes' ? [a, b] : [set, b], scene = scenePage(objects), tools = page(objects, { slice: false }); let chosen = rows;
    if (pulledBefore) { pulls(scene, objects, chosen, { at: [0, .8, 0], move: [0, .8, 0], radius: 1.3 }); if (rows.length > 1) chosen = scene.selected(); }
    tools.selection.select(chosen); tools.cut(tools.pixel(-1.9, .6), tools.pixel(1.9, .6)); assert.match(tools.reports.at(-1), /Cutter added/);
    assert.equal(cutterOf(objects).userData.parentId, rows.at(-1) === set ? set.uuid : b.userData.parentId); assert.deepEqual(names(tools.selected()), names(chosen), `${label}: what was chosen is still`);
    const cut = form(objects, samples), second = pulls(scene, objects, anew ? rows : tools.selected(), { at: [0, .6, 0], move: [.2, 1, 0], radius: 1.2 });
    assert.equal(second.only, null, label); assert.ok(!/Only/.test(second.said), `${label}: ${second.said}`);
    assert.deepEqual(deformers(cutterOf(objects), objects), [second.bend], `${label}: the cut goes with the second pull alone`);
    // The form is the form as cut, carried.
    const now = form(objects, carried(samples, second.bend)); let moved = 0, wrong = 0;
    for (let k = 0; k < cut.length; k++) if (Math.abs(cut[k]) > 2 * NEAR && Math.abs(now[k]) > NEAR / 2) { if (cut[k] < 0) moved++; if (cut[k] < 0 !== now[k] < 0) wrong++; }
    assert.ok(moved > 200, `${label}: ${moved} samples lie in it`); assert.equal(wrong, 0, `${label}: samples that the pull did not carry with the clay`);
  }
});

test('a nudge joins no pull that something was drawn after, wherever that stands beneath the group, and whatever it is', () => {
  // (Wrong versions seen to fail here: only what stands straight beneath the group asked; only cutters asked.)
  const inner = pair(); inner.tools.selection.select([inner.a]);
  assert.equal(mayJoin(inner.objects, inner.first, inner.set), true, 'the pull just made');
  inner.tools.cut(inner.tools.pixel(-1.9, .2), inner.tools.pixel(-1.3, .2)); assert.equal(cutterOf(inner.objects).userData.parentId, inner.a.uuid, 'a cut beneath one shape of the group');
  assert.equal(mayJoin(inner.objects, inner.first, inner.set), false);
  const drawn = pair(), tool = drawTool('centre', drawn.objects); tool.chooseDrawShape('sphere');
  tool.place({ position: new THREE.Vector3(1.6, 0, 0), orientation: new THREE.Quaternion() }, .3, drawn.b).commit(.3);
  assert.equal(tool.registered[0].userData.parentId, drawn.set.uuid); assert.equal(mayJoin(drawn.objects, drawn.first, drawn.set), false, 'a ball drawn on the group');
});

test('a Cage drawn on the surface of a pulled group stays where it was drawn, as any shape does', () => {
  // (Wrong version seen to fail here: Cages left out.)
  const { objects, first, set, b } = pair(), tool = drawTool('centre', objects); tool.chooseDrawShape('cage:handle');
  tool.place({ position: new THREE.Vector3(1.6, 0, 0), orientation: new THREE.Quaternion() }, .3, b).commit(.3);
  const [cage] = tool.registered; assert.equal(cage.userData.kind, 'sdf-cage'); assert.equal(cage.userData.parentId, set.uuid);
  assert.deepEqual(cage.userData.unbentBy, [first.uuid]); assert.deepEqual(deformers(cage, objects), []);
});

test('the cut tools go by a converted shape as a pull has drawn it out too', () => {
  // (Wrong version seen to fail here: a converted shape's box taken as at rest.)
  const ball = converted('Ball'), objects = [ball, pull(ball, null)], tools = page(objects, { slice: false }), box = tools.handed().getBounds();
  assert.ok(box.max.y >= 2.4 && box.max.y < 2.85, `the horn's top: ${box.max.y}`); assert.ok(box.min.y > -1.05);
  objects.push(sphere(3, 'Far', .4)); tools.cut(tools.pixel(-.5, 1.9), tools.pixel(.5, 1.9)); assert.match(tools.reports.at(-1), /Cutter added beneath Ball/);
});

test('taken out of their group, shapes that were cut together are pulled together again', () => {
  // The first pull named the cutter it does not bend, from Ungroup on, and that tied it to its place: the next pull was refused.
  // (Wrong version seen to fail here: the cut named again. So a pull never names what was drawn on the form after it, and
  // what goes by its names need not ask.)
  const { a, b, objects, scene, tools, first } = pair({ options: { move: [0, .8, 0] } }); tools.cut(tools.pixel(-3, .8), tools.pixel(3, .8));
  const cutter = cutterOf(objects); scene.select([objects.find(object => object.uuid === a.userData.parentId)]); scene.ungroup();
  assert.deepEqual([a, b, cutter].map(object => object.userData.parentId), [null, null, null]);
  assert.deepEqual(names(objects.filter(object => first.userData.fieldTargets.includes(object.uuid))), ['A', 'B'], 'the pull names the two it bends, not the cut');
  const second = pulls(scene, objects, [a, b], { at: [0, .9, 0], move: [0, .3, 0], radius: 1 });
  assert.equal(first.userData.parentId, second.owner.uuid, 'the first pull goes with them'); assert.deepEqual(names(deformers(a, objects)), ['Soft move 1', 'Soft move 2']); assert.deepEqual(names(deformers(b, objects)), ['Soft move 1', 'Soft move 2']);
});

test('the display draws a pulled group that was sliced, and sliced again: the pieces\' own pulls are one until a piece is pulled', () => {
  // (Wrong version seen to fail here: the pulls told apart by which they are alone, so that three pieces went by their meshes.)
  const { a, objects, tools, set } = pair({ slice: true }), sets = () => { for (const mesh of objects) mesh.updateMatrixWorld(true); return Math.max(...sdfDisplayBends(objects, new Set(objects.filter(isSDF))).map(({ warps }) => warps.length)); };
  for (const [height, most] of [[.4, 2], [.8, 1], [1.2, 1]]) {
    tools.selection.select([a]); tools.cut(tools.pixel(-1.9, height), tools.pixel(.5, height)); assert.match(tools.reports.at(-1), /two pieces now/, `at ${height}`);
    assert.ok(sets() <= most && most <= PREVIEW_WARPS, `sliced at ${height}: ${sets()} sets of bends`);
  }
  objects.push(pull(set, null, { at: [-.6, 1.2, 0], move: [0, .3, 0], radius: .6, name: 'Soft move 9' })); assert.equal(sets(), 2, 'and all pulled again as one, the cuts with them');
});

test('a sliced form is written as two solids where no pull has reached a piece\'s cut, and as one where any has', async () => {
  // Pulled over the cut, a piece's clay lay over the other piece's side, and that solid was given it: a loose lump of the one in
  // the other's file. Which piece it happened to hung on the cutters' ids. (Wrong versions seen to fail here: only the cutter
  // that stands for the pair asked; no cutter asked; and, for the last scene, any pull on a piece taken for one that reaches.)
  const LOW = '00000000-0000-4000-8000-000000000000', HIGH = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
  const rename = (object, objects, wanted) => {
    const was = object.uuid; object.uuid = wanted;
    for (const other of objects) { if (other.userData.parentId === was) other.userData.parentId = wanted; if (other.userData.unbentBy) other.userData.unbentBy = other.userData.unbentBy.map(id => id === was ? wanted : id); }
  };
  for (const [at, move, solids] of [[[.75, .6, 0], [-1.5, 1.5, 0], 0], [[.1, .5, 0], [-.6, 0, 0], 0], [[.95, 0, 0], [.6, 0, 0], 2]]) for (const which of ['the first piece', 'the other side']) for (const [one, two] of [[LOW, HIGH], [HIGH, LOW]]) {
    const ball = sphere(0, 'Ball'), objects = [ball, pull(ball, null, { at: [0, -1, 0], move: [0, -.6, 0], radius: 1 })], tools = page(objects); ball.userData.sdf.blend = 0;
    tools.selection.select([ball]); tools.cut(tools.pixel(0, 2.5), tools.pixel(0, -2.5)); const other = objects.find(object => object.userData.sourceId === ball.uuid); assert.ok(other, tools.reports.at(-1));
    const cutters = objects.filter(object => isSDF(object) && object.userData.sdf.operation !== 'union'); rename(cutters[0], objects, one); rename(cutters[1], objects, two);
    assert.equal(await slicedSolids(objects), 2, 'pulled and then sliced, it is written as two');
    const pulled = which === 'the first piece' ? ball : other, side = shown(objects, [pulled], Float32Array.of(-.5, 0, 0))[0] < 0 ? -1 : 1;
    objects.push(pull(pulled, null, { at: [side * at[0], at[1], 0], move: [side * move[0], move[1], 0], radius: .6, name: 'Soft move 2' }));
    assert.equal(await slicedSolids(objects), solids, `${which} pulled at ${at} by ${move}`);
  }
});

/** A ball with a horn drawn out of it to the upper right, by a pull through its middle that way, `long` across and up. */
function slanting(long = 1) {
  const ball = sphere(0, 'Ball'), bend = field([ball]); bend.geometry = sdfSeed();
  bend.userData.field = { radius: .8, strength: 1, translation: [long, long, 0], rotation: [0, 0, 0], scale: [1, 1, 1], flow: true }; bend.position.set(.64, .64, 0); bend.updateMatrixWorld();
  return { ball, objects: [ball, bend] };
}
test('a Slice drawn in the air beside a horn, within the box about it, says that there is nothing to part', () => {
  // It said "two pieces now", and one of the two was empty. (Millimetres on the page, 25 to one here. Wrong versions seen to fail
  // here: any bent shape taken as reached; the shape asked as it stands at rest; its triangles asked by their middles alone, or
  // taken as reached where they are too large to tell; its first bend alone; the shape where it was made, not where it stands.)
  const NOTHING = /does not cross the solids: nothing to part/, TWO = /two pieces now/;
  const says = (draw, wanted, told) => { const { ball, objects } = slanting(), tools = page(objects), count = objects.length; tools.selection.select([ball]); draw(tools); assert.match(tools.reports.at(-1), wanted, told); assert.equal(objects.length > count, wanted === TWO, told); };
  for (const [x, y, radius, wanted] of [[38, 12, 5, NOTHING], [12, 38, 5, NOTHING], [-15, 35, 5, NOTHING], [30, 30, 5, TWO], [0, 0, 5, TWO], [20, -20, 5, TWO], [44, 44, 3, TWO], [38, 12, 12, TWO], [24, -6, 3, TWO], [30, 10, 3, TWO]])
    says(tools => tools.circle(tools.pixel(x / 25, y / 25), radius / 25 * 100), wanted, `a circle of ${radius} mm at ${x}, ${y}`);
  for (const [from, to, wanted] of [[[1.8, -2], [1.8, 2], NOTHING], [[-2, .5], [2, 2.6], NOTHING], [[-2, 1.75], [2, 1.75], TWO], [[-2, 1.6], [2, 1.6], TWO]])
    says(tools => tools.cut(tools.pixel(...from), tools.pixel(...to)), wanted, `a line from ${from} to ${to}`);
  // A small hole through a horn drawn out long, whose triangles are long too.
  { const { ball, objects } = slanting(4), tools = page(objects); tools.selection.select([ball]); tools.circle(tools.pixel(3.11, 3.11), 4); assert.match(tools.reports.at(-1), TWO, 'a hole of 1 mm through a long horn'); }
  // Two horns, the second drawn out to the upper left; and the ball moved, half as large, with its horn.
  for (const [x, y, wanted] of [[-1.3, 1.3, TWO], [0, 1.5, NOTHING], [1.3, 1.3, TWO]]) {
    const { ball, objects } = slanting(), tools = page(objects), left = slanting().objects[1]; left.userData.fieldTargets = [ball.uuid]; left.userData.field.translation = [-1, 1, 0]; left.position.x = -.64; left.updateMatrixWorld(); objects.push(left);
    tools.selection.select([ball]); tools.circle(tools.pixel(x, y), 12); assert.match(tools.reports.at(-1), wanted, `two horns, at ${x}, ${y}`);
  }
  for (const [x, y, wanted] of [[2, -1, TWO], [2.7, -.3, TWO], [2.76, -.76, NOTHING]]) {
    const { ball, objects } = slanting(), tools = page(objects); for (const mesh of objects) { mesh.position.multiplyScalar(.5).add(new THREE.Vector3(2, -1, 0)); mesh.scale.setScalar(.5); mesh.updateMatrixWorld(); }
    tools.selection.select([ball]); tools.circle(tools.pixel(x, y), 10); assert.match(tools.reports.at(-1), wanted, `moved, at ${x}, ${y}`);
  }
  // With a second ball that touches the first, the circle just clear of both: nothing to part. In doubt it goes ahead, as before: where a
  // blend may reach it, where a Lattice bends the two, and for a shape converted from a mesh. (Wrong version seen to fail here: no
  // room for what a blend adds.)
  for (const [blend, cage, wanted] of [[0, false, NOTHING], [.25, false, TWO], [0, true, TWO]]) {
    const { ball, objects: [, bend] } = slanting(), low = sphere(1.15, 'Low', .5), set = group('Set', [ball, low, bend]), objects = [set, ball, low, bend], tools = page(objects);
    ball.userData.sdf.blend = low.userData.sdf.blend = blend; if (cage) { const over = lattice(null, set, [0, 0, 0]); over.userData.lattice.offsets[1] = .001; objects.push(over); }
    tools.selection.select([set]); tools.circle(tools.pixel(1.55, .5), 12); assert.match(tools.reports.at(-1), wanted, `two balls of blend ${blend}${cage ? ', in a Lattice' : ''}`);
  }
  const { objects: [, bend] } = slanting(), ball = converted('Ball'), meshed = [ball, bend], tools = page(meshed); bend.userData.fieldTargets = [ball.uuid];
  tools.selection.select([ball]); tools.circle(tools.pixel(38 / 25, 12 / 25), 20); assert.match(tools.reports.at(-1), TWO, 'a converted ball');
});

test('a Slice across a thin point finds it, and one level just above a flat top finds nothing', () => {
  // The form was asked by a coarse mesh of it, which cuts off what is finer than its cells: a Slice across the last 2 to 9 mm
  // of a cone's point, or of a star's, was refused as drawn in the air. Its own surface is asked now (plain-surface.test.mjs). (Wrong
  // versions seen to fail on the spikes of the next test: no triangle parted, and none in doubt told; its corners alone asked;
  // parted after the bends, not before. How far the bends have raised a triangle's middle, left out, failed there too until a
  // triangle that is large beside what bends it came to be parted however far off it lies. Since then it answers no Slice for
  // the worse: none of 9,924 drawn at random, 1 January, and 23 of them sooner with "nothing to part". It stays, as the
  // cautious side of a margin that nothing found needs.)
  const NOTHING = /does not cross the solids: nothing to part|missed the solids to slice/, TWO = /two pieces now/, UP = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0));
  const star = (points, inner) => Array.from({ length: points * 2 }, (_, i) => { const r = i % 2 ? inner : 1, turn = i / points * Math.PI; return { position: [r * Math.cos(turn), r * Math.sin(turn)], in: [0, 0], out: [0, 0] }; });
  // (Each has its point, or its flat top, 1 above the middle. A star is seen from its side, its points' edges level across the view.)
  const SHAPES = {
    'a cone': ['sdf-cone', { bottomRadius: .35, topRadius: 0, height: 2 }], 'a wide cone': ['sdf-cone', { bottomRadius: .9, topRadius: 0, height: 2 }], 'a star': ['sdf-polygon', { height: .3, contour: star(6, .22) }, UP],
    'a box': ['sdf-cube', { width: 2, height: 2, depth: 2 }], 'a tall cylinder': ['sdf-cylinder', { bottomRadius: .4, topRadius: .4, height: 2 }],
  };
  const away = { at: [0, -1, 0], move: [0, -.4, 0], radius: .8 }, out = { at: [0, 1, 0], move: [0, .8, 0], radius: .5 };
  const SLICES = [
    ['a cone', away, 1, [.02, .1, .3], [.15]], ['a wide cone', away, 1, [.02, .1], [.15]], ['a star', away, 1, [.02, .1], [.15]], ['a box', away, 1, [.03, .3], [.1, .15]], ['a tall cylinder', away, 1, [.03], [.1]],
    // (Its point drawn out into a horn by a pull at the point itself.)
    ['a cone', out, 1.8, [.04, .2, .5], [.2]], ['a wide cone', out, 1.8, [.04, .2, .5], [.2]], ['a star', out, 1.8, [.04, .2], [.2]],
  ]; let asked = 0;
  for (const [name, bend, top, under, over] of SLICES) for (const [height, wanted] of [...under.map(depth => [top - depth, TWO]), ...over.map(above => [top + above, NOTHING])]) for (const tool of ['Line', 'Circle']) {
    const [kind, sdf, turn] = SHAPES[name], mesh = sphere(0, 'Shape'); mesh.userData.kind = kind; mesh.userData.sdf = { blend: 0, operation: 'union', ...structuredClone(sdf) }; if (turn) mesh.quaternion.copy(turn); mesh.updateMatrixWorld(true);
    const objects = [mesh, pull(mesh, null, bend)], tools = page(objects); tools.selection.select([mesh]);
    // (A circle that reaches as far down as the line lies, its middle above the form; or a small one, about the point itself.)
    if (tool === 'Line') tools.cut(tools.pixel(-3, height), tools.pixel(3, height)); else if (wanted === TWO) tools.circle(tools.pixel(0, top), Math.max(4, (top - height) * 100)); else tools.circle(tools.pixel(0, height + .3), 30);
    assert.match(tools.reports.at(-1), wanted, `${name}, a ${tool} at ${height}, its top at ${top}`); asked++;
  }
  assert(asked > 50, `${asked} asked`);
  // Above the flat of a box, a horn beside it that stands higher: 1.5 mm clear of it, and 1.5 mm into it.
  for (const [gap, wanted] of [[.06, NOTHING], [.1, NOTHING], [-.06, TWO]]) for (const radius of [.1, .2, .4]) {
    const mesh = sphere(0, 'Shape'); mesh.userData.kind = 'sdf-cube'; mesh.userData.sdf = { blend: 0, operation: 'union', width: 2, height: 2, depth: 2 };
    const objects = [mesh, pull(mesh, null, { at: [.8, 1, 0], move: [0, 1.2, 0], radius: .5 })], tools = page(objects); tools.selection.select([mesh]); tools.circle(tools.pixel(-.4, 1 + radius + gap), radius * 100);
    assert.match(tools.reports.at(-1), wanted, `a circle of ${radius}, ${gap} above a flat top`);
  }
  // Level with a drum's flat top and 1.1 mm above it, under a pull that stands in a corner of the drum's box and moves none of its
  // clay: every triangle of the top is as near as the next, and to tell would take more of them than are asked at a time. So it goes
  // ahead. (Wrong version seen to fail here: as many asked as it takes. A little nearer the top, that is more than a page's memory.)
  const drum = sphere(0, 'Drum'); drum.userData.kind = 'sdf-cylinder'; drum.userData.sdf = { blend: 0, operation: 'union', bottomRadius: 1, topRadius: 1, height: 2 }; drum.updateMatrixWorld(true);
  const tools = page([drum, pull(drum, null, { at: [.93, .9, .93], move: [0, .5, 0], radius: .25 })]); tools.selection.select([drum]); tools.cut(tools.pixel(-3, 1.044), tools.pixel(3, 1.044));
  assert.match(tools.reports.at(-1), TWO, 'level, 1.1 mm above a flat top');
});

test('a Slice through a thin wall, a plate or a wire finds it, and one through what it stands round finds nothing', () => {
  // (That mesh missed a wall thinner than its cells too: a Circle through the middle of a wall of 4 mm, 120 mm long, was refused.)
  const NOTHING = /does not cross the solids: nothing to part/, TWO = /two pieces now/, FACING = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const wall = [[-2, -2], [2, -2], [2, -1.94], [-1.94, -1.94], [-1.94, 2], [-2, 2]].map(position => ({ position, in: [0, 0], out: [0, 0] })); let asked = 0;
  // (Its shape, where it is pulled towards the eye, and where a Slice finds it and where not; seen from the front, or its flat side to the eye.)
  for (const [name, kind, sdf, turn, at, found, none] of [
    ['an L of wall', 'sdf-polygon', { height: 4, contour: wall }, null, [1, .8, -2], [[-.8, 0], [.3, -1]], []], ['an L of wall, from above', 'sdf-polygon', { height: 4, contour: wall }, FACING, [1, 2, 0], [[-1.97, 0], [0, 1.97]], [[.8, -.8], [0, 0]]],
    ['a wire', 'sdf-torus', { majorRadius: 2, tubeRadius: .02 }, FACING, [-2, 0, 0], [[2, 0], [1.41, 1.41]], [[0, 0], [1, .3], [1.9, 1.9]]], ['a disc', 'sdf-cylinder', { bottomRadius: 2.5, topRadius: 2.5, height: .03 }, FACING, [-1, 0, 0], [[1, .3], [1.7, 1.7]], [[2.3, 2.3]]],
    ['a tile, its edges rounded', 'sdf-cube', { width: 4, height: 4, depth: .05, bevel: .01 }, null, [-1, 0, 0], [[1, .3], [1.9, 1.9]], []],
  ]) for (const [places, wanted] of [[found, TWO], [none, NOTHING]]) for (const [x, y] of places) for (const tool of ['Circle', 'Polygon']) {
    const mesh = sphere(0, 'Shape'); mesh.userData.kind = kind; mesh.userData.sdf = { blend: 0, operation: 'union', ...structuredClone(sdf) }; if (turn) mesh.quaternion.copy(turn); mesh.updateMatrixWorld(true);
    const objects = [mesh, pull(mesh, null, { at, move: [0, 0, .8], radius: 1 })], tools = page(objects); tools.selection.select([mesh]);
    if (tool === 'Circle') tools.circle(tools.pixel(x, y), 30); else tools.polygon([0, 1, 2].map(k => tools.pixel(x + .35 * Math.cos(2 * k), y + .35 * Math.sin(2 * k))));
    assert.match(tools.reports.at(-1), wanted, `${name}, a ${tool} at ${x}, ${y}`); asked++;
  }
  assert.equal(asked, 32);
  // A cone whose Bevel has made its point a ball: a small hole at that ball's side, where the cone alone is thinner.
  const cone = sphere(0, 'Cone'); cone.userData.kind = 'sdf-cone'; cone.userData.sdf = { blend: 0, operation: 'union', bottomRadius: .7, topRadius: 0, height: 2, bevel: .3 };
  const objects = [cone, pull(cone, null, { at: [0, -1, 0], move: [0, -.4, 0], radius: .8 })], tools = page(objects); tools.selection.select([cone]); tools.circle(tools.pixel(.27, .75), 4); assert.match(tools.reports.at(-1), TWO, 'a rounded point');
});

test('nor is a spike missed that a small pull has drawn out of a flat or a round side, between the corners that are asked', () => {
  // (Each as the screen shows it: what the shape is, how far the pull reaches, how far beside the middle it took hold, how far it drew;
  // and how far below the spike's end the line goes. One 2.5 mm above the end finds nothing.)
  const SHAPES = { box: ['sdf-cube', { width: 2, height: 2, depth: 2 }], ball: ['sdf-sphere', { radius: 1 }], drum: ['sdf-cylinder', { bottomRadius: 1, topRadius: 1, height: 2 }] };
  for (const [name, radius, x, up, under] of [['box', .15, .037, 1, .3], ['ball', .25, .037, 2.5, .05], ['drum', .1, .037, .3, .05], ['box', .1, .013, 1, .05], ['box', .06, 0, 2.5, .3], ['ball', .06, 0, 2.5, .1]])
    for (const [depth, wanted] of [[under, /two pieces now/], [-.1, /does not cross the solids: nothing to part|missed the solids to slice/]]) {
      const [kind, sdf] = SHAPES[name], mesh = sphere(0, 'Shape'); mesh.userData.kind = kind; mesh.userData.sdf = { blend: 0, operation: 'union', ...sdf }; mesh.updateMatrixWorld(true);
      const at = name === 'ball' ? new THREE.Vector3(x, 1, .02).normalize().toArray() : [x, 1, .02], bend = pull(mesh, null, { at, move: [0, up, 0], radius }), end = carried(at, bend)[1];
      assert(Math.abs(end - at[1] - up) < 1e-4); const tools = page([mesh, bend]); tools.selection.select([mesh]); tools.cut(tools.pixel(-3, end - depth), tools.pixel(3, end - depth));
      assert.match(tools.reports.at(-1), wanted, `${name}, a pull of ${radius} at ${x} by ${up}, a line ${depth} below its end`);
    }
  // And out of a box, where its top is asked least (.04 from every corner and middle of its triangles): by a Field that begins beneath
  // the top and comes out through it, and by a small Lattice that stands there, its middle points raised. (Wrong versions seen to fail
  // here: a Field asked where it stands alone; no Lattice asked; one that takes hold of all that lies beside its cage.)
  // Then out of the middle part of one of the top's triangles, clear of that part's sides and of the triangle's middle, which are
  // asked anyway: a triangle is parted in four, and its middle part is asked again as the three at its corners are. (Wrong version
  // seen to fail here: those three alone asked again.) And a pull too thin for any triangle to tell of, parted as often as they
  // are, a twentieth of a millimetre drawn out 8 mm: what cannot be told goes ahead. (Wrong version seen to fail here: a triangle
  // that is still in doubt after the last parting left out.)
  const box = { width: 2, height: 2, depth: 2 }, flat = plainSurface('sdf-cube', box, Math.sqrt(12) / 16), first = [], spot = { x: 0, z: 0, clear: 0 };
  for (let i = 0; i < flat.length; i += 9) if ([1, 4, 7].every(y => flat[i + y] === 1)) { const corners = [0, 3, 6].map(k => [flat[i + k], flat[i + k + 2]]); first.push(...corners, [0, 1].map(axis => corners.reduce((sum, corner) => sum + corner[axis] / 3, 0))); }
  for (let x = -.3; x < .3; x += .005) for (let z = -.3; z < .3; z += .005) { const clear = Math.min(...first.map(([u, w]) => Math.hypot(u - x, w - z))); if (clear > spot.clear) Object.assign(spot, { x, z, clear }); }
  assert(spot.clear > .04, `${spot.clear} from the nearest`);
  const [, , , G] = first, part = [0, 1, 2].map(k => [0, 1].map(axis => (first[k][axis] + first[(k + 1) % 3][axis]) / 2)), inner = { x: 0, z: 0, clear: 0 };
  const beside = (p, a, b) => { const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2))); return Math.hypot(p[0] - a[0] - t * (b[0] - a[0]), p[1] - a[1] - t * (b[1] - a[1])); };
  for (let u = 0; u <= 1; u += .005) for (let v = 0; u + v <= 1; v += .005) {
    const p = [0, 1].map(axis => part[0][axis] + u * (part[1][axis] - part[0][axis]) + v * (part[2][axis] - part[0][axis])), clear = Math.min(...part.map((corner, k) => beside(p, corner, part[(k + 1) % 3])), Math.hypot(p[0] - G[0], p[1] - G[1]));
    if (clear > inner.clear) Object.assign(inner, { x: p[0], z: p[1], clear });
  }
  assert(inner.clear > .012, `${inner.clear} from the nearest`);
  for (const [told, bent] of [
    ['a Field from beneath', mesh => [pull(mesh, null, { at: [spot.x, .95, spot.z], move: [0, .32, 0], radius: .04 }), bend => carried([spot.x, 1, spot.z], bend)[1]]],
    ['a small Lattice', mesh => { const cage = lattice(null, mesh, [0, 0, 0]); cage.position.set(spot.x, 1, spot.z); cage.scale.set(.08, 1, .08); for (const j of [0, 1, 2]) cage.userData.lattice.offsets[(9 + j * 3 + 1) * 3 + 1] = 4; return [cage, () => 2]; }],
    ['a Field in the middle part of a triangle', mesh => [pull(mesh, null, { at: [inner.x, .985, inner.z], move: [0, .32, 0], radius: .012 }), bend => carried([inner.x, 1, inner.z], bend)[1]]],
    ['a pull too thin to tell', mesh => [pull(mesh, null, { at: [.0449, 1, .0685], move: [0, .32, 0], radius: .002 }), bend => carried([.0449, 1, .0685], bend)[1]]],
  ]) for (const [depth, wanted] of [[.1, /two pieces now/], [-.1, /does not cross the solids: nothing to part|missed the solids to slice/]]) {
    const mesh = sphere(0, 'Shape'); mesh.userData.kind = 'sdf-cube'; mesh.userData.sdf = { blend: 0, operation: 'union', ...box }; mesh.updateMatrixWorld(true);
    const [bend, ends] = bent(mesh); bend.updateMatrixWorld(true); const end = ends(bend), tools = page([mesh, bend]); assert(end > 1.2, `${told}: a spike, to ${end}`);
    tools.selection.select([mesh]); tools.cut(tools.pixel(-3, end - depth), tools.pixel(3, end - depth)); assert.match(tools.reports.at(-1), wanted, `${told}, a line ${depth} below its end`);
  }
});
