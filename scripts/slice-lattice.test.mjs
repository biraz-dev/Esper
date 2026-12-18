import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { load } from './load-typescript.mjs';
import { page, sphere } from './slice-kit.mjs';
import { exportedSTL, enlarged } from './slice-export-kit.mjs';
import { rng, seeded } from './slice-search-kit.mjs';

// A form sliced and left in place is exported as the form it was. The mesher samples a form on a lattice whose box is
// the shapes' boxes grown by the largest Blend, for where two shapes blend, and coarsens its step to keep within its
// budget of samples (src/sdf.ts planGroup). A Slice's two pieces counted as two shapes, so a ball of Blend 12 mm, sliced
// in place, was sampled in a box 12 mm larger on every side, on a coarser step than the ball it was (a reviewer's torus:
// 10,984 triangles against 29,288, 13,336.7 mm³ against 13,390.7). The pieces of one Slice never blend with each other,
// so where every shape that adds is such a piece, the box is the form's own, as before the Slice.
//
// Asked here for a ball of Blend 12 mm (about 17 mm across, made 40 times larger, as the search's scenes are) sliced by a
// Line and by a Circle, exported as drawn (as Bake SDF, Mesh Master and the Hollower take it) and as two solids (as the
// Export STL button writes it): every triangle the mesher
// draws farther than 4 mm from the cut is one of the unsliced ball's, each corner within 0.0001 mm, and the unsliced
// ball has no other there; and all but one in a thousand are the ball's to the bit. (Seen when built: 10 of 40,060 and
// 15 of 30,444 differ, by 0.00001 mm in one corner each; on the old lattice every one of them differed.) Only builds
// that leave Esper are asked for so: the view's mesh is unchanged (scripts/slice-apart-outgoing.test.mjs).
// And where a second ball blends into the sliced one, the box keeps its margin: away from the cut, the form is the
// unsliced pair's. (A cure that dropped the margin once any two shapes were pieces apart fails there.)
//
// A converted shape (To SDF) the same way: its pieces in place are sampled as the shape alone is. Alone and cut by
// nothing, a converted shape is sampled in its own frame (turned and moved with it, src/volume.ts rigidVolume), so its
// mesh does not depend on where it stands; its pieces were sampled in the world's frame, in a box grown by the Blend, and
// a turned one came out on a lattice half again as coarse (the reviewer's lone converted shapes of Blend 6 to 12 mm:
// 112,462 to 163,276 triangles against 253,392 to 356,916 unsliced). Asked here for a turned converted ball of Blend
// 12 mm sliced by a Line and by a Circle, as drawn and as two solids, more strictly than of the plain ball above: away
// from the cut every triangle is the unsliced ball's, to the bit (212,303 and 110,389 of them).
const { defaultVolumeSettings } = await load('volume-types');
const SIZE = 40;
const ballSource = (() => {
  const made = new THREE.SphereGeometry(1, 16, 10), source = new THREE.BufferGeometry().setAttribute('position', made.getAttribute('position')).setIndex(made.index);
  const welded = mergeVertices(source, 1e-6); welded.computeVertexNormals(); return welded;
})();
function pot(cut, seed = 1) {
  return seeded(rng(seed), () => {
    const shape = new THREE.Mesh(ballSource, new THREE.MeshBasicMaterial());
    shape.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, sdf: { blend: .3, operation: 'union' }, volume: defaultVolumeSettings(2) };
    shape.name = 'Pot'; shape.scale.setScalar(.6); shape.position.set(.21, .13, -.07); shape.rotation.set(.4, .7, .2); shape.updateMatrixWorld();
    const objects = [shape], tools = page(objects);
    tools.selection.select([shape]);
    if (cut === 'line') tools.cut(tools.pixel(.2, 2), tools.pixel(.35, -2));
    if (cut === 'circle') tools.circle(tools.pixel(.1, .05), 40);
    if (cut) assert.match(tools.reports.at(-1), /is two pieces now/);
    enlarged(objects, SIZE);
    for (const object of objects) if (object.userData.kind === 'sdf-volume') object.userData.sdf.blend *= SIZE;
    return objects;
  });
}
function ball(cut, second = false, seed = 1) {
  return seeded(rng(seed), () => {
    const shape = sphere(.21, 'Ball'); shape.position.set(.21, .13, -.07); shape.userData.sdf.blend = .3; shape.updateMatrixWorld();
    const objects = [shape];
    if (second) { const other = sphere(.15, 'Other'); other.position.set(-.12, .1, -.05); other.userData.sdf.blend = .3; other.updateMatrixWorld(); objects.push(other); }
    const tools = page(objects);
    tools.selection.select([shape]);
    if (cut === 'line') tools.cut(tools.pixel(.2, 2), tools.pixel(.35, -2));
    if (cut === 'circle') tools.circle(tools.pixel(.1, .05), 40);
    if (cut) assert.match(tools.reports.at(-1), /is two pieces now/);
    enlarged(objects, SIZE);
    for (const object of objects) if (object.userData.kind === 'sdf-sphere') object.userData.sdf.blend *= SIZE;
    return objects;
  });
}
// The distance from the cut: the nearest face of a cutter the Slice made (its box, or its cylinder's side).
function fromCut(objects) {
  const cutters = objects.filter(object => object.userData.sdf && object.userData.sdf.operation !== 'union').map(cutter => {
    const inverse = cutter.matrixWorld.clone().invert(), scale = cutter.matrixWorld.getMaxScaleOnAxis(), point = new THREE.Vector3();
    return cutter.userData.kind === 'sdf-cube'
      ? (x, y, z) => { point.set(x, y, z).applyMatrix4(inverse); return Math.abs(Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) - 1) * scale; }
      : (x, y, z) => { point.set(x, y, z).applyMatrix4(inverse); return Math.min(Math.abs(Math.hypot(point.x, point.z) - 1), Math.abs(Math.abs(point.y) - 1)) * scale; };
  });
  return (x, y, z) => Math.min(...cutters.map(distance => distance(x, y, z)));
}
// The triangles whose corners all lie at least `far` mm from the cut, each as its nine numbers.
function awayFromCut(triangles, distance, far) {
  const kept = [];
  for (let at = 0; at < triangles.length; at += 9) {
    let near = false;
    for (let corner = 0; corner < 9; corner += 3) if (distance(triangles[at + corner], triangles[at + corner + 1], triangles[at + corner + 2]) < far) near = true;
    if (!near) kept.push(triangles.subarray(at, at + 9));
  }
  return kept;
}
// The surfaces handed to the writer (before it cleans them) as one list of triangles.
function joined(surfaces) {
  const out = new Float32Array(surfaces.reduce((sum, surface) => sum + surface.triangles.length, 0));
  let at = 0; for (const { triangles } of surfaces) { out.set(triangles, at); at += triangles.length; }
  return out;
}
// How many of `a`'s triangles have no triangle of `b` of their own (each used once) with every number within `within`
// mm, and how many of those have none the same to the bit. (Counts only: two long lists are never handed to assert.)
function unmatched(a, b, within) {
  const cell = 0.05, key = (x, y, z) => `${Math.floor(x / cell)} ${Math.floor(y / cell)} ${Math.floor(z / cell)}`, grid = new Map();
  for (const triangle of b) { const k = key(triangle[0], triangle[1], triangle[2]); grid.set(k, [...grid.get(k) ?? [], triangle]); }
  const used = new Set();
  let missing = 0, inexact = 0;
  for (const triangle of a) {
    let close = null, exact = null;
    for (let i = -1; i <= 1 && !exact; i++) for (let j = -1; j <= 1 && !exact; j++) for (let k = -1; k <= 1 && !exact; k++) {
      for (const other of grid.get(key(triangle[0] + i * cell, triangle[1] + j * cell, triangle[2] + k * cell)) ?? []) {
        if (used.has(other)) continue;
        let apart = 0;
        for (let n = 0; n < 9; n++) apart = Math.max(apart, Math.abs(triangle[n] - other[n]));
        if (apart === 0) { exact = other; break; }
        if (apart <= within && !close) close = other;
      }
    }
    const found = exact ?? close;
    if (!found) missing++; else { used.add(found); if (!exact) inexact++; }
  }
  return { missing, inexact };
}

for (const [cut, second] of [['line', false], ['circle', false], ['line', true], ['circle', true], ['line', 'converted'], ['circle', 'converted']]) {
  const what = second === 'converted' ? 'a turned converted ball of Blend 12 mm' : second ? 'a ball with another blended into it' : 'a ball of Blend 12 mm';
  const made = second === 'converted' ? cut => pot(cut) : cut => ball(cut, second);
  test(`${what}, sliced in place by a ${cut === 'line' ? 'Line' : 'Circle'}, is exported on the lattice it had unsliced`, async () => {
    const before = joined((await exportedSTL(made(null), [], { apart: false, surfaces: true })).surfaces);
    const objects = made(cut), distance = fromCut(objects), whole = awayFromCut(before, distance, 4);
    assert.ok(whole.length > 1000, 'the ball has triangles away from the cut');
    for (const [label, options] of [['as drawn', { apart: false }], ['as two solids', {}]]) {
      const asked = await exportedSTL(objects, [], { ...options, surfaces: true }), written = awayFromCut(joined(asked.surfaces), distance, 4);
      // (With the second ball blended in, the pieces are one form, which the export writes whole: nothing to part.)
      if (label === 'as two solids') assert.equal(asked.told.solids, second === true ? 0 : 2, 'solids');
      const gone = unmatched(whole, written, 1e-4), added = unmatched(written, whole, 1e-4);
      assert.ok(gone.missing === 0 && added.missing === 0, `${label}: away from the cut, the unsliced ball's triangles (${gone.missing} of ${whole.length} missing, ${added.missing} not the ball's)`);
      assert.ok(gone.inexact <= (second === 'converted' ? 0 : whole.length / 1000), `${label}: and nearly all to the bit (${gone.inexact} of ${whole.length} not)`);
    }
  });
}
