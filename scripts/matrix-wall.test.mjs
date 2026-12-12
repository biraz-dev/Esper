import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's blocks, step 2, without the page (src/matrix-wall.ts; docs/matrix-blocks.md): how much plaster stands
// over each point, where the wall is under the least, the line's words, and the shells. The page is in
// matrix-preview.test.mjs, and the app in scripts/browser/matrix.spec.mjs.
const { measureWalls, wallPairs, buildWalls, shellDoubts, wallSaid, linearColour, WALL_END, WALL_DOUBT } = await load('matrix-wall');
const { EXPLODE, EXPLODE_STRIPES } = await load('matrix-explode');

/** A seeded random number from 0 to 1. */
function random(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

/** Two flat plates `gap` apart, facing each other (a slot in the form): the lower faces up, the upper down. Points
 * on a shaken lattice `spacing` apart over `side` square; `pieces`: the lower's piece and the upper's. */
function plates(gap, { side = 120, spacing = 3, pieces = [0, 1], seed = 1, shake = .3 } = {}) {
  const next = random(seed), out = [], piece = [], n = Math.floor(side / spacing);
  for (const [z, up, k] of [[0, 1, pieces[0]], [gap, -1, pieces[1]]]) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const tilt = .02 * (next() - .5);
    out.push(i * spacing + shake * spacing * (next() - .5), j * spacing + shake * spacing * (next() - .5), z + .2 * (next() - .5), tilt, -tilt, up);
    piece.push(k);
  }
  for (let i = 0; i < out.length; i += 6) { const l = Math.hypot(out[i + 3], out[i + 4], out[i + 5]); for (let c = 3; c < 6; c++) out[i + c] /= l; }
  return { points: Float32Array.from(out), piece: Uint8Array.from(piece), side, spacing, n };
}

/** Points on a ball of `radius`, a Fibonacci spiral, normals outward; piece by the sign of x. */
function ball(radius = 100, count = 6000) {
  const out = [], piece = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5)), x = r * Math.cos(a), z = r * Math.sin(a);
    out.push(x * radius, y * radius, z * radius, x, y, z); piece.push(x < 0 ? 0 : 1);
  }
  return { points: Float32Array.from(out), piece: Uint8Array.from(piece), spacing: radius * Math.sqrt(4 * Math.PI / count) };
}

const removal = more => ({ blocks: [], unresolved: [], order: [0, 1], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
  wall: 25, cell: 1, spacing: 1, samples: 100, lifted: 50, timings: {}, ...more });
/** Seams with no fins: a sound seam between 0 and 1 unless told otherwise. */
const seams = (pairs = [[0, 1, 10, 0, 0]], short = []) => ({ fins: new Float32Array(0), of: new Uint8Array(0), why: new Uint8Array(0), next: new Int32Array(0), pairs, short });
const colours = [[.2, .4, .6], [.6, .4, .2], [.3, .6, .3]];

test('a ball: the full wall everywhere, nothing shared, and the line says so', async () => {
  const { points, piece, spacing } = ball();
  const measure = measureWalls(points, piece, spacing, 25);
  assert.ok(measure.height.every(h => h === 25));
  assert.ok(measure.ends.every(end => end === WALL_END.full));
  assert.deepEqual(wallPairs(measure, points, piece, 15), []);
  const walls = await buildWalls({ points, piece, pieces: 2, spacing, wall: 25, least: 15, unit: 1, removal: removal(), seams: seams(), colours });
  assert.equal(wallSaid(walls), 'Wall: 25 mm all round');
  assert.deepEqual([...walls.why], [0, 0]);
  // Each piece's back: a tile a point, two triangles each, a wall off the surface and grown where the ball spreads it.
  const own = [0, 1].map(k => piece.filter(p => p === k).length);
  walls.shells.forEach((shell, k) => {
    assert.equal(shell.triangles, own[k] * 2);
    for (let v = 0; v < shell.positions.length; v += 3) { const r = Math.hypot(shell.positions[v], shell.positions[v + 1], shell.positions[v + 2]); assert.ok(r > 124 && r < 128, `a corner of the back at ${r}`); }
  });
});

test('the sweep: between two pieces, every point of a slot narrower than two walls is given half the slot, and flagged red wherever that is under the least; never thinned silently', async () => {
  // The step's main guarantee (question 10's pick: "flag under 15 mm; never thin a wall silently"). Slots from 4
  // to 60 wide, on shaken points, at three spacings. Away from the plates' edges (two spacings in) every point
  // must be measured to the slot's middle, within half a spacing, and called thin exactly when that is under 15.
  let thinSeen = 0, fullSeen = 0;
  for (const spacing of [2, 3, 4.5]) for (let gap = 4; gap <= 60; gap += 4) {
    const { points, piece, side } = plates(gap, { spacing, seed: gap * 7 + spacing * 100, side: 60 });
    const measure = measureWalls(points, piece, spacing, 25), pairs = wallPairs(measure, points, piece, 15);
    const expected = Math.min(25, gap / 2), margin = 2 * spacing;
    let interiorThin = 0;
    for (let i = 0; i < piece.length; i++) {
      const x = points[i * 6], y = points[i * 6 + 1];
      if (x < margin || y < margin || x > side - margin || y > side - margin) continue;
      const h = measure.height[i];
      if (gap < 50) {
        assert.equal(measure.ends[i], WALL_END.shared, `gap ${gap}, spacing ${spacing}: a point in the slot was not found to share it`);
        assert.ok(Math.abs(h - expected) <= spacing * .5 + .3, `gap ${gap}, spacing ${spacing}: ${h} for ${expected}`);
        assert.equal(measure.other[i], 1 - piece[i]);
      } else { assert.equal(h, 25); fullSeen++; }
      // (Called thin exactly where the wall is under the least: and never thicker than measured.)
      if (h < 15) { interiorThin++; thinSeen++; }
      if (gap / 2 < 15 - spacing) assert.ok(h < 15, `gap ${gap}: a wall of ${h} where the slot gives ${gap / 2}`);
    }
    const pair = pairs.find(p => p[0] === 0 && p[1] === 1);
    if (gap < 50) assert.ok(pair, `gap ${gap}: no pair`);
    if (interiorThin) {
      assert.ok(pair[3] >= interiorThin, 'every thin point is counted');
      const walls = await buildWalls({ points, piece, pieces: 2, spacing, wall: 25, least: 15, unit: 1, removal: removal(), seams: seams(), colours });
      const said = wallSaid(walls);
      assert.match(said, /under 15 mm between pieces 1 and 2 .*marked red/);
      assert.doesNotMatch(said, /all round/);
      // Both pieces' shells are striped pale for it, and their thin points' backs are red.
      assert.deepEqual([...walls.why].map(bits => bits & WALL_DOUBT.thin), [WALL_DOUBT.thin, WALL_DOUBT.thin]);
      const red = EXPLODE_STRIPES[EXPLODE.stuck].map(c => Math.round(255 * c)), shell = walls.shells[0];
      let reds = 0;
      for (let v = 0; v < shell.colours.length; v += 3) if (shell.colours[v] === red[0] && shell.colours[v + 1] === red[1] && shell.colours[v + 2] === red[2]) reds++;
      assert.ok(reds >= interiorThin / 2 * 6, `gap ${gap}: only ${reds} red corners`);
    }
  }
  assert.ok(thinSeen > 1000 && fullSeen > 1000, `the sweep saw ${thinSeen} thin points and ${fullSeen} full`);
});

test('a core: one piece on both sides of a narrow slot is solid plaster across it, and nothing is flagged', async () => {
  const { points, piece, spacing } = plates(12, { pieces: [0, 0], side: 60 });
  const measure = measureWalls(points, piece, spacing, 25);
  assert.ok(measure.ends.some(end => end === WALL_END.core));
  assert.ok(!measure.ends.some(end => end === WALL_END.shared));
  const walls = await buildWalls({ points, piece, pieces: 1, spacing, wall: 25, least: 15, unit: 1, removal: removal({ order: [0] }), seams: seams([]), colours });
  assert.deepEqual(walls.pairs, []);
  assert.equal(walls.why[0], 0);
  assert.equal(wallSaid(walls), 'Wall: 25 mm all round; piece 1 is solid across a narrow place');
});

/** Flat faces sampled two ways: at `spacing` on a shaken lattice (as the check's points), and densely (a fifth of
 * that, unshaken) for the true figure. Each face: an origin, two directions along it (unit, square), its sizes
 * along them, its outward normal and its piece. */
function faces(list, spacing, seed = 1) {
  const next = random(seed), sample = (step, shake) => {
    const out = [], piece = [];
    for (const { origin, u, v, size, normal, k } of list) for (let a = step / 2; a < size[0]; a += step) for (let b = step / 2; b < size[1]; b += step) {
      const s = Math.min(size[0], Math.max(0, a + shake * step * (next() - .5))), t = Math.min(size[1], Math.max(0, b + shake * step * (next() - .5)));
      out.push(...[0, 1, 2].map(c => origin[c] + s * u[c] + t * v[c]), ...normal); piece.push(k);
    }
    return { points: Float32Array.from(out), piece: Uint8Array.from(piece) };
  };
  return { ...sample(spacing, .4), dense: sample(spacing / 5, 0) };
}
/** The true figure for each point: how far straight out its plaster goes, up to `wall`, before it is as near
 * another piece's surface as its own point (the densely sampled surfaces). */
function truth(points, piece, dense, wall) {
  const count = piece.length, out = new Float32Array(count).fill(wall);
  for (let i = 0; i < count; i++) {
    const p = points.subarray(i * 6, i * 6 + 6);
    for (let j = 0; j < dense.piece.length; j++) {
      if (dense.piece[j] === piece[i]) continue;
      const dx = dense.points[j * 6] - p[0], dy = dense.points[j * 6 + 1] - p[1], dz = dense.points[j * 6 + 2] - p[2], lean = dx * p[3] + dy * p[4] + dz * p[5];
      if (lean > 0) { const t = (dx * dx + dy * dy + dz * dz) / (2 * lean); if (t < out[i]) out[i] = t; }
    }
  }
  return out;
}
/** A rotation taking (x, y, z) to a turned frame, for a slot at an angle. */
const turned = (vector, [a, b]) => { const [x, y, z] = vector, y1 = y * Math.cos(a) - z * Math.sin(a), z1 = y * Math.sin(a) + z * Math.cos(a); return [x * Math.cos(b) + z1 * Math.sin(b), y1, -x * Math.sin(b) + z1 * Math.cos(b)]; };

test('the sweep: whatever the angle between two pieces\' surfaces (a crease of any opening, a slot at an angle, a fin), no place is said or drawn thicker than its true figure', async () => {
  // The step's main guarantee, from the reviewer's finding: a crease opening wider than 60 degrees was called
  // "25 mm all round" though its plaster was 7 mm to the middle 12 mm from its floor. Tolerance: a spacing and
  // a quarter (the other surface is known only at its points; the worst here is just over one spacing, at the
  // floor of a crease opening 170 degrees, where the two faces nearly lie as one).
  const spacing = 2.5, tolerance = spacing * 1.25, wall = 25, least = 15;
  const shapes = [];
  for (let degrees = 20; degrees <= 170; degrees += 10) {
    const a = degrees * Math.PI / 180;
    shapes.push([`a crease opening ${degrees} degrees`, [
      { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], size: [60, 40], normal: [0, 0, 1], k: 0 },
      { origin: [0, 0, 0], u: [Math.cos(a), 0, Math.sin(a)], v: [0, 1, 0], size: [60, 40], normal: [Math.sin(a), 0, -Math.cos(a)], k: 1 }]]);
  }
  for (const gap of [8, 20, 34]) {
    const turn = [.6, -.9], frame = vector => turned(vector, turn);
    shapes.push([`a slot ${gap} wide at an angle`, [
      { origin: frame([0, 0, 0]), u: frame([1, 0, 0]), v: frame([0, 1, 0]), size: [50, 40], normal: frame([0, 0, 1]), k: 0 },
      { origin: frame([0, 0, gap]), u: frame([1, 0, 0]), v: frame([0, 1, 0]), size: [50, 40], normal: frame([0, 0, -1]), k: 1 }]]);
  }
  // A fin 4 thick and 20 high standing on a floor, its two sides and the floor beside each in two pieces.
  shapes.push(['a fin', [
    { origin: [-40, 0, 0], u: [1, 0, 0], v: [0, 1, 0], size: [38, 40], normal: [0, 0, 1], k: 0 },
    { origin: [2, 0, 0], u: [1, 0, 0], v: [0, 1, 0], size: [38, 40], normal: [0, 0, 1], k: 1 },
    { origin: [-2, 0, 0], u: [0, 0, 1], v: [0, 1, 0], size: [20, 40], normal: [-1, 0, 0], k: 0 },
    { origin: [2, 0, 0], u: [0, 0, 1], v: [0, 1, 0], size: [20, 40], normal: [1, 0, 0], k: 1 },
    { origin: [-2, 0, 20], u: [1, 0, 0], v: [0, 1, 0], size: [2, 40], normal: [0, 0, 1], k: 0 },
    { origin: [0, 0, 20], u: [1, 0, 0], v: [0, 1, 0], size: [2, 40], normal: [0, 0, 1], k: 1 }]]);
  let thin = 0, worst = 0;
  for (const [name, list] of shapes) {
    const { points, piece, dense } = faces(list, spacing, name.length), measure = measureWalls(points, piece, spacing, wall), real = truth(points, piece, dense, wall);
    const walls = await buildWalls({ points, piece, pieces: 2, spacing, wall, least, unit: 1, removal: removal(), seams: seams(), colours });
    const at = [0, 0], said = wallSaid(walls);
    let least2 = wall;
    for (let i = 0; i < piece.length; i++) {
      const h = measure.height[i], k = piece[i], o = i * 6;
      worst = Math.max(worst, h - real[i]);
      assert.ok(h <= real[i] + tolerance, `${name}: a place said ${h.toFixed(2)} thick, truly ${real[i].toFixed(2)}`);
      // Drawn: its back's tile stands that far out, no further.
      const shell = walls.shells[k], v = at[k] * 18;
      at[k]++;
      let out = 0;
      for (let c = 0; c < 6; c++) out += ((shell.positions[v + c * 3] - points[o]) * points[o + 3] + (shell.positions[v + c * 3 + 1] - points[o + 1]) * points[o + 4] + (shell.positions[v + c * 3 + 2] - points[o + 2]) * points[o + 5]) / 6;
      assert.ok(Math.abs(out - h) < 1e-3, `${name}: drawn ${out} for ${h}`);
      if (real[i] < least - tolerance) { assert.ok(h < least, `${name}: truly ${real[i].toFixed(2)}, not flagged`); thin++; }
      least2 = Math.min(least2, real[i]);
    }
    // Said: where any place is truly under the least, the line says so, and never "all round" where it is short.
    if (least2 < least - tolerance) assert.match(said, /under 15 mm between pieces 1 and 2/, name);
    if (least2 < wall - tolerance) assert.doesNotMatch(said, /all round/, name);
    for (const pair of walls.pairs) assert.ok(pair[2] <= least2 + tolerance, `${name}: said ${pair[2]} at the least, truly ${least2}`);
  }
  assert.ok(thin > 500, `only ${thin} thin places in the sweep`);
  assert.ok(worst <= tolerance, `worst ${worst}`);
});

test('a thin part of the form: its two faces look away from each other, and each has its full wall', () => {
  // A thin part (a slab 4 thick, normals out of either face): its two faces look away from each other.
  const slab = plates(4, { side: 40 });
  for (let i = 0; i < slab.points.length; i += 6) slab.points[i + 5] = -slab.points[i + 5];
  assert.ok(measureWalls(slab.points, slab.piece, slab.spacing, 25).ends.every(end => end === WALL_END.full));
});

test('a doubtful piece never gets a sound-looking shell, and a piece that stays gets none', async () => {
  // Every mix of the check's answer, the seams and a thin wall, for three pieces: a shell is plain only where the
  // piece slides, the check is certain of it, all its seams are sound and its wall is whole.
  const { points, piece, spacing } = ball(100, 3000);
  for (let n = 0; n < points.length / 6; n++) piece[n] = points[n * 6] < -30 ? 0 : points[n * 6] < 30 ? 1 : 2;
  // (A pale corner: the stripes' near-white, lit as the back is lit: grey and bright, unlike any piece's colour here.)
  const isPale = (c, v) => c[v] > 120 && Math.abs(c[v] - c[v + 1]) < 8 && Math.abs(c[v + 1] - c[v + 2]) < 12;
  const checks = [removal({ order: [0, 1, 2] }), removal({ anyOrder: false, sure: false, order: [0, 1, 2], unresolved: [[1, 2, .1, 0]] }),
    removal({ anyOrder: false, sure: false, order: null, blocks: [[0, 1, 1], [1, 0, 1]], stuck: [0, 1], behind: [] })];
  const seamSets = [seams([[0, 1, 10, 0, 0], [1, 2, 10, 0, 0]]), seams([[0, 1, 10, 1, 0], [1, 2, 10, 0, 0]]), seams([[0, 1, 10, 0, 0], [1, 2, 10, 0, 2]]), seams([[0, 1, 10, 0, 0]], [[1, 2]]), undefined];
  for (const check of checks) for (const seamsGiven of seamSets) {
    const walls = await buildWalls({ points, piece, pieces: 3, spacing, wall: 25, least: 15, unit: 1, removal: check, seams: seamsGiven, colours });
    for (let k = 0; k < 3; k++) {
      const stays = check.stuck.includes(k) || check.behind.includes(k);
      if (stays) { assert.equal(walls.shells[k], null, `piece ${k} stays and has a shell`); continue; }
      const shell = walls.shells[k];
      let pales = 0;
      for (let v = 0; v < shell.colours.length; v += 3) if (isPale(shell.colours, v)) pales++;
      const ownSeams = seamsGiven?.pairs.filter(p => p[0] === k || p[1] === k) ?? [], shortOwn = seamsGiven?.short.some(p => p[0] === k || p[1] === k);
      const doubtful = !seamsGiven || check.unresolved.some(([a, b]) => a === k || b === k) || ownSeams.some(p => p[3] > 0 || p[4] > 0) || shortOwn;
      assert.equal(walls.why[k] !== 0, doubtful, `piece ${k}: why ${walls.why[k]}`);
      if (doubtful) assert.ok(pales > shell.triangles * 3 / 5, `piece ${k} is in doubt and its shell is not striped (${pales} pale corners)`);
      else assert.equal(pales, 0);
    }
    const said = wallSaid(walls);
    if (check.stuck.length) assert.match(said, /no wall for pieces 1 and 2 \(they stay on the form\)/);
    if (walls.why.some((bits, k) => bits && walls.shells[k])) assert.match(said, /striped pale/);
  }
});

test('the line waits, and says no more than it has', () => {
  assert.equal(wallSaid(undefined), 'Wall: waits for the fine check');
  assert.equal(wallSaid(undefined, 'walls'), 'Wall: fetching…');
  const walls = { wall: 50, least: 30, unit: 2, pairs: [[0, 2, 36, 0, 0, 0, 0], [1, 2, 20, 5, 1, 2, 3], [0, 1, 10, 9, 4, 5, 6], [2, 3, 12, 1, 0, 0, 0]], cores: [0, 0, 0, 0],
    why: Uint8Array.of(4, 4, 4, 4), shells: [{}, {}, {}, {}], timings: {} };
  // (In millimetres, by the scene's millimetre; a measured wall rounded down, never up; the first two pairs and the count of the rest.)
  assert.equal(wallSaid(walls, '', at => at[0] === 1 ? 'Nose' : null),
    'Wall: under 15 mm between pieces 2 and 3 near Nose (10 mm at the least); between pieces 1 and 2 (5 mm at the least); and 1 more, marked red; down to 18 mm between pieces 1 and 3; pieces 1, 2, 3 and 4 striped pale (thin wall)');
  assert.deepEqual(shellDoubts(2, [EXPLODE.doubt, EXPLODE.slides], seams(), []), Uint8Array.of(WALL_DOUBT.check, 0));
  assert.deepEqual(linearColour('#ffffff'), [1, 1, 1]);
});
