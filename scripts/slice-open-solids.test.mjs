import test from 'node:test';
import assert from 'node:assert/strict';
import { makeScene } from './slice-search-kit.mjs';
import { exportedSTL, stlTriangles, shellsOf, openEdges, taken, firstDifference } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// Both pieces of a Slice exported together are written as two solids, each meshed as the form is drawn with one hard cut
// more at the top that keeps its side (src/export-selection.ts meshExportSDFs). Counted over 400 random scenes, two
// such solids were written open where the form as drawn, and each piece as written before, are closed. Each is asked
// here: the file must hold both solids, each closed, and the cut followed (no falling back to one solid).
//
// - Scene 357 (a cube in a group, Line slice): the side's extra cut makes a new crease along the cut's rim, and
//   sharpening it there closed two neighbouring patches with a triangle each in the face they share, on the same three
//   corners and facing opposite ways: a fin, whose edge is used twice each way (2 open edges). Sharpening drops such fins
//   only for a converted mesh's export (rust/src/sharp.rs `drop_fins`); a form that holds a Slice's pieces, meshed to
//   leave Esper, must drop them too.
// - Scene 337 (two shapes, one bent by a Field; the other piece moved a hair): the cut face of each side belongs to the
//   other piece's shape (the shape beyond it), and those triangles are written in a shape of this side. With the pieces
//   a hair apart no shape here stands exactly where that one stands, so its corners went through two frames and back,
//   and along the rim of the cut they missed the corners of this side's own surface by up to 3e-5 mm: more than the
//   writer welds within for a solid of that size (two units in the last place of its largest coordinate, 1.5e-5 mm), so
//   the seam stayed open (120 open edges).
//
// The scenes are the random search's own (scripts/slice-search-kit.mjs makeScene), made 40 times larger with every
// length they carry, as they were counted: forms of some 60 to 160 mm.
const SIZE = 40;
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

for (const [seed, what] of [[357, 'a cube in a group, sliced by a Line'], [337, 'a shape bent by a Field, the other piece moved a hair']]) {
  test(`scene ${seed} (${what}): both pieces are written as two solids, each closed`, async () => {
    const { objects } = scene(seed);
    const asked = await exportedSTL(objects, [], { alone: true }), triangles = stlTriangles(asked.stl);
    assert.equal(asked.told.solids, 2, 'two solids');
    assert.ok(!asked.told.whole, 'the cut is followed');
    // Each solid as the writer makes it by itself, then the file as a slicer reads it.
    const alone = [...asked.alone].map(([number, solid]) => `${number}: ${openEdges(solid)}`);
    assert.ok(alone.every(line => line.endsWith(': 0')), `each solid by itself is closed (open edges by solid: ${alone.join(', ')})`);
    const open = shellsOf(triangles).map(faces => openEdges(taken(triangles, faces)));
    // (A piece may itself be several shells: scene 337's ball stands clear of its cube in both pieces.)
    assert.ok(open.length >= 2 && open.every(edges => edges === 0), `every shell of the file is closed (open edges by shell: ${open.join(', ')})`);
  });
}

// A parted form is never written with a solid that is not closed. Where a solid of a parted form is not closed all the
// same (scene 656: two Slices, the second across both pieces of the first; a small solid whose two shapes' seam the
// mesher left up to 8e-6 mm apart, more than the writer welds within for a solid that small), the writer says so (stl.ts
// SolidsWritten `open`), and the export is made again with that form as one solid, as drawn: the very file of the form
// unparted, and the export line says so. (Judged of every solid the writer writes, each by itself, as a printing slicer
// reads it.) The form as drawn may itself be open (under a Symmetry at the cut, say: scripts/slice-whole-words.test.mjs),
// so the line does not say it is closed.
const { isClosed } = await load('solids-apart');
const { slicedExportNote } = await load('export-selection');
test('a solid that would not close: its form is written as one solid, as drawn, and the line says so', async () => {
  const { objects } = scene(656);
  const asked = await exportedSTL(objects), drawn = await exportedSTL(objects, [], { apart: false });
  assert.equal(asked.told.solids, 0, 'no solids of their own');
  assert.equal(asked.told.unclosed, 1, 'one form written whole for it');
  const bytes = view => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  assert.equal(firstDifference(bytes(asked.stl), bytes(drawn.stl)), -1, 'the file of the form unparted, to the byte');
  assert.equal(slicedExportNote(asked.told), ' · Sliced pieces that would not close as separate solids are written as drawn, which may be open too');
});

// The writer's judge: corners with the same numbers are one, and every edge is walked once each way.
test('closed as a slicer reads it: a box, a box with a face gone, a fin, a corner a hair off', () => {
  const box = [];
  const quad = (a, b, c, d) => box.push(...a, ...b, ...c, ...a, ...c, ...d);
  const p = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  quad(p[0], p[3], p[2], p[1]); quad(p[4], p[5], p[6], p[7]); quad(p[0], p[1], p[5], p[4]);
  quad(p[1], p[2], p[6], p[5]); quad(p[2], p[3], p[7], p[6]); quad(p[3], p[0], p[4], p[7]);
  const closed = Float32Array.from(box);
  assert.equal(isClosed(closed), true, 'the box');
  assert.equal(isClosed(closed.subarray(0, closed.length - 18)), false, 'a face gone');
  const fin = Float32Array.from([...box, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 1, 0, 0]);
  assert.equal(isClosed(fin), false, 'a fin on an edge of the box: that edge walked twice each way');
  const off = closed.slice(); off[0] += 1e-6;
  assert.equal(isClosed(off), false, 'one corner a hair off its twins');
  const signed = closed.slice(); for (let i = 0; i < signed.length; i++) if (signed[i] === 0) signed[i] = -0;
  signed[2] = 0;
  assert.equal(isClosed(signed), true, 'nothing and minus nothing are one place');
});

// Every solid the writer writes is judged, the first too, whether or not it was set back. (A net that judged only the
// solids it set back, as its print-check guard does, would pass the scene above, whose open solid is written third.)
const { writeSTL } = await load('stl');
test('the writer judges every solid: an open one is told, first or last', () => {
  const box = (x, gone = false) => {
    const p = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]].map(([a, b, c]) => [a + x, b, c]), out = [];
    const quad = (a, b, c, d) => out.push(...a, ...b, ...c, ...a, ...c, ...d);
    quad(p[0], p[3], p[2], p[1]); quad(p[4], p[5], p[6], p[7]); quad(p[0], p[1], p[5], p[4]);
    quad(p[1], p[2], p[6], p[5]); quad(p[2], p[3], p[7], p[6]); if (!gone) quad(p[3], p[0], p[4], p[7]);
    return Float32Array.from(out);
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const [gone, expected] of [[[true, false], [1]], [[false, true], [2]], [[false, false], []]]) {
    const written = {};
    writeSTL(gone.map((open, k) => ({ positions: box(k * 5, open), index: null, matrix: identity, generated: false, solid: k + 1 })), 128, written);
    assert.equal(JSON.stringify(written.open), JSON.stringify(expected), `open faces on ${JSON.stringify(gone)}`);
  }
});
