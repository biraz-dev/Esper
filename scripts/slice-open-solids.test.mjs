import test from 'node:test';
import assert from 'node:assert/strict';
import { makeScene } from './slice-search-kit.mjs';
import { exportedSTL, stlTriangles, shellsOf, openEdges, taken } from './slice-export-kit.mjs';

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
