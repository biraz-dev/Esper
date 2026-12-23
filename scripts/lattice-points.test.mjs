import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';

const { createLatticePointTargets, applyLatticePointTargets } = await load('lattice-points');
const { latticePoint } = await load('modifier-objects');
const { captureTransform, applyTransform, captureScaleGroup, applyScaleGroup } = await load('group-transform');
const { createHistory } = await load('history');
const { createModifiers } = await load('modifiers');
const close = (a, b) => assert(a.distanceTo(b) < 1e-8, `${a.toArray()} != ${b.toArray()}`);
function cage() {
  const object = new THREE.Mesh(new THREE.BufferGeometry());
  object.userData = { kind: 'lattice', lattice: { offsets: Array(81).fill(0), targets: null } };
  return object;
}
function center(points) {
  return points.reduce((sum, point) => sum.add(point.position), new THREE.Vector3()).divideScalar(points.length);
}
function about(pivot, operation) {
  return new THREE.Matrix4().makeTranslation(...pivot.toArray()).multiply(operation)
    .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}

// A Cage is a shape of its own (docs/cage-in-esper.md, question 1): the words a Lattice shows say lattice, so that each
// word means one thing. (The footer of a new Lattice is found by the call that makes its line, since a bend lost or
// gained is said right after its name: the words of the line are held as before.)
test('a Lattice\'s hints say "Whole lattice" and "Escape returns to the lattice", and nowhere cage', () => {
  const lines = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').split('\n');
  const said = [
    lines('index.html.in').find(line => line.includes('id="lattice-hint"')),
    lines('main-create.ts').find(line => line.includes("? said('Lattice', ")),
    lines('main.ts').find(line => line.includes("paletteElement('lattice-selection').textContent")),
  ].map(line => [!!line && !/cage/i.test(line), /Whole lattice|returns to the lattice/.test(line ?? '')]);
  assert.deepEqual(said, [[true, true], [true, true], [true, true]]);
});

test('point selection creates only unique valid temporary targets and does not edit the cage', () => {
  const object = cage(); object.position.set(3, 4, 5); object.rotation.z = .4; object.scale.set(2, 3, .5);
  const points = createLatticePointTargets(object, [0, 13, 26, 13, -1, 27, 1.5]);
  assert.deepEqual(points.map(point => point.userData.latticePoint), [0, 13, 26]);
  for (const point of points) {
    close(point.position, latticePoint(object, point.userData.latticePoint).applyMatrix4(object.matrixWorld));
    assert.equal(point.parent, null); assert.equal(point.userData.parentId, undefined);
  }
  assert.equal(applyLatticePointTargets(object, points), false);
  assert.deepEqual(object.userData.lattice.offsets, Array(81).fill(0));
  assert.equal(object.children.length, 0);
});

test('the existing move tool moves selected points in world space through affine parent frames', () => {
  const object = cage(), parent = new THREE.Group();
  parent.position.set(4, -2, 3); parent.rotation.set(.3, .8, -.2); parent.scale.set(-2, .7, 3);
  object.rotation.set(.4, -.5, .6); object.scale.set(1.2, .8, .5); parent.add(object);
  const points = createLatticePointTargets(object, [0, 13, 26]);
  const original = points.map(point => point.position.clone());
  const matrix = object.matrixWorld.clone();
  const starts = points.map(captureTransform);
  const delta = new THREE.Matrix4().makeTranslation(1, -.25, .8);
  for (const start of starts) applyTransform(start, delta);
  assert(applyLatticePointTargets(object, points));
  points.forEach((point, i) => close(latticePoint(object, point.userData.latticePoint).applyMatrix4(object.matrixWorld), original[i].clone().applyMatrix4(delta)));
  assert(object.matrixWorld.equals(matrix), 'the cage retains its transform/pivot');
  for (let i = 0; i < 27; i++) if (![0, 13, 26].includes(i)) {
    assert.deepEqual(object.userData.lattice.offsets.slice(i * 3, i * 3 + 3), [0, 0, 0]);
  }
});

test('axis and uniform scaling reuse group tools around the averaged point pivot', () => {
  for (const factors of [new THREE.Vector3(2, 1, 1), new THREE.Vector3(.5, .5, .5)]) {
    const object = cage(); object.rotation.set(.3, .5, -.4); object.position.set(3, 2, -1); object.scale.set(2, .5, 1);
    const points = createLatticePointTargets(object, [0, 9, 26]);
    const original = points.map(point => point.position.clone()), pivot = center(points);
    const delta = about(pivot, new THREE.Matrix4().makeScale(...factors.toArray()));
    const start = captureScaleGroup(points, [object]);
    assert.equal(start.transforms.length, 3, 'cage and its model descendants are not transform targets');
    applyScaleGroup(start, delta, factors); applyLatticePointTargets(object, points);
    points.forEach((point, i) => close(latticePoint(object, point.userData.latticePoint).applyMatrix4(object.matrixWorld), original[i].clone().applyMatrix4(delta)));
    close(center(points), pivot);
    close(object.scale, new THREE.Vector3(2, .5, 1));
  }
});

test('rotation turns multiple points about their shared center and preserves distances', () => {
  const object = cage(), points = createLatticePointTargets(object, [0, 2, 8, 20]);
  const original = points.map(point => point.position.clone()), pivot = center(points);
  const axis = new THREE.Vector3(1, 2, 3).normalize();
  const delta = about(pivot, new THREE.Matrix4().makeRotationAxis(axis, Math.PI / 2));
  for (const start of points.map(captureTransform)) applyTransform(start, delta);
  applyLatticePointTargets(object, points);
  points.forEach((point, i) => {
    close(latticePoint(object, point.userData.latticePoint), original[i].clone().applyMatrix4(delta));
    assert(Math.abs(point.position.distanceTo(pivot) - original[i].distanceTo(pivot)) < 1e-8);
  });
  close(center(points), pivot);
});

test('a single point has no geometry scale or rotation around its own pivot', () => {
  const object = cage(), points = createLatticePointTargets(object, [26]), start = points.map(captureTransform);
  for (const operation of [new THREE.Matrix4().makeScale(2, 3, 4), new THREE.Matrix4().makeRotationZ(.7)]) {
    applyTransform(start[0], about(points[0].position, operation));
    assert.equal(applyLatticePointTargets(object, points), false);
  }
  assert.deepEqual(object.userData.lattice.offsets, Array(81).fill(0));
});

test('point gestures undo/redo non-destructively and keep source geometry and cage transforms', () => {
  const object = cage(), model = new THREE.Mesh(new THREE.BoxGeometry(.7, .7, .7));
  object.userData.parentId = model.uuid;
  const source = model.geometry, originals = source.getAttribute('position').array.slice();
  const system = createModifiers([model, object]);
  const history = createHistory(() => [...object.userData.lattice.offsets], values => {
    object.userData.lattice.offsets = [...values]; system.update();
  }, JSON.stringify);
  const points = createLatticePointTargets(object, [0, 13, 26]);
  history.begin();
  for (const start of points.map(captureTransform)) applyTransform(start, new THREE.Matrix4().makeTranslation(.2, .3, 0));
  applyLatticePointTargets(object, points); system.update(); history.commit();
  const deformed = Array.from(model.geometry.getAttribute('position').array);
  assert.notEqual(model.geometry, source);
  history.undo(); assert.equal(model.geometry, source);
  history.redo(); assert.deepEqual(Array.from(model.geometry.getAttribute('position').array), deformed);
  assert.deepEqual(source.getAttribute('position').array, originals);
  close(object.position, new THREE.Vector3()); close(object.scale, new THREE.Vector3(1, 1, 1));
});
