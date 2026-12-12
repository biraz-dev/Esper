import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's mother mould, step 1, without the page (src/matrix-mother.ts; docs/matrix-mother.md): the two printed
// halves over the backs of three pieces or more, their parting, the raised buttons in the pieces' hollows, and each
// half's size against the printer. On the page: matrix-preview.test.mjs and scripts/browser/matrix.spec.mjs.
const { motherMould, motherFit, motherFits, motherOffsets, motherSaid, MOTHER_FACE, MOTHER_NOT, MOTHER_DRAFT, MOTHER_SKIN_MM, MOTHER_THICK_MM, PRINTER_MM } = await load('matrix-mother');
const { backFrame } = await load('matrix-backs');
const { buildWalls } = await load('matrix-wall');
const { findSeams, seamSurface } = await load('matrix-seams');

const WALL = 25, S = Math.SQRT1_2;

/** A ball of `radius` (a Fibonacci spiral, normals outward) in three pieces: above z = 0 piece 0, pulled up; below,
 * x ≥ 0 piece 1 and x < 0 piece 2, each pulled down and out at 45 degrees (as in matrix-backs.test.mjs). */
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

const surface = ball(), frame = await frameOf(surface);
const started = performance.now(), mother = await motherMould(frame, { colours: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }), took = performance.now() - started;
const m = frame.m, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalOf = (p, t) => { const o = t * 9, a = [p[o + 3] - p[o], p[o + 4] - p[o + 1], p[o + 5] - p[o + 2]], b = [p[o + 6] - p[o], p[o + 7] - p[o + 1], p[o + 8] - p[o + 2]];
  const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], l = Math.hypot(...n); return [n[0] / l, n[1] / l, n[2] / l, l / 2]; };
const corner = (p, t, c) => [p[t * 9 + c * 3], p[t * 9 + c * 3 + 1], p[t * 9 + c * 3 + 2]];
const key = v => v.map(x => x.toFixed(4)).join(',');
// (The faces that face away from the backs: the outside, the side where the flange ends, a clamp lug's outer face and its
// dimple; and, since step 4, the foot it stands on as it prints and a section's face where it was cut from the next.)
const OUTER = [MOTHER_FACE.outside, MOTHER_FACE.side, MOTHER_FACE.lug, MOTHER_FACE.dimple, MOTHER_FACE.foot, MOTHER_FACE.cut];

test('each half is a closed solid, wound outwards: every edge met once each way, and its volume positive', () => {
  assert.equal(mother.made, true); assert.equal(mother.lift, frame.axis);
  for (const half of mother.halves) {
    assert.ok(half.triangles > 1000 && half.triangles === half.kinds.length && half.positions.length === half.triangles * 9);
    const directed = new Map();
    let volume = 0;
    for (let t = 0; t < half.triangles; t++) {
      const c = [0, 1, 2].map(k => corner(half.positions, t, k));
      for (let k = 0; k < 3; k++) { const e = `${key(c[k])}>${key(c[(k + 1) % 3])}`; directed.set(e, (directed.get(e) ?? 0) + 1); }
      volume += dot(c[0], [c[1][1] * c[2][2] - c[1][2] * c[2][1], c[1][2] * c[2][0] - c[1][0] * c[2][2], c[1][0] * c[2][1] - c[1][1] * c[2][0]]) / 6;
    }
    for (const [e, count] of directed) {
      assert.equal(count, 1, `the edge ${e} is met ${count} times the same way`);
      const [a, b] = e.split('>');
      assert.equal(directed.get(`${b}>${a}`), 1, `the edge ${e} is open`);
    }
    assert.ok(volume > 0, `volume ${volume}`);
    // Every kind of face is there: outside, inside, parting, side; and buttons where the backs have them.
    for (const kind of [MOTHER_FACE.outside, MOTHER_FACE.inside, MOTHER_FACE.parting, MOTHER_FACE.side]) assert.ok(half.kinds.includes(kind), `no face of kind ${kind}`);
  }
});

test('each half lifts straight off: its inside and its parting face lean at least 5 degrees from square to the lift, facing the backs', () => {
  const least = Math.sin(MOTHER_DRAFT) - 1e-4;
  mother.halves.forEach((half, side) => {
    const facing = side === 0 ? -1 : 1;
    for (let t = 0; t < half.triangles; t++) {
      if (OUTER.includes(half.kinds[t])) continue;
      const n = normalOf(half.positions, t), along = dot(n, m) * facing;
      assert.ok(along >= least, `half ${side}: an inside face ${Math.asin(Math.max(-1, Math.min(1, along))) * 180 / Math.PI} degrees off square to the lift`);
    }
    // (Its outside faces away from the backs, its sides square to the lift.)
    for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.side) assert.ok(Math.abs(dot(normalOf(half.positions, t), m)) < 1e-4);
  });
});

test('the halves meet only at the parting: their parting faces are the same, and nowhere does one reach into the other or into the backs', () => {
  const faces = half => { const set = new Set(); for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.parting) set.add([0, 1, 2].map(c => key(corner(half.positions, t, c))).sort().join('|')); return set; };
  const upper = faces(mother.halves[0]), lower = faces(mother.halves[1]);
  assert.ok(upper.size > 100);
  assert.deepEqual([...upper].sort(), [...lower].sort());
  // Seen along the lift, at each corner of the upper half's inside, the lower half's inside is never above it; and
  // the backs' top as drawn (with its hollows) is never above the upper half's inside, nor their underside below the lower's.
  const { e1, e2, u0, v0, g, nu, nv, drawnUpper, drawnLower } = frame;
  const heights = (half, kinds) => { const map = new Map(); for (let t = 0; t < half.triangles; t++) if (kinds.includes(half.kinds[t])) for (let c = 0; c < 3; c++) { const p = corner(half.positions, t, c); map.set(`${Math.round(dot(p, e1) / g * 8)},${Math.round(dot(p, e2) / g * 8)}`, dot(p, m)); } return map; };
  const insides = [MOTHER_FACE.inside, MOTHER_FACE.parting, MOTHER_FACE.button, MOTHER_FACE.key, MOTHER_FACE.socket], up = heights(mother.halves[0], insides), down = heights(mother.halves[1], insides);
  let compared = 0;
  for (const [at, h] of up) if (down.has(at)) { compared++; assert.ok(down.get(at) <= h + 1e-4, `the halves cross at ${at}`); }
  assert.ok(compared > 500);
  let backs = 0;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const n = i + nu * j;
    if (!(drawnUpper[n] > drawnLower[n])) continue;
    const at = `${Math.round((u0 + i * g) / g * 8)},${Math.round((v0 + j * g) / g * 8)}`;
    // (Since step 4 each half is an open grid, its openings its own: each is compared where it is.)
    if (up.has(at)) { backs++; assert.ok(up.get(at) >= drawnUpper[n] - 1e-4, `the upper half cuts into the backs at ${at}`); }
    if (down.has(at)) { backs++; assert.ok(down.get(at) <= drawnLower[n] + 1e-4, `the lower half cuts into the backs at ${at}`); }
  }
  assert.ok(backs > 1000);
});

test('the raised buttons fill the backs\' hollows exactly: their lowest point is each hollow\'s middle, coloured as its piece', () => {
  assert.ok(frame.buttons.length >= 2, `${frame.buttons.length} buttons on the backs`);
  assert.equal(mother.halves[0].buttons + mother.halves[1].buttons, frame.buttons.length);
  for (const [k, x, y, z, side] of frame.buttons) {
    const half = mother.halves[side > 0 ? 0 : 1], bottom = [x - side * m[0] * frame.deepness, y - side * m[1] * frame.deepness, z - side * m[2] * frame.deepness];
    let found = false, coloured = false;
    for (let t = 0; t < half.triangles && !found; t++) {
      if (half.kinds[t] !== MOTHER_FACE.button) continue;
      for (let c = 0; c < 3; c++) if (Math.hypot(...corner(half.positions, t, c).map((v, a) => v - bottom[a])) < 1e-3) {
        found = true;
        // (Its own piece's colour: red, green or blue here, lit.)
        const colour = [0, 1, 2].map(a => half.colours[t * 9 + c * 3 + a]);
        coloured = colour[k] > 0 && colour.every((value, a) => a === k || value === 0);
      }
    }
    assert.ok(found, `no raised button reaches the hollow of piece ${k + 1} at ${bottom}`);
    assert.ok(coloured, `the button in piece ${k + 1}'s hollow is not its colour`);
  }
});

test('the skin and the flange: at least the skin thick at right angles over the backs, and the flange its thickness off the parting', () => {
  const skin = MOTHER_SKIN_MM;
  for (const half of mother.halves) {
    // (Each outside corner against every inside triangle near it.)
    const inside = [];
    // (A socket is a hollow in the flange, 6 mm into its 10: what is left over it is tested with the keys.)
    for (let t = 0; t < half.triangles; t++) if (!OUTER.includes(half.kinds[t]) && half.kinds[t] !== MOTHER_FACE.socket) inside.push(t);
    let least = Infinity;
    for (let t = 0; t < half.triangles; t += 7) {
      if (half.kinds[t] !== MOTHER_FACE.outside) continue;
      const p = corner(half.positions, t, 0);
      for (const q of inside) least = Math.min(least, toTriangle(p, corner(half.positions, q, 0), corner(half.positions, q, 1), corner(half.positions, q, 2)));
    }
    assert.ok(least >= skin * .9, `the skin is ${least} thick at the least`);
  }
  // The flange: the two halves' flanges together twice their thickness, at a place on the parting.
  const at = mother.halves.map(half => { let h = -Infinity; for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.outside) for (let c = 0; c < 3; c++) h = Math.max(h, dot(corner(half.positions, t, c), m) * (half === mother.halves[0] ? 1 : -1)); return h; });
  assert.ok(at[0] > 0 && at[1] > 0);
  assert.equal(mother.thick, MOTHER_THICK_MM);
});

/** The distance from p to the triangle abc. */
function toTriangle(p, a, b, c) {
  const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]], ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return Math.hypot(...ap);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return Math.hypot(...bp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return Math.hypot(...sub(p, [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]])); }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return Math.hypot(...cp);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return Math.hypot(...sub(p, [a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]])); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); return Math.hypot(...sub(p, [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])])); }
  const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
  return Math.hypot(...sub(p, [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]));
}

test('each half\'s size, and whether it fits the printer: laid any way on the 300 × 300 bed, 350 high', () => {
  for (const half of mother.halves) {
    assert.ok(half.across[0] >= half.across[1] && half.across[1] > 0 && half.tall > 0 && half.depth > 0);
    // (The lift here is the scene's z, front and back: the pieces pull along it. The ball is 60 across and its backs 110: with the flange, about 150 across.)
    assert.ok(half.across[0] > 110 && half.across[0] < 200, `${half.across}`);
  }
  assert.deepEqual([...PRINTER_MM], [300, 300, 350]);
  assert.equal(motherFits([300, 300, 350]), true);
  assert.equal(motherFits([350, 200, 100]), true, 'laid on its side');
  assert.equal(motherFits([301, 200, 100]), true, 'its longest side upright');
  assert.equal(motherFits([340, 320, 100]), false);
  assert.equal(motherFits([360, 100, 100]), false);
});

test('the line: what the mother mould is, its buttons, each half at the mould\'s size, and whether it fits', () => {
  const said = motherSaid(mother, 1 / .93);
  // (Since step 4, the halves as they print: the grid, the flange's chamfer, the pose, and what the printing check found.)
  assert.match(said, /^Mother: two printed halves lifting off front and back, an open grid of ribs 6 mm wide and 12 mm deep with \d+ openings \(a solid 5 mm skin round the flange and the buttons\), parting flange 20 mm wide, chamfered under; \d+ raised buttons? into the pieces' hollows; 3 keys between the halves, \d+ clamp lugs in opposite pairs; printed cavity up on a flat foot, at the mould's size \(× 1\.075 for the clay's shrinkage\) the upper half is \d+ × \d+ × \d+ mm and the lower \d+ × \d+ × \d+ mm: each fits the printer's 300 × 300 × 350 mm; each prints without support but for its clamp lugs' tabs \(4 on each half: a little support under each\)$/);
  assert.match(motherSaid(mother, 1), /at the model's size \(it is the wet size\)/);
  // Three times as large: neither fits as it was split, and the line says so (the page asks again at the new size).
  assert.match(motherSaid(mother, 3), /: the upper half does not fit the printer's 300 × 300 bed \(split for another size: asked again\); the lower half does not fit the printer's 300 × 300 bed \(split for another size: asked again\); each prints/);
  assert.match(motherSaid({ ...mother, doubt: true }, 1), /; striped pale \(the pieces under it are not all certain\)$/);
  // Step 3's solid skin, as made without the printing step (for comparing), keeps its words.
  const solid = { ...mother, halves: mother.halves.map(half => ({ ...half, print: undefined })) };
  assert.match(motherSaid(solid, 1 / .93), /^Mother: two printed halves lifting off front and back, 5 mm skin, parting flange 20 mm wide; .*: each fits the printer's 300 × 300 × 350 mm$/);
  assert.match(motherSaid(solid, 3), /upper and lower do not fit the printer's 300 × 300 × 350 mm \(to be split, a later step\)$/);
  assert.equal(motherSaid({ made: false, why: MOTHER_NOT.two }), 'Mother: none for two pieces (the blocks clamp on their own)');
  assert.equal(motherSaid({ made: false, why: MOTHER_NOT.backs }), 'Mother: none without backs');
  assert.equal(motherSaid(undefined), 'Mother: fetching…');
});

test('with the mother mould shown, the slider gives it the first turn, then the pieces theirs', () => {
  assert.deepEqual(motherOffsets(0, 3), { mother: 0, pieces: 0 });
  assert.deepEqual(motherOffsets(.125, 3), { mother: .5, pieces: 0 });
  assert.deepEqual(motherOffsets(.25, 3), { mother: 1, pieces: 0 });
  assert.deepEqual(motherOffsets(.625, 3), { mother: 1, pieces: .5 });
  assert.deepEqual(motherOffsets(1, 3), { mother: 1, pieces: 1 });
  // (No piece slides: the mother mould has the whole slider.)
  assert.deepEqual(motherOffsets(.5, 0), { mother: .5, pieces: 0 });
  assert.deepEqual(motherOffsets(NaN, 3), { mother: 0, pieces: 0 });
});

test('through the wall: made only where asked, for three pieces with backs; two pieces have none; the check\'s answer is the same with or without it', async () => {
  const colours = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], common = { points: surface.points, piece: surface.piece, pieces: 3, spacing: surface.spacing, wall: WALL, least: 15, unit: 1, removal: removal(), seams: seamsOf(surface, PULLS), colours,
    backs: { pulls: PULLS } };
  const without = await buildWalls(common), withIt = await buildWalls({ ...common, mother: true });
  assert.equal(without.mother, undefined);
  assert.equal(withIt.mother.made, true);
  // (Its timings aside.)
  const untimed = removal => ({ ...removal, backs: { ...removal.backs, timings: {} } });
  assert.deepEqual(untimed(withIt.removal), untimed(without.removal));
  assert.deepEqual(withIt.shells.map(shell => shell?.triangles), without.shells.map(shell => shell?.triangles));
  // Two pieces: none, and why.
  const two = { ...surface, piece: Uint8Array.from(surface.piece, k => k === 0 ? 0 : 1) };
  const blocks = await buildWalls({ ...common, points: two.points, piece: two.piece, pieces: 2, removal: removal({ order: [0, 1] }), seams: seamsOf(two, [0, 0, 1, 0, 0, -1]), backs: undefined, blocks: { pulls: [0, 0, 1, 0, 0, -1] }, mother: true });
  assert.deepEqual(blocks.mother, { made: false, why: MOTHER_NOT.two });
  // (What it costs, for the status notes.)
  console.log(`mother mould: ${took.toFixed(0)} ms alone (plan ${mother.timings.plan.toFixed(0)}, halves ${mother.timings.halves.toFixed(0)}); in the wall ${withIt.timings.mother?.toFixed(0)} ms; triangles ${mother.halves.map(half => half.triangles).join(' + ')}; plan ${frame.nu} × ${frame.nv} at ${frame.g.toFixed(2)}`);
});

// (Found in review: the turn about the lift was chosen first, to lie flat, and the fit judged only there, so a long
// half that fits standing on end was called too large.)
/** An ellipsoid long along x, in metres (the millimetre 0.001), in three pieces lifting along y, the scene's up:
 * above y = 0 piece 0, pulled up; below, x ≥ 0 piece 1 and x < 0 piece 2, pulled down and out. */
async function longOne() {
  const [a, b, c] = [.11, .012, .03], count = 9000, out = [], piece = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - y * y), t = i * Math.PI * (3 - Math.sqrt(5)), x = r * Math.cos(t), z = r * Math.sin(t);
    const n = [x / a, y / b, z / c], l = Math.hypot(...n);
    out.push(x * a, y * b, z * c, n[0] / l, n[1] / l, n[2] / l); piece.push(y >= 0 ? 0 : x >= 0 ? 1 : 2);
  }
  const pulls = [0, 1, 0, S, -S, 0, -S, -S, 0], points = Float32Array.from(out), pc = Uint8Array.from(piece), spacing = 2 * Math.sqrt(Math.PI * a * c / count * 2);
  const frame = await backFrame({ points, piece: pc, pieces: 3, pulls, seams: findSeams(seamSurface(points, spacing), pc, pulls, .025), wall: .025, spacing, unit: .001, axis: 1 });
  return { frame, mother: await motherMould(frame) };
}
const long = await longOne();

test('a long form in metres lifting along the scene\'s up: each half closed and drafted, its sizes in millimetres', () => {
  const { frame: f, mother: mm } = long;
  assert.equal(mm.made, true); assert.equal(mm.lift, 1); assert.equal(mm.unit, .001);
  assert.ok(Math.abs(mm.skin - .005) < 1e-9 && Math.abs(mm.thick - .01) < 1e-9);
  const up = f.m, least = Math.sin(MOTHER_DRAFT) - 1e-4;
  mm.halves.forEach((half, side) => {
    const directed = new Map(), k = v => v.map(x => (x * 1000).toFixed(4)).join(',');
    for (let t = 0; t < half.triangles; t++) {
      const c = [0, 1, 2].map(n => corner(half.positions, t, n));
      for (let n = 0; n < 3; n++) { const e = `${k(c[n])}>${k(c[(n + 1) % 3])}`; directed.set(e, (directed.get(e) ?? 0) + 1); }
      if (!OUTER.includes(half.kinds[t])) assert.ok(dot(normalOf(half.positions, t), up) * (side === 0 ? -1 : 1) >= least);
    }
    for (const [e, count] of directed) { const [a, b] = e.split('>'); assert.ok(count === 1 && directed.get(`${b}>${a}`) === 1, `open at ${e}`); }
  });
  // About 300 mm long and 140 across at no turn, 43 tall, and with its clamp lugs standing 25 mm out at either end
  // and either side (step 2), 350 by 190; said in millimetres, lifting up and down.
  const half = mm.halves[0];
  assert.ok(half.turns[0] > .33 && half.turns[0] < .37 && half.turns[1] > .17 && half.turns[1] < .21, `${half.turns[0]} × ${half.turns[1]}`);
  assert.match(motherSaid(mm, 1), /^Mother: two printed halves lifting off up and down, an open grid of ribs 6 mm wide and 12 mm deep .* the upper half is \d{3} × \d{3} × \d{2} mm/);
});

test('the fit is judged over every turn about the lift: a long half that fits standing on end is said to fit, at that turn, with its real sides', () => {
  const half = long.mother.halves[0], unit = .001, [L, W] = [half.turns[0] / unit, half.turns[1] / unit], tall = half.tall / unit;
  // (The tightest turn, at 45 degrees here, brings the larger side down but the smaller up: on a bed only a little
  // wider than the half is, and as tall as it is long, only a turn near none lets it stand on end.)
  assert.equal(half.turn, 45);
  const printer = [W + 1, W + 1, L + 1];
  assert.equal(motherFits([half.across[0] / unit, half.across[1] / unit, tall], printer), false);
  const fit = motherFit(half, unit, 1, printer);
  assert.equal(fit.fits, true); assert.ok(fit.turn <= 6 || fit.turn >= 84, `turn ${fit.turn}`);
  assert.ok(Math.abs(fit.sides[0] - L) < W * .05 && fit.sides[1] <= W + 1 && Math.abs(fit.sides[2] - tall) < 1e-6);
  // On the real printer, in the line: a half 340 × 100 × 60 at no turn and 311 × 311 at 45 degrees fits on end.
  const turns = new Float32Array(60);
  for (let q = 0; q < 30; q++) { const r = q * 3 * Math.PI / 180, a = 340 * Math.cos(r) + 100 * Math.sin(r), b = 340 * Math.sin(r) + 100 * Math.cos(r); turns[q * 2] = Math.max(a, b); turns[q * 2 + 1] = Math.min(a, b); }
  // (As step 3 judged it, without the printing pose of step 4.)
  const made = { ...long.mother, unit: 1, skin: 5, flange: 20, thick: 10, halves: [0, 1].map(() => ({ ...half, across: [turns[30], turns[31]], turn: 45, turns, tall: 60, print: undefined })) };
  assert.ok(turns[30] > 300);
  assert.match(motherSaid(made, 1), /the upper half is 340 × 100 × 60 mm and the lower 340 × 100 × 60 mm: each fits the printer's 300 × 300 × 350 mm$/);
  // (Too long for any turn: named, at its tightest.)
  assert.match(motherSaid(made, 1.1), /upper and lower do not fit/);
});

test('through the wall: a form too large for backs (a ball 0.8 m across) has no mother mould, and the line says so', async () => {
  const big = ball({ radius: 400 });
  const walls = await buildWalls({ points: big.points, piece: big.piece, pieces: 3, spacing: big.spacing, wall: WALL, least: 15, unit: 1, removal: removal(), seams: seamsOf(big, PULLS),
    colours: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], backs: { pulls: PULLS }, mother: true });
  assert.equal(walls.backs.made, false);
  assert.deepEqual(walls.mother, { made: false, why: MOTHER_NOT.backs });
  assert.equal(motherSaid(walls.mother), 'Mother: none without backs');
});

// Step 2 (docs/matrix-mother.md, picks 13 to 15 and 19): the keys between the halves, the clamp lugs on the flange,
// and the same lugs on the two blocks of a two-piece mould.
const { KEY_DRAFT, KEY_ACROSS_MM, KEY_TALL_MM, KEY_LEAST_MM, zipLoops, discCells, discOutline, ringWays, LUG_LEAN, LUG_OUT_MM, LUG_WIDE_MM, LUG_THICK_MM, LUG_EVERY_MM, DIMPLE_ACROSS_MM, DIMPLE_DEEP_MM, blockLugs, blockLugFaces, blockLugField, lugsSaid } = await load('matrix-lugs');
const { blockFrame } = await load('matrix-blocks');
const plan = p => [dot(p, frame.e1), dot(p, frame.e2), dot(p, m)];
/** The corners of a half's triangles of these kinds, on the plan (u, v) and along the lift. */
const cornersOf = (half, kinds) => { const out = []; for (let t = 0; t < half.triangles; t++) if (kinds.includes(half.kinds[t])) for (let c = 0; c < 3; c++) out.push(plan(corner(half.positions, t, c))); return out; };

test('step 2, the keys: three cones on the lower half\'s flange, each the very shape of its socket in the upper, drafted 10 degrees, 10 mm across and 6 tall; the upper flange whole over each; set unevenly round the rim', () => {
  assert.equal(mother.keys.length / 3, 3); assert.equal(mother.keysWanted, 3);
  const faces = (half, kind) => { const list = []; for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === kind) list.push([0, 1, 2].map(c => key(corner(half.positions, t, c))).sort().join('|')); return list.sort(); };
  const keys = faces(mother.halves[1], MOTHER_FACE.key), sockets = faces(mother.halves[0], MOTHER_FACE.socket);
  assert.ok(keys.length >= 3 * 80, `${keys.length} key triangles`);
  assert.deepEqual(keys, sockets, 'a key and its socket differ');
  assert.equal(faces(mother.halves[0], MOTHER_FACE.key).length + faces(mother.halves[1], MOTHER_FACE.socket).length, 0, 'keys stand only on the lower half, sockets only in the upper');
  // Drafted: every face of a key leans at least 10 degrees from square to the lift (up for the lower half's key, down
  // for the upper's socket), so the upper half lifts straight off it.
  const least = Math.sin(KEY_DRAFT) - 1e-4;
  mother.halves.forEach((half, side) => { for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === (side ? MOTHER_FACE.key : MOTHER_FACE.socket)) {
    const along = dot(normalOf(half.positions, t), m) * (side ? 1 : -1);
    assert.ok(along >= least, `a key's face ${Math.asin(Math.min(1, along)) * 180 / Math.PI} degrees off square to the lift`);
  } });
  // Its size: 10 mm across at the foot, its flat top 6 mm over the parting at its middle.
  const keyCorners = cornersOf(mother.halves[1], [MOTHER_FACE.key]), outside = cornersOf(mother.halves[0], [MOTHER_FACE.outside, MOTHER_FACE.lug]);
  const middles = [];
  for (let q = 0; q < mother.keys.length; q += 3) {
    const [cu, cv, ch] = plan([mother.keys[q], mother.keys[q + 1], mother.keys[q + 2]]);
    middles.push([cu, cv]);
    const mine = keyCorners.filter(([u, v]) => Math.hypot(u - cu, v - cv) < KEY_ACROSS_MM);
    const reach = Math.max(...mine.map(([u, v]) => Math.hypot(u - cu, v - cv))), top = Math.max(...mine.map(p => p[2]));
    assert.ok(Math.abs(reach - KEY_ACROSS_MM / 2) < 1e-3, `a key ${2 * reach} across`);
    assert.ok(Math.abs(top - ch - KEY_TALL_MM) < 1e-3, `a key ${top - ch} tall`);
    // (The upper half's outside over it at least the flange's 10 mm over the parting: 4 mm of it left over the socket.)
    const over = outside.filter(([u, v]) => Math.hypot(u - cu, v - cv) < 2 * frame.g);
    assert.ok(over.length && over.every(p => p[2] >= ch + MOTHER_THICK_MM - .2), `the upper flange over a socket: ${Math.min(...over.map(p => p[2] - ch))} mm`);
  }
  // Unevenly round the rim: the three gaps between them, seen from the mould's middle, all differ (by 3 per cent of a
  // turn at the least), so that no turn of the upper half brings its sockets over the keys but the right one.
  const all = cornersOf(mother.halves[0], [MOTHER_FACE.outside]), mid = [0, 1].map(a => all.reduce((sum, p) => sum + p[a], 0) / all.length);
  const turns = middles.map(([u, v]) => (Math.atan2(v - mid[1], u - mid[0]) / (2 * Math.PI) + 1) % 1).sort((p, q) => p - q);
  const gaps = [turns[1] - turns[0], turns[2] - turns[1], 1 - turns[2] + turns[0]];
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) assert.ok(Math.abs(gaps[i] - gaps[j]) > .03, `gaps ${gaps.map(x => x.toFixed(3))}`);
});

test('step 2, the clamp lugs: one at least every 120 mm of rim, never fewer than four, in pairs across the mould; each where the flange leans under 15 degrees, 25 mm out past it, 30 wide, 10 thick on each half, with a dimple 12 mm across and 1.5 deep on each outer face', () => {
  const count = mother.lugs.length / 8, g = frame.g;
  assert.ok(count >= 4 && count % 2 === 0 && count >= Math.ceil(mother.rim / LUG_EVERY_MM), `${count} lugs on a rim of ${mother.rim}`);
  assert.equal(mother.lugsWanted, count); assert.equal(mother.lugsSteep, 0);
  // (The rim is the flange's outer edge: about the backs' 110 across and the flange's 20 all round, a circle of 150.)
  assert.ok(mother.rim > 400 && mother.rim < 520, `rim ${mother.rim}`);
  const lug = i => { const o = i * 8, at = [mother.lugs[o], mother.lugs[o + 1], mother.lugs[o + 2]], out = [mother.lugs[o + 3], mother.lugs[o + 4], mother.lugs[o + 5]]; return { at, out, lean: mother.lugs[o + 6], partner: mother.lugs[o + 7] }; };
  const lugCorners = mother.halves.map(half => cornersOf(half, [MOTHER_FACE.lug])), dimples = mother.halves.map(half => cornersOf(half, [MOTHER_FACE.dimple]));
  for (let i = 0; i < count; i++) {
    const { at, out, lean, partner } = lug(i);
    // In pairs, straight across the mould from each other.
    assert.ok(partner >= 0 && lug(partner).partner === i, `lug ${i} has no partner`);
    assert.ok(dot(out, lug(partner).out) < -.9, `lug ${i} and its partner face ${dot(out, lug(partner).out)}`);
    assert.ok(lean < LUG_LEAN, `lug ${i} leans ${lean * 180 / Math.PI} degrees`);
    const [pu, pv, ph] = plan(at), [ou, ov] = [dot(out, frame.e1), dot(out, frame.e2)], [tu, tv] = [-ov, ou];
    mother.halves.forEach((half, side) => {
      const sign = side === 0 ? 1 : -1, mine = lugCorners[side].filter(([u, v]) => Math.abs((u - pu) * tu + (v - pv) * tv) < LUG_WIDE_MM && (u - pu) * ou + (v - pv) * ov > -5);
      assert.ok(mine.length > 20, `lug ${i}, half ${side}: ${mine.length} corners`);
      const reach = Math.max(...mine.map(([u, v]) => (u - pu) * ou + (v - pv) * ov)), wide = mine.map(([u, v]) => (u - pu) * tu + (v - pv) * tv);
      assert.ok(Math.abs(reach - LUG_OUT_MM) <= 2 * g, `lug ${i} stands ${reach} out`);
      assert.ok(Math.max(...wide) - Math.min(...wide) >= LUG_WIDE_MM - 2.5 * g && Math.max(...wide.map(Math.abs)) <= LUG_WIDE_MM / 2 + 1e-6, `lug ${i} is ${Math.min(...wide)} to ${Math.max(...wide)} wide`);
      // 10 mm off the parting on each half (the flange beside it is flat here: a ball's halves part level).
      for (const p of mine) assert.ok(Math.abs(sign * (p[2] - ph) - LUG_THICK_MM) < .2, `lug ${i}, half ${side}: ${sign * (p[2] - ph)} thick`);
      // Its dimple: on its outer face, within 6 mm of its middle, 1.5 mm deep there.
      const hollow = dimples[side].filter(([u, v]) => Math.abs((u - pu) * tu + (v - pv) * tv) < LUG_WIDE_MM / 2 && (u - pu) * ou + (v - pv) * ov > -LUG_OUT_MM && (u - pu) * ou + (v - pv) * ov < LUG_OUT_MM);
      assert.ok(hollow.length > 40, `lug ${i}, half ${side}: no dimple`);
      const deepest = Math.min(...hollow.map(p => sign * (p[2] - ph)));
      assert.ok(Math.abs(deepest - (LUG_THICK_MM - DIMPLE_DEEP_MM)) < .2, `lug ${i}'s dimple ${LUG_THICK_MM - deepest} deep`);
      const middle = hollow.find(p => sign * (p[2] - ph) === deepest), across = Math.max(...hollow.map(([u, v]) => Math.hypot(u - middle[0], v - middle[1])));
      assert.ok(Math.abs(across - DIMPLE_ACROSS_MM / 2) < 1e-3, `lug ${i}'s dimple ${2 * across} across`);
    });
  }
  // Each lug sits on the rim, apart from the others: the nearest two at least a lug's width apart.
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) assert.ok(Math.hypot(...lug(i).at.map((x, a) => x - lug(j).at[a])) > LUG_WIDE_MM, `lugs ${i} and ${j} overlap`);
});

/** The ball's backs as they would be on a form that leans: everything raised by `rise(u, v)` along the lift. */
const leaning = rise => {
  const tilted = { ...frame };
  for (const name of ['upper', 'lower', 'drawnUpper', 'drawnLower']) tilted[name] = Float32Array.from(frame[name], (h, n) => h + rise(frame.u0 + (n % frame.nu) * frame.g, frame.v0 + Math.floor(n / frame.nu) * frame.g));
  return tilted;
};

test('step 2, the lean: no lug where the flange leans past the limit, and the line says so; the keys stay drafted on a leaning flange; each half still closed', async () => {
  const closed = half => {
    const directed = new Map();
    for (let t = 0; t < half.triangles; t++) { const c = [0, 1, 2].map(k => key(corner(half.positions, t, k))); for (let k = 0; k < 3; k++) { const e = `${c[k]}>${c[(k + 1) % 3]}`; directed.set(e, (directed.get(e) ?? 0) + 1); } }
    for (const [e, n] of directed) { const [a, b] = e.split('>'); if (n !== 1 || directed.get(`${b}>${a}`) !== 1) return false; }
    return true;
  };
  // (Where a form's rim climbs, the flange off it still runs level where the rim runs across the climb: the lugs slide
  // there. So a stricter limit than 15 degrees is asked here, 5, for a rim that leaves nowhere level enough.)
  const strict = 5 * Math.PI / 180;
  // Backs leaning 20 degrees: at 15 degrees the lugs find their places; at 5, none, said plainly; the keys still there,
  // still drafted 10 degrees.
  const tilt = leaning(u => u * Math.tan(20 * Math.PI / 180)), easy = await motherMould(tilt), steep = await motherMould(tilt, { lugLean: strict });
  assert.equal(easy.lugs.length / 8, easy.lugsWanted);
  for (let i = 0; i < easy.lugs.length / 8; i++) assert.ok(easy.lugs[i * 8 + 6] < LUG_LEAN);
  assert.equal(steep.lugs.length, 0); assert.ok(steep.lugsWanted >= 4); assert.equal(steep.lugsSteep, steep.lugsWanted);
  assert.match(motherSaid(steep, 1), /; (3|\d of 3) keys between the halves( \(no room on the flange level enough for the rest\))?, no clamp lugs: wherever they would go the rim leans 15 degrees or more, or leaves no room; /);
  steep.halves.forEach((half, side) => {
    assert.ok(closed(half), `half ${side} is open`);
    let keyFaces = 0;
    for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.key || half.kinds[t] === MOTHER_FACE.socket) { keyFaces++; assert.ok(dot(normalOf(half.positions, t), m) * (side ? 1 : -1) >= Math.sin(KEY_DRAFT) - 1e-4); }
    assert.ok(keyFaces > 0 || steep.keys.length === 0);
  });
  // Level on one side, leaning 30 degrees on the other: only some lugs placed, each under the limit, one left without
  // its partner; those that could not go are counted and said.
  const half = await motherMould(leaning(u => Math.max(0, u - 20) * Math.tan(30 * Math.PI / 180)), { lugLean: strict });
  const placed = half.lugs.length / 8;
  assert.ok(placed >= 1 && half.lugsSteep >= 1 && placed + half.lugsSteep === half.lugsWanted, `${placed} placed, ${half.lugsSteep} not, of ${half.lugsWanted}`);
  for (let i = 0; i < placed; i++) assert.ok(half.lugs[i * 8 + 6] < strict);
  const paired = Array.from({ length: placed }, (_, i) => half.lugs[i * 8 + 7]).filter(partner => partner >= 0).length;
  assert.ok(paired < placed, 'a lug left without its partner');
  assert.match(motherSaid(half, 1), new RegExp(`${placed} clamp lugs? (\\(${paired} in opposite pairs\\) )?\\(${half.lugsSteep} more could not go: the rim leans 15 degrees or more there, or leaves no room\\)`));
  for (const each of half.halves) assert.ok(closed(each));
});

test('step 2, the words: keys and lugs, and what could not be placed', () => {
  assert.equal(lugsSaid(8, 8, 0, { placed: 3, wanted: 3 }), '3 keys between the halves, 8 clamp lugs in opposite pairs');
  assert.equal(lugsSaid(6, 8, 2, { placed: 2, wanted: 3 }), '2 of 3 keys between the halves (no room on the flange level enough for the rest), 6 clamp lugs in opposite pairs (2 more could not go: the rim leans 15 degrees or more there, or leaves no room)');
  assert.equal(lugsSaid(0, 4, 4), 'no clamp lugs: wherever they would go the rim leans 15 degrees or more, or leaves no room');
  assert.equal(lugsSaid(4, 4, 0), '4 clamp lugs in opposite pairs');
  assert.equal(motherSaid({ made: false, why: MOTHER_NOT.two }, 1, '', { placed: 4, wanted: 4, steep: 0 }), 'Mother: none for two pieces (the blocks clamp on their own; on their parting faces 4 clamp lugs in opposite pairs)');
});

test('step 2, the blocks of a two-piece mould: their lugs on the parting faces, the same size and rules, each a closed solid wound outwards; the field Make blocks joins them by', async () => {
  const two = { ...surface, piece: Uint8Array.from(surface.piece, k => k === 0 ? 0 : 1) }, pulls = [0, 0, 1, 0, 0, -1];
  const seams = seamsOf(two, pulls), block = await blockFrame({ points: two.points, piece: two.piece, pulls, seams, wall: WALL, spacing: two.spacing, unit: 1 });
  assert.equal(block.made, true);
  const found = blockLugs(block), count = found.lugs.length;
  assert.ok(count >= 4 && count % 2 === 0 && count >= Math.ceil(found.rim / LUG_EVERY_MM) && found.steep === 0 && found.wanted === count, `${count} of ${found.wanted} on a rim of ${found.rim}`);
  for (const [i, lug] of found.lugs.entries()) {
    const other = found.lugs[lug.partner];
    assert.equal(other.partner, i); assert.ok(lug.a[0] * other.a[0] + lug.a[1] * other.a[1] < -.99 && Math.abs(lug.along + other.along) < 1e-6, 'lugs straight across from each other');
    assert.ok(lug.lean < LUG_LEAN && lug.side % 2 === 0);
    // 25 mm out past the outer of the two blocks' sides there, starting inside each block.
    assert.ok(lug.start.every(s => s < lug.end - LUG_OUT_MM));
  }
  // Neighbours round the rim no further apart than 120 mm (measured straight across, which is no more than round the rim).
  const roots = found.lugs.map(lug => [lug.a[0] * lug.root - lug.a[1] * lug.along, lug.a[1] * lug.root + lug.a[0] * lug.along]).sort((p, q) => Math.atan2(p[1], p[0]) - Math.atan2(q[1], q[0]));
  roots.forEach((p, i) => { const q = roots[(i + 1) % roots.length]; assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) <= LUG_EVERY_MM, `lugs ${Math.hypot(p[0] - q[0], p[1] - q[1])} apart`); });
  const faces = [0, 1].map(k => blockLugFaces(block, found, k, [1, 1, 1]));
  for (const [k, shell] of faces.entries()) {
    const directed = new Map();
    let volume = 0;
    for (let t = 0; t < shell.triangles; t++) {
      const c = [0, 1, 2].map(n => corner(shell.positions, t, n));
      for (let n = 0; n < 3; n++) { const e = `${key(c[n])}>${key(c[(n + 1) % 3])}`; directed.set(e, (directed.get(e) ?? 0) + 1); }
      volume += dot(c[0], [c[1][1] * c[2][2] - c[1][2] * c[2][1], c[1][2] * c[2][0] - c[1][0] * c[2][2], c[1][0] * c[2][1] - c[1][1] * c[2][0]]) / 6;
    }
    for (const [e, n] of directed) { const [a, b] = e.split('>'); assert.ok(n === 1 && directed.get(`${b}>${a}`) === 1, `block ${k}'s lugs open at ${e}`); }
    // Each about 30 × 27 × 10 mm, less its dimple.
    const each = volume / count;
    assert.ok(each > 30 * 26 * 10 * .95 && each < 30 * 29 * 10, `a lug of ${each} mm³`);
    assert.ok(shell.kinds.includes(1) && shell.kinds.includes(2));
  }
  // The field: inside a tab near its end, on its own block's side of the parting; outside past its end, on the other
  // side, and in its dimple.
  const lug = found.lugs[0], at = (n, h, up, k) => { const z = lug.plane[0] + lug.plane[1] * (n - lug.root) + lug.plane[2] * (h - lug.along) + block.sign[k] * up; return [lug.a[0] * n - lug.a[1] * h, lug.a[1] * n + lug.a[0] * h, z]; };
  for (const k of [0, 1]) {
    const { field, reach } = blockLugField(block, found, k);
    assert.ok(reach >= lug.end);
    assert.ok(field(...at(lug.end - 2, lug.along + 10, 5, k)) < 0);
    assert.ok(field(...at(lug.end + 2, lug.along, 5, k)) > 0);
    assert.ok(field(...at(lug.end - 2, lug.along, -5, k)) > 0);
    assert.ok(field(...at(lug.end - LUG_OUT_MM / 2, lug.along, LUG_THICK_MM - .5, k)) > 0, 'the dimple is hollow');
  }
  // Through the wall: the lugs come with the blocks, one shell for each block.
  const walls = await buildWalls({ points: two.points, piece: two.piece, pieces: 2, spacing: two.spacing, wall: WALL, least: 15, unit: 1, removal: removal({ order: [0, 1] }), seams, colours: [[1, 0, 0], [0, 1, 0]], blocks: { pulls } });
  assert.equal(walls.lugs.placed, count); assert.equal(walls.lugs.shells.length, 2);
  assert.deepEqual(walls.lugs.shells.map(shell => shell.triangles), faces.map(shell => shell.triangles));
  console.log(`blocks' lugs: ${count} in ${walls.timings.lugs.toFixed(1)} ms, ${faces[0].triangles} triangles a block`);
});

// After review (25 November): each finding, with a test of its own.

/** The least plaster of the upper half over its sockets: at each socket corner, the upper half's outside straight over
 * it along the lift, less the corner's height. */
function roofOver(made) {
  const up = made.halves[0], P = t => [0, 1, 2].map(k => plan(corner(up.positions, t, k)));
  const outs = [];
  for (let t = 0; t < up.triangles; t++) if (up.kinds[t] === MOTHER_FACE.outside || up.kinds[t] === MOTHER_FACE.lug) outs.push(P(t));
  let least = Infinity;
  for (let t = 0; t < up.triangles; t++) if (up.kinds[t] === MOTHER_FACE.socket) for (const [u, v, h] of P(t)) for (const [A, B, C] of outs) {
    if (Math.min(A[0], B[0], C[0]) > u + 1e-9 || Math.max(A[0], B[0], C[0]) < u - 1e-9 || Math.min(A[1], B[1], C[1]) > v + 1e-9 || Math.max(A[1], B[1], C[1]) < v - 1e-9) continue;
    const d = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((u - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (v - A[1])) / d, l2 = ((B[0] - A[0]) * (v - A[1]) - (u - A[0]) * (B[1] - A[1])) / d, l0 = 1 - l1 - l2;
    if (l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9) continue;
    least = Math.min(least, l0 * A[2] + l1 * B[2] + l2 * C[2] - h);
  }
  return least;
}

test('after review: over a socket the upper flange keeps 4 mm whatever the lean (it went through at 60 degrees), and each key stands at least 4 mm proud of the flange all round; fewer keys where it leans too much, and said', async () => {
  for (const degrees of [0, 30, 45, 60]) {
    const made = await motherMould(leaning(u => u * Math.tan(degrees * Math.PI / 180)));
    const keys = made.keys.length / 3;
    if (degrees === 0) assert.equal(keys, 3);
    if (keys) assert.ok(roofOver(made) >= MOTHER_THICK_MM - KEY_TALL_MM - 1e-3, `${degrees} degrees: ${roofOver(made)} mm over a socket`);
    const keyCorners = cornersOf(made.halves[1], [MOTHER_FACE.key]);
    for (let q = 0; q < made.keys.length; q += 3) {
      const [cu, cv] = plan([made.keys[q], made.keys[q + 1], made.keys[q + 2]]), mine = keyCorners.filter(([u, v]) => Math.hypot(u - cu, v - cv) < KEY_ACROSS_MM);
      const top = Math.max(...mine.map(p => p[2])), foot = mine.filter(([u, v]) => Math.abs(Math.hypot(u - cu, v - cv) - KEY_ACROSS_MM / 2) < 1e-3);
      assert.ok(foot.length >= 40 && top - Math.max(...foot.map(p => p[2])) >= KEY_LEAST_MM - 1e-3, `${degrees} degrees: a key ${top - Math.max(...foot.map(p => p[2]))} mm proud`);
    }
    if (keys < 3) assert.match(motherSaid(made, 1), new RegExp(`; ${keys} of 3 keys between the halves \\(no room on the flange level enough for the rest\\)`));
  }
});

test('after review: the patches never fold: the zip from the cells\' outline to a key\'s or a dimple\'s ring is all anticlockwise at every cell size, covering just the ring between', () => {
  let triangles = 0;
  for (const R of [KEY_ACROSS_MM / 2, DIMPLE_ACROSS_MM / 2, 3.9]) for (let g = .1; g < 9; g += .0073) {
    const loop = discOutline(discCells(R + .1 * g, g)).flatMap(([i, j]) => [i * g, j * g]), W = ringWays(R, g), ring = [];
    for (let w = 0; w < W; w++) ring.push(R * Math.cos(w * 2 * Math.PI / W), R * Math.sin(w * 2 * Math.PI / W));
    const both = [...loop, ...ring], tris = zipLoops(loop, ring, 0, 0);
    let area = 0;
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map(q => tris[t + q]), twice = (both[b * 2] - both[a * 2]) * (both[c * 2 + 1] - both[a * 2 + 1]) - (both[b * 2 + 1] - both[a * 2 + 1]) * (both[c * 2] - both[a * 2]);
      assert.ok(twice > 0, `R ${R}, g ${g.toFixed(4)}: a folded triangle`);
      area += twice / 2; triangles++;
    }
    // (All anticlockwise and adding up to the ring between the two loops: nothing overlaps.)
    const shoelace = pts => { let a = 0; for (let k = 0; k < pts.length / 2; k++) { const n = (k + 1) % (pts.length / 2); a += pts[k * 2] * pts[n * 2 + 1] - pts[n * 2] * pts[k * 2 + 1]; } return a / 2; };
    assert.ok(Math.abs(area - (shoelace(loop) - shoelace(ring))) < 1e-6 * shoelace(loop), `R ${R}, g ${g.toFixed(4)}: the zip overlaps`);
  }
  assert.ok(triangles > 100_000);
});

test('after review: on plans of other cell sizes, every key, socket and dimple face still faces its own way, each half closed, each lug with its dimple and the room of its own tab', async () => {
  for (const radius of [12, 18, 45]) {
    const each = ball({ radius, count: 6000 }), f = await frameOf(each), made = await motherMould(f);
    const up = f.m;
    made.halves.forEach((half, side) => {
      const facing = side === 0 ? 1 : -1, directed = new Map();
      for (let t = 0; t < half.triangles; t++) {
        const k = half.kinds[t], along = dot(normalOf(half.positions, t), up);
        if (k === MOTHER_FACE.key || k === MOTHER_FACE.socket) assert.ok(along * -facing >= Math.sin(KEY_DRAFT) - 1e-4, `ball ${radius}: a key's face the wrong way`);
        if (k === MOTHER_FACE.dimple || k === MOTHER_FACE.lug) assert.ok(along * facing > 0, `ball ${radius}: a lug's face the wrong way`);
        const c = [0, 1, 2].map(n => key(corner(half.positions, t, n)));
        for (let n = 0; n < 3; n++) { const e = `${c[n]}>${c[(n + 1) % 3]}`; directed.set(e, (directed.get(e) ?? 0) + 1); }
      }
      for (const [e, n] of directed) { const [a, b] = e.split('>'); assert.ok(n === 1 && directed.get(`${b}>${a}`) === 1, `ball ${radius}: open at ${e}`); }
      // Every lug placed has its dimple, and a tab of its own (its outer face at least six tenths of 30 × 25 mm).
      const lugs = made.lugs.length / 8, dimpleAreas = new Array(lugs).fill(0), tabAreas = new Array(lugs).fill(0);
      const lugOfPlace = ([u, v]) => { for (let i = 0; i < lugs; i++) { const [pu, pv] = plan(made.lugs.slice(i * 8, i * 8 + 3)), o = [dot(made.lugs.slice(i * 8 + 3, i * 8 + 6), f.e1), dot(made.lugs.slice(i * 8 + 3, i * 8 + 6), f.e2)]; const out = (u - pu) * o[0] + (v - pv) * o[1], along = -(u - pu) * o[1] + (v - pv) * o[0]; if (Math.abs(along) <= LUG_WIDE_MM / 2 + 1e-6 && out >= -20 && out <= LUG_OUT_MM + 1e-6) return i; } return -1; };
      for (let t = 0; t < half.triangles; t++) {
        const k = half.kinds[t];
        if (k !== MOTHER_FACE.dimple && k !== MOTHER_FACE.lug) continue;
        const middle = [0, 1].map(a => [0, 1, 2].reduce((sum, n) => sum + plan(corner(half.positions, t, n))[a], 0) / 3), i = lugOfPlace(middle);
        assert.ok(i >= 0, `ball ${radius}: a lug's face away from every lug`);
        (k === MOTHER_FACE.dimple ? dimpleAreas : tabAreas)[i] += normalOf(half.positions, t)[3] * Math.abs(dot(normalOf(half.positions, t), up));
      }
      const dimple = Math.PI * (DIMPLE_ACROSS_MM / 2) ** 2;
      dimpleAreas.forEach((area, i) => assert.ok(Math.abs(area - dimple) < .05 * dimple, `ball ${radius}, lug ${i}: its dimple ${area} mm² on the plan`));
      tabAreas.forEach((area, i) => assert.ok(area + dimpleAreas[i] >= .6 * LUG_WIDE_MM * LUG_OUT_MM, `ball ${radius}, lug ${i}: its tab ${area} mm²`));
    });
  }
});

test('after review: no gap round the rim over 120 mm once the lugs have slid; where one cannot be closed, it is said', async () => {
  const strict = 5 * Math.PI / 180;
  for (const rise of [u => 0, u => Math.max(0, u - 20) * Math.tan(30 * Math.PI / 180), (u, v) => 10 * Math.sin(3 * Math.atan2(v, u))]) {
    const made = await motherMould(leaning(rise), { lugLean: strict }), lugs = made.lugs.length / 8;
    if (lugs < 2) continue;
    // (The lugs' places round the mould, in order; the straight line between two is no longer than the rim between them.)
    const at = Array.from({ length: lugs }, (_, i) => plan(made.lugs.slice(i * 8, i * 8 + 3)));
    const mid = [0, 1].map(a => at.reduce((sum, p) => sum + p[a], 0) / lugs);
    at.sort((p, q) => Math.atan2(p[1] - mid[1], p[0] - mid[0]) - Math.atan2(q[1] - mid[1], q[0] - mid[0]));
    const widest = Math.max(...at.map((p, i) => Math.hypot(p[0] - at[(i + 1) % lugs][0], p[1] - at[(i + 1) % lugs][1])));
    if (made.lugsGap > 0) assert.match(motherSaid(made, 1), new RegExp(`, ${Math.round(made.lugsGap)} mm apart round the rim at the most \\(more than 120\\)`));
    else assert.ok(widest <= LUG_EVERY_MM + 1e-6, `lugs ${widest} mm apart`);
  }
  // The blocks: long boxes too, the lugs slid and measured again.
  const two = { ...surface, piece: Uint8Array.from(surface.piece, k => k === 0 ? 0 : 1) }, pulls = [0, 0, 1, 0, 0, -1];
  for (const [sx, sy] of [[1, 1], [4, 1], [3, 2]]) {
    const long = { ...two, points: Float32Array.from(two.points, (x, i) => i % 6 === 0 ? x * sx : i % 6 === 1 ? x * sy : x) };
    const block = await blockFrame({ points: long.points, piece: long.piece, pulls, seams: seamsOf(long, pulls), wall: WALL, spacing: long.spacing * Math.max(sx, sy) ** .5, unit: 1 });
    const found = blockLugs(block), arcs = found.lugs.map(lug => lug.along).length;
    assert.ok(arcs >= 4);
    const roots = found.lugs.map(lug => [lug.a[0] * lug.root - lug.a[1] * lug.along, lug.a[1] * lug.root + lug.a[0] * lug.along]).sort((p, q) => Math.atan2(p[1], p[0]) - Math.atan2(q[1], q[0]));
    const widest = Math.max(...roots.map((p, i) => Math.hypot(p[0] - roots[(i + 1) % roots.length][0], p[1] - roots[(i + 1) % roots.length][1])));
    assert.ok(found.gap > 0 || widest <= LUG_EVERY_MM + 1e-6, `${sx} × ${sy}: lugs ${widest} mm apart`);
  }
});

test('after review: the words say which lugs stand in pairs, and a gap still too wide', () => {
  assert.equal(lugsSaid(7, 8, 1, undefined, { paired: 6 }), '7 clamp lugs (6 in opposite pairs) (1 more could not go: the rim leans 15 degrees or more there, or leaves no room)');
  assert.equal(lugsSaid(1, 4, 3, undefined, { paired: 0 }), '1 clamp lug (3 more could not go: the rim leans 15 degrees or more there, or leaves no room)');
  assert.equal(lugsSaid(4, 4, 0, undefined, { paired: 4, gap: 170.4 }), '4 clamp lugs in opposite pairs, 170 mm apart round the rim at the most (more than 120)');
  assert.equal(lugsSaid(4, 4, 0, undefined, { gap: 100 }), '4 clamp lugs in opposite pairs');
});

test('after review: the keys stay unevenly spaced however far they slide', async () => {
  for (const rise of [u => 0, u => u * Math.tan(20 * Math.PI / 180), (u, v) => 6 * Math.sin(2 * Math.atan2(v, u))]) {
    const made = await motherMould(leaning(rise));
    if (made.keys.length / 3 < 3) continue;
    const all = cornersOf(made.halves[0], [MOTHER_FACE.outside]), mid = [0, 1].map(a => all.reduce((sum, p) => sum + p[a], 0) / all.length);
    const turns = [0, 3, 6].map(q => { const [u, v] = plan(made.keys.slice(q, q + 3)); return (Math.atan2(v - mid[1], u - mid[0]) / (2 * Math.PI) + 1) % 1; }).sort((p, q) => p - q);
    const gaps = [turns[1] - turns[0], turns[2] - turns[1], 1 - turns[2] + turns[0]];
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) assert.ok(Math.abs(gaps[i] - gaps[j]) > .02, `gaps ${gaps.map(x => x.toFixed(3))}`);
  }
});

test('after review: on a parting that is not flat, each block\'s lugs stay on its own side of it: no place in both blocks as Make blocks samples them; the lattice no taller than the lugs need', async () => {
  const { blockSolids } = await load('matrix-make');
  const two = { ...surface, piece: Uint8Array.from(surface.piece, k => k === 0 ? 0 : 1) }, pulls = [0, 0, 1, 0, 0, -1];
  const flat = await blockFrame({ points: two.points, piece: two.piece, pulls, seams: seamsOf(two, pulls), wall: WALL, spacing: two.spacing, unit: 1 });
  // (The parting bent: waves along both ways and a tilt, a few millimetres, so the plane fitted beside each lug
  // differs from it inside the box.)
  const bent = { ...flat, parting: Float32Array.from(flat.parting, (z, n) => { const u = flat.u0 + (n % flat.nu) * flat.g, v = flat.v0 + Math.floor(n / flat.nu) * flat.g; return z + 1.2 * Math.sin(u / 9) + 1 * Math.cos(v / 7) + .03 * u; }) };
  const found = blockLugs(bent);
  assert.ok(found.lugs.length >= 4);
  const layout = blockSolids(bent, true), blocks = [layout.cheap(0), layout.cheap(1)];
  let both = 0, inLug = 0;
  for (const lug of found.lugs) {
    for (let n = Math.min(...lug.start) - 2; n <= lug.end + 1; n += .5) for (let h = lug.along - 16; h <= lug.along + 16; h += 1) for (let dz = -12; dz <= 12; dz += .25) {
      const u = lug.a[0] * n - lug.a[1] * h, v = lug.a[1] * n + lug.a[0] * h, w = lug.plane[0] + dz;
      const a = blocks[0](u, v, w), b = blocks[1](u, v, w);
      if (a < -1e-6 && b < -1e-6) both++;
      if (n > lug.end - LUG_OUT_MM + 2 && n < lug.end - 2 && Math.abs(h - lug.along) < 10 && Math.abs(dz) > 2 && Math.abs(dz) < 6 && (dz > 0 ? a : b) < 0) inLug++;
    }
  }
  assert.equal(both, 0, `${both} places in both blocks`);
  assert.ok(inLug > 1000, `${inLug} places in the lugs`);
  // The lattice: each block's part reaches only as far along the axis as its tabs do, not two lugs' thickness more.
  const plain = blockSolids(bent, false);
  for (const k of [0, 1]) {
    const withLugs = layout.range(k), without = plain.range(k), tall = r => r[5] - r[2];
    assert.ok(tall(withLugs) - tall(without) <= LUG_THICK_MM, `block ${k + 1}: ${tall(withLugs) - tall(without)} taller`);
  }
});

// Step 4 (docs/matrix-mother.md, picks 3, 17, 18 and 37 to 46): each half as it will print. The grid of ribs and
// openings, the flange chamfered under, the foot, the grid carried down to it, cut into sections where too large for
// the printer, and the printing check. The check itself on plans built to pass and to fail: matrix-print.test.mjs.
const { motherPoseFit } = await load('matrix-mother');
const { RIB_DEEP_MM, RIB_WIDE_MM, RIDGE_THICK_MM, CLAMP_EVERY_MM, LEDGE_MM } = await load('matrix-print');
/** Each section of a half (its triangles in turn): closed, every edge met once each way, and its volume. */
const sectionsOf = half => {
  const out = [];
  let at = 0;
  for (const section of half.print.sections) {
    const directed = new Map();
    let volume = 0;
    for (let t = at; t < at + section.triangles; t++) {
      const c = [0, 1, 2].map(k => corner(half.positions, t, k));
      for (let k = 0; k < 3; k++) { const e = `${key(c[k])}>${key(c[(k + 1) % 3])}`; directed.set(e, (directed.get(e) ?? 0) + 1); }
      volume += dot(c[0], [c[1][1] * c[2][2] - c[1][2] * c[2][1], c[1][2] * c[2][0] - c[1][0] * c[2][2], c[1][0] * c[2][1] - c[1][1] * c[2][0]]) / 6;
    }
    let open = 0;
    for (const [e, count] of directed) { const [a, b] = e.split('>'); if (count !== 1 || directed.get(`${b}>${a}`) !== 1) open++; }
    out.push({ from: at, to: at + section.triangles, open, volume });
    at += section.triangles;
  }
  assert.equal(at, half.triangles);
  return out;
};
/** A ball 200 mm across in three pieces, and its mother mould: with its lugs each half is 308 mm across, too large for
 * the printer's bed, so each is printed in sections. And the same without the printing step, to compare. */
const large = await (async () => { const s = ball({ radius: 100, count: 20000 }), f = await frameOf(s); return { frame: f, mother: await motherMould(f, { colours: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }), solid: await motherMould(f, { print: false }) }; })();

test('step 4, the grid: each half open between ribs, the openings\' sides square to the lift; the grid\'s outside 12 mm off the inside; each section closed and wound outwards', () => {
  for (const [which, mm, step3] of [[mother, frame, null], [large.mother, large.frame, large.solid]]) {
    which.halves.forEach((half, side) => {
      assert.ok(half.print, 'no printing step');
      assert.ok(half.print.openings >= 2, `${half.print.openings} openings`);
      for (const { open, volume } of sectionsOf(half)) { assert.equal(open, 0, `half ${side}: a section is open`); assert.ok(volume > 0); }
      // (The openings' sides stand square to the lift, as the flange's side does: more of them than the solid skin has.)
      let sides = 0;
      for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.side) { sides++; assert.ok(Math.abs(dot(normalOf(half.positions, t), mm.m)) < 1e-4); }
      if (step3) {
        assert.ok(sides > step3.halves[side].kinds.filter(kind => kind === MOTHER_FACE.side).length);
        // A sixth of the backs' footprint or more is open on the plan of the large ball (its plan's cells are 4 mm).
        assert.ok(half.print.open > .15 && half.print.open < .8, `${half.print.open} open`);
      }
    });
  }
  // The ribs: of the grid's outside, a good share stands its 12 mm off the inside at right angles (the rest is the
  // solid skin round the flange and the buttons, 5 mm, or more where carried down to the foot); none under 5 mm.
  const half = large.mother.halves[0], inside = [];
  for (let t = 0; t < half.triangles; t++) if ([MOTHER_FACE.inside, MOTHER_FACE.button].includes(half.kinds[t])) inside.push(t);
  let ribbed = 0, counted = 0;
  for (let t = 0; t < half.triangles; t += 3) {
    if (half.kinds[t] !== MOTHER_FACE.outside) continue;
    const p = corner(half.positions, t, 0);
    let least = Infinity;
    for (const q of inside) { const a = corner(half.positions, q, 0); if (Math.abs(a[0] - p[0]) + Math.abs(a[1] - p[1]) + Math.abs(a[2] - p[2]) < 60) least = Math.min(least, toTriangle(p, a, corner(half.positions, q, 1), corner(half.positions, q, 2))); }
    if (!Number.isFinite(least)) continue;
    counted++;
    assert.ok(least >= MOTHER_SKIN_MM * .9, `the outside ${least} off the inside`);
    if (least >= RIB_DEEP_MM * .9) ribbed++;
  }
  assert.ok(counted > 200 && ribbed / counted > .3, `${ribbed} of ${counted} 12 mm off`);
  assert.equal(RIB_WIDE_MM, 6); assert.equal(RIB_DEEP_MM, 12);
});

test('step 4, the pose: each section stands on a flat foot, the furthest of its outside along the lift; laid on it, its inside, buttons, keys and parting all face up, and no face of its outside but the clamp lugs\' faces the bed past 45 degrees', () => {
  for (const [which, f] of [[mother, frame], [large.mother, large.frame]]) {
    which.halves.forEach((half, side) => {
      const out = side === 0 ? f.m : f.m.map(x => -x), lugCorners = new Set();
      for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.lug || half.kinds[t] === MOTHER_FACE.dimple) for (let c = 0; c < 3; c++) lugCorners.add(key(corner(half.positions, t, c)));
      for (const { from, to } of sectionsOf(half)) {
        // The foot: every corner of it at one height along the lift, and nothing of the section beyond it.
        let foot = null, furthest = -Infinity;
        for (let t = from; t < to; t++) for (let c = 0; c < 3; c++) {
          const h = dot(corner(half.positions, t, c), out);
          furthest = Math.max(furthest, h);
          if (half.kinds[t] === MOTHER_FACE.foot) { foot ??= h; assert.ok(Math.abs(h - foot) < 1e-3, `the foot is not flat: ${h} and ${foot}`); }
        }
        assert.ok(foot !== null && Math.abs(furthest - foot) < 1e-3, `the foot ${foot}, the furthest ${furthest}`);
        let steep = 0;
        const byEdge = new Map();
        for (let t = from; t < to; t++) if (half.kinds[t] === MOTHER_FACE.outside || half.kinds[t] === MOTHER_FACE.foot) for (let e = 0; e < 3; e++) { const edge = [key(corner(half.positions, t, e)), key(corner(half.positions, t, (e + 1) % 3))].sort().join('|'); if (!byEdge.has(edge)) byEdge.set(edge, []); byEdge.get(edge).push(t); }
        for (let t = from; t < to; t++) {
          const kind = half.kinds[t], down = dot(normalOf(half.positions, t), out);
          // (Laid on its foot, up is against `out`: the inside and all that touches the backs or the other half faces up.)
          if ([MOTHER_FACE.inside, MOTHER_FACE.button, MOTHER_FACE.parting, MOTHER_FACE.key, MOTHER_FACE.socket].includes(kind)) assert.ok(-down >= Math.sin(MOTHER_DRAFT) - 1e-4, `an inside face ${down} faces down`);
          if (kind !== MOTHER_FACE.outside) continue;
          // (Its outside faces the bed: past 45 degrees where it faces it more nearly than 45 degrees from straight
          // down, with the check's 2 per cent slack; but a ledge within 2 mm of the bed, a shallow dip from the foot between
          // parts standing on it (a short bridge, within 6 mm of the bed), and the faces of and round a
          // clamp lug's tab (under the tab and its dimple the flange is not chamfered), are the check's own exceptions.)
          const cs = [0, 1, 2].map(c => corner(half.positions, t, c));
          const middle = [0, 1, 2].map(a => (cs[0][a] + cs[1][a] + cs[2][a]) / 3), nearLug = Array.from({ length: which.lugs.length / 8 }, (_, i) => which.lugs.subarray(i * 8, i * 8 + 3)).some(at => Math.hypot(...[0, 1, 2].map(a => middle[a] - at[a])) < LUG_WIDE_MM / 2 + DIMPLE_ACROSS_MM + 2 * f.g);
          const bridged = cs.some(c => foot - dot(c, out) < 1e-3) && cs.every(c => foot - dot(c, out) < 6);
          if (nearLug || bridged || cs.some(c => lugCorners.has(key(c))) || cs.every(c => foot - dot(c, out) < LEDGE_MM)) continue;
          // (Nor a face no more than 70 degrees from upright across a crease rising into the half, the far corner of
          // each face beside it beyond its plane: the check's own exception, where two steep faces meet at a corner of
          // the flange's chamfer.)
          if (down < 1 / Math.hypot(1, Math.tan(20 * Math.PI / 180))) {
            const n = normalOf(half.positions, t), others = [];
            for (let e = 0; e < 3; e++) for (const u of byEdge.get([key(cs[e]), key(cs[(e + 1) % 3])].sort().join('|')) ?? []) {
              if (u === t) continue;
              const far = [0, 1, 2].map(c => corner(half.positions, u, c)).find(c => !cs.some(k => key(k) === key(c)));
              if (far) others.push(far);
            }
            if (others.length >= 2 && others.every(c => dot([0, 1, 2].map(a => c[a] - cs[0][a]), n) > .05 * f.g)) continue;
          }
          if (down > 1 / Math.hypot(1, .98) + 1e-6) steep++;
        }
        assert.equal(steep, 0, `half ${side}: ${steep} faces of the outside past 45 degrees`);
      }
    });
  }
});

test('step 4, the printing check: on the balls nothing wants support but the clamp lugs\' tabs, and the line says so', () => {
  for (const which of [mother, large.mother]) for (const half of which.halves) {
    assert.ok(half.print.faults.length >= 4, `${half.print.faults.length} faults`);
    assert.ok(half.print.faults.every(fault => fault.tab), JSON.stringify(half.print.faults.filter(fault => !fault.tab)));
    assert.ok(half.print.foot > 0);
  }
  assert.match(motherSaid(mother, 1), /; printed cavity up on a flat foot, at the model's size \(it is the wet size\) the upper half is \d+ × \d+ × \d+ mm and the lower \d+ × \d+ × \d+ mm: each fits the printer's 300 × 300 × 350 mm; each prints without support but for its clamp lugs' tabs \(4 on each half: a little support under each\)$/);
});

test('step 4, sections: a half too large for the printer\'s bed is cut along the lift into sections that each fit, meeting on one plane, clamped along each cut; each closed and wound outwards; the line says so', () => {
  const { mother: big, frame: f } = large;
  assert.equal(big.scale, 1);
  big.halves.forEach(half => {
    const print = half.print;
    // The half, lugs and all, is over 300 mm across at every turn: too large for the bed laid cavity up.
    assert.equal(motherPoseFit(half.turns, Math.max(...print.sections.map(s => s.tall)), 1, 1).bed, false);
    assert.ok(print.split && print.sections.length >= 2 && print.cuts >= 1, `${print.sections.length} sections, ${print.cuts} cuts`);
    for (const section of print.sections) assert.equal(motherPoseFit(section.turns, section.tall, 1, 1).fits, true, `a section ${section.across} × ${section.tall}`);
    // Each cut a plane along the lift, square to one of the plan's own two ways: its faces square to the lift, and
    // on planes the sections share.
    const planes = sectionsOf(half).map(({ from, to, open }) => {
      assert.equal(open, 0);
      const at = new Set();
      for (let t = from; t < to; t++) {
        if (half.kinds[t] !== MOTHER_FACE.cut) continue;
        const n = normalOf(half.positions, t), along = Math.abs(dot(n, f.e1)) > .999 ? f.e1 : f.e2;
        assert.ok(Math.abs(dot(n, f.m)) < 1e-4, 'a cut face leans');
        assert.ok(Math.abs(Math.abs(dot(n, along)) - 1) < 1e-4, 'a cut face is not square to the plan');
        at.add(`${along === f.e1 ? 'u' : 'v'}${(dot(corner(half.positions, t, 0), along) / f.g).toFixed(2)}`);
      }
      return at;
    });
    for (const at of planes) { assert.ok(at.size >= 1); for (const plane of at) assert.ok(planes.filter(other => other.has(plane)).length >= 2, `the cut at ${plane} is the face of one section only`); }
    assert.ok(print.clamps >= 2 * print.cuts);
  });
  assert.match(motherSaid(big, 1), /the upper half is \d+ × \d+ × \d+ mm \(in 2 sections cut along the lift, the largest \d+ × \d+ × \d+ mm, clamped along the cut at 4 places\) and the lower \d+ × \d+ × \d+ mm \(in 2 sections cut along the lift, the largest \d+ × \d+ × \d+ mm, clamped along the cut at 4 places\): each section fits the printer's 300 × 300 × 350 mm; each prints without support but for its clamp lugs' tabs \(8 on each half: a little support under each\)$/);
  // Without the printing step (step 3's solid skin, for comparing) the same half was named as too large.
  assert.match(motherSaid(large.solid, 1), /upper and lower do not fit the printer's 300 × 300 × 350 mm \(to be split, a later step\)$/);
  assert.equal(RIDGE_THICK_MM, 10); assert.equal(CLAMP_EVERY_MM, 120);
});

test('step 4, the fit as it prints: on its foot, its plan on the 300 × 300 bed at some turn and no taller than 350; the words where a half is too tall, too large even in sections, or wants support', () => {
  const turns = (L, W) => { const out = new Float32Array(60); for (let q = 0; q < 30; q++) { const r = q * 3 * Math.PI / 180, a = L * Math.cos(r) + W * Math.sin(r), b = L * Math.sin(r) + W * Math.cos(r); out[q * 2] = Math.max(a, b); out[q * 2 + 1] = Math.min(a, b); } return out; };
  // (Laid on its foot it stands on end no more: a half 340 × 100 × 60 does not fit, which any pose let fit in step 3.)
  const fit = motherPoseFit(turns(280, 200), 120, 1, 1);
  assert.equal(fit.fits, true); assert.ok(Math.abs(fit.sides[0] - 280) < 1e-3 && Math.abs(fit.sides[1] - 200) < 1e-3 && fit.sides[2] === 120);
  assert.equal(motherPoseFit(turns(340, 100), 60, 1, 1).bed, false);
  assert.equal(motherPoseFit(turns(280, 200), 360, 1, 1).high, false);
  // (At the mould's size: 280 at × 1.1 is 308.)
  assert.equal(motherPoseFit(turns(280, 200), 120, 1, 1.1).bed, false);
  const half = (sections, more = {}) => ({ ...mother.halves[0], print: { sections, cuts: sections.length - 1, clamps: 2 * (sections.length - 1), split: true, faults: [], openings: 5, open: .3, foot: 100, ...more } });
  const section = (L, W, tall) => ({ turns: turns(L, W), across: [L, W], tall, triangles: 1 });
  const tall = { ...mother, scale: 1, halves: [half([section(200, 150, 360)]), half([section(200, 150, 100)])] };
  assert.match(motherSaid(tall, 1), /: the upper half is too tall to print cavity up \(360 mm; the printer takes 350\); each prints without support$/);
  const none = { ...mother, scale: 1, halves: [half([section(500, 400, 100)], { split: false }), half([section(200, 150, 100)])] };
  assert.match(motherSaid(none, 1), /: the upper half does not fit the printer's 300 × 300 bed even in 16 sections; each prints/);
  const faulty = { ...mother, scale: 1, halves: [half([section(200, 150, 100)], { faults: [{ kind: 'overhang', reach: 14, tab: false }, { kind: 'overhang', reach: 30, tab: true }] }), half([section(200, 150, 100)])] };
  assert.match(motherSaid(faulty, 1), /: each fits the printer's 300 × 300 × 350 mm; the upper half would want support: past 45 degrees in 1 place \(the widest reaching 14 mm out\); and the clamp lugs' tabs want a little support under each$/);
});

test('step 4 off (for comparing): step 3\'s solid skin, with no foot, cut or printing step; the keys, lugs, parting and buttons the same either way', () => {
  for (const half of large.solid.halves) {
    assert.equal(half.print, undefined);
    assert.ok(!half.kinds.includes(MOTHER_FACE.foot) && !half.kinds.includes(MOTHER_FACE.cut));
  }
  assert.deepEqual(Array.from(large.solid.lugs), Array.from(large.mother.lugs)); assert.deepEqual(Array.from(large.solid.keys), Array.from(large.mother.keys));
  const parting = half => { const list = []; for (let t = 0; t < half.triangles; t++) if ([MOTHER_FACE.parting, MOTHER_FACE.key, MOTHER_FACE.socket].includes(half.kinds[t])) list.push([0, 1, 2].map(c => key(corner(half.positions, t, c))).sort().join('|')); return list.sort(); };
  large.mother.halves.forEach((half, side) => assert.deepEqual(parting(half), parting(large.solid.halves[side])));
});

// After review (step 4).
const { motherResplit } = await load('matrix-mother');
/** A long form (an ellipsoid about 360 mm long, 120 across, in three pieces) whose backs' plan is coarse (cells over
 * 6 mm): its mother mould with the printing step and without. */
const coarse = await (async () => {
  const s = ball({ radius: 60, count: 20000 }), points = Float32Array.from(s.points);
  for (let i = 0; i < points.length; i += 6) { points[i] *= 3; const nx = points[i + 3] / 3, l = Math.hypot(nx, points[i + 4], points[i + 5]); points[i + 3] = nx / l; points[i + 4] /= l; points[i + 5] /= l; }
  const f = await frameOf({ ...s, points, spacing: s.spacing * 3 });
  return { frame: f, mother: await motherMould(f, { colours: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }), solid: await motherMould(f, { print: false }) };
})();

test('after review: on a coarse plan (cells over 6 mm) every section is still a closed solid: ribs at least two cells wide, and no two openings touching at a corner', () => {
  assert.ok(coarse.frame.g > 6, `cells ${coarse.frame.g}`);
  for (const half of coarse.mother.halves) {
    assert.ok(half.print.sections.length >= 2);
    for (const { open, volume } of sectionsOf(half)) { assert.equal(open, 0, 'a section is open'); assert.ok(volume > 0); }
  }
});

test('after review: the buttons whole whatever the plan: their faces the same with the grid as with the solid skin, on a coarse plan and a fine one', () => {
  const buttons = half => { const list = []; for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.button) list.push([0, 1, 2].map(c => key(corner(half.positions, t, c))).sort().join('|')); return list.sort(); };
  for (const { mother: printed, solid } of [coarse, large]) printed.halves.forEach((half, side) => {
    const want = buttons(solid.halves[side]);
    assert.ok(want.length > 0);
    assert.deepEqual(buttons(half), want, `half ${side}`);
  });
});

test('after review: each section as tall as it stands, the keys on its flange and all; the parting faces the same in both halves on a coarse plan', () => {
  for (const [which, f] of [[mother, frame], [coarse.mother, coarse.frame]]) which.halves.forEach((half, side) => {
    const out = side === 0 ? f.m : f.m.map(x => -x);
    for (const [s, { from, to }] of sectionsOf(half).entries()) {
      let lo = Infinity, hi = -Infinity;
      for (let t = from; t < to; t++) for (let c = 0; c < 3; c++) { const h = dot(corner(half.positions, t, c), out); lo = Math.min(lo, h); hi = Math.max(hi, h); }
      assert.ok(half.print.sections[s].tall >= hi - lo - 1e-3, `section ${s}: ${half.print.sections[s].tall} tall, its triangles ${hi - lo}`);
    }
  });
  const faces = half => { const set = []; for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.parting) set.push([0, 1, 2].map(c => key(corner(half.positions, t, c))).sort().join('|')); return set.sort(); };
  assert.deepEqual(faces(coarse.mother.halves[0]), faces(coarse.mother.halves[1]));
});

test('after review: the keys and sockets the same with the grid as with the solid skin (never thinned by the flange\'s bevel or trim)', async () => {
  const solid = await motherMould(frame, { print: false });
  const of = half => { const list = []; for (let t = 0; t < half.triangles; t++) if ([MOTHER_FACE.key, MOTHER_FACE.socket].includes(half.kinds[t])) list.push([0, 1, 2].map(c => key(corner(half.positions, t, c))).sort().join('|')); return list.sort(); };
  mother.halves.forEach((half, side) => assert.deepEqual(of(half), of(solid.halves[side])));
  // (Over each socket the upper flange keeps its full thickness: nothing of its outside within the key's reach nearer
  // the parting than the flange's 10 mm.)
  for (let i = 0; i < mother.keys.length / 3; i++) {
    const [ku, kv, kh] = plan([mother.keys[i * 3], mother.keys[i * 3 + 1], mother.keys[i * 3 + 2]]);
    for (const [u, v, h] of cornersOf(mother.halves[0], [MOTHER_FACE.outside, MOTHER_FACE.foot])) if (Math.hypot(u - ku, v - kv) < KEY_ACROSS_MM / 2) assert.ok(Math.abs(h - kh) >= MOTHER_THICK_MM - .3, `${h - kh} over a socket`);
  }
});

test('after review: asked again for another mould\'s size only where the halves were cut into sections, or would no longer lie on the bed', () => {
  assert.equal(motherResplit(mother, 1), false); assert.equal(motherResplit(mother, 1 / .93), false, 'one piece a half that fits either way');
  assert.equal(motherResplit(mother, 3), true, 'too large for the bed at three times');
  assert.equal(motherResplit(large.mother, 1), false); assert.equal(motherResplit(large.mother, 1 / .93), true, 'cut into sections');
  assert.equal(motherResplit(large.solid, 2), false, 'no printing step');
  assert.equal(motherResplit({ made: false, why: MOTHER_NOT.two }, 2), false);
});

test('after review: the words: a solid skin, each half named, each half\'s own tabs', () => {
  assert.match(motherSaid(mother, 1), /\(a solid 5 mm skin round the flange and the buttons\)/);
  const half = (tabs, L) => ({ ...mother.halves[0], print: { sections: [{ turns: new Float32Array(60).fill(L), across: [L, L], tall: 400, triangles: 1 }], cuts: 0, clamps: 0, split: true, faults: Array.from({ length: tabs + 2 }, () => ({ kind: 'overhang', reach: 25, tab: true })), tabs, openings: 5, open: .3, foot: 100 } });
  const both = { ...mother, scale: 1, halves: [half(4, 200), half(3, 400)] };
  assert.match(motherSaid(both, 1), /: the upper half is too tall to print cavity up \(400 mm; the printer takes 350\); the lower half does not fit the printer's 300 × 300 bed and is too tall to print cavity up \(400 mm; the printer takes 350\); each prints without support but for its clamp lugs' tabs \(4 on the upper half and 3 on the lower: a little support under each\)$/);
});

test('after review: on a coarse plan (cells over 4 mm, a large form) no key finds room on the flange, and the line says so plainly, not that the flange leans; the flange stays the 20 mm of the picks', async () => {
  // (A key's patch is a disc of whole cells round its 10 mm foot: on cells over 4 mm, up to 21 mm across, more than the
  // 20 mm flange holds. Widening the flange for them is the user's question; until then, the line says why.)
  const coarse = await (async () => { const s = ball({ radius: 140, count: 9000 }), f = await frameOf(s); return { frame: f, mother: await motherMould(f) }; })();
  for (const [name, { frame: f, mother: made }] of [['the 200 mm ball', large], ['the 280 mm ball', coarse]]) {
    assert.ok(f.g > 4, `${name}: cells ${f.g} mm`);
    assert.equal(made.keys.length, 0, `${name}: ${made.keys.length / 3} keys`);
    assert.equal(made.keysLean, 0); assert.equal(made.keysCoarse, true); assert.equal(made.flange, 20);
    assert.match(motherSaid(made, 1), /; 0 of 3 keys between the halves \(no room left on the flange for them: the plan is coarse on a form this large\), \d+ clamp lugs/);
  }
  // On a plan fine enough, all three go, and nothing is said of coarseness.
  assert.equal(mother.keys.length / 3, 3); assert.equal(mother.keysLean, 0); assert.equal(mother.keysCoarse, false); assert.ok(frame.g <= 4);
});

test('after review: the words say why keys could not all go: no room left, or none level enough, or both', () => {
  assert.equal(lugsSaid(8, 8, 0, { placed: 2, wanted: 3, lean: 1 }), '2 of 3 keys between the halves (no room on the flange level enough for the rest), 8 clamp lugs in opposite pairs');
  assert.equal(lugsSaid(8, 8, 0, { placed: 2, wanted: 3 }), '2 of 3 keys between the halves (no room on the flange level enough for the rest), 8 clamp lugs in opposite pairs');
  assert.equal(lugsSaid(8, 8, 0, { placed: 0, wanted: 3, lean: 0 }), '0 of 3 keys between the halves (no room left on the flange for them), 8 clamp lugs in opposite pairs');
  assert.equal(lugsSaid(8, 8, 0, { placed: 2, wanted: 3, lean: 0 }), '2 of 3 keys between the halves (no room left on the flange for the rest), 8 clamp lugs in opposite pairs');
  assert.equal(lugsSaid(8, 8, 0, { placed: 0, wanted: 3, lean: 0, coarse: true }), '0 of 3 keys between the halves (no room left on the flange for them: the plan is coarse on a form this large), 8 clamp lugs in opposite pairs');
  assert.equal(lugsSaid(8, 8, 0, { placed: 1, wanted: 3, lean: 1 }), '1 of 3 keys between the halves (no room on the flange, or none level enough, for the rest), 8 clamp lugs in opposite pairs');
  // (A flange leaning too much: the keys that do not go are counted as leaning, as the older words had it.)
  return (async () => {
    const made = await motherMould(leaning(u => u * Math.tan(60 * Math.PI / 180))), missing = 3 - made.keys.length / 3;
    assert.ok(missing > 0); assert.equal(made.keysLean, missing);
  })();
});

test('after review: on forms 80 to 130 mm across, the flange\'s edge beside each key is bevelled as elsewhere: nothing wants support but the clamp lugs\' tabs, and the line says so; over each socket the upper flange keeps its full thickness, and 4 mm over the socket everywhere', async () => {
  // (A key's disc and a cell more round it was kept out of the bevel: on plans of 2 to 4 mm cells it reached the
  // flange's outer edge, which was left flat underneath beside each key, so each half wanted support there.)
  for (const radius of [40, 50, 65]) {
    const f = await frameOf(ball({ radius })), made = await motherMould(f), at = p => [dot(p, f.e1), dot(p, f.e2), dot(p, f.m)], name = `the ${radius * 2} mm ball`;
    assert.equal(made.keys.length / 3, 3, `${name}: ${made.keys.length / 3} keys`);
    assert.ok(f.g > 2 && f.g < 4, `${name}: cells ${f.g} mm`);
    for (const half of made.halves) assert.ok(half.print.faults.every(fault => fault.tab), `${name}: ${JSON.stringify(half.print.faults.filter(fault => !fault.tab))}`);
    assert.match(motherSaid(made, 1), /; each prints without support but for its clamp lugs' tabs \(\d+ on each half: a little support under each\)$/);
    // Over each socket: the upper half's outside within the key's foot its full 10 mm off the key's base at every corner
    // (as the 60 mm ball's are), and, sampled across the socket, at least 4 mm over the socket's own face (pick 26).
    const upper = made.halves[0], tris = kinds => { const list = []; for (let t = 0; t < upper.triangles; t++) if (kinds.includes(upper.kinds[t])) list.push([0, 1, 2].map(c => at(corner(upper.positions, t, c)))); return list; };
    const outside = tris([MOTHER_FACE.outside, MOTHER_FACE.foot]), socket = tris([MOTHER_FACE.socket]);
    const over = (list, u, v) => {
      for (const [a, b, c] of list) {
        const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
        if (Math.abs(d) < 1e-12) continue;
        const l1 = ((b[1] - c[1]) * (u - c[0]) + (c[0] - b[0]) * (v - c[1])) / d, l2 = ((c[1] - a[1]) * (u - c[0]) + (a[0] - c[0]) * (v - c[1])) / d, l3 = 1 - l1 - l2;
        if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) return l1 * a[2] + l2 * b[2] + l3 * c[2];
      }
      return NaN;
    };
    for (let i = 0; i < made.keys.length / 3; i++) {
      const [ku, kv, kh] = at([made.keys[i * 3], made.keys[i * 3 + 1], made.keys[i * 3 + 2]]), near = list => list.filter(tri => tri.some(([u, v]) => Math.hypot(u - ku, v - kv) < KEY_ACROSS_MM / 2 + 2 * f.g));
      let corners = 0, sampled = 0;
      for (const tri of outside) for (const [u, v, h] of tri) if (Math.hypot(u - ku, v - kv) < KEY_ACROSS_MM / 2) { corners++; assert.ok(Math.abs(h - kh) >= MOTHER_THICK_MM - .3, `${name}: ${h - kh} over a socket`); }
      const outsideNear = near(outside), socketNear = near(socket);
      for (let r = 0; r < KEY_ACROSS_MM / 2 - .05; r += .25) for (let w = 0; w < 48; w++) {
        const u = ku + r * Math.cos(w * Math.PI / 24), v = kv + r * Math.sin(w * Math.PI / 24), o = over(outsideNear, u, v), s = over(socketNear, u, v);
        if (!Number.isFinite(o) || !Number.isFinite(s)) continue;
        sampled++;
        assert.ok(o - s >= 4 - 1e-3, `${name}: ${o - s} mm over socket ${i + 1} at ${r} mm from its middle`);
      }
      assert.ok(corners > 0 && sampled > 500, `${name}: ${corners} corners and ${sampled} places over socket ${i + 1}`);
    }
  }
});
