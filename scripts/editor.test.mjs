import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { createHistory } = await load('history');
const { captureTransform, applyTransform } = await load('group-transform');

test('one completed gesture is one undo step; redo and branching work', () => {
  let state = { value: 0, selected: 'a' };
  const history = createHistory(() => ({ ...state }), saved => { state = { ...saved }; }, saved => String(saved.value));
  history.begin(); state.value = 1; history.begin(); state.value = 2; history.commit();
  history.undo(); assert.equal(state.value, 0);
  history.redo(); assert.equal(state.value, 2);
  history.begin(); history.commit(); // No-op gestures do not consume an undo step.
  history.undo(); assert.equal(state.value, 0);
  state.selected = 'b';
  history.begin(); state.value = 3; history.commit();
  history.redo(); assert.equal(state.value, 3); // New edits clear the redo branch.
  history.undo(); assert.deepEqual(state, { value: 0, selected: 'b' });
});

test('axis scaling preserves an exact affine transform without altering geometry', () => {
  const source = new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.Mesh(source);
  mesh.position.set(2, 1, -1);
  mesh.rotation.set(0.3, 0.5, 0.7);
  mesh.scale.set(1, 2, 0.5);
  const start = captureTransform(mesh);
  const original = Array.from(source.getAttribute('position').array);
  const pivot = new THREE.Vector3(1, 0, 0);
  for (const factor of [2, 3]) {
    const delta = new THREE.Matrix4().makeTranslation(...pivot.toArray())
      .multiply(new THREE.Matrix4().makeScale(factor, 1, 1))
      .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    applyTransform(start, delta);
    mesh.updateWorldMatrix(true, false);
    for (let i = 0; i < source.getAttribute('position').count; i++) {
      const expected = new THREE.Vector3().fromBufferAttribute(source.getAttribute('position'), i).applyMatrix4(start.matrix).applyMatrix4(delta);
      const actual = new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'), i).applyMatrix4(mesh.matrix);
      assert(actual.distanceTo(expected) < 1e-5);
    }
    assert.equal(mesh.geometry, source);
    assert.equal(mesh.matrixAutoUpdate, false, 'shear stays in the matrix');
    assert.deepEqual(Array.from(source.getAttribute('position').array), original);
  }
  assert.equal(mesh.geometry, source, 'geometry remains shared');
  applyTransform(start, new THREE.Matrix4());
  assert.equal(mesh.geometry, source, 'returning to the start keeps the same geometry');
  assert.equal(mesh.matrixAutoUpdate, true);
});

const { parentOf, withDescendants, reparent, parentForDrop, reorderObject } = await load('hierarchy');
test('parenting preserves world transforms, nests, rejects cycles atomically, and unparents', () => {
  const objects = Array.from({ length: 4 }, (_, i) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry());
    mesh.position.set(i * 2, i, -i);
    mesh.rotation.set(i * 0.2, i * 0.3, 0);
    mesh.scale.set(1 + i, 1, 0.7);
    mesh.updateMatrix();
    return mesh;
  });
  const [a, b, c, d] = objects;
  const matrices = objects.map(mesh => mesh.matrix.clone());
  assert(reparent([a, b], c, objects));
  assert(reparent([c], d, objects));
  assert.equal(parentOf(a, objects), c);
  assert.deepEqual(new Set(withDescendants([d, a], objects)), new Set(objects));
  assert.equal(withDescendants([d, a], objects).length, 4, 'selected descendants appear only once');
  assert.equal(reparent([d, b], a, objects), false);
  assert.equal(parentOf(d, objects), null);
  assert.equal(parentOf(b, objects), c, 'cycle rejection is atomic');
  objects.forEach((mesh, i) => assert(mesh.matrix.equals(matrices[i])));
  assert(reparent([a], null, objects));
  assert.equal(parentOf(a, objects), null);
  assert.equal(reparent([a], a, objects), false);
});

test('parent transform affects descendants once, including nonuniform scale and shear', () => {
  const objects = Array.from({ length: 3 }, () => new THREE.Mesh(new THREE.BoxGeometry()));
  const [child, parent, other] = objects;
  child.position.set(3, 1, 0); child.rotation.z = 0.7;
  parent.position.set(1, 0, 0);
  other.position.set(-2, 0, 0);
  reparent([child], parent, objects);
  const starts = withDescendants([parent, child], objects).map(captureTransform);
  const originalOther = captureTransform(other).matrix;
  const delta = new THREE.Matrix4().makeTranslation(4, 1, 2).multiply(new THREE.Matrix4().makeScale(2, 1, 1));
  for (const start of starts) applyTransform(start, delta);
  for (const start of starts) {
    start.mesh.updateWorldMatrix(true, false);
    const source = start.geometry.getAttribute('position');
    for (let i = 0; i < source.count; i++) {
      const expected = new THREE.Vector3().fromBufferAttribute(source, i).applyMatrix4(start.matrix).applyMatrix4(delta);
      const actual = new THREE.Vector3().fromBufferAttribute(start.mesh.geometry.getAttribute('position'), i).applyMatrix4(start.mesh.matrix);
      assert(actual.distanceTo(expected) < 1e-5);
    }
  }
  other.updateMatrix(); assert(other.matrix.equals(originalOther));
});


const { importSTL, exportSTL } = await load('stl');
test('STL combines only requested meshes, preserving world transforms and excluding helpers', () => {
  const cube = new THREE.Mesh(new THREE.BoxGeometry());
  cube.position.set(5, 2, -3); cube.rotation.z = 0.4; cube.scale.set(2, 1, 0.5);
  const holder = new THREE.Group(); holder.position.x = 3; holder.add(cube);
  cube.add(new THREE.Mesh(new THREE.BoxGeometry())); // Selection decoration must not be exported.
  const other = new THREE.Mesh(new THREE.BoxGeometry()); other.position.x = -5;
  const data = exportSTL([cube, other]);
  assert.equal(data.getUint32(80, true), 24);
  assert.equal(exportSTL([cube]).getUint32(80, true), 12, 'selected objects only');
  assert.equal(cube.parent, holder); assert.equal(cube.children.length, 1);
  const imported = importSTL(data.buffer);
  assert.equal(imported.getAttribute('position').count, 72);
  const expected = new THREE.Box3().setFromBufferAttribute(cube.geometry.getAttribute('position')).applyMatrix4(cube.matrixWorld);
  const actual = new THREE.Box3().setFromBufferAttribute(importSTL(exportSTL([cube]).buffer).getAttribute('position'));
  assert(actual.min.distanceTo(expected.min) < 1e-5);
  assert(actual.max.distanceTo(expected.max) < 1e-5);
  assert.throws(() => exportSTL([]), /no objects/);
});

test('mirrored STL exports keep outward winding without modifying their source buffers', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  mesh.scale.set(-2, 1, .5); mesh.rotation.set(.3, .4, .5); mesh.position.set(3, 2, -1);
  const indices = Array.from(mesh.geometry.index.array);
  const exported = importSTL(exportSTL([mesh]).buffer).getAttribute('position');
  let volume6 = 0;
  for (let i = 0; i < exported.count; i += 3) {
    const a = new THREE.Vector3().fromBufferAttribute(exported, i);
    const b = new THREE.Vector3().fromBufferAttribute(exported, i + 1);
    const c = new THREE.Vector3().fromBufferAttribute(exported, i + 2);
    volume6 += a.dot(b.cross(c));
  }
  assert(Math.abs(volume6 / 6 - 8) < 1e-5);
  assert.deepEqual(Array.from(mesh.geometry.index.array), indices);
});

test('STL imports ASCII at original coordinates and rejects empty, truncated and nonfinite data', () => {
  const ascii = `solid triangle
facet normal 0 0 1
outer loop
vertex 10 0 0
vertex 12 0 0
vertex 10 3 0
endloop
endfacet
endsolid triangle`;
  const parse = text => importSTL(new TextEncoder().encode(text).buffer);
  const geometry = parse(ascii);
  assert.equal(geometry.getAttribute('position').count, 3);
  assert.equal(geometry.getAttribute('position').getX(0), 10, 'do not center or normalize imports');
  assert.equal(geometry.getAttribute('normal').getZ(0), 1);
  assert.throws(() => parse('not an STL'));
  assert.throws(() => parse('solid empty\nendsolid empty'));
  assert.throws(() => parse(ascii.replace('vertex 10 0 0', 'vertex 1e309 0 0')));
  const corrupt = new ArrayBuffer(100);new DataView(corrupt).setUint32(80, 1000000, true);
  assert.throws(() => importSTL(corrupt));
});


test('outliner drops nest siblings or lift a branch beside its current parent', () => {
  const [a, b, c, leaf] = Array.from({ length: 4 }, () => new THREE.Mesh(new THREE.BoxGeometry()));
  const objects = [a, b, c, leaf];
  a.position.set(2, 3, 4); a.updateMatrix();
  const original = a.matrix.clone();
  reparent([a, b], c, objects);
  reparent([leaf], a, objects);
  assert(reparent([a], parentForDrop(a, b, objects), objects));
  assert.equal(parentOf(a, objects), b, 'a sibling becomes the parent');
  assert.equal(parentOf(b, objects), c);
  assert.equal(parentOf(leaf, objects), a, 'the entire branch travels with a');
  assert(reparent([a], parentForDrop(a, b, objects), objects));
  assert.equal(parentOf(a, objects), c, 'dropping onto parent makes a its sibling');
  assert.equal(parentOf(b, objects), c, 'parent stays at the same level');
  assert(reparent([a], parentForDrop(a, c, objects), objects));
  assert.equal(parentOf(a, objects), null, 'dropping onto a root parent lifts a to root');
  assert.equal(parentOf(leaf, objects), a);
  assert.equal(reparent([a], parentForDrop(a, leaf, objects), objects), false, 'cycles still rejected');
  assert.equal(reparent([a], parentForDrop(a, a, objects), objects), false, 'self drops rejected');
  assert(a.matrix.equals(original), 'world transform remains unchanged');
});


test('outliner reordering changes sibling order or lifts to root, preserving branches and transforms', () => {
  const objects = Array.from({ length: 5 }, () => new THREE.Mesh(new THREE.BoxGeometry()));
  const [a, b, c, leaf, root] = objects;
  a.position.set(2, 4, 6); a.updateMatrix(); const original = a.matrix.clone();
  reparent([a, b, c], root, objects); reparent([leaf], a, objects);
  assert(reorderObject(c, a, true, objects));
  assert.deepEqual(objects.filter(o => parentOf(o, objects) === root), [c, a, b]);
  assert(reorderObject(c, b, false, objects));
  assert.deepEqual(objects.filter(o => parentOf(o, objects) === root), [a, b, c]);
  assert(reorderObject(a, null, false, objects));
  assert.equal(parentOf(a, objects), null); assert.equal(parentOf(leaf, objects), a);
  assert.equal(objects[objects.length - 1], a);
  assert(reorderObject(a, b, true, objects)); assert.equal(parentOf(a, objects), root);
  assert.equal(reorderObject(a, leaf, false, objects), false);
  assert.equal(reorderObject(a, a, true, objects), false);
  assert(a.matrix.equals(original));
});


const { rowPlacement } = await load('outliner-hit');
test('outliner targets retain their action through small boundary jitter', () => {
  assert.equal(rowPlacement(2, 44), 'before');
  assert.equal(rowPlacement(22, 44), '');
  assert.equal(rowPlacement(42, 44), 'after');
  assert.equal(rowPlacement(12, 44, 'before'), 'before');
  assert.equal(rowPlacement(16, 44, 'before'), '');
  assert.equal(rowPlacement(9, 44, ''), '');
  assert.equal(rowPlacement(7, 44, ''), 'before');
  assert.equal(rowPlacement(32, 44, 'after'), 'after');
  assert.equal(rowPlacement(28, 44, 'after'), '');
});

const { dropToFloor } = await load('floor');
const worldYFloor = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
const closeFloorValues = (actual, expected) => actual.forEach((value, i) => assert(Math.abs(value - expected[i]) < 1e-6, `${actual} != ${expected}`));
test('floor contact uses actual transformed vertices, including indexed meshes and objects below ground', () => {
  const above = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2));
  above.position.set(3, 10, -5); above.rotation.z = Math.PI / 4; above.scale.set(1, 2, 0.5);
  // Decorations must never affect contact.
  above.add(new THREE.Mesh(new THREE.BoxGeometry(100, 100, 100)));
  const below = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2));
  below.position.set(-2, -12, 7); below.scale.setScalar(0.5);
  const triangleGeometry = new THREE.BufferGeometry();
  triangleGeometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 2, 0, 0, 0, 2, 0, 0, -100, 0], 3));
  triangleGeometry.setIndex([0, 1, 2]);
  const triangle = new THREE.Mesh(triangleGeometry);
  triangle.rotation.z = Math.PI * 5 / 4; triangle.position.y = 6;
  const original = Array.from(triangleGeometry.getAttribute('position').array);
  assert.equal(dropToFloor([[above], [below], [triangle]], worldYFloor), 3);
  assert(Math.abs(above.position.y - 5 / Math.sqrt(2)) < 1e-6);
  closeFloorValues([below.position.y], [1]);
  assert(Math.abs(triangle.position.y - Math.SQRT2) < 1e-6, 'triangle contact differs from a rotated local bounding box');
  closeFloorValues([above.position.x, above.position.z, below.position.x, below.position.z], [3, -5, -2, 7]);
  assert.equal(above.rotation.z, Math.PI / 4); assert.deepEqual(above.scale.toArray(), [1, 2, 0.5]);
  assert.deepEqual(Array.from(triangleGeometry.getAttribute('position').array), original);
  assert.equal(dropToFloor([[above], [below], [triangle]], worldYFloor), 0, 'grounded meshes are a no-op');
});

test('drop moves disjoint parent branches rigidly and is one undoable scene edit', () => {
  const objects = Array.from({ length: 4 }, () => new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)));
  const [root, child, leaf, other] = objects;
  root.position.y = 10; child.position.y = 6; leaf.position.y = -3; other.position.y = 20;
  reparent([child], root, objects); reparent([leaf], child, objects);
  const capture = () => objects.map(mesh => mesh.position.y);
  const history = createHistory(capture, saved => saved.forEach((y, i) => objects[i].position.y = y), JSON.stringify);
  history.begin();
  assert.equal(dropToFloor([withDescendants([root], objects), [other]], worldYFloor), 2);
  history.commit();
  closeFloorValues(capture(), [14, 10, 1, 1]);
  assert.equal(parentOf(leaf, objects), child);
  history.begin(); assert.equal(dropToFloor([withDescendants([root], objects), [other]], worldYFloor), 0); history.commit();
  history.undo(); closeFloorValues(capture(), [10, 6, -3, 20]);
  history.redo(); closeFloorValues(capture(), [14, 10, 1, 1]);
});

test('floor handles off-origin imported vertices and a selected child without moving its parent', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([10, 5, 0, 12, 5, 0, 10, 7, 0], 3));
  const child = new THREE.Mesh(geometry);
  const parent = new THREE.Mesh(new THREE.BoxGeometry()); parent.position.y = 12;
  reparent([child], parent, [parent, child]);
  assert.equal(dropToFloor([[child]], worldYFloor), 1);
  closeFloorValues([child.position.y], [-5]); assert.equal(parent.position.y, 12);
  assert.equal(child.position.x, 0); assert.equal(parentOf(child, [parent, child]), parent);
  assert.equal(dropToFloor([[], [new THREE.Mesh(new THREE.BufferGeometry())]], worldYFloor), 0);
});


test('drop uses the default XZ workplane, with positive Y as height', () => {
  const workplane = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
  const box = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 6));
  box.position.set(5, 7, 10);
  assert.equal(dropToFloor([[box]], workplane), 1);
  closeFloorValues(box.position.toArray(), [5, 2, 10]);
  assert.equal(dropToFloor([[box]], workplane), 0);
  box.position.y = -12;
  assert.equal(dropToFloor([[box]], workplane), 1);
  closeFloorValues(box.position.toArray(), [5, 2, 10]);
});

test('tilted translated workplane drops along its normal in either direction, preserving tangent coordinates', () => {
  const normal = new THREE.Vector3(1, 2, 3).normalize();
  const workplane = { position: new THREE.Vector3(4, -3, 7), orientation: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal) };
  const tangent = new THREE.Vector3(2, -1, 0).normalize();
  const boxes = [12, -9].map(height => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    mesh.position.copy(workplane.position).addScaledVector(normal, height).addScaledVector(tangent, 3);
    mesh.quaternion.copy(workplane.orientation);
    return mesh;
  });
  const geometry = boxes.map(mesh => Array.from(mesh.geometry.getAttribute('position').array));
  assert.equal(dropToFloor(boxes.map(mesh => [mesh]), workplane), 2);
  for (const [i, mesh] of boxes.entries()) {
    const relative = mesh.position.clone().sub(workplane.position);
    assert(Math.abs(relative.dot(normal) - 1) < 1e-6);
    assert(Math.abs(relative.dot(tangent) - 3) < 1e-6);
    assert(mesh.quaternion.equals(workplane.orientation));
    assert.deepEqual(Array.from(mesh.geometry.getAttribute('position').array), geometry[i]);
  }
  assert.equal(dropToFloor(boxes.map(mesh => [mesh]), workplane), 0);
});

test('workplane drop carries an affine sheared branch rigidly and preserves its exact matrix linear part', () => {
  const workplane = { position: new THREE.Vector3(-3, 4, 2), orientation: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.5, 0.2)) };
  const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(workplane.orientation);
  const root = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1));
  const child = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 1));
  root.position.set(4, 6, 9); child.position.set(1, 3, 4); child.rotation.set(0.2, 0.4, 0.6);
  applyTransform(captureTransform(child), new THREE.Matrix4().makeScale(2, 1, 0.7));
  assert.equal(child.matrixAutoUpdate, false);
  const previousLinear = child.matrix.elements.filter((_, i) => ![12, 13, 14].includes(i));
  const separation = child.position.clone().sub(root.position);
  const originalPositions = Array.from(child.geometry.getAttribute('position').array);
  const originalNormals = Array.from(child.geometry.getAttribute('normal').array);
  assert.equal(dropToFloor([[root, child]], workplane), 1);
  assert(child.position.clone().sub(root.position).distanceTo(separation) < 1e-6);
  assert.deepEqual(child.matrix.elements.filter((_, i) => ![12, 13, 14].includes(i)), previousLinear);
  assert.deepEqual(Array.from(child.geometry.getAttribute('position').array), originalPositions);
  assert.deepEqual(Array.from(child.geometry.getAttribute('normal').array), originalNormals);
  let min = Infinity;
  for (const mesh of [root, child]) {
    mesh.updateWorldMatrix(true, false);
    const vertices = mesh.geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) min = Math.min(min, new THREE.Vector3().fromBufferAttribute(vertices, i).applyMatrix4(mesh.matrixWorld).sub(workplane.position).dot(normal));
  }
  assert(Math.abs(min) < 1e-6);
  assert.equal(dropToFloor([[root, child]], workplane), 0);
});
