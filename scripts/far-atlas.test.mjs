import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The far textures of a group's grids in one (src/far-atlas.ts): where each stands, what is written, and what is sent to
// the graphics card as a grid is dragged. The pictures drawn from it: scripts/browser/gpu-preview.spec.mjs.
const { ATLAS_SIDE, createFarAtlas, packRooms, roomFor } = await load('far-atlas');
const { FAR_TEXELS, farLattice } = await load('volume-texture');

function randomOf(seed) { return () => { seed = Math.imul(seed ^ seed >>> 15, seed | 1); seed ^= seed + Math.imul(seed ^ seed >>> 7, seed | 61); return ((seed ^ seed >>> 14) >>> 0) / 4294967296; }; }
/** A far texture of so many texels each way, each texel its own number (from `first`). */
function far([x, y, z], first = 1) {
  const data = new Uint16Array(x * y * z); for (let i = 0; i < data.length; i++) data[i] = (first + i) % 65521;
  return { far: new THREE.Data3DTexture(data, x, y, z) };
}
/** Sizes a far texture may have, however unlike a form's: up to 256 texels along each axis, and FAR_TEXELS in all; each third set
 * of long and flat ones, as large as they come. */
function sizes(random, count) {
  const large = random() < 1 / 3;
  return Array.from({ length: count }, () => {
    const size = [0, 1, 2].map(() => 2 + Math.floor(random() ** 2 * 254)), axis = Math.floor(random() * 3);
    if (large) size[axis] = random() < .5 ? 256 : 2 + Math.floor(random() * 14);
    if (large) for (const other of [0, 1, 2]) if (other !== axis) size[other] = Math.min(256, Math.floor(Math.sqrt(FAR_TEXELS / size[axis])));
    while (size[0] * size[1] * size[2] > FAR_TEXELS) size[size.indexOf(Math.max(...size))] = Math.floor(Math.max(...size) * .9);
    return size;
  });
}
/** Sizes as forms have them: long along any one axis, `samples` of the grid's steps along it, the texture reaching 4 to 64 of them past it. */
const forms = (random, count, samples) => Array.from({ length: count }, () => {
  const longest = Math.floor(random() * 3), spacing = 1 / samples;
  const counts = [0, 1, 2].map(axis => Math.ceil((axis === longest ? 1 : Math.max(.05, random() ** 2)) / spacing) + 11);
  return farLattice({ origin: [0, 0, 0], spacing, counts }, spacing * 2 ** (2 + Math.floor(random() * 5))).counts;
});
const apart = (places, rooms) => places.every((a, i) => places.every((b, j) => i === j || [0, 1, 2].some(axis => a[axis] + rooms[i][axis] <= b[axis] || b[axis] + rooms[j][axis] <= a[axis])));
/** Every texel of a grid as the atlas holds it at its place: how many differ from its own. */
function wrong({ texture, size, places }, volumes) {
  let count = 0;
  volumes.forEach(({ far: { image: { width, height, depth, data } } }, slot) => {
    for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
      if (texture.image.data[((places[slot][2] + z) * size[1] + places[slot][1] + y) * size[0] + places[slot][0] + x] !== data[(z * height + y) * width + x]) count++;
  });
  return count;
}

test('rooms stand apart in a box, whatever their shapes, and eight always find room; for real forms it is a small one', () => {
  const random = randomOf(4177), volume = size => size[0] * size[1] * size[2];
  let judged = 0;
  const packed = asked => {
    const rooms = asked.map(size => size.map(roomFor)), { places, size } = packRooms(rooms);
    assert.ok(apart(places, rooms), `none in another: ${JSON.stringify(rooms)}`);
    assert.ok(places.every((place, i) => place.every((at, axis) => at >= 0 && at + rooms[i][axis] <= size[axis])), 'all within the box');
    assert.ok(Math.max(...size) <= ATLAS_SIDE);
    judged++;
    return { texels: volume(size), share: volume(size) / rooms.reduce((all, room) => all + volume(room), 0) };
  };
  for (let round = 0; round < 1200; round++) packed(sizes(random, 1 + round % 8));
  // (Balanced, and Extra fine. Two bytes a texel.)
  for (const [samples, typical, most] of [[150, 2, 12], [330, 3, 24]]) {
    const all = Array.from({ length: 200 }, (_, round) => packed(forms(random, 4 + round % 5, samples)));
    const share = all.reduce((sum, one) => sum + one.share, 0) / all.length, largest = Math.max(...all.map(one => one.texels)) * 2 / 2 ** 20;
    assert.ok(share < typical, `the box against its rooms, on average: ${share}`); assert.ok(largest < most, `${largest} MB at most`);
  }
  assert.equal(judged, 1600);
  // Eight alike leave no room between them; nor do eight of the longest, side by side. (A row of the first is longer than the
  // atlas may be: laid out only so, the eighth left seven rooms empty.)
  for (const cube of [64, 72, 40]) assert.equal(volume(packRooms(Array(8).fill([cube, cube, cube])).size), 8 * cube ** 3);
  for (const long of [[264, 40, 40], [40, 264, 40], [40, 40, 264]]) {
    const { places, size } = packRooms(Array(8).fill(long)); assert.ok(apart(places, Array(8).fill(long))); assert.equal(volume(size), 8 * volume(long)); assert.equal(Math.max(...size), 320);
  }
  // Within the side wherever there is room, though a longer box would be a smaller one (three in a row).
  assert.deepEqual(packRooms(Array(3).fill([40, 40, 40]), 100).size.sort((a, b) => a - b), [40, 80, 80]); assert.equal(Math.max(...packRooms(Array(3).fill([40, 40, 40]), 120).size), 120);
  // A side too short for them: they go past it, and none is laid over another.
  const past = Array.from({ length: 8 }, (_, i) => [64, 40 + 8 * (i % 3), 64]), laid = packRooms(past, 100); assert.ok(apart(laid.places, past)); assert.ok(Math.max(...laid.size) > 100);
  // As long as the page can make one, of a near grid of 512 nodes along a side (gpuAxis in main.ts), however far it reaches.
  let longest = 0; for (const nodes of [[512, 4, 4], [512, 16, 7], [512, 512, 5], [512, 128, 32]]) for (const stride of [1, 2, 3, 5, 8, 16]) for (let reach = 8; reach < 4096; reach *= 2)
    longest = Math.max(longest, ...farLattice({ origin: [0, 0, 0], spacing: 1, counts: nodes }, Math.max(2, reach / stride)).counts);
  assert.ok(longest > 200 && longest < 300, `${longest}: past ${ATLAS_SIDE} it would have no room by itself`);
});

test('the atlas holds every grid\'s texels at its place, a texel or more from its neighbours, and is made once', () => {
  const random = randomOf(99), went = [], atlas = createFarAtlas(undefined, texture => went.push(texture));
  let judged = 0; assert.equal(atlas.bytes, 0);
  for (const count of [1, 4, 6, 8]) {
    const volumes = sizes(random, count).map((size, i) => far(size.map(n => Math.min(n, 40)), 1 + 977 * i)), made = atlas.of(volumes);
    assert.equal(wrong(made, volumes), 0); judged += count;
    assert.ok(apart(made.places, volumes.map(({ far: { image } }) => [image.width + 1, image.height + 1, image.depth + 1])), 'a texel between them');
    const { version } = made.texture;
    assert.equal(atlas.of(volumes), made); assert.equal(made.texture.version, version, 'the same grids: nothing sent again');
    // As the far textures themselves are read (volume-textures.ts): half floats, one a texel, joined by straight lines.
    assert.deepEqual([made.texture.format, made.texture.type, made.texture.minFilter, made.texture.magFilter, made.texture.unpackAlignment, made.texture.generateMipmaps],
      [THREE.RedFormat, THREE.HalfFloatType, THREE.LinearFilter, THREE.LinearFilter, 1, false]);
    assert.deepEqual([made.texture.wrapS, made.texture.wrapT, made.texture.wrapR], Array(3).fill(THREE.ClampToEdgeWrapping));
    assert.deepEqual(Object.values(made.texture.image).slice(1), [...made.size]); assert.equal(atlas.bytes, made.texture.image.data.byteLength);
    // (Told of as it goes to the card, for the page to ask whether it was taken.)
    assert.deepEqual(went.splice(0), []); made.texture.onUpdate(made.texture); assert.deepEqual(went.splice(0), [made.texture]);
  }
  assert.equal(judged, 19); atlas.dispose(); assert.equal(atlas.bytes, 0);
});

// Wrong versions that this fails, each tried: a slot's texels sent and not kept on the page; the whole sent with every
// pose; a slot sent before the card has the atlas; the old atlas never let go of; a room kept for a grid it does not fit;
// the old one kept for fewer grids.
test('a grid that changes is sent by itself, in its own room; one that outgrows its room has the atlas made anew', () => {
  const sent = [], atlas = createFarAtlas((from, into, place) => sent.push({ from, into, place: place.toArray() }));
  const volumes = [far([20, 20, 20]), far([30, 12, 9], 500), far([17, 17, 17], 900), far([8, 8, 8], 40)], made = atlas.of(volumes), whole = made.texture.version;
  assert.equal(sent.length, 0); assert.ok(whole > 0, 'the first time, the whole');
  // Changed before the card has it: it goes with the whole.
  volumes[1] = far([31, 11, 9], 7000);
  assert.equal(atlas.of(volumes), made); assert.equal(sent.length, 0); assert.ok(made.texture.version > whole); assert.equal(wrong(made, volumes), 0);
  // On the card (three.js tells it when it has sent it): that slot alone, as a texture the card has never seen.
  made.texture.onUpdate(made.texture);
  const { version } = made.texture;
  for (const [slot, next] of [[2, far([18, 16, 17], 3000)], [0, far([23, 23, 23], 8000)], [2, far([12, 12, 12], 100)]]) {
    volumes[slot] = next; sent.length = 0;
    assert.equal(atlas.of(volumes), made); assert.equal(made.texture.version, version, 'not the whole');
    assert.equal(sent.length, 1); assert.equal(sent[0].into, made.texture); assert.deepEqual(sent[0].place, [...made.places[slot]]);
    const { image } = sent[0].from; assert.deepEqual([image.width, image.height, image.depth], [next.far.image.width, next.far.image.height, next.far.image.depth]);
    assert.equal(image.data, next.far.image.data); assert.notEqual(sent[0].from, next.far, 'not the grid\'s own texture, which the card may hold');
    assert.deepEqual([sent[0].from.format, sent[0].from.type, sent[0].from.unpackAlignment], [THREE.RedFormat, THREE.HalfFloatType, 1]);
    assert.equal(wrong(made, volumes), 0, 'and kept here, for a card that is reset');
  }
  // Too long for its room, or another number of grids: a new one, the old let go of.
  let disposed = 0; made.texture.addEventListener('dispose', () => disposed++);
  sent.length = 0; volumes[3] = far([24, 8, 8], 60);
  const again = atlas.of(volumes); assert.notEqual(again, made); assert.equal(disposed, 1); assert.equal(sent.length, 0); assert.equal(wrong(again, volumes), 0);
  // (Fewer of them, each in a room that would hold it still: the room of those gone is not kept.)
  const three = volumes.slice(0, 3), fewer = atlas.of(three); assert.notEqual(fewer, again); assert.equal(fewer.places.length, 3); assert.equal(wrong(fewer, three), 0);
  let gone = 0; fewer.texture.addEventListener('dispose', () => gone++); atlas.dispose(); assert.equal(gone, 1);
  assert.notEqual(atlas.of(three), fewer);
});
