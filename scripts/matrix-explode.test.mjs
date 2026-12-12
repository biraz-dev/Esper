import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's exploded view without the page (src/matrix-explode.ts; docs/matrix-blocks.md, step 1): which piece slides
// when and how far, what stays on the form, what the line says, and the patches as tiles. The view on the page is
// in matrix-preview.test.mjs, and in the app in scripts/browser/matrix.spec.mjs.
const { explodePlan, explodeOffsets, explodeSaid, patchTiles, EXPLODE, EXPLODE_CLEAR, EXPLODE_STRIPES } = await load('matrix-explode');
const { WHY } = await load('matrix-removal');
const { solidsSaid } = await load('matrix-line');

/** A check's answer, with only what is given differing from "any order". */
const removal = more => ({ blocks: [], unresolved: [], order: [0, 1, 2], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
  wall: 25, cell: 1, spacing: 1, samples: 100, lifted: 50, timings: {}, ...more });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} is not ${b}`);

test('no answer from the check of the solid pieces: nothing slides, wherever the slider is, and the line says what it waits for', () => {
  const plan = explodePlan(undefined, 3, [10, 20, 30], 100);
  assert.equal(plan.answer, 'unchecked'); assert.equal(plan.certain, false);
  assert.deepEqual([...plan.turn], [-1, -1, -1]); assert.deepEqual(plan.order, []);
  assert.deepEqual([...plan.state], [EXPLODE.unchecked, EXPLODE.unchecked, EXPLODE.unchecked]);
  for (const amount of [0, .3, 1]) assert.deepEqual([...explodeOffsets(plan, amount)], [0, 0, 0]);
  assert.equal(explodeSaid(plan), 'Exploded view: waits for the check of the solid pieces');
  // Nor without a settled fine answer at all.
  assert.equal(explodeSaid(null), 'Exploded view: waits for the fine check');
  assert.equal(explodeSaid(plan, 'check'), 'Exploded view: waits for the fine check');
});

test('any order: every piece slides together, each as far as its own depth and a clear margin beyond', () => {
  const plan = explodePlan(removal({}), 3, [10, 20, NaN], 100);
  assert.equal(plan.answer, 'any'); assert.equal(plan.certain, true); assert.equal(plan.turns, 1);
  assert.deepEqual([...plan.turn], [0, 0, 0]);
  assert.deepEqual([...plan.state], [EXPLODE.slides, EXPLODE.slides, EXPLODE.slides]);
  // At rest nothing has moved; at the full each is its depth and 35% of the form's longest side away (a depth
  // that is no length counts as none).
  assert.equal(EXPLODE_CLEAR, .35);
  assert.deepEqual([...explodeOffsets(plan, 0)], [0, 0, 0]);
  const half = explodeOffsets(plan, .5), full = explodeOffsets(plan, 1);
  [45, 55, 35].forEach((distance, k) => { near(full[k], distance); near(half[k], distance / 2); });
  // (A slider out of its range, or no number: held to it.)
  assert.deepEqual([...explodeOffsets(plan, 7)], [...full]);
  assert.deepEqual([...explodeOffsets(plan, -1)], [0, 0, 0]); assert.deepEqual([...explodeOffsets(plan, NaN)], [0, 0, 0]);
  assert.equal(explodeSaid(plan), 'Exploded view: the pieces slide off together, each along its pull (any order)');
});

test('an order: one piece at a time, each fully off before the next begins, in the order the check found', () => {
  // Piece 2 first, then 0, then 1 (piece 0 waits on 2, piece 1 on 0).
  const plan = explodePlan(removal({ blocks: [[0, 2, .4], [1, 0, .2]], order: [2, 0, 1], anyOrder: false }), 3, [10, 10, 10], 100);
  assert.equal(plan.answer, 'order'); assert.equal(plan.certain, true); assert.equal(plan.turns, 3);
  assert.deepEqual(plan.order, [2, 0, 1]); assert.deepEqual([...plan.turn], [1, 2, 0]);
  assert.deepEqual([...plan.state], [EXPLODE.slides, EXPLODE.slides, EXPLODE.slides]);
  const travel = 45;
  // Along the slider: no piece moves while the one before it in the order is short of fully off.
  for (let step = 0; step <= 300; step++) {
    const offsets = explodeOffsets(plan, step / 300);
    plan.order.forEach((piece, n) => { if (n && offsets[piece] > 0) near(offsets[plan.order[n - 1]], travel); });
  }
  const sixth = explodeOffsets(plan, 1 / 6), third = explodeOffsets(plan, 1 / 3), half = explodeOffsets(plan, .5), full = explodeOffsets(plan, 1);
  near(sixth[2], travel / 2); assert.equal(sixth[0], 0); assert.equal(sixth[1], 0);
  near(third[2], travel); near(third[0], 0); assert.equal(third[1], 0);
  near(half[2], travel); near(half[0], travel / 2); assert.equal(half[1], 0);
  for (const k of [0, 1, 2]) near(full[k], travel);
  assert.equal(explodeSaid(plan), 'Exploded view: one piece at a time, in the order 3, 1, 2');
});

test('an order that is not certain: the pieces slide in it, those in doubt are marked, and the line says so as the Matrix line does', () => {
  // The seam between pieces 1 and 3 has no draft: the pair is in doubt, piece 2 is not.
  const found = removal({ unresolved: [[0, 2, 0, WHY.draft], [2, 0, 0, WHY.draft]], flagged: [[0, 2, WHY.draft]], anyOrder: false, sure: false });
  const plan = explodePlan(found, 3, [5, 5, 5], 100);
  assert.equal(plan.answer, 'order'); assert.equal(plan.certain, false);
  assert.deepEqual([...plan.state], [EXPLODE.doubt, EXPLODE.slides, EXPLODE.doubt]);
  assert.deepEqual([...plan.turn], [0, 1, 2]);
  assert.equal(explodeSaid(plan), 'Exploded view: one piece at a time, in the order 1, 2, 3, not certain (pieces 1 and 3 are in doubt, striped pale)');
  // The Matrix line and the exploded view agree: both say "not certain" of this answer, or neither.
  assert.match(solidsSaid(found), /not certain/);
  // A seam that could not be judged leaves its pair as it was answered: no doubt of its own. Here the answer is
  // certain, and nothing is marked.
  const unjudged = explodePlan(removal({ flagged: [[0, 1, WHY.unjudged]], anyOrder: false }), 3, [5, 5, 5], 100);
  assert.equal(unjudged.certain, true); assert.deepEqual([...unjudged.state], [EXPLODE.slides, EXPLODE.slides, EXPLODE.slides]);
  assert.doesNotMatch(explodeSaid(unjudged), /not certain/);
  // A rough look, or surface the first check still holds: nothing can be told apart, so every piece is in doubt.
  for (const more of [{ coarse: true }, { trapped: 12 }]) {
    const rough = explodePlan(removal({ ...more, anyOrder: false, sure: false }), 3, [5, 5, 5], 100);
    assert.deepEqual([...rough.state], [EXPLODE.doubt, EXPLODE.doubt, EXPLODE.doubt]);
    assert.equal(explodeSaid(rough), 'Exploded view: one piece at a time, in the order 1, 2, 3, not certain (every piece is in doubt, striped pale)');
    assert.match(solidsSaid(removal({ ...more, anyOrder: false, sure: false })), /not certain/);
  }
  // The form may hold a piece (a path the field could not settle): that piece is in doubt.
  const held = explodePlan(removal({ unresolved: [[1, -1, .1, WHY.field]], anyOrder: false, sure: false }), 3, [5, 5, 5], 100);
  assert.deepEqual([...held.state], [EXPLODE.slides, EXPLODE.doubt, EXPLODE.slides]);
  assert.match(explodeSaid(held), /not certain \(piece 2 is in doubt, striped pale\)$/);
  // An order that holds whichever way the doubtful pairs turn out is relied on, as on the Matrix line.
  const either = explodePlan(removal({ unresolved: [[0, 1, .01, WHY.few]], blocks: [[1, 0, .5]], order: [0, 1, 2], anyOrder: false, sure: true }), 3, [5, 5, 5], 100);
  assert.equal(either.certain, true); assert.doesNotMatch(explodeSaid(either), /not certain/);
});

test('no order: the pieces that are stuck stay on the form whatever the slider says, and are named; only the free ones slide', () => {
  // Pieces 1 and 2 are each in the other's way; piece 3 is free; piece 4 waits behind piece 1.
  const found = removal({ blocks: [[0, 1, .3], [1, 0, .3], [3, 0, .2]], order: null, stuck: [0, 1], behind: [3], anyOrder: false, sure: false });
  const plan = explodePlan(found, 4, [5, 5, 5, 5], 100);
  assert.equal(plan.answer, 'none'); assert.equal(plan.certain, false);
  assert.deepEqual(plan.order, [2]); assert.deepEqual([...plan.turn], [-1, -1, 0, -1]);
  assert.deepEqual([...plan.state], [EXPLODE.stuck, EXPLODE.stuck, EXPLODE.slides, EXPLODE.behind]);
  for (const amount of [.1, .5, 1]) { const offsets = explodeOffsets(plan, amount); assert.equal(offsets[0], 0); assert.equal(offsets[1], 0); assert.equal(offsets[3], 0); assert.ok(offsets[2] > 0); }
  assert.equal(explodeSaid(plan), 'Exploded view: no order found: only piece 3 slides off, not certain; pieces 1 and 2 stay on the form, striped red; piece 4 waits behind, striped grey');
  // The form itself holds both of two pieces: nothing slides at all.
  const both = explodePlan(removal({ blocks: [[0, -1, .5], [1, -1, .5]], order: null, stuck: [0, 1], anyOrder: false, sure: false }), 2, [5, 5], 100);
  assert.deepEqual([...explodeOffsets(both, 1)], [0, 0]);
  assert.deepEqual([...both.state], [EXPLODE.stuck, EXPLODE.stuck]);
  assert.equal(explodeSaid(both), 'Exploded view: no order found: no piece slides off; pieces 1 and 2 stay on the form, striped red');
  // A piece the answer names nowhere is never left unmarked: it stays, as stuck.
  const odd = explodePlan(removal({ blocks: [[0, -1, .5], [1, 0, .5]], order: null, stuck: [0], behind: [], anyOrder: false, sure: false }), 2, [5, 5], 100);
  assert.deepEqual([...odd.state], [EXPLODE.stuck, EXPLODE.stuck]);
});

test('the patches: a flat tile for each of the check\'s points, in its piece\'s mesh, lying in the surface and facing along its normal', () => {
  // Four points: two of piece 0 facing up, one of piece 1 facing along x, one of no piece.
  const points = Float32Array.from([0, 0, 0, 0, 0, 1, 4, 0, 0, 0, 0, 1, 0, 9, 0, 1, 0, 0, 5, 5, 5, 0, 1, 0]);
  const colours = [[.2, .4, .6], [.8, .6, .2]];
  const [first, second] = patchTiles(points, [0, 0, 1, 255], 2, 1.5, colours, [EXPLODE.slides, EXPLODE.slides]);
  assert.equal(first.tiles, 2); assert.equal(second.tiles, 1);
  assert.equal(first.positions.length, 36); assert.equal(first.colours.length, 36); assert.ok(first.colours instanceof Uint8Array);
  const corners = (patch, tile) => Array.from({ length: 6 }, (_, n) => [...patch.positions.subarray(tile * 18 + n * 3, tile * 18 + n * 3 + 3)]);
  // The first tile: flat in z = 0, 3 across about its point, wound to face up.
  const tile = corners(first, 0);
  for (const corner of tile) { assert.equal(corner[2], 0); near(Math.max(Math.abs(corner[0]), Math.abs(corner[1])), 1.5); }
  const normal = (a, b, c) => { const u = b.map((v, n) => v - a[n]), w = c.map((v, n) => v - a[n]); return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; };
  for (const [a, b, c] of [[tile[0], tile[1], tile[2]], [tile[3], tile[4], tile[5]]]) { const n = normal(a, b, c); near(n[0], 0); near(n[1], 0); near(n[2], 9); }
  // The second piece's tile lies in the plane x = 0 at its point, and faces along x.
  const side = corners(second, 0);
  for (const corner of side) near(corner[0], 0);
  assert.ok(normal(side[0], side[1], side[2])[0] > 0);
  // A piece that slides is its own colour all over, lit a little by which way the tile faces, never dark.
  const shade = Array.from({ length: 3 }, (_, c) => first.colours[c] / 255 / colours[0][c]);
  for (const value of shade) { near(Math.round(value * 20) / 20, Math.round(shade[0] * 20) / 20); assert.ok(value > .4 && value <= 1.01); }
  for (let n = 0; n < 36; n += 3) assert.deepEqual([...first.colours.subarray(n, n + 3)], [...first.colours.subarray(0, 3)]);
});

test('the patches of pieces that stay or are in doubt are striped: red for stuck, grey for waiting, pale for doubt; those that stay stand off the form', () => {
  // A row of points along x on a flat face, all facing up: eight in a run for each of four pieces.
  const count = 32, points = new Float32Array(count * 6), body = new Uint8Array(count);
  for (let i = 0; i < count; i++) { points.set([i * 2 + .5, 0, 0, 0, 0, 1], i * 6); body[i] = i >> 3; }
  const own = [[.1, .2, .9], [.1, .2, .9], [.1, .2, .9], [.1, .2, .9]];
  const patches = patchTiles(points, body, 4, 1, own, [EXPLODE.slides, EXPLODE.doubt, EXPLODE.stuck, EXPLODE.behind], 4, .5);
  const tones = patch => new Set(Array.from({ length: patch.tiles }, (_, t) => [...patch.colours.subarray(t * 18, t * 18 + 3)].join(',')));
  const heights = patch => new Set(Array.from(patch.positions).filter((_, n) => n % 3 === 2));
  // The piece that slides: one colour, on the surface. The others: two colours in stripes (their own and the mark's).
  assert.equal(tones(patches[0]).size, 1);
  const shade = patches[0].colours[2] / 255 / .9;
  for (const [k, how] of [[1, EXPLODE.doubt], [2, EXPLODE.stuck], [3, EXPLODE.behind]]) {
    const seen = tones(patches[k]);
    assert.equal(seen.size, 2, `piece ${k + 1}`);
    assert.ok(seen.has(Array.from(EXPLODE_STRIPES[how], value => Math.round(255 * value * shade)).join(',')), `piece ${k + 1}'s stripes`);
    assert.ok(seen.has([...patches[0].colours.subarray(0, 3)].join(',')), `piece ${k + 1}'s own colour`);
  }
  // Stuck and waiting pieces stand half a unit off the form, to show over it; sliding ones lie on it.
  assert.deepEqual([...heights(patches[0])], [0]); assert.deepEqual([...heights(patches[1])], [0]);
  assert.deepEqual([...heights(patches[2])], [.5]); assert.deepEqual([...heights(patches[3])], [.5]);
  // Red is red: the stuck stripes are far redder than the piece's own blue.
  const red = EXPLODE_STRIPES[EXPLODE.stuck]; assert.ok(red[0] > .8 && red[1] < .3 && red[2] < .3);
});
