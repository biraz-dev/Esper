import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { quaternionFromNormal, frameFromIntersection } = await load('workplane-frame');
const { captureTransform, applyTransform } = await load('group-transform');
const axis = (quaternion, x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(quaternion);
const close = (a, b) => assert(a.distanceTo(b) < 1e-8, `${a.toArray()} != ${b.toArray()}`);

function intersection(object, normal = new THREE.Vector3(0, 0, 1), smooth = undefined) {
  object.updateWorldMatrix(true, false);
  return {
    object, point: new THREE.Vector3(0.2, 0.3, 0.4).applyMatrix4(object.matrixWorld),
    face: { a: 0, b: 1, c: 2, materialIndex: 0, normal }, normal: smooth,
    distance: 1,
  };
}

test('workplane frame keeps positive Y on cardinal normals and a right-handed stable basis', () => {
  const normals = [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)];
  for (const normal of normals) {
    const q = quaternionFromNormal(normal);
    close(axis(q, 0, 1, 0), normal);
    close(new THREE.Vector3().crossVectors(axis(q, 1, 0, 0), axis(q, 0, 1, 0)), axis(q, 0, 0, 1));
    assert(Math.abs(q.length() - 1) < 1e-10);
    assert(q.angleTo(quaternionFromNormal(normal)) < 1e-7);
  }
  assert(quaternionFromNormal(new THREE.Vector3(0, 1, 0)).angleTo(new THREE.Quaternion()) < 1e-8);
  const nearA = quaternionFromNormal(new THREE.Vector3(1, 1e-10, 1e-10));
  const nearB = quaternionFromNormal(new THREE.Vector3(1, -1e-10, -1e-10));
  assert(nearA.angleTo(nearB) < 1e-7, 'no pole jitter');
});

test('surface frame transforms normals through rotated, nonuniformly scaled real parents without changing them', () => {
  const group = new THREE.Group(); group.rotation.set(0.2, 0.4, -0.3); group.scale.set(3, 0.5, 2); group.position.set(2, 4, -1);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry()); mesh.rotation.set(0.5, -0.2, 0.8); mesh.scale.set(0.7, 1.8, 0.4); mesh.position.set(1, -2, 3); group.add(mesh);
  const hit = intersection(mesh);
  const position = mesh.position.clone(), rotation = mesh.quaternion.clone(), scale = mesh.scale.clone();
  const frame = frameFromIntersection(hit);
  assert(frame);
  const expected = hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld));
  close(axis(frame.orientation, 0, 1, 0), expected);
  close(frame.position, hit.point);
  assert.notEqual(frame.position, hit.point);
  close(mesh.position, position); close(mesh.scale, scale); assert(mesh.quaternion.equals(rotation));
  assert.equal(mesh.parent, group);
});

test('surface frame uses outward smooth normals, handles reflections, and rejects singular surfaces', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry());
  const smooth = new THREE.Vector3(0, -1, -1).normalize();
  const frame = frameFromIntersection(intersection(mesh, new THREE.Vector3(0, 0, 1), smooth));
  close(axis(frame.orientation, 0, 1, 0), new THREE.Vector3(0, 1, 1).normalize());
  close(smooth, new THREE.Vector3(0, -1, -1).normalize());
  mesh.scale.set(-2, 3, 0.5); mesh.rotation.z = Math.PI / 6;
  const reflected = frameFromIntersection(intersection(mesh, new THREE.Vector3(1, 0, 0)));
  close(axis(reflected.orientation, 0, 1, 0), new THREE.Vector3(-Math.sqrt(3) / 2, -0.5, 0));
  mesh.scale.set(0, 0, 0);
  assert.equal(frameFromIntersection(intersection(mesh)), null);
  assert.equal(frameFromIntersection({ object: mesh, point: new THREE.Vector3(), distance: 0 }), null);
});


test('workplane-axis translation moves along its normal without changing object rotation, scale, or geometry', () => {
  const normal = new THREE.Vector3(1, 2, -3).normalize();
  const orientation = quaternionFromNormal(normal);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 3));
  mesh.position.set(4, -2, 7); mesh.rotation.set(0.3, -0.2, 0.7); mesh.scale.set(2, 0.5, 1.2);
  const start = captureTransform(mesh);
  const oldPosition = mesh.position.clone(), oldRotation = mesh.quaternion.clone(), oldScale = mesh.scale.clone();
  const displacement = axis(orientation, 0, 2.75, 0);
  applyTransform(start, new THREE.Matrix4().makeTranslation(displacement.x, displacement.y, displacement.z));
  close(mesh.position.clone().sub(oldPosition), normal.clone().multiplyScalar(2.75));
  assert(mesh.quaternion.angleTo(oldRotation) < 1e-7);
  close(mesh.scale, oldScale);
  assert.equal(mesh.geometry, start.geometry);
  assert.equal(mesh.matrixAutoUpdate, true);
});

test('rotation about a workplane normal preserves the selection pivot and relative distance', () => {
  const normal = new THREE.Vector3(-2, 1, 3).normalize();
  const orientation = quaternionFromNormal(normal);
  const pivot = new THREE.Vector3(5, -4, 2);
  const x = axis(orientation, 1, 0, 0), z = axis(orientation, 0, 0, 1);
  const a = new THREE.Mesh(new THREE.BoxGeometry()), b = new THREE.Mesh(new THREE.BoxGeometry());
  a.position.copy(pivot).addScaledVector(x, 2).addScaledVector(z, 3).addScaledVector(normal, 1.5);
  b.position.copy(pivot).addScaledVector(x, -2).addScaledVector(z, -3).addScaledVector(normal, -1.5);
  a.rotation.set(0.4, 0.7, -0.1); b.rotation.set(-0.3, 0.5, 0.2);
  const originalDistance = a.position.distanceTo(b.position);
  const rotation = new THREE.Quaternion().setFromAxisAngle(normal, Math.PI / 2);
  const originalOrientation = a.quaternion.clone();
  const delta = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(rotation))
    .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
  for (const mesh of [a, b]) applyTransform(captureTransform(mesh), delta);
  close(a.position, pivot.clone().addScaledVector(z, -2).addScaledVector(x, 3).addScaledVector(normal, 1.5));
  close(a.position.clone().add(b.position).multiplyScalar(0.5), pivot);
  assert(Math.abs(a.position.distanceTo(b.position) - originalDistance) < 1e-8);
  assert(a.quaternion.angleTo(rotation.clone().multiply(originalOrientation)) < 1e-7);
});

test('workplane-axis scale preserves exact sheared geometry in the matrix, with immutable shared buffers', () => {
  const geometry = new THREE.BoxGeometry(1, 2, 3);
  const mesh = new THREE.Mesh(geometry);
  mesh.position.set(3, 1, -2); mesh.rotation.set(0.4, -0.7, 0.2); mesh.scale.set(1.1, 0.8, 1.6);
  const pivot = new THREE.Vector3(-1, 2, 0.5);
  const orientation = quaternionFromNormal(new THREE.Vector3(1, 2, 3).normalize());
  const x = axis(orientation, 1, 0, 0);
  const frame = new THREE.Matrix4().compose(pivot, orientation, new THREE.Vector3(1, 1, 1));
  const start = captureTransform(mesh);
  const positions = Array.from(geometry.getAttribute('position').array);
  const normals = Array.from(geometry.getAttribute('normal').array);
  const delta = frame.clone().multiply(new THREE.Matrix4().makeScale(1.7, 1, 1)).multiply(frame.clone().invert());
  applyTransform(start, delta);
  assert.equal(mesh.geometry, geometry);
  assert.equal(mesh.matrixAutoUpdate, false, 'a rotated axis scale retains its shear as an exact matrix');
  mesh.updateMatrixWorld(true);
  const source = geometry.getAttribute('position');
  for (let i = 0; i < source.count; i++) {
    const before = new THREE.Vector3().fromBufferAttribute(source, i).applyMatrix4(start.matrix);
    const relative = before.clone().sub(pivot);
    const expected = before.clone().addScaledVector(x, 0.7 * relative.dot(x));
    const actual = new THREE.Vector3().fromBufferAttribute(source, i).applyMatrix4(mesh.matrixWorld);
    close(actual, expected);
  }
  assert.deepEqual(Array.from(source.array), positions);
  assert.deepEqual(Array.from(geometry.getAttribute('normal').array), normals);
  // A later drag must start from that exact matrix, not its approximate TRS fields.
  const sheared = captureTransform(mesh), movement = new THREE.Vector3(0.2, -0.8, 1.5);
  applyTransform(sheared, new THREE.Matrix4().makeTranslation(movement.x, movement.y, movement.z));
  mesh.updateMatrixWorld(true);
  for (let i = 0; i < source.count; i++) {
    const expected = new THREE.Vector3().fromBufferAttribute(source, i).applyMatrix4(sheared.matrix).add(movement);
    close(new THREE.Vector3().fromBufferAttribute(source, i).applyMatrix4(mesh.matrixWorld), expected);
  }
  assert.equal(mesh.geometry, geometry);
  assert.deepEqual(Array.from(source.array), positions);
});

test('surface frame and its reset are independent of existing objects and previously created object poses', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry());
  mesh.position.set(2, -4, 1); mesh.rotation.set(0.4, 0.1, -0.7); mesh.scale.set(3, 0.6, 1.2);
  const hit = intersection(mesh, new THREE.Vector3(0, 1, 0));
  const originalMatrix = mesh.matrix.clone(), originalPoint = hit.point.clone(), originalNormal = hit.face.normal.clone();
  const frame = frameFromIntersection(hit);
  const created = new THREE.Mesh(mesh.geometry);
  created.position.copy(frame.position); created.quaternion.copy(frame.orientation); created.updateMatrix();
  const createdMatrix = created.matrix.clone();
  // Resetting the temporary state is a mutation of its own values only.
  frame.position.set(0, 0, 0); frame.orientation.identity();
  mesh.updateMatrix(); created.updateMatrix();
  assert(mesh.matrix.equals(originalMatrix)); assert(created.matrix.equals(createdMatrix));
  close(hit.point, originalPoint); close(hit.face.normal, originalNormal);
  close(axis(frame.orientation, 1, 0, 0), new THREE.Vector3(1, 0, 0));
  close(axis(frame.orientation, 0, 1, 0), new THREE.Vector3(0, 1, 0));
  close(axis(frame.orientation, 0, 0, 1), new THREE.Vector3(0, 0, 1));
});

// The workplane's own tools (src/workplane.ts, createWorkplane) on a stand-in page: its Set and Reset buttons, the
// footer, the listeners it gives the window. `holding` is the box that holds the page while one is open (a dialog
// opened with showModal: Hotkeys, the rename box), as the page's `dialog:modal`.
const listeners = {};
let holding = null;
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever `holding` says so.)
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!holding });
const button = () => ({ disabled: true, attributes: {}, onclick: null, setAttribute(name, value) { this.attributes[name] = String(value); } });
const set = button(), reset = button(), status = { textContent: '' };
globalThis.document = { querySelector: selector => ({ '#set-workplane': set, '#reset-workplane': reset, '#status': status })[selector] ?? null };
globalThis.window = { addEventListener: (type, listener) => (listeners[type] ??= []).push(listener) };
const { createWorkplane } = await load('workplane');
const workplane = createWorkplane(new THREE.Scene(), { classList: { toggle() {} }, focus() {}, clientHeight: 600 }, () => {}, () => {}, () => true);
/** A key as the window's listeners hear it (typed on the page unless `target` says where): whether one prevented it. */
function key(name, target = { tagName: 'BODY', closest: () => null }) {
  let prevented = false;
  const event = { key: name, target, preventDefault() { prevented = true; } };
  for (const listener of listeners.keydown ?? []) listener(event);
  return prevented;
}

test('Escape while a box that holds the page is open (Hotkeys, its rows redrawn under the focus) is the box\'s: the workplane is still being placed; with none open, Escape cancels as before', () => {
  set.onclick();
  assert.equal(workplane.placing, true);
  assert.equal(status.textContent, 'Hover to preview the surface normal · Click to set workplane · Escape cancels');
  holding = { open: true };
  try {
    assert.equal(key('Escape'), false, 'nothing keeps the box open');
    assert.equal(workplane.placing, true, 'still being placed');
  } finally { holding = null; }
  assert.equal(status.textContent, 'Hover to preview the surface normal · Click to set workplane · Escape cancels');
  assert.equal(key('Escape'), true);
  assert.equal(workplane.placing, false);
  assert.equal(status.textContent, 'Workplane placement canceled');
});
