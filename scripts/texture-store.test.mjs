import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { load } from './load-typescript.mjs';
import { icosphereTriangles, boxTriangles } from './volume-experiment-fixtures.mjs';

// Converted meshes' display textures kept in a browser (src/texture-store.ts):
// a record read back is the textures that were built, to the last texel; one
// that is not whole, or not what the build asking would make, is nothing;
// and the key holds everything the texels depend on.

const { packTextures, unpackTextures, textureKey } = await load('texture-store');
const { volumeTextureData, TEXTURE_FORMAT, NEAR_TEXELS } = await load('volume-texture');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const positions = icosphereTriangles(1, 3), voxel = 2 / 40;
const grid = nano.convert(positions, { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 1024 }, true);
const cap = .4, built = volumeTextureData(nano, grid, positions, cap);
const sha = data => createHash('sha256').update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest('hex');

test('textures kept are read back as they were built, each in a buffer of its own', () => {
  const packed = packTextures(built), back = unpackTextures(packed, cap, 256, NEAR_TEXELS);
  assert.ok(back);
  const { texels: nearTexels, ...near } = back.near, { texels: farTexels, ...far } = back.far;
  const { texels: builtNear, ...nearBuilt } = built.near, { texels: builtFar, ...farBuilt } = built.far;
  assert.deepEqual(near, nearBuilt); assert.deepEqual(far, farBuilt);
  assert.deepEqual(nearTexels, builtNear); assert.deepEqual(farTexels, builtFar);
  assert.notEqual(nearTexels.buffer, packed.buffer); assert.notEqual(nearTexels.buffer, farTexels.buffer);
  assert.equal(nearTexels.byteLength, nearTexels.buffer.byteLength); assert.equal(farTexels.byteLength, farTexels.buffer.byteLength);
  // (A record inside a larger buffer, as a store may hand it back.)
  const within = new Uint8Array(packed.byteLength + 9); within.set(packed, 5);
  assert.deepEqual(unpackTextures(within.subarray(5, 5 + packed.byteLength), cap, 256, NEAR_TEXELS).far.texels, builtFar);
});

test('a record that is not whole, or not what this build would make, is nothing', () => {
  const packed = packTextures(built), length = new DataView(packed.buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(packed.subarray(4, 4 + length)));
  const edited = change => {
    const next = structuredClone(header); change(next);
    let text = JSON.stringify(next); if (text.length % 2) text += ' ';
    const out = new Uint8Array(4 + text.length + packed.byteLength - 4 - length);
    new DataView(out.buffer).setUint32(0, text.length, true); out.set(new TextEncoder().encode(text), 4); out.set(packed.subarray(4 + length), 4 + text.length);
    return out;
  };
  assert.ok(unpackTextures(edited(() => {}), cap, 256, NEAR_TEXELS), 'the header written again is the same record');
  for (const [name, record, ...asked] of [
    ['empty', new Uint8Array(0)], ['cut short', packed.subarray(0, packed.byteLength - 2)], ['with more after it', new Uint8Array([...packed, 0, 0])],
    ['no header', new Uint8Array([255, 255, 255, 127, 1, 2])], ['a header that is not JSON', (() => { const out = packed.slice(); out[5] = 0; return out; })()],
    ['built for another reach', packed, cap * 2], ['more texels along an axis than the GPU takes', packed, cap, 16], ['more near texels than asked', packed, cap, 256, 1000],
    ['a far lattice this code would not lay out', edited(next => { next.far.spacing *= 1.01; })],
    ['a far origin moved', edited(next => { next.far.origin[1] += .001; })],
    ['fewer nodes than texels', edited(next => { next.near.counts[0] -= 1; })],
    ['a spacing of nothing', edited(next => { next.near.spacing = 0; })], ['no band', edited(next => { delete next.near.band; })],
    ['counts that are no counts', edited(next => { next.far.counts = [2.5, 3, 4]; })],
  ]) assert.equal(unpackTextures(record, asked[0] ?? cap, asked[1] ?? 256, asked[2] ?? NEAR_TEXELS), undefined, name);
});

test('the key holds what changes the texels: grid, triangles, reach, limits, kernel', async () => {
  const key = (g = grid, t = positions, c = cap, m = 256, n = NEAR_TEXELS, k = 'kernel') => textureKey(g, t, c, m, n, k);
  const base = await key();
  assert.equal(base, await key(grid.slice(), positions.slice()), 'the same bytes in other arrays');
  assert.match(base, new RegExp(`^t:[0-9a-f]{64}:[0-9a-f]{64}:[0-9a-f]+:256:${NEAR_TEXELS}:kernel:${TEXTURE_FORMAT}$`));
  const other = grid.slice(); other[other.length - 1] ^= 1;
  const moved = positions.slice(); moved[0] += 1e-6;
  const keys = [base, await key(other), await key(grid, moved), await key(grid, positions, cap * 2), await key(grid, positions, cap, 128),
    await key(grid, positions, cap, 256, 4_194_304), await key(grid, positions, cap, 256, NEAR_TEXELS, 'another')];
  assert.equal(new Set(keys).size, keys.length);
});

// Textures built with Crisp edges (two values a texel in the near one) are
// kept under a key of their own, and read back whole; a record of them is
// nothing to a build that did not ask for them.
test('textures built with Crisp edges are kept apart from those without, and read back as built', async () => {
  const { boxTriangles } = await import('./volume-experiment-fixtures.mjs');
  const box = boxTriangles(.6, .5, .4), step = .6 / 32;
  const boxGrid = nano.convert(box, { voxelSize: step, previewVoxelSize: step, exportVoxelSize: step, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  const crisp = volumeTextureData(nano, boxGrid, box, cap, 256, NEAR_TEXELS, undefined, true), plain = volumeTextureData(nano, boxGrid, box, cap, 256, NEAR_TEXELS);
  assert.equal(crisp.near.channels, 2); assert.equal(crisp.near.texels.length, 2 * plain.near.texels.length);
  const packed = packTextures(crisp), back = unpackTextures(packed, cap, 256, NEAR_TEXELS, true);
  assert.ok(back); assert.equal(back.near.channels, 2);
  assert.deepEqual(back.near.texels, crisp.near.texels); assert.deepEqual(back.far.texels, crisp.far.texels);
  assert.equal(unpackTextures(packed, cap, 256, NEAR_TEXELS), undefined, 'not what a build without the tick makes');
  assert.equal(unpackTextures(packed.subarray(0, packed.byteLength - 2), cap, 256, NEAR_TEXELS, true), undefined, 'cut short');
  // Plain textures are packed as they always were (no word of channels), and a build with the tick may read such
  // a record under its own key: what it makes of a form with no crease.
  assert.equal(new TextDecoder().decode(packTextures(plain).subarray(4, 200)).includes('channels'), false);
  assert.ok(unpackTextures(packTextures(plain), cap, 256, NEAR_TEXELS, true));
  const without = await textureKey(boxGrid, box, cap, 256, NEAR_TEXELS, 'kernel'), withTick = await textureKey(boxGrid, box, cap, 256, NEAR_TEXELS, 'kernel', true);
  assert.equal(without, await textureKey(boxGrid, box, cap, 256, NEAR_TEXELS, 'kernel', false));
  assert.match(without, new RegExp(`:kernel:${TEXTURE_FORMAT}$`), 'without the tick, the key it always had');
  assert.equal(withTick, `${without}:crisp60`);
});

// A near texture widened past its band (volume-texture.ts widen, where a
// group's blends are wide) is kept under a key of its own, and read back
// whole; a narrow one is never taken for a wide one, nor a wide for a narrow.
test('a near texture widened past its band is kept apart, and read back only for a build asking as far', async () => {
  const wide = [.3, .2], built2 = volumeTextureData(nano, grid, positions, cap, 256, NEAR_TEXELS, undefined, false, wide);
  assert.ok(built2.near.reach);
  const packed = packTextures(built2), back = unpackTextures(packed, cap, 256, NEAR_TEXELS, false, wide);
  assert.ok(back); assert.deepEqual(back.near.reach, built2.near.reach); assert.deepEqual(back.near.texels, built2.near.texels);
  assert.equal(unpackTextures(packed, cap, 256, NEAR_TEXELS), undefined, 'not what a build asking for none makes');
  assert.equal(unpackTextures(packed, cap, 256, NEAR_TEXELS, false, [.5, .2]), undefined, 'nor one asking farther outside');
  assert.equal(unpackTextures(packed, cap, 256, NEAR_TEXELS, false, [.3, .4]), undefined, 'or inside');
  assert.equal(unpackTextures(packed, cap, 256, NEAR_TEXELS, false, [.3, 0]), undefined, 'or none inside');
  assert.equal(unpackTextures(packTextures(built), cap, 256, NEAR_TEXELS, false, wide), undefined, 'a narrow one is not taken for a wide one');
  assert.equal(new TextDecoder().decode(packTextures(built).subarray(4, 200)).includes('reach'), false, 'a narrow one packed as it always was');
  const without = await textureKey(grid, positions, cap, 256, NEAR_TEXELS, 'kernel');
  assert.equal(await textureKey(grid, positions, cap, 256, NEAR_TEXELS, 'kernel', false, [0, 0]), without, 'none asked: the key it always had');
  const keys = [without, await textureKey(grid, positions, cap, 256, NEAR_TEXELS, 'kernel', false, wide), await textureKey(grid, positions, cap, 256, NEAR_TEXELS, 'kernel', false, [.3, 0]),
    await textureKey(grid, positions, cap, 256, NEAR_TEXELS, 'kernel', false, [.2, .3]), await textureKey(grid, positions, cap, 256, NEAR_TEXELS, 'kernel', true, wide)];
  assert.equal(new Set(keys).size, keys.length, 'and a key for each reach');
});

// What volume-texture.ts and the kernel make of this grid and these triangles
// today. Where this fails because the kernel changed them, set the digest
// here (the key holds the kernel's own digest: old records are not read).
// Where volume-texture.ts changed them, raise TEXTURE_FORMAT as well, or
// textures kept by the build before would be read back as today's.
const PINNED = '6a4a6610298a7e3e623734f2d8240b279284dd2ab41ccc9066bb6097ec868729679f8c7d26abb16f78730b884b35144955ae5a17ea735e550873d2bcb2e6af04d1263511f791dc913f0911d4b9c59c14ebb73cf9eb356032bc0d651508d7dbdb';
// (2, 13 December: a widened near texture with Crisp edges lost its second values beside creases, and was kept
// under the key a sound one has: none kept before is read.)
test('the textures of one mesh are as they were when the format was numbered', () => {
  assert.equal(TEXTURE_FORMAT, 2);
  const { near, far } = built;
  assert.equal(sha(new Float64Array([...near.origin, near.spacing, ...near.counts, near.band, ...far.origin, far.spacing, ...far.counts, far.cap])) + sha(near.texels) + sha(far.texels), PINNED);
});
// The same for a near texture widened past its band (volume-texture.ts widen), plain and with Crisp edges (a
// box: creases on every edge, two values a texel beside them): what widen writes is kept as well.
const PINNED_WIDE = '006408257012584386571798c3c8d0910ca41379ab20142b444859f2c1f58664c0251bebb534b7697cf07d88787a2a487755dd121302023cd47ab1f079a0142f', PINNED_CRISP = '2272cc7dd69ea9778a4fa2793898bb633bb72605207a1876c0de013d73b9431c6584823fd2a1b6b35297451e9f56b3cbbd5989fffab22d144d3a251444beb05d';
test('widened textures, plain and with Crisp edges, are as they were when the format was numbered', () => {
  const digest = ({ near }) => sha(new Float64Array([...near.origin, near.spacing, ...near.counts, near.band, ...near.reach, near.channels ?? 1])) + sha(near.texels);
  assert.equal(digest(volumeTextureData(nano, grid, positions, cap, 256, NEAR_TEXELS, undefined, false, [.3, .2])), PINNED_WIDE, 'widened');
  const box = boxTriangles(1.2, .8, .6), boxGrid = nano.convert(box, { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  const crisp = volumeTextureData(nano, boxGrid, box, cap, 256, NEAR_TEXELS, undefined, true, [.3, .2]);
  assert.equal(crisp.near.channels, 2);
  assert.equal(digest(crisp), PINNED_CRISP, 'widened, with Crisp edges');
});
