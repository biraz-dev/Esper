import test from 'node:test';
import assert from 'node:assert/strict';
import { makeScene } from './slice-search-kit.mjs';
import { exportedSTL, stlTriangles, shellsOf } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// Where the sides of a Slice's cut cannot be told (a piece moved with its cutter), its form is written as drawn, and the
// export line said "Sliced pieces whose cut could not be followed are written as one solid, as drawn". A form bent by a
// Field is meshed as one with everything the Field can reach, so pieces moved 400 mm apart were such a form, and the line
// said so, of a file that holds them as two solids far apart (a reviewer's finding, its scene 20078 of the random
// search). The line now says it only where the pieces as written share a corner (lie within 0.005 mm of each other),
// which is where a slicer would take them for one. (The wrong cure this fails: saying nothing of any form a Field bends.)
const { slicedExportNote } = await load('export-selection');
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

test('pieces a Field holds in one form, far apart, are not said to be written as one solid', async () => {
  const made = scene(20078);
  assert.equal(made.made.join(', '), '1 shape, a Field bending the first shape, sliced by a Line, far');
  const asked = await exportedSTL(made.objects), shells = shellsOf(stlTriangles(asked.stl), .005).length;
  assert.equal(shells, 2, 'the file holds the two pieces apart');
  assert.ok(!asked.told.whole, 'not counted as written whole');
  assert.equal(slicedExportNote(asked.told), '');
});

test('pieces that touch and whose cut cannot be followed are still said to be written as one solid', async () => {
  // (Scene 151 of the search: a Field bending, sliced again across both, its cutters a hair apart: written whole.)
  const made = scene(151), asked = await exportedSTL(made.objects);
  assert.equal(asked.told.whole, 1, 'written whole');
  assert.equal(slicedExportNote(asked.told), ' · Sliced pieces whose cut could not be followed are written as one solid, as drawn');
});
