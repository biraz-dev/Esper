import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { circleData, sampleCurve, curveGeometry, curveVertexBudgetExceeded, CURVE_VERTEX_LIMIT } = await load('curve-geometry');
const close = (a, b, epsilon = 1e-5) => assert(Math.abs(a - b) < epsilon, `${a} != ${b}`);
const vectorClose = (a, b, epsilon = 1e-5) => assert(a.distanceTo(b) < epsilon, `${a.toArray()} != ${b.toArray()}`);
const knot = (x, y, z) => ({ position: [x, y, z], in: [x, y, z], out: [x, y, z] });
const line = { points: [knot(0, 0, 0), knot(6, 0, 0)], copies: 4, closed: false };

test('tucked Bézier handles create an arc-length spaced line including both endpoints', () => {
  const frames = sampleCurve(line);
  assert.equal(frames.length, 4);
  frames.forEach((frame, i) => {
    vectorClose(frame.position, new THREE.Vector3(i * 2, 0, 0), 1e-3);
    vectorClose(frame.tangent, new THREE.Vector3(1, 0, 0));
    vectorClose(new THREE.Vector3(1, 0, 0).applyQuaternion(frame.quaternion), frame.tangent);
  });
  assert.deepEqual(line.points[0], knot(0, 0, 0));
});

test('dragged handles bend a cubic and samples preserve stable orthonormal frames', () => {
  const bent = { points: [knot(0, 0, 0), knot(4, 0, 0)], copies: 9, closed: false };
  bent.points[0].out = [0, 3, 0]; bent.points[1].in = [4, 3, 0];
  const frames = sampleCurve(bent);
  close(frames[4].position.y, 2.25, .001);
  for (const frame of frames) {
    close(frame.tangent.length(), 1); close(frame.quaternion.length(), 1);
    const matrix = new THREE.Matrix4().makeRotationFromQuaternion(frame.quaternion);
    close(matrix.determinant(), 1);
    vectorClose(new THREE.Vector3(1, 0, 0).applyQuaternion(frame.quaternion), frame.tangent);
  }
});

test('circles are exact closed paths with no duplicated endpoint and editable cubic knots', () => {
  const data = circleData(3, 16), frames = sampleCurve(data);
  assert.equal(data.points.length, 4); assert.equal(data.closed, true); assert.equal(frames.length, 16);
  frames.forEach((frame, i) => {
    close(frame.position.length(), 3, 1e-12); close(frame.position.y, 0);
    close(frame.position.dot(frame.tangent), 0, 1e-12);
    const next = frames[(i + 1) % frames.length];
    close(next.position.distanceTo(frame.position), 6 * Math.sin(Math.PI / 16), 1e-12);
  });
  assert(frames[0].position.distanceTo(frames.at(-1).position) > 0);
  delete data.circle; assert.equal(sampleCurve(data).length, 16, 'cubic handles remain usable after circle editing');
});

test('geometry copies preserve source buffers/normals and exportable triangle count', () => {
  const source = new THREE.BoxGeometry(1, 2, 3);
  const original = source.getAttribute('position').array.slice(), originalNormals = source.getAttribute('normal').array.slice();
  const geometry = curveGeometry(source, new THREE.Matrix4(), new THREE.Matrix4(), line);
  assert.notEqual(geometry, source); assert.equal(geometry.getAttribute('position').count, source.getAttribute('position').count * 4);
  assert.equal(geometry.index.count, source.index.count * 4);
  assert.deepEqual(source.getAttribute('position').array, original);
  assert.deepEqual(source.getAttribute('normal').array, originalNormals);
  const positions = geometry.getAttribute('position');
  for (let copy = 0; copy < 4; copy++) for (let i = 0; i < source.index.count; i++) {
    const expected = new THREE.Vector3().fromBufferAttribute(source.getAttribute('position'), source.index.getX(i));
    expected.x += copy * 2;
    vectorClose(new THREE.Vector3().fromBufferAttribute(positions, geometry.index.getX(copy * 36 + i)), expected, 1e-3);
  }
  assert(geometry.getAttribute('normal').array.every(Number.isFinite));
});

test('a common translated/rotated/scaled/mirrored ancestor does not transform the copies twice', () => {
  const source = new THREE.BoxGeometry(.5, .6, .7);
  const model = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(.2, .5, -.3)), new THREE.Vector3(2, .5, -1));
  const curve = new THREE.Matrix4().compose(new THREE.Vector3(2, 3, 4),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(-.3, .4, .7)), new THREE.Vector3(1.3, .7, 1.1));
  const data = circleData(2, 8);
  const before = curveGeometry(source, model, curve, data);
  const ancestor = new THREE.Matrix4().compose(new THREE.Vector3(-4, 1, 5),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(.7, -.4, .9)), new THREE.Vector3(-.8, 2, .3));
  const after = curveGeometry(source, ancestor.clone().multiply(model), ancestor.clone().multiply(curve), data);
  const a = before.getAttribute('position'), b = after.getAttribute('position');
  for (let i = 0; i < a.count; i++) vectorClose(new THREE.Vector3().fromBufferAttribute(a, i), new THREE.Vector3().fromBufferAttribute(b, i));
  const normal = before.getAttribute('normal'), other = after.getAttribute('normal');
  for (let i = 0; i < normal.count; i++) vectorClose(new THREE.Vector3().fromBufferAttribute(normal, i), new THREE.Vector3().fromBufferAttribute(other, i));
});

test('vertical, duplicate and invalid knots remain finite or leave the source unchanged', () => {
  const vertical = { points: [knot(0, 0, 0), knot(0, 3, 0)], copies: 4, closed: false };
  for (const frame of sampleCurve(vertical)) assert([...frame.position.toArray(), ...frame.quaternion.toArray()].every(Number.isFinite));
  const source = new THREE.BoxGeometry();
  for (const points of [[], [knot(0, 0, 0)], [knot(0, 0, 0), knot(0, 0, 0)], [knot(NaN, 0, 0), knot(1, 0, 0)]]) {
    assert.equal(curveGeometry(source, new THREE.Matrix4(), new THREE.Matrix4(), { points, copies: 8, closed: false }), source);
  }
  assert.equal(curveGeometry(source, new THREE.Matrix4().makeScale(0, 1, 1), new THREE.Matrix4(), line), source);
});

test('large or repeatedly duplicated meshes respect the expanded vertex budget', () => {
  const vertices = Math.ceil((CURVE_VERTEX_LIMIT / 8 + 1) / 3) * 3;
  const source = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3));
  assert(curveVertexBudgetExceeded(source, circleData()));
  assert.equal(curveGeometry(source, new THREE.Matrix4(), new THREE.Matrix4(), circleData()), source);
  assert.equal(curveVertexBudgetExceeded(new THREE.BoxGeometry(), circleData()), false);
});
