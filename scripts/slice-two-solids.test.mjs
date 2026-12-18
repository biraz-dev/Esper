import test from 'node:test';
import assert from 'node:assert/strict';
import { page, sphere, withDescendants } from './slice-kit.mjs';
import { exportedSTL, stlTriangles, shellsOf, taken, openEdges, volumeOf, enlarged, printReady, firstDifference } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// Both pieces of a Slice exported together are two solids in the one file (the owner, 14 December: keep the two pieces
// separate; as long as the vertices do not weld, a printing slicer can separate them). Until now the pieces in place
// were written as the one solid they are drawn as, the cut healed, and no slicer could take them apart.
//
// What a slicer does with a file: it makes one corner of corners that coincide (the same numbers; some slicers, any
// within a small distance), and what then hangs together is one object. So the file is read here that way, exactly and
// at 0.005 mm, and must come apart as the pieces, each closed across its cut and print ready by itself.
//
// What keeps them apart: each piece is meshed as a solid of its own (the form as drawn, cut at its side of the Slice:
// scripts/slice-carried-blend.test.mjs), and the first is written exactly as the writer makes it by itself. The
// two meshes have the very same corners nearly all over the face they share, so the writer moves every corner of the
// later piece that lies within 0.005 mm of a corner of the first 0.01 mm into its own piece, square to the cut (at the
// rim, along the form's own surface). The cost at the cut: the later piece's cut face stands a hundredth of a
// millimetre back.
//
// The scenes are at the size things are printed at (a ball of 80 mm): the set-back is a length in millimetres, and a
// form of a millimetre or two has triangles no larger than it.
const NEAR = 0.005, BACK = 0.01, SIZE = 40;
const TOOLS = {
  line: tools => tools.cut(tools.pixel(.2, 2), tools.pixel(.35, -2)),
  circle: tools => tools.circle(tools.pixel(.1, .05), 40),
  polygon: tools => tools.polygon([tools.pixel(-.4, -.4), tools.pixel(.45, -.35), tools.pixel(.05, .5)]),
};
/** A ball sliced by the tool named: the scene, the cut tools, the piece that was there, and the other. */
function sliced(tool = 'line') {
  const shape = sphere(.21, 'Ball');
  shape.position.set(.21, .13, -.07); shape.updateMatrixWorld();
  const objects = [shape], tools = page(objects);
  tools.selection.select([shape]); TOOLS[tool](tools);
  const other = objects.find(object => object.name === `Ball · ${tool === 'line' ? 'other side' : 'inside'}`);
  assert.ok(other, tools.reports.at(-1));
  return { objects, tools, first: shape, other };
}
const trianglesOf = async (objects, chosen, options) => stlTriangles((await exportedSTL(objects, chosen, options)).stl);
/** The file read as a slicer reads it, at each tolerance: how many objects it comes apart as. */
const objectsIn = triangles => [0, NEAR].map(tolerance => shellsOf(triangles, tolerance).length);

for (const [tool, name] of [['line', 'Line'], ['circle', 'Circle'], ['polygon', 'Poly']]) {
  test(`both pieces of a ${name} slice exported together are two solids that a slicer can take apart`, async () => {
    const scene = sliced(tool); enlarged(scene.objects, SIZE);
    const both = await exportedSTL(scene.objects, [], { alone: true }), triangles = stlTriangles(both.stl);
    // (Each solid as the writer makes it by itself. Until 14 December each was the piece exported alone, meshed without
    // the other piece's shapes: so its fillets took other Blends than those drawn.)
    let alone = [both.alone.get(1), both.alone.get(2)];
    assert.equal(both.told.solids, 2, 'the export line is told of two solids');
    assert.equal(both.told.joined, 0);
    assert.deepEqual(objectsIn(triangles), [2, 2], 'with corners that coincide made one, exactly and within 0.005 mm, the file is two objects');
    const shells = shellsOf(triangles).map(faces => taken(triangles, faces));
    // The solid written first (either piece): exactly the file that piece is alone.
    if (firstDifference(shells[0], alone[0]) !== -1) alone = alone.reverse();
    assert.equal(firstDifference(shells[0], alone[0]), -1, 'the first solid is one of the solids as it is by itself, to the bit');
    // The second: the other solid's triangles, its corners on the cut set back and nothing moved far.
    assert.equal(shells[1].length, alone[1].length, 'the second solid has the triangles it has by itself');
    let moved = 0, farthest = 0;
    for (let at = 0; at < shells[1].length; at += 3) {
      const far = Math.hypot(shells[1][at] - alone[1][at], shells[1][at + 1] - alone[1][at + 1], shells[1][at + 2] - alone[1][at + 2]);
      if (far > 0) moved++;
      farthest = Math.max(farthest, far);
    }
    assert.ok(moved > 0, 'corners of the second were moved off the first\'s');
    assert.ok(farthest <= 2 * BACK + 1e-5, `no corner moved further than 0.02 mm (${farthest})`);
    const lost = volumeOf(alone[1]) - volumeOf(shells[1]);
    assert.ok(lost > 0 && lost < volumeOf(alone[1]) * .003, `the second gives up a film at the cut and no more (${lost} mm³ of ${volumeOf(alone[1])})`);
    // Each closed across its cut, and print ready by itself wherever the piece alone is.
    shells.forEach((shell, i) => {
      assert.equal(openEdges(shell), 0, `solid ${i + 1} is closed`);
      const was = printReady(alone[i]), now = printReady(shell);
      if (was.passes) assert.ok(now.passes, `solid ${i + 1} passes Mesh Master's print check as the piece alone does: ${now.said}`);
    });
  });
}

test('three pieces in place are three solids', async () => {
  const scene = sliced('line');
  scene.tools.selection.select([scene.other]);
  scene.tools.cut(scene.tools.pixel(-3, .3), scene.tools.pixel(3, .2));
  assert.match(scene.tools.reports.at(-1), /is two pieces now/);
  enlarged(scene.objects, SIZE);
  const both = await exportedSTL(scene.objects), triangles = stlTriangles(both.stl);
  assert.equal(both.told.solids, 3);
  assert.deepEqual(objectsIn(triangles), [3, 3]);
  for (const faces of shellsOf(triangles)) assert.equal(openEdges(taken(triangles, faces)), 0);
});

test('a piece exported alone is the file it always was', async () => {
  const scene = sliced('circle'); enlarged(scene.objects, SIZE);
  for (const piece of [scene.first, scene.other]) {
    const asked = await exportedSTL(scene.objects, [piece]), plain = await exportedSTL(scene.objects, [piece], { apart: false });
    assert.equal(asked.told.solids, 0);
    assert.equal(firstDifference(new Uint8Array(asked.stl.buffer), new Uint8Array(plain.stl.buffer)), -1);
  }
});

test('where the form is wanted as drawn (a bake), both pieces are the one solid they were', async () => {
  const scene = sliced('line'); enlarged(scene.objects, SIZE);
  const drawn = await trianglesOf(scene.objects, [], { apart: false });
  assert.equal(shellsOf(drawn).length, 1);
  assert.equal(openEdges(drawn), 0);
});

test('pieces moved well apart are written as ever', async () => {
  const scene = sliced('line'); enlarged(scene.objects, SIZE);
  for (const object of withDescendants([scene.other], scene.objects)) { object.position.x += 200; object.updateMatrixWorld(true); }
  const asked = await exportedSTL(scene.objects), plain = await exportedSTL(scene.objects, [], { apart: false });
  assert.equal(asked.told.solids, 0, 'nothing to keep apart');
  assert.equal(firstDifference(new Uint8Array(asked.stl.buffer), new Uint8Array(plain.stl.buffer)), -1);
  assert.equal(shellsOf(stlTriangles(asked.stl), NEAR).length, 2);
});

test('a third shape blended into both pieces makes them one form, written as one solid, and the line says so', async () => {
  const scene = sliced('line');
  const third = sphere(.3, 'Third', .5);
  third.position.set(.27, .13, .8); third.userData.sdf.blend = .2; third.updateMatrixWorld();
  scene.objects.push(third);
  enlarged(scene.objects, SIZE); third.userData.sdf.blend *= SIZE;
  const asked = await exportedSTL(scene.objects), plain = await exportedSTL(scene.objects, [], { apart: false });
  assert.equal(asked.told.solids, 0);
  assert.equal(asked.told.joined, 1);
  assert.equal(firstDifference(new Uint8Array(asked.stl.buffer), new Uint8Array(plain.stl.buffer)), -1, 'the file is the form as drawn');
  const triangles = stlTriangles(asked.stl);
  assert.equal(shellsOf(triangles).length, 1, 'one solid');
  assert.equal(openEdges(triangles), 0);
  const { slicedExportNote } = await load('export-selection');
  assert.equal(slicedExportNote(asked.told), ' · Sliced pieces that another shape joins are written as one solid');
});

test('the export line says how many solids the sliced pieces were written as, and nothing where there are none', async () => {
  const { slicedExportNote } = await load('export-selection');
  assert.equal(slicedExportNote({ solids: 2, joined: 0, parts: new Map() }), ' · 2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut');
  assert.equal(slicedExportNote({ solids: 0, joined: 0, parts: new Map() }), '');
  assert.equal(slicedExportNote(undefined), '');
});

// A solid of flat faces from its corners: each face's corners in order, seen from outside.
function solid(faces) {
  const out = [];
  for (const [a, ...rest] of faces) for (let k = 0; k + 1 < rest.length; k++) out.push(...a, ...rest[k], ...rest[k + 1]);
  return new Float32Array(out);
}
const box = (x0, x1) => solid([
  [[x0, 0, 0], [x0, 0, 10], [x0, 10, 10], [x0, 10, 0]], [[x1, 0, 0], [x1, 10, 0], [x1, 10, 10], [x1, 0, 10]],
  [[x0, 0, 0], [x1, 0, 0], [x1, 0, 10], [x0, 0, 10]], [[x0, 10, 0], [x0, 10, 10], [x1, 10, 10], [x1, 10, 0]],
  [[x0, 0, 0], [x0, 10, 0], [x1, 10, 0], [x1, 0, 0]], [[x0, 0, 10], [x1, 0, 10], [x1, 10, 10], [x0, 10, 10]]]);

test('a solid is set back from the one before it: the corners they share move 0.01 mm into it, and nothing else moves', async () => {
  const { setSolidApart } = await load('solids-apart');
  const first = box(0, 10), second = box(10, 20), was = second.slice();
  assert.ok(volumeOf(first) > 999 && volumeOf(second) > 999, 'both face outwards');
  const said = setSolidApart([first], second);
  assert.deepEqual({ coincided: said.coincided, moved: said.moved, near: said.near, turned: said.turned }, { coincided: 4, moved: 4, near: 0, turned: 0 });
  for (let at = 0; at < second.length; at += 3) {
    assert.ok(Math.abs(second[at] - (was[at] === 10 ? 10 + BACK : was[at])) < 1e-6, `x ${was[at]} became ${second[at]}`);
    assert.equal(second[at + 1], was[at + 1]); assert.equal(second[at + 2], was[at + 2]);
  }
  assert.equal(openEdges(second), 0, 'still closed');
  assert.equal(shellsOf(new Float32Array([...first, ...second]), NEAR).length, 2);
  assert.equal(setSolidApart([first], second).moved, 0, 'and once apart it is left alone');
});

test('where the later solid is thin at the rim of the cut, its rim slides along its own surface and does not leave it', async () => {
  const { setSolidApart } = await load('solids-apart');
  // A wedge against the box's face: its sloping face meets the shared face at 45 degrees, along the edge x = 10, y = 10.
  const first = box(0, 10), wedge = solid([
    [[10, 0, 0], [10, 0, 10], [10, 10, 10], [10, 10, 0]], [[10, 0, 0], [20, 0, 0], [20, 0, 10], [10, 0, 10]],
    [[20, 0, 0], [10, 10, 0], [10, 10, 10], [20, 0, 10]], [[10, 0, 0], [10, 10, 0], [20, 0, 0]], [[10, 0, 10], [20, 0, 10], [10, 10, 10]]]);
  assert.ok(Math.abs(volumeOf(wedge) - 500) < 1e-3, 'the wedge faces outwards');
  const was = wedge.slice(), said = setSolidApart([first], wedge);
  assert.equal(said.near, 0); assert.equal(said.turned, 0);
  for (let at = 0; at < wedge.length; at += 3) {
    if (was[at] !== 10) { assert.equal(wedge[at], was[at]); continue; }
    assert.ok(Math.abs(wedge[at] - (10 + BACK)) < 1e-5, `a corner on the cut stands 0.01 mm back (${wedge[at]})`);
    if (was[at + 1] === 10) assert.ok(Math.abs(wedge[at] + wedge[at + 1] - 20) < 1e-5, `and a corner of the rim is still on the sloping face (${wedge[at]}, ${wedge[at + 1]})`);
  }
  assert.equal(openEdges(wedge), 0);
});

// Mesh Master and the Hollower take the pieces of a Slice one at a time (the owner, 14 December). Handed two together
// they used to be given the form as drawn, the cut healed: neither piece. Now the panel says so and takes nothing.
test('Mesh Master and the Hollower are told how many sliced pieces are handed to them, before anything is meshed', async () => {
  const { slicedSolids } = await import('./slice-export-kit.mjs');
  const scene = sliced('line'); enlarged(scene.objects, SIZE);
  assert.equal(await slicedSolids(scene.objects), 2, 'nothing selected: both pieces');
  assert.equal(await slicedSolids(scene.objects, [scene.first, scene.other]), 2, 'both selected');
  assert.equal(await slicedSolids(scene.objects, [scene.other]), 0, 'one piece: taken as ever');
  for (const object of withDescendants([scene.other], scene.objects)) { object.position.x += 200; object.updateMatrixWorld(true); }
  assert.equal(await slicedSolids(scene.objects), 0, 'pieces well apart: taken as ever');
  // Pieces another shape joins are one form, written as one solid: taken as ever.
  const held = sliced('line'), third = sphere(.3, 'Third', .5);
  third.position.set(.27, .13, .8); third.userData.sdf.blend = .2; third.updateMatrixWorld();
  held.objects.push(third);
  enlarged(held.objects, SIZE); third.userData.sdf.blend *= SIZE;
  assert.equal(await slicedSolids(held.objects), 0, 'joined by a third shape: one solid, taken as ever');
});

test('the sentence a panel shows when sliced pieces are handed over together', async () => {
  const { onePieceAtATime } = await load('export-selection'), { panelRefused, panelRefusal } = await load('panel-refusal');
  assert.deepEqual(panelRefused(onePieceAtATime(2, 'Mesh Master')), { message: 'Mesh Master takes one sliced piece at a time, and 2 sliced pieces are here together.',
    detail: 'Select one piece and open Mesh Master again. Export STL writes them together, as separate solids.' });
  assert.deepEqual(panelRefused(onePieceAtATime(3, 'The Hollower')), { message: 'The Hollower takes one sliced piece at a time, and 3 sliced pieces are here together.',
    detail: 'Select one piece and open the Hollower again. Export STL writes them together, as separate solids.' });
  assert.equal(panelRefused(new Error('anything else')), null, 'what went wrong is still a stop');
  assert.deepEqual(panelRefused(panelRefusal('No.')), { message: 'No.', detail: '' });
});

// A third shape is judged against each piece by that piece's own reach: the form's box, narrowed by the Slice's cutter
// (the piece the cutter keeps lies within the cutter; the piece it takes from lies outside it). A handle blended into one
// half joins that half alone, and the two are still written as separate solids (until 14 December any shape whose box
// reached the whole form's box made them one). Where a piece's reach cannot be told, the form is one solid, as drawn.
/** The scene sliced by `tool`, with a small ball (a handle) of Blend `blend` at `at` (the test's own lengths). */
function handled(tool, at, radius = .3, blend = .1) {
  const scene = sliced(tool), handle = sphere(at[0], 'Handle', radius);
  handle.position.set(...at); handle.userData.sdf.blend = blend; handle.updateMatrixWorld();
  scene.objects.push(handle);
  enlarged(scene.objects, SIZE); handle.userData.sdf.blend *= SIZE;
  return { ...scene, handle };
}
/** The file as Export STL writes it and as it was drawn: solids, objects as a slicer reads them, open edges, and how far
 * the volume written is from the form's (as a fraction). */
async function written(objects) {
  const asked = await exportedSTL(objects), plain = await exportedSTL(objects, [], { apart: false });
  const triangles = stlTriangles(asked.stl), drawn = volumeOf(stlTriangles(plain.stl));
  return { told: asked.told, objects: objectsIn(triangles), open: shellsOf(triangles).map(faces => openEdges(taken(triangles, faces))),
    off: Math.abs(volumeOf(triangles) - drawn) / drawn };
}

for (const [tool, name, at, radius, blend, where] of [
  ['line', 'Line', [1.35, .13, -.07], .3, .1, 'on the right of the cut'],
  ['line', 'Line', [-.95, .13, -.07], .3, .1, 'on the left of the cut'],
  ['circle', 'Circle', [1.35, .13, -.07], .3, .1, 'on the ring, outside the plug'],
  ['circle', 'Circle', [.1, .05, 1.05], .15, .04, 'on the plug, within the circle'],
  ['polygon', 'Poly', [1.35, .13, -.07], .3, .1, 'outside the outline'],
]) {
  test(`a handle blended into one piece of a ${name} slice alone (${where}) leaves them two solids`, async () => {
    const scene = handled(tool, at, radius, blend), file = await written(scene.objects);
    assert.deepEqual([file.told.solids, file.told.joined], [2, 0], 'two solids, none joined by the handle');
    assert.deepEqual(file.objects, [2, 2], 'a slicer reads two objects, exactly and within 0.005 mm');
    assert.deepEqual(file.open, [0, 0], 'both closed');
    assert.ok(file.off < .003, `the two together hold the form as drawn, but for the film at the cut (${file.off})`);
  });
}

test('a handle on the inside of a Poly slice, where the piece outside cannot be told apart from it, leaves the form one solid, as drawn', async () => {
  const scene = handled('polygon', [.03, -.08, 1.02], .1, .02), file = await written(scene.objects);
  assert.deepEqual([file.told.solids, file.told.joined], [0, 1]);
  assert.deepEqual(file.objects, [1, 1]);
});

// Two that touch both pieces, and must stay one solid. Each fails a plausible wrong version of the judgement (tried):
// a handle's box not grown by its Blend (this one stops short of the cut, and its Blend reaches across it), and a
// Circle's cylinder taken as its square box (this one lies within the square, but crosses the round side).
test('a handle whose Blend reaches across the cut, or that crosses a Circle\'s round side, joins both pieces: one solid, as drawn', async () => {
  for (const [tool, at, radius, blend] of [['line', [.47, .13, .9], .15, .2], ['circle', [.4, .35, .9], .05, .01]]) {
    const scene = handled(tool, at, radius, blend), file = await written(scene.objects);
    assert.deepEqual([file.told.solids, file.told.joined], [0, 1], tool);
    assert.deepEqual(file.objects, [1, 1], tool);
  }
});
