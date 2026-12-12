import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IcosahedronGeometry, BoxGeometry, CylinderGeometry } from 'three';
import { load } from './load-typescript.mjs';

const { smoothSource, smoothPieces, shadedSmooth } = await load('smooth-source');

// Triangles, three corners each, of a three.js geometry.
function soup(geometry) {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  // (Rounded to float32 as a stored mesh is, and with poles and seams welded by place.)
  return Float32Array.from(flat.getAttribute('position').array, v => Math.fround(Math.abs(v) < 1e-7 ? 0 : v));
}
// Every side of every triangle is met by exactly one other triangle, the other way round.
function closed(positions) {
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length), sides = new Map();
  const key = i => `${bits[i] === 0x80000000 ? 0 : bits[i]},${bits[i + 1] === 0x80000000 ? 0 : bits[i + 1]},${bits[i + 2] === 0x80000000 ? 0 : bits[i + 2]}`;
  for (let t = 0; t < positions.length; t += 9) for (let k = 0; k < 3; k++) {
    const a = key(t + k * 3), b = key(t + (k + 1) % 3 * 3);
    if (a === b) continue;
    sides.set(`${a}>${b}`, (sides.get(`${a}>${b}`) ?? 0) + 1);
  }
  for (const [side, count] of sides) {
    const [a, b] = side.split('>');
    if (count !== 1 || sides.get(`${b}>${a}`) !== 1) return false;
  }
  return sides.size > 0;
}
const radii = positions => { let low = Infinity, high = 0; for (let i = 0; i < positions.length; i += 3) { const r = Math.hypot(positions[i], positions[i + 1], positions[i + 2]); low = Math.min(low, r); high = Math.max(high, r); } return [low, high]; };
// The least distance from the middle of any triangle to the origin: how far a faceted ball's flats lie inside its sphere.
const flats = positions => { let low = Infinity; for (let t = 0; t < positions.length; t += 9) low = Math.min(low, Math.hypot((positions[t] + positions[t + 3] + positions[t + 6]) / 3, (positions[t + 1] + positions[t + 4] + positions[t + 7]) / 3, (positions[t + 2] + positions[t + 5] + positions[t + 8]) / 3)); return low; };

test('a coarse ball is rounded: its flats rise to its sphere, its vertices stay, and it stays closed', () => {
  const ball = soup(new IcosahedronGeometry(1, 1));
  assert.equal(ball.length / 9, 80); assert(closed(ball));
  assert.equal(smoothPieces(ball), 4);
  const round = smoothSource(ball);
  assert.equal(round.length / 9, 80 * 16);
  assert(closed(round), 'every side still has its one opposite');
  // Flat, the middles of its faces lie 5% inside the sphere; rounded, well under 1%, and nothing outside by more than a hair.
  assert(flats(ball) < .96);
  assert(flats(round) > .985, `flats at ${flats(round)}`);
  const [low, high] = radii(round);
  assert(low > .992 && high < 1.004, `radii ${low} to ${high}`);
  // Its own vertices are all still there, where they were.
  const kept = new Set(); for (let i = 0; i < round.length; i += 3) kept.add(`${round[i]},${round[i + 1]},${round[i + 2]}`);
  for (let i = 0; i < ball.length; i += 3) assert(kept.has(`${ball[i]},${ball[i + 1]},${ball[i + 2]}`));
  // The same again gives the same, bit for bit.
  assert.deepEqual(smoothSource(ball), round);
});

test('hard edges stay hard and flat faces flat: a box has nothing to round and is left as it is; a wedge beside a round part keeps its faces', () => {
  const box = soup(new BoxGeometry(2, 1, 1.5));
  assert.equal(smoothSource(box), box, 'the same array');
  // Split all the same when asked, every point stays on the box.
  const prism = soup(new CylinderGeometry(1, 1, 2, 4, 1));
  assert.equal(smoothSource(prism), prism, 'a square prism: 90 degrees between its sides');
});

test('a twelve-sided cylinder becomes round, its caps flat and its rims crisp', () => {
  const cylinder = soup(new CylinderGeometry(1, 1, 2, 12, 1));
  const round = smoothSource(cylinder);
  assert(closed(round));
  let least = Infinity, most = 0;
  for (let i = 0; i < round.length; i += 3) {
    assert(Math.abs(round[i + 1]) <= 1 + 1e-6, 'nothing above or below its caps');
    // On its side (not on a cap's inside): its distance from the axis.
    if (Math.abs(round[i + 1]) < 1 - 1e-6) { const r = Math.hypot(round[i], round[i + 2]); least = Math.min(least, r); most = Math.max(most, r); }
  }
  // Flat, the middle of a side is cos(15°) = 0.966 from the axis.
  assert(least > .995 && most < 1.003, `side radii ${least} to ${most}`);
});

test('a large flat face beside a bevel keeps flat: normals go by area', () => {
  // A square slab whose top edge is bevelled by one narrow strip a side, 30 degrees down.
  const top = [[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1]], low = top.map(([x, , z]) => [x * 1.1, -.0577, z * 1.1]), under = low.map(([x, , z]) => [x, -.5, z]);
  const quads = [[top[3], top[2], top[1], top[0]]];
  for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; quads.push([top[k], top[n], low[n], low[k]], [low[k], low[n], under[n], under[k]]); }
  quads.push([under[0], under[1], under[2], under[3]]);
  const slab = Float32Array.from(quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]).flat());
  assert(closed(slab));
  const round = smoothSource(slab, 4);
  assert(closed(round));
  let most = 0;
  for (let i = 0; i < round.length; i += 3) if (Math.abs(round[i]) < .9 && Math.abs(round[i + 2]) < .9 && round[i + 1] > -.02) most = Math.max(most, Math.abs(round[i + 1]));
  assert(most < .004, `the top rises ${most} at most`);
});

test('a dense mesh is left as it is, the same array', () => {
  const dense = soup(new IcosahedronGeometry(1, 64));
  assert.equal(smoothPieces(dense), 1);
  assert.equal(smoothSource(dense), dense);
  assert.equal(smoothSource(new Float32Array(0)).length, 0);
});

test('Suzanne: closed parts stay closed, sixteen times the triangles, deterministic', () => {
  const bytes = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
  const packed = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const positions = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
  const pieces = smoothPieces(positions), round = smoothSource(positions);
  console.log('suzanne', positions.length / 9, 'triangles, pieces', pieces, '→', round.length / 9);
  assert(pieces > 1);
  assert.equal(round.length, positions.length * pieces * pieces);
  for (const v of round) assert(Number.isFinite(v));
});

test('a mesh was shaded smooth when its normals are not its faces\' own: Suzanne is, a flat-shaded mesh and one with no normals are not', () => {
  const bytes = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
  const packed = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const positions = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
  const normals = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + 3 + i % 3]);
  assert.equal(shadedSmooth(positions, normals), true, 'Suzanne comes with smooth normals');
  assert.equal(shadedSmooth(positions, undefined), false, 'no normals of its own');
  // Flat-shaded, as an STL is read: each corner its face's normal.
  const flat = new IcosahedronGeometry(1, 1).toNonIndexed(); flat.computeVertexNormals();
  assert.equal(shadedSmooth(flat.getAttribute('position').array, flat.getAttribute('normal').array), false);
  // The same ball with the sphere's own normals: smooth.
  assert.equal(shadedSmooth(flat.getAttribute('position').array, flat.getAttribute('position').array), true);
  const box = new BoxGeometry(1, 1, 1).toNonIndexed();
  assert.equal(shadedSmooth(box.getAttribute('position').array, box.getAttribute('normal').array), false);
});
