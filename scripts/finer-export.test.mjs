import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Finer where detailed (the owner's pick, 6 December): an export of a
// converted mesh meshed twice as finely in the cells where the lattice's
// straight lines cut off the true surface (rust/src/adaptive.rs), joined to
// the rest without a gap. Off, an export is what it always was.
const { prepareVolumeConversion } = await load('volume-conversion');
const { meshSDFAsync, normalizeSDF, sdfSeed } = await load('sdf');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { exportSTL, stlTriangles } = await load('stl');
const { printCheck, describePrintReport } = await load('print-check');
const { prepareDecimation } = await load('mesh-master');
const { MAX_VOLUME_MEMORY_MB } = await load('volume-types');

const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const runner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job); } };
const meshing = { resolution: 2, decimation: 0 };

// An octahedron turned off the axes: every edge a crease the lattice crosses at a slant.
const geometry = new THREE.OctahedronGeometry(10).toNonIndexed();
geometry.rotateX(0.37); geometry.rotateY(0.61);
const source = Float32Array.from(geometry.getAttribute('position').array);
const figure = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
figure.name = 'Octahedron'; figure.userData = { kind: 'stl' };
const converted = await prepareVolumeConversion(figure, [figure], meshing, runner, 'convert', { voxelSize: 20 / 40 });
Object.assign(figure.userData, { kind: 'sdf-volume', volume: converted.settings, volumeMetrics: converted.metrics, sdf: normalizeSDF({ blend: 0, operation: 'union' }) });
figure.updateMatrixWorld();
// Its true distance: the octahedron |x| + |y| + |z| = 10 in its own frame, turned back.
const inverse = new THREE.Matrix4().makeRotationY(0.61).multiply(new THREE.Matrix4().makeRotationX(0.37)).invert();
const truth = p => { const q = new THREE.Vector3(...p).applyMatrix4(inverse); return Math.abs((Math.abs(q.x) + Math.abs(q.y) + Math.abs(q.z) - 10) / Math.sqrt(3)); };

// As Export STL meshes it (`stl`: false for a Slice, Panels or Matrix job, also at export quality).
async function exported(models, stl = true) {
  for (const model of models) model.updateMatrixWorld();
  const surfaces = await meshSDFAsync(models, meshing, undefined, runner, false, 'export', 'export', models, 0, stl);
  const proxies = models.flatMap(model => {
    const surface = surfaces.get(model);
    if (!surface) return [];
    // In its own object's place, as the page writes it.
    const proxy = new THREE.Mesh(surface); proxy.userData = { kind: model.userData.kind };
    model.matrixWorld.decompose(proxy.position, proxy.quaternion, proxy.scale); proxy.updateMatrixWorld();
    return [proxy];
  });
  return { stl: exportSTL(proxies, MAX_VOLUME_MEMORY_MB), metrics: models.map(model => model.userData.volumeMetrics) };
}
const sha = stl => createHash('sha256').update(new Uint8Array(stl.buffer, stl.byteOffset, stl.byteLength)).digest('hex');
// Every directed edge once, and its reverse once: closed and turned one way.
function closed(corners) {
  const edges = new Map(), key = i => `${corners[i * 3]},${corners[i * 3 + 1]},${corners[i * 3 + 2]}`;
  for (let t = 0; t < corners.length / 9; t++) for (let k = 0; k < 3; k++) {
    const edge = key(t * 3 + k) + '|' + key(t * 3 + (k + 1) % 3); edges.set(edge, (edges.get(edge) ?? 0) + 1);
  }
  let open = 0;
  for (const [edge, count] of edges) { const [a, b] = edge.split('|'); if (count !== 1 || edges.get(`${b}|${a}`) !== 1) open++; }
  return open;
}
function misses(corners) {
  const found = [];
  for (let t = 0; t < corners.length / 9; t++) {
    const c = [0, 1, 2].map(axis => (corners[t * 9 + axis] + corners[t * 9 + 3 + axis] + corners[t * 9 + 6 + axis]) / 3);
    found.push(truth(c));
  }
  found.sort((a, b) => a - b);
  return { p95: found[Math.floor(found.length * 0.95)], worst: found[found.length - 1] };
}
function printReport(stl) {
  const decimation = prepareDecimation(stlTriangles(stl), null);
  try { const { positions, index } = decimation.mesh(decimation.base); return printCheck(positions, index, 1, decimation.tolerance); }
  finally { decimation.dispose?.(); }
}

const before = await exported([figure]);

test('off, an export is the same as it always was, and says nothing of Finer where detailed', async () => {
  assert.equal(before.metrics[0].refined, undefined);
  figure.userData.volume = { ...figure.userData.volume, finer: false };
  const off = await exported([figure]);
  assert.equal(sha(off.stl), sha(before.stl));
  delete figure.userData.volume.finer;
});

test('on, creases are meshed twice as finely: closed, print-ready, and nearer the true surface', async () => {
  figure.userData.volume = { ...figure.userData.volume, finer: true };
  try {
    const after = await exported([figure]);
    const refined = after.metrics[0].refined;
    assert.ok(refined && refined.cells > 0 && refined.marked > 0, JSON.stringify(refined));
    const old = stlTriangles(before.stl), now = stlTriangles(after.stl);
    assert.equal(refined.before * 9, old.length, 'the triangles it started from are the export without it');
    assert.ok(now.length > old.length);
    assert.equal(closed(now), 0, 'every edge shared, each way once');
    const report = printReport(after.stl);
    assert.ok(report.passes, describePrintReport(report));
    const [a, b] = [misses(old), misses(now)];
    assert.ok(b.p95 < a.p95 * 0.8 && b.worst < a.worst * 0.8, `misses: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
    // The view is untouched: only exports know of it.
    assert.equal(sha((await exported([figure])).stl), sha(after.stl), 'the same each time');
    // Slice, Panels and Matrix mesh at export quality too, but not for a file: they are untouched.
    const other = await exported([figure], false);
    assert.equal(sha(other.stl), sha(before.stl), 'only Export STL refines');
    assert.equal(other.metrics[0].refined, undefined);
  } finally { delete figure.userData.volume.finer; }
});

test('beside a cube laid against it, the join stays closed and print-ready', async () => {
  const cube = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  cube.name = 'Pad'; cube.userData = { kind: 'sdf-cube', sdf: { blend: 0, operation: 'union' } };
  cube.scale.setScalar(4); cube.position.set(9, 0, 0);
  figure.userData.volume = { ...figure.userData.volume, finer: true };
  try {
    const plain = await (async () => { delete figure.userData.volume.finer; const e = await exported([figure, cube]); figure.userData.volume.finer = true; return e; })();
    const after = await exported([figure, cube]);
    assert.ok(after.metrics.some(metrics => metrics?.refined?.cells > 0));
    // (Its two objects' parts are each open where they meet: the print check joins them, as Mesh Master does.)
    const now = stlTriangles(after.stl);
    assert.ok(printReport(plain.stl).passes, 'the export without it passes too');
    const report = printReport(after.stl);
    assert.ok(report.passes, describePrintReport(report));
    assert.ok(now.length > stlTriangles(plain.stl).length);
  } finally { delete figure.userData.volume.finer; }
});

test('the source is never changed by an export', () => {
  assert.deepEqual(Float32Array.from(geometry.getAttribute('position').array), source);
});
