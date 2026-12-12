import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's blocks, step 4, without the page (src/matrix-backs.ts; docs/matrix-blocks.md): backs with buttons for
// three pieces or more, smoothed so that a two-part mother mould lifts off them, and the check of the solid pieces
// run on the real pieces with their backs. Through the worker: matrix-job.test.mjs; on the page:
// matrix-preview.test.mjs and scripts/browser/matrix.spec.mjs.
const { backFrame, backFaces, checkBacks, withBacks, backsSaid, buttonCounts, buttonSizes, excuseWedges, cellAt, liftFrame, trustedSeams, BACK_DRAFT, BUTTON_DEEPEST, BACKS_NOT } = await load('matrix-backs');
const { WALL_DOUBT } = await load('matrix-wall');
const { buildWalls, wallSaid, measureWalls, WALL_END } = await load('matrix-wall');
const { findSeams, seamSurface, SEAM } = await load('matrix-seams');
const { WHY } = await load('matrix-removal');
const { PULL } = await load('matrix-release');
const { solidsSaid } = await load('matrix-line');

const WALL = 25, S = Math.SQRT1_2;

/** A ball of `radius` (a Fibonacci spiral, normals outward) in three pieces: above z = 0 piece 0, pulled up; below,
 * x ≥ 0 piece 1 and x < 0 piece 2, each pulled down and out at 45 degrees. */
function ball({ radius = 30, count = 9000 } = {}) {
  const out = [], piece = [], spacing = radius * Math.sqrt(4 * Math.PI / count);
  for (let i = 0; i < count; i++) {
    const z = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - z * z), a = i * Math.PI * (3 - Math.sqrt(5)), x = r * Math.cos(a), y = r * Math.sin(a);
    out.push(x * radius, y * radius, z * radius, x, y, z); piece.push(z >= 0 ? 0 : x >= 0 ? 1 : 2);
  }
  return { points: Float32Array.from(out), piece: Uint8Array.from(piece), spacing };
}
const PULLS = [0, 0, 1, S, 0, -S, -S, 0, -S];
const seamsOf = (surface, pulls) => findSeams(seamSurface(surface.points, surface.spacing), surface.piece, pulls, WALL);
const frameOf = async (surface, pulls = PULLS, more = {}) => backFrame({ points: surface.points, piece: surface.piece, pieces: 3, pulls, seams: seamsOf(surface, pulls), wall: WALL, spacing: surface.spacing, unit: 1, ...more });
const removal = more => ({ blocks: [], unresolved: [], order: [0, 1, 2], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
  wall: 25, cell: 1, spacing: 1, samples: 100, lifted: 50, timings: {}, ...more });
const nearestForm = (points, x, y, z) => { let best = Infinity; for (let i = 0; i < points.length; i += 6) best = Math.min(best, (points[i] - x) ** 2 + (points[i + 1] - y) ** 2 + (points[i + 2] - z) ** 2); return Math.sqrt(best); };

const surface = ball(), frame = await frameOf(surface), faces = await backFaces(frame, surface.piece);

test('the backs: a wall off the form all round, drafted at least 5 degrees, so that a mother mould in two parts lifts off them along the lift', () => {
  // (The pieces pull up and down here: the lift is the scene's z, though the ball holds as much plaster any way.)
  assert.equal(frame.axis, 2);
  const m = frame.m, least = Math.sin(BACK_DRAFT) - 1e-6, top = [], under = [];
  let backs = 0;
  for (const face of faces) for (let t = 0; t < face.triangles; t++) {
    if (face.parting[t]) continue;
    backs++;
    const n = [face.normals[t * 3], face.normals[t * 3 + 1], face.normals[t * 3 + 2]], along = n[0] * m[0] + n[1] * m[1] + n[2] * m[2];
    // Every face of the backs faces up the lift, or down it, by the draft at the least: nothing square to it, nothing turned back.
    assert.ok(Math.abs(along) >= least, `a face of the backs ${Math.asin(Math.abs(along)) * 180 / Math.PI} degrees off square to the lift`);
    (along > 0 ? top : under).push(face.positions.subarray(t * 9, t * 9 + 9));
  }
  assert.ok(backs > 4000 && top.length > 1000 && under.length > 1000, `${backs} faces`);
  // Each part comes straight off: seen along the lift, no face of the backs stands over a place of the top (so the
  // upper part, lifting along it, meets nothing), and none under a place of the underside.
  const all = [...top, ...under];
  const over = (x, y, z, sign) => all.some(tri => {
    // (A line from (x, y, z) up the lift (sign 1) or down it, against the triangle, seen along z.)
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = tri, d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-12) return false;
    const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d, l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d, l3 = 1 - l1 - l2;
    if (l1 < 1e-4 || l2 < 1e-4 || l3 < 1e-4) return false;
    return (l1 * az + l2 * bz + l3 * cz - z) * sign > 1e-3;
  });
  for (let s = 0; s < 300; s++) {
    const tri = top[(s * 7919) % top.length], x = (tri[0] + tri[3] + tri[6]) / 3, y = (tri[1] + tri[4] + tri[7]) / 3, z = (tri[2] + tri[5] + tri[8]) / 3;
    assert.ok(!over(x, y, z, 1), `the upper part would catch at ${x}, ${y}, ${z}`);
    const low = under[(s * 7919) % under.length], lx = (low[0] + low[3] + low[6]) / 3, ly = (low[1] + low[4] + low[7]) / 3, lz = (low[2] + low[5] + low[8]) / 3;
    assert.ok(!over(lx, ly, lz, -1), `the lower part would catch at ${lx}, ${ly}, ${lz}`);
  }
  // A wall off the form everywhere, at right angles to it (to within a cell of the plan); less only in a button's
  // hollow, and there never under the wall less the hollow's depth.
  const hollow = (x, y, z) => frame.buttons.some(([, bx, by, bz]) => Math.hypot(x - bx, y - by, z - bz) < frame.across);
  let fewest = Infinity;
  for (const tri of all) for (let c = 0; c < 9; c += 3) {
    const d = nearestForm(surface.points, tri[c], tri[c + 1], tri[c + 2]);
    if (hollow(tri[c], tri[c + 1], tri[c + 2])) assert.ok(d >= WALL - frame.deepness - frame.g, `${d} under a button`);
    else fewest = Math.min(fewest, d);
  }
  assert.ok(fewest >= WALL - frame.g && fewest < WALL + frame.g, `the backs stand ${fewest} off the form at the least`);
  // Smoothed, not boxed: the backs follow the ball a wall away (55 from its middle) where they face the lift.
  const crown = top.filter(tri => !hollow(tri[0], tri[1], tri[2])).map(tri => Math.hypot((tri[0] + tri[3] + tri[6]) / 3, (tri[1] + tri[4] + tri[7]) / 3, (tri[2] + tri[5] + tri[8]) / 3));
  assert.ok(Math.min(...crown) > 54 && Math.max(...crown) < 62, `${Math.min(...crown)} to ${Math.max(...crown)}`);
});

test('the backs fill in a waist the mother mould could not lift out of: two balls one over the other, the plaster round the gap between them is filled in', async () => {
  // Two balls 40 across along the lift, 10 apart. A wall straight off them would pinch in round the gap; the upper
  // part of the mother mould could not lift off such a waist, so the backs run straight past it instead.
  const one = ball({ radius: 20, count: 5000 }), points = [], piece = [];
  for (const shift of [-25, 25]) for (let i = 0; i < one.points.length; i += 6) { points.push(one.points[i], one.points[i + 1], one.points[i + 2] + shift, one.points[i + 3], one.points[i + 4], one.points[i + 5]); piece.push(one.piece[i / 6]); }
  const pair = { points: Float32Array.from(points), piece: Uint8Array.from(piece), spacing: one.spacing };
  const twin = await backFrame({ points: pair.points, piece: pair.piece, pieces: 3, pulls: PULLS, seams: seamsOf(pair, PULLS), wall: WALL, spacing: pair.spacing, unit: 1, axis: 2 });
  const height = (side, u, v) => { const i = Math.round((u - twin.u0) / twin.g), j = Math.round((v - twin.v0) / twin.g); return side[i + twin.nu * j]; };
  assert.ok(Math.abs(height(twin.upper, 0, 0) - 70) < 1, `${height(twin.upper, 0, 0)}`);
  // 40 out from the axis, level with the gap: 27 from either ball, beyond a wall straight off them, and inside the backs: plaster.
  assert.ok(nearestForm(pair.points, 40, 0, 0) > WALL + 1);
  assert.ok(height(twin.upper, 40, 0) > 40 && height(twin.lower, 40, 0) < -40);
  const c = cellAt(twin, 40, 0, 0);
  assert.ok(twin.label[c] < 3 && twin.far[c] === 1);
});

test('the buttons: two a piece where its back faces the lift with room, hollows as wide and deep as set, on their own piece, never under the least wall', async () => {
  // (On a ball 60 across, the part of each back that faces the lift within 30 degrees has room for one hollow, with
  // the whole of the ball it is cut by on the piece's own back; on one 120 across, for two.)
  assert.deepEqual(buttonCounts(frame), [1, 1, 1]);
  assert.equal(frame.across, 20); assert.equal(frame.deepness, 5);
  const { m } = liftFrame(frame.axis);
  for (const [k, x, y, z, side] of frame.buttons) {
    const u = frame.e1[0] * x + frame.e1[1] * y + frame.e1[2] * z, v = frame.e2[0] * x + frame.e2[1] * y + frame.e2[2] * z, h = m[0] * x + m[1] * y + m[2] * z;
    const n = Math.round((u - frame.u0) / frame.g) + frame.nu * Math.round((v - frame.v0) / frame.g);
    // Cut into the plaster by its depth at its middle, the way its part of the mother mould lifts.
    const drawn = side > 0 ? frame.drawnUpper[n] : frame.drawnLower[n];
    assert.ok(Math.abs((h - drawn) * side - 5) < 1e-4, `button of piece ${k}: ${(h - drawn) * side} deep`);
    // On its own piece's plaster, and the plaster under it is at least 15 mm.
    const below = cellAt(frame, x - m[0] * side * 6, y - m[1] * side * 6, z - m[2] * side * 6);
    assert.equal(frame.label[below], k);
    assert.ok(nearestForm(surface.points, x - m[0] * side * 5, y - m[1] * side * 5, z - m[2] * side * 5) >= 15);
  }
  // Under the whole of each hollow, not only its middle: every node it is cut at keeps at least 15 mm of plaster.
  let cut = 0;
  for (let n = 0; n < frame.nu * frame.nv; n++) for (const [drawn, made] of [[frame.drawnUpper, frame.upper], [frame.drawnLower, frame.lower]]) {
    if (!(Math.abs(drawn[n] - made[n]) > 1e-6)) continue;
    cut++;
    const u = frame.u0 + (n % frame.nu) * frame.g, v = frame.v0 + Math.floor(n / frame.nu) * frame.g, h = drawn[n];
    const at = [0, 1, 2].map(a => frame.e1[a] * u + frame.e2[a] * v + m[a] * h);
    assert.ok(nearestForm(surface.points, ...at) >= 15, `${nearestForm(surface.points, ...at)} under a hollow`);
  }
  assert.ok(cut > 3 * frame.buttons.length, `${cut} nodes cut`);
  // Two of one piece stand well apart.
  const large = ball({ radius: 60, count: 12000 }), wider = await frameOf(large);
  assert.deepEqual(buttonCounts(wider), [2, 2, 2]);
  for (const k of [0, 1, 2]) {
    const two = wider.buttons.filter(([q]) => q === k);
    assert.ok(Math.hypot(two[0][1] - two[1][1], two[0][2] - two[1][2], two[0][3] - two[1][3]) >= 30);
  }
  // Sizes as set; a hollow deeper than a quarter of its width is made a quarter deep (its sides would stand too steep to lift out of).
  const wide = await frameOf(surface, PULLS, { buttons: { across: 30, deep: 4 } });
  assert.equal(wide.across, 30); assert.equal(wide.deepness, 4);
  const deep = await frameOf(surface, PULLS, { buttons: { across: 16, deep: 9 } });
  assert.equal(deep.deepness, 16 * BUTTON_DEEPEST);
  // (The page and the worker make the same sizes of what is asked: within their ranges, the depth a quarter at most.)
  assert.deepEqual(buttonSizes({ across: 16, deep: 9 }), { across: 16, deep: 4 });
  assert.deepEqual(buttonSizes({ across: 400, deep: -3 }), { across: 40, deep: 1 });
  assert.deepEqual(buttonSizes({ across: 'wide', deep: NaN }), { across: 20, deep: 5 }); assert.deepEqual(buttonSizes(undefined), { across: 20, deep: 5 });
  // In millimetres: a scene in centimetres has them a tenth as large.
  const metric = await backFrame({ points: surface.points.map(v => v / 10), piece: surface.piece, pieces: 3, pulls: PULLS, seams: undefined, wall: 2.5, spacing: surface.spacing / 10, unit: .1 });
  assert.ok(Math.abs(metric.across - 2) < 1e-9 && Math.abs(metric.deepness - .5) < 1e-9);
});

test('the check on the backs: pulls that come off meet nothing; a piece driven through its neighbour is a certain block by it; the backs only add', async () => {
  const clear = await checkBacks(frame, faces, surface.points, surface.piece, PULLS);
  assert.ok(clear.stopped.every(n => n === 0) && clear.touched.every(n => n === 0), JSON.stringify(clear));
  assert.equal(clear.unplaced, 0); assert.ok(clear.places.every(n => n > 5000));
  assert.equal(backsSaid(clear), '');
  // Piece 2 pulled across towards piece 1 (along +x, under the ball): its plaster passes into piece 1's.
  const across = [0, 0, 1, S, 0, -S, 1, 0, 0], met = await checkBacks(frame, faces, surface.points, surface.piece, across);
  assert.ok(met.stopped[2 * 3 + 1] >= 3, JSON.stringify(met.stopped));
  // (Near the parting with piece 1, whose seam leans over the bottom pieces, it passes into piece 1's plaster too.)
  assert.match(backsSaid(met), /piece 3, with its back, meets (piece 2|pieces 1 and 2) as it comes off/);
  const after = withBacks(removal(), met);
  assert.ok(after.blocks.some(([k, by]) => k === 2 && by === 1)); assert.equal(after.anyOrder, false); assert.deepEqual(after.order.slice(-1), [2]);
  assert.match(solidsSaid(after), /^Solid pieces with their backs: they come off in the order 1, 2, 3.*piece 3, with its back, meets (piece 2|pieces 1 and 2)/);
  // Only adds: a block the check found stays though the backs meet nothing, and the order is found again from the whole.
  const kept = withBacks(removal({ blocks: [[0, 2, .2]], order: [2, 0, 1], anyOrder: false }), clear);
  assert.deepEqual(kept.blocks, [[0, 2, .2]]); assert.ok(kept.order.indexOf(2) < kept.order.indexOf(0)); assert.equal(kept.anyOrder, false); assert.equal(kept.backs, clear);
  // Doubt the check had stays doubt.
  const doubted = withBacks(removal({ unresolved: [[1, 2, .1, WHY.few]], anyOrder: false, sure: true }), clear);
  assert.equal(doubted.anyOrder, false); assert.equal(doubted.unresolved.length, 1);
});

test('the backs against the cast: places the form stops are a certain block by the form; places it cannot settle are doubt, never clear', async () => {
  const asked = [], cast = code => (samples, pull) => { asked.push(pull); return new Uint8Array(samples.length / 3).fill(code); };
  const held = await checkBacks(frame, faces, surface.points, surface.piece, PULLS, cast(PULL.blocked));
  // (Only the backs and their faces beyond the wall are carried against the cast, each piece along its own pull.)
  assert.equal(asked.length, 3);
  assert.ok(held.held.every(n => n >= 3));
  const stopped = withBacks(removal(), held);
  for (const k of [0, 1, 2]) assert.ok(stopped.blocks.some(([q, by]) => q === k && by === -1));
  assert.equal(stopped.order, null); assert.equal(stopped.anyOrder, false);
  assert.match(backsSaid(held), /the form holds piece 1 by its back/);
  // Not settled: doubt by the form, and never "any order".
  const open = await checkBacks(frame, faces, surface.points, surface.piece, PULLS, cast(PULL.unresolved)), unsure = withBacks(removal(), open);
  assert.ok(open.open.every(n => n > 0)); assert.equal(unsure.blocks.length, 0);
  assert.ok(unsure.unresolved.some(([k, by, , why]) => k === 0 && by === -1 && why === WHY.block));
  assert.equal(unsure.anyOrder, false);
  assert.match(solidsSaid(unsure), /the form may hold piece 1 by its back/);
  // Clear: nothing added.
  const fine = withBacks(removal(), await checkBacks(frame, faces, surface.points, surface.piece, PULLS, cast(PULL.clear)));
  assert.equal(fine.anyOrder, true); assert.equal(fine.blocks.length, 0); assert.equal(fine.unresolved.length, 0);
});

test('a test place that begins well inside another piece\'s plaster is doubt, never clear', async () => {
  // A place of piece 2 standing deep in piece 3's plaster (where the plaster's sharing is only roughly known).
  let inside = -1;
  for (let c = 0; c < frame.label.length && inside < 0; c++) if (frame.label[c] === 2 && frame.deep[c]) inside = c;
  assert.ok(inside >= 0);
  const i = inside % frame.nu, j = Math.floor(inside / frame.nu) % frame.nv, k = Math.floor(inside / (frame.nu * frame.nv));
  const u = frame.u0 + i * frame.g, v = frame.v0 + j * frame.g, h = frame.z0 + k * frame.g, { e1, e2, m } = frame;
  const at = [0, 1, 2].map(a => e1[a] * u + e2[a] * v + m[a] * h), pull = [S, 0, -S];
  const stray = faces.map((face, q) => q !== 1 ? face : { ...face, places: Float32Array.from([...face.places, ...at, ...pull]) });
  const found = await checkBacks(frame, stray, surface.points, surface.piece, PULLS);
  // (Both ways round: carried along piece 2's pull, and seen from piece 3 as it comes off.)
  assert.equal(found.unplaced, 2);
  assert.equal(found.touched[1 * 3 + 2], 1); assert.equal(found.touched[2 * 3 + 1], 1);
  assert.ok(found.stopped.every(n => n === 0));
  const after = withBacks(removal(), found);
  assert.ok(after.unresolved.some(([q, by, , why]) => q === 1 && by === 2 && why === WHY.block));
  assert.ok(after.unresolved.some(([q, by, , why]) => q === 2 && by === 1 && why === WHY.block));
  assert.equal(after.anyOrder, false);
  assert.match(backsSaid(found), /piece 2, with its back, may touch piece 3 as it comes off/);
});

test('question 23 with the backs: plaster thinning to the seam beside a seam judged sound is the seam\'s wedge; beside one not sound, or far from a seam, it stays thin', () => {
  // The ball in two halves at its middle, pulled up and down: one seam, flat, judged sound all round.
  const halves = { ...surface, piece: Uint8Array.from(surface.piece, k => k === 0 ? 0 : 1) }, pulls = [0, 0, 1, 0, 0, -1], seams = seamsOf(halves, pulls);
  assert.ok(seams.why.some(why => why === SEAM.sound));
  const measure = () => {
    const height = new Float32Array(halves.piece.length).fill(WALL), ends = new Uint8Array(halves.piece.length), other = new Uint8Array(halves.piece.length).fill(255);
    // (A stand-in measure: every point within 12 of the seam ends thin against the other piece, 1 thick.)
    for (let i = 0; i < halves.piece.length; i++) if (Math.abs(halves.points[i * 6 + 2]) < 12) { height[i] = 1; ends[i] = WALL_END.shared; other[i] = 1 - halves.piece[i]; }
    return { height, ends, other };
  };
  const near = measure(), excused = excuseWedges(near, halves.points, halves.piece, seams, halves.spacing, WALL);
  assert.ok(excused > 0);
  for (let i = 0; i < halves.piece.length; i++) {
    if (near.ends[i] === 0) continue;
    const off = Math.abs(halves.points[i * 6 + 2]);
    // (Within a spacing and a little of the seam, 1 of plaster is the 30-degree wedge's; further, it is thin.)
    if (near.ends[i] === WALL_END.wedge) assert.ok(off < (1 + halves.spacing) / Math.tan(Math.PI / 6) + halves.spacing, `excused ${off} from the seam`);
    else assert.ok(off > 2 * halves.spacing, `thin ${off} from the seam`);
  }
  // A seam not judged sound vouches for nothing.
  const unsound = { ...seams, why: seams.why.map(() => SEAM.draft) }, far = measure();
  assert.equal(excuseWedges(far, halves.points, halves.piece, unsound, halves.spacing, WALL), 0);
  assert.ok(far.ends.every(end => end !== WALL_END.wedge));
});

test('as shells: three pieces given backs by `buildWalls` when asked, said in the line; stuck pieces get none; two pieces keep their blocks', async () => {
  const seams = seamsOf(surface, PULLS), colours = [[.2, .4, .6], [.6, .4, .2], [.4, .6, .2]];
  const input = { points: surface.points, piece: surface.piece, pieces: 3, spacing: surface.spacing, wall: WALL, least: 15, unit: 1, removal: removal(), seams, colours };
  const shells = await buildWalls(input);
  assert.equal(shells.backs, undefined); assert.equal(shells.removal, undefined);
  const backed = await buildWalls({ ...input, backs: { pulls: PULLS } });
  assert.deepEqual(backed.backs.buttons, [1, 1, 1]); assert.equal(backed.backs.lift, 2);
  assert.ok(backed.removal?.backs); assert.equal(input.removal.backs, undefined);
  assert.match(wallSaid(backed), /^Wall: backs for a mother mould in two parts lifting off front and back; buttons 20 mm across and 5 mm deep: one on pieces 1, 2 and 3; the pieces with their backs meet nothing as they come off; 25 mm all round/);
  let triangles = 0;
  for (const shell of backed.shells) { assert.equal(shell.positions.length, shell.triangles * 9); assert.equal(shell.colours.length, shell.triangles * 9); assert.ok(shell.positions.every(Number.isFinite)); triangles += shell.triangles; }
  // (Far fewer than a tile a point: the backs are divided by the plan, not by the check's points.)
  assert.ok(triangles < 2 * surface.piece.length, `${triangles}`);
  // Stuck: no order, so the backs are not checked, and no piece that stays is drawn.
  const stuck = await buildWalls({ ...input, removal: removal({ order: null, stuck: [1, 2], anyOrder: false, sure: false, blocks: [[1, 2, .5], [2, 1, .5]] }), backs: { pulls: PULLS } });
  assert.equal(stuck.removal, undefined); assert.equal(stuck.shells[1], null); assert.equal(stuck.shells[2], null);
  // Two pieces asked for backs: none (their blocks are asked for apart).
  const two = await buildWalls({ ...input, pieces: 2, piece: Uint8Array.from(surface.piece, k => Math.min(k, 1)), backs: { pulls: [0, 0, 1, 0, 0, -1] } });
  assert.equal(two.backs, undefined);
});

test('the seams the backs trust: only a seam judged sound all along, not flagged by the check; a seam\'s face past its own stretch only guesses, and what passes there is doubt, never a certain block', async () => {
  const seams = seamsOf(surface, PULLS), all = trustedSeams(seams);
  // (On the ball the two seams round the top are sound all along, and trusted; the one between the two lower pieces
  // is trusted only if it is too.)
  assert.ok(all.has(1) && all.has(2)); assert.ok([...all].every(key => [1, 2, 18].includes(key)));
  for (const key of all) for (let f = 0; f < seams.why.length; f++) if (seams.of[f * 2] * 16 + seams.of[f * 2 + 1] === key) assert.equal(seams.why[f], SEAM.sound);
  // One the check flagged (bent, not judged, a meeting or a crossing) is not; nor one with a single fin not sound.
  assert.ok(!trustedSeams(seams, [[0, 1, WHY.unjudged]]).has(1));
  const one = seams.of.findIndex((_, f) => f % 2 === 0 && seams.of[f] === 0 && seams.of[f + 1] === 2) / 2;
  const marred = { ...seams, why: seams.why.map((why, f) => f === one ? SEAM.twist : why) };
  assert.ok(!trustedSeams(marred).has(2) && trustedSeams(marred).has(1));
  assert.equal(trustedSeams(undefined).size, 0);
  // Where the three pieces meet (two places on the ball), the seams end: their faces only guess beyond.
  let guessed = 0;
  for (let c = 0; c < frame.guess.length; c++) if (frame.guess[c]) { guessed++; assert.ok(frame.label[c] < 3); }
  assert.ok(guessed > 0);
  // With every cell only guessed, a piece driven across its neighbour is doubt, not a certain block.
  const across = [0, 0, 1, S, 0, -S, 1, 0, 0], unsure = { ...frame, guess: new Uint8Array(frame.guess.length).fill(1) };
  const found = await checkBacks(unsure, faces, surface.points, surface.piece, across);
  assert.ok(found.stopped.every(n => n === 0), JSON.stringify(found.stopped)); assert.ok(found.touched[2 * 3 + 1] >= 3);
  const after = withBacks(removal(), found);
  assert.ok(!after.blocks.some(([k, by]) => k === 2 && by === 1)); assert.ok(after.unresolved.some(([k, by, , why]) => k === 2 && by === 1 && why === WHY.block));
});

test('a form too large for the plaster grid to hold the wall gets no backs: the shells, every one in doubt, and the line says why', async () => {
  // A ball 0.8 m across: a cell of the plan would be over a third of the wall.
  const huge = ball({ radius: 400, count: 9000 }), seams = seamsOf(huge, PULLS);
  const refused = await backFrame({ points: huge.points, piece: huge.piece, pieces: 3, pulls: PULLS, seams, wall: WALL, spacing: huge.spacing, unit: 1 });
  assert.equal(refused.made, false); assert.equal(refused.why, BACKS_NOT.size); assert.ok(refused.across > 800);
  const walls = await buildWalls({ points: huge.points, piece: huge.piece, pieces: 3, spacing: huge.spacing, wall: WALL, least: 15, unit: 1, removal: removal(), seams, colours: [[.2, .4, .6], [.6, .4, .2], [.4, .6, .2]], backs: { pulls: PULLS } });
  assert.equal(walls.backs.made, false); assert.equal(walls.removal, undefined);
  assert.ok(Array.from(walls.why).every(why => why & WALL_DOUBT.size));
  assert.match(wallSaid(walls), /^Wall: shells, not backs \(the form is too large, \d+ mm across with its backs, for them to be worked out to the full wall\); .*striped pale \(.*no backs at this size\)/);
});

test('a wide flat form, an empty piece and points that are no number: backs all the same, drafted and a wall off the form, and nothing breaks', async () => {
  // A slab 240 by 240 and 12 thick: its top piece 1, its underside piece 2, its edges piece 3; a fourth piece has no points.
  const out = [], piece = [], step = 4;
  for (let x = -120; x <= 120; x += step) for (let y = -120; y <= 120; y += step) { out.push(x, y, 6, 0, 0, 1, x, y, -6, 0, 0, -1); piece.push(0, 1); }
  for (let t = -120; t <= 120; t += step) for (const z of [-4, 0, 4]) for (const [x, y, nx, ny] of [[120, t, 1, 0], [-120, t, -1, 0], [t, 120, 0, 1], [t, -120, 0, -1]]) { out.push(x, y, z, nx, ny, 0); piece.push(2); }
  const slab = { points: Float32Array.from(out), piece: Uint8Array.from(piece), spacing: step };
  const pulls = [0, 0, 1, 0, 0, -1, 1, 0, 0, 0, 1, 0], wide = await backFrame({ points: slab.points, piece: slab.piece, pieces: 4, pulls, seams: undefined, wall: WALL, spacing: step, unit: 1 });
  assert.equal(wide.made, true); assert.equal(wide.axis, 2);
  const counts = buttonCounts(wide);
  assert.ok(counts[0] === 2 && counts[1] === 2, `${counts}`); assert.equal(counts[3], 0);
  const sides = await backFaces(wide, slab.piece);
  assert.equal(sides[3].triangles, 0);
  for (const face of sides) for (let t = 0; t < face.triangles; t++) {
    assert.ok(face.positions.subarray(t * 9, t * 9 + 9).every(Number.isFinite));
    if (!face.parting[t]) assert.ok(Math.abs(face.normals[t * 3 + 2]) >= Math.sin(BACK_DRAFT) - 1e-6);
  }
  // (Over the middle, the top a wall above the slab.)
  const middle = Math.round((0 - wide.u0) / wide.g) + wide.nu * Math.round((0 - wide.v0) / wide.g);
  assert.ok(Math.abs(wide.upper[middle] - 31) < 1, `${wide.upper[middle]}`);
  const found = await checkBacks(wide, sides, slab.points, slab.piece, pulls);
  for (let k = 0; k < 4; k++) for (const n of [k * 4 + 3, 3 * 4 + k]) assert.equal(found.stopped[n] + found.touched[n], 0);
  assert.equal(withBacks(removal({ order: [0, 1, 2, 3] }), found).order.length, 4);
  // Points that are no number are no part of the form: the ball's backs are made as before.
  const spoilt = surface.points.slice();
  for (const n of [0, 6 * 100 + 2, 6 * 2000 + 4, 6 * 5000]) spoilt[n] = NaN;
  const kept = await backFrame({ points: spoilt, piece: surface.piece, pieces: 3, pulls: PULLS, seams: seamsOf(surface, PULLS), wall: WALL, spacing: surface.spacing, unit: 1 });
  assert.equal(kept.made, true); assert.equal(kept.axis, frame.axis); assert.deepEqual(buttonCounts(kept), buttonCounts(frame));
  for (const face of await backFaces(kept, surface.piece)) assert.ok(face.positions.every(Number.isFinite));
});
