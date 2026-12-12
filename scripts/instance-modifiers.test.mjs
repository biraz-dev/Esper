import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { createModifiers, sourceGeometry } = await load('modifiers');
const { setWireDisplay, wireDisplay } = await load('wire-display');
const { reparent, reorderObject } = await load('hierarchy');
const { normalizeField } = await load('field');

function source() {
  const object = new THREE.Mesh(new THREE.BoxGeometry(.6, .6, .6), new THREE.MeshMatcapMaterial());
  object.name = 'Source'; object.userData = { kind: 'cube', shading: 'white' };
  return object;
}
function emptyGeometry() {
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
}
function instance() {
  const object = new THREE.Mesh(emptyGeometry(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: 'instance', shading: 'white' }; return object;
}
function helper(kind, data = {}) {
  const object = new THREE.Mesh(emptyGeometry()); object.userData = { kind, ...data }; return object;
}
function field(parent, objects, translation = [.15, 0, 0]) {
  const object = helper('field', { field: normalizeField({ radius: 2, translation }), fieldTargets: null });
  objects.push(object); reparent([object], parent, objects); return object;
}
const vertices = mesh => Array.from(mesh.geometry.getAttribute('position').array);

test('five child instances share the evaluated source while preserving independent seed geometry and poses', () => {
  const original = source(), copies = Array.from({ length: 5 }, instance), objects = [original, ...copies];
  const seeds = copies.map(copy => copy.geometry);
  reparent(copies, original, objects);
  copies.forEach((copy, i) => { copy.position.set(i, i * .5, -i); copy.rotation.y = i * .2; copy.scale.setScalar(1 + i * .1); });
  const poses = copies.map(copy => (copy.updateMatrix(), copy.matrix.toArray()));
  const system = createModifiers(objects); system.update();
  copies.forEach((copy, i) => {
    assert.equal(copy.geometry, original.geometry);
    assert.equal(sourceGeometry(copy), seeds[i], 'history stores the empty instance seed, not borrowed geometry');
    assert.deepEqual(copy.matrix.toArray(), poses[i]);
    assert.match(copy.userData.instanceStatus, /Linked to Source/);
    assert.notEqual(copy.material, original.material, 'each instance owns its cloned appearance');
  });
  const cached = original.geometry, materials = copies.map(copy => copy.material);
  system.update();
  copies.forEach((copy, i) => { assert.equal(copy.geometry, cached); assert.equal(copy.material, materials[i]); });
  original.position.set(8, -2, 4); original.rotation.z = .8; original.scale.set(2, .5, 1.5);
  system.update();
  copies.forEach((copy, i) => {
    assert.equal(copy.geometry, original.geometry);
    assert.deepEqual(copy.matrix.toArray(), poses[i], 'source TRS is not another instance transform channel');
  });
});

test('source primitive replacement and deformation propagate once to all links without baking source arrays', () => {
  const original = source(), copies = Array.from({ length: 5 }, instance), objects = [original, ...copies];
  reparent(copies, original, objects);
  const influence = field(original, objects), raw = original.geometry, rawVertices = vertices(original);
  const system = createModifiers(objects); system.update();
  assert.notEqual(original.geometry, raw);
  copies.forEach(copy => assert.equal(copy.geometry, original.geometry, 'shared ancestor field must not deform a second time'));
  influence.userData.field.translation = [0, .25, .1]; system.update();
  copies.forEach(copy => assert.equal(copy.geometry, original.geometry));
  assert.deepEqual(Array.from(raw.getAttribute('position').array), rawVertices);
  const replacement = new THREE.CylinderGeometry(.25, .4, 1, 12), replacementVertices = Array.from(replacement.getAttribute('position').array);
  original.geometry = replacement; system.update();
  assert.equal(sourceGeometry(original), replacement);
  copies.forEach(copy => assert.equal(copy.geometry, original.geometry));
  assert.deepEqual(Array.from(replacement.getAttribute('position').array), replacementVertices);
});

test('source shading and wireframe propagate through instance chains with independent material ownership', () => {
  const original = source(), a = instance(), b = instance(), objects = [b, a, original];
  reparent([a], original, objects); reparent([b], a, objects);
  const system = createModifiers(objects); system.update();
  const sourceMaterial = original.material;
  let sourceDisposed = 0; sourceMaterial.addEventListener('dispose', () => sourceDisposed++);
  const previous = [a.material, b.material];
  sourceMaterial.wireframe = true; original.userData.shading = 'gold'; system.update();
  for (const copy of [a, b]) {
    assert.equal(copy.material.wireframe, true); assert.equal(copy.userData.shading, 'gold');
    assert.notEqual(copy.material, sourceMaterial);
  }
  assert.notEqual(a.material, b.material); assert.notEqual(a.material, previous[0]); assert.notEqual(b.material, previous[1]);
  assert.equal(sourceDisposed, 0);
  // Each wireframe display reaches them too (src/wire-display.ts).
  for (const mode of ['shaded', 'flat', 'wire', 'off']) {
    setWireDisplay(sourceMaterial, mode); system.update();
    for (const copy of [a, b]) assert.equal(wireDisplay(copy.material), mode, mode);
  }
});

test('shared symmetry and radial ancestors are inherited once instead of multiplying an instance again', () => {
  const original = source(), copy = instance(), symmetry = helper('symmetry'), radial = helper('radial', { radial: { count: 3, radius: 2 } });
  const objects = [copy, original, symmetry, radial];
  reparent([copy], original, objects); reparent([original], symmetry, objects); reparent([symmetry], radial, objects);
  const system = createModifiers(objects); system.update();
  assert(original.geometry.getAttribute('position').count > sourceGeometry(original).getAttribute('position').count);
  assert.equal(copy.geometry, original.geometry, 'evaluated arrays are shared with no second ancestor stack');
  radial.userData.radial.count = 5; system.update(); assert.equal(copy.geometry, original.geometry);
  const count = copy.geometry.getAttribute('position').count;
  system.update(); assert.equal(copy.geometry.getAttribute('position').count, count);
});

test('instance-specific fields create only that instance derived buffer and leave its source unchanged', () => {
  const original = source(), a = instance(), b = instance(), objects = [original, a, b];
  reparent([a, b], original, objects);
  field(a, objects, [0, .2, 0]);
  const raw = original.geometry, sourceVertices = vertices(original), system = createModifiers(objects); system.update();
  assert.equal(original.geometry, raw); assert.equal(b.geometry, raw); assert.notEqual(a.geometry, raw);
  assert.notDeepEqual(vertices(a), sourceVertices); assert.deepEqual(vertices(original), sourceVertices);
  assert.equal(sourceGeometry(a).getAttribute('position').count, 0);
});

test('removing borrowed instances never disposes source buffers; replacing source effects disposes each owned buffer once', () => {
  const original = source(), a = instance(), b = instance(), objects = [original, a, b];
  reparent([a, b], original, objects);
  const sourceField = field(original, objects), ownField = field(a, objects, [0, .1, 0]);
  const system = createModifiers(objects); system.update();
  let sourceDisposals = 0, ownDisposals = 0;
  original.geometry.addEventListener('dispose', () => sourceDisposals++);
  a.geometry.addEventListener('dispose', () => ownDisposals++);
  objects.splice(objects.indexOf(b), 1); system.update();
  assert.equal(sourceDisposals, 0); assert.equal(ownDisposals, 0);
  sourceField.userData.field.translation[0] = .35; system.update();
  assert.equal(sourceDisposals, 1); assert.equal(ownDisposals, 1);
  let secondSourceDisposals = 0; original.geometry.addEventListener('dispose', () => secondSourceDisposals++);
  objects.splice(objects.indexOf(a), 1); objects.splice(objects.indexOf(ownField), 1); system.update();
  assert.equal(secondSourceDisposals, 0, 'removing a derived instance must not dispose the borrowed base');
});

test('cyclic and missing sources stay empty, then sibling reordering can resolve the link', () => {
  const a = instance(), b = instance(), original = source(), objects = [a, b, original];
  const seedA = a.geometry, seedB = b.geometry, system = createModifiers(objects); system.update();
  assert.equal(a.geometry, seedA); assert.equal(b.geometry, seedB);
  assert.match(a.userData.instanceStatus, /No source/);
  reorderObject(original, a, true, objects); system.update();
  assert.equal(a.geometry, original.geometry); assert.equal(b.geometry, original.geometry);
  assert.equal(sourceGeometry(a), seedA); assert.equal(sourceGeometry(b), seedB);
  reparent([a], original, objects);
  objects.splice(objects.indexOf(original), 1); system.update();
  assert.equal(a.geometry, seedA); assert.equal(b.geometry, seedB, 'a sibling chain into an unresolved source also empties');
});

// Where a mesh's vertices are drawn, along X.
const worldX = mesh => {
  mesh.updateWorldMatrix(true, false);
  const position = mesh.geometry.getAttribute('position');
  return Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).x);
};

test('an instance of a picked group inside the same Radial or Symmetry is arrayed once, as a single source is', () => {
  // Alt+Shift+drag on a group puts the instance beside it, under the same Radial.
  const radial = helper('radial', { radial: { count: 3, radius: 0 } }), group = helper('null'), petal = source();
  petal.position.x = 1;
  const copy = instance(); copy.userData.instanceSourceId = group.uuid;
  const objects = [radial, group, petal, copy];
  reparent([group, copy], radial, objects); reparent([petal], group, objects);
  const system = createModifiers(objects); system.update();
  const ring = petal.geometry.getAttribute('position').count;
  assert.equal(ring, 3 * 24, 'the petal is repeated three times');
  assert.equal(copy.geometry.getAttribute('position').count, ring, 'one ring, not a ring of rings');
  copy.position.x = 3; system.update();
  assert.equal(copy.geometry.getAttribute('position').count, ring, 'moved: still one ring');
  // Under a Symmetry, moved 3 along X: the petal and its mirror at 2 and 4, not at -4 and -2 as well.
  const symmetry = helper('symmetry'), held = helper('null'), leaf = source(); leaf.position.x = 1;
  const twin = instance(); twin.userData.instanceSourceId = held.uuid; twin.position.x = 3;
  const mirrored = [symmetry, held, leaf, twin];
  reparent([held, twin], symmetry, mirrored); reparent([leaf], held, mirrored);
  createModifiers(mirrored).update();
  const xs = worldX(twin);
  assert.equal(xs.length, leaf.geometry.getAttribute('position').count, 'the two copies of the group');
  assert(xs.every(x => x > 1.5 && x < 4.5), `the copy stays at 2 and 4 (from ${Math.min(...xs).toFixed(2)} to ${Math.max(...xs).toFixed(2)})`);
});

test('a shape with a Field under it, instanced inside the same Radial, is arrayed once', () => {
  // A child makes the picked shape a hierarchy: its instance merges the shape as evaluated.
  const radial = helper('radial', { radial: { count: 3, radius: 0 } }), petal = source(); petal.position.x = 1;
  const objects = [radial, petal];
  reparent([petal], radial, objects);
  field(petal, objects);
  const copy = instance(); copy.userData.instanceSourceId = petal.uuid; objects.push(copy); reparent([copy], radial, objects);
  createModifiers(objects).update();
  assert.match(copy.userData.instanceStatus, /and its hierarchy/);
  assert.equal(copy.geometry.getAttribute('position').count, petal.geometry.getAttribute('position').count);
});
