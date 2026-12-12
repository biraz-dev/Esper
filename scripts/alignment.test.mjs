import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { alignObjects, alignmentRoots } = await load('alignment');
const { reparent } = await load('hierarchy');
const { applyTransform, captureTransform } = await load('group-transform');
const close = (a, b) => assert(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
function mesh(size = [2, 2, 2], position = [0, 0, 0]) {
  const object = new THREE.Mesh(new THREE.BoxGeometry(...size));
  object.position.fromArray(position); return object;
}
function bounds(object) {
  object.updateWorldMatrix(true, false);
  const positions = object.geometry.getAttribute('position');
  const result = new THREE.Box3(), point = new THREE.Vector3();
  const index = object.geometry.index;
  for (let i = 0; i < (index?.count ?? positions.count); i++) {
    point.fromBufferAttribute(positions, index ? index.getX(i) : i).applyMatrix4(object.matrixWorld); result.expandByPoint(point);
  }
  return result;
}

test('minimum alignment uses the outermost bound and changes only the chosen global axis', () => {
  const a = mesh([2, 4, 6], [-4, 3, 7]), b = mesh([4, 2, 2], [5, -2, -9]), objects = [a, b];
  const geometries = objects.map(object => object.geometry), rotations = objects.map(object => object.quaternion.clone());
  assert.equal(alignObjects(objects, objects, 'x', 'min'), 1);
  close(bounds(a).min.x, -5); close(bounds(b).min.x, -5);
  assert.deepEqual(a.position.toArray(), [-4, 3, 7]); assert.deepEqual(b.position.toArray(), [-3, -2, -9]);
  objects.forEach((object, i) => { assert.equal(object.geometry, geometries[i]); assert(object.quaternion.equals(rotations[i])); });
  assert.equal(alignObjects(objects, objects, 'x', 'min'), 0, 'Already aligned selection does not add an undo change.');
});

test('center alignment uses the midpoint of evaluated rotated and nonuniformly scaled world bounds', () => {
  const a = mesh([2, 4, 1], [-4, 2, 3]), b = mesh([3, 1, 2], [5, 7, -6]), objects = [a, b];
  a.rotation.set(.2, .4, .8); a.scale.set(2, .5, 1.3); b.rotation.z = -.4; b.scale.set(.5, 2, 3);
  const before = objects.map(bounds), destination = (Math.min(...before.map(box => box.min.x)) + Math.max(...before.map(box => box.max.x))) / 2;
  const other = objects.map(object => [object.position.y, object.position.z]);
  assert.equal(alignObjects(objects, objects, 'x', 'center'), 2);
  objects.forEach((object, i) => {
    close(bounds(object).getCenter(new THREE.Vector3()).x, destination);
    assert.deepEqual([object.position.y, object.position.z], other[i]);
  });
});

test('maximum alignment puts objects with different heights on the same world Y top', () => {
  const a = mesh([2, 2, 2], [1, 0, 3]), b = mesh([2, 6, 2], [-2, 7, 8]), objects = [a, b];
  assert.equal(alignObjects(objects, objects, 'y', 'max'), 1);
  close(bounds(a).max.y, 10); close(bounds(b).max.y, 10);
  assert.deepEqual(a.position.toArray(), [1, 9, 3]); assert.deepEqual(b.position.toArray(), [-2, 7, 8]);
});

test('selected parent and child align as one branch and carry unselected descendants exactly once', () => {
  const parent = mesh([2, 2, 2], [0, 0, 0]), child = mesh([2, 2, 2], [3, 2, 1]);
  const leaf = mesh([2, 2, 2], [5, 3, 2]), target = mesh([2, 2, 2], [12, 8, 8]);
  const objects = [parent, child, leaf, target]; reparent([child], parent, objects); reparent([leaf], child, objects);
  assert.deepEqual(alignmentRoots([child, parent, target, child], objects), [parent, target]);
  assert.equal(alignObjects([child, parent, target], objects, 'z', 'max'), 1);
  close(parent.position.z, 6); close(child.position.z, 7); close(leaf.position.z, 8); close(target.position.z, 8);
  assert.equal(child.userData.parentId, parent.uuid); assert.equal(leaf.userData.parentId, child.uuid);
  assert.deepEqual([parent.position.y, child.position.y, leaf.position.y], [0, 2, 3]);
});

test('alignment uses evaluated descendant surfaces, while a helper-only branch uses its origin', () => {
  const group = mesh(), child = mesh([2, 2, 2], [3, 0, 0]), target = mesh([2, 2, 2], [12, 0, 0]);
  group.userData.kind = 'null'; group.geometry.scale(1000, 1000, 1000);
  const objects = [group, child, target]; reparent([child], group, objects);
  assert.equal(alignObjects([group, target], objects, 'x', 'min'), 1);
  close(bounds(child).min.x, bounds(target).min.x); close(target.position.x, 3);
  const nullA = mesh(), nullB = mesh(); nullA.userData.kind = 'null'; nullB.userData.kind = 'null';
  nullA.position.z = -3; nullB.position.z = 8;
  assert.equal(alignObjects([nullA, nullB], [nullA, nullB], 'z', 'center'), 2);
  close(nullA.position.z, 2.5); close(nullB.position.z, 2.5);
});

test('alignment preserves an exact affine matrix and custom pivot', () => {
  const a = mesh([2, 2, 2], [2, 3, 4]), b = mesh([2, 2, 2], [15, 2, 7]), objects = [a, b];
  a.rotation.z = .7; applyTransform(captureTransform(a), new THREE.Matrix4().makeScale(2, 1, 1));
  a.userData.pivot = { position: [.3, -.1, .7], quaternion: [0, 0, 0, 1] };
  const before = a.matrix.clone(), pivot = structuredClone(a.userData.pivot);
  assert.equal(alignObjects(objects, objects, 'z', 'max'), 1);
  for (let i = 0; i < 12; i++) close(a.matrix.elements[i], before.elements[i]);
  assert.equal(a.matrixAutoUpdate, false); assert.deepEqual(a.userData.pivot, pivot);
  close(bounds(a).max.z, bounds(b).max.z);
});

test('an explicitly selected hidden SDF cutter aligns using its editable primitive bounds', () => {
  const cutter = new THREE.Mesh(new THREE.BufferGeometry()), target = mesh([2, 2, 2], [4, 0, 0]);
  cutter.userData = { kind: 'sdf-cube', hidden: true, sdf: { blend: 0, operation: 'subtract' } };
  cutter.visible = false;
  assert.equal(alignObjects([cutter, target], [cutter, target], 'x', 'max'), 1);
  close(cutter.position.x + 1 / Math.sqrt(3), 5);
  assert.equal(cutter.visible, false); assert.equal(cutter.userData.hidden, true);
});

test('a giant hidden cut child does not enlarge parent alignment bounds and still follows the parent', () => {
  const parent = mesh(), target = mesh([2, 2, 2], [10, 0, 0]);
  const cutter = new THREE.Mesh(new THREE.BufferGeometry());
  cutter.userData = { kind: 'sdf-cube', hidden: true,
    sdf: { blend: 0, operation: 'subtract', hardCut: true, width: 2, height: 2, depth: 2 } };
  cutter.position.set(100, 20, -30); cutter.scale.setScalar(100); cutter.visible = false;
  const objects = [parent, cutter, target]; reparent([cutter], parent, objects);
  const geometry = parent.geometry, scale = cutter.scale.clone(), offset = cutter.position.clone().sub(parent.position);
  assert.equal(alignObjects([parent, target], objects, 'x', 'max'), 1);
  close(parent.position.x, 10); close(target.position.x, 10); close(bounds(parent).max.x, bounds(target).max.x);
  assert(cutter.position.clone().sub(parent.position).equals(offset), 'The hidden cutter must receive the same translation as its parent.');
  assert.equal(cutter.userData.parentId, parent.uuid); assert.equal(cutter.visible, false);
  assert(cutter.scale.equals(scale)); assert.equal(parent.geometry, geometry);
});

test('helper-only branches ignore hidden descendant origins when computing alignment bounds', () => {
  const parent = mesh(), child = mesh([2, 2, 2], [100, 0, 0]), target = mesh([2, 2, 2], [10, 0, 0]);
  for (const object of [parent, child, target]) object.userData.kind = 'null';
  child.visible = false;
  const objects = [parent, child, target]; reparent([child], parent, objects);
  assert.equal(alignObjects([parent, target], objects, 'x', 'center'), 2);
  close(parent.position.x, 5); close(target.position.x, 5); close(child.position.x, 105);
});

test('alignment ignores unreferenced geometry vertices and refuses a single or invalid branch', () => {
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, -1000, 0, 0], 3));
  geometry.setIndex([0, 1, 2]);
  const a = new THREE.Mesh(geometry), b = mesh([2, 2, 2], [4, 0, 0]), objects = [a, b];
  assert.equal(alignObjects(objects, objects, 'x', 'min'), 1); close(b.position.x, 1);
  assert.equal(alignObjects([a], objects, 'x', 'max'), 0);
  assert.equal(alignObjects(objects, objects, 'invalid', 'max'), 0);
  assert.equal(alignObjects(objects, objects, 'x', 'invalid'), 0);
  assert.equal(alignObjects([a, mesh()], objects, 'z', 'center'), 0);
});

// Shapes meshed by the real mesher, as the page meshes them before Align (its
// withCurrentGeometry). A cutter has no surface of its own (the mesher gives it
// none), yet it is shown so that it cuts: a Line cut's box under the shape it
// cuts (main.ts, the screen cut), or a box set to Subtract flattening a pot's
// foot inside its group. Neither box is part of the form Align lines up.
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const { createSDF, sdfSeed } = await load('sdf');
const { createModifiers } = await load('modifiers');
const { screenCutBox } = await load('screen-cut');
const { primitiveBounds } = await load('sdf-primitives');
function sdfShape(kind, sdf, position = [0, 0, 0], parentId = null) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  object.userData = { kind: `sdf-${kind}`, parentId, sdf: { blend: 0, operation: 'union', ...sdf } };
  object.position.fromArray(position); return object;
}
const locator = (position = [0, 0, 0]) => {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  object.userData = { kind: 'null', parentId: null }; object.position.fromArray(position); return object;
};
/** A Line cut as the tool makes it (main.ts): drawn down the screen in a front view at world x 0.5, taking off the right. */
function lineCut(under) {
  const camera = new THREE.PerspectiveCamera(50, 800 / 600, .1, 100); camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const x = (new THREE.Vector3(.5, 0, 0).project(camera).x + 1) / 2 * 800;
  under.updateWorldMatrix(true, false);
  const reach = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)).applyMatrix4(under.matrixWorld);
  const cut = screenCutBox(camera, new THREE.Vector2(x, 100), new THREE.Vector2(x, 500), { width: 800, height: 600 }, reach);
  const cutter = sdfShape('cube', { operation: 'subtract', hardCut: true, width: 2, height: 2, depth: 2 }, [0, 0, 0], under.uuid);
  cutter.userData.pivot = { position: [-1, 0, 0], rotation: [0, 0, 0, 1] };
  cutter.position.copy(cut.position); cutter.quaternion.copy(cut.orientation); cutter.scale.setScalar(cut.size);
  return cutter;
}
/** The scene meshed as the page meshes it; `again()` meshes it afresh after a move. */
function meshed(objects) {
  const system = createSDF(wasm, objects), modifiers = createModifiers(objects, () => {}, system.geometry);
  const again = () => { system.update(); modifiers.update(); };
  again();
  return { again, dispose() { system.dispose(); modifiers.dispose(); } };
}
function shownBox(object) {
  const box = bounds(object);
  assert(!box.isEmpty(), `${object.userData.kind} shows a surface`);
  return box;
}

test('Align X Right of a sphere cut by a Line cut and another sphere lines up their shown right sides, not the cutter\'s box', () => {
  const cut = sdfShape('sphere', {}), other = sdfShape('sphere', {}, [6, 0, 0]), cutter = lineCut(cut), objects = [cut, cutter, other];
  const scene = meshed(objects);
  assert.equal(cutter.visible, true, 'the cutter is shown, so that it cuts');
  assert.equal(cutter.geometry.getAttribute('position').count, 0, 'the cutter has no surface of its own');
  const before = { cut: shownBox(cut).max.x, other: shownBox(other).max.x }, offset = cutter.position.clone().sub(cut.position);
  assert(before.cut < .6, `the Line cut takes the sphere's right side off at x 0.5 (it shows up to x ${before.cut})`);
  assert(primitiveBounds('sdf-cube', cutter.userData.sdf).applyMatrix4(cutter.matrixWorld).max.x > 10, 'the cutter\'s box reaches far past both');
  assert.equal(alignObjects([cut, other], objects, 'x', 'max'), 1);
  close(other.position.x, 6); close(cut.position.x, before.other - before.cut);
  assert(cutter.position.clone().sub(cut.position).distanceTo(offset) < 1e-9, 'the cutter travels with the shape it cuts');
  assert.equal(alignObjects([cut, other], objects, 'x', 'max'), 0, 'aligned: a second press changes nothing');
  scene.again();
  assert(Math.abs(shownBox(cut).max.x - shownBox(other).max.x) < .05, `shown right sides at ${shownBox(cut).max.x} and ${shownBox(other).max.x}`);
  scene.dispose();
});

test('Align Y Bottom of a pot whose foot a box set to Subtract flattens, in its group, puts the flat foot level with the other shape', () => {
  // The group's box set to Subtract takes the sphere's base off flat at y -0.6 and reaches 4 below it.
  const group = locator(), pot = sdfShape('sphere', {}, [0, 0, 0], group.uuid);
  const foot = sdfShape('cube', { operation: 'subtract', width: 4, height: 4, depth: 4 }, [0, -2.6, 0], group.uuid);
  const other = sdfShape('sphere', {}, [5, 0, 0]), objects = [group, pot, foot, other];
  const scene = meshed(objects);
  const before = { pot: shownBox(pot).min.y, other: shownBox(other).min.y };
  assert(Math.abs(before.pot + .6) < 1e-3, `the pot's foot is flat at y -0.6 (it shows down to y ${before.pot})`);
  assert.equal(alignObjects([group, other], objects, 'y', 'min'), 1);
  close(other.position.y, 0);
  for (const [object, y] of [[group, 0], [pot, 0], [foot, -2.6]]) close(object.position.y, y + before.other - before.pot);
  scene.again();
  assert(Math.abs(shownBox(pot).min.y - shownBox(other).min.y) < .05, `shown bottoms at ${shownBox(pot).min.y} and ${shownBox(other).min.y}`);
  scene.dispose();
});

test('a shown cutter picked on its own, and a cutting group whose shown shapes all cut, still align by their boxes', () => {
  // A box set to Subtract, shown and picked on its own: by its box, as before.
  const cutter = sdfShape('cube', { operation: 'subtract', width: 2, height: 2, depth: 2 }, [3, 4, 0]), other = sdfShape('sphere', {});
  let objects = [cutter, other], scene = meshed(objects);
  const low = shownBox(other).min.y;
  assert.equal(alignObjects([cutter, other], objects, 'y', 'min'), 1);
  close(cutter.position.y, low + 1); close(other.position.y, 0);
  scene.dispose();
  // A group holding only cutters: nothing in it shows a surface, so their boxes are all it has.
  const group = locator([0, 5, 0]), lone = sdfShape('sphere', {}, [4, 0, 0]);
  const a = sdfShape('cube', { operation: 'subtract', width: 2, height: 2, depth: 2 }, [0, 5, 0], group.uuid);
  const b = sdfShape('sphere', { operation: 'intersect', radius: 1 }, [0, 3, 0], group.uuid);
  objects = [group, a, b, lone]; scene = meshed(objects);
  assert.deepEqual([a, b].map(object => object.geometry.getAttribute('position').count), [0, 0], 'nothing in the group shows a surface');
  // (Its boxes reach from y 2, the sphere's foot, to y 6, the box's top.)
  const { min: { y: bottom }, max: { y: top } } = shownBox(lone);
  assert.equal(alignObjects([group, lone], objects, 'y', 'max'), 1);
  close(group.position.y, 5); close(a.position.y, 5); close(lone.position.y, 6 - top);
  assert.equal(alignObjects([group, lone], objects, 'y', 'min'), 1);
  close(group.position.y, 5); close(lone.position.y, 2 - bottom);
  scene.dispose();
});

// The rule for the object picked itself (branchInterval's `object !== branch[0]`), as it stands: a cutter picked
// with a shape under it in the Scene list goes by its own box, as when it is picked on its own, and by what the
// shape under it shows. (Whether a picked cutter's box should count once something under it shows a surface is
// the owner's to change; this holds it where it is until then.)
test('a cutter picked with a shape parented under it aligns by its own box as well as by what that shape shows', () => {
  // A box set to Subtract (x -1 to 1) and, under it in the Scene list, the sphere it bites into: what is left of
  // the sphere shows from x -2.5 to the flat cut at x -1. Another sphere stands apart, up at y 4.
  const cutter = sdfShape('cube', { operation: 'subtract', width: 2, height: 2, depth: 2 });
  const under = sdfShape('sphere', {}, [-1.5, 0, 0], cutter.uuid), other = sdfShape('sphere', {}, [6, 4, 0]);
  const objects = [cutter, under, other], scene = meshed(objects);
  assert.equal(cutter.geometry.getAttribute('position').count, 0, 'the cutter has no surface of its own');
  const shown = shownBox(under), apart = shownBox(other);
  assert(Math.abs(shown.min.x + 2.5) < 1e-3 && Math.abs(shown.max.x + 1) < 1e-3, `the sphere under the cutter shows from x -2.5 to the cut at x -1 (${shown.min.x} to ${shown.max.x})`);
  assert.deepEqual(primitiveBounds('sdf-cube', cutter.userData.sdf).applyMatrix4(cutter.matrixWorld).max.toArray(), [1, 1, 1], 'the cutter\'s box reaches x 1, past what shows');
  // Align X Right: the picked cutter's box is the branch's right side, 2 past the shown cut. The cutter and the
  // sphere under it go right together until the box's right side (x 1) meets the other sphere's.
  const right = apart.max.x - 1;
  assert.equal(alignObjects([cutter, other], objects, 'x', 'max'), 1);
  close(other.position.x, 6); close(cutter.position.x, right); close(under.position.x, -1.5 + right);
  assert.equal(alignObjects([cutter, other], objects, 'x', 'max'), 0, 'aligned: a second press changes nothing');
  // Align X Left: the sphere under it shows further left than the box reaches, and counts by what it shows, so
  // the other sphere comes left to it.
  assert.equal(alignObjects([cutter, other], objects, 'x', 'min'), 1);
  close(cutter.position.x, right); close(under.position.x, -1.5 + right);
  close(other.position.x, 6 + (shown.min.x + right) - apart.min.x);
  scene.again();
  assert(Math.abs(shownBox(under).min.x - shownBox(other).min.x) < .05, `shown left sides at ${shownBox(under).min.x} and ${shownBox(other).min.x}`);
  scene.dispose();
});
