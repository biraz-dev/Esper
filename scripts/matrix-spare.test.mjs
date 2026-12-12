import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's pour opening and spare, step 3 of the mother mould (src/matrix-spare.ts; docs/matrix-mother.md, pick 16 and
// questions 29 to 35): the opening at the form's top, the funnel carved into the pieces it crosses and split at their
// seams, the collar, the mother mould's hole over it, and the filling and draining check. Make blocks carving it:
// matrix-make.test.mjs; through the worker: matrix-job.test.mjs; on the page: matrix-preview.test.mjs.
const { blockPlaster, spareFrame, layOutSpare, spareRadius, collarRadius, spareHole, holeAcross, inSpare, carveShell, spareShell, spareShares, fillDrain, spareSaid, backPlaster, SPARE_WAYS, SPARE_OPENING_MM, SPARE_TALL_MM, SPARE_TOP_MM } = await load('matrix-spare');
const { backFrame } = await load('matrix-backs');
const { buildWalls } = await load('matrix-wall');
const { motherMould, motherSaid, MOTHER_FACE, MOTHER_DRAFT } = await load('matrix-mother');
const { findSeams, seamSurface } = await load('matrix-seams');

const WALL = 25, S = Math.SQRT1_2;

/** Spheres (Fibonacci spirals, normals outward), their surface kept only outside the others: [x, y, z, radius] each. */
function spheres(list, count = 9000) {
  const out = [];
  for (const [cx, cy, cz, radius] of list) for (let i = 0; i < count; i++) {
    const z = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - z * z), a = i * Math.PI * (3 - Math.sqrt(5)), x = r * Math.cos(a), y = r * Math.sin(a);
    const p = [cx + x * radius, cy + y * radius, cz + z * radius];
    if (list.some(([ox, oy, oz, or]) => (ox !== cx || oy !== cy || oz !== cz) && Math.hypot(p[0] - ox, p[1] - oy, p[2] - oz) < or)) continue;
    out.push(...p, x, y, z);
  }
  return Float32Array.from(out);
}
/** A ball of `radius` in three pieces (as matrix-mother.test.mjs): above z = 0 piece 0, pulled along z; below, x ≥ 0
 * piece 1 and x < 0 piece 2, each pulled down and out at 45 degrees. Its top along the scene's up (y) is where all three meet. */
function ball({ radius = 30, count = 9000 } = {}) {
  const points = spheres([[0, 0, 0, radius]], count), piece = [], spacing = radius * Math.sqrt(4 * Math.PI / count);
  for (let i = 0; i < points.length / 6; i++) piece.push(points[i * 6 + 2] >= 0 ? 0 : points[i * 6] >= 0 ? 1 : 2);
  return { points, piece: Uint8Array.from(piece), spacing };
}
const PULLS = [0, 0, 1, S, 0, -S, -S, 0, -S];
const seamsOf = (surface, pulls) => findSeams(seamSurface(surface.points, surface.spacing), surface.piece, pulls, WALL);
const removal = more => ({ blocks: [], unresolved: [], order: [0, 1, 2], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
  wall: 25, cell: 1, spacing: 1, samples: 100, lifted: 50, timings: {}, ...more });
const corner = (p, t, c) => [p[t * 9 + c * 3], p[t * 9 + c * 3 + 1], p[t * 9 + c * 3 + 2]];
const key = v => v.map(x => x.toFixed(4)).join(',');
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Every edge of a triangle soup met once each way, and its volume (positive: wound outwards). */
function closed(half) {
  const directed = new Map();
  let volume = 0;
  for (let t = 0; t < half.triangles; t++) {
    const c = [0, 1, 2].map(k => corner(half.positions, t, k));
    for (let k = 0; k < 3; k++) { const e = `${key(c[k])}>${key(c[(k + 1) % 3])}`; directed.set(e, (directed.get(e) ?? 0) + 1); }
    volume += dot(c[0], [c[1][1] * c[2][2] - c[1][2] * c[2][1], c[1][2] * c[2][0] - c[1][0] * c[2][2], c[1][0] * c[2][1] - c[1][1] * c[2][0]]) / 6;
  }
  let open = 0;
  for (const [e, count] of directed) { const [a, b] = e.split('>'); if (count !== 1 || directed.get(`${b}>${a}`) !== 1) open++; }
  return { open, volume };
}

const surface = ball(), seams = seamsOf(surface, PULLS);
const common = { points: surface.points, piece: surface.piece, pieces: 3, spacing: surface.spacing, wall: WALL, least: 15, unit: 1, removal: removal(), seams, colours: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], backs: { pulls: PULLS } };
let laid;
const started = performance.now(), walls = await buildWalls({ ...common, mother: true, laidOut: layout => { laid = layout; } }), took = performance.now() - started;
const spare = walls.spare, layout = laid.spare;

test('the opening: at the form\'s highest point along the scene\'s up, 25 mm across; the spare 30 mm tall over the top, widening to 45 mm, its sides drafted', () => {
  const frame = spareFrame(surface.points, surface.points.length / 6, 1, surface.spacing);
  let highest = -Infinity;
  for (let i = 1; i < surface.points.length; i += 6) highest = Math.max(highest, surface.points[i]);
  assert.equal(frame.highest[1], highest);
  assert.ok(Math.hypot(frame.at[0], frame.at[2]) < surface.spacing, `the opening's middle at ${frame.at}`);
  // The foot is where the ball stands under the opening's edge: 30 − √(30² − 12.5²) below its top.
  const sag = 30 - Math.sqrt(900 - 12.5 * 12.5);
  assert.ok(Math.abs(frame.sag - sag) < 2 * surface.spacing, `sag ${frame.sag} against ${sag}`);
  assert.equal(frame.open * 2, SPARE_OPENING_MM); assert.equal(frame.wide * 2, SPARE_TOP_MM); assert.equal(frame.tall - frame.sag, SPARE_TALL_MM);
  assert.equal(spareRadius(frame, 0), 12.5); assert.equal(spareRadius(frame, frame.tall), 22.5);
  // Its sides lean from the up by about 18 degrees, more than the 5 of draft, so its clay lifts out upwards; carried
  // on up through thicker plaster, by the 5 degrees themselves.
  const lean = Math.atan((spareRadius(frame, frame.tall) - spareRadius(frame, 0)) / frame.tall);
  assert.ok(lean >= MOTHER_DRAFT && lean < 20 * Math.PI / 180, `${lean * 180 / Math.PI} degrees`);
  assert.ok(Math.abs((spareRadius(frame, frame.tall + 10) - spareRadius(frame, frame.tall)) / 10 - Math.tan(MOTHER_DRAFT)) < 1e-9);
  // Through the wall the same, with the words.
  assert.deepEqual(spare.at.map(v => Math.round(v * 1000)), frame.at.map(v => Math.round(v * 1000)));
  assert.equal(spare.across, 25); assert.ok(spare.tall >= 30 - 1e-9); assert.ok(spare.widest >= 45 - 1e-9);
  console.log(`spare: walls with the mother mould ${Math.round(took)} ms (spare ${Math.round(walls.timings.spare)} ms, mother ${Math.round(walls.timings.mother)} ms); shares ${spare.shells.map(shell => shell?.triangles ?? 0).join(' + ')} triangles; carved ${spare.cut.join(', ')}; ${spareSaid(spare)}`);
});

test('carved into the pieces it crosses, split along their seams: each way round is the piece whose plaster is there, and every piece that meets it has its share', () => {
  assert.equal(spare.carved, true);
  // The ball's top along y is where all three pieces meet: the funnel is carved into all three.
  assert.deepEqual(spare.pieces, [0, 1, 2]); assert.deepEqual(spareShares(layout), [0, 1, 2]);
  // Each way's piece is the backs' own sharing of the plaster there, in most of the samples up the funnel's wall.
  const plaster = backPlaster(laid.back, surface.piece);
  let agree = 0, asked = 0;
  for (let w = 0; w < SPARE_WAYS; w++) {
    const t = (w + .5) * 2 * Math.PI / SPARE_WAYS;
    for (const share of [.25, .5, .75]) {
      const a = share * layout.height, r = (spareRadius(layout, a) + collarRadius(layout, a)) / 2, p = [layout.at[0] + r * Math.cos(t), layout.at[1] + a, layout.at[2] + r * Math.sin(t)];
      asked++; if (plaster.owner(...p) === layout.owners[w]) agree++;
    }
  }
  assert.ok(agree >= .85 * asked, `${agree} of ${asked}`);
  // Piece 1's share is the ways over z ≥ 0 (above the parting between it and the two below), the others split at x = 0.
  for (let w = 0; w < SPARE_WAYS; w++) {
    const t = (w + .5) * 2 * Math.PI / SPARE_WAYS, x = Math.cos(t), z = Math.sin(t);
    if (z > .3) assert.equal(layout.owners[w], 0, `way ${w}`);
    else if (z < -.3 && Math.abs(x) > .3) assert.equal(layout.owners[w], x > 0 ? 1 : 2, `way ${w}`);
  }
  // Each share is drawn with its own piece's shell, and every one of its triangles lies on the funnel, its lip, the
  // collar's side, or the face between two shares.
  for (let k = 0; k < 3; k++) {
    const share = spare.shells[k];
    assert.ok(share && share.triangles > 100 && share.positions.length === share.triangles * 9 && share.colours.length === share.triangles * 9);
    const mine = new Set(Array.from(layout.owners).map((owner, w) => owner === k ? w : -1).filter(w => w >= 0));
    for (let t = 0; t < share.triangles; t++) {
      const c = [0, 1, 2].map(n => corner(share.positions, t, n)), mid = [0, 1, 2].map(a => (c[0][a] + c[1][a] + c[2][a]) / 3);
      const angle = Math.atan2(mid[2] - layout.at[2], mid[0] - layout.at[0]), way = Math.floor(((angle / (2 * Math.PI)) + 1) % 1 * SPARE_WAYS);
      assert.ok(mine.has(way) || mine.has((way + 1) % SPARE_WAYS) || mine.has((way + SPARE_WAYS - 1) % SPARE_WAYS), `piece ${k + 1}'s share reaches way ${way}`);
      const a = mid[1] - layout.at[1], r = Math.hypot(mid[0] - layout.at[0], mid[2] - layout.at[2]);
      assert.ok(a >= -1e-3 && a <= layout.height + 1e-3 && r >= spareRadius(layout, a) - .5 && r <= collarRadius(layout, a) + .5, `a triangle off the spare at ${mid}`);
    }
  }
});

test('carved: nothing of a shell is drawn in the funnel; what is taken out is at each shell\'s end, so without the tick the shell is as it was', async () => {
  const plain = await buildWalls({ ...common });
  for (let k = 0; k < 3; k++) {
    const shell = walls.shells[k], before = plain.shells[k], cut = spare.cut[k];
    assert.ok(cut > 0, `nothing carved from piece ${k + 1}`);
    assert.equal(shell.triangles, before.triangles);
    // The same triangles, in another order: sorted, the same.
    const sorted = s => Array.from({ length: s.triangles }, (_, t) => Array.from(s.positions.subarray(t * 9, t * 9 + 9), v => v.toFixed(4)).join(',')).sort().join('|');
    assert.equal(sorted(shell), sorted(before));
    for (let t = 0; t < shell.triangles - cut; t++) {
      const c = [0, 1, 2].map(n => corner(shell.positions, t, n)), mid = [0, 1, 2].map(a => (c[0][a] + c[1][a] + c[2][a]) / 3);
      assert.ok(!inSpare(layout, ...mid, false), `piece ${k + 1}'s shell drawn in the funnel at ${mid}`);
    }
    for (let t = shell.triangles - cut; t < shell.triangles; t++) {
      const c = [0, 1, 2].map(n => corner(shell.positions, t, n)), mid = [0, 1, 2].map(a => (c[0][a] + c[1][a] + c[2][a]) / 3);
      assert.ok(inSpare(layout, ...mid, false) || c.every(p => inSpare(layout, ...p, true)));
    }
  }
  // Carving keeps a shell that never meets the spare as it was.
  const far = { positions: Float32Array.of(500, 0, 0, 501, 0, 0, 500, 1, 0), colours: new Uint8Array(9), triangles: 1 };
  assert.deepEqual(carveShell(layout, far), { shell: far, cut: 0 });
  // With the Mother tick, the backs' buttons keep clear of the mother mould's hole as wide as it is at the spare's foot,
  // their hollows' edges and all (pick 30). (On this ball no button stood there, so without the tick they are the same.)
  for (const [, x, y, z] of laid.back.buttons) assert.ok(!(y > layout.at[1] && Math.hypot(x - layout.at[0], z - layout.at[2]) < collarRadius(layout, 0) + laid.back.across / 2), `a button at ${[x, y, z]}`);
  assert.deepEqual(plain.backs.buttons, walls.backs.buttons);
});

test('the collar: where the plaster stands lower than the spare\'s top, it rises round the funnel to it, its lip 5 mm, its side drafted', () => {
  // On this small ball the backs stand under the spare's top round its edge, so there is a collar.
  assert.ok(spare.collar > 0, `${spare.collar}`);
  assert.ok(Math.abs(collarRadius(layout, layout.height) - spareRadius(layout, layout.height) - 5) < 1e-9);
  const slope = (collarRadius(layout, 0) - collarRadius(layout, layout.height)) / layout.height;
  assert.ok(Math.abs(slope - Math.tan(MOTHER_DRAFT)) < 1e-9);
  // The plaster's outside round the collar never stands over the spare's top.
  for (const outside of layout.outside) assert.ok(outside <= layout.height + 1e-6);
});

test('the mother mould\'s hole, lifting along the scene\'s up: round, over the spare, 10 mm wider than its top; in the upper half only; each half still closed and wound outwards, its inside drafted', async () => {
  const frame = await backFrame({ points: surface.points, piece: surface.piece, pieces: 3, pulls: PULLS, seams, wall: WALL, spacing: surface.spacing, unit: 1, axis: 1,
    avoid: { at: layout.at, radius: 40 } });
  assert.equal(frame.axis, 1);
  const lay = layOutSpare(spareFrame(surface.points, surface.points.length / 6, 1, surface.spacing), backPlaster(frame, surface.piece), 4 * WALL);
  const mother = await motherMould(frame, { hole: { has: (x, y, z) => spareHole(lay, x, y, z), across: holeAcross(lay) } }), plain = await motherMould(frame);
  assert.equal(mother.made, true);
  assert.deepEqual(mother.hole, { across: holeAcross(lay), split: false });
  assert.ok(Math.abs(mother.hole.across - (2 * spareRadius(lay, lay.height) + 10)) < 1e-9);
  assert.match(motherSaid(mother, 1), /; a hole \d+ mm across over the spare; /);
  assert.doesNotMatch(motherSaid(mother, 1), /split by the parting/);
  mother.halves.forEach((half, side) => {
    const { open, volume } = closed(half);
    assert.equal(open, 0, `half ${side} open`); assert.ok(volume > 0);
    // Nothing of either half in the hole (its corners, to a hundredth of a millimetre).
    for (let t = 0; t < half.triangles; t++) for (let c = 0; c < 3; c++) {
      const p = corner(half.positions, t, c), a = p[1] - lay.at[1], r = Math.hypot(p[0] - lay.at[0], p[2] - lay.at[2]);
      assert.ok(!(a > 0 && r < collarRadius(lay, a) - .01), `half ${side} reaches into the hole at ${p}`);
    }
  });
  // The upper half has the hole, the lower none: the lower is as without it.
  assert.ok(mother.halves[0].triangles !== plain.halves[0].triangles);
  assert.deepEqual(Array.from(mother.halves[1].positions), Array.from(plain.halves[1].positions));
  // Round its middle on the plan: no corner of the upper half within the hole's width at the spare's top.
  let nearest = Infinity;
  for (let t = 0; t < mother.halves[0].triangles; t++) for (let c = 0; c < 3; c++) { const p = corner(mother.halves[0].positions, t, c); nearest = Math.min(nearest, Math.hypot(p[0] - lay.at[0], p[2] - lay.at[2])); }
  assert.ok(nearest >= holeAcross(lay) / 2 - 1e-6 && nearest < holeAcross(lay) / 2 + 2 * frame.g * Math.SQRT2, `${nearest} from the axis`);
  // The halves' inside still drafted at least 5 degrees off square to the lift (the hole's sides stand square to it,
  // touching nothing as it comes off; since step 4 the foot and any cut between sections face away from the backs too).
  const least = Math.sin(MOTHER_DRAFT) - 1e-4;
  mother.halves.forEach((half, side) => {
    for (let t = 0; t < half.triangles; t++) {
      if ([MOTHER_FACE.outside, MOTHER_FACE.side, MOTHER_FACE.lug, MOTHER_FACE.dimple, MOTHER_FACE.foot, MOTHER_FACE.cut].includes(half.kinds[t])) continue;
      const c = [0, 1, 2].map(k => corner(half.positions, t, k)), u = [0, 1, 2].map(a => c[1][a] - c[0][a]), v = [0, 1, 2].map(a => c[2][a] - c[0][a]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n);
      assert.ok(n[1] / l * (side === 0 ? -1 : 1) >= least);
    }
  });
});

test('the mother mould\'s hole where the lift is not up and down: it crosses the parting, split by it; the halves\' parting faces still the same, each half closed and wound outwards', () => {
  const mother = walls.mother;
  assert.equal(mother.made, true); assert.notEqual(mother.lift, 1);
  assert.deepEqual(mother.hole, { across: holeAcross(layout), split: true });
  assert.match(motherSaid(mother, 1), /; a hole \d+ mm across over the spare, split by the parting; /);
  const faces = half => { const set = new Set(); for (let t = 0; t < half.triangles; t++) if (half.kinds[t] === MOTHER_FACE.parting) set.add([0, 1, 2].map(c => key(corner(half.positions, t, c))).sort().join('|')); return set; };
  assert.deepEqual([...faces(mother.halves[0])].sort(), [...faces(mother.halves[1])].sort());
  mother.halves.forEach((half, side) => {
    const { open, volume } = closed(half);
    assert.equal(open, 0, `half ${side} open`); assert.ok(volume > 0);
    let inHole = 0;
    for (let t = 0; t < half.triangles; t++) for (let c = 0; c < 3; c++) {
      const p = corner(half.positions, t, c), a = p[1] - layout.at[1], r = Math.hypot(p[0] - layout.at[0], p[2] - layout.at[2]);
      if (a > 0 && r < collarRadius(layout, a) - .01) inHole++;
    }
    assert.equal(inHole, 0, `half ${side} reaches into the hole`);
  });
  // Keys and lugs keep clear of it; all three keys still placed, on this small mould too.
  assert.equal(mother.keys.length / 3, 3);
  for (let n = 0; n < mother.lugs.length / 8; n++) { const p = [mother.lugs[n * 8], mother.lugs[n * 8 + 1], mother.lugs[n * 8 + 2]]; assert.ok(!spareHole(layout, ...p), `a lug in the hole at ${p}`); }
});

test('filling and draining: a ball fills and drains through its top; a lower dome beside it catches air and holds slip, named, its depth to where it spills; a part apart is said', () => {
  const plain = fillDrain(surface.points, surface.points.length / 6, surface.spacing, 1, spareFrame(surface.points, surface.points.length / 6, 1, surface.spacing));
  assert.equal(plain.pockets.length, 0); assert.equal(plain.apart, 0);
  // A ball 60 across, and beside it a ball 40 across whose top stands 5 mm lower: its dome is a high point of the
  // inside apart from the opening, which spills where the two meet, about 7 mm under it.
  const two = spheres([[0, 0, 0, 30], [40, 5, 0, 20]], 12000), count = two.length / 6, spacing = 30 * Math.sqrt(4 * Math.PI / 12000);
  const found = fillDrain(two, count, spacing, 1, spareFrame(two, count, 1, spacing));
  assert.equal(found.pockets.length / 4, 1, `${Array.from(found.pockets)}`);
  const [x, y, z, depth] = found.pockets;
  assert.ok(Math.hypot(x - 40, y - 25, z) < 2 * spacing, `the high point at ${[x, y, z]}`);
  // Where the two balls' surfaces meet, highest: solved on the plane z = 0, the circle where they cross.
  const d = 40 ** 2 + 5 ** 2, along = (d + 30 ** 2 - 20 ** 2) / (2 * Math.sqrt(d)), across = Math.sqrt(30 ** 2 - along ** 2), ux = 40 / Math.sqrt(d), uy = 5 / Math.sqrt(d);
  const spill = Math.max(along * uy + across * ux, along * uy - across * ux);
  assert.ok(Math.abs(depth - (25 - spill)) < 2 * spacing, `${depth} deep against ${25 - spill}`);
  // A third ball apart from the rest, which the opening does not reach.
  const three = spheres([[0, 0, 0, 30], [100, 0, 0, 10]], 6000), n3 = three.length / 6;
  assert.equal(fillDrain(three, n3, 30 * Math.sqrt(4 * Math.PI / 6000), 1, spareFrame(three, n3, 1, 1)).apart, 1);
  // The words.
  const said = { ...spare, pockets: found.pockets, apart: 0 };
  assert.match(spareSaid(said, at => at[0] > 20 ? 'Sphere 2' : null), /; air would be caught at a high point \(near Sphere 2, \d+ mm deep\), and slip held there when it drains$/);
  assert.match(spareSaid({ ...said, pockets: Float32Array.of(1, 2, 3, 7, 4, 5, 6, 4, 7, 8, 9, 3), apart: 1 }), /; air would be caught at 3 high points \(7 mm deep; 4 mm deep; and 1 more\), and slip held there when it drains; 1 part of the form the opening does not reach$/);
});

test('the words: the opening, the spare and where it is carved, and whether it fills and drains', () => {
  assert.equal(spareSaid(spare), 'Pour: opening 25 mm across at the top, spare 30 mm tall widening to 45 mm, carved into pieces 1, 2 and 3; fills and drains');
  assert.equal(spareSaid(undefined), 'Pour: fetching…');
  assert.equal(spareSaid({ ...spare, carved: false, pieces: [] }), 'Pour: opening 25 mm across at the top, spare 30 mm tall widening to 45 mm, not carved (the pieces are shells, not blocks or backs); fills and drains');
  assert.match(spareSaid({ ...spare, tall: 38, widest: 46.4 }), /spare 38 mm tall \(carried up through the plaster\) widening to 46 mm/);
  assert.match(spareSaid({ ...spare, sag: 6 }), /; the form's top is narrower than the opening: the cast loses 6 mm of it to the spare; fills and drains$/);
  // In metres (a millimetre of 0.001), the same words.
  const metres = { ...spare, unit: .001, across: .025, tall: .03, widest: .045, sag: .002 };
  assert.match(spareSaid(metres), /^Pour: opening 25 mm across at the top, spare 30 mm tall widening to 45 mm/);
});

test('two pieces: the spare is carved into the chamfered blocks, split by their parting', async () => {
  const one = ball(), piece = Uint8Array.from(Array.from({ length: one.points.length / 6 }, (_, i) => one.points[i * 6] >= 0 ? 0 : 1)), pulls = [1, 0, 0, -1, 0, 0];
  const two = { ...one, piece };
  let block;
  const blocks = await buildWalls({ points: two.points, piece, pieces: 2, spacing: two.spacing, wall: WALL, least: 15, unit: 1, removal: removal({ order: [0, 1] }), seams: seamsOf(two, pulls),
    colours: [[1, 0, 0], [0, 1, 0]], blocks: { pulls }, spare: true, laidOut: layout => { block = layout; } });
  assert.equal(blocks.blocks.made, true);
  assert.equal(blocks.spare.carved, true); assert.deepEqual(blocks.spare.pieces, [0, 1]);
  for (let w = 0; w < SPARE_WAYS; w++) { const x = Math.cos((w + .5) * 2 * Math.PI / SPARE_WAYS); if (Math.abs(x) > .2) assert.equal(block.spare.owners[w], x > 0 ? 0 : 1, `way ${w}`); }
  for (const k of [0, 1]) assert.ok(blocks.spare.cut[k] > 0 && blocks.spare.shells[k].triangles > 100);
  assert.equal(blocks.mother, undefined);
  // (A share for a piece the spare does not reach: none.)
  assert.equal(spareShell(block.spare, 5, [1, 1, 1]), null);
});

// After review (step 3).
test('after review: with the Mother tick off, nothing of the spare: no opening, no check, and the buttons, shells and check of the solid pieces are the wall\'s alone', async () => {
  // A ball with its pieces turned so that a button would sit right over the top: with the tick, it moves; without, it
  // is where step 2 put it, and the backs, shells and check are those of backs laid with no opening at all.
  const pulls = [0, 1, 0, S, -S, 0, -S, -S, 0], piece = Uint8Array.from(Array.from({ length: surface.points.length / 6 }, (_, i) => surface.points[i * 6 + 1] >= 0 ? 0 : surface.points[i * 6] >= 0 ? 1 : 2));
  const turned = { ...common, piece, seams: seamsOf({ ...surface, piece }, pulls), backs: { pulls } };
  let off, on;
  const plain = await buildWalls({ ...turned, laidOut: layout => { off = layout; } }), mothered = await buildWalls({ ...turned, mother: true, laidOut: layout => { on = layout; } });
  assert.equal(plain.spare, undefined); assert.equal(off.spare, undefined); assert.ok(mothered.spare);
  const bare = await backFrame({ points: surface.points, piece, pieces: 3, pulls, seams: turned.seams, wall: WALL, spacing: surface.spacing, unit: 1 });
  assert.deepEqual(off.back.buttons, bare.buttons);
  const again = await buildWalls(turned), checked = walls3 => ({ ...walls3.removal, timings: 0, backs: { ...walls3.removal.backs, timings: 0 } });
  assert.deepEqual(checked(plain), checked(again)); assert.deepEqual(Array.from(plain.why), Array.from(again.why));
  // The tick moved a button off the top (so the check with it may differ, as it is asked again with it).
  const atTop = buttons => buttons.filter(([, x, y, z]) => y > on.spare.at[1] && Math.hypot(x - on.spare.at[0], z - on.spare.at[2]) < collarRadius(on.spare, 0) + on.back.across / 2).length;
  assert.ok(atTop(off.back.buttons) > 0, 'no button over the top without the tick: the test shows nothing');
  assert.equal(atTop(on.back.buttons), 0);
  // A piece left with no button under the tick is said in the Mother part, and that the halves still hold it.
  if (mothered.mother.bare.length) assert.match(motherSaid(mothered.mother, 1), /; no button on pieces? [\d, and]+ \(the halves still close round/);
});

test('after review: a hollow open downwards (a dent under a ball) catches no air and holds no slip; a dome beside the ball still does', () => {
  const out = [], fib = (n, f) => { for (let i = 0; i < n; i++) { const z = 1 - 2 * (i + .5) / n, r = Math.sqrt(1 - z * z), a = i * Math.PI * (3 - Math.sqrt(5)); f(r * Math.cos(a), r * Math.sin(a), z); } };
  fib(30000, (x, y, z) => { const p = [50 * x, 50 * y, 50 * z]; if (Math.hypot(p[0], p[1] + 55, p[2]) >= 20) out.push(...p, x, y, z); });
  fib(6000, (x, y, z) => { const p = [20 * x, -55 + 20 * y, 20 * z]; if (Math.hypot(...p) < 50) out.push(...p, -x, -y, -z); });
  const dent = Float32Array.from(out), n = dent.length / 6, spacing = 50 * Math.sqrt(4 * Math.PI / 30000);
  const found = fillDrain(dent, n, spacing, 1, spareFrame(dent, n, 1, spacing));
  assert.equal(found.pockets.length, 0, `${Array.from(found.pockets)}`);
  const two = spheres([[0, 0, 0, 30], [40, 5, 0, 20]], 12000), m = two.length / 6;
  assert.equal(fillDrain(two, m, 30 * Math.sqrt(4 * Math.PI / 12000), 1, spareFrame(two, m, 1, 1)).pockets.length / 4, 1);
});

test('after review: a flat top puts the opening in its middle, not at an edge', () => {
  const out = [];
  for (let x = -60; x <= 60; x += 2) for (let z = -60; z <= 60; z += 2) if (Math.hypot(x, z) <= 60) out.push(x, 100 + 1e-5 * Math.sin(x * 7 + z * 3), z, 0, 1, 0);
  for (let y = 0; y < 100; y += 2) for (let a = 0; a < 188; a++) { const t = a / 188 * 2 * Math.PI; out.push(60 * Math.cos(t), y, 60 * Math.sin(t), Math.cos(t), 0, Math.sin(t)); }
  for (let x = -60; x <= 60; x += 2) for (let z = -60; z <= 60; z += 2) if (Math.hypot(x, z) <= 60) out.push(x, 0, z, 0, -1, 0);
  const cylinder = Float32Array.from(out), frame = spareFrame(cylinder, cylinder.length / 6, 1, 2);
  assert.ok(Math.hypot(frame.at[0], frame.at[2]) <= 2, `the opening at ${frame.at}`); assert.ok(frame.sag < .01);
  // Two equal tops apart (not joined): the first found, whole, not their middle in the air between.
  const two = spheres([[-50, 0, 0, 20], [50, 0, 0, 20]], 6000), f2 = spareFrame(two, two.length / 6, 1, 1);
  assert.ok(Math.abs(Math.abs(f2.at[0]) - 50) < 2, `${f2.at}`);
});

test('after review: plaster far thicker over the top than a few walls (a flat form under a tilted block) is carved right through: nothing of it over the spare\'s top, and the line says how tall', async () => {
  const pull = [Math.sin(Math.PI / 4), Math.cos(Math.PI / 4), 0], A = [200, 40, 60], out = [], piece = [], count = 30000;
  for (let i = 0; i < count; i++) {
    const z = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - z * z), a = i * Math.PI * (3 - Math.sqrt(5)), x = r * Math.cos(a), y = r * Math.sin(a);
    const p = [x * A[0], y * A[1], z * A[2]], q = [x / A[0], y / A[1], z / A[2]], l = Math.hypot(...q);
    out.push(...p, q[0] / l, q[1] / l, q[2] / l); piece.push(p[0] * pull[0] + p[1] * pull[1] >= 0 ? 0 : 1);
  }
  const flat = { points: Float32Array.from(out), piece: Uint8Array.from(piece), spacing: 100 * Math.sqrt(4 * Math.PI / count) }, pulls = [...pull, ...pull.map(v => -v)];
  let block;
  const walls2 = await buildWalls({ points: flat.points, piece: flat.piece, pieces: 2, spacing: flat.spacing, wall: WALL, least: 15, unit: 1, removal: removal({ order: [0, 1] }), seams: seamsOf(flat, pulls),
    colours: [[1, 0, 0], [0, 1, 0]], blocks: { pulls }, spare: true, laidOut: layout => { block = layout; } });
  const lay = block.spare, plaster = blockPlaster(block.block);
  assert.ok(lay.height > lay.tall + 4 * WALL, `${lay.height}: the plaster here is thicker than the spare and a few walls`);
  for (let w = 0; w < 16; w++) for (const r of [0, lay.open, lay.wide]) {
    const t = w * Math.PI / 8, p = [lay.at[0] + r * Math.cos(t), lay.at[1] + lay.height + 2 * plaster.cell, lay.at[2] + r * Math.sin(t)];
    for (let up = 0; up < 400; up += 2) assert.ok(!plaster.has(p[0], p[1] + up, p[2]), `plaster over the spare's top at ${p}`);
  }
  assert.match(spareSaid(walls2.spare), new RegExp(`spare ${Math.round(walls2.spare.tall)} mm tall \\(carried up through the plaster\\)`));
});

test('after review: a piece with no share of the collar keeps its back\'s face there; the words where the spare\'s pieces all stay on the form', () => {
  // (A triangle lying inside the collar's outline, outside the funnel.)
  const r = (spareRadius(layout, layout.height) + collarRadius(layout, layout.height)) / 2, a = layout.height - 1, at = [layout.at[0] + r, layout.at[1] + a, layout.at[2]];
  const tri = { positions: Float32Array.of(...at, at[0] + .1, at[1], at[2], at[0], at[1], at[2] + .1), colours: new Uint8Array(9), triangles: 1 };
  assert.equal(carveShell(layout, tri, true).cut, 1); assert.equal(carveShell(layout, tri, false).cut, 0);
  assert.match(spareSaid({ ...spare, pieces: [] }), /, carved into no piece that comes off \(the pieces it crosses stay on the form\); /);
});

test('after review: Make blocks samples the collar for every piece, as its own field shares it out, not only for the pieces the view gives a share', async () => {
  const { backSolids } = await load('matrix-make');
  const { spareFields } = await load('matrix-spare');
  const solids = backSolids(laid.back, surface.piece, layout), [x0, y0, z0, x1, y1, z1] = spareFields(layout).box, { e1, e2, d } = solids.frame;
  for (let k = 0; k < 3; k++) {
    const range = solids.range(k);
    for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) {
      const at = [e1[0] * x + e1[1] * y + e1[2] * z, e2[0] * x + e2[1] * y + e2[2] * z, d[0] * x + d[1] * y + d[2] * z];
      for (let a = 0; a < 3; a++) assert.ok(at[a] >= range[a] - 1e-6 && at[a] <= range[a + 3] + 1e-6, `piece ${k + 1}'s box leaves out the collar`);
    }
  }
});

const { wallSaid } = await load('matrix-wall');
test('after review: a piece left with no button because its places were kept clear of the pour opening is said so in the Wall part, not that its back has no room', async () => {
  // (The turned ball of the test above: the top piece's back facing the lift lies under the opening, so with the tick
  // its only button goes, and without it the button is where step 2 put it.)
  const pulls = [0, 1, 0, S, -S, 0, -S, -S, 0], piece = Uint8Array.from(Array.from({ length: surface.points.length / 6 }, (_, i) => surface.points[i * 6 + 1] >= 0 ? 0 : surface.points[i * 6] >= 0 ? 1 : 2));
  const turned = { ...common, piece, seams: seamsOf({ ...surface, piece }, pulls), backs: { pulls } };
  const plain = await buildWalls(turned), mothered = await buildWalls({ ...turned, mother: true });
  assert.deepEqual(plain.backs.buttons, [1, 1, 1]); assert.deepEqual(mothered.backs.buttons, [0, 1, 1]);
  assert.match(wallSaid(plain), /; buttons 20 mm across and 5 mm deep: one on pieces 1, 2 and 3;/);
  const said = wallSaid(mothered);
  assert.match(said, /; buttons 20 mm across and 5 mm deep: one on pieces 2 and 3, none on piece 1 \(kept clear of the pour opening\);/);
  assert.doesNotMatch(said, /no room/);
  // Without the tick nothing of it is kept: the answer's backs are the wall's alone.
  assert.equal(plain.backs.cleared, undefined);
  // A piece whose back has no room facing the lift is still said so, beside one kept clear of the opening.
  const bare = { ...mothered.backs };
  delete bare.cleared;
  const backs = cleared => ({ ...mothered, backs: { ...bare, buttons: [0, 1, 0], ...(cleared ? { cleared } : {}) } });
  assert.match(wallSaid(backs([0])), /: one on piece 2, none on piece 3 \(no room on its back facing the lift\), none on piece 1 \(kept clear of the pour opening\);/);
  assert.match(wallSaid(backs([0, 2])), /: one on piece 2, none on pieces 1 and 3 \(kept clear of the pour opening\);/);
  assert.match(wallSaid(backs(undefined)), /: one on piece 2, none on pieces 1 and 3 \(no room on their backs facing the lift\);/);
});
