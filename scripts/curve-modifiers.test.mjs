import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { circleData } = await load('curve-geometry');
const { createModifiers, sourceGeometry } = await load('modifiers');
const { reparent, withDescendants } = await load('hierarchy');
const { captureTransform, applyTransform } = await load('group-transform');
const positions = mesh => Array.from(mesh.geometry.getAttribute('position').array);
const closeArrays = (a, b, epsilon = 1e-5) => {
  assert.equal(a.length, b.length);
  a.forEach((value, i) => assert(Math.abs(value - b[i]) < epsilon, `${value} != ${b[i]} at ${i}`));
};
function curve(kind = 'curve') {
  const object = new THREE.Mesh(new THREE.BufferGeometry());
  object.userData = { kind, curve: circleData(2, 8) };
  return object;
}
function nullObject() {
  const object = new THREE.Mesh(new THREE.BufferGeometry()); object.userData.kind = 'null'; return object;
}

test('child curve produces eight copies; detach/reattach and idle caching preserve source and repetition', () => {
  const model = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5)), path = curve();
  const source = model.geometry, original = positions(model);
  const objects = [model, path], system = createModifiers(objects);
  reparent([path], model, objects); system.update();
  assert.equal(model.geometry.index.count, source.index.count * 8);
  assert.equal(sourceGeometry(model), source);
  const output = model.geometry, repeated = positions(model);
  system.update(); assert.equal(model.geometry, output, 'idle evaluation reuses buffers');
  reparent([path], null, objects); system.update();
  assert.equal(model.geometry, source); assert.deepEqual(positions(model), original);
  reparent([path], model, objects); system.update();
  assert.deepEqual(positions(model), repeated);
  objects.splice(objects.indexOf(path), 1); system.update();
  assert.equal(model.geometry, source); assert.deepEqual(positions(model), original);
});

test('nested parent motion, mirrored/nonuniform affine transforms and source edits stay non-destructive', () => {
  const holder = nullObject(), model = new THREE.Mesh(new THREE.BoxGeometry(.5, .6, .7)), path = curve('circle');
  const unrelated = new THREE.Mesh(new THREE.BoxGeometry());
  model.position.set(1, 2, 3); model.rotation.set(.2, .6, -.4); model.scale.set(-1, .5, 2);
  path.position.set(2, 1, -1); path.rotation.set(.3, -.4, .1); path.scale.set(.8, 1.5, 1.1);
  const source = model.geometry, sourcePositions = positions(model), otherGeometry = unrelated.geometry;
  const objects = [holder, model, path, unrelated], system = createModifiers(objects);
  reparent([model], holder, objects); reparent([path], model, objects); system.update();
  const originalOutput = positions(model);
  const delta = new THREE.Matrix4().set(-.8, .4, 0, 3, 0, 2, .3, -4, 0, 0, .6, 1, 0, 0, 0, 1);
  for (const start of withDescendants([holder], objects).map(captureTransform)) applyTransform(start, delta);
  system.update();
  closeArrays(positions(model), originalOutput);
  assert.deepEqual(Array.from(source.getAttribute('position').array), sourcePositions);
  assert.equal(unrelated.geometry, otherGeometry);
  const edited = new THREE.BoxGeometry(.9, .4, .3); model.geometry = edited; system.update();
  assert.equal(sourceGeometry(model), edited);
  assert.equal(model.geometry.index.count, edited.index.count * 8);
  reparent([path], null, objects); system.update(); assert.equal(model.geometry, edited);
});

test('copying source plus child curve evaluates once and keeps curve controls independent', () => {
  const model = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5)), path = curve();
  const objects = [model, path], system = createModifiers(objects);
  reparent([path], model, objects); system.update();
  const repeated = positions(model), source = sourceGeometry(model);
  const copy = model.clone(false), copiedPath = path.clone(false);
  copy.geometry = source;
  copiedPath.userData.parentId = copy.uuid;
  objects.push(copy, copiedPath); system.update();
  assert.deepEqual(positions(copy), repeated);
  assert.equal(copy.geometry.index.count, source.index.count * 8);
  copiedPath.userData.curve.circle = 3;
  system.update();
  assert.deepEqual(positions(model), repeated);
  assert.notDeepEqual(positions(copy), repeated);
  assert.equal(sourceGeometry(copy), source);
});

test('a path with no length copies nothing and names no memory limit; a heavy path that copies still does', () => {
  // A model too heavy for eight copies (263,169 vertices), as a dense sculpt or SDF mesh is.
  const heavy = new THREE.SphereGeometry(1, 512, 512);
  const knot = (x, y, z) => ({ position: [x, y, z], in: [x, y, z], out: [x, y, z] });
  const evaluate = points => {
    const model = new THREE.Mesh(heavy), path = new THREE.Mesh(new THREE.BufferGeometry());
    path.name = 'Curve 1'; path.userData = { kind: 'curve', curve: { points, closed: false, copies: 8 } };
    const objects = [model, path], said = [], system = createModifiers(objects, message => said.push(message));
    reparent([path], model, objects); system.update();
    return { model, said, cost: system.arrayCost(path) };
  };
  // One knot, none yet (just begun with the pen), two knots on the same spot: nothing to copy.
  for (const [label, points] of [['one knot', [knot(0, 0, 0)]], ['no knot', []], ['two knots on one spot', [knot(1, 0, 0), knot(1, 0, 0)]]]) {
    const { model, said, cost } = evaluate(points);
    assert.equal(model.geometry, heavy, `${label}: the model as it is`);
    assert.deepEqual(said, [], `${label}: no memory limit named`);
    assert.equal(cost, undefined, `${label}: nor does the Inspector say the array was skipped`);
  }
  // A path with length on the same model is still told so, in the same words.
  const { model, said, cost } = evaluate([knot(0, 0, 0), knot(6, 0, 0)]);
  assert.equal(model.geometry, heavy);
  assert.deepEqual(said, ['Curve 1 skipped: 8 copies exceed the array memory limit. Use up to 3 copies at this detail, or a lighter source.']);
  assert.equal(cost.exceeded, true);
  heavy.dispose();
});

test('a single lattice deactivates when detached and restores offsets when reattached', () => {
  const model = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5)), cage = new THREE.Mesh(new THREE.BufferGeometry());
  cage.userData = { kind: 'lattice', lattice: { offsets: Array.from({ length: 27 }, () => [.1, .2, 0]).flat(), targets: null } };
  const objects = [model, cage], source = model.geometry, system = createModifiers(objects);
  reparent([cage], model, objects); system.update(); const deformed = positions(model);
  assert.notEqual(model.geometry, source);
  reparent([cage], null, objects); system.update(); assert.equal(model.geometry, source);
  reparent([cage], model, objects); system.update(); assert.deepEqual(positions(model), deformed);
});

test('explicit lattice bindings require current sibling or child hierarchy membership', () => {
  const holder = nullObject(), elsewhere = nullObject(), model = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5));
  const cage = new THREE.Mesh(new THREE.BufferGeometry());
  cage.userData = { kind: 'lattice', lattice: { offsets: Array.from({ length: 27 }, () => [.1, 0, 0]).flat(), targets: [model.uuid] } };
  const objects = [holder, elsewhere, model, cage], source = model.geometry, system = createModifiers(objects);
  reparent([model, cage], holder, objects); system.update(); const deformed = positions(model);
  assert.notEqual(model.geometry, source, 'sibling cage is active');
  reparent([cage], elsewhere, objects); system.update(); assert.equal(model.geometry, source);
  reparent([cage], holder, objects); system.update(); assert.deepEqual(positions(model), deformed);
  reparent([cage], model, objects); system.update(); assert.deepEqual(positions(model), deformed, 'direct child cage is active');
  reparent([cage], null, objects); system.update(); assert.equal(model.geometry, source);
  assert.deepEqual(cage.userData.lattice.targets, [model.uuid], 'inactive cage retains its binding');
});
