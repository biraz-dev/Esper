import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { page, sphere } from './slice-kit.mjs';
import { makeScene, rng, seeded } from './slice-search-kit.mjs';
import { exportedSTL, stlTriangles, enlarged, printCheck } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// Both pieces of a Slice exported together are written as two solids, each later one set back 0.01 mm where it meets
// an earlier one (scripts/slice-two-solids.test.mjs). Counted over 400 random scenes, that move cost 13 solids in 12
// scenes Mesh Master's print check where the piece exported alone passes it: a few triangles beside the cut come to
// cross, or one becomes a sliver. The owner's word (14 December): spend the extra seconds to mend them. So the writer
// asks Mesh Master's own verdict (cleaned as its panel cleans, then its print check) of each solid it set back; where
// one is worse than the piece alone, it tries the solids in another order and keeps the order that loses fewest. A
// solid still lost is named on the export line, so that it can be exported alone.
//
// The scenes are the random search's own (scripts/slice-search-kit.mjs makeScene), made 40 times larger with every
// length they carry, as they were counted: forms of some 60 to 160 mm.
//
// Wrong guards these tests were run against (each in a scratch copy): judging by the raw print check (no cleaning) in
// place of Mesh Master's verdict, which leaves scene 30 failing (its counts do not rise: 695 slivers and 42 crossings
// alone, 692 and 42 set back): tests 1 and 3 fail; trying another order whatever the verdict, which changes files
// that needed nothing: tests 3, 5 and 6 fail; and taking the other order on a tie, which on scene 219 (each order loses
// one) swaps back and forth without end: the run never finishes.
const SIZE = 40;
// Files written by b2d8cb8, the build before the guard (each its sha-256): what needs no guard must not change.
const PINS = {
  219: '1f97a761141c747c26146117972aec1514ebffc05878fb92e87ef268d6c1d149',
  'Line ball': 'd9ee2b8042f46d5d3a7dd37e47fce633cbc39323665e6f0cc6305088b7faba4a',
  'Circle ball': '64a5f7e64ec6e0e04f7e780e5196a7aa5a1be8447cebc53ea19ee052bfaf01f7',
  'Poly ball': 'df7f3c13c1afdd3b7aad8a97a5e36ff96c58909f9aa98cb4b4cb5525e55c53b9',
  'ball alone': '3da0b800769b9cc09211d77d6a3bbe9452f4f80e88caa220c5b98f810c2aa56a',
};
const { meshMasterPasses } = await load('master-verdict');
const { slicedExportNote } = await load('export-selection');
const hash = view => createHash('sha256').update(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)).digest('hex');

/** Scene `seed` of the random search, made SIZE times larger: places and sizes, and every length a shape carries. (A
 * converted mesh's voxel sizes are in its own frame, which its scale enlarges already.) */
function scene(seed) {
  const made = makeScene(seed);
  for (const object of made.objects) {
    object.position.multiplyScalar(SIZE); object.scale.multiplyScalar(SIZE);
    const { sdf, field } = object.userData;
    if (sdf) for (const key of ['blend', 'wall']) if (typeof sdf[key] === 'number') sdf[key] *= SIZE;
    if (field) { field.radius *= SIZE; field.translation = field.translation.map(value => value * SIZE); }
  }
  for (const object of made.objects) object.updateMatrixWorld(true);
  return made;
}

/** Scene `seed` exported as the Export STL button writes it, and each of its solids: its triangles as the file holds
 * them (the solids come last, in the order the writer tells, or in the order of their numbers), its piece exported
 * alone, and Mesh Master's verdict on both. */
async function solidsOf(seed) {
  const { objects } = scene(seed), both = await exportedSTL(objects), triangles = stlTriangles(both.stl);
  const numbers = [...new Set(both.told.parts.values())].sort((a, b) => a - b);
  const alone = new Map();
  for (const number of numbers) alone.set(number, stlTriangles((await exportedSTL(objects, objects.filter(object => both.told.parts.get(object.uuid) === number), { apart: false })).stl));
  const order = both.told.order ?? numbers, solids = [];
  let end = triangles.length;
  for (const number of [...order].reverse()) {
    const length = alone.get(number).length;
    solids.unshift({ number, written: triangles.subarray(end - length, end), alone: alone.get(number) }); end -= length;
  }
  for (const solid of solids) { solid.passesAlone = meshMasterPasses(solid.alone); solid.passes = meshMasterPasses(solid.written); }
  return { both, solids, objects };
}
const lostIn = solids => solids.filter(solid => solid.passesAlone && !solid.passes).map(solid => solid.number);

test('a later solid that the set-back costs Mesh Master\'s print check is written first instead, and passes as it does alone', async () => {
  // 30: four shapes in a Shell group, sliced by a Circle; 164: four shapes, sliced by a Line. Both pieces pass alone;
  // set back from the other, the second failed (30: one sliver, with no rise in the raw counts; 164: two crossings).
  for (const seed of [30, 164]) {
    const { both, solids } = await solidsOf(seed);
    assert.equal(solids.length, 2, `${seed}: two solids`);
    assert.ok(solids.every(solid => solid.passesAlone), `${seed}: both pieces pass alone`);
    assert.deepEqual(lostIn(solids), [], `${seed}: no solid that passes alone fails as written`);
    assert.deepEqual(both.told.order, [2, 1], `${seed}: the second piece is written first`);
    assert.deepEqual(both.told.lost, [], `${seed}: none is lost`);
    assert.equal(slicedExportNote(both.told), ' · 2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut', `${seed}: the line as ever`);
  }
});

test('Mesh Master\'s verdict is come to as its panel comes to it: the raw check does not tell scene 30\'s lost solid', async () => {
  const { objects } = scene(30), both = await exportedSTL(objects, [], { apart: true });
  const piece = objects.filter(object => both.told.parts.get(object.uuid) === 2);
  const alone = stlTriangles((await exportedSTL(objects, piece, { apart: false })).stl);
  const { setSolidApart } = await load('solids-apart');
  const first = stlTriangles((await exportedSTL(objects, objects.filter(object => both.told.parts.get(object.uuid) === 1), { apart: false })).stl);
  const set = alone.slice();
  assert.ok(setSolidApart([first], set).moved > 0);
  const raw = triangles => printCheck(triangles, null, 1, 0).counts;
  assert.ok(raw(set).sliver <= raw(alone).sliver && raw(set).intersecting <= raw(alone).intersecting, 'no rise in the raw counts');
  assert.equal(meshMasterPasses(alone), true, 'Mesh Master passes the piece alone');
  assert.equal(meshMasterPasses(set), false, 'and fails it set back from the other');
});

test('where no order keeps every piece that passes alone passing, the order given is kept and the export line names the piece to export alone', async () => {
  // 219: two shapes sliced by a Line. Set back from the first, the second fails; set back from the second, the first.
  const { both, solids, objects } = await solidsOf(219);
  assert.deepEqual(lostIn(solids), [2], 'the second solid is lost, and only it');
  assert.deepEqual(both.told.order, [1, 2], 'written in the order given');
  assert.deepEqual(both.told.lost, [2]);
  const name = both.told.names.get(2);
  assert.ok(objects.some(object => object.name === name && typeof object.userData.sliceId === 'string'), `the piece is named as the Scene list names it (${name})`);
  assert.equal(slicedExportNote(both.told), ` · 2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut · ${name} fails Mesh Master's print check as written here, though it passes alone: select it and export it alone`);
  // The file is the one written before the guard: the order given is kept on a tie.
  assert.equal(hash(both.stl), PINS[219]);
});

test('the export line names every piece still lost', () => {
  assert.equal(slicedExportNote({ solids: 4, joined: 0, parts: new Map(), names: new Map([[2, 'Pot · other side'], [4, 'Lid']]), lost: [2, 4] }),
    ' · 4 sliced pieces written as 4 separate solids, set 0.01 mm apart at the cut · Pot · other side and Lid fail Mesh Master\'s print check as written here, though each passes alone: select each and export it alone');
});

const TOOLS = {
  Line: tools => tools.cut(tools.pixel(.2, 2), tools.pixel(.35, -2)),
  Circle: tools => tools.circle(tools.pixel(.1, .05), 40),
  Poly: tools => tools.polygon([tools.pixel(-.4, -.4), tools.pixel(.45, -.35), tools.pixel(.05, .5)]),
};
test('an export whose pieces need no guard, or with no Slice, is the file it was, to the byte', async () => {
  for (const tool of ['Line', 'Circle', 'Poly']) {
    // (Made with ids dealt from a seed: shapes fold in the order of their ids, so the file follows them.)
    const objects = seeded(rng(7), () => {
      const shape = sphere(.21, 'Ball');
      shape.position.set(.21, .13, -.07); shape.updateMatrixWorld();
      const made = [shape], tools = page(made);
      tools.selection.select([shape]); TOOLS[tool](tools);
      return made;
    });
    enlarged(objects, SIZE);
    const both = await exportedSTL(objects);
    assert.equal(both.told.solids, 2, tool);
    assert.equal(hash(both.stl), PINS[`${tool} ball`], `${tool}: the file as before`);
  }
  const ball = seeded(rng(7), () => sphere(.21, 'Ball')); ball.position.set(.21, .13, -.07); ball.updateMatrixWorld();
  const objects = enlarged([ball], SIZE), alone = await exportedSTL(objects);
  assert.equal(alone.told.solids, 0);
  assert.equal(hash(alone.stl), PINS['ball alone'], 'no Slice: the file as before');
});

test('the order: each solid lost is tried first, the earlier order is kept on a tie, and only solids that moved are judged', async () => {
  const { solidsInOrder } = await load('solids-apart');
  // Three boxes in a row, each touching the next: 0 to 10, 10 to 20, 20 to 30 along x.
  const box = (x0, x1) => {
    const out = [], faces = [
      [[x0, 0, 0], [x0, 0, 10], [x0, 10, 10], [x0, 10, 0]], [[x1, 0, 0], [x1, 10, 0], [x1, 10, 10], [x1, 0, 10]],
      [[x0, 0, 0], [x1, 0, 0], [x1, 0, 10], [x0, 0, 10]], [[x0, 10, 0], [x0, 10, 10], [x1, 10, 10], [x1, 10, 0]],
      [[x0, 0, 0], [x0, 10, 0], [x1, 10, 0], [x1, 0, 0]], [[x0, 0, 10], [x1, 0, 10], [x1, 10, 10], [x0, 10, 10]]];
    for (const [a, ...rest] of faces) for (let k = 0; k + 1 < rest.length; k++) out.push(...a, ...rest[k], ...rest[k + 1]);
    return new Float32Array(out);
  };
  const boxes = [box(0, 10), box(10, 20), box(20, 30)], given = boxes.map(b => b.slice());
  // A stand-in verdict: the middle box fails wherever it was moved; every other passes. Each question is noted.
  const asked = [];
  const passes = triangles => {
    const k = boxes.indexOf(triangles);
    if (k >= 0) { asked.push(`${k} alone`); return true; }
    let low = Infinity;
    for (let at = 0; at < triangles.length; at += 3) low = Math.min(low, triangles[at]);
    asked.push('moved');
    return !(low > 9 && low < 11);
  };
  const kept = solidsInOrder(boxes, passes);
  assert.deepEqual(kept.order, [1, 0, 2], 'the middle box, lost in the order given, is written first');
  assert.deepEqual(kept.lost, []);
  assert.deepEqual(kept.moved, [true, false, true]);
  assert.deepEqual(asked.filter(question => question.endsWith('alone')), ['1 alone'], 'only the solid lost is judged alone');
  assert.ok(boxes.every((b, k) => b.every((value, i) => Object.is(value, given[k][i]))), 'the solids given are left as they are');
  // Two boxes that lose one in either order (every solid moved fails): the order given is kept.
  const two = [box(0, 10), box(10, 20)], tie = solidsInOrder(two, triangles => two.includes(triangles));
  assert.deepEqual(tie.order, [0, 1]);
  assert.deepEqual(tie.lost, [1]);
  // Nothing touches: nothing moves, nothing is judged.
  asked.length = 0;
  const apart = solidsInOrder([box(0, 10), box(20, 30)], passes);
  assert.deepEqual(apart.order, [0, 1]);
  assert.deepEqual(asked, []);
});
