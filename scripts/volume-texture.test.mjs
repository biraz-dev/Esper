import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// A converted mesh's field as the GPU display samples it (src/volume-texture.ts):
// its grid's stored values near the surface, and beyond them a coarser
// lattice of the exact distance to its triangles, capped at the blends' reach.
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel, crispJoin } = await load('volume-kernel');
const { volumeTextureData, nearValues } = await load('volume-texture');
const { volumeParts, partsFor, PART_FLOATS } = await load('volume-parts');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
const size = [.6, .5, .4], positions = boxTriangles(...size), voxel = .6 / 48;
const grid = nano.convert(positions, { voxelSize: voxel, previewVoxelSize: voxel * 2, exportVoxelSize: voxel * 2, bandVoxels: 4, memoryLimitMB: 1024 }, true);
// The box's exact signed distance.
const boxDistance = p => {
  const q = p.map((v, axis) => Math.abs(v) - size[axis] / 2);
  return Math.hypot(...q.map(v => Math.max(v, 0))) + Math.min(Math.max(...q), 0);
};
const texel = (texture, i, j, k) => THREE.DataUtils.fromHalfFloat(texture.texels[(k * texture.counts[1] + j) * texture.counts[0] + i]);
const at = (texture, i, j, k) => [i, j, k].map((index, axis) => texture.origin[axis] + index * texture.spacing);

test('the near texture holds the grid\'s values at its nodes, over the band, and the band all round', () => {
  const { near } = volumeTextureData(nano, grid, positions, .1);
  const [, , , voxelSize, band] = [...nano.meta(grid).slice(3, 6), ...nano.meta(grid).slice(6)];
  assert.ok(Math.abs(near.spacing - voxelSize) < 1e-9, 'every node, at this size');
  assert.equal(near.band, band);
  assert.equal(near.texels.length, near.counts[0] * near.counts[1] * near.counts[2]);
  const points = [], indices = [];
  for (let k = 0; k < near.counts[2]; k += 3) for (let j = 0; j < near.counts[1]; j += 3) for (let i = 0; i < near.counts[0]; i += 3) {
    indices.push([i, j, k]); points.push(...at(near, i, j, k));
  }
  const sampled = nano.sample(grid, Float32Array.from(points));
  indices.forEach(([i, j, k], n) => assert.ok(Math.abs(texel(near, i, j, k) - sampled[n] / band) < 1 / 1024, `texel ${i} ${j} ${k}`));
  for (const i of [0, near.counts[0] - 1]) assert.equal(texel(near, i, near.counts[1] >> 1, near.counts[2] >> 1), 1, 'outside the domain: +band');
});

test('the far texture holds the exact distance, capped, over the domain grown by the cap', () => {
  const cap = .12, { near, far } = volumeTextureData(nano, grid, positions, cap);
  assert.equal(far.cap, cap);
  assert.ok(far.spacing >= 2 * near.spacing, 'coarser than the near texture');
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(far.origin[axis] <= near.origin[axis] + near.spacing - cap + 1e-6, 'it starts a cap before the domain');
    assert.ok(far.origin[axis] + (far.counts[axis] - 1) * far.spacing >= near.origin[axis] + (near.counts[axis] - 2) * near.spacing + cap - 1e-6, 'and ends a cap after it');
  }
  let checked = 0, beyond = 0;
  for (let k = 0; k < far.counts[2]; k++) for (let j = 0; j < far.counts[1]; j++) for (let i = 0; i < far.counts[0]; i++) {
    const p = at(far, i, j, k), exact = boxDistance(p), value = texel(far, i, j, k) * cap;
    const expected = Math.sign(exact) * Math.min(Math.abs(exact), cap);
    // Within the band the grid's interpolation, which rounds a box's edges a little.
    assert.ok(Math.abs(value - expected) < voxel, `at ${p.map(v => v.toFixed(3))}: ${value} against ${expected}`);
    checked++; if (Math.abs(exact) > 4 * voxel) beyond++;
  }
  assert.ok(beyond > checked / 4, 'most of the lattice lies beyond the band');
});

test('the far texture is built with room for the tree of a mesh of the most triangles a conversion takes', async () => {
  const { VOLUME_TRIANGLE_LIMIT } = await load('volume-types');
  // A kernel that notes what the distances beyond the band are asked with
  // (megabytes to work in), and answers the cap everywhere.
  let asked;
  const noting = { texture: (...given) => nano.texture(...given),
    sampleExtended(source, points, triangles, memoryLimitMB) { asked = { source, points, memoryLimitMB }; return new Float32Array(points.length / 3).fill(.1); } };
  volumeTextureData(noting, grid, positions, .1);
  // What the kernel counts before it builds the tree (volume-kernel.ts
  // sampleExtended): the grid, the points and their values and caps, and
  // 548 bytes a triangle, here of two million.
  const needed = asked.source.byteLength + asked.points.byteLength + asked.points.length / 3 * 8 + VOLUME_TRIANGLE_LIMIT * (36 + 512);
  assert.ok(asked.memoryLimitMB * 1024 ** 2 >= needed + 16 * 1024 ** 2, `${asked.memoryLimitMB} MB for ${Math.ceil(needed / 1024 ** 2)} MB and the grid of a large sculpt`);
});

// Two boxes with a slot between them as wide as the band and three voxels
// more each side: along its middle the distance folds (a crease of the field),
// which the far texture's coarse lattice blends away and reads low. That was
// the mark on a blended Suzanne's brow. Where a group's blends are wide, the
// near texture holds exact distances that far out instead (and inside, where asked).
test('where asked, the near texture holds exact distances out to a reach past its band, and the same bytes short of it', () => {
  const half = .15, gap = 2 * (4 + 3) * voxel, offsets = [-(half + gap / 2), half + gap / 2];
  const slot = new Float32Array(offsets.flatMap(x => Array.from(boxTriangles(2 * half, .4, .4), (v, i) => i % 3 === 0 ? v + x : v)));
  const slotGrid = nano.convert(slot, { voxelSize: voxel, previewVoxelSize: voxel * 2, exportVoxelSize: voxel * 2, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  const exact = p => Math.min(...offsets.map(x => { const q = [Math.abs(p[0] - x) - half, Math.abs(p[1]) - .2, Math.abs(p[2]) - .2];
    return Math.hypot(...q.map(v => Math.max(v, 0))) + Math.min(Math.max(...q), 0); }));
  const cap = .25, plain = volumeTextureData(nano, slotGrid, slot, cap), outside = 10 * voxel, inside = 6 * voxel;
  const wide = volumeTextureData(nano, slotGrid, slot, cap, undefined, undefined, undefined, false, [outside, inside]);
  const { near } = wide, band = near.band, reach = [outside + 2 * near.spacing, inside + 2 * near.spacing];
  assert.deepEqual(near.reach, reach, 'each side\'s reach, and two texels more');
  assert.deepEqual([near.origin, near.spacing, near.counts, near.band], [plain.near.origin, plain.near.spacing, plain.near.counts, plain.near.band], 'the same lattice: the same GPU memory');
  assert.deepEqual(wide.far, plain.far, 'the same far texture');
  let checked = 0, middle = 0;
  for (let k = 0; k < near.counts[2]; k++) for (let j = 0; j < near.counts[1]; j++) for (let i = 0; i < near.counts[0]; i++) {
    const t = (k * near.counts[1] + j) * near.counts[0] + i, before = texel(plain.near, i, j, k) * band, value = texel(near, i, j, k) * band;
    if (near.texels[t] !== plain.near.texels[t]) assert.ok(Math.abs(before) >= band - voxel - 1e-6, 'short of the band less a voxel, the same bytes');
    if (Math.abs(before) < band - voxel + 1e-6) continue;
    const p = at(near, i, j, k), d = exact(p), expected = Math.max(-reach[1], Math.min(reach[0], d));
    assert.ok(Math.abs(value - expected) <= Math.abs(expected) / 1024 + 1e-6, `at ${p.map(v => v.toFixed(3))}: ${value} against ${expected}`);
    checked++; if (Math.abs(p[0]) < voxel / 2 && Math.abs(p[1]) < .15 && Math.abs(p[2]) < .15) middle++;
  }
  assert.ok(checked > 1000 && middle > 100, `${checked} texels past the band checked, ${middle} on the slot's middle`);
  // Along the slot's middle the far texture reads the distance low; the near texture now holds it.
  const sample = (texture, scale, p) => {
    const c = p.map((v, axis) => (v - texture.origin[axis]) / texture.spacing), b = c.map(Math.floor), f = c.map((v, axis) => v - b[axis]);
    let value = 0;
    for (let n = 0; n < 8; n++) { const o = [n & 1, n >> 1 & 1, n >> 2 & 1]; value += o.reduce((w, bit, axis) => w * (bit ? f[axis] : 1 - f[axis]), 1) * texel(texture, b[0] + o[0], b[1] + o[1], b[2] + o[2]); }
    return value * scale;
  };
  let farError = 0, nearError = 0;
  for (let y = -.12; y <= .12; y += .013) for (let z = -.12; z <= .12; z += .017) {
    const p = [voxel * .3, y, z], d = exact(p);
    farError = Math.max(farError, Math.abs(sample(plain.far, cap, p) - d)); nearError = Math.max(nearError, Math.abs(sample(near, band, p) - d));
  }
  assert.ok(farError > voxel / 2, `the far texture reads the slot's middle ${farError.toFixed(4)} off`);
  assert.ok(nearError < voxel / 8, `the widened near texture ${nearError.toFixed(4)} off`);
  // None asked: the textures they always were, byte for byte.
  assert.deepEqual(volumeTextureData(nano, slotGrid, slot, cap, undefined, undefined, undefined, false, [0, 0]), plain);
  // Widened again from one widened before, farther or less far, the same texels as built afresh, its search only past
  // the reach it had (a kernel that counts the points it is asked about).
  let points = 0;
  const counting = { ...nano, texture: (...given) => nano.texture(...given), meta: (...given) => nano.meta(...given),
    sampleExtended: (...given) => { points += given[1].length / 3; return nano.sampleExtended(...given); } };
  // (Less the far texture's, which every build asks.)
  volumeTextureData(counting, slotGrid, slot, cap);
  const far = points; points = 0;
  const fresh = volumeTextureData(counting, slotGrid, slot, cap, undefined, undefined, undefined, false, [16 * voxel, 9 * voxel]), afresh = points - far;
  // Texels the far texture's exact distances hold past the reach (farFloor) are not searched: four voxels out, a
  // third of those past the band less a voxel outside (measured: 62,061 searched of 92,964; without it, all).
  points = 0;
  volumeTextureData(counting, slotGrid, slot, cap, undefined, undefined, undefined, false, [4 * voxel, 0]);
  const past = band - nano.meta(slotGrid)[6], outsidePast = plain.near.texels.filter(bits => THREE.DataUtils.fromHalfFloat(bits) * band >= past).length;
  assert.ok(points - far < outsidePast * .72, `four voxels out: searched ${points - far} of ${outsidePast} texels`);
  for (const [given, asked] of [[near, [16 * voxel, 9 * voxel]], [fresh.near, [10 * voxel, 6 * voxel]]]) {
    points = 0;
    const again = volumeTextureData(counting, slotGrid, slot, cap, undefined, undefined, undefined, false, asked, given);
    const expected = given === near ? fresh : wide;
    assert.deepEqual(again.near.reach, expected.near.reach);
    let differ = 0;
    for (let t = 0; t < again.near.texels.length; t++) if (again.near.texels[t] !== expected.near.texels[t]) differ++;
    assert.equal(differ, 0, `the same texels as built afresh (${asked.map(v => (v / voxel).toFixed(0))} voxels)`);
    if (given === near) assert.ok(points - far < afresh * .7, `searched ${points - far} points, against ${afresh} afresh`);
    else assert.equal(points - far, 0, 'and none at all for less');
  }
  // A coarser near texture (every second node, a smaller GPU): its reach two of its own texels more, and every
  // texel past its band the exact distance; short of it, the bytes it always had.
  const coarsePlain = volumeTextureData(nano, slotGrid, slot, cap, 40), coarse = volumeTextureData(nano, slotGrid, slot, cap, 40, undefined, undefined, false, [outside, inside]);
  assert.ok(coarse.near.spacing > 1.5 * voxel, `coarser: ${coarse.near.spacing / voxel} voxels`);
  assert.deepEqual(coarse.near.reach, [outside + 2 * coarse.near.spacing, inside + 2 * coarse.near.spacing]);
  let coarseChecked = 0;
  for (let k = 0; k < coarse.near.counts[2]; k++) for (let j = 0; j < coarse.near.counts[1]; j++) for (let i = 0; i < coarse.near.counts[0]; i++) {
    const t = (k * coarse.near.counts[1] + j) * coarse.near.counts[0] + i, before = texel(coarsePlain.near, i, j, k) * band;
    if (Math.abs(before) < band - voxel - 1e-6) { assert.equal(coarse.near.texels[t], coarsePlain.near.texels[t]); continue; }
    const d = exact(at(coarse.near, i, j, k)), expected = Math.max(-coarse.near.reach[1], Math.min(coarse.near.reach[0], d)), value = texel(coarse.near, i, j, k) * band;
    if (Math.abs(before) < band - 1e-6 && Math.abs(value - before) < 1e-9) continue;
    assert.ok(Math.abs(value - expected) <= Math.abs(expected) / 1024 + 1e-6, `coarse, at ${at(coarse.near, i, j, k)}: ${value} against ${expected}`);
    coarseChecked++;
  }
  assert.ok(coarseChecked > 100, `${coarseChecked} coarse texels past the band checked`);
});

// The texture worker (volume-texture-worker.ts) keeps the near texture it widened last and widens the next from it,
// only where it is the same grid and triangles, byte for byte: another source's, on the same lattice, would hand
// on its distances. Run here as the page runs it, with messages.
// (The worker's module, run once: its scope, and what it has told the page.)
let textureWorker;
async function runWorker() {
  if (!textureWorker) {
    const told = [];
    globalThis.self = { postMessage: message => told.push(message) };
    await load('volume-texture-worker');
    textureWorker = { scope: globalThis.self, told };
    delete globalThis.self;
    textureWorker.scope.onmessage({ data: { type: 'init', bytes: readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)) } });
  }
  return textureWorker;
}
test('the texture worker widens from the near texture it kept only for the same grid and triangles', async () => {
  const { scope: worker, told } = await runWorker(), send = async request => {
    const at = told.length;
    await worker.onmessage({ data: request });
    assert.equal(told.length, at + 1); assert.equal(told[at].type, 'result', told[at].error);
    return told[at].data;
  };
  // The box, and a box a little narrower: on the same lattice (the same grid, so the near textures line up).
  const narrower = positions.map((v, i) => i % 3 === 0 ? v * .99 : v), cap = .12, asked = [10 * voxel, 6 * voxel];
  const build = (id, triangles, near) => send({ type: 'build', id, grid: grid.slice(), triangles: triangles.slice(), cap, maxCount: 256, near });
  const direct = triangles => volumeTextureData(nano, grid, triangles, cap, 256, undefined, undefined, false, asked).near.texels;
  const box = await build(1, positions, asked);
  assert.ok(box.near.reach, 'widened');
  const other = await build(2, narrower, asked), expected = direct(narrower);
  let differ = 0;
  for (let t = 0; t < expected.length; t++) if (other.near.texels[t] !== expected[t]) differ++;
  assert.equal(differ, 0, 'another source\'s: as built afresh');
  // (And the two differ, so a texture handed on would show.)
  assert.ok(direct(positions).some((bits, t) => bits !== expected[t]));
  // The same again, farther: from the one kept, as built afresh.
  const again = await build(3, narrower, [14 * voxel, 8 * voxel]);
  assert.deepEqual(again.near.texels, volumeTextureData(nano, grid, narrower, cap, 256, undefined, undefined, false, [14 * voxel, 8 * voxel]).near.texels);
});

// (An IndexedDB as far as the store uses one, as grid-store.test.mjs's: records kept in a map, one for the file, as the
// worker keeps the store it opened. `restore` takes it away.)
const records = new Map(), facts = new Map();
function browserStore() {
  const request = run => { const handle = {}; setTimeout(() => { handle.result = run(); handle.onsuccess?.(); }, 0); return handle; };
  const db = { objectStoreNames: { contains: () => true }, close() {}, transaction() {
    const tx = { error: null };
    tx.objectStore = name => { const map = name === 'bytes' ? records : facts;
      return { get: key => request(() => map.get(key)), getAll: () => request(() => [...map.values()]), getAllKeys: () => request(() => [...map.keys()]),
        put: (value, key) => request(() => map.set(key, value)), delete: key => request(() => map.delete(key)) }; };
    setTimeout(() => setTimeout(() => tx.oncomplete?.(), 0), 0);
    return tx;
  } };
  const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  globalThis.indexedDB = { open() { const handle = { result: db }; setTimeout(() => handle.onsuccess?.(), 0); return handle; } };
  Object.defineProperty(navigator, 'storage', { value: { estimate: async () => ({ quota: 64 * 1024 ** 3, usage: 0 }) }, configurable: true });
  return { records, restore() {
    delete globalThis.indexedDB;
    if (storage) Object.defineProperty(navigator, 'storage', storage); else delete navigator.storage;
  } };
}
const settled = () => new Promise(resolve => setTimeout(resolve, 50));

// Textures built are kept in the browser (texture-store.ts) only once the page has drawn them: a build it drops for
// the next (a Blend dragged) is not written, so it does not push out grids, which cost more to make again.
test('the texture worker keeps in the browser only the builds the page draws', async () => {
  const { scope: worker, told } = await runWorker(), { records, restore } = browserStore();
  try {
    const build = async (id, cap) => {
      const at = told.length;
      await worker.onmessage({ data: { type: 'build', id, grid: grid.slice(), triangles: positions.slice(), cap, maxCount: 256, store: true } });
      assert.equal(told[at]?.type, 'result', told[at]?.error);
    };
    await build(20, .1); await settled();
    assert.equal(records.size, 0, 'not kept before the page draws it');
    worker.onmessage({ data: { type: 'keep', id: 20 } }); await settled();
    assert.equal(records.size, 1, 'kept once drawn');
    await build(21, .2);
    worker.onmessage({ data: { type: 'drop', id: 21 } }); await settled();
    assert.equal(records.size, 1, 'a build dropped is not kept');
    // (What it packed is let go once answered: an answer again keeps nothing.)
    worker.onmessage({ data: { type: 'keep', id: 21 } }); await settled();
    assert.equal(records.size, 1, 'let go once answered');
    // (And the one kept is read back.)
    await build(22, .1);
    assert.equal(told.at(-1).stored, true);
  } finally { restore(); }
});

// The near texture the worker keeps to widen from is one read back from the browser too, and it widens the next
// from it; told to forget, it does not. (A texel of the record read back is marked, a half float's last place
// off its exact distance: it shows in a build widened from that copy, and in none afresh.)
test('the texture worker widens from a near texture read back from the browser, until it is told to forget', async () => {
  const { packTextures, unpackTextures } = await load('texture-store');
  const { NEAR_TEXELS } = await load('volume-texture');
  const { scope: worker, told } = await runWorker(), { records, restore } = browserStore();
  const cap = .1, asked = [10 * voxel, 6 * voxel], farther = [14 * voxel, 8 * voxel];
  const build = async (id, near, store) => {
    const at = told.length;
    await worker.onmessage({ data: { type: 'build', id, grid: grid.slice(), triangles: positions.slice(), cap, maxCount: 256, near, ...(store ? { store: true } : {}) } });
    assert.equal(told[at]?.type, 'result', told[at]?.error);
    return told[at];
  };
  try {
    worker.onmessage({ data: { type: 'forget' } });
    await build(30, asked, true); worker.onmessage({ data: { type: 'keep', id: 30 } }); await settled();
    const [key, kept] = [...records].map(([key, packed]) => [key, unpackTextures(new Uint8Array(packed), cap, 256, NEAR_TEXELS, false, asked)]).find(([, kept]) => kept) ?? [];
    assert.ok(kept, 'kept in the browser');
    const { band, reach, texels } = kept.near, past = band - nano.meta(grid)[6];
    const t = texels.findIndex(bits => { const v = THREE.DataUtils.fromHalfFloat(bits) * band; return v > past && v < reach[0] * .9; });
    assert.ok(t >= 0);
    const marked = texels[t] + 1;
    texels[t] = marked; records.set(key, packTextures(kept).slice().buffer);
    worker.onmessage({ data: { type: 'forget' } });
    assert.equal((await build(31, asked, true)).stored, true, 'read back');
    assert.equal((await build(32, farther)).data.near.texels[t], marked, 'widened farther from the copy read back');
    worker.onmessage({ data: { type: 'forget' } });
    assert.notEqual((await build(33, farther)).data.near.texels[t], marked, 'once told to forget, afresh');
  } finally { restore(); }
});

// The boxes about the solid (volume-parts.ts) are worked out from the near texels; the page keeps those of the
// first texture on a lattice (volume-textures.ts). Widened or not, the same boxes, at every coarseness: else the
// one that came first stayed, and a widened texture's (tighter where coarse) could leave a thin part out.
test('a widened near texture gives the boxes about the solid its plain one gives, at every coarseness', () => {
  const half = .15, gap = 2 * (4 + 3) * voxel, offsets = [-(half + gap / 2), half + gap / 2];
  const slot = new Float32Array(offsets.flatMap(x => Array.from(boxTriangles(2 * half, .4, .4), (v, i) => i % 3 === 0 ? v + x : v)));
  const slotGrid = nano.convert(slot, { voxelSize: voxel, previewVoxelSize: voxel * 2, exportVoxelSize: voxel * 2, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  const strides = new Set();
  for (const nearTexels of [undefined, 40_000, 12_000, 4_000, 2_000, 800]) {
    const plain = volumeTextureData(nano, slotGrid, slot, .25, 256, nearTexels);
    const wide = volumeTextureData(nano, slotGrid, slot, .25, 256, nearTexels, undefined, false, [10 * voxel, 6 * voxel]);
    const stride = Math.round(plain.near.spacing / voxel);
    strides.add(stride);
    assert.ok(wide.near.reach, `${stride} voxels a texel: widened`);
    assert.deepEqual(volumeParts({ ...wide.near, texels: nearValues(wide.near) }), volumeParts({ ...plain.near, texels: nearValues(plain.near) }), `${stride} voxels a texel`);
  }
  assert.ok(strides.has(1) && [...strides].some(stride => stride >= 6), `strides ${[...strides]}`);
});

// The boxes as the worker works them out (volume-texture-worker.ts, with the grid's voxel the page sends in each
// build): about the solid where half a texel's diagonal is short of the band less a voxel (what widening leaves as
// it was), so at three voxels a texel (band 4); about the whole lattice past that, so at four and coarser. Widened
// or not, and read back from the browser, the same boxes.
test('the worker gives the boxes about the solid by the grid\'s voxel: tight wherever widening leaves them, the same widened, plain or read back', async () => {
  const { scope: worker, told } = await runWorker(), { restore } = browserStore();
  const half = .15, gap = 2 * (4 + 3) * voxel, offsets = [-(half + gap / 2), half + gap / 2];
  const slot = new Float32Array(offsets.flatMap(x => Array.from(boxTriangles(2 * half, .4, .4), (v, i) => i % 3 === 0 ? v + x : v)));
  const slotGrid = nano.convert(slot, { voxelSize: voxel, previewVoxelSize: voxel * 2, exportVoxelSize: voxel * 2, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  let id = 40;
  const build = async (nearTexels, near, store) => {
    const at = told.length;
    await worker.onmessage({ data: { type: 'build', id: ++id, grid: slotGrid.slice(), triangles: slot.slice(), cap: .25, maxCount: 256, nearTexels, voxel, near, ...(store ? { store: true } : {}) } });
    assert.equal(told[at]?.type, 'result', told[at]?.error);
    return told[at];
  };
  const strides = new Set();
  try {
    worker.onmessage({ data: { type: 'forget' } });
    for (const nearTexels of [undefined, 40_000, 20_000, 8_000, 5_000, 2_000, 800]) {
      const plain = await build(nearTexels), wide = await build(nearTexels, [10 * voxel, 6 * voxel], true);
      const { spacing, origin, counts } = plain.data.near, stride = Math.round(spacing / voxel);
      strides.add(stride);
      assert.ok(wide.data.near.reach, `${stride} voxels a texel: widened`);
      assert.deepEqual(wide.parts, plain.parts, `${stride} voxels a texel: widened, the same boxes`);
      // (The first box, in nodes: -1 and the counts, the whole lattice.)
      const first = Array.from(plain.parts.subarray(0, 6), (v, i) => Math.round((v - origin[i % 3]) / spacing)), whole = first.every((n, i) => n === (i < 3 ? -1 : counts[i % 3]));
      assert.equal(whole, stride >= 4, `${stride} voxels a texel: ${whole ? 'the whole lattice' : 'tight'} (${first})`);
      // Read back from the browser: as built.
      worker.onmessage({ data: { type: 'keep', id } }); await settled();
      const back = await build(nearTexels, [10 * voxel, 6 * voxel], true);
      assert.equal(back.stored, true); assert.deepEqual(back.parts, wide.parts, `${stride} voxels a texel: read back, the same boxes`);
    }
  } finally { restore(); worker.onmessage({ data: { type: 'forget' } }); }
  assert.ok([1, 2, 3, 4].every(stride => strides.has(stride)) && [...strides].some(stride => stride >= 5), `strides ${[...strides]}`);
  // The page sends the grid's voxel in each build.
  const { createVolumeTextures } = await textureCache();
  let stand;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (stand = new TextureWorker()));
  textures.frame(); textures.get('mesh', 'source', grid, positions, .2, voxel, 4 * voxel);
  assert.equal(stand.builds[0].voxel, voxel);
  textures.dispose();
});

// A Cage's drag previews (src/cage-volumes.ts) come many a second and are shown once: their textures are built, and
// neither looked for in the browser's store nor kept there (texture-store.ts), as other textures are when it is on.
test('textures asked for as passing (a Cage\'s drag preview) are built, never kept in the browser nor looked for there', async () => {
  const { createVolumeTextures } = await textureCache();
  let stand;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (stand = new TextureWorker()), undefined, () => true);
  textures.frame();
  textures.get('cage', 'settled', grid, positions, .2, voxel, 4 * voxel);
  textures.get('cage', 'passing', grid, positions, .2, voxel, 4 * voxel, false, undefined, false);
  assert.deepEqual(stand.builds.map(build => build.store === true), [true, false]);
  textures.dispose();
});

// A Cage's drag poses come faster than their textures are built (measured for stage 1 in Node: about 25 ms a pose
// from the cage helper, 55 to 85 ms for its textures): each sent in turn, they would queue in the worker, and the
// pose shown would never be ready while the point moves, so nothing new would be drawn until it stopped. So the
// textures of one mesh's poses are built one at a time: a pose asked for meanwhile is held back (building, to the
// display, so that what stands in is drawn and not its mesh), the newest is sent once the one under way is done,
// and that one, built, is drawn in the place of the newer pose asked. The settled grid's, at release, go at once.
// Wrong versions this fails: every pose sent; one at a time, the one built never drawn in the newer one's place;
// one at a time, the one under way let go from the cache while poses are held back (its textures lost); a
// held-back pose not building, to the display; poses held back for good after a build that failed; the settled
// grid held back too.
test('a Cage\'s drag poses do not queue for textures: one is built at a time, the newest next, and the one built is drawn meanwhile', async () => {
  const { createVolumeTextures } = await textureCache();
  let stand;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (stand = new TextureWorker()));
  // (As the display asks, once a frame: main.ts volumeFor.)
  const ask = (key, kept = false) => { textures.frame(); return textures.get('cage', key, grid, positions, .2, voxel, 4 * voxel, false, undefined, kept); };
  ask('settled', true); stand.finish(0);
  const settled = ask('settled', true);
  assert.ok(settled, 'the settled textures are drawn');
  // The drag: pose 1 is sent, and poses 2 to 7 come while its textures are built.
  for (let pose = 1; pose <= 7; pose++) assert.ok(ask(`pose ${pose}`) === settled, `pose ${pose}: the settled textures stand in`);
  assert.equal(stand.builds.length, 2, 'poses 2 to 7 are held back while pose 1 is built');
  assert.equal(textures.building('pose 7'), true, 'a held-back pose is building, to the display');
  stand.finish(1);
  const first = ask('pose 7');
  assert.ok(first && first !== settled, 'pose 1, built, is drawn in pose 7\'s place');
  assert.equal(stand.builds.length, 3, 'and pose 7, the newest, is sent');
  // Poses 8 and 9 come while pose 7 is built, which fails: the newest is sent all the same.
  ask('pose 8'); ask('pose 9');
  assert.equal(stand.builds.length, 3, 'poses 8 and 9 wait for pose 7');
  stand.fail(2);
  assert.ok(ask('pose 9') === first, 'pose 1 stands in still');
  assert.equal(stand.builds.length, 4, 'pose 9 is sent once pose 7 has failed');
  // Let go: the settled grid's textures are sent at once, though pose 9's are being built; pose 9's, built, stand in
  // for them, and theirs are drawn once built.
  ask('released', true);
  assert.equal(stand.builds.length, 5, 'the settled grid is not held back');
  stand.finish(3);
  const last = ask('released', true);
  assert.ok(last && last !== first && last !== settled, 'pose 9, built, stands in for the settled grid');
  stand.finish(4);
  const released = ask('released', true);
  assert.ok(released && released !== last, 'the settled grid\'s own textures are drawn');
  textures.dispose();
});

// Crisp edges (rust/src/volume/crisp.rs): a crease's own nodes hold its two faces' distances, and the plain
// nodes beside them the first value a band up or down in their second channel, which the join (crispJoin)
// gives back at the node and which, filtered with the crease's, keeps the crease crisp. Widened, afresh and
// from the copy the worker keeps, the second value means what it meant: beside a crease the first value
// (now exact) a band up or down the same way; a crease's own node as crisp.rs gave it. Read as the display
// reads it (each channel filtered, then joined), about every two-valued texel, it is never farther over the
// exact distance than the plain crisp texture is off there.
test('with Crisp edges, a widened near texture keeps what each texel\'s second value means, built afresh and again from the one before', () => {
  // An L-shaped prism: one concave crease, the rest convex. (The reviewer's, 13 December.)
  const u = .2, depth = .3, corners = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]].map(([x, y]) => [x * u - u, y * u - u]), triangles = [];
  for (const [a, b, c] of [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]]) {
    triangles.push([...corners[a], depth / 2], [...corners[b], depth / 2], [...corners[c], depth / 2]);
    triangles.push([...corners[a], -depth / 2], [...corners[c], -depth / 2], [...corners[b], -depth / 2]);
  }
  for (let i = 0; i < 6; i++) {
    const a = corners[i], b = corners[(i + 1) % 6];
    triangles.push([...a, -depth / 2], [...b, -depth / 2], [...b, depth / 2], [...a, -depth / 2], [...b, depth / 2], [...a, depth / 2]);
  }
  const prism = new Float32Array(triangles.flat());
  const prismGrid = nano.convert(prism, { voxelSize: voxel, previewVoxelSize: voxel * 2, exportVoxelSize: voxel * 2, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  // Its exact unsigned distance: the nearest of its triangles.
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const toTriangle = (p, a, b, c) => {
    const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return Math.hypot(...ap);
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return Math.hypot(...bp);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return Math.hypot(...sub(ap, ab.map(x => x * d1 / (d1 - d3))));
    const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return Math.hypot(...cp);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return Math.hypot(...sub(ap, ac.map(x => x * d2 / (d2 - d6))));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); return Math.hypot(...sub(p, [0, 1, 2].map(i => b[i] + w * (c[i] - b[i])))); }
    const v = vb / (va + vb + vc), w = vc / (va + vb + vc);
    return Math.hypot(...sub(p, [0, 1, 2].map(i => a[i] + ab[i] * v + ac[i] * w)));
  };
  const exact = p => { let best = Infinity; for (let t = 0; t < triangles.length; t += 3) best = Math.min(best, toTriangle(p, triangles[t], triangles[t + 1], triangles[t + 2])); return best; };
  const half = bits => THREE.DataUtils.fromHalfFloat(bits), cap = .25;
  const build = nearTexels => {
    const plain = volumeTextureData(nano, prismGrid, prism, cap, undefined, nearTexels, undefined, true);
    const wide = volumeTextureData(nano, prismGrid, prism, cap, undefined, nearTexels, undefined, true, [10 * voxel, 6 * voxel]);
    const again = volumeTextureData(nano, prismGrid, prism, cap, undefined, nearTexels, undefined, true, [14 * voxel, 8 * voxel], wide.near);
    const afresh = volumeTextureData(nano, prismGrid, prism, cap, undefined, nearTexels, undefined, true, [14 * voxel, 8 * voxel]);
    return { plain, wide, again, afresh };
  };
  const everyNode = build(undefined), { plain, wide, again } = everyNode;
  assert.equal(plain.near.channels, 2, 'two values a texel');
  const { counts: [nx, ny, nz], band, spacing, origin } = plain.near, count = nx * ny * nz;
  // (Beside a crease: the second value the first a band up or down, rounded towards nought as crisp.rs rounds.)
  const besideOf = (first, second) => { const kind = Math.sign(half(second) - half(first)); return Math.abs(Math.abs(half(second) - half(first)) - 1) < 4e-3 ? kind : 0; };
  // At every node, and at every second node (a texture too large for every node: more of the nodes beside a
  // crease sit at the band in the plain texture, and are widened).
  for (const [every, { plain, wide, again, afresh }] of [[1, everyNode], [2, build(Math.ceil(count / 4))]]) {
    assert.equal(Math.round(plain.near.spacing / voxel), every, `every ${every} nodes`);
    let two = 0, besides = 0, widened = 0;
    for (let t = 0; t < plain.near.texels.length / 2; t++) {
      const [first, second] = [plain.near.texels[t * 2], plain.near.texels[t * 2 + 1]];
      if (first === second) continue;
      two++;
      const kind = besideOf(first, second);
      for (const [name, texture] of [['afresh', wide], ['again', again], ['afresh, farther', afresh]]) {
        const [f, s] = [texture.near.texels[t * 2], texture.near.texels[t * 2 + 1]];
        if (!kind) { assert.deepEqual([f, s], [first, second], `every ${every}, ${name}: a crease's own node as crisp.rs gave it`); continue; }
        // (To a half float's last place: crisp.rs and three.js round towards nought from a sum each works out its own way.)
        assert.ok(Math.abs(s - THREE.DataUtils.toHalfFloat(half(f) + kind)) <= 1, `every ${every}, ${name}: beside a crease, its first value a band ${kind > 0 ? 'up' : 'down'} (${s}, ${f})`);
        if (texture === wide && f !== first) widened++;
      }
      if (kind) besides++;
    }
    assert.ok(two > 10_000 / every ** 3 && besides > 1000 / every ** 3, `every ${every}: ${two} texels of two values, ${besides} beside creases`);
    assert.ok(widened > 0, `every ${every}: some beside a crease widened`);
    assert.deepEqual(again.near.texels, afresh.near.texels, `every ${every}: widened again from the one before: as built afresh`);
  }
  // Read as the display reads it, about the two-valued texels.
  const read = (near, c) => {
    const b = c.map(Math.floor), f = c.map((v, axis) => v - b[axis]), out = [0, 0];
    for (let n = 0; n < 8; n++) {
      const o = [n & 1, n >> 1 & 1, n >> 2 & 1], w = o.reduce((w, bit, axis) => w * (bit ? f[axis] : 1 - f[axis]), 1), t = ((b[2] + o[2]) * ny + b[1] + o[1]) * nx + b[0] + o[0];
      out[0] += w * half(near.texels[t * 2]); out[1] += w * half(near.texels[t * 2 + 1]);
    }
    return crispJoin(out[0], out[1]) * band;
  };
  let seed = 7, worst = 0, samples = 0;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let t = 0; t < count; t++) {
    if (plain.near.texels[t * 2] === plain.near.texels[t * 2 + 1] || t % 3) continue;
    const x = t % nx, y = Math.floor(t / nx) % ny, z = Math.floor(t / (nx * ny));
    for (let n = 0; n < 2; n++) {
      const c = [x + random() * 2 - 1, y + random() * 2 - 1, z + random() * 2 - 1];
      if (c.some((v, axis) => v < 0 || v >= plain.near.counts[axis] - 1)) continue;
      const before = read(plain.near, c);
      // (Where the plain value is what was drawn: short of its hand-over.)
      if (Math.abs(before) >= band - spacing) continue;
      const d = exact(c.map((v, axis) => origin[axis] + v * spacing)), off = Math.abs(Math.abs(before) - d);
      for (const texture of [wide, again]) { worst = Math.max(worst, Math.abs(read(texture.near, c)) - d - off); }
      samples++;
    }
  }
  assert.ok(samples > 1000, `${samples} points read`);
  assert.ok(worst <= voxel / 100, `widened, never farther over the exact distance than the plain texture is off: ${(worst / voxel).toFixed(3)} voxel more`);
});

test('a smaller GPU or budget takes a coarser near texture; each axis keeps to the GPU\'s size', () => {
  const full = volumeTextureData(nano, grid, positions, .1).near;
  const small = volumeTextureData(nano, grid, positions, .1, 24).near;
  assert.ok(small.spacing > full.spacing);
  assert.ok(Math.max(...small.counts) <= 24);
  const tight = volumeTextureData(nano, grid, positions, .1, 256, 10_000, 2_000);
  assert.ok(tight.near.texels.length <= 10_000 && tight.far.texels.length <= 2_000);
  assert.throws(() => volumeTextureData(nano, grid, positions, 0), /positive reach/);
});

// Each detail is drawn at its full resolution: Extra fine's grid, 192 voxels
// across, is more than the 4 million texels a near texture once held, and
// was drawn from every second node, exactly as Balanced.
test('a form 192 voxels across is drawn from every node of its grid; kept to 4 million texels, from every second', () => {
  const fine = .6 / 192;
  const large = nano.convert(positions, { voxelSize: fine, previewVoxelSize: fine, exportVoxelSize: fine, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  const voxelSize = nano.meta(large)[6], band = nano.meta(large)[7];
  const { near } = volumeTextureData(nano, large, positions, .1);
  assert.ok(Math.abs(near.spacing - voxelSize) < 1e-9, 'every node');
  assert.ok(near.texels.length > 4_194_304 && near.texels.length === near.counts[0] * near.counts[1] * near.counts[2]);
  const points = [], indices = [];
  for (let k = 0; k < near.counts[2]; k += 5) for (let j = 0; j < near.counts[1]; j += 5) for (let i = 0; i < near.counts[0]; i += 5) {
    indices.push([i, j, k]); points.push(...at(near, i, j, k));
  }
  const sampled = nano.sample(large, Float32Array.from(points));
  let worst = 0;
  indices.forEach(([i, j, k], n) => { worst = Math.max(worst, Math.abs(texel(near, i, j, k) - sampled[n] / band)); });
  assert.ok(worst < 1 / 1024, `its texels are the grid's values at its nodes (${worst} off at most)`);
  const before = volumeTextureData(nano, large, positions, .1, 256, 4_194_304).near;
  assert.ok(Math.abs(before.spacing - 2 * voxelSize) < 1e-9, 'every second node');
  assert.ok(before.texels.length <= 4_194_304);
});

// The page's cache of them (src/volume-textures.ts), its worker a stand-in
// that builds each request here when told to.
async function textureCache() {
  globalThis.esperTextureImports = { THREE, VolumeTextureWorker: null };
  const source = readFileSync(new URL('../src/volume-textures.ts', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import .*?;\n/gm, '');
  const prefix = 'const { THREE, VolumeTextureWorker } = globalThis.esperTextureImports;\n';
  return import(`data:text/javascript;base64,${Buffer.from(prefix + code).toString('base64')}`);
}
class TextureWorker {
  constructor() { this.builds = []; this.prepared = []; this.onmessage = null; }
  postMessage(message) { if (message.type === 'build') this.builds.push(message); if (message.type === 'prepare') this.prepared.push(message.triangles); if (message.type === 'forget') this.forgotten = (this.forgotten ?? 0) + 1; if (message.type === 'keep' || message.type === 'drop') (this.answers ??= new Map()).set(message.id, message.type); }
  terminate() {}
  finish(index) {
    const { id, grid, triangles, cap, maxCount, nearTexels, have, crisp, near, voxel } = this.builds[index];
    // (As the worker answers: the textures, and the boxes about the solid from the near texels, volume-texture-worker.ts.)
    const data = volumeTextureData(nano, grid, triangles, cap, maxCount, nearTexels, undefined, crisp === true, near);
    // (And none for a near texture the page says it holds: the same lattice, as the worker tells it.)
    const same = have && have.spacing === data.near.spacing && have.band === data.near.band && [0, 1, 2].every(axis => have.origin[axis] === data.near.origin[axis] && have.counts[axis] === data.near.counts[axis]);
    this.sentParts = !same;
    this.onmessage({ data: { type: 'result', id, data, ...(same ? {} : { parts: volumeParts({ ...data.near, texels: nearValues(data.near), voxel }) }) } });
  }
  fail(index) { this.onmessage({ data: { type: 'error', id: this.builds[index].id, error: 'no memory' } }); }
}
// As the renderer does in a frame that draws `volume`: each of its textures
// not sent to the GPU before, or let go of there since, is sent, and says so. Which they were: 'near far', 'far' or ''.
function sender() {
  const sent = new WeakSet(), send = texture => { sent.add(texture); texture.addEventListener('dispose', () => sent.delete(texture)); texture.onUpdate(texture); };
  return volume => ['near', 'far'].filter(name => !sent.has(volume[name]) && (send(volume[name]), true)).join(' ');
}
// (Not deepEqual: a mismatch would print the texels.)
const these = (textures, ...expected) => textures.length === expected.length && textures.every((texture, i) => texture === expected[i]);

// The boxes that hold its solid more closely than its one box (src/volume-parts.ts): made by the worker
// from the near texels, once for each set of textures, and kept with them.
test('the textures carry the boxes about the solid, made from the grid\'s own near texels', async () => {
  const { createVolumeTextures } = await textureCache();
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  const draw = reach => { textures.frame(); return textures.get('mesh', 'detail', grid, positions, reach, voxel, 4 * voxel); };
  draw(0); worker.finish(0);
  const first = draw(0), { near } = volumeTextureData(nano, grid, positions, .1);
  assert.deepEqual(first.parts, volumeParts(near));
  // A brick fills its box: the one box, a spacing beyond the nodes within, about the brick itself.
  assert.equal(first.parts.length, PART_FLOATS); assert.deepEqual(partsFor(first.parts, 8), [0]);
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(first.parts[axis] <= -size[axis] / 2 && first.parts[axis] > -size[axis] / 2 - 2.5 * voxel, `its low side along ${axis}: ${first.parts[axis]}`);
    assert.ok(first.parts[3 + axis] >= size[axis] / 2 && first.parts[3 + axis] < size[axis] / 2 + 2.5 * voxel, `its high side along ${axis}: ${first.parts[3 + axis]}`);
  }
  // Every node of the grid at or below nought lies in it.
  for (let k = 0; k < near.counts[2]; k++) for (let j = 0; j < near.counts[1]; j++) for (let i = 0; i < near.counts[0]; i++) {
    if (texel(near, i, j, k) > 0) continue;
    const p = at(near, i, j, k);
    assert.ok(p.every((value, axis) => value >= first.parts[axis] && value <= first.parts[3 + axis]), `the node at ${p}`);
  }
  // Textures that reach farther keep the near texture, and the same boxes come with them.
  draw(.2); worker.finish(1);
  const second = draw(.2);
  assert.equal(second.near, first.near); assert.deepEqual(second.parts, first.parts);
  // (They were not worked out a second time: the page said which near texture it held.)
  assert.ok(worker.builds[1].have, 'the second request names the near texture held'); assert.equal(worker.sentParts, false);
});

test('a converted mesh is drawn with the textures it has while new ones are built', async () => {
  const { createVolumeTextures } = await textureCache();
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  const draw = (key, source, reach, size = voxel) => { textures.frame(); return textures.get('mesh', key, source, positions, reach, size, 4 * size); };
  assert.equal(draw('detail', grid, 0), null, 'none yet: its mesh is drawn');
  worker.finish(0);
  const first = draw('detail', grid, 0);
  assert.ok(first);
  // A blend reaching farther: the ones it has, until those reaching farther are built.
  assert.equal(draw('detail', grid, .2), first);
  assert.equal(worker.builds.length, 2);
  worker.finish(1);
  // .2 is 16 voxels: its cap rounds a hair below it, and is built once.
  const farther = draw('detail', grid, .2);
  assert.ok(farther !== first && farther.cap > .2 * (1 - 1e-9));
  assert.equal(draw('detail', grid, .2), farther);
  assert.equal(worker.builds.length, 2, 'not built again');
  // Its near texture, the same grid's nodes whatever the reach, is the one
  // it had: only the far one is sent to the GPU again.
  const send = sender();
  assert.equal(send(first), 'near far');
  assert.ok(farther.near === first.near && farther.far !== first.far);
  assert.equal(send(farther), 'far');
  // A new detail: while its grid converts, then while its textures build,
  // the textures last drawn for the grid before.
  const finer = voxel / 2;
  assert.equal(draw('finer', undefined, .2, finer), farther);
  const fine = nano.convert(positions, { voxelSize: finer, previewVoxelSize: finer, exportVoxelSize: finer, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  assert.equal(draw('finer', fine, .2, finer), farther);
  assert.equal(worker.builds.length, 3);
  worker.finish(2);
  const second = draw('finer', fine, .2, finer);
  assert.ok(second !== farther && second.nearSpacing < farther.nearSpacing, 'its own, at the new detail');
  assert.equal(send(second), 'near far', 'another grid: both are new');
  // A mesh drawn with none before has none to fall back on.
  assert.equal(textures.get('another', 'other', undefined, positions, 0, voxel, 4 * voxel), null);
  textures.dispose();
});

// Where a group's blends are wide its near texture is asked to hold exact
// distances farther out (sdf.ts volumeReach, volume-texture.ts widen): the
// textures it has stand in while it is built; one held that holds them as far
// or farther serves; and while one is built, those asked for meanwhile wait
// for it, and only the last of them is built.
test('a near texture asked to hold exact distances farther out is built once at a time, the ones it had standing in, and serves narrower asks', async () => {
  const { createVolumeTextures } = await textureCache();
  let worker, ready = 0;
  const textures = createVolumeTextures(new Uint8Array(8), () => { ready++; }, 256, () => (worker = new TextureWorker()));
  const band = 4 * voxel, draw = near => { textures.frame(); return textures.get('mesh', 'detail', grid, positions, .2, voxel, band, false, near); };
  draw(); worker.finish(0);
  const plain = draw(), send = sender();
  assert.equal('near' in worker.builds[0], false, 'none asked: the request it always sent');
  assert.equal(plain.reach, undefined); send(plain);
  // Its band holds them two texels short of a reach: nothing more is built.
  assert.equal(draw([2 * voxel, voxel]), plain); assert.equal(textures.state('detail', .2, voxel, band, [2 * voxel, voxel]), 'ready');
  assert.equal(worker.builds.length, 1);
  // Farther: the ones it had, while one reaching farther is built, each reach rounded up to a quarter octave of voxels.
  assert.equal(draw([6 * voxel, 3 * voxel]), plain);
  assert.equal(worker.builds.length, 2);
  const quarter = v => voxel * 2 ** (Math.ceil(4 * Math.log2(v)) / 4);
  assert.deepEqual(worker.builds[1].near, [quarter(6), quarter(3)]);
  assert.ok(worker.builds[1].cap >= plain.cap, 'its far texture reaching as far as the one held');
  worker.finish(1);
  const first = draw([6 * voxel, 3 * voxel]);
  assert.ok(first !== plain && first.reach, 'its own, once built');
  [quarter(6), quarter(3)].forEach((reach, side) => assert.ok(Math.abs(first.reach[side] - reach - 2 * first.nearSpacing) < 1e-12, `each reach and two texels more: ${first.reach}`));
  assert.ok(Math.abs(first.threshold - (first.reach[0] - first.nearSpacing)) < 1e-12, 'its hand-over a texel short of its farther reach');
  // Its far texture reaches as far as the one it had: that one stays, and only the near one is sent.
  assert.equal(first.far, plain.far); assert.equal(send(first), 'near', 'another near texture, and the far one it had');
  // Its boxes about the solid, which a near texture's values past its band do not move, come with it (the worker
  // sends none for a near texture on the lattice the page holds).
  assert.ok(plain.parts?.length); assert.equal(worker.sentParts, false); assert.deepEqual(first.parts, plain.parts);
  // Asked farther while one builds (a slider dragged): nothing more is sent until it is done, and then only the
  // last; the one done meanwhile is not sent to the GPU (a newer is on its way), and those held stand in.
  assert.equal(draw([7 * voxel, 3 * voxel]), first); assert.equal(worker.builds.length, 3);
  assert.equal(draw([8 * voxel, 3 * voxel]), first); assert.equal(draw([10 * voxel, 3 * voxel]), first);
  assert.equal(worker.builds.length, 3, 'one build at a time');
  assert.equal(textures.state('detail', .2, voxel, band, [10 * voxel, 3 * voxel]), 'building');
  let settled = false; void textures.built('detail').then(() => { settled = true; });
  worker.finish(2);
  assert.equal(worker.builds.length, 4, 'the last asked, sent once the one building is done');
  assert.deepEqual(worker.builds[3].near, [quarter(10), quarter(3)]);
  assert.equal(draw([7 * voxel, 3 * voxel]), first, 'the one done meanwhile is not drawn');
  await Promise.resolve(); assert.equal(settled, false, 'a bake waits for the last');
  worker.finish(3);
  await Promise.resolve(); assert.equal(settled, true);
  const last = draw([10 * voxel, 3 * voxel]);
  assert.ok(last !== first && last.reach[0] > first.reach[0]);
  assert.equal(last.far, plain.far); assert.equal(send(last), 'near', 'only the near texture sent again');
  // It serves every narrower ask, none too.
  for (const near of [undefined, [0, 0], [6 * voxel, 3 * voxel], [10 * voxel, 2 * voxel]]) assert.equal(draw(near), last);
  assert.equal(worker.builds.length, 4, 'nothing built again');
  // Farther inside only: built as far outside as it holds.
  draw([2 * voxel, 5 * voxel]);
  assert.deepEqual(worker.builds[4].near, [quarter(10), quarter(5)]);
  assert.ok(ready >= 3);
  textures.dispose();
});

// Two copies of one converted mesh share its source, and so its textures; each asks on every frame drawn.
// Where neither's ask holds the other's (one blended wide outside, one cut by a blended cutter; or a farther
// far texture for one and a wider near one for the other), the build that follows the one under way holds
// both (else each was built in turn and dropped for the other's, for good, and nothing reached the GPU), and
// a build that serves an ask still standing better than what is held is drawn even while another follows it.
// (The reviewer's, 13 December.)
test('two copies of one source whose asks neither holds come to be drawn from one build, and a bake waiting on them is told', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel;
  for (const [a, b] of [[{ reach: .2, near: [6 * voxel, 0] }, { reach: .2, near: [3 * voxel, 3 * voxel] }],
    [{ reach: .5, near: [0, 0] }, { reach: .2, near: [6 * voxel, 0] }]]) {
    let worker, ready = 0;
    const textures = createVolumeTextures(new Uint8Array(8), () => { ready++; }, 256, () => (worker = new TextureWorker()));
    const frame = () => { textures.frame(); return [a, b].map(({ reach, near }, i) => textures.get(`copy ${i}`, 'source', grid, positions, reach, voxel, band, false, near)); };
    // The plain textures first, as before any blend.
    textures.frame(); textures.get('copy 0', 'source', grid, positions, .05, voxel, band); textures.get('copy 1', 'source', grid, positions, .05, voxel, band);
    worker.finish(0);
    const plain = ready;
    let done = 1, rounds = 0, told = false;
    // The view drawn on (turned), two frames between each build's end.
    for (; rounds < 12; rounds++) {
      frame(); frame();
      if (rounds === 1) void textures.built('source').then(() => { told = true; });
      if (done >= worker.builds.length) break;
      worker.finish(done++);
    }
    const name = `${a.near} / ${b.near}`;
    assert.ok(worker.builds.length <= 3, `${name}: ${worker.builds.length - 1} builds after the plain one`);
    // (Each build answered, the last kept: the worker keeps in the browser only those drawn.)
    assert.ok(worker.builds.every(({ id }) => worker.answers.has(id)) && worker.answers.get(worker.builds.at(-1).id) === 'keep', `${name}: each build answered`);
    assert.equal(done, worker.builds.length, `${name}: none still building`);
    for (const [i, { reach, near }] of [a, b].entries()) assert.equal(textures.state('source', reach, voxel, band, near), 'ready', `${name}: copy ${i} drawn from textures that hold its ask`);
    assert.ok(ready > plain, `${name}: sent to the GPU`);
    await Promise.resolve(); assert.equal(told, true, `${name}: a bake waiting is told`);
    textures.dispose();
  }
});

// The parts of that rule, each on its own (volume-textures.ts: the worker's answer, and `ask`). Two copies, one
// asking wide outside and one wide inside: the build under way for the first is drawn when it is done, though
// the next waits (it serves an ask those held do not); the next is sent at once; and a bake waiting is told
// only when that one is done too.
test('a finished build that serves a copy\'s ask is drawn though another waits, the next is sent at once, and a bake is told only at the end', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel, outside = [6 * voxel, 0], inside = [0, 6 * voxel];
  let worker, told = false;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  textures.frame();
  textures.get('a', 'source', grid, positions, .2, voxel, band, false, outside); textures.get('b', 'source', grid, positions, .2, voxel, band, false, inside);
  assert.equal(worker.builds.length, 1, 'one build at a time');
  void textures.built('source').then(() => { told = true; });
  worker.finish(0);
  assert.equal(textures.state('source', .2, voxel, band, outside), 'ready', 'the first copy drawn from the build done');
  assert.equal(worker.builds.length, 2, 'the next sent at once, with no frame drawn');
  assert.deepEqual(worker.builds[1].near.map(v => v > 0), [true, true], 'holding both');
  await Promise.resolve(); assert.equal(told, false, 'a bake not told while the next is under way');
  worker.finish(1);
  await Promise.resolve(); assert.equal(told, true, 'and told once it is done');
  assert.equal(textures.state('source', .2, voxel, band, inside), 'ready');
  textures.dispose();
});

// A copy no longer drawn (hidden, or out of the group) asks nothing after a frame: the build under way for it is
// not sent to the GPU when another waits; and the next holds what that one was built for (`ask` takes the build
// under way into it), so the copy shown again is drawn from it with no further build.
test('a build for a copy no longer drawn is dropped, and the next holds it for when the copy is drawn again', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel, outside = [6 * voxel, 0], inside = [0, 6 * voxel];
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  textures.frame();
  textures.get('a', 'source', grid, positions, .2, voxel, band, false, outside); textures.get('b', 'source', grid, positions, .2, voxel, band, false, inside);
  // The first copy hidden: only the second drawn, two frames.
  for (let n = 0; n < 2; n++) { textures.frame(); textures.get('b', 'source', grid, positions, .2, voxel, band, false, inside); }
  worker.finish(0);
  assert.equal(worker.answers.get(worker.builds[0].id), 'drop', 'the build for the hidden copy not drawn');
  assert.equal(worker.builds.length, 2);
  worker.finish(1);
  assert.equal(worker.answers.get(worker.builds[1].id), 'keep');
  textures.frame(); textures.get('b', 'source', grid, positions, .2, voxel, band, false, inside);
  textures.get('a', 'source', grid, positions, .2, voxel, band, false, outside);
  assert.equal(textures.state('source', .2, voxel, band, outside), 'ready', 'shown again: drawn from the build that followed');
  assert.equal(worker.builds.length, 2, 'with no further build');
  textures.dispose();
  // Both copies hidden while the build is under way (the source not asked for at all): their asks go stale all the same.
  const hidden = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  hidden.frame();
  hidden.get('a', 'source', grid, positions, .2, voxel, band, false, outside); hidden.get('b', 'source', grid, positions, .2, voxel, band, false, inside);
  hidden.frame(); hidden.frame();
  worker.finish(0);
  assert.equal(worker.answers.get(worker.builds[0].id), 'drop', 'nothing drawn: not sent to the GPU');
  assert.equal(worker.builds.length, 2, 'the next sent');
  hidden.dispose();
});

// A copy at rest whose textures are held, beside one whose Blend is dragged: a build overtaken by the next serves
// only the copy at rest, which has what it asks already. It is not sent to the GPU.
test('a build overtaken by the next is not drawn for a copy that has what it asks already', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel;
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  textures.frame(); textures.get('rest', 'source', grid, positions, .2, voxel, band); worker.finish(0);
  for (const near of [[6 * voxel, 0], [9 * voxel, 0]]) {
    textures.frame(); textures.get('rest', 'source', grid, positions, .2, voxel, band); textures.get('dragged', 'source', grid, positions, .2, voxel, band, false, near);
  }
  assert.equal(worker.builds.length, 2);
  worker.finish(1);
  assert.equal(worker.answers.get(worker.builds[1].id), 'drop', 'overtaken, and serving only what is held');
  worker.finish(2);
  assert.equal(textures.state('source', .2, voxel, band, [9 * voxel, 0]), 'ready');
  textures.dispose();
});

// A widened build that fails (no memory for its search, or the worker lost) is not the end of the GPU display:
// the plain textures draw it, those held or else built plain, as on the live site.
test('a widened build that fails falls back to plain textures, held or built, never to none', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel, wide = [6 * voxel, 0], warn = console.warn;
  console.warn = () => {};
  try {
    for (const how of ['error', 'lost']) for (const first of [true, false]) {
      const name = `${how}, ${first ? 'its first build' : 'plain ones held'}`;
      let worker, frames = 0;
      const textures = createVolumeTextures(new Uint8Array(8), () => { frames++; }, 256, () => (worker = new TextureWorker()));
      const draw = near => { textures.frame(); return textures.get('mesh', 'source', grid, positions, .2, voxel, band, false, near); };
      if (!first) { draw(undefined); worker.finish(0); }
      const plain = first ? null : draw(undefined);
      draw(wide);
      const failing = worker, at = failing.builds.length - 1;
      assert.ok(failing.builds[at].near, `${name}: a widened build`);
      const before = frames;
      if (how === 'error') failing.fail(at); else failing.onerror({ message: 'Worker script failed', preventDefault() {} });
      // (A frame is asked for, so that the plain ones are asked, or drawn, with the page at rest.)
      assert.ok(frames > before, `${name}: a frame asked for`);
      const after = draw(wide);
      if (first) {
        // (Built plain, by a fresh worker where the last was lost.)
        assert.equal(after, null, `${name}: its mesh meanwhile`);
        assert.equal(textures.state('source', .2, voxel, band, wide), 'building', `${name}: plain ones asked for`);
        const builds = worker.builds;
        assert.equal(builds.at(-1).near, undefined, `${name}: plain`);
        worker.finish(builds.length - 1);
        assert.ok(draw(wide), `${name}: drawn from plain ones`);
      } else assert.equal(after, plain, `${name}: the plain ones held drawn`);
      assert.equal(textures.state('source', .2, voxel, band, wide), 'ready', `${name}: nothing more to wait for`);
      assert.equal(draw(wide).reach, undefined, `${name}: not widened`);
      const builds = worker.builds.length;
      draw(wide); draw(wide);
      assert.equal(worker.builds.length, builds, `${name}: and not tried again`);
      textures.dispose();
    }
  } finally { console.warn = warn; }
});

// A Blend dragged: the build under way when the next is asked is not drawn, and the worker is told to drop it,
// not keep it in the browser (volume-texture-worker.ts); those drawn it is told to keep.
test('the page tells the worker which builds it drew, to keep in the browser, and which it dropped', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel;
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()), undefined, () => true);
  const draw = near => { textures.frame(); return textures.get('mesh', 'source', grid, positions, .2, voxel, band, false, near); };
  draw(undefined); worker.finish(0);
  draw([6 * voxel, 0]); draw([9 * voxel, 0]); draw([12 * voxel, 0]);
  assert.equal(worker.builds.length, 2);
  worker.finish(1); worker.finish(2);
  draw([12 * voxel, 0]);
  assert.deepEqual(worker.builds.map(({ id }) => worker.answers.get(id)), ['keep', 'drop', 'keep']);
  assert.equal(textures.state('source', .2, voxel, band, [12 * voxel, 0]), 'ready');
  textures.dispose();
});

// The worker keeps the near texture it widened last (up to 200 MB for a large sculpt) to widen it again from: it
// is told to let it go once its source is not drawn (deleted, hidden, another project opened, evicted).
test('the worker lets go of the near texture it kept once its source is not drawn', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel;
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  const draw = (...keys) => { textures.frame(); for (const key of keys) textures.get(key, key, grid, positions, .2, voxel, band, false, key === 'wide' ? [6 * voxel, 0] : undefined); };
  draw('wide', 'plain'); worker.finish(0); worker.finish(1);
  for (let n = 0; n < 4; n++) draw('wide', 'plain');
  assert.equal(worker.forgotten, undefined, 'kept while drawn');
  draw('plain'); draw('plain');
  assert.equal(worker.forgotten, 1, 'let go once not drawn, once');
  // (Drawn again and widened farther: kept again, from that build on.)
  textures.frame(); textures.get('wide', 'wide', grid, positions, .2, voxel, band, false, [9 * voxel, 0]); worker.finish(2);
  draw('wide'); draw('plain'); draw('plain');
  assert.equal(worker.forgotten, 2);
  // A plain source not drawn: nothing to let go.
  draw('wide'); draw('wide');
  assert.equal(worker.forgotten, 2);
  textures.dispose();
});

// Not while a build for that source is under way: the worker widens it from the copy it keeps, and keeps that build
// in its place. Once it is done, and the source still not drawn, it is let go.
test('the worker is not told to let go of the near texture it kept while that source is being built', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel;
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  const draw = (wide, ...keys) => { textures.frame(); for (const key of keys) textures.get(key, key, grid, positions, .2, voxel, band, false, key === 'wide' ? wide : undefined); };
  draw([6 * voxel, 0], 'wide', 'plain'); worker.finish(0); worker.finish(1);
  draw([9 * voxel, 0], 'wide', 'plain');
  assert.equal(worker.builds.length, 3, 'widened farther: under way');
  for (let n = 0; n < 3; n++) draw(undefined, 'plain');
  assert.equal(worker.forgotten, undefined, 'not drawn, but being built: kept');
  worker.finish(2);
  draw(undefined, 'plain'); draw(undefined, 'plain');
  assert.equal(worker.forgotten, 1, 'let go once built');
  textures.dispose();
});

// So too where the source leaves the cache (another project opened) while it is being widened: the worker keeps
// that build when it is done, answered or not, and is told to let it go. Afresh, and widened once before (and
// that build failing: the worker keeps the one before).
test('the worker lets go of the near texture it kept for a source dropped from the cache while it was widened', async () => {
  const { createVolumeTextures } = await textureCache();
  const band = 4 * voxel, old = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
  for (const [before, failing] of [[false, false], [true, false], [true, true]]) {
    let worker;
    const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
    const draw = (keys, wide) => { textures.frame(); for (const key of keys) textures.get(key, key, grid, positions, .2, voxel, band, false, key === 'a1' ? wide : undefined); };
    draw(old, before ? [6 * voxel, 0] : undefined); old.forEach((_, index) => worker.finish(index));
    draw(old, [(before ? 12 : 6) * voxel, 0]);
    const widening = worker.builds.length - 1;
    assert.ok(worker.builds[widening].near, `${before}: a1 widened`);
    draw(['b1']); draw(['b1']);
    assert.equal(textures.state('a1', .2, voxel, band), 'wanted', `${before}: a1 dropped from the cache`);
    const forgotten = worker.forgotten ?? 0;
    if (failing) worker.fail(widening); else worker.finish(widening);
    assert.equal(worker.answers.get(worker.builds[widening].id), failing ? undefined : 'drop', `${before}: not drawn`);
    worker.finish(widening + 1);
    for (let n = 0; n < 3; n++) draw(['b1']);
    assert.equal((worker.forgotten ?? 0) - forgotten, 1, `${before}: let go, once`);
    textures.dispose();
  }
});

// Crisp edges (the converted object's tick): its textures are others of the
// same grid, asked for under the grid's key, marked. The ones it had stand in
// while they are built, and are there at once when the tick is taken off.
test('with Crisp edges a mesh\'s textures are built apart, two values a texel, while the ones it had stand in; without, they are asked for and sent as before', async () => {
  const { createVolumeTextures, crispKey } = await textureCache();
  assert.equal(crispKey('detail', false), 'detail'); assert.notEqual(crispKey('detail', true), 'detail');
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  const draw = crisp => { textures.frame(); return textures.get('mesh', crispKey('detail', crisp), grid, positions, 0, voxel, 4 * voxel, crisp); };
  draw(false); worker.finish(0);
  const plain = draw(false);
  assert.equal('crisp' in worker.builds[0], false, 'the request it always sent');
  assert.equal(plain.near.format, THREE.RedFormat); assert.equal(plain.crisp, undefined);
  assert.equal(plain.near.image.data.length, plain.nearCounts.x * plain.nearCounts.y * plain.nearCounts.z);
  // Ticked: built again from the same grid; the plain ones are drawn meanwhile.
  assert.equal(draw(true), plain);
  assert.equal(worker.builds.length, 2); assert.equal(worker.builds[1].crisp, true); assert.equal(worker.builds[1].grid, grid);
  assert.equal(textures.state(crispKey('detail', true), 0, voxel, 4 * voxel), 'building');
  worker.finish(1);
  const crisp = draw(true);
  assert.notEqual(crisp, plain); assert.equal(crisp.crisp, true);
  assert.equal(crisp.near.format, THREE.RGFormat); assert.equal(crisp.near.type, THREE.HalfFloatType);
  assert.equal(crisp.near.magFilter, THREE.LinearFilter); assert.equal(crisp.near.image.data.length, 2 * plain.near.image.data.length);
  assert.deepEqual(crisp.nearCounts.toArray(), plain.nearCounts.toArray()); assert.equal(crisp.far.format, THREE.RedFormat);
  // (A box fills its box either way: the same boxes about its solid.)
  assert.deepEqual(crisp.parts, plain.parts);
  assert.equal(textures.report().bytes, plain.near.image.data.byteLength + plain.far.image.data.byteLength + crisp.near.image.data.byteLength + crisp.far.image.data.byteLength);
  // Reaching farther, it keeps its near texture and stays crisp.
  textures.frame();
  textures.get('mesh', crispKey('detail', true), grid, positions, .2, voxel, 4 * voxel, true); worker.finish(2);
  textures.frame();
  const farther = textures.get('mesh', crispKey('detail', true), grid, positions, .2, voxel, 4 * voxel, true);
  assert.ok(farther.near === crisp.near && farther.far !== crisp.far && farther.crisp === true);
  // Unticked: the ones it had, at once, nothing built.
  assert.equal(draw(false), plain); assert.equal(worker.builds.length, 3);
  textures.dispose();
});

// What the page asks before it has a grid made for the display (main.ts
// previewVolume): only textures that are wanted need one.
test('the cache says what stands between a source and its textures: a grid, a build, a failure, or nothing', async () => {
  const { createVolumeTextures } = await textureCache();
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  const state = reach => textures.state('key', reach, voxel, 4 * voxel);
  const draw = (source, reach) => { textures.frame(); return textures.get('mesh', 'key', source, positions, reach, voxel, 4 * voxel); };
  assert.equal(state(0), 'wanted');
  assert.equal(draw(undefined, 0), null);
  assert.equal(state(0), 'wanted', 'asked for without a grid: one is still wanted');
  draw(grid, 0);
  assert.equal(state(0), 'building');
  assert.equal(state(.2), 'wanted', 'the build under way reaches less far');
  worker.finish(0);
  assert.equal(state(0), 'ready');
  assert.equal(state(.2), 'wanted', 'reaching farther needs its grid again');
  // With no grid, the textures it has are drawn and nothing is built.
  const near = draw(undefined, .2);
  assert.ok(near && worker.builds.length === 1);
  // A build that fails is not tried again: the page leaves it to its mesh.
  draw(grid, .2);
  assert.equal(state(.2), 'building');
  const warn = console.warn, warned = [];
  console.warn = message => warned.push(message);
  try { worker.fail(1); } finally { console.warn = warn; }
  assert.deepEqual(warned, ['Volume display: no memory']);
  assert.equal(state(.2), 'failed');
  assert.equal(state(0), 'ready', 'what it has still reaches as far as it did');
  assert.equal(draw(grid, .2), near);
  assert.equal(worker.builds.length, 2);
  textures.dispose();
});

// The frame that first draws new textures sends them to the GPU. One that
// has no memory for them says so in a WebGL error, which is read once then
// (main.ts), never in other frames: reading it waits for the GPU.
test('a GPU that does not take new textures gets coarser ones, and is asked only after a frame that sent some', async () => {
  const { createVolumeTextures } = await textureCache();
  const size = .6 / 96, medium = nano.convert(positions, { voxelSize: size, previewVoxelSize: size, exportVoxelSize: size, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  let worker, ready = 0, asked = 0, about;
  const textures = createVolumeTextures(new Uint8Array(8), () => ready++, 256, () => (worker = new TextureWorker()));
  const draw = (key, source, cell, reach = 0) => { textures.frame(); return textures.get('mesh', key, source, positions, reach, cell, 4 * cell); };
  const refusal = refused => sent => { asked++; about = sent; return refused; };
  const texels = volume => volume.nearCounts.x * volume.nearCounts.y * volume.nearCounts.z;
  const send = sender();
  draw('medium', medium, size); worker.finish(0);
  textures.drawn(refusal(true));
  assert.equal(asked, 0, 'made, not drawn yet: nothing was sent');
  // Asked for in a frame that draws nothing of it (its group waits for another's textures): nothing is sent yet.
  const whole = draw('medium', medium, size), count = texels(whole);
  assert.equal(whole.stride, 1);
  textures.drawn(refusal(true));
  assert.equal(asked, 0, 'asked for, not drawn yet: nothing was sent');
  draw('medium', medium, size); send(whole); textures.drawn(refusal(false));
  assert.equal(asked, 1, 'the frame that sent them');
  assert.ok(these(about, whole.near, whole.far), 'the textures sent');
  draw('medium', medium, size); send(whole); textures.drawn(refusal(true));
  assert.equal(asked, 1, 'drawn again: nothing new was sent, and the GPU is not asked');
  // A far texture sent alone (the near one kept, for a blend that reaches farther) is asked about too.
  draw('medium', medium, size, .2); worker.finish(1);
  const farther = draw('medium', medium, size, .2);
  assert.ok(farther.near === whole.near);
  assert.equal(send(farther), 'far');
  textures.drawn(refusal(false));
  assert.equal(asked, 2);
  assert.ok(these(about, farther.near, farther.far));
  assert.equal(textures.report().refused, false);
  // The same grid's textures for another key, refused: dropped, and built again within fewer texels.
  draw('again', medium, size); worker.finish(2);
  const second = draw('again', medium, size);
  assert.equal(second.stride, 1);
  const before = ready;
  send(second); textures.drawn(refusal(true));
  assert.equal(asked, 3);
  assert.equal(ready, before + 1, 'a frame is asked for');
  assert.equal(textures.report().refused, true);
  assert.equal(draw('again', medium, size), null, 'nothing of it to draw meanwhile');
  assert.equal(worker.builds.length, 4);
  assert.equal(worker.builds[3].nearTexels, count - 1);
  worker.finish(3);
  const coarser = draw('again', medium, size);
  assert.equal(coarser.stride, 2);
  assert.ok(texels(coarser) < count / 4);
  send(coarser); textures.drawn(refusal(false));
  assert.equal(asked, 4);
  assert.ok(draw('again', medium, size) === coarser);
  assert.ok(draw('medium', medium, size, .2) === farther, 'what the GPU took before stays');
  // None as large is made again this session.
  draw('third', medium, size);
  assert.equal(worker.builds[4].nearTexels, count - 1);
  // A small one refused is not made smaller: given up, its mesh shows it.
  draw('small', grid, voxel); worker.finish(5);
  const small = draw('small', grid, voxel);
  assert.ok(texels(small) < 262_144);
  send(small); textures.drawn(refusal(true));
  assert.equal(asked, 5);
  assert.equal(textures.state('small', 0, voxel, 4 * voxel), 'failed');
  assert.equal(draw('small', grid, voxel), null);
  assert.equal(worker.builds.length, 6, 'not built again');
  textures.dispose();
  // Two asked for in one frame, sent in a later one and refused: both are dropped, the larger sets what is made from
  // then on, and the smaller comes back whole.
  const pair = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  const both = () => { pair.frame(); return [pair.get('a', 'medium', medium, positions, 0, size, 4 * size), pair.get('b', 'small', grid, positions, 0, voxel, 4 * voxel)]; };
  both(); worker.finish(0);
  assert.equal(both()[1], null, 'the first is ready, the second on its way: their group draws nothing yet');
  pair.drawn(refusal(true));
  assert.equal(asked, 5, 'and nothing was sent');
  worker.finish(1);
  const [a, b] = both();
  assert.deepEqual([a.stride, b.stride], [1, 1]);
  send(a); send(b); pair.drawn(refusal(true));
  assert.equal(asked, 6);
  assert.ok(these(about, a.near, a.far, b.near, b.far), 'both were sent in this frame');
  assert.deepEqual(both(), [null, null]);
  assert.deepEqual(worker.builds.slice(2).map(build => build.nearTexels), [count - 1, count - 1]);
  worker.finish(2); worker.finish(3);
  assert.deepEqual(both().map(volume => volume.stride), [2, 1]);
  pair.dispose();
});

// One frame can send them beside another that the card had no memory for: the one texture of a form of many Cages, which its
// error does not name (main.ts askTextures). (Wrong versions seen to fail here: these built coarser, or given up, for it, as
// until the review of 31 December; let pass, so that they are drawn from a card that has not got them; asked about no more
// once they are sent again; no frame asked for in which they are.)
test('textures that the card may have refused for another\'s sake are sent once more as they are, and asked about then', async () => {
  const { createVolumeTextures } = await textureCache();
  let worker, ready = 0; const textures = createVolumeTextures(new Uint8Array(8), () => ready++, 256, () => (worker = new TextureWorker())), send = sender(), said = [];
  const draw = () => { textures.frame(); return textures.get('mesh', 'detail', grid, positions, 0, voxel, 4 * voxel); }, asks = answer => { textures.drawn(sent => { said.push(sent.length); return answer; }); };
  draw(); worker.finish(0); const volume = draw(), frames = ready, texels = volume.near.image.data; assert.equal(send(volume), 'near far');
  asks('again'); assert.deepEqual([said, ready - frames, textures.report().refused], [[2], 1, false]);
  assert.ok(draw() === volume && volume.near.image.data === texels, 'the same ones are drawn from'); assert.equal(worker.builds.length, 1, 'and none is built');
  assert.equal(send(volume), 'near far', 'sent again'); asks(false); assert.deepEqual([said, ready - frames], [[2, 2], 1]);
  assert.equal(send(draw()), ''); asks(true); assert.equal(said.length, 2, 'taken, and asked about no more'); assert.equal(textures.state('detail', 0, voxel, 4 * voxel), 'ready');
  textures.dispose();
});

test('a source is readied for its textures before its grid is made: the same textures, its tree kept for the next', async () => {
  // As the texture worker does: trees kept, one readied ahead.
  const kernel = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  kernel.keepExtensionTrees(true);
  const fresh = volumeTextureData(nano, grid, positions, voxel * 8, 256);
  kernel.prepareExtension(positions);
  const readied = volumeTextureData(kernel, grid, positions, voxel * 8, 256);
  assert.deepEqual(readied.far.texels, fresh.far.texels);
  assert.deepEqual(readied.near.texels, fresh.near.texels);
  // Again, from the kept tree, and at a farther reach.
  assert.deepEqual(volumeTextureData(kernel, grid, positions, voxel * 8, 256).far.texels, fresh.far.texels);
  assert.deepEqual(volumeTextureData(kernel, grid, positions, voxel * 16, 256).far.texels, volumeTextureData(nano, grid, positions, voxel * 16, 256).far.texels);
  // The page's cache hands the source to its worker.
  const { createVolumeTextures } = await textureCache();
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  textures.prepare(positions);
  assert.deepEqual(worker.prepared, [positions]);
  textures.prepare(new Float32Array());
  assert.equal(worker.prepared.length, 1, 'nothing to ready');
  textures.dispose();
});

test('a bake can wait for a source\'s textures: told when they are ready, when they cannot be made, and at once when none are being built', async () => {
  const { createVolumeTextures } = await textureCache();
  let worker;
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => (worker = new TextureWorker()));
  const told = [];
  await textures.built('none asked for');
  assert.equal(textures.get('mesh', 'detail', grid, positions, 0, voxel, 4 * voxel), null);
  textures.built('detail').then(() => told.push('ready'));
  await Promise.resolve();
  assert.deepEqual(told, [], 'not before they are built');
  worker.finish(0);
  await Promise.resolve();
  assert.deepEqual(told, ['ready']);
  assert.ok(textures.get('mesh', 'detail', grid, positions, 0, voxel, 4 * voxel), 'and drawn from the first frame that asks');
  await textures.built('detail');
  // Textures that fail are not waited for either: the mesh is drawn instead.
  assert.equal(textures.get('other', 'broken', grid, positions, 0, voxel, 4 * voxel), null);
  const failed = textures.built('broken').then(() => told.push('failed'));
  const warn = console.warn; console.warn = () => {};
  try { worker.onmessage({ data: { type: 'error', id: worker.builds[1].id, error: 'no room' } }); } finally { console.warn = warn; }
  await failed;
  assert.deepEqual(told, ['ready', 'failed']);
  // Nor ones given up: the cache disposed while they build.
  assert.equal(textures.get('third', 'late', grid, positions, 0, voxel, 4 * voxel), null);
  const dropped = textures.built('late').then(() => told.push('dropped'));
  textures.dispose();
  await dropped;
  assert.deepEqual(told, ['ready', 'failed', 'dropped']);
});

// A worker that fails as a whole (its script did not load, or it fell over)
// raises an error event, and answers nothing after it. What was being built
// is left to its mesh; and what is asked for later goes to a fresh worker,
// never to the one that failed (whose silence left a later source building
// for good: its mesh drawn for the rest of the session, a bake with the GPU
// display on waiting until Escape).
test('after a worker fails, later sources are built by a fresh one, and none waits for the one that failed', async () => {
  const { createVolumeTextures } = await textureCache();
  const workers = [];
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => {
    const worker = new TextureWorker(); worker.terminated = false; worker.terminate = () => { worker.terminated = true; };
    workers.push(worker); return worker;
  });
  const draw = key => { textures.frame(); return textures.get('mesh', key, grid, positions, 0, voxel, 4 * voxel); };
  assert.equal(draw('first'), null);
  assert.equal(textures.state('first', 0, voxel, 4 * voxel), 'building');
  workers[0].onerror({ message: 'Worker script failed', preventDefault() {} });
  assert.equal(textures.state('first', 0, voxel, 4 * voxel), 'failed', 'what was being built is left to its mesh');
  await textures.built('first');
  assert.equal(workers[0].terminated, true, 'the worker that failed is let go');
  // A new detail, after: built, not left waiting on the worker that failed.
  assert.equal(draw('second'), null);
  assert.equal(workers.length, 2, 'a fresh worker');
  assert.equal(workers[1].builds.length, 1);
  workers[1].finish(0);
  assert.ok(draw('second'), 'drawn from its textures');
  assert.equal(workers[0].builds.length, 1, 'nothing more sent to the one that failed');
  textures.dispose();
});

// A page where no worker can be started at all (a viewer whose page forbids
// them: the geometry and mesh workers fall back to the page there). What would
// be built is left to its mesh, each source once, as from a worker that fails;
// and nothing asked of the textures throws. (It threw instead: as any project
// was opened, which then failed; from To SDF before its conversion began,
// which left the scene busy for good; and from each frame that drew a
// converted mesh.)
test('where no texture worker can be started, each source is left to its mesh once, and nothing asked of the textures throws', async () => {
  const { createVolumeTextures } = await textureCache();
  let blocked = true, attempts = 0;
  const workers = [];
  const textures = createVolumeTextures(new Uint8Array(8), () => {}, 256, () => {
    attempts++;
    if (blocked) throw new Error('Workers are not allowed on this page');
    const worker = new TextureWorker(); workers.push(worker); return worker;
  });
  const draw = key => { textures.frame(); return textures.get('mesh', key, grid, positions, 0, voxel, 4 * voxel); };
  assert.doesNotThrow(() => textures.warm(), 'as a project is opened');
  assert.doesNotThrow(() => textures.prepare(positions), 'as To SDF readies its source');
  let drawn;
  assert.doesNotThrow(() => { drawn = draw('first'); }, 'as a frame draws a converted mesh');
  assert.equal(drawn, null, 'its mesh is drawn');
  assert.equal(textures.state('first', 0, voxel, 4 * voxel), 'failed');
  assert.equal(textures.building('first'), false);
  await textures.built('first');
  // Not asked again for the same source, frame after frame.
  const tried = attempts;
  assert.equal(draw('first'), null);
  assert.equal(attempts, tried);
  // A worker that can be started later builds what is asked for then.
  blocked = false;
  assert.equal(draw('second'), null);
  assert.equal(workers.length, 1); assert.equal(workers[0].builds.length, 1);
  workers[0].finish(0);
  assert.ok(draw('second'), 'drawn from its textures');
  textures.dispose();
});
