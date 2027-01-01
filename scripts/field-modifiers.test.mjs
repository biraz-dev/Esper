import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { createModifiers, sourceGeometry } = await load('modifiers');
const { normalizeField } = await load('field');
const { reparent, withDescendants } = await load('hierarchy');
const { captureTransform, applyTransform } = await load('group-transform');
const { createHistory } = await load('history');
const vertices = mesh => Array.from(mesh.geometry.getAttribute('position').array);
const closeArrays = (a, b) => {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert(Math.abs(a[i] - b[i]) < 1e-5, `${a[i]} != ${b[i]}`);
};
function field(targets = null) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry());
  mesh.userData = { kind: 'field', field: normalizeField({ translation: [0, .4, 0] }), fieldTargets: targets };
  return mesh;
}
function model() { return new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5)); }
function holder() { const mesh = new THREE.Mesh(new THREE.BufferGeometry()); mesh.userData.kind = 'null'; return mesh; }

test('a child field affects its model branch; detach, identity and deletion restore source buffers', () => {
  const a = model(), child = model(), outside = model(), influence = field();
  child.position.x = .25;
  const objects = [a, child, outside, influence], sources = [a.geometry, child.geometry, outside.geometry];
  reparent([child], a, objects); reparent([influence], a, objects);
  const system = createModifiers(objects); system.update();
  assert.notEqual(a.geometry, sources[0]); assert.notEqual(child.geometry, sources[1]); assert.equal(outside.geometry, sources[2]);
  const shape = vertices(a), cached = a.geometry; system.update(); assert.equal(a.geometry, cached);
  assert.equal(sourceGeometry(a), sources[0]);
  reparent([influence], null, objects); system.update(); assert.equal(a.geometry, sources[0]); assert.equal(child.geometry, sources[1]);
  reparent([influence], a, objects); system.update(); assert.deepEqual(vertices(a), shape);
  influence.userData.field = normalizeField(); system.update(); assert.equal(a.geometry, sources[0]);
  influence.userData.field = normalizeField({ translation: [0, .4, 0] }); system.update(); assert.deepEqual(vertices(a), shape);
  objects.splice(objects.indexOf(influence), 1); system.update(); assert.equal(a.geometry, sources[0]); assert.equal(child.geometry, sources[1]);
});

test('explicit field siblings follow current hierarchy membership and preserve independent source transforms', () => {
  const group = holder(), elsewhere = holder(), a = model(), b = model(), other = model(), influence = field();
  influence.userData.fieldTargets = [a.uuid, b.uuid];
  b.position.set(.25, .15, 0); b.rotation.set(.3, .1, -.2); b.scale.set(.6, 1.2, .8);
  const objects = [group, elsewhere, a, b, other, influence], aSource = a.geometry, bSource = b.geometry, otherSource = other.geometry;
  reparent([a, b, influence], group, objects);
  a.updateMatrix(); b.updateMatrix(); const aMatrix = a.matrix.clone(), bMatrix = b.matrix.clone();
  const system = createModifiers(objects); system.update();
  assert.notEqual(a.geometry, aSource); assert.notEqual(b.geometry, bSource); assert.equal(other.geometry, otherSource);
  const aShape = vertices(a), bShape = vertices(b);
  assert(a.matrix.equals(aMatrix)); assert(b.matrix.equals(bMatrix));
  reparent([influence], elsewhere, objects); system.update(); assert.equal(a.geometry, aSource); assert.equal(b.geometry, bSource);
  reparent([influence], group, objects); system.update(); assert.deepEqual(vertices(a), aShape); assert.deepEqual(vertices(b), bShape);
  influence.position.set(10, 0, 0); system.update(); assert.equal(a.geometry, aSource); assert.equal(b.geometry, bSource);
  influence.position.set(0, 0, 0); influence.rotation.set(.2, .4, .1); influence.scale.set(-1.5, .8, 2); system.update();
  const posed = vertices(a), delta = new THREE.Matrix4().set(-.8, .2, 0, 3, 0, 1.2, .3, -1, 0, 0, .7, 2, 0, 0, 0, 1);
  for (const start of withDescendants([group], objects).map(captureTransform)) applyTransform(start, delta);
  system.update(); closeArrays(vertices(a), posed);
  assert(a.geometry.getAttribute('normal').array.every(Number.isFinite));
});

test('a mesh beneath a cut that a Field does not bend is left as it is, with the cut; the Field bends what else it holds', () => {
  // (sdf-deformation.ts bentBy, the one rule for meshes and for SDF shapes: a cut drawn across a bent form lies where it was drawn.)
  const form = holder(), cut = holder(), plain = model(), under = model(), influence = field(), later = field();
  const objects = [form, cut, plain, under, influence], sources = [plain.geometry, under.geometry];
  reparent([cut, plain, influence], form, objects); reparent([under], cut, objects);
  const system = createModifiers(objects); system.update();
  assert.notEqual(plain.geometry, sources[0]); assert.notEqual(under.geometry, sources[1], 'with nothing said, both are bent');
  const shape = vertices(under);
  cut.userData.unbentBy = [influence.uuid]; system.update();
  assert.notEqual(plain.geometry, sources[0]); assert.equal(under.geometry, sources[1]);
  // (One that comes later bends both.)
  objects.push(later); reparent([later], form, objects); influence.userData.field = normalizeField(); system.update();
  assert.deepEqual(vertices(under), shape);
});

test('field copies evaluate immutable source once and parameter gestures undo and redo independently', () => {
  const a = model(), influence = field(), objects = [a, influence];
  reparent([influence], a, objects); const system = createModifiers(objects); system.update();
  const original = vertices(a), source = sourceGeometry(a), untouchedSource = Array.from(source.getAttribute('position').array);
  const copy = a.clone(false), copiedField = influence.clone(false);
  copy.geometry = source; copiedField.userData.parentId = copy.uuid; objects.push(copy, copiedField); system.update();
  assert.deepEqual(vertices(copy), original); assert.equal(sourceGeometry(copy), source);
  const history = createHistory(() => ({ data: structuredClone(copiedField.userData.field) }), state => {
    copiedField.userData.field = structuredClone(state.data); system.update();
  }, JSON.stringify);
  history.begin(); copiedField.userData.field.translation[1] = .8; system.update(); history.commit();
  const changed = vertices(copy); assert.notDeepEqual(changed, original); assert.deepEqual(vertices(a), original);
  history.undo(); assert.deepEqual(vertices(copy), original);
  history.redo(); assert.deepEqual(vertices(copy), changed);
  assert.deepEqual(Array.from(source.getAttribute('position').array), untouchedSource);
});
