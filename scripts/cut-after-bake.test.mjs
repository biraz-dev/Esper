import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, group, parentOf } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery } from './bake-kit.mjs';

// Bake SDF of a shape inside a group hides its originals in a group of their own, inside that group ("Spout ·
// originals" in Pot). A cut that took the group in whole was then refused for them, as for any shape not on show
// (the review of 19 December), and its words ("Show it, or take it out of Pot") would have undone the bake: shown,
// the original stands over its baked copy. They are hidden only as a bake's originals, a copy put by that takes no
// part in the form: such a cut goes ahead, and cuts them with their group, as any hidden shape was cut before the
// refusal. A shape the owner hid or isolated still stops it, among the originals too. The group is marked so
// (`bakeOriginals`), through Undo and in the project.
//
// Wrong cures tried, each failing a test: no refusal for any shape hidden in a hidden group (the owner's own hidden
// group then stops nothing); a refusal skipped for any shape in a bake's originals, hidden or not by the owner (one
// the owner hid among them stops nothing); the mark left out of Undo or the project (after Undo, or saved and opened
// again, the cut is refused once more).
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { applyObjectVisibility, setObjectsHidden } = await load('object-visibility');
const { createLocatorGeometry, isLocator } = await load('locator');

// Pot holds Body and Spout, 72 and 36 mm across, Blend 10 mm; Spout is baked.
async function bakedSpout() {
  const body = sphere(-.6, 'Body', .9), spout = sphere(.7, 'Spout', .45), pot = group('Pot', [body, spout]), objects = [pot, body, spout];
  enlarged(objects, 40);
  for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = 10;
  const done = await bakery(objects).bake([spout]);
  assert.equal(parentOf(done.group, objects), pot, 'the originals stand in Pot');
  return { objects, body, spout, pot, baked: done.mesh, originals: done.group };
}
// A Line across Body and the baked spout, nothing selected.
const across = tools => tools.cut(tools.pixel(-4, 2), tools.pixel(4, 2));

test('after Bake SDF of a shape inside a group, a cut or Slice across the group goes ahead: its originals are hidden only as a bake\'s', async () => {
  for (const slice of [false, true]) {
    const { objects, originals } = await bakedSpout(), tools = page(objects, { slice }), count = objects.length;
    assert.equal(originals.userData.bakeOriginals, true);
    across(tools);
    assert.match(tools.reports.at(-1), slice ? /^Slice · Group is two pieces now/ : /^Line cut · Cutter added to Group, a new group holding the cut solids/);
    assert.ok(objects.length > count, 'made');
  }
});

test('a shape the owner hid, or isolated, among a bake\'s originals still stops the cut', async () => {
  // The originals shown, and Spout's own eye closed.
  {
    const { objects, spout, originals } = await bakedSpout(), tools = page(objects, { slice: false }), count = objects.length;
    setObjectsHidden([originals], false); setObjectsHidden([spout], true); applyObjectVisibility(objects);
    across(tools);
    assert.equal(tools.reports.at(-1), 'Line cut · Not cut: it would reach Spout too, which is hidden in Pot · Show it, or take it out of Pot, and cut again');
    assert.equal(objects.length, count, 'nothing added');
  }
  // Spout's own eye closed as well as its group's.
  {
    const { objects, spout } = await bakedSpout(), tools = page(objects, { slice: false });
    setObjectsHidden([spout], true); applyObjectVisibility(objects);
    across(tools);
    assert.equal(tools.reports.at(-1), 'Line cut · Not cut: it would reach Spout too, which is hidden in Pot · Show it, or take Spout · originals out of Pot, and cut again');
  }
  // A group of the owner's own, hidden: what it holds stops the cut, as before.
  {
    const { objects, originals } = await bakedSpout(), tools = page(objects, { slice: false });
    delete originals.userData.bakeOriginals;
    across(tools);
    assert.match(tools.reports.at(-1), /^Line cut · Not cut: it would reach Spout too, which is hidden in Pot/);
  }
});

test('the mark on a bake\'s originals is kept through Undo and in the project; anything but yes or no is refused on opening', async () => {
  const state = objects => ({ objects: captureSceneObjects(objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const { objects } = await bakedSpout();
  // (As the page makes them: a null with a null's geometry.)
  for (const mesh of objects) { mesh.material = new THREE.MeshMatcapMaterial(); if (isLocator(mesh) && !mesh.geometry.getAttribute('position')) mesh.geometry = createLocatorGeometry(); }
  const marked = rows => rows.filter(row => row.bakeOriginals === true).map(row => row.name);
  const captured = captureSceneObjects(objects);
  assert.deepEqual(marked(captured), ['Spout · originals']);
  // Undo brings the scene back from such rows: the cut still goes ahead.
  const restored = captured.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
  applyObjectVisibility(restored);
  const undone = page(restored, { slice: false });
  across(undone);
  assert.match(undone.reports.at(-1), /^Line cut · Cutter added to Group/);
  // Saved and opened again: the same.
  const text = encodeProject(state(objects)), opened = decodeProject(text).scene.objects;
  assert.deepEqual(marked(opened), ['Spout · originals']);
  assert.equal(text.split('"bakeOriginals":true').length, 2, 'said once');
  const reopened = opened.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
  applyObjectVisibility(reopened);
  const again = page(reopened, { slice: false });
  across(again);
  assert.match(again.reports.at(-1), /^Line cut · Cutter added to Group/);
  for (const wrong of ['1', '"yes"', '[]']) assert.throws(() => decodeProject(text.replace('"bakeOriginals":true', `"bakeOriginals":${wrong}`)), wrong);
  // (A no is the same as not saying: it is not written back.)
  assert.ok(decodeProject(text.replace('"bakeOriginals":true', '"bakeOriginals":false')).scene.objects.every(row => row.bakeOriginals === undefined));
});
