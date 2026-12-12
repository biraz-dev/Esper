import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

const { polygonPoint, polygonPartPosition, togglePolygonPoint, applyPolygonPointUpdates, polygonDisplayPoints } = await load('polygon-points');
const square = () => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(polygonPoint);

test('polygon anchors start linear and right-click curvature creates finite opposite handles without changing the source', () => {
  const points = square(), original = structuredClone(points), curved = togglePolygonPoint(points, 0);
  assert.deepEqual(points, original);
  assert.deepEqual(curved[0].position, points[0].position);
  assert(curved[0].out.every(Number.isFinite));
  assert(Math.hypot(...curved[0].out) > .5);
  assert.deepEqual(curved[0].in, curved[0].out.map(value => -value));
  assert.deepEqual(togglePolygonPoint(curved, 0), original);
});

test('moving a polygon anchor carries relative handles while independently selected handles keep their transformed positions', () => {
  const points = togglePolygonPoint(square(), 0), original = structuredClone(points);
  const moved = applyPolygonPointUpdates(points, [{ index: 0, part: 'position', position: [4, 5] }]);
  assert.deepEqual(moved[0].in, points[0].in); assert.deepEqual(moved[0].out, points[0].out);
  const both = applyPolygonPointUpdates(points, [
    { index: 0, part: 'out', position: [7, 8] },
    { index: 0, part: 'position', position: [4, 5] },
  ]);
  assert.deepEqual(polygonPartPosition(both[0], 'out'), [7, 8]);
  assert.deepEqual(both[0].in, points[0].in); assert.deepEqual(points, original);
});

test('polygon preview closes a linear contour and samples Bézier edges with preserved endpoints', () => {
  const points = square(), line = polygonDisplayPoints(points, true);
  assert.deepEqual(line, [...points.map(point => point.position), points[0].position]);
  const curved = togglePolygonPoint(points, 0), samples = polygonDisplayPoints(curved, true);
  assert.equal(samples.length, 19);
  assert.deepEqual(samples[0], points[0].position);
  assert.deepEqual(samples.at(-1), points[0].position);
  assert(samples.flat().every(Number.isFinite));
  assert.deepEqual(polygonDisplayPoints([], false), []);
  assert.deepEqual(polygonDisplayPoints([polygonPoint([0, 0])], false), [[0, 0]]);
});
