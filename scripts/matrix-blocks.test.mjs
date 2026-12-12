import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's blocks, step 3, without the page (src/matrix-blocks.ts; docs/matrix-blocks.md): the chamfered blocks of a
// two-block mould laid out round the form, their faces, the wall measured in them, and the check of the solid pieces
// run on their outsides. Through the worker: matrix-job.test.mjs; on the page: matrix-preview.test.mjs and
// scripts/browser/matrix.spec.mjs.
const { blockFrame, blockFaces, blockMeasure, boxTop, blockLow, inBlock, checkOutsides, withOutsides, outsidesSaid, faceStep, BLOCK_TAPER, BLOCKS_NOT } = await load('matrix-blocks');
const { measureWalls, measureCores, buildWalls, wallSaid, WALL_END } = await load('matrix-wall');
const { findSeams, seamSurface, FIN } = await load('matrix-seams');
const { WHY } = await load('matrix-removal');
const { explodePlan, EXPLODE } = await load('matrix-explode');
const { PULL } = await load('matrix-release');

const DEGREE = Math.PI / 180, WALL = 25;

/** Points on a ball of `radius` (a Fibonacci spiral, normals outward), and, with `hole`, a straight hole of that
 * radius through it along z (its wall's normals point into the hole). Pieces: above the plane z = lean·x piece 0,
 * below it piece 1. */
function ball({ radius = 30, count = 9000, hole = 0, lean = 0 } = {}) {
  const out = [], piece = [], spacing = radius * Math.sqrt(4 * Math.PI / count);
  for (let i = 0; i < count; i++) {
    const z = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - z * z), a = i * Math.PI * (3 - Math.sqrt(5)), x = r * Math.cos(a), y = r * Math.sin(a);
    if (hole && Math.hypot(x, y) * radius < hole) continue;
    out.push(x * radius, y * radius, z * radius, x, y, z); piece.push(z >= lean * x ? 0 : 1);
  }
  if (hole) {
    const height = Math.sqrt(radius * radius - hole * hole), around = Math.round(2 * Math.PI * hole / spacing), rows = Math.round(2 * height / spacing);
    for (let row = 0; row <= rows; row++) for (let n = 0; n < around; n++) {
      const a = (n + (row % 2) / 2) * 2 * Math.PI / around, z = -height + 2 * height * row / rows;
      out.push(hole * Math.cos(a), hole * Math.sin(a), z, -Math.cos(a), -Math.sin(a), 0); piece.push(z >= lean * hole * Math.cos(a) ? 0 : 1);
    }
  }
  return { points: Float32Array.from(out), piece: Uint8Array.from(piece), spacing };
}
const seamsOf = (surface, pulls) => findSeams(seamSurface(surface.points, surface.spacing), surface.piece, pulls, WALL);
const up = [0, 0, 1], down = [0, 0, -1];
const tilted = (degrees, towards = [1, 0, 0]) => [towards[0] * Math.sin(degrees * DEGREE), towards[1] * Math.sin(degrees * DEGREE), Math.cos(degrees * DEGREE)];
const frameOf = async (surface, pulls, seams = seamsOf(surface, pulls)) => blockFrame({ points: surface.points, piece: surface.piece, pulls, seams, wall: WALL, spacing: surface.spacing, unit: 1 });
const removal = more => ({ blocks: [], unresolved: [], order: [0, 1], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
  wall: 25, cell: 1, spacing: 1, samples: 100, lifted: 50, timings: {}, ...more });

test('the box: square to the pulls, the wall all round the form at right angles to every face, sides tapered 5 degrees, 10 mm chamfers, backs a wall off the form', async () => {
  const surface = ball(), pulls = [...up, ...down], frame = await frameOf(surface, pulls);
  assert.equal(frame.made, true);
  assert.deepEqual(frame.d.map(v => Math.round(v * 1e6) / 1e6), [0, 0, 1]);
  const { points } = surface;
  for (const k of [0, 1]) {
    const P = frame.planes[k], sign = frame.sign[k];
    for (let o = 0; o < P.length; o += 4) {
      const size = Math.hypot(P[o], P[o + 1], P[o + 2]);
      // (Every point of the form stands at least a wall inside every face of both boxes.)
      let least = Infinity;
      for (let i = 0; i < points.length; i += 6) {
        const u = frame.e1[0] * points[i] + frame.e1[1] * points[i + 1] + frame.e1[2] * points[i + 2], v = frame.e2[0] * points[i] + frame.e2[1] * points[i + 1] + frame.e2[2] * points[i + 2];
        const h = sign * (frame.d[0] * points[i] + frame.d[1] * points[i + 1] + frame.d[2] * points[i + 2]);
        least = Math.min(least, (P[o + 3] - P[o] * u - P[o + 1] * v - P[o + 2] * h) / size);
      }
      assert.ok(least >= WALL - 1e-6, `block ${k}, face ${o / 4}: the form only ${least} inside`);
      // (The sides lean 5 degrees from the pull, so the block narrows towards its back.)
      if (o / 4 < 8) assert.ok(Math.abs(P[o + 2] / Math.hypot(P[o], P[o + 1]) - BLOCK_TAPER) < 1e-9);
    }
  }
  // A ball 60 across: the box is 60 and two walls across (the sides a little further out where the taper and the
  // ball's poles ask), each block half the ball and a wall tall.
  for (const across of frame.across) assert.ok(across > 110 && across < 110 + 2 * 30 * BLOCK_TAPER + 1, `across ${across}`);
  for (const tall of frame.tall) assert.ok(Math.abs(tall - 55) < 1, `tall ${tall}`);
  // The chamfers: 10 mm across at the widest, on the corners the ball leaves empty.
  const P = frame.planes[0];
  for (let j = 1; j < 8; j += 2) {
    const corner = (P[(j - 1) * 4 + 3] + P[((j + 1) % 8) * 4 + 3]) / Math.SQRT2;
    assert.ok(Math.abs(corner - P[j * 4 + 3] - 5) < 1e-6, `chamfer ${j}`);
  }
  // Each block: where the ball is, its underside is the ball's top (or bottom); round it, the parting off the form at
  // the seam's height.
  const centre = blockLow(frame, 0, 0, 0), aside = blockLow(frame, 0, 45, 0);
  assert.ok(Math.abs(centre - 30) < 1.5, `the top of the ball at ${centre}`);
  assert.ok(Math.abs(aside) < 1.5, `the parting at ${aside}`);
  assert.ok(Math.abs(blockLow(frame, 1, 0, 0) - 30) < 1.5);
  // Above the ball, block 0's plaster; below it block 1's; inside the ball neither.
  assert.equal(inBlock(frame, 0, 0, 0, 40, 1), true); assert.equal(inBlock(frame, 1, 0, 0, 40, 1), false);
  assert.equal(inBlock(frame, 1, 0, 0, -40, 1), true); assert.equal(inBlock(frame, 0, 0, 0, 0, 1), false); assert.equal(inBlock(frame, 1, 0, 0, 0, 1), false);
  assert.equal(inBlock(frame, 0, 45, 0, 10, 1), true); assert.equal(inBlock(frame, 1, 45, 0, -10, 1), true);
  // Out beyond the box, nobody's.
  assert.equal(inBlock(frame, 0, 0, 0, 90, 1), false); assert.equal(inBlock(frame, 0, 70, 0, 10, 1), false);
});

test('the faces: every corner of a block\'s triangles lies on its box or its underside, and the parting face lies at the parting', async () => {
  const surface = ball(), pulls = [...up, ...down], frame = await frameOf(surface, pulls), step = faceStep(frame), behind = 2;
  for (const k of [0, 1]) {
    const faces = blockFaces(frame, k, step, behind), sign = frame.sign[k];
    assert.ok(faces.triangles > 500, `block ${k}: ${faces.triangles} triangles`);
    assert.equal(faces.positions.length, faces.triangles * 9); assert.ok(faces.positions.every(Number.isFinite));
    let box = 0, parting = 0;
    for (let n = 0; n < faces.triangles; n++) for (let c = 0; c < 3; c++) {
      const q = n * 9 + c * 3, x = faces.positions[q], y = faces.positions[q + 1], z = faces.positions[q + 2];
      const u = frame.e1[0] * x + frame.e1[1] * y + frame.e1[2] * z, v = frame.e2[0] * x + frame.e2[1] * y + frame.e2[2] * z, h = sign * (frame.d[0] * x + frame.d[1] * y + frame.d[2] * z);
      const low = blockLow(frame, k, u, v), top = boxTop(frame, k, u, v);
      assert.ok(h <= top + 1e-3, `block ${k}: a corner ${h - top} above its box`);
      if (faces.parting[n]) { parting++; assert.ok(h >= low - 1e-3 && h <= low + behind + 1e-3, `a corner of the parting face ${h - low} off it`); }
      else { box++; assert.ok(h >= low - 1e-3, `block ${k}: a corner of its box ${low - h} under its underside`); }
    }
    assert.ok(box > 0 && parting > 0);
    // (The back: one face of the box, square to the pull, a wall over the ball.)
    let backs = 0;
    for (let n = 0; n < faces.triangles; n++) if (Math.abs(faces.normals[n * 3 + 2] * sign - 1) < 1e-6) backs++;
    assert.ok(backs > 10);
    assert.ok(faces.places.length / 6 > 100);
  }
});

test('blocks are made only for two pulls near enough opposite, and with a seam that was judged', async () => {
  const surface = ball();
  assert.deepEqual(await frameOf(surface, [...tilted(50), ...down]), { made: false, why: BLOCKS_NOT.pulls });
  assert.equal((await frameOf(surface, [...tilted(40), ...down])).made, true);
  const none = await blockFrame({ points: surface.points, piece: surface.piece, pulls: [...up, ...down], seams: undefined, wall: WALL, spacing: surface.spacing, unit: 1 });
  assert.deepEqual(none, { made: false, why: BLOCKS_NOT.seam });
  // A seam none of whose places could be judged says nothing of where the parting goes: no blocks.
  const seams = seamsOf(surface, [...up, ...down]);
  for (let f = 0; f < seams.fins.length / FIN; f++) seams.fins[f * FIN + 9] = -2;
  assert.deepEqual(await frameOf(surface, [...up, ...down], seams), { made: false, why: BLOCKS_NOT.seam });
});

test('a hole along the pull: measured straight out, the plaster thins to nothing where the two pieces meet down the hole; in the blocks it is a wedge at the seam, and nothing is flagged', async () => {
  // (The two pieces part on a plane leaning 6 degrees, as a real border never lies exactly level: across the hole,
  // each point of one piece then faces the other piece's wall a little lower or higher.)
  const surface = ball({ hole: 8, lean: Math.tan(6 * DEGREE) }), pulls = [...up, ...down], seams = seamsOf(surface, pulls), frame = await frameOf(surface, pulls, seams);
  assert.equal(frame.made, true);
  const { points, piece, spacing } = surface;
  // Step 2's measure: the feather edge of question 23.
  const shell = measureWalls(points, piece, spacing, WALL);
  let thinBefore = 0;
  for (let i = 0; i < piece.length; i++) if (shell.ends[i] === WALL_END.shared && shell.height[i] < 15) thinBefore++;
  assert.ok(thinBefore > 40, `step 2 found ${thinBefore} thin points`);
  // In the blocks: the hole is solid plaster across, each block's above or below the parting, and where the
  // parting meets the hole's wall the plaster is the wedge between them, which the seam judges.
  const measure = blockMeasure(frame, points, piece, measureCores(points, piece, spacing, WALL));
  let thin = 0, wedge = 0, across = 0;
  for (let i = 0; i < piece.length; i++) {
    if (measure.ends[i] === WALL_END.shared && measure.height[i] < 15) thin++;
    if (measure.ends[i] === WALL_END.wedge) wedge++;
    if (measure.ends[i] === WALL_END.core) across++;
  }
  assert.equal(thin, 0, `${thin} thin points in the blocks`);
  assert.ok(wedge > 0 && across > 0, `${wedge} wedges, ${across} across the hole`);
  // Never a wedge far from a seam: every point called one is within its plaster's height of the seam over tan 30°.
  for (let i = 0; i < piece.length; i++) if (measure.ends[i] === WALL_END.wedge) {
    let near = Infinity;
    for (let s = 0; s < frame.seamAt.length; s += 3) near = Math.min(near, Math.hypot(frame.seamAt[s] - points[i * 6], frame.seamAt[s + 1] - points[i * 6 + 1], frame.seamAt[s + 2] - points[i * 6 + 2]));
    assert.ok(measure.height[i] >= Math.tan(30 * DEGREE) * near - Math.max(frame.g, spacing) - 1e-6);
  }
});

test('a wall under the least that is not a wedge is still flagged in a block: a place of one piece close over the other block, far from a seam', async () => {
  // A point of piece 2 (pulled down) 5 mm above the parting off the form, facing up, 20 mm from the seam: its plaster
  // runs into piece 1's block within 15 mm, far from any seam, and is flagged.
  const surface = ball(), pulls = [...up, ...down], frame = await frameOf(surface, pulls);
  const points = Float32Array.of(50, 0, 5, 0, 0, 1), piece = Uint8Array.of(1), cores = { height: Float32Array.of(25), ends: Uint8Array.of(0) };
  const measure = blockMeasure(frame, points, piece, cores);
  assert.equal(measure.ends[0], WALL_END.shared); assert.ok(measure.height[0] < 15, `${measure.height[0]}`);
});

test('the check on the blocks\' outsides: opposite pulls, nothing met; a block standing tall beside the seam is passed over by the other as it comes off, and is a certain block', async () => {
  const surface = ball(), pulls = [...up, ...down], frame = await frameOf(surface, pulls), step = faceStep(frame);
  const faces = [blockFaces(frame, 0, step, 1), blockFaces(frame, 1, step, 1)];
  const clean = await checkOutsides(frame, faces, surface.points, surface.piece, pulls);
  assert.deepEqual([clean.stopped, clean.touched], [[0, 0], [0, 0]]);
  assert.ok(clean.places[0] > 1000 && clean.places[1] > 1000);
  assert.equal(outsidesSaid(clean), '');
  const same = withOutsides(removal(), clean);
  assert.equal(same.anyOrder, true); assert.deepEqual(same.blocks, []); assert.deepEqual(same.unresolved, []);
  // A block standing tall beside the other: the parting off the form raised by 30 mm beyond 45 mm out on one side
  // (piece 2's block a tall step there, piece 1's thinner over it), and piece 1 pulled 40 degrees towards it. Its
  // outside passes into the step as it comes off: a certain block. (Made by hand: a parting carried out from real
  // seams is smooth, and its slope rarely comes near what it takes; this is the check itself, on any parting.)
  const raise = (made, along) => {
    for (let n = 0; n < made.parting.length; n++) {
      const u = made.u0 + (n % made.nu) * made.g, v = made.v0 + Math.floor(n / made.nu) * made.g;
      if (made.hit[n] || u * along[0] + v * along[1] < 45) continue;
      made.parting[n] += 30; made.low[0][n] += 30; made.low[1][n] -= 30;
    }
    return made;
  };
  const towards = [...tilted(40), ...down], stepped = await frameOf(surface, towards);
  assert.equal(stepped.made, true);
  const lean = [towards[0] * stepped.e1[0] + towards[1] * stepped.e1[1] + towards[2] * stepped.e1[2], towards[0] * stepped.e2[0] + towards[1] * stepped.e2[1] + towards[2] * stepped.e2[2]];
  raise(stepped, lean.map(value => value / Math.hypot(...lean)));
  const found = await checkOutsides(stepped, [blockFaces(stepped, 0, faceStep(stepped), 1), blockFaces(stepped, 1, faceStep(stepped), 1)], surface.points, surface.piece, towards);
  assert.ok(found.stopped[0] >= 3, JSON.stringify(found));
  const answer = withOutsides(removal({ order: [0, 1] }), found);
  assert.ok(answer.blocks.some(([q, by]) => q === 0 && by === 1));
  assert.match(outsidesSaid(found), /piece 1's block meets piece 2's as it comes off/);
  // The same step with the pulls opposite: piece 1 rises clear of it, and piece 2 comes down away from it.
  const plumb = raise(await frameOf(surface, pulls), [1, 0]);
  const clear = await checkOutsides(plumb, [blockFaces(plumb, 0, faceStep(plumb), 1), blockFaces(plumb, 1, faceStep(plumb), 1)], surface.points, surface.piece, pulls);
  assert.deepEqual([clear.stopped, clear.touched], [[0, 0], [0, 0]], JSON.stringify(clear));
});

test('the outsides against the cast: places the form stops are a certain block by the form, places it cannot settle are doubt, never clear', async () => {
  // (Driven so, it also passes into piece 2's block: that is not what is tested here.)
  // (The blocks of a ball pulled apart up and down, checked with piece 1 driven down and sideways instead: its parting
  // face leads, and beside the ball runs in under it, so those places' paths reach the form's box and are asked of
  // the cast. A block's leading side never runs into the form when pulled its own way: the test makes it.)
  const surface = ball(), frame = await frameOf(surface, [...up, ...down]), pulls = [-Math.sin(40 * DEGREE), 0, -Math.cos(40 * DEGREE), ...up], step = faceStep(frame);
  const faces = [blockFaces(frame, 0, step, 1), blockFaces(frame, 1, step, 1)];
  const asked = [], cast = code => (samples, pull) => { asked.push([samples.length / 3, pull]); return new Uint8Array(samples.length / 3).fill(code); };
  const held = await checkOutsides(frame, faces, surface.points, surface.piece, pulls, cast(PULL.blocked));
  assert.ok(asked.length && asked[0][0] >= 3, JSON.stringify(asked));
  assert.ok(held.held[0] >= 3); assert.equal(held.open[0], 0);
  const blocked = withOutsides(removal(), held);
  assert.ok(blocked.blocks.some(([q, by]) => q === 0 && by === -1));
  assert.equal(blocked.anyOrder, false); assert.match(outsidesSaid(held), /the form holds piece 1's block/);
  // The cast could not settle them: doubt, by the form, and never "any order".
  const open = await checkOutsides(frame, faces, surface.points, surface.piece, pulls, cast(PULL.unresolved));
  assert.equal(open.held[0], 0); assert.ok(open.open[0] >= 3);
  const doubted = withOutsides(removal(), open);
  assert.ok(!doubted.blocks.some(([, by]) => by === -1)); assert.ok(doubted.unresolved.some(([q, by, , why]) => q === 0 && by === -1 && why === WHY.block));
  assert.equal(doubted.anyOrder, false); assert.match(outsidesSaid(open), /the form may hold piece 1's block/);
  // Clear from the cast: nothing added.
  const clear = await checkOutsides(frame, faces, surface.points, surface.piece, pulls, cast(PULL.clear));
  assert.deepEqual([clear.held, clear.open], [[0, 0], [0, 0]]);
});

test('a test place that begins inside the other block is in doubt, never clear', async () => {
  // The ball's blocks, then piece 2's block raised 10 mm off the form after the faces were made: piece 1's parting
  // face there now begins inside it.
  const surface = ball(), pulls = [...up, ...down], frame = await frameOf(surface, pulls), step = faceStep(frame);
  const faces = [blockFaces(frame, 0, step, 1), blockFaces(frame, 1, step, 1)];
  for (let n = 0; n < frame.low[1].length; n++) if (!frame.hit[n] && frame.u0 + (n % frame.nu) * frame.g > 45) frame.low[1][n] -= 10;
  const found = await checkOutsides(frame, faces, surface.points, surface.piece, pulls);
  // (Each counted in doubt, in whichever direction it was carried.)
  assert.ok(found.unplaced > 0); assert.ok(found.touched[0] + found.touched[1] >= found.unplaced, JSON.stringify(found));
  const answer = withOutsides(removal(), found);
  assert.equal(answer.anyOrder, false); assert.ok(answer.unresolved.some(([q, by]) => q === 0 && by === 1) || answer.blocks.some(([q, by]) => q === 0 && by === 1));
});

test('the blocks only add to the check: a certain block stays, doubt is added, and the order is found again from the whole', async () => {
  const outsides = (more) => ({ stopped: [0, 0], touched: [0, 0], held: [0, 0], open: [0, 0], places: [100, 100], unplaced: 0, timings: {}, ...more });
  // Nothing found: the answer is the same, with what was checked.
  const plain = removal();
  const same = withOutsides(plain, outsides());
  assert.deepEqual({ ...same, outsides: undefined }, { ...plain, outsides: undefined });
  // A touch: in doubt, never any order; the order still holds either way.
  const touched = withOutsides(plain, outsides({ touched: [2, 0] }));
  assert.equal(touched.anyOrder, false); assert.deepEqual(touched.unresolved, [[0, 1, .02, WHY.block]]);
  assert.deepEqual(touched.order, [1, 0]); assert.equal(touched.sure, true);
  assert.match(touched.reasons.join(), /piece 1's block may touch piece 2's/);
  // Each in the other's way: no order, both stuck; the plan of the exploded view leaves both on the form.
  const stuck = withOutsides(plain, outsides({ stopped: [5, 4] }));
  assert.equal(stuck.order, null); assert.deepEqual(stuck.stuck, [0, 1]);
  const plan = explodePlan(stuck, 2, [10, 10], 100);
  assert.deepEqual([...plan.state], [EXPLODE.stuck, EXPLODE.stuck]);
  // The cast: a held block is a certain block by the form; one or two places, doubt.
  assert.deepEqual(withOutsides(plain, outsides({ held: [0, 3] })).blocks, [[1, -1, .03]]);
  assert.deepEqual(withOutsides(plain, outsides({ open: [1, 0] })).unresolved, [[0, -1, .01, WHY.block]]);
  // What was there stays: a block the check found is never taken away, nor a doubt.
  const before = removal({ blocks: [[1, 0, .2]], unresolved: [[0, -1, .01, WHY.few]], order: [0, 1], anyOrder: false, sure: false });
  const after = withOutsides(before, outsides());
  assert.deepEqual(after.blocks, before.blocks); assert.deepEqual(after.unresolved, before.unresolved);
});

test('as shells: two pieces made blocks by `buildWalls` when asked, said in the line; three pieces, or no blocks asked, the shells of step 2', async () => {
  const surface = ball(), pulls = [...up, ...down], seams = seamsOf(surface, pulls), colours = [[.2, .4, .6], [.6, .4, .2]];
  const input = { points: surface.points, piece: surface.piece, pieces: 2, spacing: surface.spacing, wall: WALL, least: 15, unit: 1, removal: removal(), seams, colours };
  const shells = await buildWalls(input);
  assert.equal(shells.blocks, undefined); assert.equal(shells.removal, undefined);
  const blocks = await buildWalls({ ...input, blocks: { pulls } });
  assert.equal(blocks.blocks.made, true);
  assert.ok(blocks.removal?.outsides);
  assert.match(wallSaid(blocks), /^Wall: two chamfered blocks, 11\d × 11\d mm across, 55 and 55 mm tall; their outsides meet nothing as they come off; 25 mm all round/);
  for (const shell of blocks.shells) { assert.equal(shell.positions.length, shell.triangles * 9); assert.equal(shell.colours.length, shell.triangles * 9); assert.ok(shell.positions.every(Number.isFinite)); }
  // Pulls too far from opposite: the shells, and the line says why.
  const apart = await buildWalls({ ...input, blocks: { pulls: [...tilted(60), ...down] } });
  assert.deepEqual(apart.blocks, { made: false, why: BLOCKS_NOT.pulls });
  assert.match(wallSaid(apart), /^Wall: shells, not blocks \(the two pulls are not near enough opposite\); /);
  // Stuck: no order, so the outsides are not checked, and neither block is drawn.
  const stuck = await buildWalls({ ...input, removal: removal({ order: null, stuck: [0, 1], anyOrder: false, sure: false, blocks: [[0, 1, .5], [1, 0, .5]] }), blocks: { pulls } });
  assert.equal(stuck.removal, undefined); assert.deepEqual(stuck.shells, [null, null]);
});

