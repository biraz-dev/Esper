import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A plain shape's own surface in triangles (plainSurface in src/sdf-primitives.ts), by which a Slice is told where a bent form's
// clay lies: every corner on it, no side longer than asked, and no place of it that they miss, however thin the shape is. What
// comes of it on the page is in cut-bent-groups.test.mjs.
//
// (Wrong versions seen to fail here: a side as long as it comes; an end left out, or the two flat sides of a Sweep, or the round
// ends of a ring's; a cone's Bevel left out, which makes its point a ball and the cone wider; a rim's rounding begun square to
// the axis; half of a ball; an outline's curves drawn straight, or its last side left out.)

const { plainSurface, primitiveBounds, primitiveEvaluator } = await load('sdf-primitives');

const none = [0, 0], corner = (x, z) => ({ position: [x, z], in: none, out: none });
const wall = thick => [[-2, -2], [2, -2], [2, -2 + thick], [-2 + thick, -2 + thick], [-2 + thick, 2], [-2, 2]].map(([x, z]) => corner(x, z));
const leaf = { position: [1.4, 0], in: [0, -.8], out: [0, .8] }, leaves = [leaf, corner(0, .9), { position: [-1.4, 0], in: [0, .8], out: [0, -.8] }, corner(0, -.9)];
const SHAPES = {
  'a ball': ['sdf-sphere', { radius: 1 }], 'a ring': ['sdf-torus', { majorRadius: 1, tubeRadius: .3 }], 'a hoop of wire': ['sdf-torus', { majorRadius: 2, tubeRadius: .03 }], 'part of a ring': ['sdf-torus', { majorRadius: 1, tubeRadius: .3, sweep: 220 }],
  'a box': ['sdf-cube', { width: 1, height: 2, depth: 1.5 }], 'a tile': ['sdf-cube', { width: 4, height: 4, depth: .03 }], 'an L of wall': ['sdf-polygon', { height: 3, contour: wall(.05) }], 'a curved outline': ['sdf-polygon', { height: .6, contour: leaves }],
  'a cylinder': ['sdf-cylinder', { bottomRadius: .8, topRadius: .8, height: 2 }], 'a disc': ['sdf-cylinder', { bottomRadius: 2, topRadius: 2, height: .03 }], 'a rod': ['sdf-cylinder', { bottomRadius: .03, topRadius: .03, height: 4 }], 'a wedge of one': ['sdf-cylinder', { bottomRadius: 1, topRadius: .6, height: 1, sweep: 75 }], 'most of one': ['sdf-cylinder', { bottomRadius: 1, topRadius: .6, height: 1, sweep: 290 }],
  'a cone': ['sdf-cone', { bottomRadius: .7, topRadius: 0, height: 2 }], 'a cone on its point': ['sdf-cone', { bottomRadius: 0, topRadius: .9, height: 1 }],
  'a cone, rounded': ['sdf-cone', { bottomRadius: .7, topRadius: 0, height: 2, bevel: .2 }], 'a thin cone, rounded': ['sdf-cone', { bottomRadius: .11, topRadius: 0, height: 1.1, bevel: .05 }], 'a flower pot, rounded': ['sdf-cylinder', { bottomRadius: .6, topRadius: 1, height: 1.2, bevel: .25 }], 'a slice of one': ['sdf-cylinder', { bottomRadius: .6, topRadius: 1, height: 1.2, bevel: .25, sweep: 130 }],
};

test('a plain shape\'s triangles lie on its surface, and leave no place of it out', () => {
  let state = 20270101; const random = () => (state = state * 48271 % 2147483647) / 2147483647; let asked = 0;
  for (const [name, [kind, sdf]] of Object.entries(SHAPES)) {
    const box = primitiveBounds(kind, sdf), size = box.getSize(new THREE.Vector3()), across = size.length(), longest = across / 16, off = primitiveEvaluator(kind, sdf), flat = plainSurface(kind, sdf, longest), triangles = [];
    for (let i = 0; i < flat.length; i += 9) triangles.push(new THREE.Triangle(...[0, 3, 6].map(k => new THREE.Vector3().fromArray(flat, i + k))));
    for (const { a, b, c } of triangles) for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      assert(Math.abs(off(...from.toArray())) < across / 1000, `${name}: a corner at ${from.toArray()} lies ${off(...from.toArray())} off it`); assert(from.distanceTo(to) < longest * (1 + 1e-9), `${name}: a side ${from.distanceTo(to) / longest} times as long as asked`);
    }
    // Places of it: some anywhere, led onto it along its slope.
    const place = new THREE.Vector3(), slope = new THREE.Vector3(), near = new THREE.Vector3(), h = across * 1e-6; let places = 0, worst = 0;
    for (let tries = 0; tries < 3000 && places < 150; tries++) {
      place.set(...['x', 'y', 'z'].map(axis => box.min[axis] + size[axis] * random()));
      for (let step = 0; step < 12; step++) { const { x, y, z } = place; slope.set(off(x + h, y, z) - off(x - h, y, z), off(x, y + h, z) - off(x, y - h, z), off(x, y, z + h) - off(x, y, z - h)).divideScalar(2 * h); if (slope.length() > .5) place.addScaledVector(slope, -off(x, y, z) / slope.lengthSq()); }
      if (Math.abs(off(...place.toArray())) > across * 1e-5) continue;
      places++; let least = Infinity; for (const triangle of triangles) { if (triangle.a.distanceTo(place) > least + longest) continue; least = Math.min(least, triangle.closestPointToPoint(place, near).distanceTo(place)); } worst = Math.max(worst, least);
    }
    assert(places === 150, `${name}: ${places} places`); assert(worst < across / 400, `${name}: a place of it lies ${worst} from the nearest triangle, and it is ${across} across`); asked += places;
  }
  assert.equal(asked, 150 * Object.keys(SHAPES).length);
});
