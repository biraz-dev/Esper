import test from 'node:test';
import assert from 'node:assert/strict';
import { page, sphere } from './slice-kit.mjs';
import { rng, seeded } from './slice-search-kit.mjs';
import { exportedSTL, stlTriangles, enlarged, shellsOf } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// Pieces that hold nothing are not counted as written. Three Line slices, each across every piece there is, make eight
// pieces of a ball; three cuts side by side leave four of them empty (each piece is the whole ball and its cutters, and
// between two cuts that do not cross there is nothing on the far side of both). The writer leaves an empty solid out
// of the file (src/stl.ts writeSTL), but the export line counted it: "8 sliced pieces written as 8 separate solids" for
// a file of 4 (a reviewer's finding). The writer tells the solids it wrote, in their order (`order`): the line counts
// those; with fewer than two written, it says nothing of separate solids.
const { slicedExportNote } = await load('export-selection');
function ball(lines) {
  return seeded(rng(5), () => {
    const shape = sphere(0, 'Ball', 1), objects = [shape], tools = page(objects);
    for (const [x, tilt] of lines) {
      // Every piece there is, at the top: the pieces of a Slice (each a shape here) and the ball.
      tools.selection.select(objects.filter(object => object.userData.kind === 'sdf-sphere'));
      tools.cut(tools.pixel(x - tilt, 2), tools.pixel(x + tilt, -2));
      assert.match(tools.reports.at(-1), /two pieces/);
    }
    return enlarged(objects, 40);
  });
}

test('three cuts side by side across a ball: four solids hold something, and the line says four', async () => {
  const objects = ball([[-.4, 0], [0, .02], [.4, -.01]]);
  assert.equal(objects.filter(object => object.userData.kind === 'sdf-sphere').length, 8, 'eight pieces');
  const asked = await exportedSTL(objects), shells = shellsOf(stlTriangles(asked.stl)).length;
  assert.equal(shells, 4, 'the file holds four solids');
  assert.equal(asked.told.solids, 8, 'eight parted');
  assert.equal(asked.told.order.length, 4, 'the writer tells four written');
  assert.equal(slicedExportNote(asked.told), ' · 4 sliced pieces written as 4 separate solids, set 0.01 mm apart at the cut');
});

test('the line counts what is written, and with fewer than two says nothing of separate solids', () => {
  const told = order => ({ solids: 3, joined: 0, parts: new Map(), names: new Map(), order });
  assert.equal(slicedExportNote(told([1, 3])), ' · 2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut');
  assert.equal(slicedExportNote(told([2])), '');
  // (Before the writer has told: the count the parting made.)
  assert.equal(slicedExportNote(told(undefined)), ' · 3 sliced pieces written as 3 separate solids, set 0.01 mm apart at the cut');
});
