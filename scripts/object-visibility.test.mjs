import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

const { isObjectVisible, setObjectsHidden, showObjects, isolateSelection, isolateRefusal, showAll, exitIsolation, applyObjectVisibility } = await load('object-visibility');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const geometry = new THREE.BoxGeometry(), material = new THREE.MeshMatcapMaterial();
function model(name, parent) {
  const mesh = new THREE.Mesh(geometry, material); mesh.name = name;
  mesh.userData = { kind: 'cube', shading: 'white', parentId: parent?.uuid ?? null };
  return mesh;
}
const flags = objects => objects.map(object => [object.userData.hidden === true, object.userData.isolatedOut === true]);
function scene(objects) {
  return { objects: captureSceneObjects(objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } };
}

test('manual hide follows logical hierarchy and showing a parent preserves hidden children', () => {
  const parent = model('parent'), child = model('child', parent), sibling = model('sibling', parent), objects = [child, sibling, parent];
  setObjectsHidden([child], true); setObjectsHidden([parent], true);
  assert.equal(applyObjectVisibility(objects), true); assert(objects.every(object => !object.visible));
  assert.equal(showObjects([parent], objects), 1);
  applyObjectVisibility(objects);
  assert.equal(parent.visible, true); assert.equal(child.visible, false); assert.equal(sibling.visible, true);
  assert.equal(isObjectVisible(child, objects), false); assert.equal(isObjectVisible(sibling, objects), true);
  setObjectsHidden([parent], true); showObjects([child], objects); applyObjectVisibility(objects);
  assert.equal(parent.visible, true); assert.equal(child.visible, true); assert.equal(sibling.visible, true);
  assert.equal(applyObjectVisibility(objects), false, 'An unchanged visibility update is a no-op.');
});

test('isolating a child hides its model parent and siblings while retaining the selected branch', () => {
  const parent = model('Suzanne'), child = model('instance', parent), grandchild = model('child', child), sibling = model('sibling', parent), other = model('other');
  const objects = [parent, child, grandchild, sibling, other];
  setObjectsHidden([parent, grandchild, other], true);
  const beforePositions = objects.map(object => object.matrix.toArray());
  assert.equal(isolateSelection([child], objects), 4);
  applyObjectVisibility(objects);
  assert.deepEqual(objects.map(object => object.visible), [false, true, true, false, false]);
  assert.equal(parent.userData.hidden, false, 'Hidden ancestors must not suppress the selected descendant.');
  assert.equal(parent.userData.isolatedOut, true, 'An unselected model ancestor must not render.');
  assert.equal(other.userData.hidden, true, 'Isolation preserves unrelated manual hide flags.');
  assert.equal(isolateSelection([child], objects), 0);
  assert.deepEqual(objects.map(object => object.matrix.toArray()), beforePositions);
  assert(objects.every(object => object.geometry === geometry && object.material === material));
});

test('isolation and Show All are repeatable, selection-safe commands', () => {
  const a = model('a'), b = model('b', a), c = model('c'); const objects = [a, b, c];
  const before = flags(objects);
  assert.equal(isolateSelection([], objects), 0); assert.deepEqual(flags(objects), before);
  assert.equal(isolateSelection([model('removed')], objects), 0); assert.deepEqual(flags(objects), before);
  isolateSelection([a], objects); applyObjectVisibility(objects);
  assert.deepEqual(objects.map(object => object.visible), [true, true, false]);
  setObjectsHidden([b], true);
  assert.equal(showAll(objects), 2); applyObjectVisibility(objects);
  assert(objects.every(object => object.visible)); assert.deepEqual(flags(objects), [[false, false], [false, false], [false, false]]);
  assert.equal(showAll(objects), 0);
});

test('showing an isolated branch unmasks descendants but respects individual hide flags', () => {
  const parent = model('parent'), child = model('child', parent), sibling = model('sibling', parent), other = model('other');
  const objects = [parent, child, sibling, other];
  setObjectsHidden([sibling], true); isolateSelection([other], objects);
  showObjects([parent], objects); applyObjectVisibility(objects);
  assert.deepEqual(objects.map(object => object.visible), [true, true, false, true]);
  assert.equal(showObjects([model('not in scene')], objects), 0);
});

test('visibility traversal handles deep, reordered, and defensively cyclic hierarchies', () => {
  const objects = Array.from({ length: 10_000 }, (_, i) => ({ uuid: `object-${i}`, userData: { parentId: i ? `object-${i - 1}` : null }, visible: true })).reverse();
  objects.at(-1).userData.hidden = true;
  applyObjectVisibility(objects); assert(objects.every(object => !object.visible));
  showAll(objects); applyObjectVisibility(objects); assert(objects.every(object => object.visible));
  objects.at(-1).userData.parentId = objects[0].uuid;
  assert.equal(isObjectVisible(objects[0], objects), false);
  applyObjectVisibility(objects); assert(objects.every(object => !object.visible));
  objects.at(-1).userData.parentId = null;
  applyObjectVisibility(objects); assert(objects.every(object => object.visible));
});

test('history snapshots preserve own visibility flags independently from derived parent display', () => {
  const parent = model('parent'), child = model('child', parent), objects = [parent, child];
  isolateSelection([child], objects); applyObjectVisibility(objects);
  const rows = captureSceneObjects(objects);
  assert.equal(rows[0].hidden, false); assert.equal(rows[0].isolatedOut, true); assert.equal(rows[1].hidden, false);
  const restored = rows.map(row => restoreSceneObject(row, material));
  applyObjectVisibility(restored);
  assert.deepEqual(restored.map(object => object.visible), [false, true]);
  showAll(restored); applyObjectVisibility(restored);
  assert.equal(rows[0].isolatedOut, true, 'Restoring and revealing do not mutate retained history.');
});

test('v1 projects retain hidden and isolated objects and accept older documents without either flag', () => {
  const parent = model('parent'), child = model('child', parent), other = model('other'), objects = [parent, child, other];
  setObjectsHidden([other], true); isolateSelection([child], objects);
  const text = encodeProject(scene(objects)), decoded = decodeProject(text);
  const restored = decoded.scene.objects.map(row => restoreSceneObject(row, material));
  assert.deepEqual(flags(restored), flags(objects)); applyObjectVisibility(restored);
  assert.deepEqual(restored.map(object => object.visible), [false, true, false]);
  const legacy = JSON.parse(text);
  for (const row of legacy.scene.objects) { delete row.hidden; delete row.isolatedOut; }
  assert(decodeProject(JSON.stringify(legacy)).scene.objects.every(row => row.hidden === false && row.isolatedOut === false));
  for (const key of ['hidden', 'isolatedOut']) for (const value of [null, 'false', 0, 1, []]) {
    const bad = JSON.parse(text); bad.scene.objects[0][key] = value;
    assert.throws(() => decodeProject(JSON.stringify(bad)), /visibility|isolation/);
  }
});

test('Exit Isolate returns to the scene as it was; Show All reveals everything', () => {
  const a = model('a'), b = model('b'), c = model('c', a), objects = [a, b, c];
  setObjectsHidden([b], true);
  isolateSelection([a], objects); applyObjectVisibility(objects);
  assert.deepEqual(objects.map(object => object.visible), [true, false, true]);
  assert.equal(exitIsolation(objects), 1); applyObjectVisibility(objects);
  assert.deepEqual(objects.map(object => object.visible), [true, false, true], 'b, hidden before, stays hidden');
  assert.equal(exitIsolation(objects), 0, 'nothing to exit');
  assert.equal(showAll(objects), 1); applyObjectVisibility(objects);
  assert(objects.every(object => object.visible), 'Show All reveals b');
  // Isolating what was hidden shows it, and exiting hides it again, with the
  // parent it had to show; a second isolation keeps what the first marked.
  setObjectsHidden([a], true); isolateSelection([c], objects); applyObjectVisibility(objects);
  assert.deepEqual(objects.map(object => object.visible), [false, false, true]);
  isolateSelection([a], objects); exitIsolation(objects); applyObjectVisibility(objects);
  assert.deepEqual(flags(objects), [[true, false], [false, false], [false, false]]);
  assert.deepEqual(objects.map(object => object.visible), [false, true, false]);
  // A show asked for while isolated is kept.
  isolateSelection([a], objects); showObjects([a], objects); exitIsolation(objects); applyObjectVisibility(objects);
  assert.equal(a.userData.hidden, false); assert(objects.every(object => object.visible));
});

test('what isolation showed is kept through history and projects', () => {
  const a = model('a'), b = model('b'), objects = [a, b];
  setObjectsHidden([a], true); isolateSelection([a], objects);
  const rows = captureSceneObjects(objects);
  assert.equal(rows[0].shownByIsolation, true); assert.equal('shownByIsolation' in rows[1], false, 'only where isolation showed it');
  const restored = decodeProject(encodeProject(scene(objects))).scene.objects.map(row => restoreSceneObject(row, material));
  exitIsolation(restored); applyObjectVisibility(restored);
  assert.deepEqual(restored.map(object => [object.userData.hidden === true, object.visible]), [[true, false], [false, true]]);
});

// Isolate shows what it isolates, hidden or not, and its groups. A bake's originals, hidden (main-bake.ts stowForm), it
// showed too, with the group that holds them: they took part in the form again beside their baked copy (the review of
// 19 December). They stay hidden now, with all they hold, untouched, even where they or a shape in them are what is
// isolated: shown, they would stand over their baked copy. Shown again by the owner, they are any group's shapes.
//
// Wrong cures tried, each failing: only the group of originals kept hidden (the flags of what it holds are changed:
// shown at once, should the owner show the group while isolated); only what is isolated with what it holds (a shape in
// the originals isolated shows them); any group of originals kept so, shown or not (the owner's own hidden knob in it,
// shown again, stays hidden).
test('Isolate leaves a bake\'s originals hidden, with all they hold; Exit Isolate as before', () => {
  // Pot holds Body, Spout · baked, Old (hidden by the owner) and Spout · originals (hidden by the bake), which holds Spout
  // and beneath it Knob, hidden by the owner before the bake.
  const pot = model('Pot'), body = model('Body', pot), baked = model('Spout · baked', pot), old = model('Old', pot);
  const originals = model('Spout · originals', pot), spout = model('Spout', originals), knob = model('Knob', spout);
  originals.userData.bakeOriginals = true;
  const objects = [pot, body, baked, old, originals, spout, knob], stowed = [originals, spout, knob];
  setObjectsHidden([old, originals, knob], true); applyObjectVisibility(objects);
  const before = flags(objects);
  const shown = () => { applyObjectVisibility(objects); return objects.filter(object => object.visible).map(object => object.name).join(', '); };
  isolateSelection([pot], objects);
  assert.equal(shown(), 'Pot, Body, Spout · baked, Old', 'Old shown by isolation, as before; the originals not');
  assert.deepEqual(flags(stowed), [[true, false], [false, false], [true, false]], 'nothing in the originals touched');
  exitIsolation(objects);
  assert.deepEqual(flags(objects), before);
  // The originals isolated, or a shape in them: nothing changes (they would stay hidden in an empty view: the test below).
  for (const chosen of [originals, spout, knob]) {
    assert.equal(isolateSelection([chosen], objects), 0, `${chosen.name} isolated`);
    assert.deepEqual(flags(objects), before, `${chosen.name} isolated: nothing touched`);
  }
  // With a shape shown beside them, they stay hidden, as before.
  isolateSelection([body, spout], objects);
  assert.equal(shown(), 'Body', 'Body and Spout isolated');
  assert.deepEqual(flags(stowed).map(([hidden]) => hidden), [true, false, true], 'nothing in the originals touched');
  exitIsolation(objects);
  assert.deepEqual(flags(objects), before);
  // A bake of a group whose originals held an earlier bake's: both stay hidden.
  const vase = model('Vase'), outer = model('Pot · originals', vase);
  outer.userData.bakeOriginals = true; pot.userData.parentId = outer.uuid;
  const nested = [vase, outer, ...objects];
  setObjectsHidden([outer], true); applyObjectVisibility(nested);
  const was = flags(nested);
  isolateSelection([vase], nested); applyObjectVisibility(nested);
  assert.equal(nested.filter(object => object.visible).map(object => object.name).join(', '), 'Vase');
  exitIsolation(nested);
  assert.deepEqual(flags(nested), was);
  setObjectsHidden([outer], false); pot.userData.parentId = null;
  // Shown again by the owner: Isolate shows the knob hidden in them, as in any group, and Exit Isolate hides it again.
  setObjectsHidden([originals], false);
  isolateSelection([pot], objects);
  assert.equal(shown(), 'Pot, Body, Spout · baked, Old, Spout · originals, Spout, Knob');
  exitIsolation(objects);
  assert.equal(shown(), 'Pot, Body, Spout · baked, Spout · originals, Spout');
});

// Isolate of a bake's hidden originals alone, or of shapes in them, left them hidden and isolated all else out of
// view: an empty view, and no word why (the third review of 19 December). It does nothing now, and says why, on the
// page's own button. Wrong cures tried, each failing: as before (isolated into an empty view); refused where any
// object selected is in them (a shape shown beside them is isolated, as before); the words with the page's own Isolate
// left as it was.
test('Isolate of a bake\'s hidden originals alone, or of shapes in them, does nothing and says so', () => {
  const pot = model('Pot'), body = model('Body', pot), baked = model('Spout · baked', pot);
  const originals = model('Spout · originals', pot), spout = model('Spout', originals), knob = model('Knob', spout);
  originals.userData.bakeOriginals = true;
  const objects = [pot, body, baked, originals, spout, knob];
  setObjectsHidden([originals], true); applyObjectVisibility(objects);
  const before = flags(objects);
  for (const [chosen, said] of [[[originals], 'Not isolated: Spout · originals is a bake\'s hidden originals · Show it first'],
    [[spout], 'Not isolated: Spout is in Spout · originals, a bake\'s hidden originals · Show it first'],
    [[spout, knob], 'Not isolated: Spout and Knob are in Spout · originals, a bake\'s hidden originals · Show them first']]) {
    assert.equal(isolateRefusal(chosen, objects), said);
    assert.equal(isolateSelection(chosen, objects), 0);
    assert.deepEqual(flags(objects), before, 'nothing changed');
  }
  assert.equal(isolateRefusal([spout, body], objects), null, 'with a shape shown beside them');
  assert.equal(isolateRefusal([], objects), null, 'nothing selected');
  // The page's own Isolate says so, and changes nothing.
  const source = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8');
  const start = source.indexOf("  document.querySelector<HTMLButtonElement>('#isolate-selection')!.onclick"), end = source.indexOf("  document.querySelector<HTMLButtonElement>('#exit-isolation')", start);
  assert.ok(start >= 0 && end > start, 'main-arrange.ts still sets Isolate\'s click, then Exit Isolate\'s');
  const button = {}, reports = [], changes = [];
  new Function('document', 'changeVisibility', 'report', 'isolateSelection', 'isolateRefusal', 'getSelected', 'objects', 'isInteracting', 'placementActive',
    ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(
    { querySelector: () => button }, (change, message) => changes.push(message), said => reports.push(said), isolateSelection, isolateRefusal, () => [originals], objects,
    () => false, () => false);
  button.onclick();
  assert.deepEqual([reports.at(-1), changes.length], ['Not isolated: Spout · originals is a bake\'s hidden originals · Show it first', 0]);
  // Shown again by the owner, they are any group's shapes.
  setObjectsHidden([originals], false);
  assert.equal(isolateRefusal([spout], objects), null);
});
