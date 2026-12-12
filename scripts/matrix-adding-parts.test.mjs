import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// What Matrix and Make blocks take as the form's own shapes: those that add
// to it. A shape inside a cutting group (a group set to Subtract or
// Intersect) is Add among its group's shapes but cuts the form, as a
// Subtract shape does, so it is not one of them.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const { sdfAddingParts, sdfFormParts, sdfNearestShape, sdfShapeAt, sdfSeed, sdfSolidBounds } = await load('sdf');

function model(kind, x = 0, parameters = {}, name = '') {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  object.name = name; object.position.x = x; object.updateMatrixWorld();
  return object;
}
function group(parameters, name = '') {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: 'null', ...(parameters ? { sdf: parameters } : {}) };
  object.name = name;
  return object;
}
const dispose = objects => objects.forEach(object => { object.geometry.dispose(); object.material.dispose(); });

// A sphere under the group Bust, bitten by a cutting group's sphere that
// sticks out beyond it, and a plain Subtract cutter.
function bitten(operation = 'subtract', bite = { x: 1.3, radius: .5 }) {
  const bust = group(undefined, 'Bust');
  const sphere = model('sphere', 0, { radius: 1 }, 'Head'); sphere.userData.parentId = bust.uuid;
  const cutting = group({ blend: 0, operation }, 'Cut');
  const shape = model('sphere', bite.x, { radius: bite.radius }, 'Bite'); shape.userData.parentId = cutting.uuid;
  const cutter = model('cube', -.9, { operation: 'subtract' }, 'Cutter');
  return { bust, sphere, cutting, shape, cutter, objects: [bust, sphere, cutting, shape, cutter] };
}

test('Make blocks: a cutting group\'s shape neither widens the form\'s bounds nor makes its name "Form"', () => {
  const { sphere, objects } = bitten();
  const parts = sdfAddingParts(sdfFormParts(objects), objects);
  assert.deepEqual(parts, [sphere], 'only the sphere adds to the form (so the set is named for Bust)');
  const bounds = sdfSolidBounds(parts), alone = sdfSolidBounds([sphere]);
  assert(bounds.equals(alone), `the bite out to x ${bounds.max.x.toFixed(2)} is not part of the form's bounds (${alone.max.x.toFixed(2)})`);
  dispose(objects);
});

test('Matrix: with everything isolated out but a cutting group\'s shapes, nothing adds to the form', () => {
  const { sphere, shape, objects } = bitten();
  sphere.userData.isolatedOut = true;
  const parts = sdfFormParts(objects);
  assert(parts.includes(shape), 'the cutting group\'s shape still cuts (as the display draws it)');
  assert.deepEqual(sdfAddingParts(parts, objects), [], 'and nothing is left to check');
  dispose(objects);
});

test('Matrix pins: a place on the form holds to a shape that adds to it, not to an Intersect group\'s shape', () => {
  // A lens: the sphere kept only inside a larger sphere of an Intersect group.
  const { sphere, objects } = bitten('intersect', { x: .5, radius: 1.5 });
  const angle = Math.acos(-.7), point = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
  assert.equal(sdfShapeAt(wasm, sdfFormParts(objects), objects, point), sphere);
  dispose(objects);
});

test('Matrix pins: a converted mesh bitten by a cutting group still holds the pins, as one cut by a Subtract shape does', () => {
  const { sphere, objects } = bitten();
  // (A stand-in: no quick field for a converted mesh here, so with it alone it is that one.)
  sphere.userData.kind = 'sdf-volume';
  const point = new THREE.Vector3(0, 1, 0);
  assert.equal(sdfShapeAt(wasm, sdfFormParts(objects), objects, point), sphere);
  dispose(objects);
});

test('Matrix names an area on a bite\'s hollow for a shape that adds to the form, as for a Subtract shape\'s', () => {
  const { objects } = bitten('subtract', { x: .9, radius: .5 });
  // On the hollow the bite leaves: on the bite's own surface, inside the sphere.
  const point = new THREE.Vector3(.4, 0, 0);
  assert.equal(sdfNearestShape(wasm, sdfFormParts(objects), objects, point), 'Head');
  // A plain Subtract shape in the bite's place: named for the sphere too (as before).
  const bust = group(undefined, 'Bust'), head = model('sphere', 0, { radius: 1 }, 'Head'); head.userData.parentId = bust.uuid;
  const plain = model('sphere', .9, { radius: .5, operation: 'subtract' }, 'Bite'), alone = [bust, head, plain];
  assert.equal(sdfNearestShape(wasm, sdfFormParts(alone), alone, point), 'Head');
  dispose(objects); dispose(alone);
});

test('Without a cutting group, the shapes that add to the form are the Add shapes, as before', () => {
  const a = model('sphere', 0, {}, 'A'), b = model('cube', 1, { operation: 'subtract' }, 'B');
  const c = model('cylinder', -1, { operation: 'intersect' }, 'C'), d = model('sphere', 2, { blend: .2 }, 'D');
  const plain = group(undefined, 'Group'); const e = model('torus', 3, {}, 'E'); e.userData.parentId = plain.uuid;
  const objects = [a, b, c, d, plain, e];
  const before = objects.filter(mesh => mesh.userData.kind.startsWith('sdf-') && mesh.userData.sdf.operation === 'union');
  assert.deepEqual(sdfAddingParts(objects, objects), before);
  assert.deepEqual(before, [a, d, e]);
  dispose(objects);
});
