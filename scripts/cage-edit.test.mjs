import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Moving a Cage's points (src/cage-edit.ts, docs/cage-in-esper.md section 4): the record a gesture on their handles
// makes, as the lab's transform moves its points (cage/editor.js, transformedModel: each to v + w (T(v) - v), T the
// gizmo's change about its pivot), in the Cage's own units through its transform.

const { movedCage, cagePointWorld } = await load('cage-edit');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const material = new THREE.MeshMatcapMaterial();

/** A Cage placed, turned and scaled, as any shape may be. */
function placed(form = 'box') {
  const mesh = newCageMesh(cageForm(form), material, 'white');
  mesh.position.set(40, -10, 5); mesh.quaternion.setFromEuler(new THREE.Euler(.3, -.7, .2)); mesh.scale.set(2, 1.5, .5);
  mesh.updateMatrixWorld();
  return mesh;
}
/** A gesture's start on `ids`: each handle on its own point (Points on surface off), or `at` gives each one's place. */
function started(mesh, ids, weights = ids.map(() => 1), at = id => cagePointWorld(mesh, mesh.userData.cage, id)) {
  return { record: mesh.userData.cage, handles: ids.map((id, i) => ({ id, handle: at(id), point: cagePointWorld(mesh, mesh.userData.cage, id), weight: weights[i] })) };
}
/** How far the farthest of `ids` lies from where `expected` puts it, in millimetres in the world. */
function farthest(mesh, record, ids, expected) {
  return Math.max(...ids.map(id => cagePointWorld(mesh, record, id).distanceTo(expected(id))));
}

test('a handle moved moves its point by as much in the world, through the Cage\'s transform, and nothing else', () => {
  const mesh = placed(), start = started(mesh, [3]), move = new THREE.Vector3(4, -2, 7), kept = JSON.stringify(start.record);
  const next = movedCage(mesh, start, [{ at: start.handles[0].handle.clone().add(move) }]);
  assert.ok(next !== start.record, 'a new record');
  assert.ok(farthest(mesh, next, [3], () => start.handles[0].point.clone().add(move)) < 1e-9);
  assert.equal(next.verts.filter((point, id) => point !== start.record.verts[id]).length, 1, 'one point moved');
  // As the lab's drag makes it: folds allowed, the cells and creases those it had.
  assert.ok(next.freeform === true && next.cells === start.record.cells && next.creases === start.record.creases);
  assert.ok(JSON.stringify(start.record) === kept && start.record.verts !== next.verts, 'the record it had is left as it was');
});

test('a handle on the surface moves its point by its own move, and a frozen guide is dropped', () => {
  const mesh = placed('curl'), offset = new THREE.Vector3(0, 0, -6);
  // (The handle sits off its point, where the surface has it.)
  const start = started(mesh, [5], [1], id => cagePointWorld(mesh, mesh.userData.cage, id).add(offset));
  start.record.frozen = { guide: true };
  const next = movedCage(mesh, start, [{ at: start.handles[0].handle.clone().add(new THREE.Vector3(1, 1, 1)) }]);
  assert.ok(farthest(mesh, next, [5], () => start.handles[0].point.clone().add(new THREE.Vector3(1, 1, 1))) < 1e-9);
  assert.equal('frozen' in next, false);
});

test('nothing moved, or one handle turned or scaled about itself, is no edit: the very record comes back', () => {
  const mesh = placed(), start = started(mesh, [0]);
  assert.equal(movedCage(mesh, start, [{ at: start.handles[0].handle.clone() }]), start.record);
  const turned = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationY(1).scale(new THREE.Vector3(2, 2, 2)));
  assert.equal(movedCage(mesh, start, [{ at: start.handles[0].handle.clone(), linear: turned }]), start.record);
  const two = started(mesh, [0, 1]);
  assert.equal(movedCage(mesh, two, two.handles.map(({ handle }) => ({ at: handle.clone(), linear: new THREE.Matrix3() }))), two.record);
});

test('two handles or more turned and scaled by the gizmo take their points as the gizmo\'s change takes them, by their weights', () => {
  const mesh = placed('curl'), ids = [2, 7, 11, 20], weights = [1, 1, .5, .25];
  // Handles on the surface, a little off their points.
  const start = started(mesh, ids, weights, id => cagePointWorld(mesh, mesh.userData.cage, id).add(new THREE.Vector3(id % 3, -1, 2)));
  // The gizmo's change: about its pivot (the handles' weighted middle), turned and scaled unevenly, and moved.
  const pivot = new THREE.Vector3(), total = weights.reduce((sum, w) => sum + w, 0);
  start.handles.forEach(({ handle, weight }) => pivot.addScaledVector(handle, weight / total));
  const change = new THREE.Matrix4().makeTranslation(3, -4, 5).multiply(new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z))
    .multiply(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 2, 3).normalize(), .8)).multiply(new THREE.Matrix4().makeScale(1.5, .75, 2))
    .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
  const linear = new THREE.Matrix3().setFromMatrix4(change);
  // (As the gizmo moves its targets: tools.ts, applyWeightedTransform, the place lerped by the weight.)
  const now = start.handles.map(({ handle, weight }) => ({ at: handle.clone().lerp(handle.clone().applyMatrix4(change), weight), linear }));
  const next = movedCage(mesh, start, now);
  const expected = id => { const { point, weight } = start.handles[ids.indexOf(id)]; return point.clone().lerp(point.clone().applyMatrix4(change), weight); };
  assert.ok(farthest(mesh, next, ids, expected) < 1e-9, `${farthest(mesh, next, ids, expected)} mm off`);
  // The others stay.
  assert.equal(next.verts.filter((point, id) => !ids.includes(id) && point !== start.record.verts[id]).length, 0);
});

test('a pinned point stays where it is (the lab moves only points not pinned)', () => {
  const mesh = placed('horns'), pins = mesh.userData.cage.pins;
  assert.ok(pins?.length > 0, 'Twin horns has its base pinned');
  const free = mesh.userData.cage.verts.findIndex((_, id) => !pins.includes(id)), start = started(mesh, [pins[0], free]);
  const move = new THREE.Vector3(5, 0, 0), next = movedCage(mesh, start, start.handles.map(({ handle }) => ({ at: handle.clone().add(move) })));
  assert.equal(next.verts[pins[0]], start.record.verts[pins[0]], 'the pinned one stays');
  assert.ok(farthest(mesh, next, [free], () => start.handles[1].point.clone().add(move)) < 1e-9, 'the other moves');
  const pinnedOnly = started(mesh, [pins[0]]);
  assert.equal(movedCage(mesh, pinnedOnly, [{ at: pinnedOnly.handles[0].handle.clone().add(move) }]), pinnedOnly.record, 'only pinned: no edit');
});
