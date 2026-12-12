import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Where the seam faces between Matrix's pieces would stand, and whether each has its draft (src/matrix-seams.ts;
// docs/matrix-seams.md step 1, and section 7 of docs/matrix-design.md for the rule): the lean at one place, and
// the seams of whole surfaces of scattered points.
const { seamLean, seamSurface, findSeams, judgeWall, seamsAgainstForm, countSeams, seamCounts, seamsSaid, seamRibbons, layJoggle, joggleFlank, joggleFits, JOGGLE, JOGGLE_RUN_IN, SEAM, SEAM_DRAFT, LEAN_MOST, LINE_DOUBT, UNJUDGED, FIN } = await load('matrix-seams');

const degrees = radians => radians * 180 / Math.PI;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Whether the lean is one the rule allows: the seam's normal square to the line and from B into A, the face rising out of the form. */
function sound(found, t, out, across) {
  assert.ok(Math.abs(dot(found.n, t)) < 1e-9, 'the seam holds the parting line');
  assert.ok(Math.abs(dot(found.r, t)) < 1e-9 && Math.abs(dot(found.r, found.n)) < 1e-9, 'the face rises square to the line and to its own normal');
  assert.ok(dot(found.n, across) > 0, 'the normal points from B into A');
  assert.ok(dot(found.r, out) >= Math.cos(LEAN_MOST) - 1e-9, 'the face rises out of the form');
}

test('opposite pulls, the parting line square to them (two blocks): the seam is square to both pulls, with the whole margin', () => {
  // On a dome's equator: the form faces +x, piece A (pulled up) is above, the line runs along y.
  const t = [0, 1, 0], out = [1, 0, 0], across = [0, 0, 1], found = seamLean(t, out, across, [0, 0, 1], [0, 0, -1]);
  sound(found, t, out, across);
  assert.ok(Math.abs(found.margin - (1 - SEAM_DRAFT)) < 1e-9, `margin ${found.margin}`);
  assert.ok(dot(found.n, [0, 0, 1]) > 1 - 1e-9, 'its normal is the pull itself');
  assert.ok(dot(found.r, out) > 1 - 1e-9, 'a flat land, straight off the form');
  assert.ok(Math.abs(found.lean) < 1e-9);
});

test('pulls a quarter turn apart, the line square to both: the seam leans 45 degrees from each', () => {
  // A flat top (facing up), A to the -x side pulled up, B to the +x side pulled along +x.
  const t = [0, -1, 0], out = [0, 0, 1], across = [-1, 0, 0], a = [0, 0, 1], b = [1, 0, 0], found = seamLean(t, out, across, a, b);
  sound(found, t, out, across);
  assert.ok(Math.abs(degrees(Math.asin(dot(found.n, a))) - 45) < 1e-6 && Math.abs(degrees(Math.asin(-dot(found.n, b))) - 45) < 1e-6, JSON.stringify(found));
  assert.ok(Math.abs(found.margin - (Math.SQRT1_2 - SEAM_DRAFT)) < 1e-9);
  // The face leans over B, the piece that slides out from under it.
  assert.ok(dot(found.r, b) > .7 && Math.abs(degrees(found.lean) - 45) < 1e-6);
  // The same on a ball, where the border lies halfway between the pulls: the face stands straight off the form.
  const ball = seamLean([0, 1, 0], unit([1, 0, 1]), unit([-1, 0, 1]), a, b);
  assert.ok(Math.abs(ball.margin - (Math.SQRT1_2 - SEAM_DRAFT)) < 1e-9 && Math.abs(ball.lean) < 1e-9);
});

test('nearly parallel pulls: the margin is about half the angle between them, so under 10 degrees apart they are flagged', () => {
  const t = [0, 1, 0], out = [0, 0, 1], across = [-1, 0, 0];
  const pulls = apart => [[-Math.sin(apart / 2), 0, Math.cos(apart / 2)], [Math.sin(apart / 2), 0, Math.cos(apart / 2)]];
  for (const apart of [2, 6, 9.5]) {
    const [a, b] = pulls(apart * Math.PI / 180), found = seamLean(t, out, across, a, b);
    assert.ok(found.margin < 0, `${apart} degrees apart: margin ${found.margin}`);
    assert.ok(Math.abs(found.margin - (Math.sin(apart / 2 * Math.PI / 180) - SEAM_DRAFT)) < 1e-9);
  }
  for (const apart of [10.5, 20, 60]) {
    const [a, b] = pulls(apart * Math.PI / 180), found = seamLean(t, out, across, a, b);
    sound(found, t, out, across);
    assert.ok(found.margin > 0, `${apart} degrees apart: margin ${found.margin}`);
  }
  // The very same pull for both: nothing parts them.
  assert.ok(seamLean(t, out, across, [0, 0, 1], [0, 0, 1]).margin < 0);
});

test('a parting line running along a pull is flagged, whatever the other pull; and one climbing past 85 degrees between two blocks', () => {
  const out = [1, 0, 0], a = [0, 0, 1];
  // Along A's pull: no seam that holds the line gives A any draft.
  for (const b of [[0, 0, -1], [0, 1, 0], [0, -1, 0], unit([1, 1, -1])]) {
    const found = seamLean([0, 0, 1], out, [0, 1, 0], a, b);
    assert.ok(found.margin <= -SEAM_DRAFT + 1e-9, `margin ${found.margin}`);
  }
  // Two blocks, the line climbing: the margin is the cosine of the climb, less the draft.
  for (const climb of [0, 40, 80, 84, 86, 89]) {
    const c = climb * Math.PI / 180, t = [0, Math.cos(c), Math.sin(c)], across = cross(t, out).map(v => -v), found = seamLean(t, out, across, a, [0, 0, -1]);
    assert.ok(dot(across, a) > -1e-9);
    assert.ok(Math.abs(found.margin - (Math.cos(c) - SEAM_DRAFT)) < 1e-9, `climb ${climb}: margin ${found.margin}`);
    assert.equal(found.margin < 0, climb > 85, `climb ${climb}`);
  }
});

test('the lean never lays the seam along the surface, and never passes a seam whose normal would point from A into B', () => {
  // Both pieces best served by a seam lying on the form itself: the lean stops at its limit, and gives what is left there.
  const t = [0, 1, 0], out = [0, 0, 1], across = [-1, 0, 0];
  const found = seamLean(t, out, across, unit([-.05, 0, 1]), unit([.05, 0, -1]));
  sound(found, t, out, across);
  assert.ok(Math.abs(Math.abs(found.lean) - LEAN_MOST) < 1e-9);
  assert.ok(found.margin < 1 - SEAM_DRAFT - .1);
  // Pulls that only a normal from A into B would serve: flagged.
  assert.ok(seamLean(t, out, across, [1, 0, 0], [-1, 0, 0]).margin < 0);
  // Nothing to say which way is across: no draft claimed.
  assert.ok(seamLean(t, out, [0, 1, 0], [0, 0, 1], [0, 0, -1]).margin < 0);
});

// A ball of scattered points (spread on a spiral, as thickly as the check's own: three spacings squared of surface
// to a point), each with its outward normal.
function ball(radius, spacing) {
  const count = Math.round(4 * Math.PI * radius * radius / (3 * spacing * spacing)), points = new Float32Array(count * 6), golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const z = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - z * z), n = [r * Math.cos(i * golden), r * Math.sin(i * golden), z];
    points.set([n[0] * radius, n[1] * radius, n[2] * radius, ...n], i * 6);
  }
  return points;
}
const finsOf = seams => Array.from({ length: seams.fins.length / FIN }, (_, n) => ({ at: [...seams.fins.subarray(n * FIN, n * FIN + 3)], t: [...seams.fins.subarray(n * FIN + 3, n * FIN + 6)],
  r: [...seams.fins.subarray(n * FIN + 6, n * FIN + 9)], margin: seams.fins[n * FIN + 9], pair: [seams.of[n * 2], seams.of[n * 2 + 1]] }));

test('a ball in two blocks: one seam round the equator, a flat land with draft all the way, and the same answer every time', () => {
  const points = ball(50, 1), surface = seamSurface(points, 1), piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6 + 2] >= 0 ? 0 : 1);
  const pulls = [0, 0, 1, 0, 0, -1], seams = findSeams(surface, piece, pulls), fins = finsOf(seams);
  assert.deepEqual(seamCounts(seams), { seams: 1, stretches: 0, unjudged: 0, short: 0 });
  assert.equal(seamsSaid(seamCounts(seams)), '1 seam, all with draft');
  assert.deepEqual(seams.pairs.map(pair => pair.slice(0, 2)), [[0, 1]]);
  assert.equal(seams.pairs[0][2], fins.length);
  // Fins all the way round: no gap wider than a few spacings.
  assert.ok(fins.length > 314 / 6 && fins.length < 314, `${fins.length} fins`);
  const angles = fins.map(fin => Math.atan2(fin.at[1], fin.at[0])).sort((p, q) => p - q);
  const widest = Math.max(...angles.map((angle, n) => n ? angle - angles[n - 1] : angle + 2 * Math.PI - angles.at(-1))) * 50;
  assert.ok(widest < 8, `widest gap ${widest}`);
  for (const fin of fins) {
    assert.ok(Math.abs(fin.at[2]) < 1 && Math.abs(Math.hypot(...fin.at) - 50) < .5, `at ${fin.at}`);
    // The line runs round the equator; the face rises about level, away from the middle; plenty of draft.
    assert.ok(Math.abs(fin.t[2]) < .35, `t ${fin.t}`);
    assert.ok(dot(fin.r, unit([fin.at[0], fin.at[1], 0])) > .9, `r ${fin.r}`);
    assert.ok(fin.margin > .8, `margin ${fin.margin}`);
  }
  // Deterministic: the same bytes from a second surface of the same points.
  const again = findSeams(seamSurface(points, 1), piece, pulls);
  assert.deepEqual([...again.fins], [...seams.fins]); assert.deepEqual([...again.of], [...seams.of]); assert.deepEqual(again.pairs, seams.pairs);
});

test('a ball in three pieces: three seams; a pair of pulls 6 degrees apart is flagged along its whole border as one stretch, the others have their draft', () => {
  const points = ball(50, 1), surface = seamSurface(points, 1);
  // Below the equator: piece 2, pulled down. Above: pieces 0 and 1 to either side of x = 0, their pulls `apart` degrees from each other.
  const piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6 + 2] < 0 ? 2 : points[i * 6] < 0 ? 0 : 1);
  const pulls = apart => { const half = apart * Math.PI / 360; return [-Math.sin(half), 0, Math.cos(half), Math.sin(half), 0, Math.cos(half), 0, 0, -1]; };
  const seams = findSeams(surface, piece, pulls(6)), fins = finsOf(seams);
  assert.deepEqual(seams.pairs.map(pair => [pair[0], pair[1], pair[3]]), [[0, 1, 1], [0, 2, 0], [1, 2, 0]]);
  assert.deepEqual(seamCounts(seams), { seams: 3, stretches: 1, unjudged: 0, short: 0 });
  assert.equal(seamsSaid(seamCounts(seams)), '3 seams, 1 stretch without draft');
  for (const fin of fins) assert.equal(fin.margin < 0, fin.pair[0] === 0 && fin.pair[1] === 1, JSON.stringify(fin));
  // Each piece's own seams: piece 2 has two, both sound; piece 0 has two, one of them the flagged one.
  assert.deepEqual(seamCounts(seams, 2), { seams: 2, stretches: 0, unjudged: 0, short: 0 });
  assert.deepEqual(seamCounts(seams, 0), { seams: 2, stretches: 1, unjudged: 0, short: 0 });
  assert.equal(seamsSaid({ seams: 4, stretches: 2 }), '4 seams, 2 stretches without draft');
  // With the pulls 40 degrees apart the same border has its draft.
  assert.deepEqual(seamCounts(findSeams(surface, piece, pulls(40))), { seams: 3, stretches: 0, unjudged: 0, short: 0 });
});

test('a border that runs along a pull is flagged there, in separate stretches, and has its draft where it runs across', () => {
  // Parted by the plane x = 0, so the border is a great circle through both poles. Piece 0 (the +x side) is pulled
  // along x; piece 1 along z: where the border crosses the equator it runs along piece 1's pull, and no seam that
  // holds the line gives piece 1 any draft. Towards the poles it runs square to both pulls.
  const points = ball(50, 1), surface = seamSurface(points, 1), piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6] >= 0 ? 0 : 1);
  const seams = findSeams(surface, piece, [1, 0, 0, 0, 0, 1]), fins = finsOf(seams);
  for (const fin of fins) {
    if (Math.abs(fin.at[2]) < 2) assert.ok(fin.margin < 0, `at the equator: ${JSON.stringify(fin)}`);
    if (Math.abs(fin.at[2]) > 25) assert.ok(fin.margin > 0, `towards a pole: ${JSON.stringify(fin)}`);
  }
  // Two stretches: one at each crossing of the equator.
  assert.deepEqual(seamCounts(seams), { seams: 1, stretches: 2, unjudged: 0, short: 0 });
  // Parted by the same plane and pulled along x, one block each way: draft everywhere.
  assert.deepEqual(seamCounts(findSeams(surface, piece, [1, 0, 0, -1, 0, 0])), { seams: 1, stretches: 0, unjudged: 0, short: 0 });
});

test('pieces that only touch at a corner have no seam; a thin wall parts nothing; one piece has none at all', () => {
  const points = ball(50, 1), surface = seamSurface(points, 1), count = points.length / 6;
  assert.deepEqual(findSeams(surface, new Uint8Array(count), [0, 0, 1]).pairs, []);
  assert.equal(seamsSaid({ seams: 0, stretches: 0 }), 'no seams');
  // Four quarters about the z axis: 0 at (+,+), 1 at (-,+), 2 at (-,-), 3 at (+,-). 0 and 2 meet only at the two poles, as do 1 and 3.
  const quarter = Uint8Array.from({ length: count }, (_, i) => (points[i * 6] >= 0 ? 0 : 1) ^ (points[i * 6 + 1] >= 0 ? 0 : 3));
  const seams = findSeams(surface, quarter, [[1, 1], [-1, 1], [-1, -1], [1, -1]].flatMap(at => [at[0] * Math.SQRT1_2, at[1] * Math.SQRT1_2, 0]));
  assert.deepEqual(seams.pairs.map(pair => `${pair[0]}${pair[1]}`), ['01', '03', '12', '23']);
  for (let n = 0; n < seams.of.length; n += 2) assert.ok(!(seams.of[n] === 0 && seams.of[n + 1] === 2) && !(seams.of[n] === 1 && seams.of[n + 1] === 3));
  // Two sheets back to back, half a spacing apart, of different pieces: no border between them.
  const sheets = [];
  for (let x = 0; x < 20; x++) for (let y = 0; y < 20; y++) sheets.push(x, y, 0, 0, 0, 1, x + .5, y + .5, -.5, 0, 0, -1);
  const thin = new Float32Array(sheets), sides = Uint8Array.from({ length: thin.length / 6 }, (_, i) => i % 2);
  assert.deepEqual(findSeams(seamSurface(thin, 1), sides, [0, 0, 1, 0, 0, -1]).pairs, []);
});

test('the ribbons: a face from each fin to the next along its seam, from the form out to the wall, slate with draft and red without; one piece alone shows only its own', () => {
  const points = ball(50, 1), surface = seamSurface(points, 1), half = 6 * Math.PI / 360;
  const piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6 + 2] < 0 ? 2 : points[i * 6] < 0 ? 0 : 1);
  const seams = findSeams(surface, piece, [-Math.sin(half), 0, Math.cos(half), Math.sin(half), 0, Math.cos(half), 0, 0, -1]);
  const total = seams.fins.length / FIN;
  // Each fin's next is another fin of the same seam, onward along its line and near; nearly every fin has one
  // (a seam ends where three pieces meet: here six ends).
  let ends = 0;
  for (let n = 0; n < total; n++) {
    const m = seams.next[n];
    if (m < 0) { ends++; continue; }
    assert.ok(m !== n && seams.of[m * 2] === seams.of[n * 2] && seams.of[m * 2 + 1] === seams.of[n * 2 + 1]);
    const step = [0, 1, 2].map(k => seams.fins[m * FIN + k] - seams.fins[n * FIN + k]);
    assert.ok(Math.hypot(...step) <= 8 && dot(step, seams.fins.subarray(n * FIN + 3, n * FIN + 6)) > 0, `step ${step}`);
  }
  assert.ok(ends <= 8, `${ends} fins without a next`);
  const slate = [.1, .2, .3], red = [1, 0, 0], all = seamRibbons(seams, 25, .5, -1, slate, red);
  assert.equal(all.faces, total - ends); assert.equal(all.positions.length, all.faces * 18); assert.equal(all.colours.length, all.faces * 18);
  let reds = 0;
  for (let n = 0; n < all.faces; n++) {
    const corners = Array.from({ length: 6 }, (_, c) => [...all.positions.subarray(n * 18 + c * 3, n * 18 + c * 3 + 3)]), radii = corners.map(corner => Math.hypot(...corner));
    // Two corners on the form, at a fin and its next; the far ones 25 out, along each fin's own rise, outside the ball.
    assert.ok(Math.abs(radii[0] - 50) < .6 && Math.abs(radii[1] - 50) < .6, `${radii}`);
    assert.ok(Math.abs(Math.hypot(...corners[2].map((v, k) => v - corners[1][k])) - 25) < 1e-3 && Math.abs(Math.hypot(...corners[5].map((v, k) => v - corners[0][k])) - 25) < 1e-3);
    assert.ok(radii[2] > 55 && radii[5] > 55, `the far corners are outside the ball: ${radii}`);
    assert.deepEqual(corners[3], corners[0]); assert.deepEqual(corners[4], corners[2]);
    for (let c = 0; c < 6; c++) { const colour = [...all.colours.subarray(n * 18 + c * 3, n * 18 + c * 3 + 3)].map(v => Math.round(v * 10) / 10); assert.ok(String(colour) === String(red) || String(colour) === String(slate)); if (colour[0] === 1) reds++; }
  }
  assert.ok(reds > 0);
  // Piece 2 alone: its two seams, none red. Piece 1: the flagged one and its seam with 2. A piece that has none: nothing.
  const two = seamRibbons(seams, 25, .5, 2, slate, red);
  assert.ok(two.faces > 0 && two.faces < all.faces);
  assert.ok(!Array.from({ length: two.faces * 6 }, (_, c) => two.colours[c * 3]).some(value => value > .5));
  const one = seamRibbons(seams, 25, .5, 1, slate, red);
  assert.ok(one.faces > 0 && Array.from({ length: one.faces * 6 }, (_, c) => one.colours[c * 3]).some(value => value > .5));
  assert.equal(seamRibbons(seams, 25, .5, 7, slate, red).faces, 0);
  // A fin with none before or after it stands as a face of its own, half a spacing to either side.
  const alone = seamRibbons({ fins: Float32Array.of(1, 2, 3, 1, 0, 0, 0, 0, 1, .5), of: Uint8Array.of(0, 1), next: Int32Array.of(-1), pairs: [[0, 1, 1, 0]] }, 25, .5);
  assert.deepEqual([...alone.positions], [.5, 2, 3, 1.5, 2, 3, 1.5, 2, 28, .5, 2, 3, 1.5, 2, 28, .5, 2, 28]);
});

// The must-not: a seam shown with draft that has none. The border's direction is fitted to scattered points, and is
// only so good; every fin is judged with its line turned by what the fit may be out as well (LINE_DOUBT), and a
// fin whose line cannot be fitted is not judged at all. So doubt shows red.
/** A random number source that gives the same numbers every time. */
function random(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }
/** A flat face (facing +z), `w` by `h`: points on a lattice as thick as the check's, each shaken by up to `shake` of the lattice's step. */
function face(w, h, shake, seed = 7) {
  const step = Math.sqrt(3), next = random(seed), points = [];
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) points.push(x + (next() - .5) * shake * step, y + (next() - .5) * shake * step, 0, 0, 0, 1);
  return new Float32Array(points);
}
/** The face parted by a straight border through its middle that climbs `climb` degrees from square to the pulls
 * (opposite, along y): the seams, the border's true direction and the true margin of every place along it. */
function climbing(points, climb) {
  const c = climb * Math.PI / 180, t = [Math.cos(c), Math.sin(c), 0], side = [-t[1], t[0], 0];
  const piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => (points[i * 6] - 40) * side[0] + (points[i * 6 + 1] - 100) * side[1] >= 0 ? 0 : 1);
  return { seams: findSeams(seamSurface(points, 1), piece, [0, 1, 0, 0, -1, 0]), t, truth: seamLean(t, [0, 0, 1], side, [0, 1, 0], [0, -1, 0]).margin };
}

test('a straight border that climbs 86, 87, 88 or 89 degrees between two blocks has no draft, and is red at every fin: on a lattice, on shaken points, whatever the scatter', () => {
  for (const shake of [0, .3, .6, 1]) for (const climb of [86, 87, 88, 89]) {
    const { seams, truth } = climbing(face(80, 200, shake), climb), fins = finsOf(seams);
    assert.ok(truth < 0 && fins.length > 30, `shake ${shake}, climb ${climb}: true margin ${truth}, ${fins.length} fins`);
    assert.deepEqual(fins.filter(fin => fin.margin >= 0).map(fin => fin.at), [], `shake ${shake}, climb ${climb}: slate fins`);
    assert.ok(seamCounts(seams).stretches >= 1);
  }
});

test('a straight border comfortably inside the limit keeps its draft at every fin whose line could be fitted; within the doubt of the limit it may show red, never the other way', () => {
  for (const shake of [0, .3, .6]) {
    // Square to the pulls, and climbing 30, 50 and 70 degrees: draft everywhere but where the line could not be fitted (an end of the border, a gap in the points).
    for (const climb of [0, 30, 50, 70]) {
      const fins = finsOf(climbing(face(80, 200, shake), climb).seams), red = fins.filter(fin => fin.margin < 0);
      assert.ok(fins.length > 15, `${fins.length} fins`);
      for (const fin of red) assert.equal(fin.margin, UNJUDGED, `shake ${shake}, climb ${climb}: a judged fin is red: ${JSON.stringify(fin)}`);
      assert.ok(red.length <= fins.length * .15, `shake ${shake}, climb ${climb}: ${red.length} of ${fins.length} not judged`);
    }
  }
  // (The doubt: the limit is a climb of 85 degrees; with nine degrees of doubt a border climbing 77 or more may show red.)
  assert.ok(Math.abs(LINE_DOUBT * 180 / Math.PI - 9) < 1e-9);
});

test('the fitted line: on flat faces and on a ball, straight borders and round ones, the direction of every fitted fin is within the doubt it is judged with', () => {
  const errors = [];
  const off = (found, truly) => Math.acos(Math.min(1, Math.abs(dot(found, truly)))) * 180 / Math.PI;
  for (const shake of [0, .3, .6, 1]) for (const climb of [0, 13, 37, 60, 80, 84, 86, 88, 89]) {
    const { seams, t } = climbing(face(80, 200, shake), climb);
    for (const fin of finsOf(seams)) if (fin.margin !== UNJUDGED) errors.push(off(fin.t, t));
  }
  // Caps of a ball: the border a circle of 9 to 45 spacings' radius about the top; its line runs round it.
  const points = ball(50, 1), surface = seamSurface(points, 1);
  for (const radius of [9, 13, 20, 30, 45]) {
    const piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => Math.hypot(points[i * 6], points[i * 6 + 1]) < radius && points[i * 6 + 2] > 0 ? 0 : 1);
    const seams = findSeams(surface, piece, [0, 0, 1, 0, 0, -1]), fins = finsOf(seams);
    // (A cap pulled up off the ball: draft all round, at every fin that could be fitted, and most can.)
    for (const fin of fins) { if (fin.margin === UNJUDGED) continue; errors.push(off(fin.t, unit([-fin.at[1], fin.at[0], 0]))); assert.ok(fin.margin > 0, `cap ${radius}: ${JSON.stringify(fin)}`); }
    assert.ok(fins.filter(fin => fin.margin === UNJUDGED).length <= fins.length * .1, `cap ${radius}`);
  }
  // A circle too tight for the points to tell its line (4 spacings' radius, some eight fins): not judged, so red.
  const tight = findSeams(surface, Uint8Array.from({ length: points.length / 6 }, (_, i) => Math.hypot(points[i * 6], points[i * 6 + 1]) < 4 && points[i * 6 + 2] > 0 ? 0 : 1), [0, 0, 1, 0, 0, -1]);
  assert.ok(tight.fins.length > 0 && finsOf(tight).every(fin => fin.margin === UNJUDGED));
  errors.sort((p, q) => p - q);
  const at = share => errors[Math.min(errors.length - 1, Math.floor(errors.length * share))];
  assert.ok(errors.length > 2000, `${errors.length} fins`);
  if (process.env.SEAM_FIT) console.log(`fitted line: ${errors.length} fins, median ${at(.5).toFixed(2)}, 95% ${at(.95).toFixed(2)}, 99% ${at(.99).toFixed(2)}, worst ${errors.at(-1).toFixed(2)} degrees`);
  // Measured when this was written: median 0.6 degrees, 95 in 100 within 2.4, 99 in 100 within 4.1, the worst 8.6
  // (on the unshaken lattice). Judged with 9. (SEAM_FIT=1 prints them.)
  assert.ok(at(.5) < 1 && at(.95) < 3, `median ${at(.5)}, 95% ${at(.95)}`);
  assert.ok(errors.at(-1) <= LINE_DOUBT * 180 / Math.PI, `worst ${errors.at(-1)}`);
});

test('a border on a ball that runs along a pull: every fin that truly has no draft is red, all the way round, and well clear of there the seam is slate', () => {
  // As above: parted by the plane x = 0; piece 0 (the +x side) pulled along x, piece 1 along z. At a place on the
  // border at height z the line runs (0, -z, y) / 50: its true margin is worked out from that, place by place.
  const points = ball(50, 1), surface = seamSurface(points, 1), piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6] >= 0 ? 0 : 1);
  const fins = finsOf(findSeams(surface, piece, [1, 0, 0, 0, 0, 1]));
  let failing = 0, sound = 0;
  for (const fin of fins) {
    const out = unit([0, fin.at[1], fin.at[2]]), truth = seamLean([0, -out[2], out[1]], out, [1, 0, 0], [1, 0, 0], [0, 0, 1]).margin;
    if (truth < 0) { failing++; assert.ok(fin.margin < 0, `no draft in truth (${truth}) but slate: ${JSON.stringify(fin)}`); }
    // (Comfortably sound: the line there more than twice the doubt from the limit.)
    if (Math.abs(fin.at[2]) > 25) { sound++; assert.ok(fin.margin > 0, JSON.stringify(fin)); }
  }
  assert.ok(failing >= 4 && sound > 50, `${failing} failing, ${sound} sound`);
  // And every tilt of a great-circle border between two blocks pulled along z: no failing fin is ever slate.
  for (const tilt of [80, 84, 86, 88, 90]) {
    const c = tilt * Math.PI / 180, m = [Math.sin(c), 0, Math.cos(c)];
    const halves = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6] * m[0] + points[i * 6 + 2] * m[2] >= 0 ? 0 : 1);
    let red = 0;
    for (const fin of finsOf(findSeams(surface, halves, [0, 0, 1, 0, 0, -1]))) {
      const p = unit(fin.at), along = dot(p, m), out = unit(p.map((v, k) => v - along * m[k])), t = cross(m, out);
      if (seamLean(t, out, m, [0, 0, 1], [0, 0, -1]).margin < 0) { red++; assert.ok(fin.margin < 0, `tilt ${tilt}: ${JSON.stringify(fin)}`); }
    }
    if (tilt >= 86) assert.ok(red >= 3, `tilt ${tilt}: ${red} failing fins`);
  }
});

test('a border along a keen edge is found: two faces meeting at 60 degrees, one piece each, the same pull for both: one seam, red all along; and at 80 and 100 degrees', () => {
  for (const angle of [60, 80, 100]) {
    const half = angle / 2 * Math.PI / 180, step = Math.sqrt(3), next = random(11), points = [], piece = [];
    for (let y = 0; y < 100; y += step) for (let d = .5; d < 30; d += step) for (const side of [1, -1]) {
      points.push(side * d * Math.sin(half) + (next() - .5) * .3, y + (next() - .5) * .5, -d * Math.cos(half), side * Math.cos(half), 0, Math.sin(half));
      piece.push(side > 0 ? 0 : 1);
    }
    const seams = findSeams(seamSurface(new Float32Array(points), 1), Uint8Array.from(piece), [0, 0, 1, 0, 0, 1]), fins = finsOf(seams);
    assert.equal(seams.pairs.length, 1, `edge of ${angle} degrees: ${seamsSaid(seamCounts(seams))}`);
    assert.ok(fins.length > 15 && fins.every(fin => fin.margin < 0), `edge of ${angle} degrees: ${fins.length} fins`);
    assert.match(seamsSaid(seamCounts(seams)), /^1 seam, \d+ stretch(es)? without draft$/);
  }
});

test('a border too short to judge is counted and said, never passed over: an island of a point or two is not "no seams", and its neighbours\' seams are not "all with draft"', () => {
  const points = face(60, 60, .3), surface = seamSurface(points, 1), count = points.length / 6;
  // One point of piece 0 in a face of piece 1.
  let middle = 0;
  for (let i = 0; i < count; i++) if (Math.hypot(points[i * 6] - 30, points[i * 6 + 1] - 30) < Math.hypot(points[middle * 6] - 30, points[middle * 6 + 1] - 30)) middle = i;
  const island = findSeams(surface, Uint8Array.from({ length: count }, (_, i) => i === middle ? 0 : 1), [0, 0, 1, 0, 0, 1]);
  assert.deepEqual(island.pairs, []); assert.deepEqual(island.short, [[0, 1]]); assert.equal(island.fins.length, 0);
  assert.deepEqual(seamCounts(island), { seams: 0, stretches: 0, unjudged: 0, short: 1 });
  assert.equal(seamsSaid(seamCounts(island)), 'no seams judged, 1 short border not judged');
  // The same island (now piece 2) beside a long sound border between pieces 0 and 1.
  const three = findSeams(surface, Uint8Array.from({ length: count }, (_, i) => i === middle ? 2 : points[i * 6 + 1] > 45 ? 0 : 1), [0, 1, 0, 0, -1, 0, 0, 0, 1]);
  assert.deepEqual(three.pairs.map(pair => pair.slice(0, 2)), [[0, 1]]); assert.deepEqual(three.short, [[1, 2]]);
  assert.equal(seamsSaid(seamCounts(three)), '1 seam, no stretch found without draft, 1 short border not judged');
  // Of one piece: piece 0 has its seam and no short border; piece 2 only the short one.
  assert.equal(seamsSaid(seamCounts(three, 0), true), '1 seam round it, all with draft');
  assert.equal(seamsSaid(seamCounts(three, 2), true), 'no seams judged round it, 1 short border not judged');
  // The words, for every case.
  assert.equal(seamsSaid({ seams: 3, stretches: 2, short: 2 }), '3 seams, 2 stretches without draft, 2 short borders not judged');
  assert.equal(seamsSaid({ seams: 3, stretches: 0, short: 0 }), '3 seams, all with draft');
  assert.equal(seamsSaid({ seams: 3, stretches: 0, unjudged: 1 }), '3 seams, no stretch found without draft, 1 stretch not judged');
  assert.equal(seamsSaid({ seams: 2, stretches: 1, unjudged: 2, short: 1 }, true), '2 seams round it, 1 stretch without draft, 2 stretches not judged, 1 short border not judged');
  assert.equal(seamsSaid({ seams: 3, stretches: 0 }), '3 seams, all with draft');
  assert.equal(seamsSaid({ seams: 0, stretches: 0, short: 0 }, true), 'no seams round it');
});

test('two borders of the same two pieces on either face of a thin part keep to their own face: no fin\'s line is fitted across the part, and no ribbon runs through it', () => {
  // A plate 1.5 thick: its top faces up, its underside down; each face parted along x = 20, the same two pieces.
  const top = face(40, 60, .3), count = top.length / 6, points = new Float32Array(count * 12);
  points.set(top);
  for (let i = 0; i < count; i++) points.set([top[i * 6] + .4, top[i * 6 + 1] + .4, -1.5, 0, 0, -1], (count + i) * 6);
  const piece = Uint8Array.from({ length: count * 2 }, (_, i) => points[i * 6] < 20 ? 0 : 1);
  const seams = findSeams(seamSurface(points, 1), piece, [-1, 0, 0, 1, 0, 0]), fins = finsOf(seams);
  assert.ok(fins.length > 20);
  fins.forEach((fin, n) => {
    // Each fin on one face or the other, rising off its own face; its next on the same face.
    assert.ok(fin.at[2] === 0 || Math.abs(fin.at[2] + 1.5) < 1e-6, `at ${fin.at}`);
    assert.ok(fin.r[2] * (fin.at[2] === 0 ? 1 : -1) > .4, `rises ${fin.r}`);
    if (seams.next[n] >= 0) assert.equal(fins[seams.next[n]].at[2], fin.at[2]);
    // The line runs along y on both faces, and the seam has its draft (but at the ends, where it is not judged).
    if (fin.margin !== UNJUDGED) { assert.ok(Math.abs(fin.t[1]) > .97, `t ${fin.t}`); assert.ok(fin.margin > 0); }
  });
});

// Out along the wall (docs/matrix-design.md section 7, "Curved parting lines"): a seam is judged along its whole
// ribbon, from the parting line out to the plaster wall, not only where it leaves the form.
/** Seams made by hand: fins `[at, t, r, margin]` of pieces 0 and 1, each linked to the next. */
function handed(fins) {
  const total = fins.length, seams = { fins: Float32Array.from(fins.flatMap(fin => [...fin[0], ...fin[1], ...fin[2], fin[3]])), of: Uint8Array.from({ length: total * 2 }, (_, n) => n % 2),
    why: new Uint8Array(total), next: Int32Array.from({ length: total }, (_, n) => n + 1 < total ? n + 1 : -1), pairs: [], short: [] };
  countSeams(seams, 2);
  return seams;
}

test('a curved parting line whose seam leans into the hollow of the curve: every fin has its draft at the form, but the risers close and cross within the wall, and the stretch is red', () => {
  // A quarter of a circle of 24 mm radius on a flat face; piece 0 inside it. The seam leans 50 degrees in over
  // piece 0, towards the circle's middle: the risers of neighbouring fins converge, and have closed to a quarter
  // of their distance 23.5 mm out (they would meet at 31).
  const lean = 50 * Math.PI / 180, arc = [], straight = [];
  for (let k = 0; k <= 16; k++) {
    // (From the far end of the arc back: each fin's next lies onward along its line.)
    const phi = (16 - k) * Math.PI / 32, inward = [-Math.cos(phi), -Math.sin(phi), 0];
    arc.push([[24 * Math.cos(phi), 24 * Math.sin(phi), 0], [Math.sin(phi), -Math.cos(phi), 0], [Math.sin(lean) * inward[0], Math.sin(lean) * inward[1], Math.cos(lean)], .3]);
    // The same lean along a straight border (piece 0 on the -x side): the risers run side by side.
    straight.push([[0, -2.4 * k, 0], [0, -1, 0], [-Math.sin(lean), 0, Math.cos(lean)], .3]);
  }
  // Pulls that give both pieces their draft on every one of those faces, where they leave the form.
  const a = unit([-.6, -.6, -.2]), b = unit([.3, .3, .9]);
  for (const fin of [...arc, ...straight]) { const n = cross(fin[1], fin[2]); assert.ok(dot(n, a) > SEAM_DRAFT + .1 && -dot(n, b) > SEAM_DRAFT + .1, 'with draft at the form'); }
  const curved = handed(arc);
  assert.deepEqual(seamCounts(curved), { seams: 1, stretches: 0, unjudged: 0, short: 0 });
  judgeWall(curved, [...a, ...b], 25, 2); countSeams(curved, 2);
  // Not one fin is left slate; the stretch is red (those at its two ends, with too short a run within reach, may be "not judged": red too).
  assert.equal(finsOf(curved).filter(fin => fin.margin >= 0).length, 0);
  assert.ok([...curved.why].filter(why => why === SEAM.twist).length >= 11 && [...curved.why].every(why => why === SEAM.twist || why === SEAM.short), [...curved.why].join());
  assert.match(seamsSaid(seamCounts(curved)), /^1 seam, 1 stretch without draft$/);
  // With a wall of 6 mm the risers have not yet closed: no fin is red for it.
  const thin = handed(arc);
  judgeWall(thin, [...a, ...b], 6, 2);
  assert.ok([...thin.why].every(why => why !== SEAM.twist) && [...thin.why].filter(why => why === SEAM.sound).length >= 11, [...thin.why].join());
  // The straight border with the same lean: sound out to the wall.
  const flat = handed(straight);
  judgeWall(flat, [...unit([-.8, 0, .3]), ...unit([-.2, 0, .9])], 25, 2);
  assert.ok(finsOf(flat).every(fin => fin.margin > 0), JSON.stringify(finsOf(flat).map(fin => fin.margin)));
});

test('a closed ring whose seam leans into its hollow: the risers cross a few millimetres out, and no fin of it is slate, however small the ring', () => {
  // (A small ring's fins are all within a few links of each other: a run taken round it would end where it
  // began and find no change of rise at all.)
  for (const [spacing, radii] of [[.77, [3.25, 4, 5.25, 6.5, 9]], [1.54, [6.25, 8, 12]], [2, [8, 12, 15]]]) for (const leanDegrees of [30, 50]) for (const radius of radii) {
    const lean = leanDegrees * Math.PI / 180, count = Math.max(8, Math.round(2 * Math.PI * radius / (1.5 * spacing))), ring = [];
    for (let k = 0; k < count; k++) { const phi = -k * 2 * Math.PI / count, inward = [-Math.cos(phi), -Math.sin(phi), 0]; ring.push([[radius * Math.cos(phi), radius * Math.sin(phi), 0], [Math.sin(phi), -Math.cos(phi), 0], [Math.sin(lean) * inward[0], Math.sin(lean) * inward[1], Math.cos(lean)], .3]); }
    const seams = handed(ring);
    seams.next[count - 1] = 0;
    // (The risers meet radius / sin(lean) out: only the rings where that is well within the 25 mm wall.)
    if (!(radius / Math.sin(lean) < 20)) continue;
    judgeWall(seams, [0, 0, -1, 0, 0, 1], 25, spacing);
    assert.deepEqual(finsOf(seams).filter(fin => fin.margin >= 0).map(fin => fin.at), [], `spacing ${spacing}, lean ${leanDegrees}, radius ${radius}: fins left slate`);
  }
});

test('a seam that twists along its length loses its draft out in the wall, though it has it at the form: for the piece the twist turns the face against, and not when it twists the other way', () => {
  // A straight border along -y; the seam's rise turns steadily, 3 degrees a millimetre, from leaning 45 degrees one
  // way to 45 the other over 30 mm. Piece 0's pull runs a good way along the border; piece 1's is square to it.
  // Out along the riser the face between neighbours is warped: its normal swings along the border, towards
  // piece 0's pull if the seam twists one way and away from it the other.
  const twisting = sign => { const fins = []; for (let k = 0; k <= 10; k++) { const lean = sign * (k - 5) * 9 * Math.PI / 180; fins.push([[0, -3 * k, 0], [0, -1, 0], [-Math.sin(lean), 0, Math.cos(lean)], .2]); } return fins; };
  const a = unit([-1, .9, 0]), b = [1, 0, 0], pulls = [...a, ...b];
  for (const fin of twisting(1)) { const n = cross(fin[1], fin[2]); assert.ok(dot(n, a) > SEAM_DRAFT + .3 && -dot(n, b) > SEAM_DRAFT + .3); }
  // The truth at the middle fin (its own lean nought), from the ruled face itself: h out, the way along the face
  // is the line plus h times the change of rise, and the normal is square to that and to the riser.
  const truth = sign => { let least = Infinity; for (let h = 0; h <= 25; h += .5) { const n = unit(cross([-h * sign * 3 * Math.PI / 180, -1, 0], [0, 0, 1])); least = Math.min(least, dot(n, a) - SEAM_DRAFT, -dot(n, b) - SEAM_DRAFT); } return least; };
  const against = truth(1) < truth(-1) ? 1 : -1;
  assert.ok(truth(against) < -.1 && truth(-against) > .1, `${truth(1)} and ${truth(-1)}`);
  const bad = handed(twisting(against)), good = handed(twisting(-against));
  judgeWall(bad, pulls, 25, 2); judgeWall(good, pulls, 25, 2);
  // Against piece 0: the fins of the middle of the seam are red, the middle one among them. The other way: sound.
  assert.equal(bad.why[5], SEAM.twist); assert.ok(bad.fins[5 * FIN + 9] < 0);
  assert.ok([...bad.why].slice(2, 9).every(why => why === SEAM.twist), [...bad.why].join());
  assert.ok([...good.why].slice(2, 9).every(why => why === SEAM.sound), [...good.why].join());
  // The same fins with one unchanging rise: sound.
  const even = handed(twisting(1).map(fin => [fin[0], fin[1], [0, 0, 1], .2]));
  judgeWall(even, pulls, 25, 2);
  assert.ok([...even.why].every(why => why === SEAM.sound));
  // Three fins, 6 mm of seam in all: too short a run to tell a turn of the rise from the points' scatter. Not judged.
  const short = handed(twisting(1).slice(0, 3).map(fin => [fin[0], fin[1], [0, 0, 1], .2]));
  judgeWall(short, pulls, 25, 2); countSeams(short, 2);
  assert.ok([...short.why].every(why => why === SEAM.short) && finsOf(short).every(fin => fin.margin === UNJUDGED));
  assert.deepEqual(seamCounts(short), { seams: 1, stretches: 0, unjudged: 1, short: 0 });
});

test('out in the wall a face is judged with the same doubt in the line\'s direction as at the form: a straight, untwisted seam with draft to spare by less than that doubt is red', () => {
  // The face's normal is -x all the way out; piece 0's pull lies nearly along the border, so that it has its draft
  // on the face by 0.05, and loses it if the line is 9 degrees out. (Handed in as sound at the form.)
  const fins = [];
  for (let k = 0; k <= 10; k++) fins.push([[0, -3 * k, 0], [0, -1, 0], [0, 0, 1], .05]);
  const a = unit([-(SEAM_DRAFT + .05), Math.sqrt(1 - (SEAM_DRAFT + .05) ** 2), 0]);
  assert.ok(dot([-1, 0, 0], a) - SEAM_DRAFT > .04);
  const seams = handed(fins);
  judgeWall(seams, [...a, 1, 0, 0], 25, 2);
  assert.ok([...seams.why].every(why => why === SEAM.twist), [...seams.why].join());
  // With draft to spare by more than the doubt costs, it is sound.
  const spare = handed(fins);
  judgeWall(spare, [...unit([-1, .5, 0]), 1, 0, 0], 25, 2);
  assert.ok([...spare.why].every(why => why === SEAM.sound));
});

test('a flat seam whose risers lean towards each other in its own plane (across a crease) is no fault: the face is that plane still', () => {
  // A border along y that runs down one flank of a valley and up the other; the seam is the plane x = 0 all the
  // way, and each fin's riser stands off its own flank within that plane, so the risers of the two flanks converge.
  const fins = [];
  for (let k = -5; k <= 5; k++) { const side = k < 0 ? -1 : 1; fins.push([[0, -3 * k, 3 * Math.abs(k)], unit([0, -1, side]), unit([0, side, 1]), .9]); }
  const seams = handed(fins);
  judgeWall(seams, [-1, 0, 0, 1, 0, 0], 25, 2);
  assert.ok([...seams.why].every(why => why === SEAM.sound), [...seams.why].join());
  // The same crease with the seam not flat: each flank's fins lean 40 degrees over piece 0, so the two flanks'
  // faces are two different planes, and where their risers close on each other there is a fault. Not sound there.
  const lean = 40 * Math.PI / 180, bent = handed(fins.map(fin => [fin[0], fin[1], unit(fin[2].map((v, k) => v * Math.cos(lean) + cross(fin[1], fin[2])[k] * Math.sin(lean))), .5]));
  judgeWall(bent, [...unit([-1, 0, 1]), ...unit([1, 0, 1])], 25, 2);
  assert.ok([...bent.why].slice(3, 8).some(why => why !== SEAM.sound), [...bent.why].join());
});

test('risers that close on each other are excused only where every face along the run is one plane: a seam that swings out of its plane and back between the run\'s two ends is red in the middle', () => {
  // A border that runs round a hollow of 30 mm radius within the plane x = 0, a fin every 3 mm; each riser stands
  // towards the hollow's middle, so that they close on each other and meet 30 mm out. `swing`: how far the
  // seam's face is turned about the line at the middle fin (falling away evenly to nothing five fins either
  // side, which is where that fin's run ends: there the line has turned 30 degrees from its own).
  const hollow = swing => { const fins = []; for (let k = 0; k <= 20; k++) { const round = (10 - k) * .1, turn = swing * Math.max(0, 1 - Math.abs(k - 10) / 5) * Math.PI / 180;
    fins.push([[0, 30 * Math.sin(round), 30 * (1 - Math.cos(round))], [0, -Math.cos(round), -Math.sin(round)], [-Math.sin(turn), -Math.sin(round) * Math.cos(turn), Math.cos(round) * Math.cos(turn)], .9]); } return fins; };
  const pulls = [-1, 0, 0, 1, 0, 0];
  for (const fin of hollow(11)) assert.ok(Math.abs(dot(fin[1], fin[2])) < 1e-9 && Math.abs(Math.hypot(...fin[2]) - 1) < 1e-9);
  // All in one plane: the face is that plane however the risers lie in it. Sound.
  const plane = handed(hollow(0));
  judgeWall(plane, pulls, 25, 2);
  assert.equal(plane.why[10], SEAM.sound, [...plane.why].join());
  // Swung 11 degrees out of that plane at the middle and back: the two ends of the middle fin's run lie in one
  // plane still, and its face is within ten degrees of the faces up to four fins on; but the middle is not in
  // the ends' plane, and where the risers close there the face folds. Red.
  const swung = handed(hollow(11));
  judgeWall(swung, pulls, 25, 2);
  assert.equal(swung.why[10], SEAM.twist, [...swung.why].join());
  assert.ok(swung.fins[10 * FIN + 9] < 0);
});

test('where a straight border runs into a curve the rise is taken to change at twice the rate the fins show: a seam that keeps its draft at the fins\' own rate but not at twice is red at the join, and sound where the same curve runs on evenly', () => {
  // In the flat face z = 0, a fin every 3 mm: round a 40 mm bend from the eleventh fin on, the seam twisting
  // evenly from there, 1.5 degrees a fin. Before it, either a straight (a join: the bend changes there) or the
  // same bend carried on backwards (an even curve: no change); no twist either way. From the eleventh fin on
  // the two seams are the same, fin for fin.
  const border = straight => { const fins = []; for (let k = 0; k <= 26; k++) { const round = (straight ? Math.max(0, k - 10) : k - 10) * .075, lean = 1.5 * Math.max(0, k - 10) * Math.PI / 180;
    const at = straight && k <= 10 ? [0, -3 * (k - 10), 0] : [-40 * (1 - Math.cos(round)), -40 * Math.sin(round), 0], side = [-Math.cos(round), Math.sin(round), 0];
    fins.push([at, [-Math.sin(round), -Math.cos(round), 0], [Math.sin(lean) * side[0], Math.sin(lean) * side[1], Math.cos(lean)], .3]); } return fins; };
  // Piece 0's pull lies a good way along the border: a face whose normal swings from it loses its draft.
  const pulls = [-Math.cos(50 * Math.PI / 180), -Math.sin(50 * Math.PI / 180), 0, 1, 0, 0];
  const joined = handed(border(true)), even = handed(border(false));
  judgeWall(joined, pulls, 25, 2); judgeWall(even, pulls, 25, 2);
  assert.deepEqual([even.why[9], even.why[10], even.why[11]], [SEAM.sound, SEAM.sound, SEAM.sound], [...even.why].join());
  assert.deepEqual([joined.why[10], joined.why[11]], [SEAM.twist, SEAM.twist], [...joined.why].join());
  assert.ok(joined.fins[10 * FIN + 9] < 0 && joined.fins[11 * FIN + 9] < 0);
});

test('a ribbon that runs back into the form within the wall is red, with its own reason; one that stays clear is not', async () => {
  // A straight seam on a flat face (z = 0), rising straight up; another part of the form overhangs it from 10 mm up.
  const fins = [];
  for (let k = 0; k <= 8; k++) fins.push([[0, -3 * k, 0], [0, -1, 0], [0, 0, 1], .5]);
  const under = handed(fins), overhang = at => Float32Array.from({ length: at.length / 3 }, (_, n) => Math.min(at[n * 3 + 2], 10 - at[n * 3 + 2]));
  assert.equal(await seamsAgainstForm(under, 25, 2, overhang), true);
  assert.ok([...under.why].every(why => why === SEAM.form) && finsOf(under).every(fin => fin.margin < 0 && fin.margin !== UNJUDGED));
  assert.equal(seamsSaid(seamCounts(under)), '1 seam, 1 stretch without draft');
  // A wall of 8 mm stops short of the overhang; and open air above: clear, nothing changed.
  const low = handed(fins);
  assert.equal(await seamsAgainstForm(low, 8, 2, overhang), false);
  const open = handed(fins);
  assert.equal(await seamsAgainstForm(open, 25, 2, at => Float32Array.from({ length: at.length / 3 }, (_, n) => at[n * 3 + 2])), false);
  assert.ok([...open.why].every(why => why === SEAM.sound));
  // A riser that only dips a hair under a hollow surface (a fifth of a spacing) is not taken for one in the form.
  const hair = handed(fins);
  assert.equal(await seamsAgainstForm(hair, 25, 2, at => Float32Array.from({ length: at.length / 3 }, () => -.4)), false);
  // A thin part of the form, 2.8 mm thick, crossing the ribbons between 8.2 and 11 mm out: between the heights a
  // look at four heights would take (6.25 and 12.5 mm). The riser is tested every spacing: found.
  const slab = at => Float32Array.from({ length: at.length / 3 }, (_, n) => { const z = at[n * 3 + 2]; return Math.min(z, z < 8.2 ? 8.2 - z : z > 11 ? z - 11 : -Math.min(z - 8.2, 11 - z)); });
  const crossed = handed(fins);
  assert.equal(await seamsAgainstForm(crossed, 25, 2, slab), true);
  assert.ok([...crossed.why].every(why => why === SEAM.form));
  // A field that changes half as fast as distance (it under-reads every depth by half) is read by its slope: the
  // same part is still found. (Without the slope, a place 0.8 mm deep would read 0.4, and pass.)
  const slow = handed(fins);
  assert.equal(await seamsAgainstForm(slow, 25, 2, at => slab(at).map(v => v / 2), .5), true);
  assert.equal(await seamsAgainstForm(handed(fins), 25, 2, at => slab(at).map(v => v / 2)), false);
  // Fins already red or not judged are left as they are.
  const mixed = handed(fins.map((fin, k) => [fin[0], fin[1], fin[2], k < 3 ? -.2 : k < 5 ? UNJUDGED : .5]));
  await seamsAgainstForm(mixed, 25, 2, overhang);
  assert.deepEqual([...mixed.why].map((why, k) => k < 5 ? 'left' : why === SEAM.form ? 'form' : why), ['left', 'left', 'left', 'left', 'left', 'form', 'form', 'form', 'form']);
});

test('judged out to the wall, a straight seam on a flat face and a ball\'s seam between two blocks stay slate all along; a hole\'s rim can now be fitted round', () => {
  // The flat face, straight borders at 0 to 70 degrees of climb: as before, every fitted fin with its draft.
  for (const climb of [0, 30, 50, 70]) {
    const points = face(80, 200, .3), c = climb * Math.PI / 180, side = [-Math.sin(c), Math.cos(c), 0];
    const piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => (points[i * 6] - 40) * side[0] + (points[i * 6 + 1] - 100) * side[1] >= 0 ? 0 : 1);
    const fins = finsOf(findSeams(seamSurface(points, 1), piece, [0, 1, 0, 0, -1, 0], 25));
    for (const fin of fins) assert.ok(fin.margin > 0 || fin.margin === UNJUDGED, `climb ${climb}: ${JSON.stringify(fin)}`);
    assert.ok(fins.filter(fin => fin.margin === UNJUDGED).length <= fins.length * .15);
  }
  // The ball in two blocks, wall 25: one seam, all with draft, every fin sound.
  const points = ball(50, 1), surface = seamSurface(points, 1), halves = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6 + 2] >= 0 ? 0 : 1);
  const seams = findSeams(surface, halves, [0, 0, 1, 0, 0, -1], 25);
  assert.equal(seamsSaid(seamCounts(seams)), '1 seam, all with draft');
  assert.ok([...seams.why].every(why => why === SEAM.sound));
  // Parted off the middle (a cap of 30 spacings' radius): still a flat seam, still sound; its risers fan apart.
  const cap = findSeams(surface, Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6 + 2] >= 40 ? 0 : 1), [0, 0, 1, 0, 0, -1], 25);
  assert.equal(seamsSaid(seamCounts(cap)), '1 seam, all with draft');
  // A small circle (7 spacings' radius) about the top, which a line or an easy curve cannot follow: fitted as a
  // circle, and its line runs round it to within the doubt.
  const small = finsOf(findSeams(surface, Uint8Array.from({ length: points.length / 6 }, (_, i) => Math.hypot(points[i * 6], points[i * 6 + 1]) < 7 && points[i * 6 + 2] > 0 ? 0 : 1), [0, 0, 1, 0, 0, -1]));
  const fitted = small.filter(fin => fin.margin !== UNJUDGED);
  assert.ok(fitted.length >= small.length / 2, `${fitted.length} of ${small.length} fitted`);
  for (const fin of fitted) assert.ok(Math.acos(Math.min(1, Math.abs(dot(fin.t, unit([-fin.at[1], fin.at[0], 0]))))) <= LINE_DOUBT, JSON.stringify(fin));
});

test('a border that rounds a corner: wherever the true seam loses its draft out in the wall, the seam is not shown slate all along, at Normal\'s spacing and at Fine\'s', { timeout: 240_000 }, () => {
  // A flat face; piece 0 is a quarter of it, its corner rounded to a radius of 5 to 14 spacings. Round the corner
  // the seam's lean must change, by tens of degrees over a few spacings for some pulls, and the face between is
  // warped: with draft at the form all the way, and none some millimetres out. The truth is worked out from the
  // exact border (its line, the best lean at each place, and how that lean changes along it), for 61 pairs of pulls.
  const D = Math.PI / 180, WALL = 25, dir = (tilt, round) => [Math.sin(tilt * D) * Math.cos(round * D), Math.sin(tilt * D) * Math.sin(round * D), Math.cos(tilt * D)];
  for (const spacing of [2, .77]) {
    let cases = 0, faulty = 0, slateAndFaulty = [], soundShown = 0, sound = 0;
    const next = random(7);
    for (const radius of [5, 6.5, 8, 10, 14].map(k => k * spacing)) {
      const half = 40, inside = (x, y) => x < 0 && y < 0 && (x < -radius || y < -radius || Math.hypot(x + radius, y + radius) < radius), points = [], piece = [];
      for (let u = -half + spacing / 2; u < half; u += spacing) for (let v = -half + spacing / 2; v < half; v += spacing) { const x = u + (next() - .5) * spacing * .8, y = v + (next() - .5) * spacing * .8; points.push(x, y, 0, 0, 0, 1); piece.push(inside(x, y) ? 0 : 1); }
      const beside = seamSurface(Float32Array.from(points), spacing), pieces = Uint8Array.from(piece), border = [];
      for (let y = -half + 2; y < -radius; y += .5) border.push({ p: [0, y, 0], across: [-1, 0, 0] });
      for (let phi = 0; phi <= 90; phi += 2) border.push({ p: [-radius + radius * Math.cos(phi * D), -radius + radius * Math.sin(phi * D), 0], across: [-Math.cos(phi * D), -Math.sin(phi * D), 0] });
      for (let x = -radius; x > -half + 2; x -= .5) border.push({ p: [x, 0, 0], across: [0, -1, 0] });
      for (const [ta, ra] of [[0, 0], [20, 225], [40, 225], [20, 45], [40, 45], [30, 180], [30, 270]]) for (const [tb, rb] of [[0, 0], [20, 45], [40, 45], [20, 225], [40, 225], [30, 0], [30, 90], [30, 135], [55, 45]]) {
        const a = dir(ta, ra), b = dir(tb, rb);
        if (dot(a, b) > .9999) continue;
        cases++;
        const leans = border.map(place => { const t = cross([0, 0, 1], place.across); return { ...place, t, ...seamLean(t, [0, 0, 1], place.across, a, b) }; });
        let atForm = Infinity, inWall = Infinity;
        leans.forEach((here, i) => {
          atForm = Math.min(atForm, here.margin);
          if (here.margin < 0 || i === 0 || i === leans.length - 1) return;
          const before = leans[i - 1], after = leans[i + 1], step = after.p.map((v, k) => v - before.p[k]), far = Math.hypot(...step) * Math.sign(dot(step, here.t)), change = here.r.map((_, k) => (after.r[k] - before.r[k]) / far);
          for (let h = 1; h <= WALL; h++) {
            let along = here.t.map((v, k) => v + h * change[k]);
            const up = dot(along, here.r); along = along.map((v, k) => v - up * here.r[k]);
            if (dot(along, here.t) <= 0) { inWall = -1; break; }
            const n = cross(unit(along), here.r);
            inWall = Math.min(inWall, dot(n, a) - SEAM_DRAFT, -dot(n, b) - SEAM_DRAFT);
          }
        });
        const counts = seamCounts(findSeams(beside, pieces, [...a, ...b], WALL)), slate = !counts.stretches && !counts.unjudged;
        if (atForm < 0 || inWall < 0) { faulty++; if (slate) slateAndFaulty.push(`radius ${radius / spacing} spacings, pulls ${ta}/${ra} and ${tb}/${rb}: ${atForm.toFixed(3)} at the form, ${inWall.toFixed(3)} in the wall`); }
        else { sound++; if (slate) soundShown++; }
      }
    }
    if (process.env.SEAM_FIT) console.log(`rounded corners, spacing ${spacing}: ${cases} cases, ${faulty} with a seam that truly fails; shown slate all along though faulty: ${slateAndFaulty.length}; ${sound} truly sound, shown slate all along: ${soundShown}`);
    assert.ok(faulty > 100, `${faulty} faulty cases`);
    assert.deepEqual(slateAndFaulty, [], `spacing ${spacing}`);
  }
});

test('rounded corners at Fine\'s spacing, wide ones and steep pulls, over several scatterings of the points: no corner whose seam is truly undercut out in the wall is shown slate all along', { timeout: 600_000 }, () => {
  // As the test before, but where that one is thin: radii of 12 to 21 spacings (9 to 16 mm at 0.77), pulls tilted
  // up to 60 degrees and turned every 45, nine scatterings of the points on eight faces. Where the arc joins the
  // straight the fitted line rounds the join, and is 9 to 12 degrees off the border's own there; the rise at the
  // fins then changes at half the rate it truly does just past the join. Read as the fins show it, 50 of these
  // corners were slate all along, their seams undercut by up to 7 degrees some 17 mm out. (And with an easy
  // curve let turn more than 30 degrees over its reach, two more even so: 9.5 mm, the seventeenth scattering.)
  const D = Math.PI / 180, WALL = 25, spacing = .77, dir = (tilt, round) => [Math.sin(tilt * D) * Math.cos(round * D), Math.sin(tilt * D) * Math.sin(round * D), Math.cos(tilt * D)];
  const tilts = [0, 15, 30, 45, 60], rounds = [0, 45, 90, 135, 180, 225, 270, 315], seeds = [1, 2, 5, 8, 9, 11, 17, 19, 21], slate = [];
  let undercut = 0, runs = 0;
  // (The radius of the corner, and how far the face reaches beyond it: each a different lie of the points.)
  for (const [radius, beyond] of [[9, 30], [9, 31], [9.5, 30], [11, 30], [12, 30], [13, 30], [13, 30.4], [16, 30]]) {
    const half = radius + beyond, inside = (x, y) => x < 0 && y < 0 && (x < -radius || y < -radius || Math.hypot(x + radius, y + radius) < radius), border = [];
    for (let y = -half + 2; y < -radius; y += .25) border.push({ p: [0, y, 0], across: [-1, 0, 0] });
    for (let phi = 0; phi <= 90; phi += .5) border.push({ p: [-radius + radius * Math.cos(phi * D), -radius + radius * Math.sin(phi * D), 0], across: [-Math.cos(phi * D), -Math.sin(phi * D), 0] });
    for (let x = -radius; x > -half + 2; x -= .25) border.push({ p: [x, 0, 0], across: [0, -1, 0] });
    const surfaces = seeds.map(from => {
      let seed = from;
      const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647, points = [], piece = [];
      for (let u = -half + spacing / 2; u < half; u += spacing) for (let v = -half + spacing / 2; v < half; v += spacing) {
        const x = u + (next() - .5) * spacing * .8, y = v + (next() - .5) * spacing * .8;
        // (Only the band about the border: the rest of the face has no part in it.)
        if (Math.abs(x) > radius + 28 && Math.abs(y) > radius + 28) continue;
        points.push(x, y, 0, 0, 0, 1); piece.push(inside(x, y) ? 0 : 1);
      }
      return { beside: seamSurface(Float32Array.from(points), spacing), pieces: Uint8Array.from(piece) };
    });
    for (const ta of tilts) for (const ra of rounds) for (const tb of tilts) for (const rb of rounds) {
      if ((ta === 0 && ra) || (tb === 0 && rb)) continue;
      const a = dir(ta, ra), b = dir(tb, rb);
      if (dot(a, b) > .9999) continue;
      // The truth, from the exact border: the best lean at each place, and how it changes along the border.
      const leans = border.map(place => { const t = cross([0, 0, 1], place.across); return { ...place, t, ...seamLean(t, [0, 0, 1], place.across, a, b) }; });
      let atForm = Infinity, inWall = Infinity;
      leans.forEach((here, i) => {
        atForm = Math.min(atForm, here.margin);
        if (here.margin < 0 || i === 0 || i === leans.length - 1) return;
        const before = leans[i - 1], after = leans[i + 1], step = after.p.map((v, k) => v - before.p[k]), far = Math.hypot(...step) * Math.sign(dot(step, here.t)), change = here.r.map((_, k) => (after.r[k] - before.r[k]) / far);
        for (let h = .5; h <= WALL; h += .5) {
          let along = here.t.map((v, k) => v + h * change[k]);
          const up = dot(along, here.r); along = along.map((v, k) => v - up * here.r[k]);
          if (dot(along, here.t) <= 0) { inWall = -1; break; }
          const n = cross(unit(along), here.r);
          inWall = Math.min(inWall, dot(n, a) - SEAM_DRAFT, -dot(n, b) - SEAM_DRAFT);
        }
      });
      // Sound where it leaves the form, and truly undercut in the wall (draft below nought, not merely below 5 degrees).
      if (atForm < 0 || !(inWall < -SEAM_DRAFT)) continue;
      undercut++;
      for (const [k, surface] of surfaces.entries()) {
        runs++;
        const counts = seamCounts(findSeams(surface.beside, surface.pieces, [...a, ...b], WALL));
        if (!counts.stretches && !counts.unjudged) slate.push(`radius ${radius} mm, ${beyond} beyond, pulls ${ta}/${ra} and ${tb}/${rb}, scattering ${seeds[k]}: undercut by ${-degrees(Math.asin(Math.max(-1, inWall + SEAM_DRAFT))).toFixed(1)} degrees`);
      }
    }
  }
  if (process.env.SEAM_FIT) console.log(`rounded corners at Fine, wide and steep: ${undercut} undercut cases, ${runs} runs; shown slate all along: ${slate.length}`);
  assert.ok(undercut > 600, `${undercut} undercut cases`);
  assert.deepEqual(slate, []);
});

// The joggle and the bearing land (docs/matrix-seams.md, step 3).
test('the joggle\'s rule: waves 3 mm high every 30 mm are 17.4 degrees steep at most, so a seam carries them where its face has 22.4 degrees of draft against both pulls, and more where the face narrows', () => {
  const flank = joggleFlank(JOGGLE), D = Math.PI / 180;
  assert.deepEqual(JOGGLE, { land: 4, pitch: 30, height: 3, relief: .2 });
  assert.ok(Math.abs(flank / D - 17.44) < .01, `${flank / D}`);
  // (The steepest place of half the height times a sine, found by trying: the same.)
  let steepest = 0;
  for (let s = 0; s < 30; s += .001) steepest = Math.max(steepest, Math.abs(1.5 * (Math.sin(2 * Math.PI * (s + .001) / 30) - Math.sin(2 * Math.PI * s / 30)) / .001));
  assert.ok(Math.abs(Math.atan(steepest) - flank) < 1e-4);
  // (And the run in from the land, half a wave over a quarter of the pitch: no steeper.)
  let runIn = 0;
  for (let h = 0; h < 7.5; h += .001) runIn = Math.max(runIn, 1.5 * (Math.cos(Math.PI * h / 7.5) - Math.cos(Math.PI * (h + .001) / 7.5)) / 2 / .001);
  assert.ok(Math.atan(runIn) <= flank + 1e-4 && JOGGLE_RUN_IN === .25);
  // The draft a face needs: 5 degrees for the seam and the flank's 17.4 together.
  assert.equal(joggleFits(Math.sin(22.5 * D), 1, flank), true); assert.equal(joggleFits(Math.sin(22.3 * D), 1, flank), false);
  // Narrowed to half as it rises, the waves are twice as close out there: 32.1 degrees steep, 37.1 needed.
  assert.equal(joggleFits(Math.sin(37.3 * D), .5, flank), true); assert.equal(joggleFits(Math.sin(36.9 * D), .5, flank), false);
  // Never where the sides close, where nothing is known, or with no waves to lay; nor with waves too steep for any face.
  assert.equal(joggleFits(1, 0, flank), false); assert.equal(joggleFits(-1, 1, flank), false); assert.equal(joggleFits(1, 1, 0), false);
  assert.equal(joggleFlank({ pitch: 30, height: 0 }), 0); assert.equal(joggleFlank({ pitch: 0, height: 3 }), 0);
  assert.equal(joggleFits(1, 1, joggleFlank({ pitch: 10, height: 40 })), false);
  // Lower or wider waves ask less: 1 mm in 30 is 6 degrees steep.
  assert.ok(Math.abs(joggleFlank({ pitch: 30, height: 1 }) / D - 5.98) < .01);
});

test('a waved seam never loses its draft: over a sweep of borders and pulls on a flat face, wherever waves are laid the waved face keeps 5 degrees against both pulls everywhere; and seams left plain for want of draft would not have', { timeout: 120_000 }, () => {
  const D = Math.PI / 180, WALL = 25, dir = (tilt, round) => [Math.sin(tilt * D) * Math.cos(round * D), Math.sin(tilt * D) * Math.sin(round * D), Math.cos(tilt * D)];
  const points = face(80, 150, .3), surface = seamSurface(points, 1), directions = [[0, 0], ...[25, 50, 75].flatMap(tilt => [0, 90, 180, 270].map(round => [tilt, round]))];
  /** The least either piece has along its pull anywhere on the waved face of a seam whose plain face is `n`, with
   * line `t` and rise `r`: the face moved off by the waves' height, running in after the land, at every place
   * along a wave and every height. From the waved face itself, not from the rule. */
  const wavedLeast = (n, t, r, a, b) => {
    let least = Infinity;
    const amplitude = JOGGLE.height / 2, k = 2 * Math.PI / JOGGLE.pitch, runIn = JOGGLE_RUN_IN * JOGGLE.pitch;
    for (let phase = 0; phase < 48; phase++) for (let step = 0; step <= 16; step++) {
      const s = phase * JOGGLE.pitch / 48, h = step * runIn / 16, ramp = .5 - .5 * Math.cos(Math.PI * h / runIn), rising = .5 * Math.PI / runIn * Math.sin(Math.PI * h / runIn);
      // (How fast the face moves off along the line, and along the rise.)
      const alongLine = ramp * amplitude * k * Math.cos(k * s), alongRise = rising * amplitude * Math.sin(k * s);
      const normal = unit(n.map((v, i) => v - alongLine * t[i] - alongRise * r[i]));
      least = Math.min(least, dot(normal, a), -dot(normal, b));
    }
    return least;
  };
  let cases = 0, waved = 0, plainSound = 0, wouldFail = 0, slack = Infinity;
  const lost = [], undercut = [];
  for (const climb of [0, 35, 65]) {
    const c = climb * D, t = [Math.cos(c), Math.sin(c), 0], side = [-t[1], t[0], 0];
    const piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => (points[i * 6] - 40) * side[0] + (points[i * 6 + 1] - 75) * side[1] >= 0 ? 0 : 1);
    for (const [ta, ra] of directions) for (const [tb, rb] of directions) {
      const a = dir(ta, ra), b = dir(tb, rb).map(v => -v);
      // (Piece 1's pull from the far side of the face: two blocks, more or less; and both off the same side.)
      for (const pulls of [[...a, ...b], [...a, ...dir(tb, rb)]]) {
        cases++;
        const seams = findSeams(surface, piece, pulls, WALL);
        layJoggle(seams, JOGGLE, WALL);
        const counts = seamCounts(seams), fins = finsOf(seams), truth = seamLean(t, [0, 0, 1], side, pulls.slice(0, 3), pulls.slice(3)), least = wavedLeast(truth.n, t, truth.r, pulls.slice(0, 3), pulls.slice(3));
        const name = `climb ${climb}, pulls ${ta}/${ra} and ${tb}/${rb}${pulls[5] < 0 ? ' from below' : ''}`;
        if (counts.joggled) {
          waved++;
          // The waved face of the true seam: its draft against both pulls, everywhere on it.
          slack = Math.min(slack, least - SEAM_DRAFT);
          if (!(least >= SEAM_DRAFT)) lost.push(`${name}: ${degrees(Math.asin(least)).toFixed(1)} degrees left`);
          // And the faces as they are drawn, between sound places: none of them turned against either pull.
          const sized = seamRibbons(seams, WALL, 1.5, -1, [0, 0, .5], [1, 0, 0], JOGGLE, [0, 0, .5], .2), p = sized.positions;
          for (let f = 0; f < p.length; f += 9) {
            if (sized.colours[f] === 1 || sized.colours[f + 3] === 1 || sized.colours[f + 6] === 1) continue;
            const u = [p[f + 3] - p[f], p[f + 4] - p[f + 1], p[f + 5] - p[f + 2]], v = [p[f + 6] - p[f], p[f + 7] - p[f + 1], p[f + 8] - p[f + 2]];
            let normal = cross(u, v);
            if (!(Math.hypot(...normal) > 1e-9)) continue;
            normal = unit(normal); if (dot(normal, truth.n) < 0) normal = normal.map(x => -x);
            if (!(dot(normal, pulls.slice(0, 3)) > 0 && -dot(normal, pulls.slice(3)) > 0)) { undercut.push(name); break; }
          }
          // Waves only on sound fins, within their height.
          for (const [n, fin] of fins.entries()) if (seams.wave[n] !== 0) assert.ok(fin.margin >= 0 && Math.abs(seams.wave[n]) <= 1, name);
        } else if (truth.margin > .02 && !counts.stretches && !counts.unjudged) {
          // Sound and left plain: for most of these, waves would have cost the seam its draft.
          plainSound++;
          if (least < SEAM_DRAFT) wouldFail++;
        }
      }
    }
  }
  if (process.env.SEAM_FIT) console.log(`the joggle on flat faces: ${cases} cases, ${waved} waved (least draft to spare ${degrees(Math.asin(slack + SEAM_DRAFT)).toFixed(1)} degrees), ${plainSound} sound and plain, of which waves would undercut ${wouldFail}`);
  assert.deepEqual(lost, []); assert.deepEqual(undercut, []);
  assert.ok(waved >= 150 && plainSound >= 25 && wouldFail >= 20, `${cases} cases, ${waved} waved, ${plainSound} sound and plain, ${wouldFail} of them would fail`);
});

test('the waved faces as they are drawn, on borders that waver within a spacing or two at Fine\'s spacing: no face between sound places has less than its 5 degrees against either pull, and from place to place the waves are never steeper than their flank', { timeout: 120_000 }, () => {
  // (On such a border two places often take the same next: the stretches end there, each on the plain face. Laid
  // through, one stretch ran into the middle of another's wave: a step of 1.5 mm over 0.6 mm of seam, and drawn
  // faces undercut by 4 degrees, in 9 of 410 waved cases of this very sweep.)
  const D = Math.PI / 180, WALL = 25, spacing = .77, flank = Math.tan(joggleFlank(JOGGLE)), blue = [0, 0, .5];
  let cases = 0, waved = 0, faces = 0, merges = 0, steepest = 0, least = 1;
  const under = [], steep = [];
  for (const seed of [1, 2, 3]) for (const sway of [1, 2, 4]) for (const length of [3, 6, 12]) {
    let state = seed;
    const next = () => (state = (state * 16807) % 2147483647) / 2147483647, points = [];
    for (let u = -50 + spacing / 2; u < 50; u += spacing) for (let v = -50 + spacing / 2; v < 50; v += spacing) points.push(u + (next() - .5) * spacing * .8, v + (next() - .5) * spacing * .8, 0, 0, 0, 1);
    // The border sways `sway` spacings to either side every `length` spacings (and, for every other scattering, by a slower sway besides).
    const piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6] < sway * spacing * Math.sin(points[i * 6 + 1] / (length * spacing) * 2 * Math.PI) + (seed % 2 ? 0 : sway * spacing * Math.sin(points[i * 6 + 1] / (length * spacing * 2.7))) ? 0 : 1);
    const surface = seamSurface(Float32Array.from(points), spacing);
    for (const apart of [50, 60, 90]) for (const tip of [0, 20, -20]) for (const below of [1, -1]) {
      const half = apart / 2 * D, pulls = [-Math.sin(half), Math.sin(tip * D) * Math.cos(half), Math.cos(half) * Math.cos(tip * D), Math.sin(half), 0, Math.cos(half) * below];
      const seams = findSeams(surface, piece, pulls, WALL), name = `scattering ${seed}, sway ${sway} every ${length}, pulls ${apart} apart, tipped ${tip}${below < 0 ? ', from below' : ''}`;
      layJoggle(seams, JOGGLE, WALL);
      cases++;
      if (!seamCounts(seams).joggled) continue;
      waved++;
      const fins = seams.fins, total = fins.length / FIN, fed = new Uint8Array(total);
      for (let n = 0; n < total; n++) if (seams.next[n] >= 0) fed[seams.next[n]]++;
      for (let n = 0; n < total; n++) {
        if (fed[n] > 1) merges++;
        // Waves only on sound places; and from a place to its next, no steeper than the flank.
        if (seams.wave[n] !== 0) assert.ok(fins[n * FIN + 9] >= 0, name);
        const m = seams.next[n];
        if (m < 0 || !(seams.wave[n] !== 0 || seams.wave[m] !== 0)) continue;
        const slope = Math.abs(seams.wave[m] - seams.wave[n]) * JOGGLE.height / 2 / Math.hypot(fins[m * FIN] - fins[n * FIN], fins[m * FIN + 1] - fins[n * FIN + 1], fins[m * FIN + 2] - fins[n * FIN + 2]);
        steepest = Math.max(steepest, slope / flank);
        if (slope > flank * 1.0001) steep.push(`${name}: ${(slope / flank).toFixed(2)} times the flank from place ${n} to ${m}`);
      }
      // Every triangle drawn between sound places (none of its corners red).
      const built = seamRibbons(seams, WALL, spacing * 1.5, -1, blue, [1, 0, 0], JOGGLE, blue, 0), p = built.positions, a = pulls.slice(0, 3), b = pulls.slice(3);
      for (let f = 0; f < p.length; f += 9) {
        if (built.colours[f] === 1 || built.colours[f + 3] === 1 || built.colours[f + 6] === 1) continue;
        let normal = cross([p[f + 3] - p[f], p[f + 4] - p[f + 1], p[f + 5] - p[f + 2]], [p[f + 6] - p[f], p[f + 7] - p[f + 1], p[f + 8] - p[f + 2]]);
        if (!(Math.hypot(...normal) > 1e-7)) continue;
        normal = unit(normal); if (normal[0] > 0) normal = normal.map(x => -x);
        faces++;
        const draft = Math.min(dot(normal, a), -dot(normal, b));
        least = Math.min(least, draft);
        if (draft < SEAM_DRAFT) { under.push(`${name}: ${degrees(Math.asin(draft)).toFixed(1)} degrees`); break; }
      }
    }
  }
  if (process.env.SEAM_FIT) console.log(`the joggle on wavering borders: ${cases} cases, ${waved} waved, ${faces} drawn triangles between sound places, the least draft on any ${degrees(Math.asin(least)).toFixed(1)} degrees; steepest from place to place ${steepest.toFixed(2)} of the flank; ${merges} places that two run into`);
  assert.deepEqual(under, []); assert.deepEqual(steep, []);
  assert.ok(waved >= 100 && merges >= 100, `${waved} waved cases, ${merges} places that two run into`);
});

test('draft to spare is judged at every height, and a place turned red after it was judged carries no wave', async () => {
  const D = Math.PI / 180;
  // A straight border along -y, a place every 3 mm; the seam's face square to piece 1's pull and 45 degrees off
  // piece 0's, which lies along the border by as much: sound, with draft to spare where it leaves the form.
  // `twist`: degrees the rise turns about the line for every millimetre along it. Out at the wall a face twisted
  // one degree a millimetre has swung 24 degrees along the border: towards piece 0's pull one way, and away from it the other.
  const border = twist => handed(new Array(30).fill(0).map((_, k) => { const lean = twist * 3 * (k - 14.5) * D; return [[0, -3 * k, 0], [0, -1, 0], [-Math.sin(lean), 0, Math.cos(lean)], .5]; }));
  const pulls = [-Math.cos(45 * D), Math.sin(45 * D), 0, 1, 0, 0], need = Math.sin(5 * D + joggleFlank(JOGGLE)), middle = [12, 13, 14, 15, 16, 17];
  const even = border(0);
  judgeWall(even, pulls, 25, 2); layJoggle(even, JOGGLE, 25);
  assert.ok([...even.why].every(why => why === SEAM.sound) && even.spare[28] >= need && seamCounts(even).joggled === 1);
  const swung = [border(1), border(-1)].map(seams => { judgeWall(seams, pulls, 25, 2); layJoggle(seams, JOGGLE, 25); return seams; });
  // Both are sound in the middle (the seam keeps its 5 degrees all the way out, either way).
  for (const seams of swung) for (const k of middle) assert.equal(seams.why[k], SEAM.sound, [...seams.why].join());
  // One has less to spare out in the wall than the waves ask, though it leaves the form as the even one does: plain there.
  const away = swung.find(seams => seams.spare[28] < need), towards = swung.find(seams => seams !== away);
  assert.ok(away && towards.spare[28] >= need, `${swung.map(seams => seams.spare[28])}`);
  for (const k of middle) { assert.ok(away.spare[k * 2] < need && away.spare[k * 2] >= SEAM_DRAFT, `${away.spare[k * 2]}`); assert.equal(away.wave[k], 0); }
  // A seam with draft to spare everywhere, part of it under an overhang of the form: the ribbons that run into
  // the form turn red after the wall was judged, and what was kept for them is as it was. No wave there.
  const under = handed(new Array(30).fill(0).map((_, k) => [[3 * k, 0, 0], [1, 0, 0], [0, 0, 1], .5]));
  under.spare = Float32Array.from({ length: 60 }, (_, n) => n % 2 ? 1 : .9);
  await seamsAgainstForm(under, 25, 2, at => Float32Array.from({ length: at.length / 3 }, (_, n) => at[n * 3] > 34 && at[n * 3] < 52 ? Math.min(at[n * 3 + 2], 10 - at[n * 3 + 2]) : at[n * 3 + 2]));
  const red = [12, 13, 14, 15, 16, 17];
  for (const k of red) { assert.equal(under.why[k], SEAM.form); assert.ok(under.spare[k * 2] > .8 && under.spare[k * 2 + 1] === 1); }
  layJoggle(under, JOGGLE, 25);
  for (const k of red) assert.equal(under.wave[k], 0);
  assert.equal(under.wave[11], 0); assert.equal(under.wave[18], 0);
  assert.ok(Math.max(...under.wave.subarray(0, 12)) > .9 && Math.max(...under.wave.subarray(18)) > .9);
  // And the ribbons draw nothing waved there.
  const built = seamRibbons(under, 25, 1.5, -1, undefined, undefined, JOGGLE);
  for (let c = 0; c < built.positions.length; c += 3) if (built.positions[c] > 33 && built.positions[c] < 52) assert.equal(built.positions[c + 1], 0);
});

test('sizes that leave no room for waves: every seam is plain and the words say why, not "want of draft"', () => {
  const seams = handed(new Array(30).fill(0).map((_, k) => [[3 * k, 0, 0], [1, 0, 0], [0, 0, 1], .5]));
  seams.spare = Float32Array.from({ length: 60 }, (_, n) => n % 2 ? 1 : .9);
  // (The land and the waves' run in, a quarter of a pitch, must end short of the 25 mm wall.)
  for (const [joggle, fits] of [[JOGGLE, true], [{ ...JOGGLE, land: 17 }, true], [{ ...JOGGLE, land: 17.5 }, false], [{ ...JOGGLE, land: 20 }, false], [{ ...JOGGLE, pitch: 83 }, true], [{ ...JOGGLE, pitch: 84 }, false], [{ ...JOGGLE, pitch: 100 }, false]]) {
    layJoggle(seams, joggle, 25);
    assert.equal(seams.unfit, !fits, JSON.stringify(joggle));
    assert.equal(seamCounts(seams).unfit, fits ? undefined : true);
    if (!fits) { assert.ok(seams.wave.every(value => value === 0)); assert.equal(seamsSaid(seamCounts(seams)), '1 seam, plain (the land and the first wave do not fit in the wall), all with draft'); }
  }
  // (Room, but a seam too short for waves 83 mm apart: plain, with nothing more to say. No height: the same.)
  layJoggle(seams, { ...JOGGLE, pitch: 83 }, 25);
  assert.equal(seamsSaid(seamCounts(seams)), '1 seam with a joggle, all with draft');
  layJoggle(seams, { ...JOGGLE, pitch: 83, land: 3 }, 25); seams.fins[15 * FIN + 9] = UNJUDGED; layJoggle(seams, { ...JOGGLE, pitch: 83 }, 25);
  assert.equal(seams.unfit, false); assert.match(seamsSaid(seamCounts(seams)), /^1 seam, plain, /);
  layJoggle(seams, { ...JOGGLE, height: 0, land: 20 }, 25);
  assert.equal(seams.unfit, false);
  assert.equal(seamsSaid({ seams: 3, stretches: 1, joggled: 0, unfit: true }), '3 seams, all plain (the land and the first wave do not fit in the wall), 1 stretch without draft');
  assert.equal(seamsSaid({ seams: 2, stretches: 0, joggled: 0, unfit: true }, true), '2 seams round it, all plain (the land and the first wave do not fit in the wall), all with draft');
});

test('nearly parallel pulls keep a plain seam and the other seams register the pieces: a ball in three pieces, two of them pulled 40 degrees apart', () => {
  const points = ball(50, 1), surface = seamSurface(points, 1);
  const piece = Uint8Array.from({ length: points.length / 6 }, (_, i) => points[i * 6 + 2] < 0 ? 2 : points[i * 6] < 0 ? 0 : 1);
  const pulls = apart => { const half = apart * Math.PI / 360; return [-Math.sin(half), 0, Math.cos(half), Math.sin(half), 0, Math.cos(half), 0, 0, -1]; };
  // 40 degrees apart: the seam between the two has its 5 degrees (it has 20) but not the 22.4 the waves ask. Plain, and slate.
  const near = findSeams(surface, piece, pulls(40), 25);
  layJoggle(near, JOGGLE, 25);
  assert.deepEqual(near.pairs.map(pair => [pair[0], pair[1], pair[5] > 0]), [[0, 1, false], [0, 2, true], [1, 2, true]]);
  assert.match(seamsSaid(seamCounts(near)), /^3 seams, 2 with a joggle, 1 plain, /);
  assert.match(seamsSaid(seamCounts(near, 2), true), /^2 seams round it, each with a joggle, /);
  const between = finsOf(near).map((fin, n) => ({ ...fin, wave: near.wave[n] })).filter(fin => fin.pair[0] === 0 && fin.pair[1] === 1);
  assert.ok(between.every(fin => fin.wave === 0) && between.filter(fin => fin.margin >= 0).length > between.length / 2, `${between.filter(fin => fin.margin >= 0).length} of ${between.length} sound`);
  // Lower waves ask less (1 mm in 30: 11 degrees in all): the same seam then carries them.
  layJoggle(near, { ...JOGGLE, height: 1 }, 25);
  assert.match(seamsSaid(seamCounts(near)), /^3 seams, each with a joggle, /);
  // 100 degrees apart: 50 degrees of draft each. All three with a joggle.
  const wide = findSeams(surface, piece, pulls(100), 25);
  layJoggle(wide, JOGGLE, 25);
  assert.match(seamsSaid(seamCounts(wide)), /^3 seams, each with a joggle, /);
  // 6 degrees apart: no draft at all between the two; red, and plain.
  const none = findSeams(surface, piece, pulls(6), 25);
  layJoggle(none, JOGGLE, 25);
  assert.match(seamsSaid(seamCounts(none)), /^3 seams, 2 with a joggle, 1 plain, \d stretch(es)? without draft/);
});

test('doubt goes plain: waves are laid only along a run of places that are sound with draft to spare, a pitch long at least; they end on the plain face, and a closed border carries them right round', () => {
  // A straight seam along x, a place every 3 mm, thirty of them (87 mm); the face square to both pulls.
  const row = (margins, spare = () => [.9, 1]) => { const seams = handed(margins.map((margin, k) => [[3 * k, 0, 0], [1, 0, 0], [0, 0, 1], margin])); seams.spare = Float32Array.from(margins.flatMap((margin, k) => margin >= 0 ? spare(k) : [-1, 0])); return seams; };
  const turns = wave => { let count = 0, last = 0; for (const value of wave) { if (value !== 0 && last !== 0 && Math.sign(value) !== Math.sign(last)) count++; if (value !== 0) last = value; } return count; };
  const sound = row(new Array(30).fill(.5));
  layJoggle(sound, JOGGLE, 25);
  // Two whole waves in 87 mm (43.5 mm each: never closer than asked), from nothing at either end.
  assert.equal(sound.wave[0], 0); assert.equal(sound.wave[29], 0);
  assert.ok(sound.wave.every(value => Math.abs(value) <= 1) && Math.max(...sound.wave) > .97 && Math.min(...sound.wave) < -.97);
  assert.equal(turns(sound.wave), 3);
  assert.deepEqual(sound.pairs, [[0, 1, 30, 0, 0, 1]]);
  assert.deepEqual(seamCounts(sound), { seams: 1, stretches: 0, unjudged: 0, short: 0, joggled: 1 });
  // A place that two others run into (a border that wavers: each takes its nearest onward): plain, and the
  // stretches end on the plain face to either side of it. No stretch runs into the middle of another's wave.
  const forked = row(new Array(31).fill(.5));
  forked.fins.set([3 * 14.5, .4, 0], 30 * FIN); forked.next[30] = 15; forked.next[29] = -1;
  layJoggle(forked, JOGGLE, 25);
  assert.deepEqual([forked.wave[14], forked.wave[15], forked.wave[16], forked.wave[30]], [0, 0, 0, 0]);
  assert.ok(Math.max(...forked.wave.subarray(0, 14)) > .9 && Math.max(...forked.wave.subarray(17, 30)) > .9);
  // One red place in the middle: two waved stretches, each ending on the plain face beside it.
  const broken = row(new Array(30).fill(.5).map((margin, k) => k === 15 ? -.2 : margin));
  layJoggle(broken, JOGGLE, 25);
  assert.deepEqual([broken.wave[14], broken.wave[15], broken.wave[16]], [0, 0, 0]);
  assert.ok(Math.max(...broken.wave.subarray(0, 15)) > .9 && Math.max(...broken.wave.subarray(16)) > .9);
  assert.equal(broken.pairs[0][5], 2);
  assert.equal(seamsSaid(seamCounts(broken)), '1 seam with a joggle, 1 stretch without draft');
  // Ten places not judged in the middle: 27 mm of sound seam is left to either side, less than a pitch. All plain.
  const short = row(new Array(30).fill(.5).map((margin, k) => k >= 10 && k < 20 ? UNJUDGED : margin));
  layJoggle(short, JOGGLE, 25);
  assert.ok(short.wave.every(value => value === 0)); assert.equal(short.pairs[0][5], 0);
  assert.equal(seamsSaid(seamCounts(short)), '1 seam, plain, no stretch found without draft, 1 stretch not judged');
  // Sound all along, but with draft to spare only at either end (20 degrees in the middle: enough for the seam, not for waves).
  const thin = row(new Array(30).fill(.5), k => k >= 12 && k < 18 ? [Math.sin(20 * Math.PI / 180), 1] : [.9, 1]);
  layJoggle(thin, JOGGLE, 25);
  assert.ok(thin.wave.subarray(11, 19).every(value => value === 0) && Math.max(...thin.wave.subarray(0, 11)) > .9 && Math.max(...thin.wave.subarray(19)) > .9);
  // A face that narrows to half as it rises: 30 degrees of draft is enough where it does not, and not where it does.
  const narrow = row(new Array(30).fill(.5), k => [.5, k < 15 ? 1 : .5]);
  layJoggle(narrow, JOGGLE, 25);
  assert.ok(Math.max(...narrow.wave.subarray(0, 15)) > .9 && narrow.wave.subarray(14).every(value => value === 0));
  // Nothing kept to lay it by (seams judged without the wall): no joggle is laid, and none is said.
  const bare = handed(new Array(30).fill(0).map((_, k) => [[3 * k, 0, 0], [1, 0, 0], [0, 0, 1], .5]));
  layJoggle(bare, JOGGLE, 25);
  assert.equal(bare.wave, undefined); assert.equal(seamsSaid(seamCounts(bare)), '1 seam, all with draft');
  // No height, or a wall too thin for the land and the waves' run in (4 and 7.5 mm): plain.
  for (const [joggle, wall, why] of [[{ ...JOGGLE, height: 0 }, 25, ''], [JOGGLE, 11, ' (the land and the first wave do not fit in the wall)']]) { layJoggle(sound, joggle, wall); assert.ok(sound.wave.every(value => value === 0)); assert.equal(seamsSaid(seamCounts(sound)), `1 seam, plain${why}, all with draft`); }
  // A closed border, 40 places round a circle of 20 mm radius: four waves right round (125 mm), with no break.
  const ring = handed(Array.from({ length: 40 }, (_, k) => { const phi = -k * Math.PI / 20; return [[20 * Math.cos(phi), 20 * Math.sin(phi), 0], [Math.sin(phi), -Math.cos(phi), 0], [0, 0, 1], .5]; }));
  ring.next[39] = 0; ring.spare = Float32Array.from({ length: 80 }, (_, n) => n % 2 ? 1 : .9);
  layJoggle(ring, JOGGLE, 25);
  assert.equal(turns([...ring.wave, ring.wave[1]]), 8); assert.equal(ring.pairs[0][5], 1);
  for (let k = 0; k < 40; k++) assert.ok(Math.abs(ring.wave[k] - Math.sin(2 * Math.PI * 4 * k / 40)) < .02, `${k}: ${ring.wave[k]}`);
  // What the wall's judgement keeps for it: a straight seam square to its pulls has all there is to spare (less the
  // line's doubt); one with 15 degrees of draft is sound, and plain; one with 30, waved.
  const D = Math.PI / 180;
  for (const [draft, waved] of [[90, true], [30, true], [15, false]]) {
    const seams = handed(new Array(30).fill(0).map((_, k) => [[0, -3 * k, 0], [0, -1, 0], [0, 0, 1], Math.sin(draft * D) - SEAM_DRAFT]));
    judgeWall(seams, [-Math.sin(draft * D), 0, Math.cos(draft * D), 1, 0, 0], 25, 2);
    assert.ok([...seams.why].every(why => why === SEAM.sound));
    assert.ok(Math.abs(seams.spare[30] - Math.sin(draft * D) * Math.cos(LINE_DOUBT)) < 1e-3 && seams.spare[31] === 1, `${seams.spare[30]}`);
    layJoggle(seams, JOGGLE, 25);
    assert.equal(seamCounts(seams).joggled, waved ? 1 : 0, `${draft} degrees of draft`);
  }
  // A seam that twists against a piece is red in the wall: nothing to spare there.
  const twisted = handed(new Array(11).fill(0).map((_, k) => { const lean = (k - 5) * 9 * D; return [[0, -3 * k, 0], [0, -1, 0], [-Math.sin(lean), 0, Math.cos(lean)], .2]; }));
  judgeWall(twisted, [...unit([-1, .9, 0]), 1, 0, 0], 25, 2);
  const other = handed(new Array(11).fill(0).map((_, k) => { const lean = -(k - 5) * 9 * D; return [[0, -3 * k, 0], [0, -1, 0], [-Math.sin(lean), 0, Math.cos(lean)], .2]; }));
  judgeWall(other, [...unit([-1, .9, 0]), 1, 0, 0], 25, 2);
  const red = [twisted, other].find(seams => seams.why[5] === SEAM.twist);
  assert.ok(red && red.spare[10] === -1 && red.spare[11] === 0);
});

test('the ribbons with a joggle: a band for the land along the form where the seam is sound, the waves beyond it standing off the plain face by half their height and drawn as lighter and darker stripes; red stays plain and red', () => {
  const slate = [.4, .5, .6], red = [1, 0, 0], land = [.1, .9, .1], tone = .2;
  const seams = handed(new Array(30).fill(0).map((_, k) => [[3 * k, 0, 0], [1, 0, 0], [0, 0, 1], k >= 24 ? -.2 : .5]));
  seams.spare = Float32Array.from({ length: 60 }, (_, n) => n >= 48 ? (n % 2 ? 0 : -1) : n % 2 ? 1 : .9);
  layJoggle(seams, JOGGLE, 25);
  // 23 sound links: 22 of them waved (five faces each), and the last, between the stretch's end and the first red place, plain (two faces); 6 more plain among the red.
  const built = seamRibbons(seams, 25, 1.5, -1, slate, red, JOGGLE, land, tone), corners = [];
  assert.equal(built.faces, 23 * 5 + 6 * 2); assert.equal(built.positions.length, built.faces * 18);
  for (let c = 0; c < built.positions.length; c += 3) corners.push({ at: [...built.positions.subarray(c, c + 3)], colour: [...built.colours.subarray(c, c + 3)].map(value => +value.toFixed(3)) });
  // (The seam's face is the plane y = 0 here, its normal towards -y: a corner's y is how far the waves move it,
  // the other way; z how far out it is.)
  for (const corner of corners) {
    const fin = Math.round(corner.at[0] / 3), sound = fin < 24, [, y, z] = corner.at;
    if (!sound) { assert.deepEqual(corner.colour, red); assert.equal(y, 0); continue; }
    // Up to the land's edge (4 mm): flat, and either the land's colour or (the first corners beyond it) the seam's own.
    if (z <= 4 + 1e-6) assert.ok(Math.abs(y) < 1e-6, `moved on the land: ${JSON.stringify(corner)}`);
    if (z < 4 - 1e-6) assert.deepEqual(corner.colour, land);
    // Beyond where the waves have run in (11.5 mm): off the plain face by its fin's place on the wave, half the height at most.
    if (z > 11.5 - 1e-6) assert.ok(Math.abs(-y - seams.wave[fin] * 1.5) < 1e-5, JSON.stringify(corner));
    assert.ok(Math.abs(y) <= 1.5 + 1e-6);
    // Ridges lighter, hollows darker, by the same measure.
    if (z > 4 + 1e-6) for (let k = 0; k < 3; k++) assert.ok(Math.abs(corner.colour[k] - Math.min(1, Math.max(0, slate[k] - tone * y / 1.5))) < 2e-3, JSON.stringify(corner));
  }
  const off = corners.map(corner => corner.at[1]);
  assert.ok(Math.max(...off) > 1.45 && Math.min(...off) < -1.45);
  // The rows a waved face is cut at: the form, the land's edge, three as the waves run in, the wall.
  assert.deepEqual([...new Set(corners.filter(corner => Math.round(corner.at[0] / 3) === 5).map(corner => +corner.at[2].toFixed(3)))].sort((p, q) => p - q), [0, 4, 6.5, 9, 11.5, 25]);
  // No land: one face fewer each. No waves laid for this joggle, or none given: the plain ribbons, as before.
  assert.equal(seamRibbons(seams, 25, 1.5, -1, slate, red, { ...JOGGLE, land: 0 }, land, tone).faces, 23 * 4 + 6);
  assert.equal(seamRibbons(seams, 25, 1.5, -1, slate, red).faces, 29);
  // With a piece out that is not this seam's: nothing.
  assert.equal(seamRibbons(seams, 25, 1.5, 4, slate, red, JOGGLE, land, tone).faces, 0);
});

// --- Where three pieces or more meet (`judgeMeetings`), and seams whose faces cross in the wall (`judgeCrossings`). ---
const { judgeMeetings, judgeCrossings, seamFault, MEET } = await load('matrix-seams');
const D = Math.PI / 180;
/** A pull leaning `lean` degrees from straight up (+z), towards the direction `towards` degrees round from +x. */
const leant = (lean, towards) => [Math.sin(lean * D) * Math.cos(towards * D), Math.sin(lean * D) * Math.sin(towards * D), Math.cos(lean * D)];
/** A flat round face (z = 0, facing up) of scattered points, each given to a piece by `of(x, y)`. */
function round(radius, spacing, of, seed = 7) {
  const next = random(seed), points = [], piece = [];
  for (let x = -radius; x <= radius; x += spacing) for (let y = -radius; y <= radius; y += spacing) {
    const px = x + (next() - .5) * spacing * .8, py = y + (next() - .5) * spacing * .8;
    if (Math.hypot(px, py) > radius) continue;
    points.push(px, py, 0, 0, 0, 1); piece.push(of(px, py));
  }
  return { points: Float32Array.from(points), piece: Uint8Array.from(piece) };
}
/** Pieces round the middle, parted along rays at these angles (degrees, rising): piece k lies between ray k and the next, counter-clockwise. */
const between = rays => (x, y) => { const a = (Math.atan2(y, x) / D + 720 - rays[0]) % 360; let k = 0; while (k + 1 < rays.length && a >= rays[k + 1] - rays[0]) k++; return k; };
/** Three equal pieces: piece k has its middle at 120 k degrees. */
const thirds = between([-60, 60, 180]);
/** The seams as they were judged before meetings and crossings: each as a pair, at the form and along the wall. */
const pairwise = (surface, piece, pulls, wall, spacing) => { const seams = findSeams(surface, piece, pulls, 0); judgeWall(seams, pulls, wall, spacing); countSeams(seams, spacing); return seams; };
/** How many fins within `reach` of the middle are sound, and how many are not. */
const about = (seams, reach) => { let sound = 0, red = 0; for (let n = 0; n < seams.why.length; n++) if (Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]) <= reach) { if (seams.fins[n * FIN + 9] >= 0) sound++; else red++; } return { sound, red }; };

test('three pieces that meet and each pull away from the place: the meeting is found, one line out from it gives every seam its draft, and the seams stay slate', () => {
  for (const spacing of [2, .7]) for (const seed of [7, 8, 9]) {
    const s = round(spacing > 1 ? 45 : 32, spacing, thirds, seed), pulls = [0, 1, 2].flatMap(k => leant(30, 120 * k));
    const seams = findSeams(seamSurface(s.points, spacing), s.piece, pulls, 25);
    assert.equal(seams.meetings.length, 1, `spacing ${spacing}, seed ${seed}`);
    const meeting = seams.meetings[0];
    assert.deepEqual(meeting.pieces, [0, 1, 2]);
    assert.equal(meeting.state, MEET.sound);
    assert.ok(Math.hypot(meeting.at[0], meeting.at[1]) < 2 * spacing, `the place is the middle: ${meeting.at}`);
    // The shared line is straight off the form here, by the evenness of the three; and the least draft on any of the
    // faces is what the plane of a ray and that line has against a pull 30 degrees towards its own side: sin 30 cos 30, less the doubt.
    assert.ok(meeting.line[2] > .995, `${meeting.line}`);
    assert.ok(meeting.margin > .2 && meeting.margin < Math.sin(30 * D) * Math.cos(30 * D) - SEAM_DRAFT + 1e-6, `${meeting.margin}`);
    assert.equal(meeting.pairs.length, 3);
    assert.ok([...seams.why].every(why => why === SEAM.sound));
    assert.deepEqual(seamCounts(seams), { seams: 3, stretches: 0, unjudged: 0, short: 0 });
    assert.equal(seamsSaid(seamCounts(seams)), '3 seams, all with draft');
    // The fins near the place are spoken for by the faces from the shared line.
    assert.ok(seams.zone.some(Boolean) && !seams.zone.every(Boolean));
  }
});

test('three pieces in a pinwheel: every seam has its draft as a pair, but each must lean the same way round, so no one line serves all three: the meeting has no draft, its seams are red there and it is said', () => {
  // Each piece is pulled 45 degrees towards its own clockwise edge. At that edge its pull lies in the plane of the
  // ray and straight up, so the seam there must lean over the piece beyond, by 6 degrees at least, for it to
  // lift off; and that piece, pulled away along its own edge, slides out from under. So every seam leans over the
  // piece clockwise of it: seen from above, the shared line would have to stand clockwise of all three rays at
  // once, and three directions that add up to nothing cannot all have it on one side. Straight up is the best
  // there is, and it leaves each piece no draft at all on its clockwise face.
  for (const spacing of [2, .7]) for (const seed of [7, 8, 9]) {
    const s = round(spacing > 1 ? 45 : 32, spacing, thirds, seed), pulls = [0, 1, 2].flatMap(k => leant(45, 120 * k - 60)), surface = seamSurface(s.points, spacing);
    // As pairs: all with draft, at the form and out along the wall (this is what was shown before meetings were judged).
    // (But for a fin or two that the wall's judgement turns red for the points' scatter, at Fine's spacing in one scattering of the six.)
    const pairs = pairwise(surface, s.piece, pulls, 25, spacing), whole = seamCounts(pairs).stretches === 0;
    assert.ok(spacing < 1 && seed === 9 ? !whole : whole, `spacing ${spacing}, seed ${seed}: ${seamsSaid(seamCounts(pairs))}`);
    assert.ok([...pairs.why].filter(why => why === SEAM.sound).length >= pairs.why.length - 3 && [...pairs.why].every(why => why === SEAM.sound || why === SEAM.twist));
    const seams = findSeams(surface, s.piece, pulls, 25), meeting = seams.meetings[0];
    assert.equal(seams.meetings.length, 1);
    assert.equal(meeting.state, MEET.draft);
    assert.ok(meeting.margin < -SEAM_DRAFT + 1e-6, `no draft at all, less the doubt: ${meeting.margin}`);
    // Red from the place as far as the run (half the wall, or twelve spacings), on all three seams; slate beyond.
    const run = Math.max(12 * spacing, 12.5), near = about(seams, run - spacing);
    assert.ok(near.red >= 9 && near.sound === 0, JSON.stringify(near));
    for (let n = 0; n < seams.why.length; n++) {
      const far = Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]);
      if (Math.abs(far - run) < spacing) continue;
      // (A fin the wall had turned red keeps its own reason.)
      assert.equal(seams.why[n], pairs.why[n] !== SEAM.sound ? pairs.why[n] : far <= run ? SEAM.meet : SEAM.sound, `fin ${n}, ${far.toFixed(1)} from the place`);
      if (far <= run && pairs.why[n] === SEAM.sound) { assert.equal(seams.fins[n * FIN + 9], -1); assert.deepEqual([...seams.spare.subarray(n * 2, n * 2 + 2)], [-1, 0]); }
    }
    assert.equal(seamCounts(seams).meetings, 1);
    assert.match(seamsSaid(seamCounts(seams)), /^3 seams, \d stretches without draft, 1 meeting without draft$/);
    if (!whole) continue;
    assert.deepEqual(seams.pairs.map(pair => pair.slice(0, 2).concat(pair.slice(3, 5))), [[0, 1, 1, 0], [0, 2, 1, 0], [1, 2, 1, 0]]);
    for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) assert.equal(seamFault(seams, a, b), SEAM.meet);
    assert.deepEqual(seamCounts(seams), { seams: 3, stretches: 3, unjudged: 0, short: 0, meetings: 1 });
    assert.equal(seamsSaid(seamCounts(seams)), '3 seams, 3 stretches without draft, 1 meeting without draft');
    assert.equal(seamsSaid(seamCounts(seams, 1), true), '2 seams round it, 2 stretches without draft, 1 meeting without draft');
    // The joggle stays plain there, and the ribbons are red.
    layJoggle(seams, JOGGLE, 25);
    for (let n = 0; n < seams.why.length; n++) if (seams.why[n] === SEAM.meet) assert.equal(seams.wave[n], 0);
  }
});

test('four pieces round one place are judged as three are; and pulls that lean over the place, where every pair fails too, give no line', () => {
  const quarters = between([-45, 45, 135, 225]), s = round(45, 2, quarters), surface = seamSurface(s.points, 2);
  const open = findSeams(surface, s.piece, [0, 1, 2, 3].flatMap(k => leant(30, 90 * k)), 25);
  assert.equal(open.meetings.length, 1);
  assert.deepEqual(open.meetings[0].pieces, [0, 1, 2, 3]);
  assert.equal(open.meetings[0].pairs.length, 4);
  assert.equal(open.meetings[0].state, MEET.sound);
  assert.equal(seamsSaid(seamCounts(open)), '4 seams, all with draft');
  const shut = findSeams(surface, s.piece, [0, 1, 2, 3].flatMap(k => leant(30, 90 * k + 180)), 25);
  assert.equal(shut.meetings[0].state, MEET.draft);
  assert.equal(about(shut, 20).sound, 0);
});

test('out along the wall: a meeting whose shared line cannot be joined with draft to a seam\'s own lean further along has no draft, though the place itself has', () => {
  // The three that open, as above. Then the far fins of the seam between pieces 0 and 1 are given a rise that
  // leans 55 degrees over piece 0 (as if that seam leant so further along): the face from the shared line to
  // there has no draft for piece 0, which is pulled towards its own side.
  const spacing = 2, s = round(45, spacing, thirds), pulls = [0, 1, 2].flatMap(k => leant(30, 120 * k)), surface = seamSurface(s.points, spacing);
  const judged = lean => {
    const seams = pairwise(surface, s.piece, pulls, 25, spacing);
    for (let n = 0; n < seams.why.length; n++) {
      const f = n * FIN;
      if (seams.of[n * 2] !== 0 || seams.of[n * 2 + 1] !== 1 || Math.hypot(seams.fins[f], seams.fins[f + 1]) < 12) continue;
      // (The seam runs along the ray at 60 degrees; piece 0's side of it is towards -30 degrees.)
      const over = [Math.cos(-30 * D), Math.sin(-30 * D), 0];
      for (let k = 0; k < 3; k++) seams.fins[f + 6 + k] = Math.sin(lean * D) * over[k] + (k === 2 ? Math.cos(lean * D) : 0);
    }
    judgeMeetings(seams, surface, s.piece, pulls, 25);
    return seams;
  };
  assert.equal(judged(0).meetings[0].state, MEET.sound);
  assert.equal(judged(10).meetings[0].state, MEET.sound);
  const leaning = judged(55);
  assert.equal(leaning.meetings[0].state, MEET.draft);
  assert.equal(about(leaning, 20).sound, 0);
});

test('a meeting that cannot be judged is red and said, never passed over: an island of a third piece on a border; a sliver of one all along it', () => {
  // Two pieces side by side, and a few points of a third on the border between them: its borders are too short to be seams.
  const spacing = 2, island = round(40, spacing, (x, y) => Math.hypot(x, y) < 2.4 ? 2 : x < 0 ? 0 : 1), up = [0, 0, 1];
  const seams = findSeams(seamSurface(island.points, spacing), island.piece, [...leant(30, 180), ...leant(30, 0), ...up], 25);
  assert.ok(seams.meetings.length >= 1 && seams.meetings.every(meeting => meeting.state === MEET.unjudged && meeting.pieces.join() === '0,1,2' && meeting.margin === UNJUDGED), JSON.stringify(seams.meetings));
  const near = about(seams, 12);
  assert.ok(near.sound === 0 && near.red >= 3, JSON.stringify(near));
  // (Not judged, each for the meeting or for a reason of its own from before: a line that could not be fitted past the island.)
  for (let n = 0; n < seams.why.length; n++) if (Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]) <= 12) { assert.equal(seams.fins[n * FIN + 9], UNJUDGED); assert.ok([SEAM.unmet, SEAM.few, SEAM.crooked, SEAM.short].includes(seams.why[n])); }
  assert.ok([...seams.why].filter(why => why === SEAM.unmet).length >= 3);
  const counts = seamCounts(seams);
  assert.ok(counts.unmet >= 1 && counts.unjudged >= 1 && !counts.meetings, JSON.stringify(counts));
  assert.match(seamsSaid(counts), /no stretch found without draft, \d stretch(es)? not judged, (.*, )?\d meetings? not judged$/);
  assert.doesNotMatch(seamsSaid(counts), /all with draft/);
  // Without the island the same two pieces have one seam, all with draft, and no meeting.
  const plain = round(40, spacing, x => x < 0 ? 0 : 1), two = findSeams(seamSurface(plain.points, spacing), plain.piece, [...leant(30, 180), ...leant(30, 0)], 25);
  assert.deepEqual(two.meetings, []);
  assert.equal(seamsSaid(seamCounts(two)), '1 seam, all with draft');
  // Three pieces that open, as in the first case, and a few points of a fourth beside the place: four pieces there
  // and three seams. Not judged, though the three seams go round as they should.
  const fourth = round(45, spacing, (x, y) => Math.hypot(x - 3, y) < 1.6 ? 3 : thirds(x, y)), crowded = findSeams(seamSurface(fourth.points, spacing), fourth.piece, [...[0, 1, 2].flatMap(k => leant(30, 120 * k)), ...up], 25);
  assert.ok(fourth.piece.includes(3) && crowded.meetings.some(meeting => meeting.pieces.join() === '0,1,2,3'));
  assert.ok(crowded.meetings.every(meeting => meeting.state === MEET.unjudged), JSON.stringify(crowded.meetings.map(meeting => [meeting.pieces, meeting.state])));
  assert.equal(about(crowded, 12).sound, 0);
  // A sliver of a third piece all along the border is no one place: not judged either.
  const sliver = round(40, spacing, x => x < -1.5 ? 0 : x < 1.5 ? 2 : 1), three = findSeams(seamSurface(sliver.points, spacing), sliver.piece, [...leant(30, 180), ...leant(30, 0), ...up], 25);
  assert.ok(three.meetings.length >= 1 && three.meetings.every(meeting => meeting.state === MEET.unjudged));
  assert.ok([...three.fins].filter((_, k) => k % FIN === 9).every(margin => margin < 0), 'no fin beside the sliver is slate');
});

/** Seams made by hand: each a pair of pieces and a row of fins [place, line, rise], sound, each fin's next the one after it. */
function rows(seamsGiven, spacing = 2) {
  const fins = [], of = [], next = [];
  for (const [pair, row] of seamsGiven) row.forEach((fin, k) => { next.push(k + 1 < row.length ? fins.length / FIN + 1 : -1); fins.push(...fin[0], ...fin[1], ...fin[2], .5); of.push(...pair); });
  const seams = { fins: Float32Array.from(fins), of: Uint8Array.from(of), why: new Uint8Array(of.length / 2), next: Int32Array.from(next), spare: new Float32Array(of.length).fill(.5), pairs: [], short: [] };
  countSeams(seams, spacing);
  return seams;
}
/** A straight row of fins along y at `x`, every 2 mm from `from` to `to`, all rising `lean` degrees from straight up towards +x. */
const along = (x, lean, from = -20, to = 20) => { const row = []; for (let y = from; y <= to; y += 2) row.push([[x, y, 0], [0, 1, 0], [Math.sin(lean * D), 0, Math.cos(lean * D)]]); return row; };
const crossed = seams => { judgeCrossings(seams, 25, 2); countSeams(seams, 2); return seams; };

test('two seams whose faces lean into each other and cross within the wall are red where they cross, both of them, and the crossing is told', () => {
  // Borders 10 mm apart, each face leaning 45 degrees towards the other: they cross 5 mm up, all along.
  const seams = crossed(rows([[[0, 1], along(-5, 45)], [[2, 3], along(5, -45)]]));
  assert.deepEqual(seams.crossings, [[0, 1, 2, 3]]);
  assert.ok([...seams.why].every(why => why === SEAM.cross));
  assert.ok([...seams.fins].filter((_, k) => k % FIN === 9).every(margin => margin === -1));
  assert.ok([...seams.spare].every((value, k) => value === (k % 2 ? 0 : -1)));
  assert.equal(seamFault(seams, 0, 1), SEAM.cross); assert.equal(seamFault(seams, 2, 3), SEAM.cross);
  assert.deepEqual(seamCounts(seams), { seams: 2, stretches: 2, unjudged: 0, short: 0, crossings: 1 });
  assert.equal(seamsSaid(seamCounts(seams)), '2 seams, 2 stretches without draft, 1 crossing in the wall');
  // Only where they cross: one of them runs on 40 mm past the other's end, and is slate there.
  const longer = crossed(rows([[[0, 1], along(-5, 45, -20, 60)], [[2, 3], along(5, -45)]]));
  assert.deepEqual(longer.crossings, [[0, 1, 2, 3]]);
  for (let n = 0; n < longer.why.length; n++) if (longer.of[n * 2] === 0) assert.equal(longer.why[n], longer.fins[n * FIN + 1] <= 22 ? SEAM.cross : SEAM.sound, `fin at y = ${longer.fins[n * FIN + 1]}`);
  // And the ribbons there are red.
  const ribbons = seamRibbons(longer, 25, 3);
  assert.ok(ribbons.colours.some((value, k) => k % 3 === 0 && value > .85) && ribbons.colours.some((value, k) => k % 3 === 0 && value < .5));
});

test('two seams that only run close do not cross: side by side 2 mm apart, leaning the same way, leaning apart, or leaning into each other but meeting beyond the wall', () => {
  for (const [gap, first, second, what] of [[1, 0, 0, 'upright, 2 mm apart'], [5, 30, 30, 'leaning the same way'], [1, -40, 40, 'leaning apart'], [12, 45, -45, 'meeting 17 mm along their faces\' 25'], [18, 45, -45, 'meeting beyond the wall']]) {
    const seams = crossed(rows([[[0, 1], along(-gap, first)], [[2, 3], along(gap, second)]]));
    // (Leaning 45 degrees into each other from 2 gap apart, the faces meet gap times root 2 along each: within a 25 mm wall for a gap under 17.7.)
    const meets = first === 45 && gap * Math.SQRT2 < 25;
    assert.deepEqual(seams.crossings, meets ? [[0, 1, 2, 3]] : [], what);
    assert.equal([...seams.why].every(why => why === SEAM.sound), !meets, what);
    if (!meets) assert.equal(seamsSaid(seamCounts(seams)), '2 seams, all with draft');
  }
});

test('one flat face met twice is no crossing; a seam that comes back on itself and crosses its own face is; fins that are red already are not tried', () => {
  // Two stretches of one seam in the plane x = 0, one rising straight up and one, 40 mm off and up the side of
  // something, lying along y back over it: the same flat face, and the two walls lap by 5 mm.
  const backOver = (from, to) => { const row = []; for (let z = from; z <= to; z += 2) row.push([[0, 40, z], [0, 0, 1], [0, -1, 0]]); return row; };
  const flatTwice = crossed(rows([[[0, 1], along(0, 0)], [[0, 1], backOver(2, 20)]]));
  assert.deepEqual(flatTwice.crossings, []);
  assert.ok([...flatTwice.why].every(why => why === SEAM.sound));
  // (Nudged out of the plane by the points' scatter, they would pierce each other: still one face.)
  const nudged = rows([[[0, 1], along(0, 0)], [[0, 1], backOver(2, 20)]]);
  for (let n = 0; n < nudged.why.length; n++) nudged.fins[n * FIN] += n % 2 ? .1 : -.1;
  assert.deepEqual(crossed(nudged).crossings, []);
  // The same seam's two borders 60 mm apart, leaning 60 degrees into each other, do not reach; 34 mm apart, they cross.
  assert.deepEqual(crossed(rows([[[0, 1], along(-30, 60)], [[0, 1], along(30, -60)]])).crossings, []);
  const itself = crossed(rows([[[0, 1], along(-17, 60)], [[0, 1], along(17, -60)]]));
  assert.deepEqual(itself.crossings, [[0, 1, 0, 1]]);
  assert.ok([...itself.why].every(why => why === SEAM.cross));
  assert.equal(seamsSaid(seamCounts(itself)), '1 seam, 2 stretches without draft, 1 crossing in the wall');
  // Faces of one seam that stand near each other at the form are never tried against each other, however they lean (that is the wall's judgement).
  assert.deepEqual(crossed(rows([[[0, 1], along(-3, 60)], [[0, 1], along(3, -60)]])).crossings, []);
  // A seam already red where the other would cross it claims no face there: nothing new is said.
  const red = rows([[[0, 1], along(-5, 45)], [[2, 3], along(5, -45)]]);
  for (let n = 0; n < red.why.length; n++) if (red.of[n * 2] === 2) { red.fins[n * FIN + 9] = -1; red.why[n] = SEAM.draft; }
  assert.deepEqual(crossed(red).crossings, []);
  assert.ok([...red.why].every((why, n) => why === (red.of[n * 2] === 2 ? SEAM.draft : SEAM.sound)));
  // The flat face is excused only for one seam with its pieces to the same sides. Its pieces the other way round
  // in the lapping part: the plaster there cannot be both, and it is a crossing.
  const turned = rows([[[0, 1], along(0, 0)], [[0, 1], backOver(2, 20).map(([at, t, rise]) => [at, t.map(v => -v), rise])]]);
  for (let n = 0; n < turned.why.length; n++) turned.fins[n * FIN] += n % 2 ? .1 : -.1;
  assert.deepEqual(crossed(turned).crossings, [[0, 1, 0, 1]]);
  // And two different seams are never excused, however shallow the angle: 2 mm apart, one upright and one leaning
  // 8 degrees into it, they meet 14 mm up, and the piece between them is pinched to nothing there.
  const shallow = crossed(rows([[[0, 1], along(-1, 8)], [[1, 2], along(1, 0)]]));
  assert.deepEqual(shallow.crossings, [[0, 1, 1, 2]]);
  assert.ok([...shallow.why].every(why => why === SEAM.cross));
  // (Leaning 8 degrees away from it, they never meet.)
  assert.deepEqual(crossed(rows([[[0, 1], along(-1, -8)], [[1, 2], along(1, 0)]])).crossings, []);
});

test('a sweep of two seams side by side, their gaps, leans, lengths and the whole turned at random: wherever their faces truly cross within the wall both are red there, and where they truly stay apart neither is', () => {
  // Two straight seams along y, at x = -gap/2 and +gap/2, rising at their leans in the xz plane, the second over
  // a stretch of y of its own. The truth is exact: seen along y each face is a line from the form out to the wall,
  // and the faces cross where those two lines do, over the stretch of y they share.
  const next = random(23);
  let cases = 0, truly = 0, slate = 0, told = 0, apart = 0, called = 0;
  for (let c = 0; c < 1500; c++) {
    const gap = 1 + next() * 34, lean = [-75 + next() * 150, -75 + next() * 150];
    const from = -51 + 2 * Math.floor(next() * 40), to = Math.min(from + 4 + 2 * Math.floor(next() * 20), 61);
    // (The second row at odd millimetres, the first at even: the stretch they share is never exactly nothing.)
    const first = along(-gap / 2, lean[0]), second = along(gap / 2, lean[1], from, to);
    // Where the two lines cross, as a share of the wall along each (0 at the form, 1 at the wall).
    const s0 = [Math.sin(lean[0] * D) * 25, Math.cos(lean[0] * D) * 25], s1 = [Math.sin(lean[1] * D) * 25, Math.cos(lean[1] * D) * 25];
    const det = s0[0] * -s1[1] - s0[1] * -s1[0], a = -gap * s1[1] / det, b = -gap * s0[1] / det;
    const shared = Math.min(20, to) - Math.max(-20, from);
    const crosses = shared > 0 && a > .01 && a < .99 && b > .01 && b < .99, clear = shared < 0 || !(a > -.02 && a < 1.02 && b > -.02 && b < 1.02);
    // The whole turned and moved at random: the truth does not change.
    const turn = unit([next() - .5, next() - .5, next() - .5]), angle = next() * Math.PI * 2, shift = [next() * 100 - 50, next() * 100 - 50, next() * 100 - 50];
    const spin = v => { const c = Math.cos(angle), s = Math.sin(angle), k = turn, d = dot(k, v), x = cross(k, v); return [0, 1, 2].map(i => v[i] * c + x[i] * s + k[i] * d * (1 - c)); };
    const placed = row => row.map(([at, t, rise]) => [spin(at).map((v, i) => v + shift[i]), spin(t), spin(rise)]);
    const seams = crossed(rows([[[0, 1], placed(first)], [[1, 2], placed(second)]]));
    cases++;
    if (crosses) {
      truly++;
      if (seams.crossings.length) told++;
      // Each fin whose face (to the next fin, or from the one before) runs over the stretch the two share: red.
      const ys = [first.map(fin => fin[0][1]), second.map(fin => fin[0][1])], span = [[-20, 20], [from, to]];
      for (let n = 0, row = 0, k = 0; n < seams.why.length; n++, k++) {
        if (k === ys[row].length) { row++; k = 0; }
        const y = ys[row][k], other = span[1 - row], over = (lo, hi) => Math.min(hi, other[1]) - Math.max(lo, other[0]) > 0;
        if ((k + 1 < ys[row].length && over(y, ys[row][k + 1])) || (k > 0 && over(ys[row][k - 1], y))) if (!(seams.fins[n * FIN + 9] < 0)) { slate++; break; }
      }
    } else if (clear) { apart++; if (seams.crossings.length || [...seams.why].some(why => why !== SEAM.sound)) called++; }
  }
  assert.equal(slate, 0, `${slate} of ${truly} crossings left a seam slate where they cross`);
  assert.equal(told, truly);
  assert.equal(called, 0, `${called} of ${apart} pairs that stay apart were called a crossing`);
  assert.ok(cases === 1500 && truly > 200 && apart > 600, JSON.stringify({ cases, truly, apart }));
});

test('the ribbons of a sound meeting lying close together are not taken for a crossing: as drawn they pass through each other beside it, and the faces from the shared line do not', () => {
  // Three pieces round one place, parted along rays at 101, 274 and 348 degrees; each pair has its draft and so has
  // the meeting. Each seam's own lean is its own, so two of the ribbons as drawn start from the same place and
  // pass through each other within a few millimetres of it.
  const spacing = 2, rays = [101.4, 273.6, 348], pulls = [[-.27, .004, .963], [.654, -.533, .537], [.219, .243, .945]].flatMap(unit);
  let passed = 0;
  for (const seed of [52515, 7, 8, 9, 10]) {
    const s = round(45, spacing, between(rays), seed), surface = seamSurface(s.points, spacing);
    // Tried as they are drawn, with no word of the meeting:
    const drawn = pairwise(surface, s.piece, pulls, 25, spacing);
    judgeCrossings(drawn, 25, spacing);
    if (drawn.crossings.length) passed++;
    // As judged: the meeting is sound, and nothing crosses.
    const seams = findSeams(surface, s.piece, pulls, 25);
    assert.equal(seams.meetings.length, 1, `seed ${seed}`);
    assert.equal(seams.meetings[0].state, MEET.sound, `seed ${seed}`);
    assert.deepEqual(seams.crossings, [], `seed ${seed}`);
    assert.ok([...seams.why].every(why => why !== SEAM.cross && why !== SEAM.meet && why !== SEAM.unmet));
  }
  assert.ok(passed >= 1, 'in no scattering did the ribbons as drawn pass through each other: the case shows nothing');
});

test('beside a meeting the joggle stays plain: no wave is laid on the fins the shared line speaks for, and waves run on beyond them', () => {
  const spacing = 2, s = round(90, spacing, thirds), pulls = [0, 1, 2].flatMap(k => leant(50, 120 * k));
  const seams = findSeams(seamSurface(s.points, spacing), s.piece, pulls, 25);
  assert.equal(seams.meetings[0].state, MEET.sound);
  layJoggle(seams, JOGGLE, 25);
  let inside = 0, waved = 0;
  for (let n = 0; n < seams.why.length; n++) { if (seams.zone[n]) { inside++; assert.equal(seams.wave[n], 0, `fin ${n}`); } else if (seams.wave[n] !== 0) waved++; }
  assert.ok(inside >= 9 && waved >= 20, `${inside} beside the meeting, ${waved} on waves`);
  assert.deepEqual(seams.pairs.map(pair => pair[5]), [1, 1, 1]);
  // (Were they not held plain, waves would be laid right up to the place: the fins there have the draft to spare.)
  seams.zone.fill(0); layJoggle(seams, JOGGLE, 25);
  assert.ok([...seams.wave].some((value, n) => value !== 0 && Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]) < 20));
});

test('a sweep of three pieces round one place, their borders and pulls at random: no meeting that truly has no line is left slate at the place, on any seam; and of those with draft well to spare few are red', { timeout: 60_000 }, () => {
  // The truth at the place, with the exact rays: the most that the worst-off seam can have over every line within
  // 60 degrees of straight off the form (a seam's face there is the plane of its ray and the line).
  const truth = (rays, pulls) => {
    let best = -Infinity;
    for (let lean = 0; lean <= 60; lean += 1) for (let turn = 0; turn < 360; turn += lean ? 3 : 360) {
      const line = leant(lean, turn);
      let worst = Infinity;
      rays.forEach((ray, k) => {
        // The seam along ray k parts piece k (to its left, counter-clockwise) from the piece before (to its right).
        const t = [Math.cos(ray * D), Math.sin(ray * D), 0];
        let n = unit(cross(line, t));
        if (dot(n, [-t[1], t[0], 0]) < 0) n = n.map(value => -value);
        worst = Math.min(worst, dot(n, pulls[k]), -dot(n, pulls[(k + 2) % 3]));
      });
      best = Math.max(best, worst);
    }
    return best;
  };
  const next = random(11);
  let cases = 0, none = 0, slate = 0, spare = 0, spareRed = 0, sound = 0;
  for (const [spacing, count] of [[2, 260], [.7, 90]]) for (let c = 0; c < count; c++) {
    let rays;
    do { rays = [next() * 360, next() * 360, next() * 360].sort((a, b) => a - b); } while (rays[1] - rays[0] < 40 || rays[2] - rays[1] < 40 || rays[0] + 360 - rays[2] < 40);
    // (Each pull leans towards its own piece's side, more or less: at random, nearly every case fails pair by pair.)
    const pulls = [0, 1, 2].map(k => leant(10 + next() * 50, (rays[k] + (k < 2 ? rays[k + 1] : rays[0] + 360)) / 2 + (next() - .5) * 200));
    const s = round(spacing > 1 ? 45 : 32, spacing, between(rays), Math.floor(next() * 1e6));
    const seams = findSeams(seamSurface(s.points, spacing), s.piece, pulls.flat(), 25), real = truth(rays, pulls);
    cases++;
    assert.equal(seams.meetings.length, 1);
    if (seams.meetings[0].state === MEET.sound) sound++;
    if (real < SEAM_DRAFT) {
      none++;
      // Each seam's fins within six spacings of the place: all red.
      const near = [0, 0, 0], red = [0, 0, 0];
      for (let n = 0; n < seams.why.length; n++) if (Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]) <= 6 * spacing) { const k = seams.of[n * 2] + seams.of[n * 2 + 1] - 1; near[k]++; if (seams.fins[n * FIN + 9] < 0) red[k]++; }
      if (seams.meetings[0].state === MEET.sound || red.some((count, k) => count < near[k])) slate++;
    } else if (real > Math.sin(14 * D)) { spare++; if (seams.meetings[0].state !== MEET.sound) spareRed++; }
  }
  assert.equal(slate, 0, `${slate} of ${none} meetings with no line were left slate`);
  assert.ok(cases === 350 && none > 200 && sound > 40 && spare > 30, JSON.stringify({ cases, none, sound, spare, spareRed }));
  // (With 14 degrees or more at the place, 5 and the 9 of doubt: red for what lies further out, or for caution.)
  assert.ok(spareRed <= 5, `${spareRed} of ${spare}`);
});

test('the faces that run in from a meeting\'s shared line are tried as well: against a seam that leans across one of them, and against each other away from the line', () => {
  /** A row of fins out from the middle along the direction `turn` degrees round, every 2 mm from 2 to 30, rising straight up; from 24 mm on, `rise`. */
  const ray = (turn, rise = [0, 0, 1]) => { const row = []; for (let d = 2; d <= 30; d += 2) row.push([[d * Math.cos(turn * D), d * Math.sin(turn * D), 0], [Math.cos(turn * D), Math.sin(turn * D), 0], d >= 24 ? rise : [0, 0, 1]]); return row; };
  /** Tells the seams of a sound meeting at the middle, its line straight up: each of `pairs` runs in from the fin 24 mm out, and the fins nearer are spoken for. */
  const met = (seams, pairs) => {
    seams.zone = new Uint8Array(seams.why.length);
    const ends = pairs.map(([a, b]) => { let end = -1; for (let n = 0; n < seams.why.length; n++) if (seams.of[n * 2] === a && seams.of[n * 2 + 1] === b) { const far = Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]); if (Math.abs(far - 24) < .1) end = n; else if (far < 24) seams.zone[n] = 1; } return end; });
    seams.meetings = [{ at: [0, 0, 0], out: [0, 0, 1], line: [0, 0, 1], pieces: [...new Set(pairs.flat())].sort(), pairs, ends, far: pairs.map(() => 24), state: MEET.sound, margin: .3 }];
    return seams;
  };
  // A seam between pieces 3 and 4 runs beside the meeting's seam, 6 mm off, from 4 to 20 mm out, and leans 45
  // degrees over it: it passes through the face that runs in from the shared line, 6 mm up. (The fins' own
  // ribbon there is spoken for, and is not tried: only the meeting's face can find this.)
  const beside = lean => { const row = []; for (let x = 4; x <= 20; x += 2) row.push([[x, 6, 0], [1, 0, 0], [0, -Math.sin(lean * D), Math.cos(lean * D)]]); return row; };
  const over = crossed(met(rows([[[0, 1], ray(0)], [[3, 4], beside(45)]]), [[0, 1]]));
  assert.deepEqual(over.crossings, [[0, 1, 3, 4]]);
  for (let n = 0; n < over.why.length; n++) {
    // Red: the other seam, and the meeting's seam from the place as far as the fin its face runs to; slate beyond.
    const far = Math.hypot(over.fins[n * FIN], over.fins[n * FIN + 1]);
    assert.equal(over.why[n], over.of[n * 2] === 3 || far < 24.1 ? SEAM.cross : SEAM.sound, `fin ${n}`);
  }
  // Upright beside it, the same seam crosses nothing.
  const clear = crossed(met(rows([[[0, 1], ray(0)], [[3, 4], beside(0)]]), [[0, 1]]));
  assert.deepEqual(clear.crossings, []);
  assert.ok([...clear.why].every(why => why === SEAM.sound));
  // Two seams of one meeting, 40 degrees apart, whose own leans 24 mm out fall 60 degrees towards each other: the
  // two faces from the shared line cross between there, well away from the line they share.
  const fallen = turn => [Math.sin(60 * D) * Math.cos(turn * D), Math.sin(60 * D) * Math.sin(turn * D), Math.cos(60 * D)];
  const closing = crossed(met(rows([[[0, 1], ray(0, fallen(90))], [[0, 2], ray(40, fallen(-50))]]), [[0, 1], [0, 2]]));
  assert.deepEqual(closing.crossings, [[0, 1, 0, 2]]);
  assert.ok([...closing.why].every((why, n) => why === (Math.hypot(closing.fins[n * FIN], closing.fins[n * FIN + 1]) < 24.1 ? SEAM.cross : why)));
  assert.ok([...closing.why].filter(why => why === SEAM.cross).length >= 24);
  // Upright all along, they share the line and nothing else: no crossing.
  const open = crossed(met(rows([[[0, 1], ray(0)], [[0, 2], ray(40)]]), [[0, 1], [0, 2]]));
  assert.deepEqual(open.crossings, []);
  assert.ok([...open.why].every(why => why === SEAM.sound));
});

test('a seam of a sound meeting with no sound fin far enough along to run its face to is not left slate by the place: its fins there are red and not judged', () => {
  // The reviewer's case: three pieces that meet and pull away from the place; the seam between pieces 1 and 2
  // leans 55 degrees over piece 1 from 3 mm out, and from 11.5 mm on it is red as a pair. Its face from the
  // shared line could only be judged at the place, never out along the wall: no sound fin stands far enough along
  // for it to run to. The fins between, sound as a pair, used to be left slate there.
  const spacing = 2, s = round(45, spacing, thirds), pulls = [0, 1, 2].flatMap(k => leant(30, 120 * k)), surface = seamSurface(s.points, spacing);
  const over = [Math.cos(-30 * D), Math.sin(-30 * D), 0];
  for (const lean of [55, 0]) {
    const seams = pairwise(surface, s.piece, pulls, 25, spacing);
    for (let n = 0; n < seams.why.length; n++) {
      const f = n * FIN, far = Math.hypot(seams.fins[f], seams.fins[f + 1]);
      if (seams.of[n * 2] !== 0 || seams.of[n * 2 + 1] !== 1) continue;
      if (far >= 11.5) { seams.fins[f + 9] = -1; seams.why[n] = SEAM.draft; continue; }
      if (far >= 3) for (let k = 0; k < 3; k++) seams.fins[f + 6 + k] = Math.sin(lean * D) * over[k] + (k === 2 ? Math.cos(lean * D) : 0);
    }
    judgeMeetings(seams, surface, s.piece, pulls, 25);
    countSeams(seams, spacing);
    const meeting = seams.meetings[0], k = meeting.pairs.findIndex(([a, b]) => a === 0 && b === 1);
    assert.equal(meeting.state, MEET.sound, `lean ${lean}`);
    assert.equal(meeting.ends[k], -1, `lean ${lean}`);
    let near = 0;
    for (let n = 0; n < seams.why.length; n++) {
      if (seams.of[n * 2] !== 0 || seams.of[n * 2 + 1] !== 1 || Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]) >= 11.5) continue;
      near++;
      assert.ok(!(seams.fins[n * FIN + 9] >= 0), `lean ${lean}: fin ${n} is slate`);
      assert.equal(seams.why[n], SEAM.unmet); assert.equal(seams.zone[n], 0);
    }
    assert.ok(near >= 2, `${near}`);
    // (One red stretch with the fins beyond, which have no draft; the other two seams are as they were.)
    assert.deepEqual(seams.pairs.find(([a, b]) => a === 0 && b === 1).slice(3, 5), [1, 0]);
    assert.ok([...seams.why].every((why, n) => seams.of[n * 2] === 0 && seams.of[n * 2 + 1] === 1 || why === SEAM.sound));
  }
});

test('one seam meeting its own face again at a slant under ten degrees is a crossing where it passes through: one flat face is one only within a spacing of one plane', () => {
  // The reviewer's case: a second stretch of the same seam, its pieces to the same sides, turned 5 or 9 degrees,
  // passes through the first's plane 17 mm out: beyond that a thin wedge is on piece 1's side of one face and
  // piece 2's of the other. At 0 degrees it is the same face, lapping.
  const backOver = turn => { const row = []; for (let z = 2; z <= 20; z += 2) row.push([[-23 * Math.sin(turn * D), 40, z], [0, 0, 1], [Math.sin(turn * D), -Math.cos(turn * D), 0]]); return row; };
  for (const [turn, crosses] of [[0, false], [5, true], [9, true], [12, true]]) {
    const seams = crossed(rows([[[0, 1], along(0, 0)], [[0, 1], backOver(turn)]]));
    assert.deepEqual(seams.crossings, crosses ? [[0, 1, 0, 1]] : [], `turned ${turn}`);
  }
});

test('a crossing that passes only across the middle of two faces, through neither\'s sides, is found by the cut across each face', () => {
  // Two short faces, each twisted along its cut (its two risers lean very differently), pass through each other
  // only where the folds of the two ribbons as drawn meet: none of the four sides of either passes through the other.
  const given = [[[0, 1], [[[1.235644405707717, 0, 0], [0, 1, 0], [0.8969167131183473, -0.12393954550269985, 0.42447543955989325]], [[0.9557001236826181, 4, 0], [0, 1, 0], [-0.20227660105842477, 0.24071961390593308, 0.9492830158310163]]]],
    [[1, 2], [[[2.7336748596280813, 0.9734163777902722, 4.202566221356392], [-0.8759813746056488, -0.13350540035343858, 0.4635007437108015], [-0.96433327518796, 0.02469220301464593, -0.2635367706327635]], [[-0.770250638794514, 0.4393947763765179, 6.056569196199598], [-0.8759813746056488, -0.13350540035343858, 0.4635007437108015], [-0.300586321231394, 0.6957520737149339, -0.652362564384213]]]]];
  assert.deepEqual(crossed(rows(given)).crossings, [[0, 1, 1, 2]]);
});

test('two faces from one meeting\'s shared line that pass through each other close by the line are a crossing: they are tried from a tenth of the way along, not from half', () => {
  // Two seams 24 degrees apart round a sound meeting; their faces run in from a line leaning 25 degrees, and the
  // nearer one's riser 24 mm out leans across towards the other. They pass through each other within the first
  // half of the faces' width from the line, and nowhere else.
  const line = [0.30787868276651853, -0.2725801469483134, 0.911543076430066];
  const arms = [[[0, 1], 316.4065447077155, [0.5480085800715274, -0.6944922569899022, 0.4662264483585846]], [[1, 2], 340.32391376793385, [-0.1400592468589038, -0.5602562501153643, 0.8163922718742422]]];
  const fins = [], of = [], next = [], ends = [];
  for (const [pair, turn, rise] of arms) for (let d = 2; d <= 24; d += 2) {
    next.push(d < 24 ? fins.length / FIN + 1 : -1); if (d === 24) ends.push(fins.length / FIN);
    fins.push(d * Math.cos(turn * D), d * Math.sin(turn * D), 0, Math.cos(turn * D), Math.sin(turn * D), 0, ...(d === 24 ? rise : [0, 0, 1]), .5); of.push(...pair);
  }
  const seams = { fins: Float32Array.from(fins), of: Uint8Array.from(of), why: new Uint8Array(of.length / 2), next: Int32Array.from(next), spare: new Float32Array(of.length).fill(.5), pairs: [], short: [] };
  seams.zone = Uint8Array.from({ length: seams.why.length }, (_, n) => ends.includes(n) ? 0 : 1);
  seams.meetings = [{ at: [0, 0, 0], out: [0, 0, 1], line, pieces: [0, 1, 2], pairs: arms.map(arm => arm[0]), ends, far: [24, 24], state: MEET.sound, margin: .3 }];
  const found = crossed(seams);
  assert.deepEqual(found.crossings, [[0, 1, 1, 2]]);
  assert.ok([...found.why].every(why => why === SEAM.cross));
});

test('a sweep of meetings whose seams turn their risers part way along: none is called sound where, with the exact rays and the ribbons as given, no line gives every face its draft at every millimetre out to the wall', { timeout: 60_000 }, () => {
  // The truth here is judged without the line's doubt (the rays are exact), at the place and at every millimetre
  // of height on the face from the line to each seam's end fin, against the line and against the fin's riser;
  // the line sought over a grid within 60 degrees, then closer. The rule judges four heights, with the doubt.
  const faced = (e, r, a, b) => {
    const up = dot(e, r), f = [e[0] - up * r[0], e[1] - up * r[1], e[2] - up * r[2]], size = Math.hypot(...f);
    if (!(size > 1e-6)) return -1;
    const n = cross(f.map(v => v / size), r);
    return Math.min(dot(n, a), -dot(n, b)) - SEAM_DRAFT;
  };
  const next = random(5), spacing = 2;
  let sound = 0, wrong = 0;
  for (let c = 0; c < 800; c++) {
    let rays;
    do { rays = [next() * 360, next() * 360, next() * 360].sort((a, b) => a - b); } while (rays[1] - rays[0] < 40 || rays[2] - rays[1] < 40 || rays[0] + 360 - rays[2] < 40);
    const pulls = [0, 1, 2].map(k => leant(next() * 50, (rays[k] + (k < 2 ? rays[k + 1] : rays[0] + 360)) / 2 + (next() - .5) * 120));
    const s = round(45, spacing, between(rays), Math.floor(next() * 1e6)), pair = Math.floor(next() * 3), from = 2 + next() * 10, twist = leant(next() * 70, next() * 360);
    const surface = seamSurface(s.points, spacing), seams = pairwise(surface, s.piece, pulls.flat(), 25, spacing), [A0, B0] = [[0, 1], [1, 2], [0, 2]][pair];
    for (let n = 0; n < seams.why.length; n++) if (seams.of[n * 2] === A0 && seams.of[n * 2 + 1] === B0 && Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]) >= from) for (let k = 0; k < 3; k++) seams.fins[n * FIN + 6 + k] = twist[k];
    judgeMeetings(seams, surface, s.piece, pulls.flat(), 25);
    const m = seams.meetings[0];
    if (!m || m.state !== MEET.sound) continue;
    sound++;
    const arms = m.pairs.map(([A, B], k) => {
      const ray = rays[A === 0 && B === 1 ? 1 : A === 1 ? 2 : 0], u = [Math.cos(ray * D), Math.sin(ray * D), 0], end = m.ends[k], f = end * FIN;
      // (The sense the seam's line runs in, by its fin nearest the place.)
      let near = -1;
      for (let n = 0; n < seams.why.length; n++) if (seams.of[n * 2] === A && seams.of[n * 2 + 1] === B && (near < 0 || Math.hypot(seams.fins[n * FIN], seams.fins[n * FIN + 1]) < Math.hypot(seams.fins[near * FIN], seams.fins[near * FIN + 1]))) near = n;
      const t = u.map(v => v * Math.sign(dot([...seams.fins.subarray(near * FIN + 3, near * FIN + 6)], u)));
      return { a: pulls[A], b: pulls[B], t, c: end >= 0 ? [seams.fins[f] - m.at[0], seams.fins[f + 1] - m.at[1], seams.fins[f + 2] - m.at[2]] : null, r: end >= 0 ? [...seams.fins.subarray(f + 6, f + 9)] : null };
    });
    const value = L => {
      let least = Infinity;
      for (const arm of arms) {
        least = Math.min(least, faced(arm.t, L, arm.a, arm.b));
        if (!arm.c) continue;
        const sense = Math.sign(dot(arm.c, arm.t));
        for (let h = 1; h <= 25; h++) { const e = [0, 1, 2].map(k => sense * (arm.c[k] + h * (arm.r[k] - L[k]))); least = Math.min(least, faced(e, L, arm.a, arm.b), faced(e, arm.r, arm.a, arm.b)); }
      }
      return least;
    };
    let best = -Infinity, bl = 0, bt = 0;
    for (let lean = 0; lean <= 60; lean += 3) for (let turn = 0; turn < 360; turn += lean ? 6 : 360) { const v = value(leant(lean, turn)); if (v > best) { best = v; bl = lean; bt = turn; } }
    for (let step = 2; step > .05; step /= 2) for (let again = 0; again < 6; again++) {
      let moved = false;
      for (const [dl, dt] of [[step, 0], [-step, 0], [0, step * 3], [0, -step * 3]]) { const l = Math.min(60, Math.max(0, bl + dl)), v = value(leant(l, bt + dt)); if (v > best) { best = v; bl = l; bt += dt; moved = true; } }
      if (!moved) break;
    }
    if (best < -.005) wrong++;
  }
  assert.equal(wrong, 0, `${wrong} of ${sound} meetings called sound have no line with draft at every height`);
  assert.ok(sound >= 60, `${sound}`);
});

test('a meeting on a curved form: a ball parted by longitude into three has two meetings, at its poles; pulled away from them both are sound, pulled round in a pinwheel neither is', () => {
  const spacing = 2, points = ball(50, spacing), piece = new Uint8Array(points.length / 6);
  for (let i = 0; i < piece.length; i++) piece[i] = thirds(points[i * 6], points[i * 6 + 1]);
  const surface = seamSurface(points, spacing);
  for (const [pulls, state] of [[[0, 1, 2].flatMap(k => leant(30, 120 * k)), MEET.sound], [[0, 1, 2].flatMap(k => leant(45, 120 * k - 60)), MEET.draft]]) {
    const seams = findSeams(surface, piece, pulls, 25);
    assert.equal(seams.meetings.length, 2);
    for (const meeting of seams.meetings) {
      assert.deepEqual(meeting.pieces, [0, 1, 2]);
      assert.ok(Math.abs(Math.abs(meeting.at[2]) - 50) < 2 * spacing && Math.abs(meeting.out[2]) > .99, `${meeting.at}`);
      assert.equal(meeting.state, state, `${meeting.at}`);
    }
  }
});
