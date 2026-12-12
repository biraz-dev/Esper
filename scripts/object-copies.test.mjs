import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { relinkCopies, leaveIsolationBehind } = await load('object-copies');
const { withDescendants, parentOf } = await load('hierarchy');
const { setObjectsHidden, isolateSelection, exitIsolation, applyObjectVisibility } = await load('object-visibility');

function object(kind, parent = null) {
  const mesh = new THREE.Mesh();
  mesh.userData = { kind, parentId: parent?.uuid ?? null };
  return mesh;
}
// As main.ts makes them: each copy a clone (userData deep-copied) naming its original.
function copiesOf(selected, objects) {
  return withDescendants(selected, objects).map(mesh => {
    const copy = mesh.clone(false);
    copy.userData.sourceId = mesh.uuid;
    return copy;
  });
}

test('a duplicate made in place stays under its original\'s parent; a paste goes to the root', () => {
  const group = object('null'), cutter = object('sdf-sphere', group), solid = object('sdf-box', group);
  cutter.userData.sdf = { operation: 'subtract' };
  const objects = [group, cutter, solid];
  const duplicate = copiesOf([cutter], objects);
  objects.push(...duplicate);
  relinkCopies(duplicate, objects);
  assert.equal(parentOf(duplicate[0], objects), group, 'the copied cutter still cuts only inside its group');
  assert.equal(cutter.userData.parentId, group.uuid, 'the original is untouched');

  const pasted = copiesOf([cutter], objects);
  objects.push(...pasted);
  relinkCopies(pasted);
  assert.equal(pasted[0].userData.parentId, null, 'paste keeps its old behaviour');
});

test('a duplicated branch keeps its own hierarchy, and only its root keeps the outer parent', () => {
  const symmetry = object('symmetry'), group = object('null', symmetry), child = object('sdf-sphere', group);
  const objects = [symmetry, group, child];
  const copies = copiesOf([group], objects);
  objects.push(...copies);
  relinkCopies(copies, objects);
  const [groupCopy, childCopy] = copies;
  assert.equal(groupCopy.userData.parentId, symmetry.uuid);
  assert.equal(childCopy.userData.parentId, groupCopy.uuid);
});

test('a duplicate whose parent has gone from the scene goes to the root', () => {
  const group = object('null'), child = object('sdf-sphere', group);
  const copies = copiesOf([child], [group, child]);
  const objects = [child, ...copies]; // (the group deleted meanwhile)
  relinkCopies(copies, objects);
  assert.equal(copies[0].userData.parentId, null);
});

test('copies relink targets and sources among themselves and keep outside ones', () => {
  const surface = object('sdf-box'), source = object('sdf-sphere'), instance = object('instance');
  instance.userData.instanceSourceId = source.uuid;
  const scatter = object('scatter'); scatter.userData.scatter = { targetId: surface.uuid, count: 4 };
  const lattice = object('lattice'); lattice.userData.lattice = { offsets: [], targets: [source.uuid, surface.uuid] };
  const field = object('field'); field.userData.fieldTargets = [source.uuid];
  const objects = [surface, source, instance, scatter, lattice, field];
  const copies = copiesOf([source, instance, scatter, lattice, field], objects);
  relinkCopies(copies);
  const copy = original => copies.find(mesh => mesh.userData.sourceId === original.uuid);
  assert.equal(copy(instance).userData.instanceSourceId, copy(source).uuid);
  assert.equal(copy(scatter).userData.scatter.targetId, surface.uuid);
  assert.equal(copy(scatter).userData.scatter.count, 4);
  assert.deepEqual(copy(lattice).userData.lattice.targets, [copy(source).uuid, surface.uuid]);
  assert.deepEqual(copy(field).userData.fieldTargets, [copy(source).uuid]);
  assert.deepEqual(lattice.userData.lattice.targets, [source.uuid, surface.uuid], 'the originals are untouched');
  assert.equal(instance.userData.instanceSourceId, source.uuid);
});

// As main.ts pastes them (placeCopies): each clipboard entry cloned again, then relinked and its isolation settled.
function paste(clipboard, objects) {
  const copies = clipboard.map(entry => entry.clone(false));
  objects.push(...copies);
  relinkCopies(copies);
  leaveIsolationBehind(copies, objects);
  applyObjectVisibility(objects);
  return copies;
}

test('copies taken while isolated and pasted once it has ended carry none of its marks', () => {
  const kept = object('sdf-sphere'), out = object('sdf-box'), shown = object('sdf-sphere');
  const objects = [kept, out, shown];
  setObjectsHidden([shown], true);
  // Isolated with the hidden one: the other is isolated out of view, the hidden one shown while it lasts.
  isolateSelection([kept, shown], objects); applyObjectVisibility(objects);
  assert.equal(out.userData.isolatedOut, true); assert.equal(shown.userData.shownByIsolation, true);
  // Both picked in the Scene list and copied (Ctrl+C), then Exit Isolate: the scene as it was.
  const clipboard = copiesOf([out, shown], objects);
  exitIsolation(objects); applyObjectVisibility(objects);
  assert.equal(out.visible, true); assert.equal(shown.visible, false);
  // Ctrl+V: the copy of what was isolated out shows, as its original does now, and nothing is isolated.
  const [outCopy, shownCopy] = paste(clipboard, objects);
  assert.equal(outCopy.visible, true, 'the copy shows');
  assert.equal(objects.some(mesh => mesh.userData.isolatedOut === true), false, 'the view is not isolated');
  assert.equal(shownCopy.visible, true, 'shown, as pasted before');
  // A later isolation's end leaves them as they are: nothing marks them as shown by it.
  isolateSelection([kept, shownCopy], objects); exitIsolation(objects); applyObjectVisibility(objects);
  assert.equal(shownCopy.visible, true, 'not hidden by a later Exit Isolate');
  assert.equal(outCopy.visible, true);
  assert.deepEqual([outCopy, shownCopy].map(copy => [copy.userData.hidden === true, copy.userData.isolatedOut === true, copy.userData.shownByIsolation === true]),
    [[false, false, false], [false, false, false]]);
  // Hidden copied, hidden pasted: a copy keeps its own Hide.
  const [hiddenCopy] = paste(copiesOf([shown], objects), objects);
  assert.equal(hiddenCopy.userData.hidden, true); assert.equal(hiddenCopy.visible, false);
});

test('copies pasted while an isolation is in progress keep its marks, as before', () => {
  const kept = object('sdf-sphere'), out = object('sdf-box'), shown = object('sdf-sphere');
  const objects = [kept, out, shown];
  setObjectsHidden([shown], true);
  isolateSelection([kept, shown], objects); applyObjectVisibility(objects);
  const [outCopy, shownCopy] = paste(copiesOf([out, shown], objects), objects);
  assert.equal(outCopy.userData.isolatedOut, true); assert.equal(shownCopy.userData.shownByIsolation, true);
  exitIsolation(objects); applyObjectVisibility(objects);
  assert.deepEqual([outCopy.visible, shownCopy.visible], [out.visible, shown.visible], 'each ends as its original does');
});
