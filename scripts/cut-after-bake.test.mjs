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
// refusal. The group is marked so (`bakeOriginals`), through Undo and in the project. Nothing inside it, while it is
// hidden, stops a cut (the review of 19 December, again): at any depth (a knob beneath the baked shape, now baked with
// it; the originals of a bake of a group that held an earlier bake's), and whatever its own eye says (a knob the owner
// hid before the bake was told "Show it", which would have stood the original over its baked copy). Shown again by the
// owner, its shapes are judged as any others; and a shape the owner hid or isolated elsewhere still stops the cut.
//
// Wrong cures tried, each failing a test: no refusal for any shape hidden in a hidden group (the owner's own hidden
// group then stops nothing); a refusal skipped for any shape in a bake's originals, shown again or not (one the owner
// hid among them, shown again, stops nothing); the mark left out of Undo or the project (after Undo, or saved and opened
// again, the cut is refused once more); put by only where the shape's own eye is open and its own group is the
// hidden originals (as the review wrote it: a knob beneath the baked shape, one the owner hid, and the originals of
// a bake of a group all stop the cut); the rule as it was (each object above the shape that is hidden must be such a
// group, its own eye included).
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { applyObjectVisibility, setObjectsHidden } = await load('object-visibility');
const { createLocatorGeometry, isLocator } = await load('locator');

// Pot holds Body and Spout, 72 and 36 mm across, Blend 10 mm; Spout is baked. `more(spout)`: shapes beneath Spout,
// made before the bake.
async function bakedSpout(more = () => []) {
  const body = sphere(-.6, 'Body', .9), spout = sphere(.7, 'Spout', .45), pot = group('Pot', [body, spout]), objects = [pot, body, spout, ...more(spout)];
  enlarged(objects, 40);
  for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = 10;
  applyObjectVisibility(objects);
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

// A knob 12 mm across beneath Spout, where the Line passes through it (`hidden`: by the owner, before the bake).
const knob = (name, hidden = false) => spout => {
  const shape = sphere(.7, name, .15);
  shape.position.y = .05; shape.userData.parentId = spout.uuid; if (hidden) shape.userData.hidden = true;
  return [shape];
};
const goesAhead = (tools, slice, label) => assert.match(tools.reports.at(-1), slice ? /^Slice · Group is two pieces now/ : /^Line cut · Cutter added to Group/, label);

// Inside a bake's originals, hidden, nothing stops a cut or a Slice: at any depth, whatever its own eye says.
for (const [label, more, spoutHidden] of [
  // A knob the owner hid before the bake, put by beneath Spout (it was told "Show it").
  ['a knob the owner hid before the bake', knob('H', true), false],
  // A knob shown, baked with Spout: an original beneath another original.
  ['a knob baked with Spout, beneath it', knob('K'), false],
  // A bead shown beneath a knob the owner hid, and Spout's own eye closed as well as its group's.
  ['a bead beneath a knob the owner hid, Spout hidden too', spout => {
    const [h] = knob('H', true)(spout), bead = sphere(.7, 'Bead', .1);
    bead.position.y = .05; bead.userData.parentId = h.uuid;
    return [h, bead];
  }, true],
]) test(`inside a bake's originals, hidden, nothing stops a cut or a Slice: ${label}`, async () => {
  for (const slice of [false, true]) {
    const { objects, spout, originals } = await bakedSpout(more);
    assert.ok(objects.filter(object => object.userData.parentId === spout.uuid).length, 'beneath Spout');
    assert.equal(parentOf(spout, objects), originals);
    if (spoutHidden) { setObjectsHidden([spout], true); applyObjectVisibility(objects); }
    const tools = page(objects, { slice });
    across(tools);
    goesAhead(tools, slice, slice ? 'Slice' : 'Line cut');
  }
});

// Vase holds Pot and Lid (24 mm across, above the Line); Spout is baked, then Pot (with Spout's originals in it, and
// Spout · baked beside it). `outer`: Pot's originals, in Vase; `inner`: Spout's, in Pot.
async function bakedTwice() {
  const { objects, pot } = await bakedSpout(), lid = sphere(0, 'Lid', .3), vase = group('Vase', [pot, lid]);
  lid.position.y = 1.1; enlarged([lid], 40); lid.userData.sdf.blend = 10;
  objects.push(lid); objects.unshift(vase); applyObjectVisibility(objects);
  const outer = (await bakery(objects).bake([pot])).group, inner = objects.find(object => object.name === 'Spout · originals');
  assert.deepEqual([parentOf(outer, objects), parentOf(inner, objects)], [vase, pot]);
  return { objects, outer, inner, spout: objects.find(object => object.name === 'Spout') };
}

test('the originals of a bake of a group that holds an earlier bake\'s stop nothing, while either group of originals is hidden', async () => {
  for (const slice of [false, true]) {
    const { objects } = await bakedTwice(), tools = page(objects, { slice });
    across(tools);
    goesAhead(tools, slice, slice ? 'Slice' : 'Line cut');
  }
  // Spout's own originals shown again and Spout hidden: still inside the hidden originals of Pot's bake.
  {
    const { objects, inner, spout } = await bakedTwice();
    setObjectsHidden([inner], false); setObjectsHidden([spout], true); applyObjectVisibility(objects);
    const tools = page(objects, { slice: false });
    across(tools);
    goesAhead(tools, false, 'the inner originals shown, Spout hidden');
  }
  // Both shown again, Spout hidden: judged as any shape.
  {
    const { objects, outer, inner, spout } = await bakedTwice();
    setObjectsHidden([outer, inner], false); setObjectsHidden([spout], true); applyObjectVisibility(objects);
    const tools = page(objects, { slice: false });
    across(tools);
    assert.match(tools.reports.at(-1), /^Line cut · Not cut: it would reach Spout too, which is hidden in Vase · Show it, or take /);
  }
});

test('shown again by the owner, a bake\'s originals are judged as any shapes: one hidden by its own eye stops the cut; so does any hidden group of the owner\'s', async () => {
  // The originals shown, and Spout's own eye closed.
  {
    const { objects, spout, originals } = await bakedSpout(), tools = page(objects, { slice: false }), count = objects.length;
    setObjectsHidden([originals], false); setObjectsHidden([spout], true); applyObjectVisibility(objects);
    across(tools);
    assert.equal(tools.reports.at(-1), 'Line cut · Not cut: it would reach Spout too, which is hidden in Pot · Show it, or take it out of Pot, and cut again');
    assert.equal(objects.length, count, 'nothing added');
  }
  // The originals shown, and a knob the owner hid before the bake.
  {
    const { objects, originals } = await bakedSpout(knob('H', true));
    setObjectsHidden([originals], false); applyObjectVisibility(objects);
    const tools = page(objects, { slice: true });
    across(tools);
    assert.equal(tools.reports.at(-1), 'Slice · Not sliced: it would reach H too, which is hidden in Pot · Show it, or take it out of Pot, and slice again');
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
