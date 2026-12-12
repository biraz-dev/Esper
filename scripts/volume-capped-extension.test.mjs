import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, clearVolumeCaches, setMeshChunkCells } = await load('volume');
const rust = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));

// The shipped Suzanne exactly as the app normalizes and repairs it, at the default volume quality.
const bytes = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
const packed = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(raw, 3));
geometry.center(); geometry.computeBoundingSphere(); geometry.scale(...Array(3).fill(1 / geometry.boundingSphere.radius));
geometry.computeBoundingBox();
const suzannePositions = repairMesh({ positions: raw }).positions;
const extent = Math.max(...geometry.boundingBox.max.clone().sub(geometry.boundingBox.min).toArray());
const suzanneSettings = { voxelSize: extent / 96, previewVoxelSize: extent / 48, exportVoxelSize: extent / 48, bandVoxels: 4, memoryLimitMB: 1024 };
// As the worker converts sources: distances to external triangles only.
const suzanneGrid = nano.convert(suzannePositions, suzanneSettings, true);
const boxPositions = boxTriangles(.6, .5, .4);
const boxSettings = { voxelSize: .6 / 48, previewVoxelSize: .6 / 24, exportVoxelSize: .6 / 24, bandVoxels: 4, memoryLimitMB: 1024 };
const boxGrid = nano.convert(boxPositions, boxSettings, true);

const volume = (id, matrix = new Matrix4(), blend = .25, operation = 'union', source = 'suzanne') => ({ id, kind: 'sdf-volume', matrix: matrix.toArray(),
  parameters: { blend, operation }, volume: source === 'suzanne'
    ? { source: { key: 'capped-suzanne', positions: suzannePositions, grid: suzanneGrid }, fields: [], settings: suzanneSettings }
    : { source: { key: 'capped-box', positions: boxPositions, grid: boxGrid }, fields: [], settings: boxSettings } });
const sphere = (id, radius, x, y = 0, z = 0, blend = .25, operation = 'union') => ({ id, kind: 'sdf-sphere',
  matrix: new Matrix4().makeScale(radius, radius, radius).setPosition(x, y, z).toArray(), parameters: { blend, operation } });
const job = (objects, extra = {}) => ({ objects, quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true, ...extra });
const digest = buffers => buffers.map(buffer => [buffer.id, createHash('sha256').update(buffer.vertices).update(buffer.index ?? new Uint8Array()).digest('hex'),
  buffer.vertices.length, buffer.index?.length ?? 0]);

function assertIdentical(name, objects, extra = {}) {
  const exact = executeVolumeJob(rust, nano, job(objects, { ...extra, exactExtension: true }));
  const capped = executeVolumeJob(rust, nano, job(objects, extra));
  assert.deepEqual(digest(capped), digest(exact), `${name}: capped extension must reproduce exact output bytes.`);
  assert(exact.some(buffer => buffer.vertices.length), `${name}: the fixture must produce geometry.`);
  const metrics = capped.find(buffer => buffer.volume)?.volume.metrics;
  assert.equal(metrics.extensionFallbacks, 0, `${name}: the sign margin must hold without an exact fallback.`);
  return metrics;
}

test('the capped kernel answers exactly below each cap and at least the cap beyond it', () => {
  const points = [];
  for (let x = -2; x <= 2; x += .25) for (let y = -1.5; y <= 1.5; y += .5) for (let z = -1.5; z <= 1.5; z += .75) points.push(x, y, z);
  const queries = new Float32Array(points), count = queries.length / 3;
  const exact = nano.sampleExtended(suzanneGrid, queries, suzannePositions, 512);
  for (const level of [.05, .3, .6, Infinity]) {
    const caps = new Float32Array(count).fill(level), capped = nano.sampleExtended(suzanneGrid, queries, suzannePositions, 512, caps);
    for (let i = 0; i < count; i++) {
      if (exact[i] < level) assert.equal(capped[i], exact[i], `sample ${i} below cap ${level} must be exact`);
      else assert(capped[i] >= Math.fround(level) && capped[i] <= exact[i] + 1e-6, `sample ${i} must stay between the cap and its exact distance`);
    }
  }
  const nan = nano.sampleExtended(suzanneGrid, queries, suzannePositions, 512, new Float32Array(count).fill(NaN));
  assert.deepEqual(nan, exact, 'NaN caps mean exact answers');
  assert.throws(() => nano.sampleExtended(suzanneGrid, queries, suzannePositions, 512, new Float32Array(count - 1)), /one value per sample/);
});

test('a cap at or below the stored band value still answers exactly beneath it', () => {
  // Trilinear band values near the band's outer edge can exceed the exact
  // distance, so a stored value that reaches the cap is not itself an answer.
  const points = [];
  for (let y = -1.2; y <= 1.2; y += .007) for (let x = -1.6; x <= 1.6; x += .007) points.push(x, y, .05);
  const queries = new Float32Array(points), stored = nano.sample(suzanneGrid, queries);
  const exact = nano.sampleExtended(suzanneGrid, queries, suzannePositions, 512);
  const capped = nano.sampleExtended(suzanneGrid, queries, suzannePositions, 512, stored);
  let overshoots = 0;
  for (let i = 0; i < stored.length; i++) {
    if (stored[i] > 0 && exact[i] < stored[i]) overshoots++;
    if (stored[i] > 0 && exact[i] >= stored[i]) assert(capped[i] >= stored[i] && capped[i] <= exact[i], `sample ${i} must stay between its cap and exact distance`);
    else assert.equal(capped[i], exact[i], `sample ${i} must be exact`);
  }
  assert(overshoots > 0, 'The slab must include band values above their exact distances.');
});

test('one interior cap bounds every saturated negative sample', () => {
  const points = [];
  for (let x = -.9; x <= .9; x += .06) for (let y = -.6; y <= .6; y += .1) for (let z = -.5; z <= .5; z += .1) points.push(x, y, z);
  const queries = new Float32Array(points), exact = nano.sampleExtended(suzanneGrid, queries, suzannePositions, 512);
  let interior = 0;
  for (const level of [.03, .1, .25]) {
    const capped = nano.sampleExtended(suzanneGrid, queries, suzannePositions, 512, undefined, level);
    for (let i = 0; i < exact.length; i++) {
      if (exact[i] < -level) { interior++; assert(capped[i] <= -Math.fround(level) && capped[i] >= exact[i] - 1e-6, `sample ${i} must stay between -cap and its exact distance`); }
      else assert.equal(capped[i], exact[i], `sample ${i} above -${level} must be exact`);
    }
  }
  assert(interior > 0, 'The grid must reach Suzanne\'s interior.');
});

test('capped far-field queries reproduce the archived Suzanne-plus-sphere fixture byte for byte', () => {
  for (let round = 0; round < 3; round++) {
    const metrics = assertIdentical(`fixture pose ${round}`, [volume('suzanne'), sphere('ball', .35, -.7254 + round * .01)]);
    assert(metrics.extensionCapped > 0, 'The far field must actually be capped.');
    assert(metrics.extensionSkipped > 0, 'Blocks far from the surface must be skipped.');
  }
});

test('a Suzanne-sized sphere moving through Suzanne stays byte identical in both operand orders', () => {
  for (const x of [-1.5, -.75, 0]) {
    const first = assertIdentical(`Suzanne first, x=${x}`, [volume('a-suzanne'), sphere('b-sphere', 1, x, .1)]);
    const second = assertIdentical(`sphere first, x=${x}`, [sphere('a-sphere', 1, x, .1), volume('b-suzanne')]);
    assert(first.extensionCapped > 0 && second.extensionCapped > 0);
  }
});

test('a lone blended volume, operators and several volumes keep exact output', () => {
  assertIdentical('lone blended Suzanne', [volume('suzanne', new Matrix4(), .4)]);
  assertIdentical('Suzanne with a soft subtraction', [volume('a-suzanne'), sphere('b-cutter', .3, .2, .2, .55, .25, 'subtract'), sphere('c-ball', .5, -1.1)]);
  assertIdentical('Suzanne with a soft intersection', [volume('a-suzanne'), sphere('b-keep', 1.1, .3, 0, 0, .2, 'intersect')]);
  assertIdentical('two volumes and a sphere', [volume('a-suzanne'), volume('b-box', new Matrix4().makeTranslation(1.05, 0, 0), .25, 'union', 'box'), sphere('c-ball', .5, -1.2)]);
  assertIdentical('mirrored nonuniform Suzanne', [volume('a-suzanne', new Matrix4().makeScale(-1.2, .8, 1.1)), sphere('b-ball', .6, 1.3)]);
});

test('skipped blocks stay exact far from the origin and under stretch', () => {
  // Float32 coordinates are coarsest far from the origin; the margin's absolute term covers them.
  const far = new Matrix4().makeTranslation(1000, -250, 40);
  assertIdentical('translated far away', [volume('a-suzanne', far), sphere('b-ball', .8, 999, -250, 40.1)]);
  assertIdentical('stretched and rotated', [volume('a-suzanne', new Matrix4().makeRotationY(.7).multiply(new Matrix4().makeScale(1.5, .7, 1.2))), sphere('b-ball', .5, 1.3, .2)]);
});

test('operators acting on capped interior samples keep exact output', () => {
  // Soft cuts deep inside Suzanne read interior distances that the cap bounds.
  assertIdentical('soft interior cavity', [volume('a-suzanne'), sphere('b-cavity', .25, 0, 0, 0, .3, 'subtract'), sphere('c-ball', .6, -1.2)]);
  assertIdentical('two soft operators', [volume('a-suzanne'), sphere('b-cut', .3, .1, .1, .2, .25, 'subtract'),
    sphere('c-keep', .9, 0, 0, 0, .2, 'intersect'), sphere('d-ball', .6, 1.2)]);
  assertIdentical('hard interior cut', [volume('a-suzanne'), { ...sphere('b-hard', .3, 0, 0, 0, .25, 'subtract'), parameters: { blend: .25, operation: 'subtract', hardCut: true } }]);
});

test('export quality and forced exact recomputation also stay byte identical', () => {
  assertIdentical('export quality', [volume('a-suzanne'), sphere('b-ball', .8, -1.2)], { quality: 'export' });
  const metrics = assertIdentical('minimal slack', [volume('a-suzanne'), sphere('b-ball', 1, -.75, .1)], { extensionSlack: 1e-9 });
  assert(metrics.extensionRecomputed > 0, 'Minimal slack must exercise the exact stencil recomputation.');
});

test('a lone volume moved or rotated rigidly reuses its local mesh, which equals a fresh computation', () => {
  const pose = (x, angle, scale = 1) => new Matrix4().makeRotationY(angle).setPosition(x, .3, -.2).multiply(new Matrix4().makeScale(scale, scale, scale));
  const bytes = buffers => buffers.map(buffer => [buffer.id, Buffer.from(buffer.vertices.buffer, buffer.vertices.byteOffset, buffer.vertices.byteLength).toString('base64'),
    buffer.index ? Buffer.from(buffer.index.buffer, buffer.index.byteOffset, buffer.index.byteLength).toString('base64') : null]);
  const run = (matrix, extra = {}) => executeVolumeJob(rust, nano, job([volume('lone-suzanne', matrix)], extra));
  const first = run(pose(5, .3));
  const moved = run(pose(-2.25, 1.1));
  assert.equal(moved.find(buffer => buffer.volume).volume.metrics.rigidReused, 1, 'A rigid move reuses the mesh.');
  assert.deepEqual(bytes(moved), bytes(first), 'Local-space output does not depend on pose.');
  // A different job key forces recomputation at the new pose; it must match.
  const fresh = run(pose(-2.25, 1.1), { exactExtension: true });
  assert.equal(fresh.find(buffer => buffer.volume).volume.metrics.rigidReused, 0);
  assert.deepEqual(bytes(fresh), bytes(moved));
  const scaled = run(pose(-2.25, 1.1, 1.2));
  assert.equal(scaled.find(buffer => buffer.volume).volume.metrics.rigidReused, 0, 'A new scale is recomputed.');
  const blended = executeVolumeJob(rust, nano, job([volume('lone-suzanne', pose(0, 0)), sphere('touching', .5, .9)]));
  assert.equal(blended.find(buffer => buffer.volume).volume.metrics.rigidReused, 0, 'Blended volumes are not lone.');
});

test('results kept between poses reproduce a cold computation byte for byte', () => {
  const scenes = {
    'small sphere moving past Suzanne': k => [volume('k-suzanne'), sphere('k-ball', .35, -.95 + k * .04, .1)],
    'Suzanne-sized sphere moving': k => [volume('k-suzanne'), sphere('k-ball', 1, -1.1 + k * .05, .1)],
    'Suzanne moving past a fixed sphere': k => [volume('k-suzanne', new Matrix4().makeTranslation(k * .03, 0, 0)), sphere('k-ball', .4, -1.05)],
    'sphere moving with a soft cut present': k => [volume('k-suzanne'), sphere('k-cut', .2, .4, .3, .5, .2, 'subtract'), sphere('k-ball', .3, -.9 + k * .04)],
    'interior cavity moving': k => [volume('k-suzanne'), sphere('k-cavity', .25, k * .03, 0, 0, .3, 'subtract'), sphere('k-ball', .6, -1.2)],
  };
  for (const [name, scene] of Object.entries(scenes)) {
    clearVolumeCaches();
    for (let k = 0; k < 5; k++) {
      const warm = digest(executeVolumeJob(rust, nano, job(scene(k))));
      clearVolumeCaches();
      const cold = digest(executeVolumeJob(rust, nano, job(scene(k))));
      assert.deepEqual(warm, cold, `${name}, pose ${k}: kept results must not change the output`);
      // Rebuild the warm state: every earlier pose, in order.
      for (let j = 0; j <= k; j++) executeVolumeJob(rust, nano, job(scene(j)));
    }
  }
});

test('chunked meshing produces exactly the triangles of one whole-grid mesh', () => {
  // The same triangles bit for bit, in chunk order rather than grid order.
  const triangleSet = buffers => buffers.flatMap(buffer => {
    const v = buffer.vertices, index = buffer.index ?? Uint32Array.from({ length: v.length / 6 }, (_, i) => i), list = [];
    for (let t = 0; t < index.length; t += 3) {
      const corners = [0, 1, 2].map(k => Array.from(new Uint32Array(Float32Array.from(v.subarray(index[t + k] * 6, index[t + k] * 6 + 6)).buffer)).join(','));
      const first = corners.indexOf([...corners].sort()[0]);
      list.push(`${buffer.id}|${[0, 1, 2].map(k => corners[(first + k) % 3]).join('|')}`);
    }
    return list;
  }).sort();
  const scenes = [[volume('c-suzanne'), sphere('c-ball', .35, -.72)], [volume('c-suzanne'), sphere('c-ball', 1, -1, .1)],
    [volume('c-suzanne', new Matrix4().makeScale(-1.2, .8, 1.1)), sphere('c-ball', .6, 1.3)],
    [volume('c-suzanne'), sphere('c-cut', .3, .2, .2, .55, .25, 'subtract'), sphere('c-ball', .5, -1.1)]];
  try {
    for (const scene of scenes) {
      setMeshChunkCells(1e6); clearVolumeCaches();
      const whole = triangleSet(executeVolumeJob(rust, nano, job(scene)));
      setMeshChunkCells(16); clearVolumeCaches();
      const chunked = triangleSet(executeVolumeJob(rust, nano, job(scene)));
      assert(whole.length > 1000);
      assert.deepEqual(chunked, whole);
    }
  } finally { setMeshChunkCells(16); }
});

// Connected shells of the output, welded by position; negative signed volume marks a sealed cavity.
function cavities(buffers) {
  const position = [], corners = [];
  for (const buffer of buffers) {
    const base = position.length / 3;
    for (let i = 0; i < buffer.vertices.length; i += 6) position.push(buffer.vertices[i], buffer.vertices[i + 1], buffer.vertices[i + 2]);
    for (const i of buffer.index ?? Uint32Array.from({ length: buffer.vertices.length / 6 }, (_, k) => k)) corners.push(base + i);
  }
  const weld = new Map(), id = Int32Array.from({ length: position.length / 3 }, (_, i) => {
    const key = `${position[i * 3]},${position[i * 3 + 1]},${position[i * 3 + 2]}`;
    if (!weld.has(key)) weld.set(key, weld.size); return weld.get(key); });
  const parent = Int32Array.from({ length: weld.size }, (_, i) => i), find = x => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  for (let t = 0; t < corners.length; t += 3) { const a = find(id[corners[t]]); parent[find(id[corners[t + 1]])] = a; parent[find(id[corners[t + 2]])] = a; }
  const volume = new Map();
  for (let t = 0; t < corners.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => position.slice(corners[t + k] * 3, corners[t + k] * 3 + 3)), root = find(id[corners[t]]);
    volume.set(root, (volume.get(root) ?? 0) + (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6);
  }
  return [...volume.values()].filter(v => v < 0).length;
}

test('a soft cut near Suzanne\'s eye seals no bubble along internal shells', () => {
  // Eye-socket caps and eyeball backs lie inside the union; distances to them
  // used to carve a groove ring and seal a cavity at this pose and blend.
  const cut = [volume('a-suzanne', new Matrix4(), .1), sphere('b-cut', .15, .257, .17, .62, .1, 'subtract')];
  const buffers = executeVolumeJob(rust, nano, job(cut)).filter(buffer => buffer.vertices.length);
  assert.equal(cavities(buffers), 0);
  assertIdentical('soft cut near the eye', cut);
});

test('a drag preview samples volumes more coarsely by its factor', () => {
  const objects = [volume('a-suzanne'), sphere('b-ball', .35, -.95, .1)];
  const cells = interactive => executeVolumeJob(rust, nano, job(objects, interactive ? { interactive } : {})).find(buffer => buffer.volume).volume.metrics.cells;
  const settled = cells(0), drag = cells(1.5), slow = cells(3);
  assert(drag < settled * .45 && slow < drag * .2, `cells ${settled}, ${drag}, ${slow}`);
  assert.equal(cells(100), cells(4), 'The factor is bounded.');
});
