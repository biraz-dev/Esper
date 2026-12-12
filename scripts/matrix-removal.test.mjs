import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Matrix's check B, first version (src/matrix-removal.ts, docs/matrix-check-b.md):
// the pieces as solids of plaster, which is in which one's way, and the order
// they come off in. Hand-made surfaces first, then real jobs.
const { checkRemoval, removalOrder, WHY } = await load('matrix-removal');
const { executeMatrixJob } = await load('matrix-job');
const { findSeams, seamSurface, seamCounts, seamLean, judgeWall, countSeams, SEAM, FIN } = await load('matrix-seams');
const { solidsSaid } = await load('matrix-line');
const { PULL } = await load('matrix-release');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = async () => (await WebAssembly.instantiate(bytes)).instance.exports;

// --- Hand-made surfaces: points (position and normal), a piece for each. All in millimetres, wall 25. ---
const WALL = 25, SPACING = 2;
/** A surface from a patch: `at(u, v)` gives a point and its normal, `piece(u, v)` its piece; one point to each
 * spacing square of u and v, shaken a little (the same way every time) so that nothing lines up with the check's cells. */
const patch = (u0, u1, v0, v1, at, piece, out = { points: [], piece: [] }, spacing = SPACING) => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let u = u0 + spacing / 2; u < u1; u += spacing) for (let v = v0 + spacing / 2; v < v1; v += spacing) {
    const pu = u + (random() - .5) * spacing * .8, pv = v + (random() - .5) * spacing * .8;
    out.points.push(...at(pu, pv)); out.piece.push(piece(pu, pv));
  }
  return out;
};
const made = out => ({ points: Float32Array.from(out.points), piece: Uint8Array.from(out.piece) });
/** A flat top (z = 0, facing up), 60 by 40, in pieces side by side along x: piece n from `edges[n - 1]` to `edges[n]`. */
const flat = (edges = [0]) => made(patch(-30, 30, -20, 20, (x, y) => [x, y, 0, 0, 0, 1], x => edges.filter(edge => x >= edge).length));
const up = [0, 0, 1], leaning = (degrees, towards = -1) => [towards * Math.sin(degrees * Math.PI / 180), 0, Math.cos(degrees * Math.PI / 180)];
const check = (surface, pulls, more = {}) => checkRemoval({ ...surface, pulls: pulls.flat(), wall: WALL, spacing: SPACING, ...more });
const pairs = list => list.map(entry => [entry[0], entry[1]]);
const unit3 = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
const said = r => JSON.stringify({ blocks: r.blocks, unresolved: r.unresolved, order: r.order, stuck: r.stuck, anyOrder: r.anyOrder, sure: r.sure, coarse: r.coarse });
/** Whether the answer names `blocked` as in `by`'s way at all: a certain block, or a pair it could not call. */
const seen = (r, blocked, by) => [...r.blocks, ...r.unresolved].some(entry => entry[0] === blocked && entry[1] === by);
/** A valley: two flanks at a right angle meeting at x = 0, z = 0, the left one `left` up its slope and the right one
 * `right`, 40 mm long; piece 0 on the left, piece 1 on the right. Square off itself, each flank's pull crosses the other. */
const R = Math.SQRT1_2, offLeft = [R, 0, R], offRight = [-R, 0, R];
const valley = (left = 30, right = left, spacing = SPACING) => made(patch(-left, right, -20, 20, (s, y) => { const d = Math.abs(s) * R, side = Math.sign(s) || 1; return [side * d, y, d, -side * R, 0, R]; }, s => s < 0 ? 0 : 1, undefined, spacing));

test('the order: any piece nothing blocks comes off, and again; cycles are named, and those that only wait behind them', () => {
  // Nothing blocks anything: any order.
  assert.deepEqual(removalOrder([], 3), { order: [0, 1, 2], first: [0, 1, 2], stuck: [], behind: [], anyOrder: true });
  // A chain: 0 waits for 1, 1 for 2.
  const chain = removalOrder([[0, 1], [1, 2]]);
  assert.deepEqual(chain.order, [2, 1, 0]); assert.equal(chain.anyOrder, false);
  // The share of a block rides along and is ignored; a piece nobody names still has its place.
  assert.deepEqual(removalOrder([[2, 0, .25]], 4).order, [0, 1, 2, 3]);
  // Two in each other's way: no order, both named.
  const pair = removalOrder([[0, 1], [1, 0]], 3);
  assert.equal(pair.order, null); assert.deepEqual(pair.stuck, [0, 1]); assert.deepEqual(pair.first, [2]); assert.deepEqual(pair.behind, []);
  // A ring of three, one piece waiting behind it, one free: the ring is named, the waiting one apart.
  const ring = removalOrder([[0, 1], [1, 2], [2, 0], [3, 0]], 5);
  assert.equal(ring.order, null); assert.deepEqual(ring.stuck, [0, 1, 2]); assert.deepEqual(ring.behind, [3]); assert.deepEqual(ring.first, [4]);
  // A piece the cast holds (blocker below zero) never comes off; what it blocks waits behind it.
  const held = removalOrder([[1, -1], [0, 1]], 3);
  assert.equal(held.order, null); assert.deepEqual(held.stuck, [1]); assert.deepEqual(held.behind, [0]); assert.deepEqual(held.first, [2]);
  // A piece that waits behind a ring is not one of the stuck, even where it is in the way of one the cast holds:
  // 0 and 1 block each other, 2 waits for 0, and 3 (held by the cast) waits for 2.
  const waits = removalOrder([[0, 1], [1, 0], [2, 0], [3, -1], [3, 2]], 4);
  assert.equal(waits.order, null); assert.deepEqual(waits.stuck, [0, 1, 3]); assert.deepEqual(waits.behind, [2]);
  // A piece in its own way is no block; a block naming a piece that is not there is left out.
  assert.deepEqual(removalOrder([[1, 1], [0, 7]], 2).order, [0, 1]);
  // Whenever there is an order the search finds one: every order of four pieces, with the blocks that order allows.
  const orders = (list => { const all = []; const go = (rest, done) => rest.length ? rest.forEach((p, k) => go(rest.filter((_, j) => j !== k), [...done, p])) : all.push(done); go(list, []); return all; })([0, 1, 2, 3]);
  for (const order of orders) {
    const blocks = [];
    for (let later = 1; later < 4; later++) for (let earlier = 0; earlier < later; earlier++) blocks.push([order[later], order[earlier]]);
    assert.deepEqual(removalOrder(blocks, 4).order, order);
  }
});

test('a flat top in two pieces, both pulled straight up: any order', async () => {
  const r = await check(flat(), [up, up]);
  assert.deepEqual(r.blocks, []); assert.deepEqual(r.unresolved, []);
  assert.deepEqual(r.order, [0, 1]); assert.equal(r.anyOrder, true); assert.equal(r.sure, true);
  assert.equal(r.coarse, false); assert.equal(r.trapped, 0); assert.deepEqual(r.reasons, []);
  // Every point, and the plaster above it at three heights.
  assert.equal(r.samples, 600 * 4); assert.equal(r.lifted, 600 * 3);
});

test('a piece whose pull leans over its neighbour must wait for it: the neighbour comes off first', async () => {
  // Piece 1 (x > 0) leans 30 degrees towards piece 0: its plaster passes through the space above piece 0's patch,
  // 14 mm over the line by the time it is clear of the 25 mm wall.
  const r = await check(flat(), [up, leaning(30)]);
  assert.deepEqual(pairs(r.blocks), [[1, 0]], said(r));
  assert(r.blocks[0][2] > .03 && r.blocks[0][2] < .3, `share ${r.blocks[0][2]}`);
  assert.deepEqual(r.order, [0, 1]); assert.deepEqual(r.stuck, []); assert.equal(r.anyOrder, false);
  // Three in a row, each leaning over the one before: off in that order, whatever the pieces' numbers.
  const three = await check(flat([-10, 10]), [up, leaning(30), leaning(30)]);
  assert.deepEqual(pairs(three.blocks), [[1, 0], [2, 1]], said(three));
  assert.deepEqual(three.order, [0, 1, 2]);
  const turned = await check(flat([-10, 10]), [leaning(30, 1), leaning(30, 1), up]);
  assert.deepEqual(pairs(turned.blocks), [[0, 1], [1, 2]], said(turned));
  assert.deepEqual(turned.order, [2, 1, 0]);
});

test('two pieces each leaning over the other are stuck, and both are named', async () => {
  const r = await check(flat(), [leaning(30, 1), leaning(30)]);
  assert.deepEqual(pairs(r.blocks), [[0, 1], [1, 0]], said(r));
  assert.equal(r.order, null); assert.deepEqual(r.stuck, [0, 1]); assert.deepEqual(r.behind, []); assert.equal(r.anyOrder, false);
  // A third piece that only leans over one of them waits behind the two.
  const three = await check(flat([-10, 10]), [leaning(30, 1), leaning(30), leaning(30)]);
  assert.equal(three.order, null); assert.deepEqual(three.stuck, [0, 1]); assert.deepEqual(three.behind, [2]);
});

test('a lean too slight to call is unresolved, never clear; one under the points\' spacing is not seen', async () => {
  // 9 degrees: 4 mm over the line, two spacings: more than can pass, less than the cells call a block.
  const slight = await check(flat(), [up, leaning(9)]);
  assert.deepEqual(slight.blocks, [], said(slight));
  assert.deepEqual(slight.unresolved.map(entry => [entry[0], entry[1], entry[3]]), [[1, 0, WHY.seam]], said(slight));
  assert.equal(slight.anyOrder, false, 'not "any order" with a pair unresolved');
  // The order given is one that stands either way: the neighbour first.
  assert.deepEqual(slight.order, [0, 1]); assert.equal(slight.sure, true);
  // Both lean slightly over each other: an order by what is certain, but not one that stands either way.
  const both = await check(flat(), [leaning(9, 1), leaning(9)]);
  assert.deepEqual(both.blocks, []); assert.equal(both.unresolved.length, 2);
  assert.notEqual(both.order, null); assert.equal(both.sure, false); assert.equal(both.anyOrder, false);
  // 2 degrees: under a millimetre over the line, half a spacing. Below what the check can see, and said so in the note.
  const hair = await check(flat(), [up, leaning(2)]);
  assert.deepEqual(hair.blocks, []); assert.deepEqual(hair.unresolved, []);
  assert.equal(hair.spacing, SPACING);
});

test('a valley parted along its bottom: both sides straight up come off in any order; pulled across, they are stuck', async () => {
  // Two flanks at a right angle, meeting at x = 0, z = 0. The plaster over each flank stands along its normal,
  // and above the bottom the two cross: the nearer flank has the space.
  const straight = await check(valley(), [up, up]);
  assert.deepEqual(straight.blocks, [], said(straight)); assert.deepEqual(straight.unresolved, [], said(straight));
  assert.deepEqual(straight.order, [0, 1]); assert.equal(straight.anyOrder, true);
  // Each flank pulled square off itself, across the valley: each goes through the other's plaster.
  const across = await check(valley(), [offLeft, offRight]);
  assert.deepEqual(pairs(across.blocks), [[0, 1], [1, 0]], said(across));
  assert.equal(across.order, null); assert.deepEqual(across.stuck, [0, 1]);
  // One flank straight up, the other square off itself: the second passes over the first, which must go first.
  const one = await check(valley(), [up, offRight]);
  assert.deepEqual(pairs(one.blocks), [[1, 0]], said(one)); assert.deepEqual(one.order, [0, 1]);
});

test('the same valley with its points too far apart for the wall: a rough look, said so, and never "any order"', async () => {
  // As a rough pass has them, or a large form: 4.4 to 6.7 mm between points under a 25 mm wall. The two flanks
  // are as stuck as ever. (Before, the allowances of the cells added up to more than these flanks: "any order".)
  for (const [flank, spacing] of [[30, 4.4], [30, 5.5], [30, 6.7], [45, 6.7]]) {
    const surface = valley(flank, flank, spacing);
    const r = await check(surface, [offLeft, offRight], { spacing });
    const at = `flanks of ${flank} mm, points ${spacing} mm apart: ${said(r)}`;
    assert.equal(r.anyOrder, false, at); assert.equal(r.sure, false, at);
    assert.equal(r.coarse, true, at); assert.match(r.reasons[0], /too far apart for this wall/, at);
    // Each flank is still seen in the other's way: a certain block, or a pair that could not be called.
    assert(seen(r, 0, 1) && seen(r, 1, 0), at);
    // Straight up nothing is in the way, and nothing is made up; but so rough a look does not say "any order".
    const straight = await check(surface, [up, up], { spacing });
    assert.deepEqual(straight.blocks, [], at); assert.deepEqual(straight.unresolved, [], at);
    assert.equal(straight.anyOrder, false, at); assert.equal(straight.coarse, true, at);
  }
});

test('a narrow piece beside a crease is seen in the way of the neighbour that ploughs through it', async () => {
  // The left flank is only 8 to 14 mm up its slope (piece 0, pulled straight up). The right flank, 40 mm, is
  // pulled square off itself: its plaster passes through all that stands over the left one.
  for (const width of [8, 10, 14]) {
    const r = await check(valley(width, 40), [up, offRight]);
    assert(seen(r, 1, 0), `${width} mm: ${said(r)}`);
    // (The narrow piece's own plaster, going straight up past the end of its flank, passes through what stands
    // over the right flank, so each is in the other's way: no order can be relied on.)
    assert(seen(r, 0, 1), `${width} mm: ${said(r)}`);
    assert.equal(r.anyOrder, false); assert.equal(r.sure, false, `${width} mm: ${said(r)}`);
  }
});

test('a slot: a piece leaning into the piece that faces it across the gap is seen; straight out, both are free', async () => {
  // Two walls facing each other and 60 mm deep, piece 0 on the wall at x = 0 and piece 1 on the other. Each
  // piece's plaster reaches the middle of the gap, and that outer skin is carried with the rest.
  const slot = gap => made(patch(-30, 30, 0, 60, (y, z) => [gap, y, z, -1, 0, 0], () => 1, patch(-30, 30, 0, 60, (y, z) => [0, y, z, 1, 0, 0], () => 0)));
  const straight = await check(slot(27), [up, up]);
  assert.deepEqual(straight.blocks, [], said(straight)); assert.deepEqual(straight.unresolved, [], said(straight)); assert.equal(straight.anyOrder, true);
  // Piece 0 leaning towards the other, so that by the top of the slot its skin is `over` mm past the middle,
  // short of the other wall: 10.8 mm into the other's plaster across a gap of 27 (a lean of 10.2 degrees), and less.
  for (const [gap, over] of [[27, 10.8], [20, 8], [14, 5.6], [12, 2.5]]) {
    const lean = Math.atan(over / 60), r = await check(slot(gap), [[Math.sin(lean), 0, Math.cos(lean)], up]);
    assert(seen(r, 0, 1), `a gap of ${gap}, ${over} mm past the middle: ${said(r)}`);
    assert.equal(r.anyOrder, false);
  }
});

test('a pull that runs along a border, and a little over it, is seen', async () => {
  const turned = (lean, turn) => { const t = lean * Math.PI / 180, p = turn * Math.PI / 180; return [-Math.sin(t) * Math.cos(p), Math.sin(t) * Math.sin(p), Math.cos(t)]; };
  // Piece 1 leans 45 degrees, turned 80 degrees from square across the border towards along it: 4.3 mm over
  // the line (two spacings) before it is clear of the wall. And lower and nearer the line still: 3.8 mm.
  for (const [lean, turn] of [[45, 80], [60, 85]]) {
    const r = await check(flat(), [up, turned(lean, turn)]);
    assert(seen(r, 1, 0), `${lean} degrees, turned ${turn}: ${said(r)}`); assert.equal(r.anyOrder, false);
  }
  // Along the border exactly, nothing goes over the line.
  const along = await check(flat(), [up, turned(45, 90)]);
  assert.deepEqual(along.blocks, [], said(along)); assert.deepEqual(along.unresolved, [], said(along)); assert.equal(along.anyOrder, true);
});

test('a ball in two blocks, by hand: any order', async () => {
  // 50 mm radius, about one point to each 2 mm square, upper and lower half pulled apart.
  const count = Math.round(4 * Math.PI * 50 * 50 / (SPACING * SPACING)), points = [], piece = [];
  for (let k = 0; k < count; k++) {
    const z = 1 - (2 * k + 1) / count, r = Math.sqrt(1 - z * z), a = k * Math.PI * (3 - Math.sqrt(5));
    points.push(50 * r * Math.cos(a), 50 * r * Math.sin(a), 50 * z, r * Math.cos(a), r * Math.sin(a), z); piece.push(z > 0 ? 0 : 1);
  }
  const r = await check(made({ points, piece }), [up, [0, 0, -1]]);
  assert.deepEqual(r.blocks, [], said(r)); assert.deepEqual(r.unresolved, [], said(r));
  assert.equal(r.anyOrder, true); assert.deepEqual(r.order, [0, 1]);
  // The same halves pulled the wrong way round, each through the other: stuck.
  const wrong = await check(made({ points, piece }), [[0, 0, -1], up]);
  assert.equal(wrong.order, null); assert.deepEqual(wrong.stuck, [0, 1]);
});

test('a blind hole in a flat face, by hand: its core comes straight out, drafted or not, and the face is free', async () => {
  // A hole 24 mm across at its mouth and 20 mm deep in a flat top; the core (piece 1) is the hole's wall and floor.
  const hole = (taper) => {
    const out = patch(-30, 30, -30, 30, (x, y) => [x, y, 0, 0, 0, 1], () => 0), kept = { points: [], piece: [] };
    for (let i = 0; i < out.piece.length; i++) if (Math.hypot(out.points[i * 6], out.points[i * 6 + 1]) > 12) { kept.points.push(...out.points.slice(i * 6, i * 6 + 6)); kept.piece.push(0); }
    const slope = Math.tan(taper * Math.PI / 180), c = Math.cos(taper * Math.PI / 180), s = Math.sin(taper * Math.PI / 180), foot = 12 - 20 * slope;
    // The wall, narrowing downwards by the taper, facing the hole's middle and a little up; then the floor.
    patch(0, 2 * Math.PI * 12, 0, 20, (arc, depth) => { const a = arc / 12, r = 12 - depth * slope; return [r * Math.cos(a), r * Math.sin(a), -depth, -Math.cos(a) * c, -Math.sin(a) * c, s]; }, () => 1, kept);
    patch(-foot, foot, -foot, foot, (x, y) => [x, y, -20, 0, 0, 1], () => 1, kept);
    for (let i = kept.piece.length - 1; i >= 0; i--) if (kept.piece[i] === 1 && kept.points[i * 6 + 2] === -20 && Math.hypot(kept.points[i * 6], kept.points[i * 6 + 1]) > foot) { kept.points.splice(i * 6, 6); kept.piece.splice(i, 1); }
    return made(kept);
  };
  for (const taper of [5, 0]) {
    const r = await check(hole(taper), [up, up]);
    assert.deepEqual(r.blocks, [], `${taper} degrees: ${said(r)}`);
    assert.deepEqual(r.order, [0, 1]); assert.deepEqual(r.stuck, []);
    assert.deepEqual(r.unresolved, [], `${taper} degrees: ${said(r)}`);
  }
  // The core pulled 30 degrees off the hole's line would go through the face's plaster: it waits for the face.
  // (And through the cast, which is the cast's own check: see the next test.)
  const off = await check(hole(0), [up, leaning(30)]);
  assert.deepEqual(pairs(off.blocks), [[1, 0]], said(off)); assert.deepEqual(off.order, [0, 1]);
});

test('the cast: plaster the form itself stops holds its piece for good; what the field cannot settle is unresolved', async () => {
  const surface = flat();
  // (A stand-in for the rays against the form: every sample of piece 1 beyond x = 20 is stopped.)
  let asked = 0;
  const cast = (samples, pull) => { asked += samples.length / 3; return Uint8Array.from({ length: samples.length / 3 }, (_, k) => samples[k * 3] > 20 ? PULL.blocked : PULL.clear); };
  const r = await check(surface, [up, up], { cast });
  // Only the plaster above the surface is asked: the surface itself is check A's.
  assert.equal(asked, r.lifted);
  assert.deepEqual(pairs(r.blocks), [[1, -1]], said(r));
  assert.equal(r.order, null); assert.deepEqual(r.stuck, [1]); assert.equal(r.anyOrder, false);
  // One or two samples stopped are too few to call: unresolved. So is anything the rays leave unresolved.
  let stopped = 0;
  const few = await check(surface, [up, up], { cast: samples => Uint8Array.from({ length: samples.length / 3 }, (_, k) => samples[k * 3] > 20 && stopped++ < 2 ? PULL.blocked : PULL.clear) });
  assert.deepEqual(few.blocks, []); assert.deepEqual(few.unresolved.map(entry => [entry[0], entry[1], entry[3]]), [[1, -1, WHY.few]]);
  assert.equal(few.anyOrder, false); assert.equal(few.sure, false, 'no order stands if the cast does hold the piece');
  const open = await check(surface, [up, up], { cast: samples => new Uint8Array(samples.length / 3).fill(PULL.unresolved) });
  assert.deepEqual(open.unresolved.map(entry => [entry[0], entry[1], entry[3]]), [[0, -1, WHY.field], [1, -1, WHY.field]]);
  // Plaster the form's own field finds inside the form is none: nothing is carried from there.
  const inside = await check(surface, [up, up], { field: at => Float32Array.from({ length: at.length / 3 }, (_, k) => at[k * 3 + 2] > 10 ? -1 : 1) });
  assert.equal(inside.lifted, 600);
});

test('"any order" is never said over a surface the first check still holds, nor of a wall too thin for the points', async () => {
  // Nothing blocks, but check A still holds three points of the surface in this arrangement.
  const held = await check(flat(), [up, up], { trapped: 3 });
  assert.deepEqual(held.blocks, []); assert.deepEqual(held.order, [0, 1]);
  assert.equal(held.anyOrder, false); assert.equal(held.sure, false); assert.equal(held.trapped, 3);
  assert.match(held.reasons[0], /surface check still holds 3 points/);
  // A 12 mm wall over points 2 mm apart is four cells thick: too rough a look to be sure of.
  const thin = await check(flat(), [up, up], { wall: 12 });
  assert.deepEqual(thin.blocks, []); assert.equal(thin.coarse, true); assert.equal(thin.anyOrder, false); assert.equal(thin.sure, false);
  assert.match(thin.reasons[0], /too far apart for this wall \(6\.0 spacings thick\)/);
  // Eight cells (24 mm here) is enough.
  const enough = await check(flat(), [up, up], { wall: 24 });
  assert.equal(enough.coarse, false); assert.equal(enough.anyOrder, true); assert.deepEqual(enough.reasons, []);
});

test('what the check is given is looked at first: a piece with no pull, or a pull with no direction, is refused', async () => {
  const surface = flat();
  // A point whose piece has no pull (a label of 255, say) once sent its sample nowhere, for ever.
  const stray = { points: surface.points, piece: Uint8Array.from(surface.piece) };
  stray.piece[5] = 255;
  await assert.rejects(check(stray, [up, up]), /belongs to piece 255, which has no pull/);
  await assert.rejects(check(surface, [up, [0, 0, 0]]), /piece 1's pull has no direction/);
  await assert.rejects(check(surface, [up, [NaN, 0, 1]]), /piece 1's pull has no direction/);
  await assert.rejects(check(surface, [up, up], { wall: 0 }), /needs a wall and a spacing/);
  await assert.rejects(check(surface, [up, up], { spacing: NaN }), /needs a wall and a spacing/);
  await assert.rejects(check(surface, Array.from({ length: 17 }, () => up)), /more pieces than the removal check holds/);
  const broken = { points: Float32Array.from(surface.points), piece: surface.piece };
  broken.points[7] = NaN;
  await assert.rejects(check(broken, [up, up]), /is not a number/);
  // A pull of any length is the same pull: the certain block stays a certain block.
  const unit = await check(surface, [up, leaning(30)]), long = await check(surface, [up, leaning(30).map(v => v * 6.7)]);
  assert.deepEqual(pairs(unit.blocks), [[1, 0]]);
  assert.deepEqual(long.blocks, unit.blocks); assert.deepEqual(long.unresolved, unit.unresolved);
});

test('a check no longer wanted stops: when asked, and when the word comes as a message while it runs', async () => {
  let asked = 0;
  await assert.rejects(check(flat(), [up, up], { current: () => ++asked < 2 }), { name: 'AbortError' });
  // As in the worker: "no longer wanted" arrives as a message, which is read only when the check lets go of
  // the thread. It does so between its steps, and so stops before it ever reaches the cast.
  let wanted = true, reached = 0;
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { wanted = false; channel.port1.close(); };
  channel.port2.postMessage(0);
  const cast = samples => { reached++; return new Uint8Array(samples.length / 3).fill(PULL.clear); };
  await assert.rejects(check(flat(), [up, up], { current: () => wanted, cast }), { name: 'AbortError' });
  assert.equal(reached, 0, 'the check went on to the cast after it was told to stop');
});

// --- Real jobs: the form meshed, classified and divided as the live preview does, then check B on what it shows. ---
const shape = (id, kind, matrix, operation = 'union') => ({ id, kind, matrix: matrix.toArray(),
  parameters: { blend: 0, operation, ...(operation === 'subtract' ? { hardCut: true } : {}) } });
const ball = (radius = 50, x = 0) => shape(`a-ball-${x}`, 'sdf-sphere', new THREE.Matrix4().makeScale(radius, radius, radius).setPosition(x, 0, 0));
// Blind holes 24 mm across and 30 mm deep, into the ball's +x side and into its top. (The cylinder primitive runs along y: 2 tall, 1.5 across.)
const holeX = () => shape('b-hole-x', 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(16, 30, 16)).setPosition(50, 0, 0), 'subtract');
const holeZ = () => shape('c-hole-z', 'sdf-cylinder', new THREE.Matrix4().makeRotationX(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(16, 30, 16)).setPosition(0, 0, 50), 'subtract');
const job = (objects, pass, matrix = {}) => ({ objects, settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export', matrix: { pass, millimetre: 1, ...matrix } });
const shown = r => r.arrangements.filter(arrangement => arrangement.removal);

test('a job without the flag is as before: no arrangement carries the check, and no time is spent on it', async () => {
  const r = await executeMatrixJob(await wasm(), undefined, job([ball()], 'rough'));
  assert.deepEqual(shown(r), []);
  assert(!('removal' in r.timings) && !('partings' in r.timings), Object.keys(r.timings).join());
  for (const arrangement of r.arrangements) assert(!('removal' in arrangement));
});

test('a ball in two blocks, as a job: any order on a fine pass; a rough pass does not run the check', async () => {
  // (A rough pass's points stand about 4 mm apart on this ball: too far for a 25 mm wall.)
  const rough = await executeMatrixJob(await wasm(), undefined, job([ball()], 'rough', { solids: true }));
  assert.deepEqual(shown(rough), []); assert(!('removal' in rough.timings));
  const r = await executeMatrixJob(await wasm(), undefined, job([ball()], 'fine', { solids: true }));
  assert.equal(shown(r).length, 1);
  const removal = r.arrangements[r.byBudget[r.fewest]].removal;
  assert.deepEqual(removal.blocks, [], said(removal)); assert.deepEqual(removal.unresolved, [], said(removal));
  assert.deepEqual(removal.order, [0, 1]); assert.equal(removal.anyOrder, true); assert.equal(removal.sure, true);
  assert.equal(removal.wall, 25); assert.equal(removal.coarse, false); assert.equal(removal.trapped, 0);
  assert(r.timings.removal > 0);
});

test('a ball with a blind hole across the two blocks\' parting: the core comes out along the hole, and all three are free; turned into the blocks, it is not', async () => {
  // The blocks part along x; the hole runs down from the top, so a third piece, its core, is pulled along z.
  const r = await executeMatrixJob(await wasm(), undefined, job([ball(), holeZ()], 'fine', { solids: true, pins: { parting: [1, 0, 0], pieces: [] } }));
  assert.equal(r.fewest, 3);
  const three = r.arrangements[r.byBudget[3]], removal = three.removal;
  assert.equal(three.pieces, 3); assert(Math.abs(three.pulls[8]) > .99, `the core's pull ${three.pulls.slice(6)}`);
  // Nothing blocks. But the core's seam with a block runs, where the blocks' own parting crosses the hole's rim,
  // along that block's pull: no lean gives the block its draft there. That seam was judged and found without
  // draft, so its pair is not called free: an order by what is certain, said not to be relied on, and why.
  // (Before the seams this was "any order": a core in a straight hole was passed, its seam left for later.)
  // The core's seam with the other block could not be judged where it matters: that pair is as it was (clear),
  // and the answer only says a seam was not judged.
  assert.deepEqual(removal.blocks, [], said(removal));
  assert(removal.flagged.some(seam => seam[1] === 2 && seam[2] === WHY.draft), JSON.stringify(removal.flagged));
  const without = removal.flagged.filter(seam => seam[2] !== WHY.unjudged), unjudged = removal.flagged.filter(seam => seam[2] === WHY.unjudged);
  // (Unresolved: only the pairs of seams judged without draft, both ways round; nothing for a seam not judged.)
  assert.deepEqual(removal.unresolved.filter(entry => [WHY.draft, WHY.wall, WHY.form].includes(entry[3])).map(entry => entry.slice(0, 2)).sort(), without.flatMap(([x, y]) => [[x, y], [y, x]]).sort(), said(removal));
  assert(!removal.unresolved.some(entry => entry[3] === WHY.unjudged), said(removal));
  for (const entry of removal.unresolved) assert([WHY.draft, WHY.wall, WHY.form].includes(entry[3]) || (entry[3] === WHY.seam && entry[2] < .0005), said(removal));
  assert.deepEqual(removal.order, [0, 1, 2]); assert.equal(removal.anyOrder, false); assert.equal(removal.sure, false);
  assert.match(solidsSaid(removal), new RegExp(`^Solid pieces: they come off in the order 1, 2, 3, not certain \\(.*the seams? between pieces .* (has|have) no draft.*\\)${unjudged.length ? ` · ${unjudged.length} seams? not judged \\(checked the old way there\\)` : ''}$`));
  // The two blocks alone are not asked about unless they are what is shown.
  assert.equal(r.arrangements[0].removal, undefined);
  // The same form with the core's pull turned 29 degrees off the hole's line, into the blocks: the core's
  // plaster is in the blocks' way, and nothing is called free. (A check that always said "any order" fails here.)
  const turned = await executeMatrixJob(await wasm(), undefined, job([ball(), holeZ()], 'fine', { solids: true, shown: 3,
    pins: { parting: [1, 0, 0], pieces: [{ direction: [Math.sin(.5), 0, Math.cos(.5)], anchor: [0, 0, 25] }] } }));
  const bad = turned.arrangements[turned.byBudget[3]], blocked = bad.removal;
  assert.equal(bad.pieces, 3); assert(bad.pulls[6] > .4, `the core's pull ${bad.pulls.slice(6)}`);
  assert(blocked.blocks.some(entry => entry[0] === 2 && entry[1] >= 0), said(blocked));
  assert.equal(blocked.order, null); assert(blocked.stuck.includes(2), said(blocked)); assert.equal(blocked.anyOrder, false);
});

test('two holes at right angles shown as two blocks: the plaster in the hole across the pull holds both, and they are stuck', async () => {
  // Two blocks part along one hole; the other hole lies across their pull. Its wall is shared between the two
  // blocks, so each block's plaster in it is stopped by the cast and by the other block's.
  const r = await executeMatrixJob(await wasm(), undefined, job([ball(), holeX(), holeZ()], 'fine', { solids: true, shown: 2 }));
  const halves = r.arrangements[0], removal = halves.removal;
  assert(halves.counts.trapped > 0);
  assert.deepEqual(pairs(removal.blocks), [[0, -1], [0, 1], [1, -1], [1, 0]], said(removal));
  assert.equal(removal.order, null); assert.deepEqual(removal.stuck, [0, 1]); assert.equal(removal.anyOrder, false);
  // The check carries what the surface check still holds, and says why it cannot be relied on.
  assert.equal(removal.trapped, halves.counts.trapped); assert.equal(removal.sure, false);
  assert.match(removal.reasons.join(), /surface check still holds/);
  // With a third piece for that hole (what is shown first), all three come off, in any order.
  const three = await executeMatrixJob(await wasm(), undefined, job([ball(), holeX(), holeZ()], 'fine', { solids: true }));
  assert.equal(three.fewest, 3);
  const best = three.arrangements[three.byBudget[3]].removal;
  // (Nothing blocks; not "any order", for the core's seam with a block has a stretch without draft: as above.)
  assert.deepEqual(best.blocks, [], said(best));
  assert(best.flagged.some(seam => seam[2] === WHY.draft) && best.unresolved.every(entry => [WHY.draft, WHY.wall, WHY.form].includes(entry[3]) || (entry[3] === WHY.seam && entry[2] < .0005)), said(best));
  assert.deepEqual(best.order, [0, 1, 2]); assert.equal(best.anyOrder, false); assert.equal(best.trapped, 0);
  assert.equal(three.arrangements[0].removal, undefined);
});

test('a thinner wall is asked for in millimetres; the check says what it used, and when that is too thin to be sure of', async () => {
  const r = await executeMatrixJob(await wasm(), undefined, job([ball()], 'fine', { solids: true, wall: 15 }));
  const removal = r.arrangements[0].removal;
  assert.equal(removal.wall, 15);
  assert(removal.cell > removal.spacing && removal.spacing === r.spacing);
  // 15 mm over this ball's points (1.33 mm apart) is seven and a half cells: a rough look. Nothing blocks, and
  // still it is not called "any order".
  assert.deepEqual(removal.blocks, [], said(removal));
  assert.equal(removal.coarse, true); assert.equal(removal.anyOrder, false); assert.equal(removal.sure, false);
  assert.match(removal.reasons[0], /too far apart for this wall/);
});

test('a wall or a budget that is no number falls back to the usual one, and the job goes on', async () => {
  for (const matrix of [{ wall: 0, shown: NaN }, { wall: -3, shown: Infinity }]) {
    const r = await executeMatrixJob(await wasm(), undefined, job([ball()], 'fine', { solids: true, ...matrix }));
    const removal = r.arrangements[r.byBudget[r.fewest]].removal;
    assert(removal, JSON.stringify(matrix));
    assert.equal(removal.wall, 25); assert.equal(removal.anyOrder, true);
  }
});

test('the cost: a fine pass on a form of two balls, with and without the check', { timeout: 120_000 }, async () => {
  const objects = [ball(40, -30), ball(40, 30)];
  const plain = await executeMatrixJob(await wasm(), undefined, job(objects, 'fine'));
  const r = await executeMatrixJob(await wasm(), undefined, job(objects, 'fine', { solids: true }));
  const removal = r.arrangements[r.byBudget[r.fewest ?? 2]].removal;
  assert(removal, 'the arrangement shown carries the check');
  // The same division with the flag on: the check adds to the result, and changes nothing else in it.
  assert.equal(r.points, plain.points); assert.deepEqual(r.byBudget, plain.byBudget);
  assert.deepEqual(r.arrangements.map(a => a.counts), plain.arrangements.map(a => a.counts));
  const steps = Object.entries(removal.timings).map(([step, ms]) => `${step} ${ms.toFixed(0)}`).join(', ');
  console.log(`check B on two balls, fine pass: ${r.timings.removal.toFixed(0)} ms of ${r.ms.toFixed(0)} ms (without it ${plain.ms.toFixed(0)} ms); `
    + `${r.points} points, ${removal.samples} samples, cells of ${removal.cell.toFixed(2)} mm; ${steps}; `
    + `${removal.blocks.length} blocks, ${removal.unresolved.length} unresolved, order ${JSON.stringify(removal.order)}`);
  assert.deepEqual(removal.blocks, [], said(removal));
  assert.notEqual(removal.order, null);
  assert.equal(removal.coarse, false);
  // The check is a small part of a fine pass: about 160 ms here on a quiet machine, against 3 seconds for the
  // pass. The bound is a second and a half, or a third of the pass without it where the machine is so busy
  // that the pass itself takes more than four and a half seconds (it has been seen to take eight).
  assert(r.timings.removal < Math.max(1500, plain.ms / 3), `${r.timings.removal} ms of a pass of ${plain.ms} ms`);
});

// --- The seams (src/matrix-seams.ts; docs/matrix-seams.md, step 2): beside a border whose seam has its draft the
// seam's own face parts the two pieces' space; a seam judged without draft leaves its pair unresolved; a seam not
// judged leaves the answer as it was before the seams, and is only told. ---
/** The seams of a hand-made surface, as a job finds them. */
const seamsOf = (surface, pulls) => findSeams(seamSurface(surface.points, SPACING), surface.piece, pulls.flat(), WALL);
const withSeams = (surface, pulls, more = {}) => check(surface, pulls, { seams: seamsOf(surface, pulls), ...more });

test('a seam with its draft parts the space where "the nearer surface" could not tell: a piece that slides out from under its neighbour\'s leaning seam is clear', async () => {
  // Piece 0 (x < 0) is pulled 30 degrees away from the border; piece 1 leans 9 degrees towards piece 0, so its
  // plaster passes 4 mm over piece 0's patch. By the nearer surface that is in doubt. But a seam leaning some 20
  // degrees over piece 0 gives both their draft: piece 1's plaster under it is its own, and slides out along it.
  const surface = flat(), pulls = [leaning(30, -1), leaning(9)];
  const before = await check(surface, pulls);
  assert.deepEqual(before.unresolved.map(entry => [entry[0], entry[1], entry[3]]), [[1, 0, WHY.seam]], said(before));
  const seams = seamsOf(surface, pulls);
  assert.deepEqual(seamCounts(seams), { seams: 1, stretches: 0, unjudged: 0, short: 0 });
  // (The seam leans over piece 0: every fin's rise has a part towards -x.)
  for (let f = 0; f < seams.fins.length / FIN; f++) assert(seams.fins[f * FIN + 6] < -.2 && seams.fins[f * FIN + 9] > 0);
  const r = await check(surface, pulls, { seams });
  assert.deepEqual(r.blocks, [], said(r)); assert.deepEqual(r.unresolved, [], said(r)); assert.deepEqual(r.flagged, []);
  assert.equal(r.anyOrder, true); assert.equal(r.sure, true); assert(r.parted > 0);
  assert.equal(solidsSaid(r), 'Solid pieces: they come off in any order');
  // The plaster of piece 0 that stood under the seam is no longer its own: fewer of its places stand off the surface.
  assert(r.lifted < before.lifted, `${before.lifted} places lifted before, ${r.lifted} with the seam`);
});

test('a seam without draft leaves its two pieces unresolved, each of the other, and the answer says which seam and why; a certain block beside it is still a block', async () => {
  // Both straight up: by the nearer surface, any order. But no seam between two pieces pulled the same way has
  // any draft: plaster would slide on plaster. Not clear, then: unresolved, with the reason.
  const surface = flat(), before = await check(surface, [up, up]);
  assert.equal(before.anyOrder, true);
  const r = await withSeams(surface, [up, up]);
  assert.deepEqual(r.blocks, [], said(r));
  assert.deepEqual(r.unresolved, [[0, 1, 0, WHY.draft], [1, 0, 0, WHY.draft]], said(r));
  assert.deepEqual(r.flagged, [[0, 1, WHY.draft]]);
  assert.equal(r.anyOrder, false); assert.equal(r.sure, false); assert.notEqual(r.order, null);
  assert.deepEqual(r.reasons, ['the seam between pieces 1 and 2 has no draft']);
  assert.equal(solidsSaid(r), 'Solid pieces: they come off in the order 1, 2, not certain (the seam between pieces 1 and 2 has no draft)');
  // A lean of 2 degrees over the neighbour, which the check without seams does not see at all: now in doubt.
  const hair = await withSeams(surface, [up, leaning(2)]);
  assert.deepEqual(hair.flagged, [[0, 1, WHY.draft]]); assert.equal(hair.anyOrder, false);
  // A lean of 30 degrees: the certain block stands, the other way round is left in doubt by the seam, and the
  // order is the one that holds either way.
  const leant = await withSeams(surface, [up, leaning(30)]);
  assert.deepEqual(pairs(leant.blocks), [[1, 0]], said(leant));
  assert.deepEqual(leant.unresolved.filter(entry => entry[3] === WHY.draft), [[0, 1, 0, WHY.draft]], said(leant));
  assert.equal(leant.anyOrder, false);
  assert.match(solidsSaid(leant), /^Solid pieces: they come off in the order 1, 2, not certain \(.*the seam between pieces 1 and 2 has no draft\)$/);
});

test('a seam that could not be judged changes nothing in the answer: the pair is judged as before the seams, and the answer only says that a seam was not judged', async () => {
  const surface = flat(), pulls = [leaning(30, -1), leaning(30, 1)];
  // The seam as found has its draft (the pieces pull apart). The same with a stretch of it not judged:
  const found = seamsOf(surface, pulls);
  assert.deepEqual(seamCounts(found), { seams: 1, stretches: 0, unjudged: 0, short: 0 });
  assert.equal((await check(surface, pulls, { seams: found })).anyOrder, true);
  const r = await check(surface, pulls, { seams: { ...found, pairs: [[0, 1, found.pairs[0][2], 0, 1]] } });
  assert.deepEqual(r.unresolved, [], said(r)); assert.deepEqual(r.blocks, []);
  assert.deepEqual(r.flagged, [[0, 1, WHY.unjudged]]); assert.equal(r.anyOrder, true); assert.equal(r.sure, true); assert.deepEqual(r.reasons, []);
  assert.equal(solidsSaid(r), 'Solid pieces: they come off in any order · 1 seam not judged (checked the old way there)');
  // Every fin of the seam not judged, and the pulls such that the nearer surface is in doubt: that doubt stands,
  // exactly as without seams, and the seam adds none of its own.
  const none9 = { ...found, pairs: [[0, 1, found.pairs[0][2], 0, 3]], fins: found.fins.map((v, n) => n % FIN === 9 ? -2 : v) };
  const plain = await check(surface, [up, leaning(9)]), same = await check(surface, [up, leaning(9)], { seams: none9 });
  assert.equal(said(same), said(plain)); assert.deepEqual(same.flagged, [[0, 1, WHY.unjudged]]);
  assert.equal(solidsSaid(same), `${solidsSaid(plain)} · 1 seam not judged (checked the old way there)`);
  // A border too short to have a seam is told the same way, and changes nothing either.
  const short = await check(surface, pulls, { seams: { fins: new Float32Array(0), of: new Uint8Array(0), next: new Int32Array(0), pairs: [], short: [[0, 1]] } });
  assert.deepEqual(short.flagged, [[0, 1, WHY.unjudged]]); assert.equal(short.anyOrder, (await check(surface, pulls)).anyOrder);
  // Two seams among three pieces, one judged without draft and one not judged: the first keeps its pair in
  // doubt and is named; the second is only counted.
  const three = flat([-10, 10]), threePulls = [leaning(30, -1), up, up], both = await withSeams(three, threePulls);
  assert.deepEqual(both.flagged, [[1, 2, WHY.draft]]);
  const mixed = await check(three, threePulls, { seams: { ...seamsOf(three, threePulls), pairs: [[0, 1, 9, 0, 2], [1, 2, 9, 1, 0]] } });
  assert.deepEqual(mixed.flagged, [[0, 1, WHY.unjudged], [1, 2, WHY.draft]]);
  assert.deepEqual(mixed.unresolved.filter(entry => entry[3] === WHY.draft).map(entry => entry.slice(0, 2)), [[1, 2], [2, 1]]);
  assert.match(solidsSaid(mixed), /not certain \(the seam between pieces 2 and 3 has no draft\) · 1 seam not judged \(checked the old way there\)$/);
  // Seams given, but none between these pieces (no fins, nothing flagged): the answer is the one without seams.
  const none = { fins: new Float32Array(0), of: new Uint8Array(0), next: new Int32Array(0), pairs: [], short: [] };
  for (const pull of [[up, up], [up, leaning(9)], [up, leaning(30)]]) {
    const plain = await check(surface, pull), given = await check(surface, pull, { seams: none });
    assert.deepEqual(given.flagged, []); assert.equal(given.parted, 0);
    assert.equal(said(given), said(plain));
    assert.equal(given.samples, plain.samples); assert.equal(given.lifted, plain.lifted);
  }
});

test('a seam never turns a certain block into clear: on every hand-made case, what was a block without seams is a block with them or is kept unresolved as resting on the seam, and nothing blocked becomes "any order"', async () => {
  const slot = () => { const out = patch(-20, 20, 0, 30, (y, z) => [-13.5, y, z, 1, 0, 0], () => 0); return made(patch(-20, 20, 0, 30, (y, z) => [13.5, y, z, -1, 0, 0], () => 1, out)); };
  const cases = [
    ['a lean of 30 degrees', flat(), [up, leaning(30)]],
    ['both leaning over each other', flat(), [leaning(30, 1), leaning(30)]],
    ['three in a row', flat([-10, 10]), [up, leaning(30), leaning(30)]],
    ['three, turned', flat([-10, 10]), [leaning(30, 1), leaning(30, 1), up]],
    ['a lean of 9 degrees', flat(), [up, leaning(9)]],
    ['a lean of 45 degrees against one of 20 away', flat(), [leaning(20, -1), leaning(45)]],
    ['a valley pulled across', valley(), [offLeft, offRight]],
    ['a valley straight up', valley(), [up, up]],
    ['a slot, one leaning in', slot(), [[1, 0, 0].map((v, k) => k === 2 ? Math.sin(10 * Math.PI / 180) : v * Math.cos(10 * Math.PI / 180)), [0, 0, 1]]],
    ['a pull along the border and over it', flat(), [up, [-Math.sin(.3) * Math.sin(.2), Math.sin(.3) * Math.cos(.2), Math.cos(.3)]]],
    ['one sliding out from under the other\'s seam, 60 and 30 degrees', flat(), [leaning(60, -1), leaning(30, -1)]],
    ['the same, 50 and 30 degrees', flat(), [leaning(50, -1), leaning(30, -1)]],
    ['the same, 45 and 20 degrees', flat(), [leaning(45, -1), leaning(20, -1)]],
  ];
  for (const [name, surface, pulls] of cases) {
    const before = await check(surface, pulls), after = await withSeams(surface, pulls);
    for (const block of pairs(before.blocks)) {
      const kept = pairs(after.blocks).some(entry => entry[0] === block[0] && entry[1] === block[1]);
      const resting = after.unresolved.some(entry => entry[0] === block[0] && entry[1] === block[1] && entry[3] === WHY.rests) && after.rests.some(entry => entry[0] === block[0] && entry[1] === block[1]);
      assert(kept || resting, `${name}: the block ${block} was let go: ${said(after)}`);
    }
    if (!before.anyOrder && before.blocks.length) assert.equal(after.anyOrder, false, name);
    if (before.order === null) assert.equal(after.order, null, name);
  }
});

test('what the check passes as "any order" with seams: over a sweep of pulls, spacings and borders on a flat face, never a pair whose true seam lacks its draft', async () => {
  // A flat face parted along a straight border. One piece's pull is fixed in turn; the other's leans from 0 to 45
  // degrees towards its neighbour and is turned about the upright. For each case the truth is worked out from
  // the geometry: the best seam through the true border, and whether it has its 5 degrees of draft for both.
  // Without seams, a piece up to a spacing and a half over its neighbour's side was passed (docs/matrix-check-b.md).
  let asUnjudged = 0, wrongAsUnjudged = 0;
  let cases = 0, sound = 0, passedBefore = 0, wrongBefore = 0, passedJudged = 0, wrongJudged = 0, passedUnjudged = 0, wrongUnjudged = 0, soundAndPassed = 0, deepest = 0;
  const turn = (v, about) => [v[0] * Math.cos(about) - v[1] * Math.sin(about), v[0] * Math.sin(about) + v[1] * Math.cos(about), v[2]];
  for (const spacing of [1.3, 2, 3]) {
    const surface = made(patch(-30, 30, -24, 24, (x, y) => [x, y, 0, 0, 0, 1], x => x < 0 ? 0 : 1, undefined, spacing)), beside = seamSurface(surface.points, spacing);
    for (const mine of [0, 10, 25]) for (const lean of [0, 1, 2, 3, 4, 6, 8, 10, 14, 20, 30, 45]) for (const about of [0, 20, 45, 70]) {
      const a = turn(leaning(mine, -1), about * Math.PI / 360), b = turn(leaning(lean), -about * Math.PI / 180);
      // The true seam: the border runs along y, the face looks up, piece 0 is on the -x side.
      const truth = seamLean([0, -1, 0], [0, 0, 1], [-1, 0, 0], a, b).margin;
      const before = await checkRemoval({ ...surface, pulls: [...a, ...b], wall: WALL, spacing });
      const after = await checkRemoval({ ...surface, pulls: [...a, ...b], wall: WALL, spacing, seams: findSeams(beside, surface.piece, [...a, ...b], WALL) });
      cases++;
      if (truth >= 0) sound++;
      if (before.anyOrder) { passedBefore++; if (truth < 0) wrongBefore++; }
      // The same seam, had it not been judged (one stretch of it marked so): the answer must be the one without
      // seams, to the letter. So a seam not judged passes exactly what the old rules pass, and no more.
      const found = findSeams(beside, surface.piece, [...a, ...b], WALL);
      const unjudged = await checkRemoval({ ...surface, pulls: [...a, ...b], wall: WALL, spacing, seams: { ...found, pairs: found.pairs.map(pair => [pair[0], pair[1], pair[2], 0, 1]) } });
      assert.equal(said(unjudged), said(before)); assert.equal(unjudged.samples, before.samples);
      if (unjudged.anyOrder) { asUnjudged++; if (truth < 0) wrongAsUnjudged++; }
      if (!after.anyOrder) continue;
      if (truth >= 0) soundAndPassed++;
      // (Judged all along: nothing of the seam was left to the old rules. Else some of it was.)
      if (after.flagged.length) { passedUnjudged++; if (truth < 0) wrongUnjudged++; }
      else { passedJudged++; if (truth < 0) { wrongJudged++; deepest = Math.min(deepest, truth); } }
    }
  }
  if (process.env.SEAM_SWEEP) console.log(`sweep: ${cases} cases, ${sound} with a sound seam; "any order" without seams ${passedBefore} (${wrongBefore} of them with no sound seam); with seams, judged all along ${passedJudged} (${wrongJudged} with no sound seam), with some of the seam not judged ${passedUnjudged} (${wrongUnjudged} with no sound seam); the same seams taken as not judged: ${asUnjudged} (${wrongAsUnjudged} with no sound seam); sound and passed ${soundAndPassed}`);
  assert.equal(asUnjudged, passedBefore); assert.equal(wrongAsUnjudged, wrongBefore);
  // Where the seam was judged all along, never: that is what the seams are for.
  assert.equal(wrongJudged, 0, `${wrongJudged} cases passed as "any order" whose seam was judged all along and has no draft (the worst margin ${deepest})`);
  // Where some of it was not judged, the rules from before the seams answer there, and can pass what they always
  // could: no more cases than they passed without seams. (The honest size of what is still unseen: said in the STATUS entry.)
  assert(wrongUnjudged <= wrongBefore, `${wrongUnjudged} unsound cases passed with a seam not judged, ${wrongBefore} without seams`);
  // (And the seams do pass what is sound, most of the time: the doubt in a border's direction costs some.)
  assert(soundAndPassed > sound * .4, `${soundAndPassed} of ${sound} sound cases passed`);
  assert(wrongBefore > 0, 'the check without seams passed none of these: the sweep shows nothing');
});

test('the wedge under a leaning seam is its owner\'s plaster and is tested: carried into a third piece\'s space it is reported, where the plaster straight above the owner\'s own patch never goes', async () => {
  // Three pieces side by side: 0 (x < -10), 1 (a strip, -10 to 0) and 2 (x > 0). Piece 1 is pulled 60 degrees
  // away from piece 2, and piece 2 leans 20 degrees after it: their seam has its draft, leaning some 40 degrees
  // over piece 1. So the space under it, over piece 1's patch, is piece 2's plaster: 21 mm out it reaches 17 mm
  // over, past the strip and over piece 0's patch. Piece 2's plaster straight above its own patch goes at most
  // 9.1 mm over the border on its way out, and never reaches piece 0. (The plaster is tested at six heights.)
  const surface = flat([-10, 0]), pulls = [up, leaning(60, -1), leaning(20)], seams = seamsOf(surface, pulls), check6 = (given, pull, more = {}) => check(given, pull, { levels: 6, ...more });
  const between = seams.pairs.find(pair => pair[0] === 1 && pair[1] === 2);
  assert(between && between[3] === 0 && !between[4], JSON.stringify(seams.pairs));
  const r = await check6(surface, pulls, { seams });
  assert(r.wedged > 50, `${r.wedged} places in the wedges`);
  // Piece 2 is in piece 0's way (or cannot be told from it): never clear.
  assert(seen(r, 2, 0), said(r));
  assert.equal(r.anyOrder, false);
  // Without the seams no plaster of piece 2 is ever stood there, and nothing of piece 2 against piece 0 is seen:
  // it is the wedge's places that tell.
  const plain = await check6(surface, pulls);
  assert(!seen(plain, 2, 0), said(plain));
  // The wedge's places are counted among the samples, and are carried against the cast like any others.
  assert(r.samples > plain.samples - 600, `${r.samples} samples, ${plain.samples} without seams`);
  let asked = 0;
  const cast = samples => { asked += samples.length / 3; return new Uint8Array(samples.length / 3).fill(PULL.clear); };
  const held = await check6(surface, pulls, { seams, cast });
  // (And once more by the rules from before the seams, for the certain blocks they find: at least as many again.)
  assert(asked >= held.lifted + held.wedged && asked <= 2 * (held.lifted + held.wedged) + 600, `${asked} places asked of the cast, ${held.lifted} lifted and ${held.wedged} in wedges`);
  // A wedge's place the form's own field finds inside the form is no plaster: with a field that calls everything
  // above 12 mm the form, the upper wedge places go.
  const low = await check6(surface, pulls, { seams, field: at => Float32Array.from({ length: at.length / 3 }, (_, n) => 12 - at[n * 3 + 2]) });
  assert(low.wedged > 0 && low.wedged < r.wedged, `${low.wedged} of ${r.wedged}`);
  // Two pieces alone, pulled the same way: the wedge is there, tested, and nothing is in its way.
  const two = flat(), twoPulls = [leaning(30, -1), leaning(9)], alone = await withSeams(two, twoPulls);
  assert(alone.wedged > 20); assert.equal(alone.anyOrder, true, said(alone));
});

test('a border that turns a right angle within a few spacings: the flat faces are not used there, the old rules hold, and the seam is told as not judged', async () => {
  // Piece 1 is the quarter x > 0, y > 0 of a flat face; piece 0 the rest. Piece 0 is pulled straight up, piece 1
  // leans 30 degrees away from both arms of the border: along each arm, well away from the corner, the seam has
  // its draft. At the corner the border turns 90 degrees.
  const corner = made(patch(-30, 30, -20, 20, (x, y) => [x, y, 0, 0, 0, 1], (x, y) => x > 0 && y > 0 ? 1 : 0));
  const away = [Math.sin(Math.PI / 6) * Math.SQRT1_2, Math.sin(Math.PI / 6) * Math.SQRT1_2, Math.cos(Math.PI / 6)], pulls = [up, away];
  const seams = seamsOf(corner, pulls), fins = seams.fins.length / FIN;
  // (Fins with draft on both arms: the seams' own count may or may not see the corner; the check must.)
  let slate = 0;
  for (let f = 0; f < fins; f++) if (seams.fins[f * FIN + 9] >= 0) slate++;
  assert(slate >= 4, `${slate} of ${fins} fins with draft`);
  const r = await check(corner, pulls, { seams });
  assert.deepEqual(r.flagged.map(seam => seam.slice(0, 2)), [[0, 1]]);
  assert(r.flagged[0][2] === WHY.unjudged || r.flagged[0][2] === WHY.draft);
  assert.match(solidsSaid(r), /( · 1 seam not judged \(checked the old way there\)|the seam between pieces 1 and 2 has no draft\))$/);
  // The rule by itself: seams handed in with a fin every two spacings along both arms, each with its draft and its
  // line along its own arm, and nothing marked by the seams' own count. The fins within reach of the corner see
  // the line turn 90 degrees in a few spacings: their faces are set aside, the seam counts as not judged, and the
  // pair is answered as it is without seams.
  const arm = [];
  for (let k = 1; k <= 6; k++) arm.push(0, 4 * k - 2, 0, 0, -1, 0, 0, 0, 1, .5, 4 * k - 2, 0, 0, 1, 0, 0, 0, 0, 1, .5);
  const handed = { fins: Float32Array.from(arm), of: Uint8Array.from({ length: 24 }, (_, n) => n % 2), next: new Int32Array(12).fill(-1), pairs: [[0, 1, 12, 0, 0]], short: [] };
  const bentOnly = await check(corner, pulls, { seams: handed });
  // (Fins at 2, 6 and 10 mm from the corner on each arm have one of the other arm's within eight spacings: 16 mm.)
  assert(bentOnly.bent >= 4 && bentOnly.bent < 12, `${bentOnly.bent} fins set aside`);
  assert.deepEqual(bentOnly.flagged, [[0, 1, WHY.unjudged]]);
  assert(!bentOnly.unresolved.some(entry => entry[3] === WHY.unjudged || entry[3] === WHY.draft), said(bentOnly));
  assert.match(solidsSaid(bentOnly), / · 1 seam not judged \(checked the old way there\)$/);
  // (With every face set aside, the answer is the one without seams.)
  const allBent = { ...handed, fins: Float32Array.from(arm.slice(0, 60)), of: handed.of.slice(0, 12), next: handed.next.slice(0, 6), pairs: [[0, 1, 6, 0, 0]] };
  const setAside = await check(corner, pulls, { seams: allBent });
  assert.equal(setAside.bent, 6); assert.equal(said(setAside), said(await check(corner, pulls)));
  // The same pulls across a straight border: nothing bent, every face used, any order.
  const straight = made(patch(-30, 30, -20, 20, (x, y) => [x, y, 0, 0, 0, 1], x => x > 0 ? 1 : 0)), across = [up, [Math.sin(Math.PI / 6), 0, Math.cos(Math.PI / 6)]];
  const clean = await withSeams(straight, across);
  assert.equal(clean.bent, 0); assert.deepEqual(clean.flagged, []); assert.equal(clean.anyOrder, true, said(clean));
  // A border that bends gently (a circle of 15 spacings' radius, turning under 4 degrees a spacing) is not set aside.
  const round = made(patch(-40, 40, -40, 40, (x, y) => [x, y, 0, 0, 0, 1], (x, y) => Math.hypot(x, y) < 30 ? 1 : 0)), gentle = await withSeams(round, [up, up]);
  assert.equal(gentle.bent, 0);
  // (Both straight up: no draft anywhere, so nothing to set aside, and the pair is in doubt for that.)
  assert.deepEqual(gentle.flagged, [[0, 1, WHY.draft]]);
});

test('a ball of one unit with two hard-cut holes and no scene units, in three pieces at Normal and at Detail: Fine: nothing is called a certain block, and an order is given', { timeout: 240_000 }, async () => {
  // (With the wedges' cells claimed as strong evidence, a few of the core's places were stopped by a block here:
  // a wedge's claim is its owner's own ground, never by itself the evidence a certain block is called on.)
  const objects = [shape('a', 'sdf-sphere', new THREE.Matrix4()),
    shape('b', 'sdf-cylinder', new THREE.Matrix4().makeScale(.3, 1, .3).setPosition(0, 1.4, 0), 'subtract'),
    shape('c', 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(.3, 1, .3)).setPosition(1.4, 0, 0), 'subtract')];
  for (const detail of [undefined, 'fine']) {
    const r = await executeMatrixJob(await wasm(), undefined, job(objects, 'fine', { millimetre: 0, solids: true, ...(detail ? { detail } : {}) }));
    const three = r.arrangements[r.byBudget[r.fewest]], removal = three.removal;
    assert.equal(three.pieces, 3);
    assert.deepEqual(removal.blocks, [], `${detail ?? 'normal'}: ${said(removal)}`);
    assert.notEqual(removal.order, null); assert.deepEqual(removal.stuck, []);
    assert.equal(removal.anyOrder, false);
    assert.match(solidsSaid(removal), /^Solid pieces: they come off in the order 1, 2, 3, not certain \(.*the seams? between pieces .* (has|have) no draft.*\)( · \d seams? not judged \(checked the old way there\))?( · not judged where pieces 1, 2 and 3 meet)?$/);
  }
});

test('the same ball with soft-edged holes (Blend 0.25) at Detail: Fine: no block is given the far side of the upward hole\'s rim, and the blocks and the core no longer hold each other', { timeout: 240_000 }, async () => {
  // (At Fine the block pulled along -x used to keep a thin horn round that hole's rounded rim, to its far side: its
  // pull releases the rim's crest point by point, but its plaster there could only leave across the hole's mouth,
  // through the core. The check of the solid pieces rightly said "pieces 1 and 3 block each other". The tidying
  // of the division now looks as wide on the form at Fine as at Normal, and the horn is the core's at both.)
  const soft = (id, kind, matrix, operation = 'union') => ({ id, kind, matrix: matrix.toArray(), parameters: { blend: .25, operation } });
  const objects = [soft('a', 'sdf-sphere', new THREE.Matrix4()),
    soft('b', 'sdf-cylinder', new THREE.Matrix4().makeScale(.3, 1, .3).setPosition(0, 1.4, 0), 'subtract'),
    soft('c', 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(.3, 1, .3)).setPosition(1.4, 0, 0), 'subtract')];
  for (const detail of [undefined, 'fine']) {
    const r = await executeMatrixJob(await wasm(), undefined, job(objects, 'fine', { millimetre: 0, solids: true, ...(detail ? { detail } : {}) }));
    const three = r.arrangements[r.byBudget[r.fewest]], removal = three.removal, name = detail ?? 'normal';
    assert.equal(three.pieces, 3, name);
    // The pieces: the block pulled along -x, the one along +x, and the core of the hole that opens upward.
    const pull = q => three.pulls.slice(q * 3, q * 3 + 3).map(v => Math.round(v));
    assert.deepEqual([pull(0), pull(1), pull(2)], [[-1, 0, 0], [1, 0, 0], [0, 1, 0]], name);
    // The labels round the far half of that hole's rim (beyond the hole's middle from the -x block, within its
    // rounded collar, near the top of the ball): the core's and the +x block's, and not one cell the -x block's.
    const [w, h] = r.dims, held = [0, 0, 0];
    three.grid.forEach((label, cell) => {
      if (label === 255) return;
      const x = r.origin[0] + (cell % w + .5) * r.cell, y = r.origin[1] + (Math.floor(cell / w) % h + .5) * r.cell, z = r.origin[2] + (Math.floor(cell / (w * h)) + .5) * r.cell;
      if (x > .05 && y > .85 && Math.hypot(x, z) < .42) held[label & 15]++;
    });
    assert(held[1] > 50 && held[2] > 50, `${name}: cells there by piece ${held}`);
    assert.equal(held[0], 0, `${name}: ${held[0]} cells of the -x block on the far side of the hole's rim (of ${held[0] + held[1] + held[2]} there)`);
    // And the check of the solid pieces: nothing blocks, an order is found.
    assert.deepEqual(removal.blocks, [], `${name}: ${said(removal)}`);
    assert.deepEqual(removal.stuck, [], name); assert.deepEqual(removal.order, [0, 1, 2], name);
    assert.match(solidsSaid(removal), /^Solid pieces: they come off in the order 1, 2, 3/, name);
  }
});

// The reviewer's cases on step 2.
test('a wedge takes nothing from what another piece\'s claim shows: a certain block beside a wedge stays a block, with its share, and the other pairs\' shares are as without seams', async () => {
  // Piece 0 is the near part of a flat face (y < -8), pulled 40 degrees towards +y, over the others; pieces 3, 1
  // and 2 are strips side by side in x beyond it, pulled 60, 30 and 10 degrees towards -x. Piece 0's plaster
  // ploughs through all three. The strips' own seams lean, and have wedges.
  // (Piece 0 stands apart from the strips, across a gap in the face of three spacings: were it to border them, its
  // seams with them would have no draft, the two places where three pieces meet would have none either, and the
  // strips' own seams, running into those, would not be used: no wedge. That is the case after this one.)
  const strips = (x, y) => x >= 0 ? 2 : x >= -8 ? 1 : 3, at = (x, y) => [x, y, 0, 0, 0, 1];
  const surface = made(patch(-30, 30, -6, 20, at, strips, patch(-30, 30, -20, -12, at, () => 0)));
  const pulls = [[0, Math.sin(40 * Math.PI / 180), Math.cos(40 * Math.PI / 180)], leaning(30, -1), leaning(10), leaning(60, -1)];
  const before = await check(surface, pulls), after = await withSeams(surface, pulls);
  const blockOf = (r, q, a) => r.blocks.find(entry => entry[0] === q && entry[1] === a);
  assert(blockOf(before, 0, 1) && blockOf(before, 0, 2) && blockOf(before, 0, 3), said(before));
  assert(after.wedged > 0, 'no wedge was stood: the case shows nothing');
  // Piece 0 against each strip: a certain block still, and the same share of piece 0's test places (piece 0 owns
  // no wedge and loses no plaster to a seam, so it has as many test places as before).
  for (const a of [1, 2, 3]) {
    assert(blockOf(after, 0, a), `the block of piece 0 by piece ${a} was lost: ${said(after)}`);
    assert(Math.abs(blockOf(after, 0, a)[2] - blockOf(before, 0, a)[2]) < 1e-9, `piece 0 by piece ${a}: ${blockOf(before, 0, a)[2]} without seams, ${blockOf(after, 0, a)[2]} with`);
  }
  // And every block there was without seams is a block, or is kept in doubt as resting on a seam.
  for (const block of before.blocks) assert(blockOf(after, block[0], block[1]) || after.rests.some(entry => entry[0] === block[0] && entry[1] === block[1]), `${block.slice(0, 2)}: ${said(after)}`);
});

test('a piece that slides out from under its neighbour\'s seam, where the old rules call a certain block: not clear on the seam\'s word alone, but unresolved, as resting on the seam', async () => {
  // Piece 0 is pulled 60 degrees away from the border, piece 1 leans 30 degrees after it. By the nearer surface,
  // piece 1's plaster goes 14 mm over piece 0's patch: a certain block. By the seam, which leans some 45 degrees
  // over piece 0 and has its draft, that space is piece 1's own, and it slides out along it. The seam's draft is
  // judged where it leaves the form only: the block is not let go on that.
  const surface = flat(), pulls = [leaning(60, -1), leaning(30, -1)];
  const before = await check(surface, pulls);
  assert.deepEqual(pairs(before.blocks), [[1, 0]], said(before));
  const seams = seamsOf(surface, pulls);
  assert.deepEqual(seamCounts(seams), { seams: 1, stretches: 0, unjudged: 0, short: 0 });
  const r = await check(surface, pulls, { seams });
  assert(r.wedged > 20);
  assert.deepEqual(r.blocks, [], said(r));
  assert.deepEqual(r.rests, [[1, 0]]);
  assert.deepEqual(r.unresolved.map(entry => [entry[0], entry[1], entry[3]]), [[1, 0, WHY.rests]], said(r));
  assert(Math.abs(r.unresolved[0][2] - before.blocks[0][2]) < 1e-9, 'the old block\'s share goes with it');
  assert.equal(r.anyOrder, false); assert.deepEqual(r.order, [0, 1]); assert.equal(r.sure, true);
  assert.equal(solidsSaid(r), 'Solid pieces: they come off in the order 1, 2; piece 2 passes piece 1 only by the seam between them, and the order holds either way');
  assert.match(r.reasons.join(), /piece 2 passes piece 1 only by the seam between them/);
  // Where the old rules were only in doubt (9 degrees over, against 30 away), the seam does settle it: any order.
  const settled = await withSeams(surface, [leaning(30, -1), leaning(9)]);
  assert.deepEqual(settled.rests, []); assert.equal(settled.anyOrder, true);
  // The cast likewise: plaster the cast stops by the old rules is not let go because a seam took it from its piece.
  // (A cast that stops everything standing over piece 0's patch within 6 mm of the border and above 8 mm: by the
  // old rules that is piece 0's plaster, held; by the seam it is piece 1's, and is carried as piece 1's.)
  const cast = at => Uint8Array.from({ length: at.length / 3 }, (_, n) => at[n * 3] < -1 && at[n * 3] > -6 && at[n * 3 + 2] > 8 ? PULL.blocked : PULL.clear);
  const held = await check(surface, pulls, { cast }), heldNow = await check(surface, pulls, { seams, cast });
  for (const block of held.blocks) assert(heldNow.blocks.some(entry => entry[0] === block[0] && entry[1] === block[1]) || heldNow.rests.some(entry => entry[0] === block[0] && entry[1] === block[1]), `${block.slice(0, 2)}: ${said(heldNow)}`);
  assert(held.blocks.some(block => block[1] === -1), said(held));
});

test('how far past a seam\'s face is let pass: three quarters of a spacing, no more; and a seam with a stretch without draft is one without draft, whatever else of it was not judged', async () => {
  // A seam handed in as sound (a fin every 4 mm along the border x = 0, standing straight up, with draft), though
  // piece 1 leans over piece 0. At the top of the 25 mm wall piece 1's plaster is 25 tan(lean) over the face.
  const surface = flat(), arm = [];
  for (let y = -18; y <= 18; y += 4) arm.push(0, y, 0, 0, -1, 0, 0, 0, 1, .5);
  const fins = arm.length / FIN, forged = { fins: Float32Array.from(arm), of: Uint8Array.from({ length: fins * 2 }, (_, k) => k % 2), next: new Int32Array(fins).fill(-1), pairs: [[0, 1, fins, 0, 0]], short: [] };
  // 1 degree: 0.44 mm over, under a quarter of a spacing: passed.
  const hair = await check(surface, [up, leaning(1)], { seams: forged });
  assert.deepEqual(hair.unresolved, [], said(hair)); assert.equal(hair.anyOrder, true);
  // 5 degrees: 2.2 mm over, 1.1 spacings: past the three quarters let pass, so seen. (By the old rules, which let a
  // spacing and a half pass, it is not seen: the face is the stricter.)
  const over = await check(surface, [up, leaning(5)], { seams: forged });
  assert.deepEqual(over.unresolved.map(entry => [entry[0], entry[1], entry[3]]), [[1, 0, WHY.seam]], said(over));
  assert.equal(over.anyOrder, false);
  assert.equal((await check(surface, [up, leaning(5)])).anyOrder, true);
  // One seam with a stretch without draft and a stretch not judged: without draft. The pair is unresolved for it,
  // named, and not counted among the seams "not judged".
  const found = seamsOf(surface, [up, up]);
  const both = await check(surface, [up, up], { seams: { ...found, pairs: [[0, 1, found.pairs[0][2], 1, 2]] } });
  assert.deepEqual(both.flagged, [[0, 1, WHY.draft]]);
  assert.deepEqual(both.unresolved, [[0, 1, 0, WHY.draft], [1, 0, 0, WHY.draft]]);
  assert.equal(solidsSaid(both), 'Solid pieces: they come off in the order 1, 2, not certain (the seam between pieces 1 and 2 has no draft)');
});

test('how sharply a seam\'s face may turn before its faces are set aside: more than 5 degrees a spacing, not less', async () => {
  // Fins round a circle on the flat face, standing straight up, each with its draft: the seam's face is a
  // cylinder, and turns as the border does. At a radius of 11.5 mm the face turns 10 degrees a spacing: too
  // sharply for flat faces. At 40 mm, under 3 degrees a spacing: used.
  const surface = flat(), ring = radius => {
    const fins = [], count = Math.round(2 * Math.PI * radius / 4);
    for (let k = 0; k < count; k++) { const phi = -k * 2 * Math.PI / count; fins.push(radius * Math.cos(phi), radius * Math.sin(phi), 0, Math.sin(phi), -Math.cos(phi), 0, 0, 0, 1, .5); }
    return { fins: Float32Array.from(fins), of: Uint8Array.from({ length: count * 2 }, (_, n) => n % 2), why: new Uint8Array(count), next: Int32Array.from({ length: count }, (_, n) => (n + 1) % count), pairs: [[0, 1, count, 0, 0]], short: [] };
  };
  const tight = await check(surface, [up, leaning(30)], { seams: ring(11.5) });
  assert.equal(tight.bent, ring(11.5).fins.length / FIN, 'every fin of the tight ring is set aside');
  assert.deepEqual(tight.flagged, [[0, 1, WHY.unjudged]]);
  const wide = await check(surface, [up, leaning(30)], { seams: ring(40) });
  assert.equal(wide.bent, 0); assert.deepEqual(wide.flagged, []);
});

test('a seam that fails out in the wall, or runs back into the form, is a seam without draft for the check: its pair is unresolved, and the line says which fault it is', async () => {
  // Fins along the border of the flat face, standing straight up and sound at the form; piece 0's pull lies so
  // nearly along the border that the face has its draft by less than the doubt in the line: out in the wall it
  // is judged without. (The pulls are the check's too: by the old rules nothing blocks.)
  const surface = flat(), a = unit3([-(Math.sin(5 * Math.PI / 180) + .05), Math.sqrt(1 - (Math.sin(5 * Math.PI / 180) + .05) ** 2), 0]), pulls = [[a[0], a[1] * .2, Math.sqrt(1 - a[0] ** 2 - (a[1] * .2) ** 2)], [.5, 0, Math.sqrt(.75)]];
  const fins = [];
  for (let y = 18; y >= -18; y -= 3) fins.push(0, y, 0, 0, -1, 0, 0, 0, 1, .05);
  const count = fins.length / FIN, made = () => ({ fins: Float32Array.from(fins), of: Uint8Array.from({ length: count * 2 }, (_, n) => n % 2), why: new Uint8Array(count), next: Int32Array.from({ length: count }, (_, n) => n + 1 < count ? n + 1 : -1), pairs: [], short: [] });
  const twisted = made();
  judgeWall(twisted, [...a, 1, 0, 0], WALL, SPACING); countSeams(twisted, SPACING);
  assert.ok([...twisted.why].every(why => why === SEAM.twist), [...twisted.why].join());
  const r = await check(surface, pulls, { seams: twisted });
  assert.deepEqual(r.flagged, [[0, 1, WHY.wall]]);
  assert.deepEqual(r.unresolved.filter(entry => entry[3] === WHY.wall).map(entry => entry.slice(0, 2)), [[0, 1], [1, 0]], said(r));
  assert.equal(r.anyOrder, false); assert.equal(r.parted, 0, 'its faces are not used');
  assert.match(solidsSaid(r), /not certain \(.*the seam between pieces 1 and 2 loses its draft further out\)$/);
  assert.match(r.reasons.join(), /loses its draft further out/);
  // A ribbon in the form.
  const buried = made();
  buried.why.fill(SEAM.form); for (let n = 0; n < count; n++) buried.fins[n * FIN + 9] = -1;
  countSeams(buried, SPACING);
  const inForm = await check(surface, pulls, { seams: buried });
  assert.deepEqual(inForm.flagged, [[0, 1, WHY.form]]);
  assert.match(solidsSaid(inForm), /not certain \(.*the seam between pieces 1 and 2 runs back into the form\)$/);
  // No draft where it leaves the form comes first, where a seam has more than one fault.
  const both = made();
  both.why.fill(SEAM.form); both.why[0] = SEAM.draft; for (let n = 0; n < count; n++) both.fins[n * FIN + 9] = -1;
  countSeams(both, SPACING);
  assert.deepEqual((await check(surface, pulls, { seams: both })).flagged, [[0, 1, WHY.draft]]);
});

// --- Where three pieces meet, and seams that cross (matrix-seams.ts `judgeMeetings`, `judgeCrossings`): the seams
// that run into a meeting with no draft, or cross another seam, are treated as seams without draft: their faces
// are not used, and their pairs are never better than unresolved. ---
const { MEET } = await load('matrix-seams');
const DEGREE = Math.PI / 180;
/** A pull leaning `lean` degrees from straight up, towards the direction `towards` degrees round from +x. */
const leant = (lean, towards) => [Math.sin(lean * DEGREE) * Math.cos(towards * DEGREE), Math.sin(lean * DEGREE) * Math.sin(towards * DEGREE), Math.cos(lean * DEGREE)];
/** A flat round face of scattered points, 45 mm in radius; and pieces round its middle, parted along rays (piece k between ray k and the next). */
function round(of, seed = 7, radius = 45) {
  let state = seed;
  const next = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; }, points = [], piece = [];
  for (let x = -radius; x <= radius; x += SPACING) for (let y = -radius; y <= radius; y += SPACING) {
    const px = x + (next() - .5) * SPACING * .8, py = y + (next() - .5) * SPACING * .8;
    if (Math.hypot(px, py) > radius) continue;
    points.push(px, py, 0, 0, 0, 1); piece.push(of(px, py));
  }
  return { points: Float32Array.from(points), piece: Uint8Array.from(piece) };
}
const between = rays => (x, y) => { const a = (Math.atan2(y, x) / DEGREE + 720 - rays[0]) % 360; let k = 0; while (k + 1 < rays.length && a >= rays[k + 1] - rays[0]) k++; return k; };
/** The seams judged as pairs only, as before meetings and crossings were. */
const asPairs = (surface, pulls) => { const seams = findSeams(seamSurface(surface.points, SPACING), surface.piece, pulls.flat(), 0); judgeWall(seams, pulls.flat(), WALL, SPACING); countSeams(seams, SPACING); return seams; };

test('three pieces that meet with no draft at the meeting (a pinwheel: every seam sound as a pair): no seam of the meeting is used, every pair is in doubt for it, and the line names the pieces', async () => {
  const surface = round(between([-60, 60, 180])), pulls = [0, 1, 2].map(k => leant(45, 120 * k - 60));
  // As pairs the three seams are sound all along, and their faces part the pieces.
  const pairs = asPairs(surface, pulls), before = await check(surface, pulls, { seams: pairs });
  assert.deepEqual(seamCounts(pairs), { seams: 3, stretches: 0, unjudged: 0, short: 0 });
  assert.deepEqual(before.flagged, []); assert.ok(before.parted > 0);
  const r = await withSeams(surface, pulls);
  assert.deepEqual(r.meetings, [[[0, 1, 2], MEET.draft]]);
  assert.deepEqual(r.flagged, [[0, 1, WHY.meet], [0, 2, WHY.meet], [1, 2, WHY.meet]]);
  assert.equal(r.parted, 0); assert.equal(r.wedged, 0);
  assert.deepEqual(r.unresolved, [[0, 1, 0, WHY.meet], [1, 0, 0, WHY.meet], [0, 2, 0, WHY.meet], [2, 0, 0, WHY.meet], [1, 2, 0, WHY.meet], [2, 1, 0, WHY.meet]]);
  assert.equal(r.anyOrder, false); assert.equal(r.sure, false);
  assert.equal(solidsSaid(r), 'Solid pieces: they come off in the order 1, 2, 3, not certain (where pieces 1, 2 and 3 meet there is no draft)');
  assert.ok(r.reasons.some(reason => /runs into a meeting of pieces that has no draft/.test(reason)));
  // The same three, each pulling away from the place: the meeting is sound, the faces are used, and they come off in any order.
  const open = [0, 1, 2].map(k => leant(30, 120 * k)), free = await withSeams(surface, open);
  assert.equal(free.anyOrder, true); assert.deepEqual(free.flagged, []); assert.equal(free.meetings, undefined); assert.ok(free.parted > 0);
  // The meeting's word alone is enough, whether or not a fin was turned red for it: the sound seams of the open three, told that their meeting has no draft.
  const told = seamsOf(surface, open);
  told.meetings[0].state = MEET.draft;
  const held = await check(surface, open, { seams: told });
  assert.equal(held.anyOrder, false); assert.equal(held.parted, 0);
  assert.deepEqual(held.flagged, [[0, 1, WHY.meet], [0, 2, WHY.meet], [1, 2, WHY.meet]]);
});

test('a meeting that could not be judged: its pieces\' seams are not used, the pairs are answered as before the seams, and the line says where', async () => {
  // Two pieces side by side with a few points of a third on the border between them.
  const surface = round((x, y) => Math.hypot(x, y) < 2.4 ? 2 : x < 0 ? 0 : 1), pulls = [leant(30, 180), leant(30, 0), up];
  const none = await check(surface, pulls), r = await withSeams(surface, pulls);
  assert.deepEqual(r.meetings, [[[0, 1, 2], MEET.unjudged]]);
  assert.deepEqual(r.flagged, [[0, 1, WHY.unjudged], [0, 2, WHY.unjudged], [1, 2, WHY.unjudged]]);
  assert.equal(r.parted, 0);
  assert.deepEqual(r.blocks, none.blocks); assert.deepEqual(r.unresolved, none.unresolved); assert.equal(r.anyOrder, none.anyOrder);
  assert.match(solidsSaid(r), / · 3 seams not judged \(checked the old way there\) · not judged where pieces 1, 2 and 3 meet$/);
});

test('seams that cross in the wall: both pairs are in doubt for it and neither seam\'s faces are used; a seam that crosses itself likewise; never "any order"', async () => {
  // Two flat faces 8 mm apart, a seam on each, leaning 45 degrees into each other across the gap: sound as pairs, and they cross.
  const out = { points: [], piece: [] }, at = (x, y) => [x, y, 0, 0, 0, 1];
  patch(-32, -4, -20, 20, at, x => x < -12 ? 0 : 1, out); patch(4, 32, -20, 20, at, x => x < 12 ? 2 : 3, out);
  const surface = made(out), pulls = [leant(15, 0), leant(75, 0), leant(75, 180), leant(15, 180)];
  assert.deepEqual(seamCounts(asPairs(surface, pulls)), { seams: 2, stretches: 0, unjudged: 0, short: 0 });
  const seams = seamsOf(surface, pulls);
  assert.deepEqual(seams.crossings, [[0, 1, 2, 3]]);
  const r = await check(surface, pulls, { seams });
  assert.deepEqual(r.crossings, [[0, 1, 2, 3]]);
  assert.deepEqual(r.flagged, [[0, 1, WHY.cross], [2, 3, WHY.cross]]);
  assert.equal(r.parted, 0); assert.equal(r.anyOrder, false);
  for (const [a, b] of [[0, 1], [2, 3]]) assert.ok([[a, b], [b, a]].every(([x, y]) => r.blocks.some(block => block[0] === x && block[1] === y) || r.unresolved.some(doubt => doubt[0] === x && doubt[1] === y && doubt[3] === WHY.cross)), said(r));
  assert.ok(r.reasons.some(reason => /crosses another seam in the wall/.test(reason)));
  // The crossing's word alone is enough: two pieces that come off in any order, their one sound seam told that it crosses itself.
  const two = flat(), apart = [leaning(30, -1), up], free = await withSeams(two, apart);
  assert.equal(free.anyOrder, true); assert.equal(free.crossings, undefined);
  const told = await check(two, apart, { seams: { ...seamsOf(two, apart), crossings: [[0, 1, 0, 1]] } });
  assert.equal(told.anyOrder, false); assert.equal(told.parted, 0);
  assert.deepEqual(told.flagged, [[0, 1, WHY.cross]]);
  assert.deepEqual(told.unresolved, [[0, 1, 0, WHY.cross], [1, 0, 0, WHY.cross]]);
  assert.equal(solidsSaid(told), 'Solid pieces: they come off in the order 1, 2, not certain (the seam between pieces 1 and 2 crosses itself in the wall)');
});

test('pieces that border a piece whose seams have no draft: the places where three meet have none either, so the strips\' own seams are not used and no wedge is stood; every block from before the seams stands', async () => {
  // The reviewer's case above with piece 0 bordering the strips: its plaster ploughs through all three, and its seams with them have no draft.
  const surface = made(patch(-30, 30, -20, 20, (x, y) => [x, y, 0, 0, 0, 1], (x, y) => y < -8 ? 0 : x >= 0 ? 2 : x >= -8 ? 1 : 3));
  const pulls = [[0, Math.sin(40 * Math.PI / 180), Math.cos(40 * Math.PI / 180)], leaning(30, -1), leaning(10), leaning(60, -1)];
  const before = await check(surface, pulls), after = await withSeams(surface, pulls);
  // (The two places lie 8 mm apart, four spacings: too near each other to be told apart, so they are one meeting of all four pieces, not judged.)
  assert.ok(after.meetings.length >= 1 && after.meetings.every(([, state]) => state !== MEET.sound), JSON.stringify(after.meetings));
  assert.equal(after.wedged, 0); assert.equal(after.parted, 0);
  assert.deepEqual(after.blocks, before.blocks);
  assert.deepEqual(pairs(after.flagged), [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3]]);
  assert.match(solidsSaid(after), /not judged where pieces 1, 2, 3 and 4 meet$/);
});

test('a sweep of three pieces round one place, borders and pulls at random: check B never says "any order" over a meeting without draft or a crossing, and no answer becomes "any order" that was not with the seams judged as pairs', { timeout: 120_000 }, async () => {
  let state = 11;
  const next = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  let cases = 0, faulted = 0, over = 0, gained = 0, any = 0;
  for (let c = 0; c < 70; c++) {
    let rays;
    do { rays = [next() * 360, next() * 360, next() * 360].sort((a, b) => a - b); } while (rays[1] - rays[0] < 40 || rays[2] - rays[1] < 40 || rays[0] + 360 - rays[2] < 40);
    const pulls = [0, 1, 2].map(k => leant(10 + next() * 50, (rays[k] + (k < 2 ? rays[k + 1] : rays[0] + 360)) / 2 + (next() - .5) * 120));
    const surface = round(between(rays), Math.floor(next() * 1e6), 36), seams = seamsOf(surface, pulls);
    const before = await check(surface, pulls, { seams: asPairs(surface, pulls) }), r = await check(surface, pulls, { seams });
    cases++;
    const fault = seams.meetings.some(meeting => meeting.state === MEET.draft) || seams.crossings.length > 0;
    if (fault) faulted++;
    if (r.anyOrder) { any++; if (fault) over++; if (!before.anyOrder) gained++; }
  }
  assert.equal(over, 0); assert.equal(gained, 0);
  assert.ok(cases === 70 && faulted >= 20 && any >= 5, JSON.stringify({ cases, faulted, any }));
});
