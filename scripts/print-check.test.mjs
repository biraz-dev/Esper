import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';

// The 3D print check (rust/src/printcheck.rs, src/print-check.ts), which
// Mesh Master runs before it finishes any task.
const { printCheck, describePrintReport, PRINT_PROBLEMS } = await load('print-check');
const { meshSDF, sdfSeed } = await load('sdf');
const { stitchTriangleSeams } = await load('mesh-seams');
const rust = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;

// A box as three.js builds it: 24 vertices (its faces apart), so its corners weld by position.
function box(position = [0, 0, 0], size = 1) {
  const g = new THREE.BoxGeometry(size, size, size).toNonIndexed();
  g.translate(...position);
  return Float32Array.from(g.getAttribute('position').array);
}
const join = (...parts) => Float32Array.from(parts.flatMap(part => Array.from(part)));

test('a closed box passes; the report says so in a line', () => {
  const report = printCheck(box(), null);
  assert.equal(report.passes, true, JSON.stringify(report.counts));
  assert.deepEqual([report.triangles, report.vertices, report.shells], [12, 8, 1]);
  assert(Math.abs(report.volume - 1) < 1e-6 && Math.abs(report.area - 6) < 1e-6);
  assert.match(describePrintReport(report), /^Print ready · 12 triangles/);
  for (const kind of PRINT_PROBLEMS) assert.deepEqual(report.samples[kind], []);
});

test('holes, flips, overlaps and inside-out shells are named, with triangles to show', () => {
  const open = box().slice(0, -9);
  const holed = printCheck(open, null);
  assert.equal(holed.counts.boundary, 3);
  assert.match(describePrintReport(holed), /^Not print ready: 3 open edges \(holes\)/);
  const flipped = box();
  // Swap two corners of the first triangle.
  for (let k = 0; k < 3; k++) [flipped[3 + k], flipped[6 + k]] = [flipped[6 + k], flipped[3 + k]];
  const misoriented = printCheck(flipped, null);
  assert.equal(misoriented.counts.misoriented, 3);
  assert(misoriented.samples.misoriented.includes(0));
  // Its count is of edges: one flipped triangle is not told as three.
  assert.equal(describePrintReport(misoriented), 'Not print ready: 3 edges where triangles face opposite ways');
  const crossed = printCheck(join(box(), box([.5, .5, .5])), null);
  assert(crossed.counts.intersecting > 0 && crossed.samples.intersecting.length > 0);
  assert.equal(printCheck(join(box(), box([2, 0, 0])), null).passes, true, 'two boxes apart are two shells');
  // Every triangle turned: the whole box inside out.
  const inside = box();
  for (let t = 0; t < inside.length; t += 9) for (let k = 0; k < 3; k++) [inside[t + 3 + k], inside[t + 6 + k]] = [inside[t + 6 + k], inside[t + 3 + k]];
  assert.equal(printCheck(inside, null).counts.inverted, 1);
});

test('an indexed mesh is checked by its index; a sliver limit of zero allows thin triangles', () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, .5, .004, 0]);
  const thin = printCheck(positions, new Uint32Array([0, 1, 2]));
  assert.equal(thin.counts.sliver, 1);
  assert(thin.minAngle < 1);
  assert.equal(printCheck(positions, new Uint32Array([0, 1, 2]), 0).counts.sliver, 0);
  assert.throws(() => printCheck(new Float32Array(4), null), /cannot be checked/);
});

// The SDF mesher's surfaces, stitched as export stitches them: closed,
// manifold and consistently wound. Their grid leaves slivers, and specks
// folded over a neighbour at the scale of f32 rounding, which the check
// counts as crossings; Mesh Master removes both (mesh-master.test.mjs).
test('an SDF group\'s surface is closed and manifold, with slivers from its grid', () => {
  const white = new THREE.MeshMatcapMaterial();
  const sdf = (kind, position) => {
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation: 'union', blend: .25 }, parentId: null };
    mesh.position.fromArray(position); mesh.updateMatrixWorld(); return mesh;
  };
  const objects = [sdf('cube', [0, 0, 0]), sdf('sphere', [.8, 0, 0])], parts = [];
  for (const [mesh, geometry] of meshSDF(rust, objects, {})) {
    const p = (geometry.index ? geometry.toNonIndexed() : geometry).getAttribute('position');
    for (let i = 0; i < p.count; i++) parts.push(...new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).toArray());
  }
  const report = printCheck(stitchTriangleSeams(Float32Array.from(parts)).positions, null);
  const { sliver, intersecting, ...rest } = report.counts;
  assert.deepEqual(Object.values(rest).filter(Boolean), [], JSON.stringify(report.counts));
  assert.equal(report.shells, 1);
  assert(report.volume > 0);
  assert(sliver > 0, 'grid meshes hold slivers');
  assert(intersecting < sliver / 10, 'crossings are a few folded specks');
});

// A problem counted once reads in the singular ("1 inside-out shell", not
// "1 inside-out shells"); every other count reads as it always has.
const ONCE_AND_MORE = {
  nonFinite: ['point that is not a number', 'points that are not numbers'],
  degenerate: ['triangle with no area', 'triangles with no area'],
  sliver: ['sliver triangle', 'sliver triangles'],
  duplicate: ['repeated triangle', 'repeated triangles'],
  boundary: ['open edge (hole)', 'open edges (holes)'],
  nonManifoldEdge: ['edge shared by more than two triangles', 'edges shared by more than two triangles'],
  nonManifoldVertex: ['pinched point (bowtie)', 'pinched points (bowties)'],
  misoriented: ['edge where triangles face opposite ways', 'edges where triangles face opposite ways'],
  inverted: ['inside-out shell', 'inside-out shells'],
  intersecting: ['self-intersection', 'self-intersections'],
};
test('a problem found once is told in the singular; every other count as before', () => {
  const inside = box();
  for (let t = 0; t < inside.length; t += 9) for (let k = 0; k < 3; k++) [inside[t + 3 + k], inside[t + 6 + k]] = [inside[t + 6 + k], inside[t + 3 + k]];
  const corners = new Uint32Array([0, 1, 2]);
  for (const [said, positions, index] of [
    ['Not print ready: 1 inside-out shell', inside, null],
    // Two triangles through each other: open, and crossing once.
    ['Not print ready: 6 open edges (holes), 1 self-intersection', new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, .2, .2, -.5, .3, .2, .5, .2, .3, .5]), null],
    ['Not print ready: 1 inside-out shell, 6 self-intersections', join(box(), box([.5, .5, .5])), null],
    ['Not print ready: 1 sliver triangle, 3 open edges (holes)', new Float32Array([0, 0, 0, 1, 0, 0, .5, .004, 0]), corners],
    ['Not print ready: 1 repeated triangle, 3 edges where triangles face opposite ways', new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), new Uint32Array([0, 1, 2, 0, 1, 2])],
    ['Not print ready: 1 triangle with no area, 3 open edges (holes)', new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]), corners],
    ['Not print ready: 1 point that is not a number', new Float32Array([0, 0, 0, 1, 0, 0, NaN, 1, 0]), corners],
    // Two boxes on one corner, and on one edge.
    ['Not print ready: 1 pinched point (bowtie)', join(box(), box([1, 1, 1])), null],
    ['Not print ready: 1 edge shared by more than two triangles', join(box(), box([1, 1, 0])), null],
  ]) assert.equal(describePrintReport(printCheck(positions, index)), said);
  // Every kind (an open edge or a flip is seldom found alone), once and more often.
  for (const kind of PRINT_PROBLEMS) for (const n of [1, 2, 3, 1234]) {
    const counts = Object.fromEntries(PRINT_PROBLEMS.map(other => [other, other === kind ? n : 0]));
    assert.equal(describePrintReport({ triangles: 12, passes: false, counts }), `Not print ready: ${n.toLocaleString()} ${ONCE_AND_MORE[kind][n === 1 ? 0 : 1]}`);
  }
  const all = Object.fromEntries(PRINT_PROBLEMS.map((kind, k) => [kind, k % 2 ? 1 : k + 2]));
  assert.equal(describePrintReport({ triangles: 12, passes: false, counts: all }),
    `Not print ready: ${PRINT_PROBLEMS.map((kind, k) => `${all[kind]} ${ONCE_AND_MORE[kind][k % 2 ? 0 : 1]}`).join(', ')}`);
});
