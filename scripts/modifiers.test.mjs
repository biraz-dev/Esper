import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { latticeGeometry, latticeRestPoint, symmetryGeometry } = await load('modifier-math');
const { createModifiers, sourceGeometry } = await load('modifiers');
const { reparent } = await load('hierarchy'), { retireGeometry } = await load('geometry-leases');
const { exportSTL } = await load('stl');
const close = (a, b, epsilon = 1e-5) => assert(Math.abs(a - b) < epsilon, `${a} != ${b}`);
const vectorClose = (a, b, epsilon = 1e-5) => assert(a.distanceTo(b) < epsilon, `${a.toArray()} != ${b.toArray()}`);
function triangle(points) {
  const result = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  result.computeVertexNormals(); return result;
}
function lattice(targets = null) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry());
  mesh.userData = { kind: 'lattice', lattice: { targets, offsets: Array(81).fill(0) } };
  return mesh;
}
function symmetry() {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry()); mesh.userData.kind = 'symmetry'; return mesh;
}
const translationOffsets = (x, y, z) => Array.from({ length: 27 }, () => [x, y, z]).flat();

test('regular 3×3×3 cage is identity and never alters source vertices/normals', () => {
  const source = new THREE.SphereGeometry(.4, 16, 8);
  const original = source.getAttribute('position').array.slice();
  assert.equal(latticeGeometry(source, new THREE.Matrix4(), Array(81).fill(0)), source);
  vectorClose(latticeRestPoint(0), new THREE.Vector3(-.5, -.5, -.5));
  vectorClose(latticeRestPoint(13), new THREE.Vector3());
  vectorClose(latticeRestPoint(26), new THREE.Vector3(.5, .5, .5));
  const result = latticeGeometry(source, new THREE.Matrix4(), translationOffsets(.2, -.1, .3));
  for (let i = 0; i < original.length / 3; i++) {
    const expected = new THREE.Vector3().fromArray(original, i * 3).add(new THREE.Vector3(.2, -.1, .3));
    vectorClose(new THREE.Vector3().fromBufferAttribute(result.getAttribute('position'), i), expected);
  }
  assert.deepEqual(source.getAttribute('position').array, original);
  assert.notEqual(result, source);
});

test('quadratic FFD has known center weight, affine precision, and analytic normals', () => {
  const source = triangle([0, 0, 0, .2, 0, 0, 0, .2, .2]);
  const offsets = Array(81).fill(0); offsets[13 * 3] = 1;
  const result = latticeGeometry(source, new THREE.Matrix4(), offsets);
  close(result.getAttribute('position').getX(0), .125, 1e-7);
  const affine = Array.from({ length: 27 }, (_, i) => {
    const point = latticeRestPoint(i); return [point.x * .8 + point.y * .3, 0, point.z * -.25];
  }).flat();
  const transformed = latticeGeometry(source, new THREE.Matrix4(), affine);
  const expected = source.clone().applyMatrix4(new THREE.Matrix4().set(
    1.8, .3, 0, 0, 0, 1, 0, 0, 0, 0, .75, 0, 0, 0, 0, 1,
  ));
  for (const attribute of ['position', 'normal']) for (let i = 0; i < 3; i++) {
    vectorClose(new THREE.Vector3().fromBufferAttribute(transformed.getAttribute(attribute), i),
      new THREE.Vector3().fromBufferAttribute(expected.getAttribute(attribute), i));
  }
});

test('lattice uses full rotated/nonuniform/mirrored parent matrices; points outside the cage follow its nearest point', () => {
  const source = triangle([0, 0, 0, .2, 0, 0, 0, .2, .2]);
  const holder = new THREE.Group(); holder.position.set(2, 3, 4); holder.rotation.set(.2, -.3, .8);
  holder.scale.set(-2, 1, .5);
  const mesh = new THREE.Mesh(source); mesh.rotation.y = .4; holder.add(mesh); mesh.updateWorldMatrix(true, false);
  const frame = mesh.matrixWorld.clone().invert().multiply(mesh.matrixWorld); // matched cage and object frames
  const result = latticeGeometry(source, frame, translationOffsets(.1, 0, 0));
  for (let i = 0; i < 3; i++) {
    vectorClose(new THREE.Vector3().fromBufferAttribute(result.getAttribute('position'), i).applyMatrix4(mesh.matrixWorld),
      new THREE.Vector3().fromBufferAttribute(source.getAttribute('position'), i).add(new THREE.Vector3(.1, 0, 0)).applyMatrix4(mesh.matrixWorld));
  }
  const outside = source.clone().translate(5, 0, 0);
  const followed = latticeGeometry(outside, new THREE.Matrix4(), translationOffsets(1, 0, 0));
  for (let i = 0; i < 3; i++) {
    vectorClose(new THREE.Vector3().fromBufferAttribute(followed.getAttribute('position'), i),
      new THREE.Vector3().fromBufferAttribute(outside.getAttribute('position'), i).add(new THREE.Vector3(1, 0, 0)));
  }
  // Only the middle point moved: the cage's faces stay, and so does everything outside.
  const middle = Array(81).fill(0); middle[13 * 3] = 1;
  assert.deepEqual(latticeGeometry(outside, new THREE.Matrix4(), middle).getAttribute('position').array, outside.getAttribute('position').array);
  assert.equal(latticeGeometry(source, new THREE.Matrix4().makeScale(0, 1, 1), translationOffsets(1, 0, 0)), source);
});

test('a shape crossing a moved cage face bends continuously instead of tearing', () => {
  // The top face's middle point moves up; points just inside and just
  // outside that face move alike, and a point far above moves with the face.
  const offsets = Array(81).fill(0); offsets[16 * 3 + 1] = .4;
  const points = [[0, .499, 0], [0, .501, 0], [0, 1.5, 0], [.1, .52, -.1]];
  const moved = latticeGeometry(triangle(points.slice(0, 3).flat()), new THREE.Matrix4(), offsets).getAttribute('position');
  const lift = i => moved.getY(i) - points[i][1];
  // The quadratic weights put a quarter of that point's offset at the face's centre.
  close(lift(0), .1 * (.999 ** 2), 1e-6); close(lift(1), .1, 1e-6); close(lift(2), .1, 1e-6);
  assert(Math.abs(lift(0) - lift(1)) < 2e-3, 'no tear across the face');
});

test('moving and rotating the cage changes its field without changing model transforms', () => {
  const source = triangle([.1, .1, .1, .2, .1, .1, .1, .2, .1]);
  const frame = new THREE.Matrix4().makeRotationZ(.7).multiply(new THREE.Matrix4().makeScale(-1, 2, .5));
  const offsets = translationOffsets(.2, -.1, .05);
  const result = latticeGeometry(source, frame, offsets);
  const expectedDelta = new THREE.Vector3(.2, -.1, .05).applyMatrix3(new THREE.Matrix3().setFromMatrix4(frame.clone().invert()));
  for (let i = 0; i < 3; i++) {
    vectorClose(new THREE.Vector3().fromBufferAttribute(result.getAttribute('position'), i),
      new THREE.Vector3().fromBufferAttribute(source.getAttribute('position'), i).add(expectedDelta));
  }
  const mesh = new THREE.Mesh(source), cage = lattice();
  cage.userData.lattice.offsets = [...offsets];
  const objects = [mesh, cage]; reparent([cage], mesh, objects);
  const system = createModifiers(objects); system.update(); const first = mesh.geometry;
  cage.position.set(100, 0, 0); system.update();
  assert.notEqual(mesh.geometry, first);
  // Far from the cage, a shape follows its nearest face: every point moved alike.
  for (let i = 0; i < 3; i++) {
    vectorClose(new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'), i),
      new THREE.Vector3().fromBufferAttribute(source.getAttribute('position'), i).add(new THREE.Vector3(.2, -.1, .05)));
  }
  // With the faces where they were, a distant cage leaves the shape exactly as it is.
  cage.userData.lattice.offsets = Array(81).fill(0); cage.userData.lattice.offsets[13 * 3] = .3; system.update();
  assert.deepEqual(mesh.geometry.getAttribute('position').array, source.getAttribute('position').array);
  vectorClose(mesh.position, new THREE.Vector3());
  vectorClose(mesh.scale, new THREE.Vector3(1, 1, 1));
});

test('symmetry clips at YZ, preserves +X, mirrors winding/normals, and has no duplicate full copies', () => {
  const source = triangle([-1, -1, 0, 2, -1, 0, 0, 2, 0]);
  const original = source.getAttribute('position').array.slice();
  const result = symmetryGeometry(source, new THREE.Matrix4());
  const positions = result.getAttribute('position'), normals = result.getAttribute('normal');
  assert.equal(positions.count, 6);
  const positive = [], negative = [];
  for (let i = 0; i < positions.count; i++) {
    close(normals.getZ(i), 1);
    const p = new THREE.Vector3().fromBufferAttribute(positions, i);
    (p.x >= 0 ? positive : negative).push(p);
  }
  assert(positive.some(p => p.x === 2)); assert(negative.some(p => p.x === -2));
  for (let i = 0; i < positions.count; i += 3) {
    const a = new THREE.Vector3().fromBufferAttribute(positions, i);
    const b = new THREE.Vector3().fromBufferAttribute(positions, i + 1);
    const c = new THREE.Vector3().fromBufferAttribute(positions, i + 2);
    assert(b.sub(a).cross(c.sub(a)).z > 0, 'reflected winding remains outward');
  }
  assert.deepEqual(source.getAttribute('position').array, original);
  const negativeOnly = triangle([-2, 0, 0, -1, 0, 0, -1, 1, 0]);
  assert.equal(symmetryGeometry(negativeOnly, new THREE.Matrix4()).getAttribute('position').count, 0);
  const coplanar = triangle([0, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.equal(symmetryGeometry(coplanar, new THREE.Matrix4()).getAttribute('position').count, 3);
});

test('symmetry reflects in its own transformed plane with nonuniform, mirrored, sheared frames', () => {
  const source = new THREE.BoxGeometry(1, 1, 1).translate(.4, 0, 0);
  const frame = new THREE.Matrix4().set(-1.2, .3, 0, .1, 0, 2, .2, -.2, 0, 0, .7, .1, 0, 0, 0, 1);
  const result = symmetryGeometry(source, frame), p = result.getAttribute('position');
  // Every emitted triangle pair is reflected exactly in modifier coordinates.
  for (let i = 0; i < p.count; i += 6) for (let a = 0; a < 3; a++) {
    const original = new THREE.Vector3().fromBufferAttribute(p, i + a).applyMatrix4(frame);
    const mirror = new THREE.Vector3().fromBufferAttribute(p, i + [0, 2, 1][a] + 3).applyMatrix4(frame);
    vectorClose(mirror, original.setX(-original.x));
  }
  assert(result.getAttribute('normal').array.every(Number.isFinite));
});

test('lattice bindings follow child/parent branches, selected multi-object branches, and deletion restores sources', () => {
  const a = new THREE.Mesh(new THREE.SphereGeometry(.3)), b = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5));
  const child = new THREE.Mesh(new THREE.BoxGeometry(.2, .2, .2));
  const cage = lattice(); cage.userData.lattice.offsets = translationOffsets(.1, 0, 0);
  const objects = [a, b, child, cage], system = createModifiers(objects);
  const originals = objects.map(mesh => mesh.geometry);
  reparent([child], a, objects); reparent([cage], a, objects);
  system.update();
  assert.notEqual(a.geometry, originals[0]); assert.notEqual(child.geometry, originals[2]); assert.equal(b.geometry, originals[1]);
  assert.equal(sourceGeometry(a), originals[0]);
  const cached = a.geometry; system.update(); assert.equal(a.geometry, cached, 'idle frames reuse evaluated buffers');
  reparent([cage], b, objects); system.update();
  assert.equal(a.geometry, originals[0]); assert.equal(child.geometry, originals[2]); assert.notEqual(b.geometry, originals[1]);
  cage.userData.lattice.targets = [a.uuid, b.uuid]; reparent([cage], null, objects); system.update();
  assert.notEqual(a.geometry, originals[0]); assert.notEqual(b.geometry, originals[1]);
  objects.splice(objects.indexOf(cage), 1); system.update();
  for (const mesh of objects) assert.equal(mesh.geometry, originals[[a, b, child].indexOf(mesh)]);
});

test('a detached root lattice does not affect model children or scene roots', () => {
  const cage = lattice(), mesh = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5));
  const objects = [cage, mesh], source = mesh.geometry;
  cage.userData.lattice.offsets = translationOffsets(.1, 0, 0);
  reparent([mesh], cage, objects);
  createModifiers(objects).update();
  assert.equal(mesh.geometry, source);
  assert.equal(sourceGeometry(mesh), source);
});

test('detaching a child lattice disables it and reattaching restores deformation', () => {
  const cage = lattice(), a = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5)), b = a.clone();
  const source = a.geometry, objects = [a, b, cage];
  cage.userData.lattice.offsets = translationOffsets(.1, 0, 0);
  reparent([cage], a, objects);
  const system = createModifiers(objects); system.update();
  assert.equal(b.geometry, source);
  reparent([cage], null, objects); system.update();
  assert.equal(a.geometry, source); assert.equal(b.geometry, source);
  reparent([cage], a, objects); system.update();
  assert.notEqual(a.geometry, source); assert.equal(b.geometry, source);
});

test('explicit sibling bindings require the current shared hierarchy', () => {
  const a = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5)), b = a.clone(), holder = new THREE.Mesh(new THREE.BufferGeometry());
  holder.userData.kind = 'null';
  const cage = lattice([a.uuid, b.uuid]), objects = [holder, a, b, cage], source = a.geometry;
  reparent([a, b, cage], holder, objects); cage.userData.lattice.offsets = translationOffsets(.1, 0, 0);
  const system = createModifiers(objects); system.update();
  assert.notEqual(a.geometry, source); assert.notEqual(b.geometry, source);
  reparent([cage], null, objects); system.update(); assert.equal(a.geometry, source); assert.equal(b.geometry, source);
  reparent([cage], holder, objects); system.update(); assert.notEqual(a.geometry, source); assert.notEqual(b.geometry, source);
});

test('history recreating identical UUIDs reevaluates geometry after material or name-only edits', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5)), cage = lattice();
  const source = mesh.geometry;
  cage.userData.lattice.offsets = translationOffsets(.1, 0, 0);
  const objects = [mesh, cage]; reparent([cage], mesh, objects);
  const system = createModifiers(objects); system.update();
  const restoredMesh = new THREE.Mesh(source), restoredCage = cage.clone(false);
  restoredMesh.uuid = mesh.uuid; restoredCage.uuid = cage.uuid;
  objects.splice(0, objects.length, restoredMesh, restoredCage);
  system.update();
  assert.notEqual(restoredMesh.geometry, source);
  close(restoredMesh.geometry.getAttribute('position').getX(0), source.getAttribute('position').getX(0) + .1);
});

// (As at an Undo: main.ts restoreScene. What else is seen of it is in held-forms.test.mjs. Wrong versions seen to fail here: what
// the page makes itself carried over as well; the former import kept as the new object's, or the former objects as what it
// follows; the former object left to let go of the surface that the new one has.)
test('objects made anew under the ids they had keep the surface the mesher supplied until it supplies the next', () => {
  const box = size => new THREE.BoxGeometry(size, size, size), said = new Map(), let_go = [];
  const supply = (mesh, name) => { const output = box(.1); output.addEventListener('dispose', () => let_go.push(name)); said.set(mesh.uuid, { source: mesh.geometry, output, owned: false, applied: new Set(), key: name, frames: [freed, gone], arrays: [] }); return output; };
  // Three that are meshed, and one that the page itself bends.
  const [shape, gone, freed, bent] = [box(1), box(1), box(1), box(1)].map(geometry => new THREE.Mesh(geometry)), cage = lattice(); cage.userData.lattice.offsets = translationOffsets(.1, 0, 0);
  const objects = [shape, gone, freed, bent, cage]; reparent([cage], bent, objects); const system = createModifiers(objects, () => {}, () => undefined, mesh => said.has(mesh.uuid) ? said.get(mesh.uuid) : undefined);
  const made = supply(shape, 'shape'), others = [supply(gone, 'gone'), supply(freed, 'freed')]; system.update(); assert.deepEqual([shape, gone, freed].map(({ geometry }) => geometry), [made, ...others]); assert.notEqual(sourceGeometry(bent), bent.geometry);
  // The first has another import now, the second is no more, and the third is no shape any longer. The mesher lets go of all.
  const anew = (mesh, geometry) => { const now = new THREE.Mesh(geometry); now.uuid = mesh.uuid; now.userData = mesh.userData; return now; }, imports = [box(2), sourceGeometry(freed), sourceGeometry(bent)], [now, free, again] = [shape, freed, bent].map((mesh, i) => anew(mesh, imports[i]));
  objects.splice(0, 4, now, free, again); for (const geometry of [made, ...others]) retireGeometry(geometry); said.set(now.uuid, null); said.delete(gone.uuid); said.delete(freed.uuid);
  system.renew(); assert.equal(now.geometry, made); assert.equal(sourceGeometry(now), imports[0], 'its own import, which is what is saved'); assert.deepEqual(system.frames(now), [free], 'and what it follows, as far as that is there'); assert.equal(again.geometry, imports[2], 'the page makes this one at once'); assert.deepEqual(let_go, []);
  system.update(); assert.equal(now.geometry, made); assert.equal(free.geometry, imports[1]); assert.notEqual(again.geometry, imports[2]); assert.deepEqual(let_go.sort(), ['freed', 'gone']);
  const next = supply(now, 'next'); system.update(); assert.equal(now.geometry, next); assert.equal(sourceGeometry(now), imports[0]); assert.deepEqual(let_go, ['freed', 'gone', 'shape']); system.dispose();
});

test('nested symmetry is descendant-only, reacts to transforms and source edits, and exports evaluated geometry', () => {
  const parent = symmetry(), inner = symmetry(), a = new THREE.Mesh(new THREE.BoxGeometry()), b = new THREE.Mesh(new THREE.BoxGeometry());
  const objects = [parent, inner, a, b], system = createModifiers(objects);
  a.position.x = .25; reparent([inner], parent, objects); reparent([a], inner, objects);
  const original = a.geometry; system.update();
  assert.notEqual(a.geometry, original); const evaluated = a.geometry;
  assert.equal(b.geometry.getAttribute('position').count, 24, 'unrelated sibling remains untouched');
  parent.rotation.z = .5; system.update(); assert.notEqual(a.geometry, evaluated);
  const edited = new THREE.BoxGeometry(2, 1, 1); a.geometry = edited; system.update(); assert.equal(sourceGeometry(a), edited);
  const output = exportSTL([a]); assert.equal(output.getUint32(80, true), a.geometry.getAttribute('position').count / 3);
  reparent([a], null, objects); system.update(); assert.equal(a.geometry, edited);
});
