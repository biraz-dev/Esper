import test from 'node:test';
import assert from 'node:assert/strict';
import { page, sphere, field, group, withDescendants } from './slice-kit.mjs';
import { exportedSTL, stlTriangles, shellsOf } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// Where the sides of a Slice's cut cannot be told (a piece moved with its cutter), its form is written as drawn, and the
// export line said "Sliced pieces whose cut could not be followed are written as one solid, as drawn". A form bent by a
// Field is meshed as one with everything the Field can reach, so pieces moved 400 mm apart were such a form, and the line
// said so, of a file that holds them as two solids far apart (a reviewer's finding, scene 20078 of the random search).
// The line now says it only where the pieces as written share a corner (lie within 0.005 mm of each other), which is
// where a slicer would take them for one. (The wrong cures this fails: saying it of every such form, as before, and
// saying nothing of any form a Field bends.)
// (Until 31 December the scene was that numbered one, a Field beside the shape that was sliced. The other side of such a
// Slice now has the Field's copy, which goes with it, so the two are two forms once they are apart. What still holds
// both in one is a Field that comes after the Slice, over the group they are put in: the scene here.)
const { slicedExportNote } = await load('export-selection');
const SIZE = 40;
/** A ball 100 mm across sliced through its middle, its other side `apart` mm away, both in a group that a Field bends. */
function scene(apart) {
  const objects = [sphere(0, 'Ball', 1.25)], tools = page(objects);
  tools.selection.select([]); tools.cut(tools.pixel(0, -3), tools.pixel(0, 3));
  const pieces = objects.filter(object => object.userData.kind === 'sdf-sphere');
  assert.equal(pieces.length, 2, tools.reports.at(-1));
  for (const object of withDescendants([pieces[1]], objects)) object.position.x += apart / SIZE;
  const both = group('Both', pieces), over = field(null, both); objects.push(both, over);
  over.userData.field = { ...over.userData.field, radius: 12, translation: [0, .4, 0] };
  for (const object of objects) {
    object.position.multiplyScalar(SIZE); object.scale.multiplyScalar(SIZE);
    const { sdf, field: bend } = object.userData;
    if (sdf) for (const key of ['blend', 'wall']) if (typeof sdf[key] === 'number') sdf[key] *= SIZE;
    if (bend) { bend.radius *= SIZE; bend.translation = bend.translation.map(value => value * SIZE); }
    object.updateMatrixWorld(true);
  }
  return objects;
}

test('pieces a Field holds in one form, far apart, are not said to be written as one solid', async () => {
  const asked = await exportedSTL(scene(400));
  assert.equal(asked.jobs.length, 1, 'the Field holds both in one form');
  assert.equal(shellsOf(stlTriangles(asked.stl), .005).length, 2, 'the file holds the two pieces apart');
  assert.ok(!asked.told.whole, 'not counted as written whole');
  assert.equal(slicedExportNote(asked.told), '');
});

test('pieces that touch and whose cut cannot be followed are still said to be written as one solid', async () => {
  const asked = await exportedSTL(scene(0));
  assert.equal(shellsOf(stlTriangles(asked.stl), .005).length, 1, 'the file holds them as one');
  assert.equal(asked.told.whole, 1, 'written whole');
  assert.equal(slicedExportNote(asked.told), ' · Sliced pieces whose cut could not be followed are written as one solid, as drawn');
});
