import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// Shapes scaled unevenly (src/sdf-primitives.ts absorbedPrimitive): where the
// scale lies along a shape's own axes and its family holds the scaled shape,
// its field is the true distance, so a wall cut from it is the wall asked all
// over. Before, the field was the shape's own-space distance times its least
// scale: the wall along an axis was the wall asked times that axis's scale
// over the least (twice it on a 2:1 squash).

const { absorbedPrimitive, ellipsoidEvaluator, primitiveBounds, primitiveSizes } = await load('sdf-primitives');
const { meshSDF, sdfFieldAt, sdfSeed } = await load('sdf');
const { volumeFieldAt } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));

const pose = (scale, rotation = [0, 0, 0], position = [0, 0, 0]) =>
  new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation)), new THREE.Vector3(...scale));
function model(kind, parameters, matrix) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  matrix.decompose(object.position, object.quaternion, object.scale); object.updateMatrixWorld(true);
  return object;
}
const fieldOf = object => { const field = sdfFieldAt(wasm, [object], [object]); return point => field(Float32Array.from(point))[0]; };
// A point of the shape's surface and the inward normal there, both given in
// the frame that turns and moves it (sizes already scaled), in the world.
const placed = (matrix, point, normal) => {
  const rigid = pose([1, 1, 1]).extractRotation(matrix).copyPosition(matrix);
  return { point: new THREE.Vector3(...point).applyMatrix4(rigid), normal: new THREE.Vector3(...normal).normalize().transformDirection(rigid) };
};
// The wall is `wall` thick at each of `samples`: just short of it in from
// the surface is still clay, just past it the hollow.
function walled(field, samples, wall, message) {
  for (const { point, normal } of samples) {
    const at = depth => field(point.clone().addScaledVector(normal, depth).toArray());
    assert(at(wall * .97) < 0 && at(wall * 1.03) > 0, `${message}: at ${point.toArray().map(v => v.toFixed(2))} the wall is not ${wall} (${at(wall * .97).toFixed(4)}, ${at(wall * 1.03).toFixed(4)})`);
    assert(at(-.01) > 0 && at(.01) < 0, `${message}: the surface has moved`);
  }
}
// The true distance to an ellipsoid from a point outside it: bisection on its nearest point's multiplier.
function outside(p, e) {
  const y = p.map(Math.abs), f = t => y.reduce((sum, v, i) => sum + (e[i] * v / (t + e[i] * e[i])) ** 2, 0) - 1;
  let a = 0, b = y.reduce((sum, v, i) => sum + e[i] * v, 1);
  for (let i = 0; i < 200; i++) { const middle = (a + b) / 2; if (f(middle) > 0) a = middle; else b = middle; }
  return Math.hypot(...y.map((v, i) => v - e[i] * e[i] * v / (a + e[i] * e[i])));
}
let seed = 9;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;

const turned = [.4, .7, .2], moved = [.3, -.2, .5];
// Points of an ellipsoid's surface with their inward normals, in its own frame.
const ellipsoidSamples = ([a, b, c], matrix) => Array.from({ length: 60 }, (_, i) => {
  const theta = Math.acos(1 - 2 * (i + .5) / 60), phi = i * 2.399963, d = [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)];
  return placed(matrix, [a * d[0], b * d[1], c * d[2]], [-d[0] / a, -d[1] / b, -d[2] / c]);
});

test('the distance to an ellipsoid is true outside it, never over, and exact along its axes', () => {
  for (const e of [[1.5, .75, 1], [1, 1.2, 1], [1, 1, .4], [3, .3, 1], [1, 40, 7]]) {
    const distance = ellipsoidEvaluator(...e);
    for (let i = 0; i < 4000; i++) {
      const p = e.map(axis => (random() * 2 - 1) * axis * 2);
      const value = distance(...p);
      assert(Number.isFinite(value));
      if (p.reduce((sum, v, k) => sum + (v / e[k]) ** 2, 0) <= 1) { assert(value <= 0 && value >= -Math.min(...e) - 1e-12); continue; }
      const truth = outside(p, e);
      assert(value <= truth * (1 + 1e-9) + 1e-12 && value >= truth * (1 - 1e-3) - 1e-12, `${e} at ${p}: ${value} against ${truth}`);
    }
  }
  const distance = ellipsoidEvaluator(1.5, .75, 1);
  assert.equal(distance(0, 0, 0), -.75);
  assert(Math.abs(distance(0, .5, 0) + .25) < 1e-12 && Math.abs(distance(0, 2, 0) - 1.25) < 1e-12 && Math.abs(distance(4, 0, 0) - 2.5) < 1e-9 && Math.abs(distance(0, 0, -.9) + .1) < 1e-9);
  assert(Math.abs(ellipsoidEvaluator(2, 2, 2)(.3, .4, 1.2) + .7) < 1e-12, 'a ball');
  for (const p of [[1e9, 3, 2], [0, 0, 1e-30], [1.5, 0, 0], [1e-200, 0, 0]]) assert(Number.isFinite(distance(...p)));
});

test('a shape takes the scale into its sizes only where it stays one of its kind', () => {
  const absorbed = (kind, parameters, matrix) => absorbedPrimitive(`sdf-${kind}`, parameters, matrix);
  const ball = absorbed('sphere', { radius: 2 }, pose([1.5, .75, 1], turned, moved));
  assert.deepEqual(ball.parameters.axes.map(v => +v.toFixed(12)), [3, 1.5, 2]);
  // Its frame only turns and moves, and puts the shape where its matrix did.
  const e = ball.matrix.elements, columns = [0, 4, 8].map(i => new THREE.Vector3(e[i], e[i + 1], e[i + 2]));
  for (const column of columns) assert(Math.abs(column.length() - 1) < 1e-12);
  assert.deepEqual([e[12], e[13], e[14]], moved);
  const corner = new THREE.Vector3(3, 0, 0).applyMatrix4(ball.matrix), same = new THREE.Vector3(2, 0, 0).applyMatrix4(pose([1.5, .75, 1], turned, moved));
  assert(corner.distanceTo(same) < 1e-12);
  assert.deepEqual(primitiveBounds('sdf-sphere', ball.parameters).max.toArray().map(v => +v.toFixed(12)), [3, 1.5, 2]);
  // What its record carries: the greatest semi-axis, the three, and the mark in the bevel's place.
  assert.deepEqual(primitiveSizes('sdf-sphere', ball.parameters).map(v => +v.toFixed(12)).filter((_, i) => i < 4 || i === 8), [3, 3, 1.5, 2, 1]);
  assert.equal(primitiveSizes('sdf-sphere', { radius: 2, bevel: .3 })[8], 0, 'a plain ball never carries the mark');

  const cube = absorbed('cube', { width: 2, height: 1, depth: 4 }, pose([1, 2, .5])).parameters;
  assert.deepEqual([cube.width, cube.height, cube.depth], [2, 2, 2]);
  const cylinder = absorbed('cylinder', { bottomRadius: 1, topRadius: .5, height: 2 }, pose([1.5, 2, 1.5])).parameters;
  assert.deepEqual([cylinder.bottomRadius, cylinder.topRadius, cylinder.height], [1.5, .75, 4]);
  const cone = absorbed('cone', {}, pose([2, .5, 2])).parameters;
  assert.deepEqual([cone.bottomRadius, cone.topRadius, cone.height], [1.5, 0, 1]);
  const polygon = absorbed('polygon', { height: 1 }, pose([2, 3, .5])).parameters;
  assert.deepEqual(polygon.contour[2].position, [2, .5]); assert.equal(polygon.height, 3);
  // Mirrored along an axis: still a turn and a move, with a reflection.
  assert(absorbed('sphere', {}, pose([-1.5, .75, 1])));

  // Kept in its own space: scaled alike (today's values, to the bit), sheared, and the families that do not hold the scaled shape.
  assert.equal(absorbed('sphere', {}, pose([2, 2, 2], turned)), null);
  assert.equal(absorbed('sphere', {}, pose([2, 2, 2 * (1 + 1e-9)])), null);
  assert.equal(absorbed('cube', {}, new THREE.Matrix4().makeScale(2, 1, 1).multiply(pose([1, 1, 1], [0, 0, .5]))), null, 'a turned child of a parent scaled unevenly');
  assert.equal(absorbed('cube', { bevel: .1 }, pose([1, 2, 1])), null);
  assert.equal(absorbed('cylinder', { bevel: .1 }, pose([1, 2, 1])), null);
  assert.equal(absorbed('cylinder', {}, pose([1.5, 1, .75])), null, 'squashed across');
  assert.equal(absorbed('torus', {}, pose([1, 2, 1])), null);
  assert.equal(absorbed('polygon', { bevel: .1 }, pose([1, 2, 1])), null);
  assert.equal(absorbed('sphere', { radius: 900 }, pose([2, 1, 1])), null, 'sizes the records do not take');
  assert.equal(absorbed('cube', { height: .01 }, pose([1, .05, 1])), null);
});

test('a ball scaled unevenly is as far away as its ellipsoid is, and its wall is the wall asked all over', () => {
  const axes = [1.5, .75, 1], matrix = pose(axes, turned, moved), field = fieldOf(model('sphere', {}, matrix)), inverse = pose([1, 1, 1], turned, moved).invert();
  for (let i = 0; i < 2000; i++) {
    const own = axes.map(axis => (random() * 2 - 1) * axis * 2);
    if (own.reduce((sum, v, k) => sum + (v / axes[k]) ** 2, 0) <= 1) continue;
    const truth = outside(own, axes), value = field(new THREE.Vector3(...own).applyMatrix4(inverse.clone().invert()).toArray());
    assert(Math.abs(value - truth) <= 1e-3 * truth + 1e-5, `${own}: ${value} against ${truth}`);
  }
  for (const wall of [.05, .1, .2]) walled(fieldOf(model('sphere', { wall }, matrix)), ellipsoidSamples(axes, matrix), wall, `a ball 1.5 × 0.75 × 1, wall ${wall}`);
  // The pot body: a ball a fifth taller than wide.
  const pot = pose([1, 1.2, 1]);
  walled(fieldOf(model('sphere', { wall: .08 }, pot)), ellipsoidSamples([1, 1.2, 1], pot), .08, 'a ball 1 × 1.2 × 1');
  // Mirrored, the same.
  const mirrored = pose([-1.5, .75, 1]);
  walled(fieldOf(model('sphere', { wall: .1 }, mirrored)), ellipsoidSamples(axes, mirrored), .1, 'a mirrored ball');
});

test('a cube, a cylinder and a cone stretched along their axes have the wall asked on every face', () => {
  const wall = .1;
  // A cube 1 × 1 × 1 scaled 1 × 2 × 0.6: its faces at 0.5, 1 and 0.3.
  const box = pose([1, 2, .6], turned, moved), half = [.5, 1, .3];
  const faces = [0, 1, 2].flatMap(axis => [-1, 1].flatMap(side => [[0, 0], [.2, -.3], [-.4, .1]].map(([u, v]) => {
    const point = [u * half[(axis + 1) % 3], v * half[(axis + 2) % 3], 0], at = [0, 0, 0], normal = [0, 0, 0];
    at[axis] = side * half[axis]; at[(axis + 1) % 3] = point[0]; at[(axis + 2) % 3] = point[1]; normal[axis] = -side;
    return placed(box, at, normal);
  })));
  walled(fieldOf(model('cube', { width: 1, height: 1, depth: 1, wall }, box)), faces, wall, 'a cube 1 × 2 × 0.6');
  // A cylinder of radius 0.75 and height 2 scaled 1 × 2 × 1: its caps at ±2, where the wall was twice the wall asked.
  const tall = pose([1, 2, 1], turned, moved);
  const caps = [[0, 2, 0], [.3, 2, -.2], [0, -2, 0], [-.4, -2, .1]].map(point => placed(tall, point, [0, -Math.sign(point[1]), 0]));
  const side = [[.75, 0, 0], [0, 1.2, .75], [-.75, -1.5, 0]].map(point => placed(tall, point, [-point[0], 0, -point[2]]));
  walled(fieldOf(model('cylinder', { wall }, tall)), [...caps, ...side], wall, 'a cylinder 1 × 2 × 1');
  // A cone flattened and widened: its base.
  const flat = pose([1.4, .5, 1.4], turned, moved);
  walled(fieldOf(model('cone', { wall: .05 }, flat)), [[0, -.5, 0], [.4, -.5, .3]].map(point => placed(flat, point, [0, 1, 0])), .05, 'a cone 1.4 × 0.5 × 1.4');
});

test('a ball scaled unevenly meshes onto its own surface, in its own space', () => {
  const object = model('sphere', {}, pose([1.5, .75, 1], turned, moved));
  const surfaces = meshSDF(wasm, [object], { resolution: 2, decimation: 0 }), geometry = surfaces.get(object);
  try {
    // Its geometry is the object's own (drawn through its matrix): a unit ball's.
    const position = geometry.getAttribute('position');
    assert(position.count > 500);
    let worst = 0;
    for (let i = 0; i < position.count; i++) worst = Math.max(worst, Math.abs(Math.hypot(position.getX(i), position.getY(i), position.getZ(i)) - 1));
    assert(worst < .02, `vertices up to ${worst} off the unit ball`);
  } finally { surfaces.forEach(surface => surface.dispose()); object.material.dispose(); }
  // Mirrored as well: its triangles still wind outward in its own space, as its normals point.
  const mirrored = model('sphere', {}, pose([-1.5, .75, 1], turned, moved));
  const mirroredSurfaces = meshSDF(wasm, [mirrored], { resolution: 1, decimation: 0 }), own = mirroredSurfaces.get(mirrored);
  try {
    const position = own.getAttribute('position'), normal = own.getAttribute('normal'), index = own.getIndex();
    const corner = (triangle, k) => index ? index.getX(triangle * 3 + k) : triangle * 3 + k, triangles = (index ? index.count : position.count) / 3;
    let outward = 0;
    for (let triangle = 0; triangle < triangles; triangle++) {
      const [a, b, c] = [0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, corner(triangle, k)));
      const face = b.clone().sub(a).cross(c.clone().sub(a)), centre = a.clone().add(b).add(c);
      if (face.dot(centre) > 0 && face.dot(new THREE.Vector3().fromBufferAttribute(normal, corner(triangle, 0))) > 0) outward++;
    }
    assert(triangles > 200 && outward === triangles, `${outward} of ${triangles} triangles wind outward`);
  } finally { mirroredSurfaces.forEach(surface => surface.dispose()); mirrored.material.dispose(); }
});

test('the grid kernel takes the same shapes: beside a converted mesh the wall is the wall asked too', () => {
  // A converted box that overlaps the ball's far end puts the group on the
  // kernel's path (rust/src/field.rs); the samples are at its near end.
  const positions = boxTriangles(.4, .4, .4), voxel = .05, settings = { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 1024 };
  const grid = nano.convert(positions, settings, true);
  const volume = { id: 'box', kind: 'sdf-volume', matrix: new THREE.Matrix4().setPosition(1.5, 0, 0).toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: 'squashed-box', positions, grid }, fields: [], settings } };
  const axes = [1.5, .75, 1], matrix = pose(axes), wall = .1;
  // (A wall of its own reaches the worker as a shell about the shape alone: sdf-scope.ts.)
  const ball = { id: 'ball', kind: 'sdf-sphere', matrix: matrix.toArray(), parameters: { blend: 0, operation: 'union' }, groups: ['own'], shells: [{ id: 'own', wall }] };
  const job = { objects: [volume, ball], settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export' };
  const field = point => volumeFieldAt(wasm, nano, job, Float32Array.from(point), 1)[0];
  walled(field, ellipsoidSamples(axes, matrix).filter(sample => sample.point.x < .5), wall, 'a ball beside a converted mesh');
  // And the kernel's value is the mesher's.
  const alone = fieldOf(model('sphere', { wall }, matrix));
  for (const point of [[-1.2, .1, .2], [-.3, .6, .1], [0, 0, .85], [-1.7, .3, 0]]) assert(Math.abs(field(point) - alone(point)) < 2e-5, `${point}: ${field(point)} against ${alone(point)}`);
});
