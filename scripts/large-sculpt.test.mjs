import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { sculptTriangles } from './sculpt-fixture.mjs';
import { icosphereTriangles } from './volume-experiment-fixtures.mjs';

// One large sculpt, up to two million triangles, converts: the kernel's
// trees were made leaner for it (rust/src/volume.rs Bvh::new, and the list
// of a source's outer parts), which must leave every grid as it was, to the
// last byte. Anything larger is refused with its numbers before the kernel
// is asked.
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel, conversionInstanceBytes } = await load('volume-kernel');
const { executeVolumeJob, clearVolumeCaches } = await load('volume');
const { prepareVolumeConversion } = await load('volume-conversion');
const { volumeTextureData } = await load('volume-texture');
const { VOLUME_TRIANGLE_LIMIT, MAX_NATIVE_VOLUME_MB } = await load('volume-types');
const { STL_TRIANGLE_LIMIT } = await load('stl');
const { createHistory } = await load('history');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const fresh = async () => { const wasm = await instantiateVolumeKernel(bytes); return { wasm, nano: createVolumeKernel(wasm) }; };
const sha = data => createHash('sha256').update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest('hex');
const MiB = 1024 ** 2;
const across = positions => {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { low[i % 3] = Math.min(low[i % 3], positions[i]); high[i % 3] = Math.max(high[i % 3], positions[i]); }
  return Math.max(...high.map((value, axis) => value - low[axis]));
};
// A detail preset's settings: `samples` across the mesh's longest side.
const detail = (positions, samples) => { const voxelSize = across(positions) / samples;
  return { voxelSize, previewVoxelSize: voxelSize, exportVoxelSize: voxelSize, bandVoxels: 4, memoryLimitMB: MAX_NATIVE_VOLUME_MB }; };

// The grids of the build before the trees were made leaner (commit 42fa3e0),
// as SHA-256: `convert` at 96, 128 and 192 samples across, as a source
// (parts buried in other shells left out of its distances) or plainly.
// Suzanne's as a source were recorded again when a triangle whose corner
// pokes out of another shell stopped being left out whole (rust/src/volume.rs
// external_decisions): at 96 across, 31 of her 621,108 nodes, by at most
// 0.033 voxels, near her eye rings. The others are as they were.
const BEFORE = {
  suzanne: { source: ['04e5fdb9a914ea0a453ecb7ac8dec9245a4a99c256cb6b991a6b75459623e297', '6eefc3b04da73be9cfa3ea503278cc362c02c26cd4d0dbfcf2af6218763669ee', 'f82cb56ee8d811c68b032bb11a30e62aba238be1b54a5815fbdbe18d041930c7'] },
  icosphere: { plain: ['77c4ef10b0a2758fa03f875d30d8d84a33405cba5d3a0617646a1745448d1bed', 'bde57bf571e5b848e3457f758508fa13dc8b3b7c58f85b9d9d8ae3f848c92d45', '34742ba03ef2d10677ca09fcbdc6691bd8de19612767a213dea814ae2f4a4a44'],
    source: ['77c4ef10b0a2758fa03f875d30d8d84a33405cba5d3a0617646a1745448d1bed', 'bde57bf571e5b848e3457f758508fa13dc8b3b7c58f85b9d9d8ae3f848c92d45', '34742ba03ef2d10677ca09fcbdc6691bd8de19612767a213dea814ae2f4a4a44'] },
  sculpt: { source: ['30f2fc0bc8ae99076987d0c5b39e5310da4e9ae669d107159c59ce4a84b516a0', '956548fefcfb6265953b7205be65f446c1e87d9c3889a24372f9c219b0381326', 'efcbb7d73e482bb72471490f7ed0f0b0d2cacdb9b3db2e6fc4f9b1fdb3ff59e4'] },
};
test('the grids of Suzanne, an icosphere and an 82k-triangle sculpt are the grids made before the trees were leaner', async () => {
  const suzanne = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
  const packed = new Float32Array(suzanne.buffer.slice(suzanne.byteOffset, suzanne.byteOffset + suzanne.byteLength));
  const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
  const meshes = { suzanne: repairMesh({ positions: raw }).positions, icosphere: icosphereTriangles(1, 5), sculpt: sculptTriangles(6) };
  for (const [name, kinds] of Object.entries(BEFORE)) for (const [kind, digests] of Object.entries(kinds)) {
    for (const [i, samples] of [96, 128, 192].entries()) {
      const { nano } = await fresh();
      assert.equal(sha(nano.convert(meshes[name], detail(meshes[name], samples), kind === 'source')), digests[i], `${name}, ${samples} across, ${kind}`);
    }
  }
});

// The sculpt of 1.31 million triangles, converted at Fine once for the tests
// that follow, on the instance they carry on with: about 10 s on one thread
// (6 of them deciding which triangles lie buried in grooves), and 3 s to
// make the sculpt.
let large;
const largeSculpt = () => large ??= (async () => {
  const positions = sculptTriangles(8), settings = detail(positions, 128), { wasm, nano } = await fresh();
  const reckoned = nano.conversionBytes(positions, settings);
  wasm.esper_heap_peak(1);
  const grid = nano.convert(positions, settings, true);
  return { positions, settings, wasm, nano, grid, reckoned, peak: wasm.esper_heap_peak(0), kernelReckoned: wasm.nv_peak_bytes(), linear: wasm.memory.buffer.byteLength };
})();
test('a sculpt of 1.31 million triangles converts at Fine within what the kernel reckons for it', async () => {
  const { positions, wasm, nano, grid, reckoned, peak, kernelReckoned, linear } = await largeSculpt(), triangles = positions.length / 9;
  assert.equal(triangles, 1_310_720);
  // The grid the build before makes of it with nothing changed but its
  // limit of a million triangles (the base kernel, limits raised).
  assert.equal(sha(grid), 'b6f5b775ef382254cc9e4adb550601697cbbcfd1f65cb972489519e69ed4429c');
  assert.ok(nano.encloses(grid));
  // Measured: 420 bytes a triangle at the most (736 before the trees were
  // leaner), the mesh's coordinates (36) included; the kernel reckons 512
  // beside them (TRIANGLE_BYTES), and a job is told no less than the kernel
  // checks (its own copy of the mesh too).
  assert.ok(peak / triangles < 460, `${(peak / triangles).toFixed(0)} bytes a triangle at the most`);
  assert.ok(peak < kernelReckoned, 'the kernel reckoned more than it held');
  assert.ok(reckoned >= kernelReckoned && reckoned < kernelReckoned + 4 * MiB, 'a job is told what the kernel reckons');
  // What the helpers that share a conversion are counted by (chunk-helpers.ts):
  // no instance grows past it, at this detail (563 MiB) or converting again
  // at a finer one, which takes room beside what the first left (663 MiB of
  // 683; 7 s more).
  const most = conversionInstanceBytes(positions.byteLength);
  assert.ok(linear <= most, `${Math.round(linear / MiB)} MiB of linear memory`);
  assert.ok(nano.convert(positions, detail(positions, 192), true).byteLength > grid.byteLength);
  assert.ok(wasm.memory.buffer.byteLength <= most, `${Math.round(wasm.memory.buffer.byteLength / MiB)} MiB of linear memory after a finer detail`);
});

test('a sculpt of 1.31 million triangles is cut by a sphere, hard and blended, on the instance that converted it', async () => {
  // What a conversion alone never reaches above a million triangles: the
  // field's own check of the triangle limit, the tree its exact distances
  // are read from, and the distances beyond the stored band that a blend
  // needs. About 4 s, the display's detail a half of the grid's.
  const { positions, settings, wasm, nano, grid } = await largeSculpt(), size = across(positions);
  const sculpt = { id: 'sculpt', kind: 'sdf-volume', matrix: new THREE.Matrix4().toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: 'large-sculpt', positions, grid }, fields: [], settings: { ...settings, previewVoxelSize: settings.voxelSize * 2 } } };
  const cutter = blend => ({ id: 'cutter', kind: 'sdf-sphere', matrix: new THREE.Matrix4().makeScale(.4, .4, .4).setPosition(size * .45, 0, 0).toArray(),
    parameters: { blend, operation: 'subtract' } });
  clearVolumeCaches();
  const whole = executeVolumeJob(rust, nano, { objects: [sculpt], settings: { resolution: 1, decimation: 0 }, indexed: true })[0].index.length;
  for (const blend of [0, .15]) {
    const [cut] = executeVolumeJob(rust, nano, { objects: [sculpt, cutter(blend)], settings: { resolution: 1, decimation: 0 }, indexed: true });
    assert.ok(cut.index.length > 100_000 * 3 && cut.index.length !== whole, `blend ${blend}: ${cut.index.length / 3} triangles of the cut form`);
  }
  // Measured: 663 MiB, what the two conversions left it at.
  assert.ok(wasm.memory.buffer.byteLength < 768 * MiB, `${Math.round(wasm.memory.buffer.byteLength / MiB)} MiB of linear memory`);
  clearVolumeCaches();
});

test('the display\'s textures of a sculpt of 1.31 million triangles are built on an instance of their own', async () => {
  // As the texture worker builds them (volume-texture-worker.ts): the tree of
  // every triangle readied and kept, then the stored values near the surface
  // and the exact distance beyond. About 2 s.
  const { positions, grid } = await largeSculpt(), { wasm, nano } = await fresh(), cap = across(positions) * .1;
  nano.keepExtensionTrees(true); nano.prepareExtension(positions);
  const { near, far } = volumeTextureData(nano, grid, positions, cap);
  assert.ok(near.texels.length > 1_000_000 && far.texels.length > 100_000);
  // Outside at the lattice's first corner, by the cap or more; inside at its middle.
  const middle = (Math.floor(far.counts[2] / 2) * far.counts[1] + Math.floor(far.counts[1] / 2)) * far.counts[0] + Math.floor(far.counts[0] / 2);
  assert.equal(THREE.DataUtils.fromHalfFloat(far.texels[0]), 1); assert.equal(THREE.DataUtils.fromHalfFloat(far.texels[middle]), -1);
  // Measured: 262 MiB (421 MB for 1.97 million triangles), a tree of every
  // triangle and no more.
  assert.ok(wasm.memory.buffer.byteLength < 384 * MiB, `${Math.round(wasm.memory.buffer.byteLength / MiB)} MiB of linear memory`);
});

test('a deleted mesh of the most triangles an import takes stays in undo', () => {
  // Its positions and normals, 72 bytes a triangle, held by undo alone once it is deleted.
  const buffers = {}, scene = { mesh: true };
  const history = createHistory(() => ({ ...scene }), state => Object.assign(scene, state), state => String(state.mesh),
    state => ({ bytes: 64, resources: new Map(state.mesh ? [[buffers, STL_TRIANGLE_LIMIT * 72]] : []) }));
  history.begin(); scene.mesh = false; history.commit();
  assert.ok(history.memoryBytes >= STL_TRIANGLE_LIMIT * 72 && history.memoryBytes <= history.memoryLimitBytes);
  assert.ok(history.canUndo); history.undo(); assert.equal(scene.mesh, true);
});

test('the triangle limit is two million wherever it is kept', async () => {
  const { wasm } = await fresh();
  assert.equal(VOLUME_TRIANGLE_LIMIT, 2_000_000);
  assert.equal(wasm.nv_triangle_limit(), VOLUME_TRIANGLE_LIMIT);
  assert.equal(STL_TRIANGLE_LIMIT, VOLUME_TRIANGLE_LIMIT);
});

const refusal = { message: /^This mesh has 2,000,001 triangles; To SDF takes up to 2,000,000\. Decimate it to about two million first \(in ZBrush: Decimation Master\)\. That still holds more detail than To SDF's grid stores\.$/ };
test('To SDF refuses a mesh over two million triangles with its numbers, before any worker is asked', async () => {
  // Counted from its index: three corners stand for all of them.
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 2]), 3))
    .setIndex(new THREE.BufferAttribute(new Uint32Array((VOLUME_TRIANGLE_LIMIT + 1) * 3), 1));
  const mesh = new THREE.Mesh(geometry); mesh.userData.kind = 'stl';
  let asked = 0;
  await assert.rejects(prepareVolumeConversion(mesh, [mesh], { resolution: 1, decimation: 0 }, { run: async () => { asked++; return []; } }, 'convert'), refusal);
  assert.equal(asked, 0); assert.equal(mesh.userData.kind, 'stl');
  geometry.dispose(); mesh.material.dispose();
});

test('a job refuses a source over two million triangles with its numbers, and the kernel without a trap', async () => {
  // Never read: the count alone refuses it.
  const positions = new Float32Array((VOLUME_TRIANGLE_LIMIT + 1) * 9), settings = detail(new Float32Array([0, 0, 0, 2, 2, 2]), 96);
  const { wasm, nano } = await fresh();
  let converted = 0;
  const counting = Object.assign(Object.create(nano), { convert: (...given) => { converted++; return nano.convert(...given); } });
  const job = { objects: [{ id: 'sculpt', kind: 'sdf-volume', matrix: new THREE.Matrix4().toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: 'too-many', positions }, fields: [], settings } }], settings: { resolution: 1, decimation: 0 }, indexed: true, convertOnly: true };
  clearVolumeCaches();
  assert.throws(() => executeVolumeJob(rust, counting, job), refusal);
  assert.equal(converted, 0, 'said before the kernel is asked');
  // The kernel itself, asked all the same: its own sentence, and it carries on.
  const pointer = wasm.nv_alloc(72);
  assert.equal(wasm.nv_from_mesh_external(pointer, VOLUME_TRIANGLE_LIMIT + 1, settings.voxelSize, 4, MAX_NATIVE_VOLUME_MB * MiB), 0);
  assert.equal(wasm.nv_status(), 2);
  wasm.nv_free(pointer, 72);
  assert.equal(nano.conversionBytes(positions, settings), null, 'nothing reckoned for a mesh it refuses');
  const box = icosphereTriangles(1, 2);
  assert.ok(nano.convert(box, detail(box, 32), true).byteLength > 0, 'the kernel converts the next mesh');
});

test('a conversion that cannot have its memory says how much it needs, and advises a larger allowance only where one would do', () => {
  const positions = icosphereTriangles(1, 2), matrix = new THREE.Matrix4().toArray();
  // A kernel that reckons `needed` bytes for any conversion, and converts nothing.
  const reckoning = needed => ({ memoryBytes: 0, peakBytes: 0, conversionBytes: () => needed,
    convert() { throw new Error('the kernel was asked'); }, clearFieldCaches() {} });
  const volume = (id, memoryLimitMB, grid) => ({ id, kind: 'sdf-volume', matrix, parameters: { blend: 0, operation: 'union' },
    volume: { source: { key: `${id}-${memoryLimitMB}`, positions, ...(grid ? { grid } : {}) }, fields: [], settings: { ...detail(positions, 32), memoryLimitMB } } });
  // `held`: megabytes of another converted mesh's grid that the scene holds.
  const refused = (needed, memoryLimitMB, held = 0) => { clearVolumeCaches();
    const objects = [volume('mesh', memoryLimitMB), ...(held ? [volume('other', memoryLimitMB, new Uint8Array(held * MiB))] : [])];
    try { executeVolumeJob(rust, reckoning(needed), { objects, settings: { resolution: 1, decimation: 0 }, indexed: true, convertOnly: true }); }
    catch (error) { return error.message; }
    assert.fail('the conversion was not refused'); };
  // Within what a larger allowance gives: say so.
  assert.match(refused(900 * MiB, 1024), /^Converting this mesh at this detail needs about 900 MB, and its RAM allowance leaves \d+ MB\. Increase RAM allowance, or lower the detail\.$/);
  // Past the kernel's two gigabytes: no allowance helps.
  const beyond = refused(2500 * MiB, 1024);
  assert.match(beyond, /^Converting this mesh at this detail needs about 2,500 MB; the converter works within 2,048 MB, whatever the RAM allowance\. Lower the detail, or decimate the mesh\.$/);
  // At the largest allowance already, the rest held by the scene: none to advise.
  const crowded = refused(1900 * MiB, 4096, 512);
  assert.match(crowded, /^Converting this mesh at this detail needs about 1,900 MB, and 1,7\d\d MB is free even at the largest RAM allowance\. Lower the detail, decimate the mesh, or keep fewer large converted meshes in the scene\.$/);
  for (const message of [beyond, crowded]) assert.doesNotMatch(message, /[Ii]ncrease/);
});

test('the kernel refuses a conversion past its two gigabytes without advising a larger allowance', async () => {
  // Its callers' buffers count against the ceiling: 2,000 MiB of them asked
  // for (never written), then a small mesh at the largest allowance.
  const { wasm, nano } = await fresh(), held = [];
  for (let i = 0; i < 20; i++) { const pointer = wasm.nv_alloc(100 * MiB); assert.ok(pointer); held.push(pointer); }
  const positions = sculptTriangles(5);
  assert.throws(() => nano.convert(positions, detail(positions, 192), true),
    { message: /^Volume: Conversion needs more memory than the converter's two gigabytes leave free, whatever the RAM allowance\. Lower source detail, decimate the mesh, or keep fewer large converted meshes in the scene\.$/ });
  // An allowance below the ceiling that is too small is still said to be one.
  for (const pointer of held) wasm.nv_free(pointer, 100 * MiB);
  assert.throws(() => nano.convert(positions, { ...detail(positions, 192), memoryLimitMB: 32 }, true), /increase RAM allowance/);
  assert.ok(nano.convert(positions, detail(positions, 96), true).byteLength > 0);
});

test('what the kernel keeps of other meshes counts against its two gigabytes, and what it keeps of the mesh it converts does not', async () => {
  const { wasm, nano } = await fresh(), other = sculptTriangles(6), mesh = sculptTriangles(5), settings = detail(mesh, 128);
  const ceiling = /two gigabytes leave free/;
  // Kept of the other mesh once it is converted: its coordinates and the
  // record of its outer parts, 3 MiB.
  nano.convert(other, detail(other, 96), true);
  // Callers' buffers (never written) that leave the mesh's conversion a megabyte
  // more than the kernel reckons for it, less the record a job counts too.
  const held = [], room = 2048 * MiB - MiB - (nano.conversionBytes(mesh, settings) - mesh.length / 9 * 2);
  for (let left = room; left > 0; left -= 64 * MiB) { const size = Math.min(left, 64 * MiB), pointer = wasm.nv_alloc(size); assert.ok(pointer); held.push([pointer, size]); }
  assert.throws(() => nano.convert(mesh, settings, true), ceiling);
  // The other mesh forgotten, the same request converts; and again, with the
  // mesh's own outer parts kept (and its triangles read before the check).
  nano.clearFieldCaches();
  const grid = nano.convert(mesh, settings, true);
  assert.equal(sha(nano.convert(mesh, settings, true)), sha(grid));
  for (const [pointer, size] of held) wasm.nv_free(pointer, size);
});
