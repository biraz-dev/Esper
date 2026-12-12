import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Sharp edges and corners stay on the true shape (see rust/src/sharp.rs and
// scripts/sdf-edge-report.mjs for the full benchmark). Distances are in
// approximate grid cells: the smaller box side over the sample count.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const { meshSDF, sdfSeed } = await load('sdf');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;

function mesh(objects, resolution) {
  objects.forEach(object => object.updateMatrixWorld(true));
  const triangles = [];
  for (const [owner, geometry] of meshSDF(wasm, objects, { resolution })) {
    const p = geometry.getAttribute('position'), index = geometry.index, count = index ? index.count : p.count;
    for (let i = 0; i < count; i += 3) triangles.push(new THREE.Triangle(...[0, 1, 2].map(k =>
      new THREE.Vector3().fromBufferAttribute(p, index ? index.getX(i + k) : i + k).applyMatrix4(owner.matrixWorld))));
    geometry.dispose();
  }
  return triangles;
}
function distance(triangles, point, reach) {
  let best = Infinity; const closest = new THREE.Vector3();
  for (const triangle of triangles) {
    if (triangle.a.distanceTo(point) > reach) continue;
    triangle.closestPointToPoint(point, closest); best = Math.min(best, closest.distanceTo(point));
  }
  return best;
}
function shape(kind, parameters, rotation) {
  const object = new THREE.Mesh(sdfSeed()); object.uuid = kind; object.rotation.set(...rotation); object.position.set(.0123, -.0217, .0311);
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  return object;
}

test('a tilted cube keeps its corners and edges', () => {
  const side = 1.6, cube = shape('cube', { width: side, height: side, depth: side }, [1.1, .35, .8]);
  const triangles = mesh([cube], 1), step = side / 40;
  const corners = [], edges = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    corners.push(distance(triangles, new THREE.Vector3(sx, sy, sz).multiplyScalar(side / 2).applyMatrix4(cube.matrixWorld), 4 * step) / step);
  }
  for (const axis of [0, 1, 2]) for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) for (let k = 1; k < 40; k++) {
    const [b, c] = [0, 1, 2].filter(i => i !== axis), p = new THREE.Vector3();
    p.setComponent(axis, -side / 2 + side * k / 40); p.setComponent(b, s1 * side / 2); p.setComponent(c, s2 * side / 2);
    edges.push(distance(triangles, p.applyMatrix4(cube.matrixWorld), 4 * step) / step);
  }
  assert.ok(Math.max(...corners) < .1, `every corner within a tenth of a cell: ${corners.map(d => d.toFixed(3))}`);
  assert.ok(edges.filter(d => d > .1).length <= 6, `${edges.filter(d => d > .1).length} of ${edges.length} edge points off`);
  assert.ok(Math.max(...edges) < .8, `worst edge point ${Math.max(...edges).toFixed(3)} cells off`);
});

test('a tilted cylinder keeps its rims, and a cut sphere its crease', () => {
  const cylinder = shape('cylinder', { bottomRadius: .75, topRadius: .75, height: 2 }, [.3, 0, .5]);
  const triangles = mesh([cylinder], 1), step = 1.5 / 40, rims = [];
  for (let k = 0; k < 120; k++) for (const y of [1, -1]) {
    const t = k / 120 * Math.PI * 2;
    rims.push(distance(triangles, new THREE.Vector3(.75 * Math.cos(t), y, .75 * Math.sin(t)).applyMatrix4(cylinder.matrixWorld), 4 * step) / step);
  }
  assert.ok(rims.filter(d => d > .1).length <= 4, `${rims.filter(d => d > .1).length} of ${rims.length} rim points off`);
  assert.ok(Math.max(...rims) < .5, `worst rim point ${Math.max(...rims).toFixed(3)} cells off`);
  const sphere = new THREE.Mesh(sdfSeed()); sphere.uuid = 'sphere';
  sphere.userData = { kind: 'sdf-sphere', sdf: { blend: 0, operation: 'union', radius: 1 } };
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(.3, 0, .5)), normal = new THREE.Vector3(0, 1, 0).applyQuaternion(turn);
  const cutter = new THREE.Mesh(sdfSeed()); cutter.uuid = 'cutter'; cutter.quaternion.copy(turn); cutter.position.copy(normal).multiplyScalar(2.2);
  cutter.userData = { kind: 'sdf-cube', sdf: { blend: 0, operation: 'subtract', hardCut: true, width: 6, height: 4, depth: 6 } };
  const cut = mesh([sphere, cutter], 1), cell = 2 / 40, crease = [];
  const u = new THREE.Vector3(1, 0, 0).applyQuaternion(turn), v = new THREE.Vector3(0, 0, 1).applyQuaternion(turn), r = Math.sqrt(1 - .04);
  for (let k = 0; k < 240; k++) {
    const t = k / 240 * Math.PI * 2;
    crease.push(distance(cut, normal.clone().multiplyScalar(.2).addScaledVector(u, r * Math.cos(t)).addScaledVector(v, r * Math.sin(t)), 4 * cell) / cell);
  }
  assert.ok(crease.filter(d => d > .1).length <= 3, `${crease.filter(d => d > .1).length} of ${crease.length} crease points off`);
  assert.ok(Math.max(...crease) < .3, `worst crease point ${Math.max(...crease).toFixed(3)} cells off`);
});
