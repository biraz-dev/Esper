import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Matrix4 } from 'three';
import { load } from './load-typescript.mjs';

// A hard cut across a converted mesh, as Export STL meshes it. The mesher
// puts a vertex between a sample the grid decides and one the cutter does
// (either side of the cut's edge) on neither's surface; sharpening
// (rust/src/sharp.rs) moves it onto the form, in the cells it rebuilds as
// creases and in the cells beside them. Measured against the true form: a
// ball of radius 1, solid or with a wall, cut flat at y = CUT.
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, clearVolumeCaches } = await load('volume');
const { storedBand } = await load('volume-types');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));

// An icosphere of radius 1: 20,480 triangles.
function icosphere(levels) {
  const t = (1 + Math.sqrt(5)) / 2, unit = p => { const l = Math.hypot(...p); return p.map(x => x / l); };
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let level = 0; level < levels; level++) {
    const mid = new Map(), next = [];
    const middle = (a, b) => { const key = a < b ? `${a},${b}` : `${b},${a}`; if (!mid.has(key)) { mid.set(key, v.length); v.push(unit([0, 1, 2].map(k => v[a][k] + v[b][k]))); } return mid.get(key); };
    for (const [a, b, c] of f) { const ab = middle(a, b), bc = middle(b, c), ca = middle(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    f = next;
  }
  return Float32Array.from(f.flatMap(face => face.flatMap(i => v[i])));
}
const ACROSS = 64, voxel = 2 / ACROSS, positions = icosphere(5);

/** The cut ball's rim as the export mesher makes it: of the triangles within three voxels of the rim's
 * edges, how many have their centre more than a tenth of a voxel off the true form, and the farthest. */
function rim(wall, cut) {
  const base = { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 2048 };
  const settings = { ...base, bandVoxels: storedBand(base, wall) };
  const identity = new Matrix4().toArray(), shells = wall > 0 ? [{ id: 'shell', wall }] : undefined;
  const ball = { id: 'ball', kind: 'sdf-volume', matrix: identity, parameters: { blend: 0, operation: 'union' }, shells, groups: shells && ['shell'],
    volume: { source: { key: `cut-rim-${settings.bandVoxels}`, positions, grid: nano.convert(positions, settings, true) }, fields: [], settings } };
  // A cube's half side is 1 / √3: scaled by 4, its lower face lies at y = cut.
  const cutter = { id: 'cutter', kind: 'sdf-cube', matrix: new Matrix4().makeScale(4, 4, 4).setPosition(0, cut + 4 / Math.sqrt(3), 0).toArray(),
    parameters: { blend: 0, operation: 'subtract', hardCut: true } };
  clearVolumeCaches();
  const [{ vertices, index }] = executeVolumeJob(rust, nano, { objects: [ball, cutter], quality: 'export', settings: { resolution: 1, decimation: 0 }, indexed: true });
  const at = i => [vertices[i * 6], vertices[i * 6 + 1], vertices[i * 6 + 2]];
  const form = p => { const s = Math.hypot(...p) - 1; return Math.max(wall > 0 ? Math.max(s, -s - wall) : s, p[1] - cut) / voxel; };
  const outer = Math.sqrt(1 - cut * cut), inner = wall > 0 ? Math.sqrt((1 - wall) ** 2 - cut * cut) : -9;
  let triangles = 0, off = 0, farthest = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [at(index[t]), at(index[t + 1]), at(index[t + 2])], centre = [0, 1, 2].map(k => (a[k] + b[k] + c[k]) / 3), r = Math.hypot(centre[0], centre[2]);
    if (Math.abs(centre[1] - cut) > 3 * voxel || Math.min(Math.abs(r - outer), Math.abs(r - inner)) > 3 * voxel) continue;
    const gap = Math.abs(form(centre));
    triangles++; farthest = Math.max(farthest, gap);
    if (gap > .1) off++;
  }
  return { triangles, off, farthest };
}

// Before the cells beside a crease were settled: 245 and 60 of about 10,000 rim triangles of the solid ball
// lay more than a tenth of a voxel off (up to 0.28), and 767 and 402 of about 15,000 of the hollow one's.
test('a hard cut across a converted mesh leaves a rim on the form', () => {
  for (const cut of [.3, .31]) {
    const { triangles, off, farthest } = rim(0, cut);
    assert.ok(triangles > 5000, `the rim was measured (${triangles} triangles)`);
    assert.ok(off <= 5, `cut at ${cut}: ${off} of ${triangles} rim triangles lie more than a tenth of a voxel off the form`);
    assert.ok(farthest < .2, `cut at ${cut}: the farthest lies ${farthest.toFixed(3)} voxels off`);
  }
});

test('a hard cut across a hollow converted mesh leaves both its rim\'s edges on the form', () => {
  for (const cut of [.3, .31]) {
    const { triangles, off } = rim(.1, cut);
    assert.ok(triangles > 10000, `the rim was measured (${triangles} triangles)`);
    assert.ok(off <= triangles / 200, `cut at ${cut}: ${off} of ${triangles} rim triangles lie more than a tenth of a voxel off the form`);
  }
});
