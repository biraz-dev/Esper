import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Which shapes are meshed together (sdfGroups): the sweep and union-find in
// src/sdf.ts must group, and order, exactly as the step-by-step merge it
// replaced. That merge is kept here as the reference.
const { sdfGroups, sdfSeed, sdfDistanceScale, normalizeSDF, createSDF } = await load('sdf');
const { absorbedPrimitive, primitiveBounds } = await load('sdf-primitives');

function random(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
}
function scene(seed, count) {
  const next = random(seed), kinds = ['sphere', 'cube', 'cylinder', 'cone', 'torus'];
  return Array.from({ length: count }, (_, i) => {
    const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
    mesh.uuid = `shape-${String(i).padStart(3, '0')}-${Math.floor(next() * 1e6)}`;
    const operation = next() < .15 ? 'subtract' : next() < .05 ? 'intersect' : 'union';
    mesh.userData = { kind: `sdf-${kinds[Math.floor(next() * kinds.length)]}`, parentId: null,
      sdf: { operation, blend: next() < .3 ? 0 : next() * (next() < .1 ? 3 : .6) } };
    mesh.position.set(next() * 12, next() * 12, next() * 12);
    mesh.rotation.set(next() * 6, next() * 6, next() * 6);
    mesh.scale.set(.3 + next() * 2, .3 + next() * 2, .3 + next() * 2);
    mesh.updateMatrixWorld(true);
    return mesh;
  });
}
// The merge as it was: each solid joins every component it touches, in turn.
function reference(meshes) {
  const shapes = meshes.map(mesh => {
    // (Each in the space its distance is taken in: a rigid frame with the scale in
    // its sizes for one scaled unevenly along its own axes, where a blend reaches
    // no farther along its longer ones.)
    const absorbed = absorbedPrimitive(mesh.userData.kind, mesh.userData.sdf, mesh.matrixWorld), frame = absorbed?.matrix ?? mesh.matrixWorld;
    const local = primitiveBounds(mesh.userData.kind, absorbed?.parameters ?? mesh.userData.sdf), inverse = frame.clone().invert();
    const sdf = normalizeSDF(mesh.userData.sdf);
    return { mesh, local, frame, bounds: local.clone().applyMatrix4(frame), blend: sdf.blend, solid: sdf.operation === 'union', scale: absorbed ? 1 : sdfDistanceScale(inverse) };
  }).sort((a, b) => a.mesh.uuid < b.mesh.uuid ? -1 : a.mesh.uuid > b.mesh.uuid ? 1 : 0);
  const grown = (shape, k) => shape.local.clone().expandByScalar(k / shape.scale).applyMatrix4(shape.frame);
  const components = [];
  for (const current of shapes.filter(shape => shape.solid)) {
    let group = [current];
    for (let i = 0; i < components.length; i++) {
      if (!components[i].some(a => group.some(b => {
        const k = Math.max(a.blend, b.blend);
        return grown(a, k).intersectsBox(b.bounds) || grown(b, k).intersectsBox(a.bounds);
      }))) continue;
      group = [...components.splice(i--, 1)[0], ...group];
      i = -1;
    }
    components.push(group);
  }
  const cutters = shapes.filter(shape => !shape.solid).map(shape => shape.mesh.uuid);
  return components.map(group => [...group.map(shape => shape.mesh.uuid).sort(), ...cutters]);
}

test('connected shapes group and order exactly as the step-by-step merge', () => {
  let compared = 0, joined = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const meshes = scene(seed, 6 + seed % 40);
    const actual = sdfGroups(meshes).map(group => group.map(entry => entry.mesh.uuid));
    const expected = reference(meshes);
    assert.deepEqual(actual, expected, `scene ${seed}`);
    compared++; joined += expected.filter(group => group.length > 1).length;
  }
  assert.equal(compared, 300);
  assert(joined > 200, 'the scenes include many touching shapes');
});

test('a drag update keeps its scene-wide facts within the update', () => {
  // Facts are worked out once per update pass: an edit between updates is seen.
  // Six spheres ten units apart.
  const meshes = Array.from({ length: 6 }, (_, i) => {
    const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
    mesh.userData = { kind: 'sdf-sphere', parentId: null, sdf: { operation: 'union', blend: .2 } };
    mesh.position.set(i * 10, 0, 0); mesh.updateMatrixWorld(true);
    return mesh;
  });
  const stub = { run: () => new Promise(() => {}), cancel() {}, drop() {}, dispose() {} };
  const sdf = createSDF(null, meshes, () => {}, stub);
  sdf.update(false);
  const before = sdf.displayGroups.length;
  // Move every shape onto the first: they become one connected group.
  for (const mesh of meshes) { mesh.position.copy(meshes[0].position); mesh.updateMatrixWorld(true); }
  sdf.update(false);
  assert(before > 1, 'apart, the shapes form several groups');
  assert.equal(sdfGroups(meshes).length, 1, 'together, one group');
  assert.equal(sdf.displayGroups.length, 1, 'the next update sees the move: nothing is kept from the last');
  sdf.dispose();
});
