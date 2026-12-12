import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

// Exercise the real browser kernel, including its allocation/output guards.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm', import.meta.url)))).instance.exports;
const { meshSDF, sdfSeed } = await load('sdf');
const { primitiveEvaluator } = await load('sdf-primitives');
const { exportSTL } = await load('stl');

function primitive(kind, parameters = {}) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  return mesh;
}
function release(mesh) { mesh.geometry.dispose(); mesh.material.dispose(); }

function surfaceError(mesh, geometry) {
  const distance = primitiveEvaluator(mesh.userData.kind, mesh.userData.sdf);
  const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
  assert(p.count > 0); assert.equal(p.count % 3, 0); assert.equal(n.count, p.count);
  let maximum = 0;
  for (let i = 0; i < p.count; i += 3) {
    let x = 0, y = 0, z = 0;
    for (let j = 0; j < 3; j++) {
      const px = p.getX(i + j), py = p.getY(i + j), pz = p.getZ(i + j);
      assert(Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz));
      assert(Math.abs(Math.hypot(n.getX(i + j), n.getY(i + j), n.getZ(i + j)) - 1) < 2e-5);
      maximum = Math.max(maximum, Math.abs(distance(px, py, pz)));
      x += px; y += py; z += pz;
    }
    // Centroids detect rounded corners and faceting between surface vertices.
    maximum = Math.max(maximum, Math.abs(distance(x / 3, y / 3, z / 3)));
  }
  return maximum;
}

test('the default sphere has finer geometric detail than the low-quality fallback', () => {
  const mesh = primitive('sphere'), before = structuredClone(mesh.userData);
  const low = meshSDF(wasm, [mesh], { resolution: 1 }).get(mesh);
  const standard = meshSDF(wasm, [mesh]).get(mesh);
  try {
    const lowError = surfaceError(mesh, low), standardError = surfaceError(mesh, standard);
    assert(standard.getAttribute('position').count > low.getAttribute('position').count * 1.5);
    assert(standardError < lowError * .65, `${standardError} should improve on ${lowError}`);
    assert(standardError < .0006, `default unit-sphere surface error: ${standardError}`);
    assert.deepEqual(mesh.userData, before, 'mesh quality leaves the analytic definition unchanged');
    assert.equal(mesh.geometry.getAttribute('position').count, 0, 'the immutable source remains analytic');
  } finally { low.dispose(); standard.dispose(); release(mesh); }
});

for (const kind of ['cube', 'cylinder']) test(`higher ${kind} detail reduces sharp-rim rounding without changing bevel or blend`, () => {
  const mesh = primitive(kind), before = structuredClone(mesh.userData);
  const low = meshSDF(wasm, [mesh], { resolution: 1 }).get(mesh);
  const high = meshSDF(wasm, [mesh], { resolution: 3 }).get(mesh);
  try {
    const lowError = surfaceError(mesh, low), highError = surfaceError(mesh, high);
    // Sharp-feature meshing (rust/src/sharp.rs) can already make a rim exact at low detail.
    assert(highError < lowError * .75 || highError < 1e-6, `${kind}: ${highError} should improve on ${lowError}`);
    assert(highError < .012, `${kind} high-quality surface error: ${highError}`);
    assert.deepEqual(mesh.userData, before);
  } finally { low.dispose(); high.dispose(); release(mesh); }
});

test('highest-detail sphere, cube and cylinder fit the real Rust output guard with finite smooth normals', () => {
  for (const kind of ['sphere', 'cube', 'cylinder']) {
    const mesh = primitive(kind), geometry = meshSDF(wasm, [mesh], { resolution: 4 }).get(mesh);
    try {
      assert(surfaceError(mesh, geometry) < .01, `${kind} remains close to its analytic surface`);
      const triangles = geometry.getAttribute('position').count / 3;
      assert(triangles > 200_000, `${kind} has a genuinely higher-detail surface`);
      assert(triangles * 21 <= 14_000_000, `${kind} fits the Rust triangle output allowance`);
    } finally { geometry.dispose(); release(mesh); }
  }
});

test('default-quality surfaces and a hard cylinder cut export closed STL with accurate dimensions', () => {
  for (const cut of [false, true]) {
    const source = primitive(cut ? 'cylinder' : 'sphere');
    const cutter = primitive('cube', { width: 2, height: 4, depth: 4, operation: 'subtract', hardCut: true });
    cutter.position.x = 1; // The cube's negative-X face removes the X >= 0 half.
    const models = cut ? [source, cutter] : [source], surfaces = meshSDF(wasm, models);
    source.geometry.dispose(); source.geometry = surfaces.get(source);
    try {
      const data = exportSTL([source]);
      const stats = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), 0);
      assert.equal(stats.nonManifoldEdges, 0, 'exported Float32 edges close exactly');
      assert.equal(stats.degenerateTriangles, 0);
      const expectedVolume = cut ? Math.PI * .75 ** 2 : 4 * Math.PI / 3;
      assert(Math.abs(stats.signedVolume - expectedVolume) < expectedVolume * .01);
      const expectedDimensions = cut ? [.75, 2, 1.5] : [2, 2, 2];
      stats.dimensions.forEach((value, axis) => assert(Math.abs(value - expectedDimensions[axis]) < .004));
      if (cut) assert(Math.abs(stats.max[0]) < 1e-6, 'the hard cut stays on its requested plane');
    } finally {
      surfaces.forEach(geometry => geometry.dispose()); source.material.dispose(); release(cutter);
    }
  }
});

test('thin broad plates report actionable capacity feedback and recover at existing low detail', () => {
  const mesh = primitive('cube', { width: 2, height: .01, depth: 2 });
  try {
    assert.throws(() => meshSDF(wasm, [mesh]), /triangle output limit.*Lower SDF detail/i);
    assert.equal(wasm.sdf_result_status(), 1, 'the existing ABI reports capacity and invalid-input failures together');
    assert.equal(wasm.sdf_result_count(), 0, 'no partial surface escapes the failed build');
    const surfaces = meshSDF(wasm, [mesh], { resolution: 1 });
    try {
      const geometry = surfaces.get(mesh);
      assert.equal(wasm.sdf_result_status(), 0, 'the capacity failure does not poison subsequent builds');
      assert(geometry.getAttribute('position').count > 0);
      mesh.geometry = geometry;
      const data = exportSTL([mesh]);
      const stats = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), 0);
      assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
      // Undersampled, yet sharpening (rust/src/sharp.rs) places the faces at their true 0.01 apart.
      assert(Math.abs(stats.dimensions[1] - .01) < 1e-6, `plate thickness ${stats.dimensions[1]}`);
      assert.equal(geometry.userData.sdfLimited, true);
      assert.match(geometry.userData.sdfLimitReason, /Thin features may be under-resolved/);
    } finally { surfaces.forEach(geometry => geometry.dispose()); }
  } finally { release(mesh); }
});

test('symmetric blended owners export closed seams with stable precision welding', () => {
  const a = primitive('sphere', { blend: .3 }), b = primitive('sphere', { blend: .3 });
  a.uuid = 'a'; b.uuid = 'b'; a.position.x = -.5; b.position.x = .5;
  const surfaces = meshSDF(wasm, [a, b]);
  try {
    for (const mesh of [a, b]) { mesh.geometry.dispose(); mesh.geometry = surfaces.get(mesh); }
    for (const order of [[a, b], [b, a]]) {
      const data = exportSTL(order);
      const stats = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), 0);
      assert.equal(stats.nonManifoldEdges, 0);
      assert.equal(stats.degenerateTriangles, 0);
      assert(stats.signedVolume > 0);
    }
  } finally { surfaces.forEach(g => g.dispose()); a.material.dispose(); b.material.dispose(); }
});
