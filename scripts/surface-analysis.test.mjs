import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import * as THREE from 'three';

const source = await readFile(new URL('../src/surface-analysis-math.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { surfaceAngles, angleThresholdDot, classifyDraft, isOverhang, DEFAULT_DRAFT_ANGLE, DEFAULT_OVERHANG_ANGLE } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const zUp = new THREE.Vector3(0, 0, 1);
const close = (actual, expected, tolerance = 1e-10) => assert(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
const normalAtDraft = degrees => new THREE.Vector3(Math.cos(degrees * Math.PI / 180), 0, Math.sin(degrees * Math.PI / 180));
function faceNormal(points, matrix = new THREE.Matrix4()) {
  const [a, b, c] = points.map(point => point.clone().applyMatrix4(matrix));
  const normal = b.sub(a).cross(c.sub(a));
  // Match the renderer's reflected-winding correction: physical outward normals
  // use inverse transpose, rather than a reflected raw vertex cross product.
  return normal.multiplyScalar(matrix.determinant() < 0 ? -1 : 1).normalize();
}

test('analysis defines signed draft and surface overhang for horizontal and vertical faces', () => {
  assert.equal(DEFAULT_DRAFT_ANGLE, 3); assert.equal(DEFAULT_OVERHANG_ANGLE, 45);
  for (const [normal, draft, overhang, category, warning] of [
    [zUp, 90, 0, 'positive', false],
    [new THREE.Vector3(0, 0, -1), -90, 90, 'negative', true],
    [new THREE.Vector3(1, 0, 0), 0, 0, 'near-zero', false],
  ]) {
    const result = surfaceAngles(normal, zUp);
    close(result.draftAngle, draft); close(result.overhangAngle, overhang);
    assert.equal(classifyDraft(result.dot, 3), category);
    assert.equal(isOverhang(result.dot, 45), warning);
  }
});

test('known slopes use adjustable draft bands and downward-only overhang thresholds', () => {
  for (const degrees of [-89, -60, -46, -45, -44, -5, -2, 0, 2, 5, 44, 60, 89]) {
    const result = surfaceAngles(normalAtDraft(degrees), zUp);
    close(result.draftAngle, degrees); close(result.overhangAngle, Math.max(0, -degrees));
    assert.equal(classifyDraft(result.dot, 3), degrees > 3 ? 'positive' : degrees < -3 ? 'negative' : 'near-zero');
    assert.equal(isOverhang(result.dot, 45), degrees < -45);
    assert.equal(isOverhang(result.dot, 30), degrees < -30);
  }
  assert.equal(classifyDraft(angleThresholdDot(3), 3), 'near-zero');
  assert.equal(classifyDraft(-angleThresholdDot(3), 3), 'near-zero');
  assert.equal(isOverhang(-angleThresholdDot(45), 45), false, 'exact critical angle is the boundary');
  assert.equal(isOverhang(0, 0), false, 'vertical walls are never downward warnings');
  assert.equal(isOverhang(-1e-8, 0), false, 'float noise at vertical is not a warning');
  assert.equal(classifyDraft(1e-8, 0), 'near-zero');
  assert.equal(isOverhang(1, 0), false, 'upward surfaces remain excluded at any threshold');
  assert.equal(isOverhang(-1, 90), false);
  assert.equal(classifyDraft(Math.sin(5 * Math.PI / 180), 6), 'near-zero', 'draft threshold is adjustable');
});

test('normal and world direction normalization, reversal, and degenerates are handled safely', () => {
  const n = normalAtDraft(-30);
  const original = surfaceAngles(n, zUp);
  const scaled = surfaceAngles(n.clone().multiplyScalar(7), zUp.clone().multiplyScalar(15));
  close(scaled.draftAngle, original.draftAngle);
  const reversed = surfaceAngles(n, zUp.clone().negate());
  close(reversed.draftAngle, -original.draftAngle);
  assert(isOverhang(original.dot, 20)); assert(!isOverhang(reversed.dot, 20));
  for (const bad of [new THREE.Vector3(), new THREE.Vector3(NaN, 0, 0), new THREE.Vector3(Infinity, 0, 0)]) {
    assert.equal(surfaceAngles(bad, zUp), null); assert.equal(surfaceAngles(zUp, bad), null);
  }
  close(surfaceAngles({ x: 0, y: 0, z: 1e-300 }, zUp).draftAngle, 90);
  close(surfaceAngles({ x: 1e300, y: 0, z: 1e300 }, zUp).draftAngle, 45);
});

test('sphere latitude samples and tapered cylinder facets have the expected signed angles', () => {
  // Sphere outward normals are radial; latitude is therefore its signed draft.
  for (const latitude of [-90, -60, -30, 0, 30, 60, 90]) {
    const theta = latitude * Math.PI / 180;
    for (const longitude of [0, 0.7, 2.4]) {
      const normal = new THREE.Vector3(Math.cos(theta) * Math.cos(longitude), Math.cos(theta) * Math.sin(longitude), Math.sin(theta));
      const result = surfaceAngles(normal, zUp);
      close(result.draftAngle, latitude); close(result.overhangAngle, Math.max(0, -latitude));
    }
  }
  const step = 2 * Math.PI / 96, height = 2;
  for (const taper of [-5, 0, 5]) {
    const topRadius = 1 - height * Math.tan(taper * Math.PI / 180);
    const points = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(Math.cos(step), Math.sin(step), 0), new THREE.Vector3(topRadius * Math.cos(step), topRadius * Math.sin(step), height)];
    const normal = faceNormal(points);
    const expected = Math.atan(Math.tan(taper * Math.PI / 180) * Math.cos(step / 2)) * 180 / Math.PI;
    close(surfaceAngles(normal, zUp).draftAngle, expected);
    assert.equal(classifyDraft(surfaceAngles(normal, zUp).dot, 3), taper > 0 ? 'positive' : taper < 0 ? 'negative' : 'near-zero');
  }
});

test('rotated, nonuniformly scaled, mirrored real hierarchies use outward geometric normals', () => {
  const points = [new THREE.Vector3(), new THREE.Vector3(1, 0, -1), new THREE.Vector3(0, 1, -1)];
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  // These misleading smoothing normals must not affect triangle orientation.
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, -1, 0, 0, -1, 0, 0, -1], 3));
  const originalPositions = Array.from(geometry.getAttribute('position').array);
  const originalNormals = Array.from(geometry.getAttribute('normal').array);
  for (const mirror of [1, -1]) {
    const parent = new THREE.Group(); parent.rotation.x = Math.PI / 9; parent.scale.set(2, 3, .5); parent.position.set(4, -2, 7);
    const child = new THREE.Mesh(geometry); child.rotation.y = Math.PI / 6; child.scale.set(mirror * .7, 1.8, 1.5); child.position.set(2, 3, 4); parent.add(child); child.updateWorldMatrix(true, false);
    const normal = faceNormal(points, child.matrixWorld);
    const expected = new THREE.Vector3(1 / (mirror * .7), 1 / 1.8, 1 / 1.5)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 6)
      .multiply(new THREE.Vector3(1 / 2, 1 / 3, 2))
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 9).normalize();
    assert(normal.distanceTo(expected) < 1e-10);
    close(surfaceAngles(normal, zUp).draftAngle, Math.asin(expected.z) * 180 / Math.PI);
    const rawCross = faceNormal(points.map(point => point.clone().applyMatrix4(child.matrixWorld)));
    close(rawCross.dot(normal), mirror);
    const inverseTranspose = new THREE.Vector3(1, 1, 1).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(child.matrixWorld));
    assert(normal.distanceTo(inverseTranspose) < 1e-10);
  }
  assert.deepEqual(Array.from(geometry.getAttribute('position').array), originalPositions);
  assert.deepEqual(Array.from(geometry.getAttribute('normal').array), originalNormals);
});

test('affine shear and camera movement preserve world-space orientation analysis', () => {
  const points = [new THREE.Vector3(), new THREE.Vector3(1, 0, 1), new THREE.Vector3(0, 1, 0)];
  const matrix = new THREE.Matrix4().set(2, 0, 1, 0, 0, 1, 0, 0, 0, 0, .5, 0, 0, 0, 0, 1);
  const normal = faceNormal(points, matrix);
  const expected = new THREE.Vector3(-1, 0, 6).normalize();
  assert(normal.distanceTo(expected) < 1e-10);
  const result = surfaceAngles(normal, zUp);
  close(result.draftAngle, Math.atan(6) * 180 / Math.PI);
  for (const cameraPosition of [new THREE.Vector3(0, 0, 10), new THREE.Vector3(7, -3, 4), new THREE.Vector3(-2, 5, -8)]) {
    const camera = new THREE.PerspectiveCamera(); camera.position.copy(cameraPosition); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    assert.deepEqual(surfaceAngles(faceNormal(points, matrix), zUp), result, 'camera does not enter world normal or analysis direction');
  }
  assert.equal(surfaceAngles(faceNormal([points[0], points[0], points[0]]), zUp), null, 'zero-area triangles are invalid');
});
