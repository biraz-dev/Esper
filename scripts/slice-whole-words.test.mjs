import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { page, sphere, group } from './slice-kit.mjs';
import { exportedSTL, firstDifference, stlTriangles, openEdges, volumeOf } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// What the export line says where both pieces of a Slice are written whole, as drawn (the third review, 18 December).
//
// - An instance that shows both pieces: the form is written as drawn, its pieces one solid, as the design note has it,
//   but the line said nothing, the one such fallback with no words.
// - Under a Symmetry at the cut, each piece written apart was open, and so was the form as drawn (the Symmetry's own
//   fault). The line said the pieces "would not close as separate solids" and were "written as one solid, as drawn", as
//   though that were closed. It no longer says so. Since 31 December a Symmetry leaves no form open
//   (symmetry-export.test.mjs), so that one is written closed and nothing is said of it; the words are for what can still
//   be open for another reason (slice-open-solids.test.mjs, scene 656, reaches them).
//
// Wrong cures tried: the instance counted but given no words, and words given where nothing was counted (an export
// with no instance then speaks of one).
const { slicedExportNote } = await load('export-selection');
const { createLocatorGeometry } = await load('locator');
const SIZE = 40;
const INSTANCE = ' · Sliced pieces that an instance shows together are written as one solid, as drawn';
const UNCLOSED = ' · Sliced pieces that would not close as separate solids are written as drawn, which may be open too';
const bytes = view => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
/** A ball 100 mm across, Blend 10 mm, sliced in place through its middle by a Line, nothing selected: the scene and its
 * two pieces' top objects. */
function slicedBall() {
  const objects = [sphere(0, 'Ball', 1.25)], tools = page(objects);
  tools.selection.select([]);
  tools.cut(tools.pixel(0, -3), tools.pixel(0, 3));
  const tops = objects.filter(object => typeof object.userData.sliceId === 'string' && !objects.some(other => other.uuid === object.userData.parentId));
  assert.equal(tops.length, 2, tools.reports.at(-1));
  return { objects, tops };
}
function printSized(objects) {
  for (const object of objects) {
    object.position.multiplyScalar(SIZE); object.scale.multiplyScalar(SIZE);
    const { sdf } = object.userData;
    if (sdf) for (const key of ['blend', 'wall']) if (typeof sdf[key] === 'number') sdf[key] *= SIZE;
  }
  for (const object of objects) object.updateMatrixWorld(true);
  return objects;
}

test('an instance that shows both pieces of a Slice: written whole, as drawn, and the line says so', async () => {
  const { objects, tops } = slicedBall(), both = group('Both', tops);
  const instance = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  instance.userData = { kind: 'instance', shading: 'white', parentId: null, instanceSourceId: both.uuid };
  instance.name = 'Instance 1'; instance.position.x = 3;
  objects.push(both, instance);
  printSized(objects);
  const asked = await exportedSTL(objects), drawn = await exportedSTL(objects, [], { apart: false });
  assert.equal(asked.told.solids, 0, 'not parted');
  assert.equal(asked.told.instanced, 1, 'one form written whole for an instance');
  assert.equal(firstDifference(bytes(asked.stl), bytes(drawn.stl)), -1, 'the file is the form as drawn, to the byte');
  assert.equal(slicedExportNote(asked.told), INSTANCE);
  // With the instance gone, the pieces part, and nothing is said of an instance.
  objects.splice(objects.indexOf(instance), 1);
  const alone = await exportedSTL(objects);
  assert.equal(alone.told.solids, 2);
  assert.ok(!slicedExportNote(alone.told).includes('instance'), slicedExportNote(alone.told));
});

test('both pieces under a Symmetry at the cut: the whole ball, closed, and the line says nothing of an open solid', async () => {
  const { objects, tops } = slicedBall();
  const symmetry = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial());
  symmetry.userData = { kind: 'symmetry', shading: 'white', parentId: null }; symmetry.name = 'Symmetry 1';
  for (const top of tops) top.userData.parentId = symmetry.uuid;
  objects.unshift(symmetry);
  printSized(objects);
  const asked = await exportedSTL(objects);
  // (The Symmetry keeps the piece on its own side of the cut and mirrors it: the whole ball again. The other holds nothing.)
  const triangles = stlTriangles(asked.stl), ball = 4 / 3 * Math.PI * (1.25 * SIZE) ** 3;
  assert.equal(openEdges(triangles), 0, 'the file is closed');
  assert.ok(Math.abs(volumeOf(triangles) / ball - 1) < .002, `it holds the ball: ${volumeOf(triangles)} of ${ball} cubic mm`);
  assert.ok(!asked.told.unclosed, 'nothing was written whole for being open');
  assert.equal(slicedExportNote(asked.told), '');
});

test('the words of the two lines, and none where nothing was counted', () => {
  const told = more => ({ solids: 0, joined: 0, parts: new Map(), ...more });
  assert.equal(slicedExportNote(told({ instanced: 1 })), INSTANCE);
  assert.equal(slicedExportNote(told({ unclosed: 1 })), UNCLOSED);
  assert.equal(slicedExportNote(told({})), '');
});
