import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { contourLoops, contourGeometry, contourPolygons, DEFAULT_CONTOUR } = await load('contour');
const { validateContour } = await load('sdf-primitives');
const options = patch => ({ ...DEFAULT_CONTOUR, detail: 200, ...patch });
// Two triangles covering the axis-aligned rectangle [x0, x1] × [y0, y1].
const rect = (x0, y0, x1, y1) => [x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1];
const area = loop => Math.abs(loop.reduce((s, p, i) => { const q = loop[(i + 1) % loop.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const bounds = loop => loop.reduce(([a, b, c, d], [x, y]) => [Math.min(a, x), Math.min(b, y), Math.max(c, x), Math.max(d, y)], [Infinity, Infinity, -Infinity, -Infinity]);

test('a square flattens to a square outline', () => {
  const { shapes, cell } = contourLoops(Float64Array.from(rect(0, 0, 2, 2)), options());
  assert.equal(shapes.length, 1); assert.equal(shapes[0].holes.length, 0);
  const [x0, y0, x1, y1] = bounds(shapes[0].outer);
  for (const [value, expected] of [[x0, 0], [y0, 0], [x1, 2], [y1, 2]]) assert.ok(Math.abs(value - expected) <= cell, `${value} ≈ ${expected}`);
  assert.ok(Math.abs(area(shapes[0].outer) - 4) < 4 * cell * 4);
  assert.ok(shapes[0].outer.length <= 16, 'straight sides simplify to few points');
});

test('overlapping parts merge, separate parts stay islands, and enclosed gaps are holes', () => {
  const merged = contourLoops(Float64Array.from([...rect(0, 0, 2, 1), ...rect(1, 0, 3, 1)]), options());
  assert.equal(merged.shapes.length, 1);
  const islands = contourLoops(Float64Array.from([...rect(0, 0, 1, 1), ...rect(3, 0, 4, 1)]), options());
  assert.equal(islands.shapes.length, 2);
  // A frame: four bars around an empty middle.
  const frame = contourLoops(Float64Array.from([...rect(0, 0, 4, 1), ...rect(0, 3, 4, 4), ...rect(0, 0, 1, 4), ...rect(3, 0, 4, 4)]), options());
  assert.equal(frame.shapes.length, 1); assert.equal(frame.shapes[0].holes.length, 1);
  const [x0, y0, x1, y1] = bounds(frame.shapes[0].holes[0]);
  assert.ok(Math.abs(x0 - 1) <= frame.cell * 1.5 && Math.abs(x1 - 3) <= frame.cell * 1.5 && Math.abs(y0 - 1) <= frame.cell * 1.5 && Math.abs(y1 - 3) <= frame.cell * 1.5);
});

test('a cookie cutter is a band of the wall thickness outside the outline, snug against it', () => {
  const { shapes, cell } = contourLoops(Float64Array.from(rect(0, 0, 4, 4)), options({ mode: 'cutter', wall: .25 }));
  assert.equal(shapes.length, 1); assert.equal(shapes[0].holes.length, 1);
  const [ox0, oy0, ox1, oy1] = bounds(shapes[0].outer), [hx0, hy0, hx1, hy1] = bounds(shapes[0].holes[0]);
  // The inner face is the outline itself; the wall grows outward.
  assert.ok(Math.abs(hx0 - 0) <= cell && Math.abs(hx1 - 4) <= cell && Math.abs(hy0 - 0) <= cell && Math.abs(hy1 - 4) <= cell, `${hx0}, ${hx1}`);
  assert.ok(Math.abs(ox0 + .25) <= cell * 1.5 && Math.abs(ox1 - 4.25) <= cell * 1.5 && Math.abs(oy0 + .25) <= cell * 1.5 && Math.abs(oy1 - 4.25) <= cell * 1.5, `${ox0}, ${ox1}`);
});

test('an offset grows or shrinks the outline', () => {
  const grown = contourLoops(Float64Array.from(rect(0, 0, 2, 2)), options({ offset: .5 }));
  const [x0, , x1] = bounds(grown.shapes[0].outer);
  assert.ok(Math.abs(x0 + .5) <= grown.cell * 1.5 && Math.abs(x1 - 2.5) <= grown.cell * 1.5);
  const shrunk = contourLoops(Float64Array.from(rect(0, 0, 2, 2)), options({ offset: -.5 }));
  const [s0, , s1] = bounds(shrunk.shapes[0].outer);
  assert.ok(Math.abs(s0 - .5) <= shrunk.cell * 1.5 && Math.abs(s1 - 1.5) <= shrunk.cell * 1.5);
});

test('meshes flatten onto the plane and extrude up its normal as a closed solid', () => {
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24));
  sphere.position.set(0, 3, 0);
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 4));
  box.position.set(1.5, 5, 0);
  const geometry = contourGeometry([sphere, box], new THREE.Matrix4(), options({ height: .5 }));
  assert.ok(geometry);
  geometry.computeBoundingBox();
  const b = geometry.boundingBox;
  assert.ok(Math.abs(b.min.y) < 1e-6 && Math.abs(b.max.y - .5) < 1e-6, 'from the plane up by the height');
  assert.ok(Math.abs(b.min.x + 1) < .05 && Math.abs(b.max.x - 2) < .05 && Math.abs(b.min.z + 2) < .05 && Math.abs(b.max.z - 2) < .05,
    `outline spans the projection: ${JSON.stringify(b)}`);
  // Closed: every edge is shared by exactly two triangles (after welding positions).
  const position = geometry.getAttribute('position'), index = geometry.index;
  const key = i => [position.getX(i), position.getY(i), position.getZ(i)].map(v => v.toFixed(5)).join(',');
  const edges = new Map();
  const corners = index ? index.count : position.count;
  for (let t = 0; t < corners; t += 3) for (let c = 0; c < 3; c++) {
    const a = key(index ? index.getX(t + c) : t + c), bKey = key(index ? index.getX(t + (c + 1) % 3) : t + (c + 1) % 3);
    const edge = a < bKey ? `${a}|${bKey}` : `${bKey}|${a}`;
    edges.set(edge, (edges.get(edge) ?? 0) + 1);
  }
  assert.ok([...edges.values()].every(count => count === 2), 'watertight extrusion');
  // A tilted plane: the outline lies in that plane.
  const tilted = new THREE.Matrix4().makeRotationX(Math.PI / 2);
  assert.ok(contourGeometry([box], tilted, options()));
});

// A flat design with the given outline (x, z pairs), lying on the plane.
function slab(outline) {
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, -z)));
  return new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: .5, bevelEnabled: false, curveSegments: 1, steps: 1 }).rotateX(-Math.PI / 2));
}
// A band winding outward from the middle, its turns a little apart.
function spiral(turns, width = .08, gap = .25) {
  const outer = [], inner = [];
  for (let i = 0; i <= turns * 48; i++) {
    const a = i / 48 * 2 * Math.PI, r = .2 + gap * a / (2 * Math.PI);
    outer.push([(r + width) * Math.cos(a), (r + width) * Math.sin(a)]); inner.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return [...outer, ...inner.reverse()];
}
const star = (points, inner = .2, outer = 1.5) => Array.from({ length: points * 2 }, (_, i) => {
  const a = i / (points * 2) * 2 * Math.PI, r = i % 2 ? inner : outer;
  return [r * Math.cos(a), r * Math.sin(a)];
});

test('every outline given as a polygon is a contour a polygon accepts, however intricate the design', () => {
  // Simplified to a polygon's 64 points, these outlines crossed or touched themselves.
  for (const [name, outline] of [['a spiral of 5 turns', spiral(5)], ['a spiral of 8 turns', spiral(8)], ['a star of 70 points', star(70)]]) {
    for (const { contour } of contourPolygons([slab(outline)], new THREE.Matrix4(), 0).polygons) {
      assert.ok(contour.length <= 64, `${name}: ${contour.length} points`);
      assert.doesNotThrow(() => validateContour(contour), `${name}, ${contour.length} points`);
    }
  }
  // The star's body (its thin tips break off as islands) is followed more coarsely: compare with its outline before any coarsening.
  const design = slab(star(70)), position = design.geometry.getAttribute('position'), index = design.geometry.index;
  const projected = Float64Array.from({ length: (index ? index.count : position.count) * 2 }, (_, i) => {
    const corner = index ? index.getX(i >> 1) : i >> 1;
    return i % 2 ? position.getZ(corner) : position.getX(corner);
  });
  const fine = contourLoops(projected, options()).shapes[0].outer, coarse = contourPolygons([design], new THREE.Matrix4(), 0);
  assert.equal(coarse.dropped, 0);
  assert.ok(fine.length > 64 && coarse.polygons[0].contour.length < 64);
  const share = area(coarse.polygons[0].contour.map(point => point.position)) / area(fine);
  assert.ok(Math.abs(share - 1) < .1, `the coarser polygon covers the body: ${share} of its area`);
  // No polygon follows the spiral, and that is said.
  assert.deepEqual(contourPolygons([slab(spiral(5))], new THREE.Matrix4(), 0), { polygons: [], dropped: 1 });
});

test('an outline a polygon can follow is given whole, about its own centre', () => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 4)); box.position.set(30, 5, -10);
  const { polygons, dropped } = contourPolygons([box], new THREE.Matrix4(), .5);
  assert.equal(dropped, 0); assert.equal(polygons.length, 1);
  const [{ centre, contour }] = polygons, cell = 5 / 200;
  assert.ok(Math.abs(centre[0] - 30) <= cell && Math.abs(centre[1] + 10) <= cell, `centre ${centre}`);
  const [x0, y0, x1, y1] = bounds(contour.map(point => point.position));
  for (const [value, expected] of [[x0, -1.5], [x1, 1.5], [y0, -2.5], [y1, 2.5]]) assert.ok(Math.abs(value - expected) <= cell * 1.5, `${value} ≈ ${expected}`);
  assert.doesNotThrow(() => validateContour(contour));
});
