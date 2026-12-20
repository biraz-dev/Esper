import test from 'node:test';
import assert from 'node:assert/strict';
import { page, sphere } from './slice-kit.mjs';
import { rng, seeded } from './slice-search-kit.mjs';
import { exportedSTL, enlarged } from './slice-export-kit.mjs';

// The export line names a sliced solid by its piece, as the Scene list names it: the object the Slice marked. It took
// the name of the part's first shape by id, which can be a handle blended into the piece (a reviewer's finding): here a
// handle whose id comes first, blended into one piece of a sliced ball, and that piece's solid must be named after the
// piece, not the handle.
test('a solid is named after its piece, not a handle blended into it whose id comes first', async () => {
  const objects = seeded(rng(11), () => {
    const ball = sphere(0, 'Ball', 1), objects = [ball], tools = page(objects);
    tools.selection.select([ball]);
    tools.cut(tools.pixel(.15, 2), tools.pixel(.15, -2));
    assert.match(tools.reports.at(-1), /two pieces/);
    const handle = sphere(.95, 'Handle', .2);
    handle.userData.sdf.blend = .05; handle.uuid = '00000000-0000-4000-8000-000000000000'; handle.updateMatrixWorld();
    objects.unshift(handle);
    return enlarged(objects, 40);
  });
  const handle = objects.find(object => object.name === 'Handle');
  const asked = await exportedSTL(objects), number = asked.told.parts.get(handle.uuid);
  assert.equal(asked.told.solids, 2, 'two solids');
  const piece = objects.find(object => typeof object.userData.sliceId === 'string' && asked.told.parts.get(object.uuid) === number);
  assert.ok(piece, 'the handle joins a piece');
  assert.equal(asked.told.names.get(number), piece.name);
});
