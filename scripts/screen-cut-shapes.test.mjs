import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A circle or a polygon drawn on the screen cuts with a solid carried along
// the line of sight (src/screen-cut.ts): seen from where it was drawn, the
// solid's outline is the shape drawn.
const { screenCutCylinder, screenCutPolygon, cutSolidReaches } = await load('screen-cut');
const viewport = { width: 900, height: 600 };
const bounds = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
const orthographic = (position = new THREE.Vector3(0, 0, 10)) => {
  const camera = new THREE.OrthographicCamera(-3, 3, 2, -2, .1, 100);
  camera.position.copy(position); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  return camera;
};
const perspective = () => {
  const camera = new THREE.PerspectiveCamera(40, 1.5, .1, 100);
  camera.position.set(3, 2, 6); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  return camera;
};
const screen = (camera, point) => { const p = point.clone().project(camera); return new THREE.Vector2((p.x + 1) / 2 * viewport.width, (1 - p.y) / 2 * viewport.height); };
const matrix = cut => new THREE.Matrix4().compose(cut.position, cut.orientation, new THREE.Vector3().setScalar(cut.scale));
// Points of the cutter's rim at its near end (-1) or far end (1), in the world.
const rim = (cut, end) => Array.from({ length: 12 }, (_, i) => {
  const angle = i / 12 * Math.PI * 2, radius = end < 0 ? cut.sdf.bottomRadius : cut.sdf.topRadius;
  return new THREE.Vector3(radius * Math.cos(angle), end * cut.sdf.height / 2, radius * Math.sin(angle)).applyMatrix4(matrix(cut));
});

test('a circle drawn in an orthographic view is a cylinder along the line of sight: its outline the circle, right through what is cut', () => {
  const camera = orthographic(), centre = new THREE.Vector2(500, 260), cut = screenCutCylinder(camera, centre, 60, viewport, bounds);
  assert.equal(cut.kind, 'sdf-cylinder'); assert.equal(cut.sdf.bottomRadius, cut.sdf.topRadius, 'no taper without perspective');
  // 6 units across 900 pixels: 60 pixels are 0.4 units.
  assert.ok(Math.abs(cut.sdf.topRadius * cut.scale - .4) < 1e-9);
  const along = new THREE.Vector3(0, 1, 0).applyQuaternion(cut.orientation);
  assert.ok(along.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-9, 'its axis the line of sight, away from the eye');
  for (const end of [-1, 1]) for (const point of rim(cut, end)) assert.ok(Math.abs(screen(camera, point).distanceTo(centre) - 60) < 1e-6, 'the circle, at both ends');
  assert.ok(cut.sdf.height * cut.scale >= 2 * bounds.getSize(new THREE.Vector3()).length(), 'longer than what it cuts, twice over');
  assert.ok(Math.abs(cut.position.z) < 1e-9, 'about the middle of what is cut');
  assert.equal(screenCutCylinder(camera, centre, 3, viewport, bounds), null, 'too small to mean a circle');
  assert.equal(screenCutCylinder(camera, centre, 60, viewport, new THREE.Box3()), null, 'nothing to cut');
});

test('in a perspective view the cylinder widens with the sight lines, so the cut is the circle at every depth, and it stops short of the eye', () => {
  const camera = perspective(), centre = new THREE.Vector2(380, 330), cut = screenCutCylinder(camera, centre, 50, viewport, bounds);
  assert.ok(cut.sdf.topRadius > cut.sdf.bottomRadius, 'wider away from the eye');
  for (const end of [-1, 1]) for (const point of rim(cut, end)) {
    assert.ok(Math.abs(screen(camera, point).distanceTo(centre) - 50) < 2.5, `the circle within a few pixels at the ${end < 0 ? 'near' : 'far'} end`);
    assert.ok(point.clone().sub(camera.position).dot(camera.getWorldDirection(new THREE.Vector3())) > 0, 'before the eye');
  }
  assert.ok(cut.sdf.height <= 1000 && cut.sdf.bottomRadius <= 1 && cut.sdf.topRadius <= 1, 'within a primitive\'s own limits');
});

test('a polygon drawn is a prism through its outline: the points drawn, seen again; one that crosses itself is refused', () => {
  const camera = orthographic(new THREE.Vector3(6, 4, 8)), points = [[300, 200], [520, 180], [600, 330], [450, 300], [330, 420]].map(([x, y]) => new THREE.Vector2(x, y));
  const cut = screenCutPolygon(camera, points, viewport, bounds);
  assert.equal(cut.kind, 'sdf-polygon'); assert.equal(cut.sdf.contour.length, 5);
  assert.ok(Math.max(...cut.sdf.contour.flatMap(point => point.position.map(Math.abs))) <= 1 + 1e-12, 'its outline within a unit, sized by its scale');
  for (const end of [-1, 1]) cut.sdf.contour.forEach((point, i) => {
    const world = new THREE.Vector3(point.position[0], end * cut.sdf.height / 2, point.position[1]).applyMatrix4(matrix(cut));
    assert.ok(screen(camera, world).distanceTo(points[i]) < 1e-6, `point ${i}, at both ends`);
  });
  // In perspective: the outline where it passes the middle of what is cut.
  const eye = perspective(), near = screenCutPolygon(eye, points, viewport, bounds);
  near.sdf.contour.forEach((point, i) => {
    const world = new THREE.Vector3(point.position[0], 0, point.position[1]).applyMatrix4(matrix(near));
    // (Its middle is not at the middle of its length there: the near end stops short of the eye.)
    const along = new THREE.Vector3(0, 1, 0).applyQuaternion(near.orientation);
    const centre = bounds.getCenter(new THREE.Vector3()), forward = eye.getWorldDirection(new THREE.Vector3());
    world.addScaledVector(along, centre.clone().sub(world).dot(forward) / along.dot(forward));
    assert.ok(screen(eye, world).distanceTo(points[i]) < 1e-6, `point ${i} on the plane through the middle`);
  });
  assert.throws(() => screenCutPolygon(camera, [[300, 200], [600, 400], [600, 200], [300, 400]].map(([x, y]) => new THREE.Vector2(x, y)), viewport, bounds), /crosses itself/);
  assert.equal(screenCutPolygon(camera, points.slice(0, 2), viewport, bounds), null, 'two points are no polygon');
});

test('a cutter reaches what its axis passes through, within its width and its length', () => {
  const camera = orthographic(), cut = screenCutCylinder(camera, new THREE.Vector2(450, 300), 60, viewport, bounds);   // down the Z axis, 0.4 wide
  const box = (x, y, z, half = .25) => new THREE.Box3(new THREE.Vector3(x - half, y - half, z - half), new THREE.Vector3(x + half, y + half, z + half));
  assert.equal(cutSolidReaches(cut, box(0, 0, 0)), true); assert.equal(cutSolidReaches(cut, box(.5, 0, -3)), true, 'its side within the radius');
  assert.equal(cutSolidReaches(cut, box(1.5, 0, 0)), false, 'beside it'); assert.equal(cutSolidReaches(cut, box(.6, .6, 0)), false, 'past its round corner');
  assert.equal(cutSolidReaches(cut, box(0, 0, 40)), false, 'beyond its length'); assert.equal(cutSolidReaches(cut, new THREE.Box3()), false);
  const prism = screenCutPolygon(camera, [[400, 250], [500, 250], [500, 350], [400, 350]].map(([x, y]) => new THREE.Vector2(x, y)), viewport, bounds);
  assert.equal(cutSolidReaches(prism, box(0, 0, .5)), true); assert.equal(cutSolidReaches(prism, box(1, 1, 0)), false);
});

test('a small circle or polygon drawn close up on a large form still cuts right through it: its length is kept by its scale, not cut short', () => {
  // A 300 mm form, the view zoomed in to 30 mm of it: a 4 pixel circle is a 0.4 mm hole.
  const large = new THREE.Box3(new THREE.Vector3(-150, -150, -150), new THREE.Vector3(150, 150, 150));
  const camera = new THREE.OrthographicCamera(-22.5, 22.5, 15, -15, .1, 2000);
  camera.position.set(0, 0, 600); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const drawn = [[440, 290], [460, 290], [460, 310], [440, 310]];
  const circle = screenCutCylinder(camera, new THREE.Vector2(450, 300), 4, viewport, large);
  const square = screenCutPolygon(camera, drawn.map(([x, y]) => new THREE.Vector2(x, y)), viewport, large);
  for (const cut of [circle, square]) {
    assert.ok(cut.sdf.height <= 1000, 'within a primitive\'s own limits');
    for (const end of [-1, 1]) assert.ok(Math.abs(cut.position.z + end * cut.sdf.height * cut.scale / 2) >= 150,
      `${cut.kind}: its ${end < 0 ? 'near' : 'far'} end beyond the form (length ${(cut.sdf.height * cut.scale).toFixed(1)} through 300)`);
  }
  // Still the circle drawn: 30 mm over 600 pixels, so 4 pixels are 0.2 mm.
  assert.ok(Math.abs(circle.sdf.topRadius * circle.scale - .2) < 1e-9 && circle.sdf.topRadius === circle.sdf.bottomRadius);
  square.sdf.contour.forEach((point, i) => {
    const world = new THREE.Vector3(point.position[0], 0, point.position[1]).applyMatrix4(matrix(square));
    assert.ok(screen(camera, world).distanceTo(new THREE.Vector2(...drawn[i])) < 1e-6, `corner ${i} where it was drawn`);
  });
});
