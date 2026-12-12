import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Matrix4, OrthographicCamera, PerspectiveCamera, Vector2, Vector3 } from 'three';
import { load } from './load-typescript.mjs';

const { screenCutBox, snapScreenLine } = await load('screen-cut');
const viewport = { width: 800, height: 600 };
const bounds = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
for (const orthographic of [false, true]) {
  test(`screen line builds a reversible half-space box in ${orthographic ? 'orthographic' : 'perspective'} view`, () => {
    const camera = orthographic ? new OrthographicCamera(-4, 4, 3, -3, .01, 100) : new PerspectiveCamera(45, 4 / 3, .01, 100);
    camera.position.set(0, 0, 8); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    const start = new Vector2(400, 100), end = new Vector2(400, 500);
    const forward = screenCutBox(camera, start, end, viewport, bounds), reverse = screenCutBox(camera, end, start, viewport, bounds);
    assert(forward && reverse);
    assert(Math.abs(forward.plane.distanceToPoint(new Vector3())) < 1e-10);
    assert(forward.plane.distanceToPoint(new Vector3(1, 0, 0)) > .99);
    assert(reverse.plane.distanceToPoint(new Vector3(1, 0, 0)) < -.99);
    const inverse = new Matrix4().compose(forward.position, forward.orientation, new Vector3().setScalar(forward.size)).invert();
    const cube = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
    for (const y of [-1, 1]) for (const z of [-1, 1]) {
      assert(cube.containsPoint(new Vector3(.99, y, z).applyMatrix4(inverse)), 'The whole removed half must fit inside the cutter.');
      assert(!cube.containsPoint(new Vector3(-.01, y, z).applyMatrix4(inverse)), 'The retained half must remain outside.');
    }
  });
}
test('an oblique perspective line follows the projected stroke at every camera depth', () => {
  const camera = new PerspectiveCamera(45, 4 / 3, .01, 1000);
  camera.position.set(4, 3, 6); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const start = new Vector2(190, 120), end = new Vector2(650, 430);
  const result = screenCutBox(camera, start, end, viewport, bounds); assert(result);
  for (const fraction of [0, .25, .75, 1]) for (const depth of [-.5, 0, .9]) {
    const p = start.clone().lerp(end, fraction);
    const world = new Vector3(p.x / 400 - 1, 1 - p.y / 300, depth).unproject(camera);
    assert(Math.abs(result.plane.distanceToPoint(world)) < 1e-9);
  }
});
test('short strokes and empty scenes do not create a cutter', () => {
  const camera = new PerspectiveCamera();
  assert.equal(screenCutBox(camera, new Vector2(), new Vector2(1, 1), viewport, bounds), null);
  assert.equal(screenCutBox(camera, new Vector2(), new Vector2(100, 100), viewport, new Box3()), null);
});
test('a line beside a distant model covers its entire removed side', () => {
  const camera = new OrthographicCamera(-4, 4, 3, -3, .01, 100);
  camera.position.set(0, 0, 8); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const distant = bounds.clone().translate(new Vector3(40, 0, 0));
  const result = screenCutBox(camera, new Vector2(400, 100), new Vector2(400, 500), viewport, distant); assert(result);
  const inverse = new Matrix4().compose(result.position, result.orientation, new Vector3().setScalar(result.size)).invert();
  const cube = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  for (const x of [39, 41]) for (const y of [-1, 1]) for (const z of [-1, 1]) assert(cube.containsPoint(new Vector3(x, y, z).applyMatrix4(inverse)));
});

test('Shift snaps a line to the nearest 45 degrees, as far along it as the pointer reaches', () => {
  const start = new Vector2(100, 200), snap = (dx, dy) => snapScreenLine(start, new Vector2(100 + dx, 200 + dy)).sub(start).toArray();
  assert.deepEqual(snap(300, 40), [300, 0], 'nearly level: level, exactly');
  assert.deepEqual(snap(-15, 250), [0, 250], 'nearly vertical: vertical, exactly');
  const [x, y] = snap(200, 160), diagonal = (200 + 160) * Math.SQRT1_2 * Math.SQRT1_2;
  assert(Math.abs(x - diagonal) < 1e-9 && Math.abs(y - diagonal) < 1e-9, 'near the diagonal: on it');
  const [u, v] = snap(-120, -130);
  assert(Math.abs(u - v) < 1e-9 && u < 0, 'up and to the left: the other diagonal direction');
  assert.deepEqual(snap(0, 0), [0, 0], 'no length yet');
  // Every result lies on one of the eight directions.
  for (let i = 0; i < 200; i++) {
    const angle = i * .0731, [a, b] = snap(Math.cos(angle) * 90, Math.sin(angle) * 90);
    const along = Math.atan2(b, a) / (Math.PI / 4);
    assert(Math.abs(along - Math.round(along)) < 1e-9, `angle ${angle}`);
  }
});
